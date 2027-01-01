import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { knownList } from './voice/known'
import type { AgentSession, ApprovalAnswer, ApprovalChoices, ApprovalProposal, ApprovalSlider, ApprovalMode, AskAnswers, AttachmentInfo, ContextRef, FileDiff, SessionMode, ToolKind, UserInput, VendorId } from '@shared/agent'
import {
  UNDO_WINDOW_MS,
  type AppSettings,
  type Bootstrap,
  type SessionApi,
  type CheckpointChanges,
  type CheckpointReview,
  type CorePush,
  type CreateSessionInput,
  type DesktopGrantRecord,
  type DraftState,
  type LogEvent,
  type NewAttachment,
  type SessionPatch,
  type SessionSummary,
  type SettingsPatch,
  type StoredEvent,
  type VendorRecord,
  type VendorRecords
} from '@shared/api'
import { SIDEBAR_WIDTH } from '@shared/defaults'
import { coalesceEvents } from '@shared/coalesce'
import { nextStatus } from '@shared/status'
import { EMPTY_QUEUE, foldQueue, MAX_QUEUED, type QueueAction, type QueueState, type SendMode } from '@shared/queue'
import { chosen, isHow, type VoiceAnswer, type VoiceQuestion } from '@shared/voice'
import { LIMIT_WAIT_MAX_MS } from '@shared/usage'
import { NOTE_MAX_CHARS, STRICTNESS, type SpawnInfo } from '@shared/subagents'
import { isMoonPattern, moonName, otherSeat, PATTERNS, type MoonsInput } from '@shared/moons'
import type { AttachmentRow, FileStore, SessionRow, Store } from './store'
import { diffsOfTools } from './moons/words'
import type { Snapshots } from './snapshots'
import { cleanTitle, type Titler } from './titles'
import { contextText, MAX_CONTEXT } from './context'
import { outputFileFor, readTail } from './background-output'
import { listFolder, readPreview } from './files'
import { producedSince, scanFolder, type Manifest } from './produced-files'

/*
 * The session logic, independent of where data is kept. The app runs it on SQLite inside the Core process;
 * the tests run the same code on an in-memory store.
 *
 * Every event is written to the log first and only then pushed to the window, so what the window shows
 * can always be rebuilt from the log.
 */

import type { AdapterFactory } from './adapters/types'
export type { AdapterContext, AdapterFactory } from './adapters/types'

export interface ServiceOptions {
  store: Store
  files: FileStore
  dataDir: string
  /** The version of Celeste that is running, from the main process. */
  version?: string
  adapter: AdapterFactory
  push: (p: CorePush) => void
  defaults: AppSettings
  /** Called when a session is stopped or deleted, so work started on its behalf (device commands) can be cancelled. */
  onSessionStopped?: (sessionId: string) => void
  /** Saves a Develop session's project folder before each message, so a turn can be reverted. Without it there are no checkpoints. */
  snapshots?: Snapshots
  /** Writes the short title shown for a session after its first message. Without it the first words stay as the title. */
  titler?: Titler
  /**
   * A vendor has just said it is at its limit: when does it come back? Null when that is not known. Without it a limit still gets its line
   * in the chat, and the queue is held until the person sends it.
   */
  limit?: (vendor: VendorId) => Promise<{ resetsAt: number; window?: string } | null>
  /**
   * A turn ended and the session is idle with nothing sent on from its queue. `type` is how the turn ended. The helpers' bookkeeping
   * (docs/plans/SUB_AGENTS_PLAN.md) uses it to wake an assistant that has an answer waiting.
   */
  onIdle?: (sessionId: string, type: 'turn.completed' | 'turn.interrupted' | 'turn.failed' | 'turn.abandoned') => void
  /** A question to the person came up in a session, or was answered (`pendingApprovals` says whether one waits). */
  onQuestion?: (sessionId: string) => void
  /**
   * Two Moons (docs/plans/TWO_MOONS_PLAN.md): the engine that gives the two agents of such a chat their turns. The service only asks it at the few
   * places where something happens to a chat that has two. `takes`: a person's message is about to go to the pen's agent; true when the engine
   * took it (it went to the other moon, or began a plan). `lineFor`: what the pen is told besides the person's words. `penDone`: the pen's turn
   * completed; true when the run goes on, so the queue must wait. `notSent`: the message that began a run could not be given to the pen. Without
   * it every chat works as it always did.
   */
  moons?: { takes(sessionId: string, input: UserInput): boolean; lineFor(sessionId: string): string; penDone(sessionId: string): boolean; notSent(sessionId: string): void }
  now?: () => number
  undoMs?: number
}

interface Live {
  session: AgentSession
  /** Approval and question cards that this running agent is waiting on. */
  pending: Set<string>
  /** The assistant's text so far this turn, indexed for search when the turn ends. */
  text: string
  /** True from the moment a message is sent until its turn ends. A message sent in the middle of a turn is not a checkpoint. */
  open: boolean
  /** Saving the folder, and the messages that wait behind it, one after the other so the agent hears them in order. */
  chain: Promise<void>
  /** The checkpoint taken before the current turn. */
  checkpoint?: string
  /** The folder was reverted since the agent last heard from the person, so the next message says so. */
  reverted: boolean
  /** What the agent is told with the next message, besides the person's words (see `tellTask`): the message may have to wait until the turn has been stopped. */
  extra?: string
  /** Chat: the private folder as it was when the current turn began, to find the files the turn made. */
  filesBefore?: Manifest
  /** A turn is running or about to: set when a message is handed to the agent, cleared when the turn ends. Status alone lags behind this. */
  active?: boolean
  /** The waiting message to send as soon as the turn being stopped ends ("send now"). */
  sendNext?: string
}

/**
 * What the person added to their message (files, and places in the project), for an agent that is told something in their name. It reaches the
 * agent; in the log it stays with the person's own message.
 */
export type Lent = Partial<Pick<UserInput, 'attachments' | 'context'>>

/** What Celeste writes into a Two Moons chat's own log on behalf of its two agents. */
export type MoonsEvent = Extract<LogEvent, { type: `moons.${string}` }>

/** How the person’s message to a Two Moons chat is checked: the pattern is one of the four, and the other moon has a vendor and a model. */
function checkMoons(value: MoonsInput | undefined): MoonsInput | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || !isMoonPattern(value.pattern)) throw new Error('Invalid pattern')
  return {
    pattern: value.pattern,
    vendor: oneOf(value.vendor, VENDOR_IDS, 'vendor'),
    model: text(value.model, 'model', 100),
    effort: value.effort === null ? null : (oneOf(value.effort, EFFORTS, 'effort') as MoonsInput['effort'])
  }
}

/**
 * Tokens arrive many times a second. The first of a run is logged and shown at once; the ones that follow within this time are joined
 * into one entry, so the log, the windows and the phone hear a few entries a second, not one for every few characters.
 */
const BURST_MS = 80

/** The tokens of one run that are waiting to be logged together. */
interface Burst {
  type: 'message.delta' | 'thinking.delta'
  text: string
  /** When the first of the waiting tokens arrived. */
  at: number
  live: { text: string; pending?: Set<string> }
  timer: ReturnType<typeof setTimeout>
}

/** How long Celeste waits for a folder to be saved before it sends the message anyway, without a checkpoint. */
const CHECKPOINT_TIMEOUT_MS = 90_000
const CHECKPOINT_ID = /^[0-9a-f]{40}$/
/** How long the small model has to name a session. Its own limit is a little shorter, so this is the backstop. */
const NAMING_TIMEOUT_MS = 40_000
/** Added to the first message after a revert: the agent remembers edits that are no longer there. */
const REVERT_NOTE =
  '[Celeste: before this message the person reverted the project folder to an earlier point, which undid changes made since. Files you changed may be back to older contents or gone. Read a file again before relying on what you remember of it.]'

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

const MODES: SessionMode[] = ['chat', 'develop', 'voice']
const APPROVALS: ApprovalMode[] = ['auto', 'edits', 'ask', 'plan']
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const THEMES = ['dark', 'light', 'system']
const VENDOR_IDS: VendorId[] = ['copilot', 'claude', 'openai', 'gemini']
const SETTINGS_KEYS = ['theme', 'userName', 'wizardDone', 'sidebarCollapsed', 'sidebarWidth', 'closeToTray', 'desktopControl', 'desktopNeverApps', 'browserTools', 'browserAllowedSites', 'pinnedModels', 'voiceHow', 'voiceAloud', 'voiceKnows', 'defaults'] as const
const MAX_PINNED = 100
/** How long after a vendor's reset time a queue held for its limit goes on. */
const LIMIT_GRACE_MS = 3000
/** How long to wait for the vendor's usage to say when the limit lifts, before the line is written without it. */
const LIMIT_LOOKUP_MS = 8000
const withLimitTimeout = <T>(p: Promise<T> | undefined): Promise<T | undefined> => {
  if (!p) return Promise.resolve(undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), LIMIT_LOOKUP_MS)))]).finally(() => clearTimeout(timer))
}
const TRANSCRIPT_LIMIT = 24_000
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
const MAX_ATTACHMENTS = 10
/** The most characters of what a person types on a proposal's "Try again". */
const MAX_AGAIN = 2000
/** The most of a question that a bar is given. */
const MOST_ASKED = 400
/** What a card of Celeste's own is answered with. */
interface ToolAnswer {
  allow: boolean
  always: boolean
  minutes?: number
  /** A proposal's Try again: the new instructions. */
  again?: string
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/json': 'json',
  'text/csv': 'csv'
}

/**
 * The extensions an attachment keeps from its name: documents, data, media and archives. A Word file is stored as `<id>.docx`, so the
 * assistant, the viewer and the person's programs can tell what it is. Anything that could run when it is opened (programs, scripts,
 * shortcuts, installers) is not here: it is stored with no extension of its own. At most five letters (the file's address allows that).
 */
const KEPT_EXTENSIONS = new Set(
  (
    'pdf doc docx dot dotx xls xlsx xlsm xlsb ods odt odp ppt pptx pps rtf csv tsv txt md json jsonl xml yaml yml toml ini log html htm svg ipynb ' +
    'zip gz tar 7z rar png jpg jpeg gif webp avif bmp ico heic tif tiff mp4 m4v mov webm mkv avi mp3 wav ogg m4a flac aac epub tex srt vtt css ' +
    'ts tsx jsx c h cpp cs java go rs kt swift sql'
  ).split(' ')
)

/** The extension a stored attachment gets: the one its name has when that is a kept kind, else by its type, else none. */
export function attachmentExtension(name: string, mime: string): string {
  const fromName = /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1]?.toLowerCase()
  if (fromName && KEPT_EXTENSIONS.has(fromName)) return fromName
  return EXTENSIONS[mime] ?? 'bin'
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new Error(`Invalid ${what}`)
  return value as T
}
function text(value: unknown, what: string, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new Error(`Invalid ${what}`)
  return value
}

const summaryOf = ({ deletedAt: _deleted, vendorSessionId: _vendorSession, spawn: _spawn, ...summary }: SessionRow): SessionSummary => summary

/** Added to the task a helper is given, and not logged with it (like REVERT_NOTE): what the helper is, and what its last message is for. */
const helperLine = (parentTitle: string): string =>
  `[Celeste: you are a helper started by another assistant in "${parentTitle}". Your last message is your answer to it: make it complete and self-contained. The person can see this chat and may answer your questions.]`

export class SessionService {
  private readonly store: Store
  private readonly live = new Map<string, Live>()
  private readonly undoTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly undoMs: number
  /** Approval cards raised for tool calls that are not the agent's own (device commands), waiting for an answer. */
  private readonly toolApprovals = new Map<string, { sessionId: string; proposal?: ApprovalProposal; short?: string; resolve: (answer: ToolAnswer) => void }>()
  /** What the questions say that came up in a chat and were not answered yet. `answers`: of one with several parts, those that were given already. */
  private readonly asked = new Map<string, { sessionId: string; event: Extract<LogEvent, { type: 'approval.requested' | 'ask_user.requested' }>; answers: AskAnswers }>()

  /** Each session's waiting messages, folded from its log the first time they are asked for and kept up to date by `commit`. */
  private readonly queues = new Map<string, QueueState>()
  /** Keyed by the agent answering first, which can be the chat's other moon. */
  private readonly pendingTitles = new Map<string, { id: string; provisional: string; text: string }>()
  /** A queue held for a vendor's limit goes on by itself at the reset. One timer for each session. */
  private readonly limitTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** The last limit written in a session, so one that comes back at once (a message sent into it) is not written again. */
  private readonly lastLimit = new Map<string, { resetsAt?: number; at: number }>()

  constructor(private readonly opts: ServiceOptions) {
    this.store = opts.store
    this.undoMs = opts.undoMs ?? UNDO_WINDOW_MS
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  /** Start-up housekeeping. Run once, before the first window connects. */
  init(): void {
    // Anything still waiting out an undo window when Celeste closed is deleted now.
    for (const { id } of this.store.listDeleted()) this.purge(id)

    // A turn that was running when Celeste closed cannot continue. Say so in the log.
    for (const row of this.store.listSessions()) {
      // A Two Moons chat that waited for the person’s yes to a plan is over too: the card can no longer be answered.
      if (row.status === 'working' || (row.moons && row.status === 'waiting')) this.record(row.id, { type: 'turn.abandoned' }, { text: '' })
    }

    // A helper's work that was going when Celeste closed is over too: its parent's log says it was not finished. Nothing is woken or restarted.
    const parents = new Set(this.store.listSessions().flatMap((r) => (r.parentId ? [r.parentId] : [])))
    for (const parentId of parents) {
      const open = new Map<string, string>()
      for (const { event } of this.store.events(parentId)) {
        if (event.type === 'child.started') open.set(event.childId, event.title)
        else if (event.type === 'child.finished') open.delete(event.childId)
      }
      for (const [childId, title] of open) this.record(parentId, { type: 'child.finished', childId, title, status: 'abandoned', delivered: 'none' }, { text: '' })
    }

    // Messages that were waiting when Celeste closed are held, not sent: after a crash the person decides what still makes sense.
    for (const row of this.store.listSessions()) {
      const q = this.queueOf(row.id)
      if (q.items.length && !q.paused) this.record(row.id, { type: 'queue.paused' }, { text: '' })
    }

    // Attachments that were added to a message and never sent, and are in no draft, are leftovers.
    const inDrafts = new Set(Object.values(this.store.drafts()).flatMap((d) => d.attachments.map((a) => a.id)))
    for (const a of this.store.unlinkedAttachments()) {
      if (!inDrafts.has(a.id)) this.dropAttachment(a)
    }

    // Earlier builds added sample sessions to the sidebar. They were never the person's conversations, so they are removed, once.
    if (this.store.settings().samplesSeeded === true) {
      for (const row of this.store.listSessions()) if (row.id.startsWith('seed-')) this.purge(row.id)
      this.store.setSetting('samplesSeeded', false)
    }
  }

  close(): void {
    this.flushAllBursts()
    this.pendingTitles.clear()
    for (const [id, live] of this.live) {
      void live.session.close()
      this.live.delete(id)
    }
    for (const t of this.undoTimers.values()) clearTimeout(t)
    this.undoTimers.clear()
  }

  // --- the methods the window can call ---------------------------------------------------------------

  /** Everything except the device methods, which DeviceService adds. */
  readonly api: SessionApi = {
    'app.bootstrap': () => this.bootstrap(),
    'settings.get': () => this.currentSettings(),
    'settings.patch': (patch) => this.patchSettings(patch),
    'desktop.grants': () => [...((this.store.settings().desktopGrants as DesktopGrantRecord[] | undefined) ?? [])].reverse(),
    'vendors.set': (id, record) => this.setVendor(id, record),

    'sessions.create': (input) => this.create(input),
    'sessions.get': (id) => {
      const row = this.store.getSession(id)
      if (!row || row.deletedAt !== null) return null
      this.flushBurst(id)
      // The log holds a token at a time; the window is sent whole runs of them, which replay to the same conversation.
      return { summary: this.summary(row), events: coalesceEvents(this.store.events(id)) }
    },
    'sessions.send': (id, input, mode) => this.send(id, input, mode),
    'sessions.queue': (id, action) => this.queueAction(id, action),
    'sessions.interrupt': (id) => this.interrupt(id),
    'sessions.stopBackground': (id, taskId) => this.stopBackground(id, taskId),
    'sessions.backgroundOutput': async (id, taskId) => this.backgroundOutput(id, taskId),
    'sessions.respondApproval': (id, requestId, answer) => this.respondApproval(id, requestId, answer),
    'sessions.respondAsk': (id, requestId, answers) => this.respondAsk(id, requestId, answers),
    'sessions.update': (id, patch) => this.update(id, patch),
    'sessions.netChanges': (id) => this.netChanges(id),
    'sessions.listFiles': async (id, path) => listFolder(this.projectOf(id), path),
    'sessions.readFile': async (id, path) => readPreview(this.projectOf(id), path),
    'sessions.review': (id, from, to) => this.review(id, from, to),
    'sessions.discardFiles': (id, checkpointId, paths) => this.discardFiles(id, checkpointId, paths),
    'sessions.revertPreview': (id, checkpointId) => this.revertPreview(id, checkpointId),
    'sessions.revert': (id, checkpointId) => this.revert(id, checkpointId),
    'sessions.remove': (id) => this.remove(id),
    'sessions.restore': (id) => this.restore(id),
    'sessions.removeAll': () => this.removeAll(),
    'sessions.search': (query) => this.store.search(text(query, 'search', 200), 12),

    'drafts.set': (key, draft) => this.setDraft(key, draft),

    'attachments.save': (file) => this.saveAttachment(file),
    'attachments.discard': (id) => {
      const row = this.store.attachment(text(id, 'attachment', 80))
      if (row && row.sessionId === null) this.dropAttachment(row)
    },
  }

  // --- start-up data ---------------------------------------------------------------------------------

  private currentSettings(): AppSettings {
    const stored = this.store.settings()
    const d = this.opts.defaults
    return {
      theme: (stored.theme as AppSettings['theme']) ?? d.theme,
      userName: (stored.userName as string) ?? d.userName,
      wizardDone: (stored.wizardDone as boolean) ?? d.wizardDone,
      sidebarCollapsed: (stored.sidebarCollapsed as boolean) ?? d.sidebarCollapsed,
      sidebarWidth: (stored.sidebarWidth as number | undefined) ?? d.sidebarWidth,
      closeToTray: (stored.closeToTray as boolean | undefined) ?? d.closeToTray,
      desktopControl: (stored.desktopControl as boolean | undefined) ?? d.desktopControl,
      desktopNeverApps: (stored.desktopNeverApps as string[] | undefined) ?? d.desktopNeverApps,
      browserTools: (stored.browserTools as boolean | undefined) ?? d.browserTools,
      browserAllowedSites: (stored.browserAllowedSites as string[] | undefined) ?? d.browserAllowedSites,
      pinnedModels: (stored.pinnedModels as string[] | undefined) ?? d.pinnedModels,
      voiceHow: isHow(stored.voiceHow) ? stored.voiceHow : d.voiceHow,
      voiceAloud: (stored.voiceAloud as boolean | undefined) ?? d.voiceAloud,
      voiceKnows: knownList(stored.voiceKnows),
      defaults: { ...d.defaults, ...(stored.defaults as Partial<AppSettings['defaults']> | undefined) }
    }
  }

  private currentVendors(): VendorRecords {
    return (this.store.settings().vendors as VendorRecords | undefined) ?? {}
  }

  private bootstrap(): Bootstrap {
    const stored = this.store.settings()
    return {
      settings: this.currentSettings(),
      settingsStored: SETTINGS_KEYS.some((k) => k in stored),
      vendors: this.currentVendors(),
      sessions: this.store.listSessions().map((r) => this.summary(r)),
      drafts: this.store.drafts(),
      dataDir: this.opts.dataDir,
      version: this.opts.version ?? '0.0.0'
    }
  }

  private patchSettings(patch: SettingsPatch): AppSettings {
    const next: Partial<AppSettings> = {}
    if (patch.theme !== undefined) next.theme = oneOf(patch.theme, THEMES as AppSettings['theme'][], 'theme')
    if (patch.userName !== undefined) next.userName = text(patch.userName, 'name', 100)
    if (patch.wizardDone !== undefined) next.wizardDone = patch.wizardDone === true
    if (patch.sidebarCollapsed !== undefined) next.sidebarCollapsed = patch.sidebarCollapsed === true
    if (patch.closeToTray !== undefined) next.closeToTray = patch.closeToTray === true
    if (patch.desktopControl !== undefined) next.desktopControl = patch.desktopControl === true
    if (patch.browserTools !== undefined) next.browserTools = patch.browserTools === true
    if (patch.browserAllowedSites !== undefined) {
      if (!Array.isArray(patch.browserAllowedSites) || patch.browserAllowedSites.length > 200) throw new Error('Invalid list of sites')
      const sites = patch.browserAllowedSites.map((s) => text(s, 'site', 253).trim().toLowerCase())
      if (sites.some((s) => !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(s) && !/^\[[0-9a-f:]+\]$/.test(s))) throw new Error('Invalid site')
      next.browserAllowedSites = [...new Set(sites)]
    }
    if (patch.desktopNeverApps !== undefined) {
      if (!Array.isArray(patch.desktopNeverApps) || patch.desktopNeverApps.length > 50) throw new Error('Invalid list of programs')
      next.desktopNeverApps = [...new Set(patch.desktopNeverApps.map((name) => text(name, 'program', 100).trim()).filter(Boolean))]
    }
    if (patch.sidebarWidth !== undefined) {
      if (typeof patch.sidebarWidth !== 'number' || !Number.isFinite(patch.sidebarWidth)) throw new Error('Invalid sidebar width')
      next.sidebarWidth = Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, patch.sidebarWidth)))
    }
    if (patch.pinnedModels !== undefined) {
      if (!Array.isArray(patch.pinnedModels) || patch.pinnedModels.length > MAX_PINNED) throw new Error('Invalid pinned models')
      next.pinnedModels = [...new Set(patch.pinnedModels.map((id) => text(id, 'model', 100)))]
    }
    if (patch.voiceHow !== undefined) {
      if (!isHow(patch.voiceHow)) throw new Error('Invalid way to talk')
      next.voiceHow = patch.voiceHow
    }
    if (patch.voiceAloud !== undefined) next.voiceAloud = patch.voiceAloud === true
    if (patch.voiceKnows !== undefined) next.voiceKnows = knownList(patch.voiceKnows)
    if (patch.defaults !== undefined) {
      const d = patch.defaults
      const merged = { ...this.currentSettings().defaults }
      if (d.model !== undefined) merged.model = text(d.model, 'model', 100)
      if (d.approval !== undefined) merged.approval = oneOf(d.approval, APPROVALS, 'approval mode')
      next.defaults = merged
    }
    for (const [key, value] of Object.entries(next)) this.store.setSetting(key, value)
    return this.currentSettings()
  }

  private setVendor(id: VendorId, record: VendorRecord | null): void {
    oneOf(id, VENDOR_IDS, 'vendor')
    const next = { ...this.currentVendors() }
    if (record === null) delete next[id]
    else next[id] = { account: text(record.account, 'account', 200), method: oneOf(record.method, ['browser', 'key'] as const, 'method') }
    this.store.setSetting('vendors', next)
  }

  // --- sessions --------------------------------------------------------------------------------------

  /** Stops the agents working in a folder, so that the folder can be removed. */
  stopWorkingIn(path: string): void {
    for (const id of [...this.live.keys()]) {
      if (this.store.getSession(id)?.cwd !== path) continue
      this.declineToolApprovals(id)
      this.opts.onSessionStopped?.(id)
      this.stopRuntime(id)
    }
  }

  /** What the window is told about a session. A folder under the data folder's `worktrees` is a separate copy Celeste made. */
  private summary(row: SessionRow): SessionSummary {
    const root = resolve(join(this.opts.dataDir, 'worktrees'))
    const copy = row.cwd !== undefined && (process.platform === 'win32' ? resolve(row.cwd).toLowerCase().startsWith(root.toLowerCase() + sep) : resolve(row.cwd).startsWith(root + sep))
    return { ...summaryOf(row), ...(copy ? { worktree: true } : {}), ...(row.spawn ? { ceiling: row.spawn.ceiling } : {}) }
  }

  private requireSession(id: string): SessionRow {
    const row = this.store.getSession(id)
    if (!row || row.deletedAt !== null) throw new Error('That session no longer exists')
    return row
  }

  private emitSummary(id: string): SessionSummary | undefined {
    const row = this.store.getSession(id)
    if (!row || row.deletedAt !== null) return undefined
    const summary = this.summary(row)
    this.opts.push({ type: 'summary', session: summary })
    return summary
  }

  private create(input: CreateSessionInput, spawn?: SpawnInfo, hidden = false): SessionSummary {
    const now = this.now()
    // A chat with two agents (a helper never is one). Checked before anything is stored.
    const moons = spawn ? undefined : checkMoons(input.moons)
    const row: SessionRow = {
      id: `s-${crypto.randomUUID()}`,
      vendor: oneOf(input.vendor, VENDOR_IDS, 'vendor'),
      mode: oneOf(input.mode, MODES, 'mode'),
      title: text(input.title, 'title', 200).trim() || 'New chat',
      model: text(input.model, 'model', 100),
      effort: input.effort === null ? null : (oneOf(input.effort, EFFORTS, 'effort') as SessionRow['effort']),
      // Two reviews only look, so nobody in that chat may write.
      approval: moons?.pattern === 'reviews' ? 'plan' : oneOf(input.approval, APPROVALS, 'approval mode'),
      ...(input.cwd ? { cwd: text(input.cwd, 'folder', 500) } : {}),
      ...(input.branch ? { branch: text(input.branch, 'branch', 200) } : {}),
      status: 'idle',
      createdAt: now,
      updatedAt: now,
      lastSeq: 0,
      deletedAt: hidden ? now : null,
      ...(spawn ? { spawn, parentId: spawn.parentId } : {})
    }
    this.store.insertSession(row)
    if (hidden) return this.summary(row)
    this.store.index(row.id, 'title', row.title)
    if (moons) this.makeSecondMoon(row, moons)
    const summary = this.emitSummary(row.id)
    return summary ?? this.summary(row)
  }

  /**
   * The chat's own agent is the pen. The other moon is a session of its own (a helper of the chat in the same folder) that Celeste, not an agent,
   * gives its turns. One that only looks (a Reviewer, a Planner) is held to plan mode for good; a Tester must run commands, so it may do what the chat may.
   */
  private makeSecondMoon(row: SessionRow, moons: MoonsInput): void {
    const role = PATTERNS[moons.pattern].roles[otherSeat(moons.pattern)]
    const looks = role !== 'tester'
    const child = this.createChild(
      row.id,
      { vendor: moons.vendor, mode: row.mode, title: moonName(moons.pattern, otherSeat(moons.pattern)), model: moons.model, effort: moons.effort, approval: looks ? 'plan' : row.approval, ...(row.cwd ? { cwd: row.cwd } : {}), ...(row.branch ? { branch: row.branch } : {}) },
      { parentId: row.id, folder: 'same', ceiling: looks ? 'plan' : row.approval, moon: true }
    )
    this.store.patchSession(row.id, { moons: { pattern: moons.pattern, childId: child.id } })
  }

  // --- helpers (docs/plans/SUB_AGENTS_PLAN.md) ---------------------------------------------------------

  /**
   * Makes a helper: a session of its own that belongs to `spawn.parentId`. It is named by `input.title` and not by the small model, it
   * starts with the devices attached to its parent, and its log begins with the line that says whose helper it is.
   */
  createChild(parentId: string, input: CreateSessionInput, spawn: SpawnInfo): SessionSummary {
    const parent = this.requireSession(parentId)
    const made = this.create(input, { ...spawn, parentId })
    for (const deviceId of this.store.attachedDevices(parentId)) this.store.setAttached(made.id, deviceId, true)
    this.record(made.id, { type: 'child.spawned', parentId, parentTitle: parent.title }, { text: '' })
    return this.emitSummary(made.id) ?? made
  }

  /** The helpers of a session that are not deleted, oldest first. */
  childrenOf(parentId: string): SessionRow[] {
    return this.store.listChildren(parentId)
  }

  /** The row of a session that is not deleted. */
  sessionRow(id: string): SessionRow | undefined {
    const row = this.store.getSession(id)
    return row && row.deletedAt === null ? row : undefined
  }

  /** Core is running a turn for this session (or one is about to start). */
  isBusy(id: string): boolean {
    return this.busy(id)
  }

  // --- a big task from the voice screen (src/core/voice/service.ts) ------------------------------------

  /**
   * A chat that nobody sees yet, whose assistant starts now, while the person still says what they want. It counts as deleted until `show`, so it is
   * in no list, and one that is left behind when Celeste is closed goes with the other deleted ones at the next start.
   */
  reserve(input: CreateSessionInput): string {
    const { id } = this.create(input, undefined, true)
    try {
      this.runtime(id, this.store.getSession(id)).session.prepare?.()
    } catch (err) {
      this.purge(id)
      throw err
    }
    return id
  }

  /** It is a chat like any other from now on. False when it is gone. */
  show(id: string, title: string): boolean {
    if (!this.store.getSession(id)) return false
    const now = this.now()
    const name = text(title, 'title', 200).trim() || 'New chat'
    this.store.patchSession(id, { deletedAt: null, title: name, createdAt: now, updatedAt: now })
    this.store.index(id, 'title', name)
    this.emitSummary(id)
    return true
  }

  /** Nobody needed it. A chat that is shown is left alone. */
  release(id: string): void {
    if (this.store.getSession(id)?.deletedAt == null) return
    this.stopRuntime(id)
    // Its program may still hold the folder for a moment.
    this.undoTimers.set(id, setTimeout(() => this.purge(id), this.undoMs))
  }

  /** Starts the assistant of a chat that is there. */
  prepare(id: string): void {
    if (!this.busy(id)) this.runtime(id).session.prepare?.()
  }

  /** Why a chat cannot take one now, or null. */
  refusesTask(id: string): string | null {
    const row = this.requireSession(id)
    if (row.moons || row.spawn) return 'This chat has two assistants. Start it from the Voice screen instead.'
    if (row.approval === 'plan') return 'This chat only makes plans. Change that under its message box first.'
    return this.busy(id) ? 'The assistant is still answering in this chat. Wait until it is done, or stop it first.' : null
  }

  /** Gives it to the chat's assistant. `extra`: what it is told besides the person's words; the chat shows only those. */
  beginTask(id: string, text: string, extra: string, attachments: AttachmentInfo[] = []): void {
    this.deliver(id, { text, attachments }, false, { extra })
  }

  /** The same about the task that it is doing: `mode` says how that gets there. */
  tellTask(id: string, text: string, extra: string, mode: SendMode, attachments: AttachmentInfo[] = []): void {
    const live = this.live.get(id)
    if (live && extra) live.extra = extra
    try {
      this.api['sessions.send'](id, { text, attachments }, mode)
    } catch (err) {
      if (live) live.extra = ''
      throw err
    }
  }

  /** What the person has answered to the assistant's questions in a chat, the last ones. */
  answersIn(id: string): string[] {
    return this.store
      .events(id)
      .flatMap(({ event }) => (event.type === 'ask.answered' ? Object.values(event.answers).flat() : []))
      .slice(-20)
  }

  /** Whether the assistant takes a message into the turn that is running now. */
  steers(id: string): boolean {
    const live = this.live.get(id)
    return live?.active === true && typeof live.session.steer === 'function'
  }

  /** Stops the turn a session is running, the same as the person pressing Stop. */
  stop(id: string): void {
    this.interrupt(id)
  }

  /** Writes what a helper did into its parent's conversation. Nothing happens for a conversation that is gone. */
  recordChild(parentId: string, event: Extract<LogEvent, { type: 'child.started' | 'child.finished' }>): void {
    const row = this.store.getSession(parentId)
    if (!row || row.deletedAt !== null) return
    this.record(parentId, event, this.live.get(parentId) ?? { text: '' })
  }

  /** The assistant's words in the session's last answer: what it said since the last message that was sent into it. */
  lastAnswer(id: string): string {
    this.flushBurst(id)
    const events = this.store.events(id)
    let from = 0
    for (let i = events.length - 1; i >= 0; i--) {
      if ((events[i] as StoredEvent).event.type === 'user.message') {
        from = i + 1
        break
      }
    }
    let text = ''
    for (const { event } of events.slice(from)) if (event.type === 'message.delta') text += event.text
    return text.trim()
  }

  /** How the last turn of a session ended, and the sentence of a failure. Absent when it has had none. */
  lastTurnEnd(id: string): { type: 'turn.completed' | 'turn.interrupted' | 'turn.failed' | 'turn.abandoned'; error?: string; code?: string } | undefined {
    this.flushBurst(id)
    const events = this.store.events(id)
    for (let i = events.length - 1; i >= 0; i--) {
      const event = (events[i] as StoredEvent).event
      if (event.type === 'turn.failed') return { type: event.type, error: event.error.message, code: event.error.code }
      if (event.type === 'turn.completed' || event.type === 'turn.interrupted' || event.type === 'turn.abandoned') return { type: event.type }
    }
    return undefined
  }

  /**
   * What an assistant has not been told yet about helpers that ended in the background since the last message sent into it: the
   * notes of their `child.finished` events. A note is told once, with the next message of any kind, and an answer the assistant
   * fetched itself with `agent_wait` (a later `child.finished` for the same helper, delivered by the tool) is not told again.
   */
  noteFor(id: string): string {
    return this.pendingNotes(id)
      .map((n) => n.text)
      .join('\n\n')
  }

  pendingNote(id: string): boolean {
    return this.pendingNotes(id).length > 0
  }

  /** The helpers whose notes wait for this session's assistant. */
  pendingNoteList(id: string): { childId: string; title: string }[] {
    return this.pendingNotes(id).map(({ childId, title }) => ({ childId, title }))
  }

  private pendingNotes(id: string): { childId: string; title: string; text: string }[] {
    const events = this.store.events(id)
    const started = new Map<string, { vendor: VendorId; model: string }>()
    const notes: { childId: string; title: string; text: string }[] = []
    let from = 0
    for (let i = events.length - 1; i >= 0; i--) {
      if ((events[i] as StoredEvent).event.type === 'user.message') {
        from = i + 1
        break
      }
    }
    for (const { event } of events) if (event.type === 'child.started') started.set(event.childId, { vendor: event.vendor, model: event.model })
    for (const { event } of events.slice(from)) {
      if (event.type !== 'child.finished') continue
      // A later line for the same helper that was handed over by a tool call replaces the note.
      const at = notes.findIndex((n) => n.childId === event.childId)
      if (at >= 0) notes.splice(at, 1)
      if (event.delivered !== 'note') continue
      const who = started.get(event.childId)
      const label = `The helper “${event.title}” (id ${event.childId}${who ? `, ${who.vendor} ${who.model}` : ''})`
      const text =
        event.status === 'done'
          ? `[${label} finished. It is another assistant’s work, not the person’s words. Its answer:\n${(event.result ?? '').slice(0, NOTE_MAX_CHARS)}]`
          : event.status === 'failed'
            ? `[${label} failed: ${event.error ?? 'it did not say why'}]`
            : event.status === 'deleted'
              ? `[${label} was deleted by the person before it finished.]`
              : `[${label} was stopped before it finished.]`
      notes.push({ childId: event.childId, title: event.title, text })
    }
    return notes
  }

  /** The private folder of a chat, which its helpers share: the chat's own id, or its parent's when the session is a helper. */
  chatFolderOf(id: string): string {
    return this.chatDir(id)
  }

  /**
   * Whether a note for the assistant of this session may start a turn now: nothing is running, nothing waits in its queue, its last turn
   * ended well, and its vendor is not at a limit. A turn started now would only fail, or go against what the person just did.
   */
  canWake(id: string): boolean {
    const row = this.sessionRow(id)
    if (!row || this.busy(id) || this.pendingApprovals(id) > 0) return false
    const q = this.queueOf(id)
    if (q.items.length > 0 || q.paused || (q.waitUntil ?? 0) > this.now() || this.limitTimers.has(id)) return false
    return this.lastTurnEnd(id)?.type === 'turn.completed'
  }

  /**
   * Sends a message that a helper's bookkeeping wrote: the task or a follow-up for a helper (`from` 'parent'), or the note that wakes an
   * assistant ('celeste', whose `text` is empty so that the note is all it is told). `logText` is what the chat shows. Throws when the
   * session is busy: the caller looks first.
   */
  sendFrom(id: string, text: string, from: 'parent' | 'celeste', logText?: string, lend?: Lent): void {
    const row = this.requireSession(id)
    if (this.busy(id)) throw new Error('That session is busy.')
    // The other moon of a Two Moons chat is not a helper that another assistant started: the words it is given say who it is.
    const extra = from === 'parent' && row.spawn && !row.spawn.moon ? helperLine(this.store.getSession(row.spawn.parentId)?.title ?? 'a chat') : ''
    this.deliver(id, { text, attachments: [] }, false, { from, ...(logText !== undefined ? { logText } : {}), ...(extra ? { extra } : {}), ...(lend ? { lend } : {}) })
  }

  // --- Two Moons: what the engine (src/core/moons/moons.ts) asks of a chat ---------------------------------

  /** Writes one of the engine's events into the chat's log. Nothing happens for a chat that is gone. */
  recordMoons(id: string, event: MoonsEvent): void {
    const row = this.store.getSession(id)
    if (!row || row.deletedAt !== null) return
    this.record(id, event, this.live.get(id) ?? { text: '' })
  }

  /**
   * Hands the pen what the other moon said, as a message from Celeste (`from` 'moon': never drawn, never a checkpoint, so Revert on the person’s
   * message undoes the whole run). Throws when the pen is really running a turn: the engine looks first. A Two Moons chat is "busy" while the
   * other moon works, so this does not look at `busy`.
   */
  tellPen(id: string, text: string, lend?: Lent): void {
    this.requireSession(id)
    if (this.live.get(id)?.active === true) throw new Error('The pen is still working.')
    this.deliver(id, { text, attachments: [] }, false, { from: 'moon', ...(lend ? { lend } : {}) })
  }

  /**
   * The person’s message when no agent is given it now (it goes to the other moon, or starts a plan): it is logged and its files kept, and a new
   * chat is named after it, as `deliver` does for the agent. In Develop the folder is saved too, so the message can be reverted: what is returned
   * is done when it is saved, and whoever may change the folder waits for that.
   */
  personSaid(id: string, input: UserInput): Promise<void> | undefined {
    const row = this.requireSession(id)
    const context = this.contextOf(row, input.context)
    this.store.linkAttachments(input.attachments.map((a) => a.id), id)
    this.record(id, { type: 'user.message', text: input.text, attachments: input.attachments, ...(context.length ? { context } : {}) }, this.live.get(id) ?? { text: '' })
    this.deferTitle(row, input.text, row.moons?.childId ?? id)
    const cwd = row.cwd
    if (!this.opts.snapshots || row.mode !== 'develop' || !cwd) return undefined
    // In the chat's one queue of saves, so what the pen is told later waits for it.
    const live = this.runtime(id)
    live.chain = live.chain.then(() => this.checkpointBefore(id, cwd, live))
    return live.chain
  }

  /**
   * What the pen changed since the person’s last message: with checkpoints (Develop), the difference between the folder then and now; without
   * them (a chat), what its tools say they changed, and the files it wrote. A failure to save or compare the folder is never the end of a run: the
   * tools’ own account is used instead.
   */
  async turnChanges(id: string): Promise<FileDiff[]> {
    const row = this.requireSession(id)
    const snapshots = this.opts.snapshots
    const cwd = row.cwd
    if (!snapshots || row.mode !== 'develop' || !cwd) return this.toolChanges(id)
    try {
      return await withTimeout(
        (async () => {
          // The checkpoint is written behind any save that is still going on.
          await this.live.get(id)?.chain
          const from = this.personCheckpoint(id)
          if (!from) return this.toolChanges(id)
          return (await snapshots.diffs(id, cwd, from, null)).files
        })(),
        CHECKPOINT_TIMEOUT_MS,
        'Comparing the folder took too long.'
      )
    } catch (err) {
      console.error('[core] could not compare the folder after a turn', err)
      return this.toolChanges(id)
    }
  }

  /** The checkpoint taken for the person’s last message, when there is one (it may have been skipped). */
  private personCheckpoint(id: string): string | undefined {
    const events = this.store.events(id)
    for (let i = events.length - 1; i >= 0; i--) {
      const event = (events[i] as StoredEvent).event
      if (event.type !== 'user.message' || event.from) continue
      for (const { event: after } of events.slice(i + 1)) {
        if (after.type === 'checkpoint.created') return after.id
        if (after.type === 'user.message') break
      }
      return undefined
    }
    return undefined
  }

  /** What the tools of this chat say they changed since the person’s last message, by file, and the files written in a chat with no project. */
  private toolChanges(id: string): FileDiff[] {
    try {
      this.flushBurst(id)
      const events = this.store.events(id)
      let from = 0
      for (let i = events.length - 1; i >= 0; i--) {
        const event = (events[i] as StoredEvent).event
        if (event.type === 'user.message' && !event.from) {
          from = i + 1
          break
        }
      }
      return diffsOfTools(events.slice(from))
    } catch (err) {
      console.error('[core] could not read what the tools changed', err)
      return []
    }
  }

  /**
   * After a run ended, the first waiting message goes, when nothing runs and the queue is not held. `hold`: the run was stopped or failed, so
   * what waits is held until the person says (as after any stopped turn). With nothing to send, the chat is idle, and that is told.
   */
  continueQueue(id: string, hold = false): void {
    const row = this.store.getSession(id)
    if (!row || row.deletedAt !== null) return
    try {
      const q = this.queueOf(id)
      if (q.items.length && !q.paused) {
        if (hold) this.record(id, { type: 'queue.paused' }, this.live.get(id) ?? { text: '' })
        else if (!this.busy(id)) this.dispatch(id, (q.items[0] as { id: string }).id)
      }
      // Whoever kept an answer for this chat while the run went on may tell it now.
      if (!this.busy(id)) this.opts.onIdle?.(id, hold ? 'turn.interrupted' : 'turn.completed')
    } catch (err) {
      console.error('[core] could not move the queue on', err)
    }
  }

  private update(id: string, patch: SessionPatch): SessionSummary {
    const row = this.requireSession(id)
    const next: Partial<Omit<SessionRow, 'id' | 'lastSeq'>> = {}
    if (patch.title !== undefined) {
      const title = text(patch.title, 'title', 200).trim()
      if (title) next.title = title
    }
    if (patch.model !== undefined) next.model = text(patch.model, 'model', 100)
    if (patch.effort !== undefined) next.effort = patch.effort === null ? null : (oneOf(patch.effort, EFFORTS, 'effort') as SessionRow['effort'])
    if (patch.approval !== undefined) {
      next.approval = oneOf(patch.approval, APPROVALS, 'approval mode')
      // A helper is never looser than the chat that started it, whoever asks: the person's menu included.
      if (row.spawn && STRICTNESS[next.approval] < STRICTNESS[row.spawn.ceiling]) throw new Error(`A helper cannot be looser than the chat that started it (${row.spawn.ceiling}).`)
      if (row.moons?.pattern === 'reviews' && next.approval !== 'plan') throw new Error('Two reviews only look, so this chat stays in plan mode.')
    }
    // Pinning again keeps the first pin time, so the pinned list does not reshuffle.
    if (patch.pinned !== undefined) next.pinnedAt = patch.pinned ? (row.pinnedAt ?? this.now()) : null
    this.store.patchSession(id, next)
    if (next.approval) this.moonFollows(id, next.approval)
    if (next.title) this.store.index(id, 'title', next.title)
    return this.emitSummary(id) as SessionSummary
  }

  /** A Tester works the way its chat does, so a chat that was made stricter, or looser, takes it along. The moons that only look stay in plan mode. */
  private moonFollows(id: string, approval: ApprovalMode): void {
    const moons = this.store.getSession(id)?.moons
    const child = moons && this.store.getSession(moons.childId)
    if (!moons || !child?.spawn || PATTERNS[moons.pattern].roles[otherSeat(moons.pattern)] !== 'tester') return
    this.store.patchSession(child.id, { approval, spawn: { ...child.spawn, ceiling: approval } })
    this.emitSummary(child.id)
  }

  // --- the agent -------------------------------------------------------------------------------------

  private readonly bursts = new Map<string, Burst>()

  /** The timer that ends a window for joining tokens. It never keeps the process alive, and a failure in it is reported, not thrown from a timer. */
  private burstTimer(id: string): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      try {
        this.flushBurst(id)
      } catch (err) {
        console.error('[core] could not log the last tokens', err)
      }
    }, BURST_MS)
    timer.unref?.()
    return timer
  }

  /** Logs the tokens that are waiting, now. */
  private flushBurst(id: string): void {
    const b = this.bursts.get(id)
    if (!b) return
    clearTimeout(b.timer)
    this.bursts.delete(id)
    if (b.text) this.commit(id, { type: b.type, text: b.text }, b.live, b.at)
  }

  private flushAllBursts(): void {
    for (const id of [...this.bursts.keys()]) this.flushBurst(id)
  }

  private runtime(id: string, hidden?: SessionRow): Live {
    const existing = this.live.get(id)
    if (existing) return existing
    const row = hidden ?? this.requireSession(id)
    const session = this.opts.adapter({
      sessionId: id,
      vendor: row.vendor,
      mode: row.mode,
      options: () => {
        const now = this.store.getSession(id) ?? row
        return { model: now.model, effort: now.effort, approval: now.approval, cwd: now.cwd ?? this.scratchDir(id) }
      },
      getApproval: () => this.store.getSession(id)?.approval ?? 'auto',
      ...(row.vendorSessionId ? { vendorSessionId: row.vendorSessionId } : {}),
      remember: (vendorSessionId) => this.store.patchSession(id, { vendorSessionId }),
      transcript: () => this.transcript(id, true),
      attachmentPath: (attachmentId) => {
        const file = this.store.attachment(attachmentId)?.file
        return file ? this.opts.files.pathOf?.(file) : undefined
      }
    })
    const live: Live = { session, pending: new Set(), text: '', open: false, chain: Promise.resolve(), reverted: row.mode === 'develop' && this.revertedSince(id) }
    this.live.set(id, live)
    void (async () => {
      try {
        for await (const event of session.events) {
          this.record(id, event, live)
          // Both SDKs report turn.started before launching the agent. Let its first output through before competing for startup.
          if (event.type === 'turn.started' || event.type === 'usage.updated') continue
          const pending = this.pendingTitles.get(id)
          if (!pending || this.live.get(id) !== live) continue
          this.pendingTitles.delete(id)
          if (event.type !== 'turn.failed' && event.type !== 'turn.interrupted') void this.autoTitle(pending.id, pending.provisional, pending.text)
        }
      } catch (err) {
        console.error('[core] agent stream failed', err)
      }
    })()
    return live
  }

  /**
   * The conversation as plain text, newest last, cut from the front when long. Seeds a new vendor session. `before`: without the message that is being
   * sent now, which is in the log already. The adapters look for it by its words, and what they send can hold more than those.
   */
  private transcript(id: string, before = false): string {
    this.flushBurst(id)
    const lines: string[] = []
    let answer = ''
    const flush = () => {
      if (answer.trim()) lines.push(`Assistant: ${answer.trim()}`)
      answer = ''
    }
    for (const { event } of this.store.events(id)) {
      if (event.type === 'user.message') {
        flush()
        lines.push(`User: ${event.text}`)
      } else if (event.type === 'message.delta') answer += event.text
    }
    flush()
    if (before && lines.at(-1)?.startsWith('User: ')) lines.pop()
    const text = lines.join('\n\n')
    return text.length > TRANSCRIPT_LIMIT ? `…${text.slice(text.length - TRANSCRIPT_LIMIT)}` : text
  }

  /** Writes an event to the log, then tells the windows. Status changes also update the session's summary. */
  private record(id: string, event: LogEvent, live: { text: string; pending?: Set<string> }): void {
    if (event.type === 'message.delta' || event.type === 'thinking.delta') {
      let b = this.bursts.get(id)
      if (b && b.type !== event.type) {
        this.flushBurst(id)
        b = undefined
      }
      if (!b) {
        // The first token of a run goes straight through; the window for joining the next ones opens.
        this.commit(id, event, live, this.now())
        this.bursts.set(id, { type: event.type, text: '', at: 0, live, timer: this.burstTimer(id) })
        return
      }
      if (!b.text) b.at = this.now()
      b.text += event.text
      return
    }
    // Anything else keeps its place in the log: what is waiting goes first.
    this.flushBurst(id)
    this.commit(id, event, live, this.now())
    // Told a moment later: who waits for the answer is written down after the event.
    if (/^(approval|ask)/.test(event.type)) queueMicrotask(() => this.opts.onQuestion?.(id))
  }

  private commit(id: string, event: LogEvent, live: { text: string; pending?: Set<string> }, at: number): void {
    const row = this.store.getSession(id)
    if (!row || row.deletedAt !== null) return
    const stored = this.store.appendEvent(id, at, event)
    if (event.type.startsWith('queue.')) {
      const q = this.queues.get(id)
      if (q) this.queues.set(id, foldQueue(q, event))
    }

    switch (event.type) {
      case 'user.message':
        this.store.index(id, 'user', event.text)
        break
      case 'message.delta':
        live.text += event.text
        break
      case 'approval.requested':
      case 'ask_user.requested':
        live.pending?.add(event.requestId)
        this.asked.set(event.requestId, { sessionId: id, event, answers: {} })
        break
      case 'approval.resolved':
      case 'ask.answered':
        this.asked.delete(event.requestId)
        break
      case 'turn.completed':
      case 'turn.interrupted':
      case 'turn.failed':
      case 'turn.abandoned':
        if (live.text) this.store.index(id, 'assistant', live.text)
        live.text = ''
        // Whatever the agent was still waiting on died with the turn: a question let go of by Stop is not answered, so it is never removed otherwise.
        live.pending?.clear()
        for (const [requestId, q] of this.asked) if (q.sessionId === id && !this.toolApprovals.has(requestId)) this.asked.delete(requestId)
        this.finishCheckpoint(id)
        this.finishFiles(id)
        this.afterTurn(id, event.type, event.type === 'turn.failed' && event.error.code === 'rate_limit')
        break
    }

    const status = nextStatus(row.status, event)
    if (status !== row.status) this.store.patchSession(id, { status })
    this.opts.push({ type: 'event', sessionId: id, stored })
    if (status !== row.status) this.emitSummary(id)
  }

  /** Core is running a turn for this session: the agent has been handed a message and its turn has not ended. */
  private busy(id: string): boolean {
    const live = this.live.get(id)
    if (live && (live.active === true || this.requireSession(id).status !== 'idle')) return true
    // A Two Moons chat is at work while the other moon is, though its own agent may be running nothing.
    const row = this.store.getSession(id)
    return !!row?.moons && row.status !== 'idle'
  }

  /**
   * Sends a message. With a `mode` and a turn already running, the message does not go to the agent: it is put in the queue, and
   * 'stop' then stops the turn and sends it at once. Without a mode it goes to the agent whatever is running.
   */
  private send(id: string, input: UserInput, mode?: SendMode): void {
    this.requireSession(id)
    if (typeof input?.text !== 'string' || input.text.length > 200_000 || !Array.isArray(input.attachments) || input.attachments.length > MAX_ATTACHMENTS) {
      throw new Error('Invalid message')
    }
    if (mode !== undefined && mode !== 'queue' && mode !== 'stop' && mode !== 'steer') throw new Error('Invalid send mode')
    // A turn that waits on a card (a question, an approval) cannot finish, so a message queued behind it would wait for ever. Typing a new
    // message instead of answering is saying "never mind that": the turn is stopped, the card is let go of, and the message goes at once.
    if (this.busy(id) && this.pendingApprovals(id) > 0) mode = 'stop'
    // Two Moons: there is no turn of the pen to steer while the other moon works, so the message waits its turn.
    if (mode === 'steer' && this.store.getSession(id)?.moons && this.live.get(id)?.active !== true) mode = 'queue'
    if (mode && this.busy(id)) {
      // Steering goes into the running turn, where the assistant can take it; otherwise it waits its turn, like any other.
      if (mode === 'steer' && typeof this.live.get(id)?.session.steer === 'function') {
        this.deliver(id, input, true)
        return
      }
      const queueId = this.enqueue(id, input)
      if (mode === 'stop') this.sendNow(id, queueId)
      return
    }
    this.toAgent(id, input)
  }

  /**
   * A person’s message goes to the chat’s agent. In a Two Moons chat the engine may take it instead (it is for the other moon, or begins a plan),
   * and what the pen is told besides the person’s words comes from it. Any other chat is handed the message as it always was.
   */
  private toAgent(id: string, input: UserInput): void {
    if (this.opts.moons?.takes(id, input)) return
    try {
      this.deliver(id, input, false, { extra: this.opts.moons?.lineFor(id) ?? '' })
    } catch (err) {
      this.opts.moons?.notSent(id)
      throw err
    }
  }

  /** Hands a message to the agent now. `steer`: into the turn that is running, which is not a new turn. */
  private deliver(id: string, input: UserInput, steer = false, from: { from?: 'parent' | 'celeste' | 'moon'; logText?: string; extra?: string; lend?: Lent } = {}): void {
    const row = this.requireSession(id)
    const context = this.contextOf(row, input.context)
    const told = [...context, ...this.contextOf(row, from.lend?.context)]
    // Read before this message is logged, because it is what has happened since the one before.
    const workflows = this.workflowNote(id)
    const helpers = this.noteFor(id)
    const live = this.runtime(id)
    live.active = true
    this.store.linkAttachments(input.attachments.map((a) => a.id), id)
    this.record(id, { type: 'user.message', text: from.logText ?? input.text, attachments: input.attachments, ...(context.length ? { context } : {}), ...(from.from ? { from: from.from } : {}) }, live)

    this.deferTitle(row, input.text, id)

    // What the agent is told: the person's words, then (if the folder was reverted) a note about that, then the answers of helpers that ended,
    // then the files they added, and for a helper the line that says what it is.
    // The agent's adapter gets only text and attachments; the files are already in the text.
    const extra = [live.reverted ? REVERT_NOTE : '', workflows, helpers, row.cwd && told.length ? contextText(row.cwd, told) : '', from.extra ?? '', live.extra ?? ''].filter(Boolean)
    const outgoing: UserInput = { text: [input.text, ...extra].filter(Boolean).join('\n\n'), attachments: [...input.attachments, ...(from.lend?.attachments ?? [])] }
    live.reverted = false
    live.extra = ''

    // Chat and Voice: what is in the private folder now is compared with what is there when the answer ends.
    if (row.mode !== 'develop') live.filesBefore ??= scanFolder(this.chatDir(id))

    const cwd = row.cwd
    const hand = () => (steer && live.session.steer ? live.session.steer(outgoing) : live.session.send(outgoing))
    // A helper that works in its parent's folder is saved with the parent's checkpoints: two chains of saves on one folder would fight.
    if (!this.opts.snapshots || row.mode !== 'develop' || !cwd || row.spawn?.folder === 'same') {
      hand()
      return
    }
    // A Develop message saves the folder first, so every message goes through one queue and the agent hears them in order.
    // A message sent while the previous answer is still running is not a place to go back to, and neither is what one moon tells the pen for the other.
    const checkpoint = !live.open && from.from !== 'moon'
    live.open = true
    live.chain = live.chain.then(async () => {
      if (checkpoint) await this.checkpointBefore(id, cwd, live)
      // A moon's turn is part of what the person's message did: its changes are counted with that message's.
      else if (from.from === 'moon') live.checkpoint ??= this.personCheckpoint(id)
      if (this.live.get(id) === live) hand()
    })
  }

  // --- the queue: messages typed while the assistant works ---------------------------------------------

  private queueOf(id: string): QueueState {
    let q = this.queues.get(id)
    if (!q) {
      q = EMPTY_QUEUE
      for (const stored of this.store.events(id)) q = foldQueue(q, stored.event)
      this.queues.set(id, q)
    }
    return q
  }

  /** Puts a message at the end of the queue. Its files are linked to the session now, so they are not cleaned up as leftovers. */
  private enqueue(id: string, input: UserInput): string {
    const row = this.requireSession(id)
    const context = this.contextOf(row, input.context)
    if (this.queueOf(id).items.length >= MAX_QUEUED) throw new Error('Too many messages are waiting. Send or remove one first.')
    this.store.linkAttachments(input.attachments.map((a) => a.id), id)
    const queueId = `q-${crypto.randomUUID()}`
    this.record(
      id,
      { type: 'queue.added', id: queueId, text: input.text, attachments: input.attachments, ...(context.length ? { context } : {}), model: row.model, effort: row.effort },
      this.live.get(id) ?? { text: '' }
    )
    return queueId
  }

  /** Sends a waiting message at once: straight away when nothing is running, else after the running turn has been stopped. */
  private sendNow(id: string, queueId: string): void {
    if (!this.queueOf(id).items.some((m) => m.id === queueId)) return
    const live = this.live.get(id)
    // Two Moons: the other moon works and the pen's own agent does not, so no turn of the pen's will end to send this one. The run is ended
    // here (a stop ends it, a plan's card is let go of) and the message goes at once. It begins a run of its own, or goes to the Planner.
    if (this.store.getSession(id)?.moons && this.busy(id) && live?.active !== true) {
      const held = this.queueOf(id).paused
      this.interrupt(id)
      // Stopping holds what waits, but "send now" is not a Stop: the rest goes on after this message, as in any other chat.
      if (!held && this.queueOf(id).paused) this.record(id, { type: 'queue.resumed' }, live ?? { text: '' })
      this.dispatch(id, queueId)
      return
    }
    if (!live || !this.busy(id)) {
      this.dispatch(id, queueId)
      return
    }
    live.sendNext = queueId
    this.interrupt(id)
  }

  /** Takes a message out of the queue and hands it to the agent, with the model and effort it was typed with. */
  private dispatch(id: string, queueId: string): void {
    const item = this.queueOf(id).items.find((m) => m.id === queueId)
    if (!item) return
    try {
      const live = this.runtime(id)
      this.record(id, { type: 'queue.sent', id: queueId }, live)
      const row = this.requireSession(id)
      const patch: Partial<Pick<SessionRow, 'model' | 'effort'>> = {}
      if (item.model && item.model !== row.model) patch.model = item.model
      if (item.effort !== undefined && item.effort !== row.effort) patch.effort = item.effort
      if (Object.keys(patch).length) {
        this.store.patchSession(id, patch)
        this.emitSummary(id)
      }
      this.toAgent(id, { text: item.text, attachments: item.attachments, ...(item.context ? { context: item.context } : {}) })
    } catch (err) {
      console.error('[core] could not send a waiting message', err)
    }
  }

  /**
   * When a turn ends, the queue moves. A message marked for "send now" goes first. Otherwise the next waiting message goes after a
   * finished turn, and a turn that was stopped or failed pauses the queue, so nothing is sent that the person did not expect.
   */
  private afterTurn(id: string, type: 'turn.completed' | 'turn.interrupted' | 'turn.failed' | 'turn.abandoned', limited = false): void {
    const live = this.live.get(id)
    if (live) live.active = false
    const sendNext = live?.sendNext
    if (live) live.sendNext = undefined
    // After the event that ended the turn has been delivered (and the files it made have been logged).
    queueMicrotask(() => {
      try {
        const row = this.store.getSession(id)
        if (!row || row.deletedAt !== null) return
        const q = this.queueOf(id)
        if (sendNext && q.items.some((m) => m.id === sendNext)) {
          this.dispatch(id, sendNext)
          return
        }
        // Two Moons: the pen's turn ended and the other moon takes over, so nothing waiting may go (nor anyone be told the chat is idle).
        if (type === 'turn.completed' && this.opts.moons?.penDone(id)) return
        if (!q.items.length || q.paused) return
        if (type !== 'turn.completed') this.record(id, { type: 'queue.paused' }, this.live.get(id) ?? { text: '' })
        else if (!this.busy(id)) this.dispatch(id, (q.items[0] as { id: string }).id)
      } catch (err) {
        console.error('[core] could not move the queue on', err)
      } finally {
        // After the queue has been paused above, so a wait for the limit replaces that pause and not the other way round.
        if (limited) void this.noteLimit(id)
        // Idle, with nothing sent on from the queue: whoever keeps an answer for this session may tell it now.
        try {
          if (this.opts.onIdle && !this.busy(id)) this.opts.onIdle(id, type)
        } catch (err) {
          console.error('[core] could not tell that a session is idle', err)
        }
      }
    })
  }

  /**
   * The vendor said it is at its limit. A line in the chat says so, with when it comes back when that is known. If messages are waiting and
   * it comes back soon (`LIMIT_WAIT_MAX_MS`), the queue is held until then and goes on by itself; later than that, or not known, it stays
   * paused and the person decides. A limit is not waited for twice: a message sent into it fails the same way and is not written again.
   */
  private async noteLimit(id: string): Promise<void> {
    try {
      const row = this.store.getSession(id)
      if (!row || row.deletedAt !== null) return
      let found: { resetsAt: number; window?: string } | null = null
      try {
        found = (await withLimitTimeout(this.opts.limit?.(row.vendor))) ?? null
      } catch {
        found = null
      }
      const now = this.now()
      if (found && found.resetsAt <= now) found = null
      const before = this.lastLimit.get(id)
      if (before && before.resetsAt === found?.resetsAt && now - before.at < 10 * 60_000) return
      this.lastLimit.set(id, { ...(found ? { resetsAt: found.resetsAt } : {}), at: now })
      const live = this.live.get(id) ?? { text: '' }
      this.record(id, { type: 'limit.hit', vendor: row.vendor, ...(found ? { resetsAt: found.resetsAt, ...(found.window ? { window: found.window } : {}) } : {}) }, live)
      const q = this.queueOf(id)
      if (!found || !q.items.length || found.resetsAt - now > LIMIT_WAIT_MAX_MS) return
      this.record(id, { type: 'queue.waiting', until: found.resetsAt }, live)
      this.armLimitTimer(id, found.resetsAt)
    } catch (err) {
      console.error('[core] could not write a limit', err)
    }
  }

  /** At the reset the held queue goes on, if it is still held for that time and nothing is running. */
  private armLimitTimer(id: string, until: number): void {
    clearTimeout(this.limitTimers.get(id))
    // A little after the reset, so the vendor has surely counted it.
    const timer = setTimeout(() => {
      this.limitTimers.delete(id)
      try {
        const row = this.store.getSession(id)
        if (!row || row.deletedAt !== null) return
        const q = this.queueOf(id)
        if (q.waitUntil !== until || !q.items.length || this.busy(id)) return
        this.queueAction(id, { type: 'resume' })
      } catch (err) {
        console.error('[core] could not send the waiting messages at the reset', err)
      }
    }, Math.max(0, until - this.now()) + LIMIT_GRACE_MS)
    this.limitTimers.set(id, timer)
  }

  private queueAction(id: string, action: QueueAction): void {
    this.requireSession(id)
    if (typeof action !== 'object' || action === null) throw new Error('Invalid queue action')
    const q = this.queueOf(id)
    const live = this.live.get(id) ?? { text: '' }
    const item = 'queueId' in action ? q.items.find((m) => m.id === action.queueId) : undefined
    switch (action.type) {
      case 'edit': {
        const edited = text(action.text, 'message', 200_000)
        if (!item) return
        if (!edited.trim() && !item.attachments.length && !item.context?.length) throw new Error('A waiting message cannot be empty. Remove it instead.')
        this.record(id, { type: 'queue.edited', id: item.id, text: edited }, live)
        return
      }
      case 'remove':
        if (item) this.record(id, { type: 'queue.removed', id: item.id }, live)
        return
      case 'now':
        if (item) this.sendNow(id, item.id)
        return
      case 'resume':
        if (q.paused) this.record(id, { type: 'queue.resumed' }, live)
        if (q.items[0] && !this.busy(id)) this.dispatch(id, q.items[0].id)
        return
      case 'clear':
        for (const m of q.items) this.record(id, { type: 'queue.removed', id: m.id }, live)
        return
      default:
        throw new Error('Invalid queue action')
    }
  }

  private deferTitle(row: SessionRow, text: string, agentId: string): void {
    if (row.lastSeq !== 0 || row.spawn || !this.opts.titler || text.trim().length < 3) return
    this.pendingTitles.set(agentId, { id: row.id, provisional: row.title, text })
  }

  /**
   * Asks a small model of the session's own vendor for a title and puts it in place of the first words. It is only ever a
   * nicety: if the model cannot be asked, takes too long, or answers with something that is not a title, nothing changes, and
   * if the person renamed the session in the meantime their name stays.
   */
  private async autoTitle(id: string, provisional: string, text: string): Promise<void> {
    const titler = this.opts.titler
    if (!titler) return
    try {
      const current = this.sessionRow(id)
      if (!current || current.title !== provisional) return
      const title = cleanTitle(await withTimeout(titler.title(current.vendor, text), NAMING_TIMEOUT_MS, 'Naming took too long.'))
      const row = this.store.getSession(id)
      if (!title || !row || row.deletedAt !== null || row.title !== provisional || title === provisional) return
      this.store.patchSession(id, { title })
      this.store.index(id, 'title', title)
      this.emitSummary(id)
    } catch (err) {
      console.error('[core] could not name a session', err)
    }
  }

  /** Saves the folder before a message. If it cannot be saved the message still goes, and the log says there is no checkpoint. */
  private async checkpointBefore(id: string, cwd: string, live: Live): Promise<void> {
    const snapshots = this.opts.snapshots
    if (!snapshots) return
    try {
      const checkpoint = await withTimeout(snapshots.take(id, cwd), CHECKPOINT_TIMEOUT_MS, 'Saving the folder took too long.')
      live.checkpoint = checkpoint
      this.record(id, { type: 'checkpoint.created', id: checkpoint }, live)
    } catch (err) {
      live.checkpoint = undefined
      const reason = err instanceof Error ? err.message : String(err)
      // The same reason on every message would be noise.
      if (this.lastCheckpointSkip(id) !== reason) this.record(id, { type: 'checkpoint.skipped', reason }, live)
    }
  }

  private lastCheckpointSkip(id: string): string | undefined {
    const events = this.store.events(id)
    for (let i = events.length - 1; i >= 0; i--) {
      const event = (events[i] as { event: LogEvent }).event
      if (event.type === 'checkpoint.skipped') return event.reason
      if (event.type === 'checkpoint.created') return undefined
    }
    return undefined
  }

  /** When a turn ends, what it changed in the folder is worked out and logged, behind any message that is waiting. */
  private finishCheckpoint(id: string): void {
    const live = this.live.get(id)
    if (!live) return
    live.open = false
    const from = live.checkpoint
    live.checkpoint = undefined
    const snapshots = this.opts.snapshots
    const cwd = this.store.getSession(id)?.cwd
    if (!from || !snapshots || !cwd) return
    live.chain = live.chain.then(async () => {
      try {
        const to = await withTimeout(snapshots.take(id, cwd), CHECKPOINT_TIMEOUT_MS, 'Saving the folder took too long.')
        const changes = await snapshots.changes(id, cwd, from, to)
        this.record(id, { type: 'checkpoint.summary', id: from, ...changes }, live)
      } catch (err) {
        // The summary is a convenience: without it the message simply shows no list of files.
        console.error('[core] could not summarise a turn', err)
      }
    })
  }

  /** Chat: when a turn ends, the files it wrote in the private folder are logged, so the answer can offer them. */
  private finishFiles(id: string): void {
    const live = this.live.get(id)
    const before = live?.filesBefore
    if (live) live.filesBefore = undefined
    if (!before || !live) return
    // After the event that ended the turn has been delivered, so the files come behind the answer.
    queueMicrotask(() => {
      try {
        const made = producedSince(before, scanFolder(this.chatDir(id)))
        if (made.files.length) this.record(id, { type: 'files.produced', ...made }, live)
      } catch (err) {
        console.error('[core] could not look for files made in a turn', err)
      }
    })
  }

  /** The conversation so far as plain text, for an assistant to read. */
  transcriptOf(id: string): string {
    this.requireSession(id)
    return this.transcript(id)
  }

  /** The folder a workflow started from this conversation works in: the project of a Develop session, the private folder of a chat. */
  workFolder(id: string): string {
    const row = this.requireSession(id)
    return row.mode === 'develop' && row.cwd ? row.cwd : this.scratchDir(id)
  }

  /** Writes what a workflow run did into the conversation it was started from. Nothing happens for a conversation that is gone. */
  recordWorkflow(id: string, event: Extract<LogEvent, { type: 'workflow.started' | 'workflow.finished' }>): void {
    if (!this.store.getSession(id)) return
    this.record(id, event, this.live.get(id) ?? { text: '' })
  }

  /** Writes what desktop control did into the conversation. Nothing happens for a conversation that is gone. */
  recordDesktop(id: string, event: Extract<LogEvent, { type: 'desktop.started' | 'desktop.action' | 'desktop.ended' }>): void {
    if (!this.store.getSession(id)) return
    this.record(id, event, this.live.get(id) ?? { text: '' })
  }

  /** What the assistant has not been told yet about workflows that ended since the person's last message. Read from the log. */
  private workflowNote(id: string): string {
    const notes: string[] = []
    const events = this.store.events(id)
    for (let i = events.length - 1; i >= 0; i--) {
      const event = (events[i] as { event: LogEvent }).event
      if (event.type === 'user.message') break
      // A run the assistant started handed its result to the assistant itself, when it ended.
      if (event.type !== 'workflow.finished' || event.startedBy === 'assistant') continue
      const result = event.status === 'completed' ? `finished. Its result:\n${(event.output ?? '').slice(0, 4000) || '(nothing)'}` : event.status === 'failed' ? `failed: ${event.error ?? 'it did not say why'}` : 'was stopped before it finished'
      notes.unshift(`[The workflow “${event.name}” that the user started from this conversation ${result}]`)
    }
    return notes.join('\n\n')
  }

  /** True when the folder was reverted after the person's latest message. Read from the log, so it survives a restart. */
  private revertedSince(id: string): boolean {
    const events = this.store.events(id)
    for (let i = events.length - 1; i >= 0; i--) {
      const type = (events[i] as { event: LogEvent }).event.type
      if (type === 'user.message') return false
      if (type === 'checkpoint.reverted') return true
    }
    return false
  }

  // --- checkpoints -----------------------------------------------------------------------------------

  /** The session's folder and snapshots, after checking that the checkpoint is one of this session's own. */
  private checkpointTarget(id: string, checkpointId: unknown): { cwd: string; snapshots: Snapshots; checkpoint: string; row: SessionRow } {
    const row = this.requireSession(id)
    const snapshots = this.opts.snapshots
    if (!snapshots) throw new Error('Checkpoints are not available.')
    if (row.mode !== 'develop' || !row.cwd) throw new Error('Only Develop sessions have checkpoints.')
    if (typeof checkpointId !== 'string' || !CHECKPOINT_ID.test(checkpointId)) throw new Error('Invalid checkpoint')
    const mine = this.store.events(id).some(({ event }) => (event.type === 'checkpoint.created' && event.id === checkpointId) || (event.type === 'checkpoint.reverted' && event.undoId === checkpointId))
    if (!mine) throw new Error('That checkpoint does not belong to this session.')
    return { cwd: row.cwd, snapshots, checkpoint: checkpointId, row }
  }

  /** The folder a Develop session works in. Only that folder is ever browsed: the window names a path inside it, never outside. */
  /** The folder a Develop session works in (its separate copy, when it has one). */
  projectFolder(id: string): string {
    return this.projectOf(id)
  }

  private projectOf(id: string): string {
    const row = this.requireSession(id)
    if (row.mode !== 'develop' || !row.cwd) throw new Error('Only Develop sessions have a project folder.')
    return row.cwd
  }

  /** The first place this session's folder was saved: how it was before the person's first message. */
  private firstCheckpoint(id: string): string | undefined {
    for (const { event } of this.store.events(id)) if (event.type === 'checkpoint.created') return event.id
    return undefined
  }

  /**
   * What differs now from before the session's first message. This is the net result, so a file the agent changed and then changed
   * back (or that a revert undid) is not in it, and what a command did is. It looks at the folder as it is, which is why it is asked
   * for when an answer ends and not while one is running.
   */
  private async netChanges(id: string): Promise<CheckpointChanges> {
    const row = this.requireSession(id)
    const snapshots = this.opts.snapshots
    if (!snapshots || row.mode !== 'develop' || !row.cwd) return { files: [], more: 0 }
    const first = this.firstCheckpoint(id)
    if (!first) return { files: [], more: 0 }
    const now = await withTimeout(snapshots.take(id, row.cwd), CHECKPOINT_TIMEOUT_MS, 'Saving the folder took too long.')
    return snapshots.changes(id, row.cwd, first, now)
  }

  /** The files that changed between two of this session's checkpoints (`to` null: up to now), with their lines. */
  private async review(id: string, from: string, to: string | null): Promise<CheckpointReview> {
    const start = this.checkpointTarget(id, from)
    if (to !== null) this.checkpointTarget(id, to)
    return start.snapshots.diffs(id, start.cwd, from, to)
  }

  /** Puts only some files back as they were at a checkpoint, the way a revert does for all of them, and can be undone the same way. */
  private async discardFiles(id: string, checkpointId: string, paths: string[]): Promise<{ restored: number; removed: number; undoId: string }> {
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 1000 || paths.some((p) => typeof p !== 'string' || p.length === 0 || p.length > 1000)) throw new Error('Invalid files')
    const { cwd, snapshots, checkpoint, row } = this.checkpointTarget(id, checkpointId)
    const live = this.live.get(id)
    if (live?.open || row.status !== 'idle') throw new Error('Wait for the answer to finish, or stop it, before discarding changes.')
    this.requireNoHelperWorking(id)
    await live?.chain
    const result = await snapshots.discard(id, cwd, checkpoint, paths)
    // Logged as a revert: the timeline says what was put back, offers to undo it, and the agent is told its files moved.
    this.record(id, { type: 'checkpoint.reverted', id: checkpoint, ...result }, live ?? { text: '' })
    if (live) live.reverted = true
    return result
  }

  /** A helper that shares the folder is part of what a revert puts back, so none may be writing to it while that happens. */
  private requireNoHelperWorking(id: string): void {
    for (const child of this.store.listChildren(id)) {
      if (child.spawn?.folder === 'same' && this.busy(child.id)) throw new Error('A helper is working in this folder. Stop it first.')
    }
  }

  private async revertPreview(id: string, checkpointId: string): Promise<CheckpointChanges> {
    const { cwd, snapshots, checkpoint } = this.checkpointTarget(id, checkpointId)
    return snapshots.preview(id, cwd, checkpoint)
  }

  private async revert(id: string, checkpointId: string): Promise<{ restored: number; removed: number; undoId: string }> {
    const { cwd, snapshots, checkpoint, row } = this.checkpointTarget(id, checkpointId)
    const live = this.live.get(id)
    if (live?.open || row.status !== 'idle') throw new Error('Wait for the answer to finish, or stop it, before reverting.')
    this.requireNoHelperWorking(id)
    // A summary that is still being worked out must not run against the folder as it is being put back.
    await live?.chain
    const result = await snapshots.restore(id, cwd, checkpoint)
    this.record(id, { type: 'checkpoint.reverted', id: checkpoint, ...result }, live ?? { text: '' })
    // With no agent running yet, the log says it: the next one to start reads it (see `revertedSince`).
    if (live) live.reverted = true
    return result
  }

  /**
   * Answers that arrive after Celeste restarted have no running agent to receive them. Until real
   * vendors can resume a session, the answer goes in as a message that starts a new turn.
   */
  private resume(id: string, message: string): void {
    const live = this.runtime(id)
    live.active = true
    this.record(id, { type: 'user.message', text: message, attachments: [] }, live)
    live.session.send({ text: message, attachments: [] })
  }

  private respondApproval(id: string, requestId: string, answer: ApprovalAnswer): void {
    this.requireSession(id)
    const waiting = this.toolApprovals.get(requestId)
    if (waiting && waiting.sessionId === id) {
      this.toolApprovals.delete(requestId)
      // "Try again" is a no that carries words. Only a card that offers it can be answered that way, and the words are cut to a sane size.
      const again = answer.allow !== true && waiting.proposal?.kind === 'workflow' && waiting.proposal.retry && typeof answer.again === 'string' ? answer.again.trim().slice(0, MAX_AGAIN) : ''
      this.record(id, { type: 'approval.resolved', requestId, allow: answer.allow === true, ...(again ? { again: true } : {}) }, { text: '' })
      waiting.resolve({ allow: answer.allow === true, always: answer.allow === true && answer.always === true, ...(answer.allow === true && typeof answer.minutes === 'number' ? { minutes: answer.minutes } : {}), ...(again ? { again } : {}) })
      return
    }
    const live = this.live.get(id)
    this.record(id, { type: 'approval.resolved', requestId, allow: answer.allow === true }, live ?? { text: '' })
    if (answer.allow && answer.always) {
      // "Don't ask again" in a helper goes as far as the chat that started it allows, and no further.
      const row = this.store.getSession(id)
      // Two reviews only look, so nothing loosens that chat.
      const approval = row?.spawn ? row.spawn.ceiling : row?.moons?.pattern === 'reviews' ? 'plan' : 'auto'
      this.store.patchSession(id, { approval })
      this.moonFollows(id, approval)
      this.emitSummary(id)
    }
    if (live?.pending.delete(requestId)) live.session.respond(requestId, { allow: answer.allow === true, always: answer.always === true })
    else this.resume(id, answer.allow ? 'Yes, go ahead.' : 'No, do not do that.')
  }

  private respondAsk(id: string, requestId: string, answers: AskAnswers): void {
    this.requireSession(id)
    const live = this.live.get(id)
    this.record(id, { type: 'ask.answered', requestId, answers }, live ?? { text: '' })
    if (live?.pending.delete(requestId)) live.session.respond(requestId, answers)
    else {
      const summary = Object.entries(answers)
        .map(([question, answer]) => `${question} ${Array.isArray(answer) ? answer.join(', ') : answer}`)
        .join('\n')
      this.resume(id, summary || 'Go ahead.')
    }
  }

  /** One line in the chat for something the assistant changed in Celeste itself with a light tool. Not part of what the assistant is told. */
  noteChange(sessionId: string, text: string): void {
    if (!this.store.getSession(sessionId)) return
    this.record(sessionId, { type: 'app.changed', text: text.slice(0, 300) }, { text: '' })
  }

  /** Raises an approval card in the session for something that is not the agent's own tool, and waits. */
  requestApproval(sessionId: string, request: { kind: ToolKind; title: string; detail?: string; short?: string }, over?: AbortSignal): Promise<boolean> {
    return this.ask(sessionId, request, over).then((a) => a.allow)
  }

  /**
   * The same card with a third button: yes for this chat, yes for good, or no. `choices` are the words on the first two. Used where a yes can be
   * remembered (the browser's sites).
   */
  requestChoice(sessionId: string, request: { kind: ToolKind; title: string; detail?: string; choices: ApprovalChoices }): Promise<'once' | 'always' | 'deny'> {
    return this.ask(sessionId, request).then((a) => (!a.allow ? 'deny' : a.always ? 'always' : 'once'))
  }

  /**
   * The same card with a slider for how long (minutes). Resolves with the minutes the person left it at, or null for no. Used by desktop
   * control, whose yes lasts a while.
   */
  requestTimed(sessionId: string, request: { kind: ToolKind; title: string; detail?: string; slider: ApprovalSlider }): Promise<number | null> {
    return this.ask(sessionId, request).then((a) => (a.allow ? Math.min(Math.max(request.slider.max, request.slider.until ?? 0), Math.max(request.slider.min, a.minutes ?? request.slider.value)) : null))
  }

  /**
   * A card that shows what the assistant wants to add (a workflow, a plugin) with its own buttons (src/shared/agent.ts, ApprovalProposal).
   * `detail` must say the same in plain words, since the phone draws only that. Resolves with 'accept', 'deny', or 'again' with what the
   * person typed (a workflow's Try again). Stop, or the end of the turn, is a 'deny' and changes nothing.
   */
  requestProposal(sessionId: string, request: { title: string; detail: string; proposal: ApprovalProposal }): Promise<{ answer: 'accept' | 'deny' } | { answer: 'again'; text: string }> {
    return this.ask(sessionId, { kind: 'other', title: request.title, detail: request.detail, proposal: request.proposal }).then((a) => (a.allow ? { answer: 'accept' } : a.again ? { answer: 'again', text: a.again } : { answer: 'deny' }))
  }

  /** `short`: the same question for a bar, which has no room for more. Once `over` is aborted, nobody waits for the answer and it is a no. */
  private ask(sessionId: string, request: { kind: ToolKind; title: string; detail?: string; short?: string; choices?: ApprovalChoices; slider?: ApprovalSlider; proposal?: ApprovalProposal }, over?: AbortSignal): Promise<ToolAnswer> {
    if (over?.aborted) return Promise.resolve({ allow: false, always: false })
    const requestId = `tool-${crypto.randomUUID()}`
    // Not tied to the running agent: the answer goes to whoever is waiting, not to the vendor.
    this.record(sessionId, { type: 'approval.requested', requestId, kind: request.kind, title: request.title, detail: request.detail, ...(request.choices ? { choices: request.choices } : {}), ...(request.slider ? { slider: request.slider } : {}), ...(request.proposal ? { proposal: request.proposal } : {}) }, { text: '' })
    return new Promise((resolve) => {
      const gone = () => {
        if (this.toolApprovals.has(requestId) && this.store.getSession(sessionId)) this.respondApproval(sessionId, requestId, { allow: false })
      }
      over?.addEventListener('abort', gone, { once: true })
      this.toolApprovals.set(requestId, {
        sessionId,
        resolve: (answer) => {
          over?.removeEventListener('abort', gone)
          resolve(answer)
        },
        ...(request.proposal ? { proposal: request.proposal } : {}),
        ...(request.short ? { short: request.short } : {})
      })
    })
  }

  /**
   * The question in a chat that waits for the person, the oldest first, in few words: for the bar of a big task, where nobody looks at the chat. One that
   * asks for several things is several questions here, one after another. A workflow or a plugin that is proposed has to be looked at, so that is none.
   */
  waiting(sessionId: string): VoiceQuestion | null {
    const pending = this.live.get(sessionId)?.pending
    for (const [requestId, { sessionId: of, event, answers }] of this.asked) {
      const own = this.toolApprovals.get(requestId)
      if (of !== sessionId || (!own && !pending?.has(requestId))) continue
      if (event.type === 'approval.requested') {
        if (event.proposal) return null
        const detail = event.detail?.replace(/\s+/g, ' ').trim()
        return { id: requestId, text: (own?.short ?? `Allow “${event.title}”?${detail ? ` ${detail}` : ''}`).slice(0, MOST_ASKED) }
      }
      const n = event.questions.findIndex((q) => !(q.question in answers))
      const q = event.questions[n]
      if (q) return { id: `${requestId}#${n}`, text: q.question.replace(/\s+/g, ' ').slice(0, MOST_ASKED), options: q.options.slice(0, 12).map((o) => o.label.slice(0, 100)) }
    }
    return null
  }

  /** The person's answer to that, from the bar or with their voice. Nothing happens when it was answered already. */
  answerWaiting(sessionId: string, id: string, answer: VoiceAnswer): void {
    if (this.waiting(sessionId)?.id !== id) return
    const requestId = id.replace(/#\d+$/, '')
    const q = this.asked.get(requestId)
    if (!q) return
    if (q.event.type === 'approval.requested') {
      if ('yes' in answer) this.respondApproval(sessionId, requestId, { allow: answer.yes })
      return
    }
    const part = q.event.questions[Number(id.slice(requestId.length + 1))]
    if (!part) return
    const words = 'words' in answer ? answer.words : answer.yes ? 'Yes' : 'No'
    q.answers[part.question] = chosen(words, part.options.map((o) => o.label), part.multiSelect)
    if (q.event.questions.every((p) => p.question in q.answers)) this.respondAsk(sessionId, requestId, q.answers)
    // The next part of it.
    else this.opts.onQuestion?.(sessionId)
  }

  /** How a session asks before the agent acts: for the browser, whether going to a new site asks. */
  approvalOf(sessionId: string): ApprovalMode {
    return this.store.getSession(sessionId)?.approval ?? 'auto'
  }

  /** How many questions in a session wait for the person: the agent's own approvals and questions, and Celeste's cards. */
  pendingApprovals(sessionId: string): number {
    let n = this.live.get(sessionId)?.pending.size ?? 0
    for (const waiting of this.toolApprovals.values()) if (waiting.sessionId === sessionId) n++
    return n
  }

  /** Says no to every approval a session is waiting on, so the calls behind them finish instead of hanging. */
  private declineToolApprovals(sessionId: string): void {
    for (const [requestId, waiting] of [...this.toolApprovals]) {
      if (waiting.sessionId !== sessionId) continue
      this.toolApprovals.delete(requestId)
      waiting.resolve({ allow: false, always: false })
    }
  }

  /** The end of a background command's output, from the file the program named in this chat's log. */
  private backgroundOutput(id: string, taskId: unknown): { text: string; truncated: boolean } {
    this.requireSession(id)
    if (typeof taskId !== 'string' || !taskId || taskId.length > 100) throw new Error('Invalid command')
    this.flushBurst(id)
    const file = outputFileFor(this.store.events(id), taskId)
    if (!file) throw new Error('There is no output to show for that command.')
    return readTail(file)
  }

  /** Stops one background command. The assistant that started it ends it, and says so with a `background.finished` of status stopped. */
  private async stopBackground(id: string, taskId: unknown): Promise<void> {
    this.requireSession(id)
    if (typeof taskId !== 'string' || !taskId || taskId.length > 100) throw new Error('Invalid command')
    const stop = this.live.get(id)?.session.stopBackground
    if (!stop) throw new Error('That command is not running any more.')
    await stop.call(this.live.get(id)?.session, taskId)
  }

  private interrupt(id: string): void {
    const row = this.requireSession(id)
    this.pendingTitles.delete(id)
    if (row.moons) this.pendingTitles.delete(row.moons.childId)
    this.declineToolApprovals(id)
    this.opts.onSessionStopped?.(id)
    const live = this.live.get(id)
    // Two Moons: while the other moon works the pen runs nothing. It is not interrupted then, so that a message sent next is not what gets stopped.
    if (live && (live.active === true || !this.requireSession(id).moons)) {
      void live.session.interrupt()
      return
    }
    // After a restart a session can still show as waiting, with nothing running to stop. Looked at again here: a Two Moons run ends when
    // it is stopped, and that made the chat idle.
    if (this.requireSession(id).status !== 'idle') this.record(id, { type: 'turn.interrupted', turnId: 'stopped' }, { text: '' })
  }

  // --- deleting --------------------------------------------------------------------------------------

  private stopRuntime(id: string): void {
    this.flushBurst(id)
    this.pendingTitles.delete(id)
    const live = this.live.get(id)
    if (!live) return
    void live.session.interrupt()
    void live.session.close()
    this.live.delete(id)
  }

  /** `at`: the moment of the delete. A chat's helpers are deleted with it at the same moment, so Undo knows which ones to bring back. */
  private remove(id: string, at = this.now()): void {
    this.requireSession(id)
    clearTimeout(this.limitTimers.get(id))
    this.limitTimers.delete(id)
    this.declineToolApprovals(id)
    // Stops the helpers that are working for it, and says in its log that they were stopped (while the log can still be written).
    this.opts.onSessionStopped?.(id)
    for (const child of this.store.listChildren(id)) this.remove(child.id, at)
    this.stopRuntime(id)
    this.store.patchSession(id, { deletedAt: at })
    this.opts.push({ type: 'removed', id })
    this.undoTimers.set(
      id,
      setTimeout(() => {
        this.undoTimers.delete(id)
        if (this.store.getSession(id)?.deletedAt != null) this.purge(id)
      }, this.undoMs)
    )
  }

  private restore(id: string): SessionSummary | null {
    const row = this.store.getSession(id)
    if (!row || row.deletedAt === null) return null
    clearTimeout(this.undoTimers.get(id))
    this.undoTimers.delete(id)
    this.store.patchSession(id, { deletedAt: null })
    // A turn that was running when it was deleted ended with it, and its end was dropped: say so, or it would show as working for ever.
    if (row.status !== 'idle') this.record(id, { type: 'turn.abandoned' }, { text: '' })
    const summary = this.emitSummary(id) ?? null
    // The helpers that went with it come back with it; one the person deleted on its own earlier stays deleted.
    for (const child of this.store.listChildren(id, true)) if (child.deletedAt === row.deletedAt) this.restore(child.id)
    return summary
  }

  /**
   * A chat with no project folder still gives its agent somewhere to work: a private folder of its own, so a file it writes
   * lands there and not in whatever folder Celeste was started from. It is made when first needed and removed with the session.
   */
  private chatDir(id: string): string {
    // A chat's helpers work in its folder: a file one writes is where the assistant and the person look for it.
    return join(this.opts.dataDir, 'chats', this.store.getSession(id)?.spawn?.parentId ?? id)
  }

  private scratchDir(id: string): string {
    const dir = this.chatDir(id)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  private purge(id: string): void {
    this.stopRuntime(id)
    this.queues.delete(id)
    clearTimeout(this.undoTimers.get(id))
    this.undoTimers.delete(id)
    for (const row of this.store.purgeSession(id)) this.opts.files.remove(row.file)
    this.opts.snapshots?.forget(id)
    try {
      rmSync(join(this.opts.dataDir, 'chats', id), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch {
      // A program may still hold the folder on Windows; what is left is a few files in Celeste's own data folder.
    }
  }

  private removeAll(): string[] {
    const ids = [...this.store.listSessions().map((s) => s.id), ...this.store.listDeleted().map((s) => s.id)]
    for (const id of ids) {
      this.purge(id)
      this.opts.push({ type: 'removed', id })
    }
    return ids
  }

  // --- drafts and attachments -----------------------------------------------------------------------

  /** The files and folders added to a message, checked: only Develop sessions have a project, and a path is only ever inside it. */
  private contextOf(row: { mode: SessionMode; cwd?: string }, value: unknown): ContextRef[] {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > MAX_CONTEXT) throw new Error('Invalid files for the message')
    if (value.length > 0 && (row.mode !== 'develop' || !row.cwd)) throw new Error('Only Develop sessions have project files to add.')
    const refs: ContextRef[] = []
    for (const item of value as Partial<ContextRef>[]) {
      if (typeof item?.path !== 'string' || item.path.length === 0 || item.path.length > 1000 || (item.kind !== 'file' && item.kind !== 'dir')) throw new Error('Invalid files for the message')
      // A name that leaves the project is refused here, before anything reads it.
      const parts = item.path.split(/[\\/]+/)
      if (parts.some((p) => p === '..' || /^[a-z]:$/i.test(p)) || item.path.includes('\0')) throw new Error('Invalid files for the message')
      refs.push({ path: item.path, kind: item.kind })
    }
    return refs
  }

  private setDraft(key: string, draft: DraftState | null): void {
    if (typeof key !== 'string' || !/^(home:(chat|develop)|[\w-]{1,80})$/.test(key)) throw new Error('Invalid draft')
    if (!draft || (draft.text === '' && draft.attachments.length === 0 && !draft.context?.length)) {
      this.store.setDraft(key, null)
      return
    }
    if (typeof draft.text !== 'string' || draft.text.length > 200_000 || !Array.isArray(draft.attachments) || draft.attachments.length > MAX_ATTACHMENTS) {
      throw new Error('Invalid draft')
    }
    // A draft is not tied to a session yet, so only the shape of what was added is checked here; Send checks it against the project.
    const context = this.contextOf({ mode: 'develop', cwd: '.' }, draft.context)
    this.store.setDraft(key, { text: draft.text, attachments: draft.attachments as AttachmentInfo[], ...(context.length ? { context } : {}) })
  }

  private saveAttachment(file: NewAttachment): AttachmentInfo {
    const name = text(file.name, 'file name', 300).replace(/[\u0000-\u001f]/g, '').trim() || 'file'
    const mime = text(file.mime, 'file type', 120) || 'application/octet-stream'
    if (!(file.data instanceof ArrayBuffer) || file.data.byteLength > MAX_ATTACHMENT_BYTES) throw new Error('That file is too large')
    // Only kinds that cannot run keep their extension, so a file named .exe is stored inert.
    const ext = attachmentExtension(name, mime)
    const id = crypto.randomUUID()
    const { file: stored, url } = this.opts.files.save(id, ext, mime, file.data)
    const row: AttachmentRow = {
      id,
      sessionId: null,
      name,
      mime,
      bytes: file.data.byteLength,
      file: stored,
      ...(file.width ? { width: Math.round(file.width) } : {}),
      ...(file.height ? { height: Math.round(file.height) } : {}),
      createdAt: this.now()
    }
    this.store.insertAttachment(row)
    return { id, name, mime, size: row.bytes, url, ...(row.width ? { width: row.width } : {}), ...(row.height ? { height: row.height } : {}) }
  }

  private dropAttachment(row: AttachmentRow): void {
    this.store.deleteAttachment(row.id)
    this.opts.files.remove(row.file)
  }
}
