/*
 * The voice screen's side in Core (docs/plans/VOICE_CONTROL_PLAN.md): the windows to choose from, Start, Stop, and what comes back from the bar. Nothing
 * here is a tool, so an assistant cannot start any of it.
 *
 * One go lasts from Start to Stop, and as long as it lasts the person can talk or write, also while something is being done. The computer passes between
 * the two who can do something with it, and the bar stays where it is:
 *
 * - The quick hands (control.ts), in one window and with a Gemini key. Gemini is told the names of what is there, and works out what to press. It
 *   takes a second or two, and no picture is sent. What is too big for them they pass on, after asking.
 * - An assistant that sees the screen, for a big task. It works in a chat of its own or in the chat where it was asked for, has the same tools and is
 *   held to the same rules as any assistant that uses the computer; only the question "may I?" was answered by pressing Start. When it has finished, the
 *   person has the computer again and can ask for the next thing, which goes to the same chat. Meanwhile Gemini talks with them (talker.ts).
 *
 * With `beside` (section 20) nothing is handed over. The quick hands stay, also with the whole computer, and the assistant does a big task beside them:
 * they take turns with the mouse, and the person always goes first. The two tell each other only what they need, in a line or two.
 *
 * When they only write, Google gets nothing but what the quick hands need, and what is written goes straight to the assistant.
 *
 * It can also be about a phone and not about this computer (section 7.2): then the hands are on that phone (phone-hands.ts), and nobody is there for what
 * is big. The person begins that at the computer, and the phone asks them there. Or they begin it on the phone itself, which says so with `go`; then it
 * is also the remote, and nothing is seen of it at the computer.
 *
 * A paired phone can be the remote (`remote`, section 7.1): then it is there that they write, talk, answer and press Continue, and only from the phone that
 * began. The bar at the computer says which one it is. It can stop it and answer its questions, but it has no field and no microphone. On the phone they
 * hold a button while they talk, and its voice is heard there and not at the computer, unless they switched it off on that phone.
 */

import type { CreateSessionInput, VoiceApi } from '@shared/api'
import type { SendMode } from '@shared/queue'
import type { AttachmentInfo } from '@shared/agent'
import { describeScope, type DesktopScope } from '@shared/desktop'
import type { PhoneRemote, PhoneRemoteAsk, PhoneRemoteInfo, PhoneTalk, PhoneVoicePush } from '@shared/phone'
import type { PhoneHandsAsk, PhoneHandsNext } from '@shared/phone-hands'
import { packVoice } from '@shared/phone-hear'
import { decided, meansStop, saysYes, VOICE_LIMITS, VOICE_TEXT, type EarHow, type VoiceAnswer, type VoiceAsk, type VoiceFrom, type VoiceHelper, type VoiceHow, type VoiceNow, type VoiceQuestion, type VoiceState, type VoiceTalk, type VoiceTask } from '@shared/voice'
import { timeText } from '@shared/when'
import type { DesktopControl, DesktopHost, EndedBy, Job as DesktopJob, Person } from '../desktop/control'
import { VoiceControl, type Beside } from './control'
import { beforeLine, jobLine, lastWords } from './job'
import { knownLine, whyNotKept, withKnown, type Known } from './known'
import type { VoiceTime } from './times'
import type { VoiceSaid } from './words'
import { Past } from './past'
import { lookUp, type WebLook } from '../web/look'
import { GeminiLive, type GeminiLiveDeps, type Part, type Resting } from './live'
import { PHONE_PACE, PhoneHands, phoneKeys } from './phone-hands'
import { PhoneVoice } from './phone-voice'
import { Talker } from './talker'

/** What a big task needs of the chats. */
export interface VoiceChats {
  /** `ready`: the one that was made for this with `reserve`, if it is still there. */
  create(input: CreateSessionInput, ready: string | null): string
  /** A chat that nobody sees, whose assistant starts now. Nothing is sent to it. */
  reserve(input: CreateSessionInput): string
  /** It was not needed. */
  release(id: string): void
  /** Starts the assistant of a chat that is there. */
  prepare(id: string): void
  /** Gives the task to the chat's assistant. `extra`: what it is told besides the person's words. Throws a sentence when it cannot. */
  begin(id: string, text: string, extra: string, files: AttachmentInfo[]): void
  /** Why this chat cannot take a big task now, or null. Throws when there is no such chat. */
  refuses(id: string): string | null
  /** Something about the task that is running. `extra` as in `begin`. */
  say(id: string, text: string, extra: string, mode: SendMode, files: AttachmentInfo[]): void
  /** Whether it takes a message into the turn that is running. */
  steers(id: string): boolean
  stop(id: string): void
  /** A chat that was made for a task that did not begin. */
  drop(id: string): void
  lastAnswer(id: string): string
  /** What the person has answered to the assistant's questions there. */
  answers?(id: string): string[]
  /** The model's name, for the person to read. */
  model?(id: string): string | null
}

/** The paired phones, to be controlled themselves. */
export interface VoicePhones {
  /** Those that can be reached now. */
  list(): { id: string; name: string }[]
  /** The person is asked on that phone. Gives null when they said yes, and otherwise why it cannot be. */
  ask(phone: string, go: string): Promise<string | null>
  /** Nobody waits for that any more. */
  withdraw(go: string, why: string): void
}

/** The microphone and the loudspeaker (src/main/voice/ear.ts). */
export interface VoiceEar {
  /** Gives why it cannot hear, or null. */
  listen(how: EarHow | null): Promise<string | null>
  play(piece: Uint8Array): void
  hush(): void
  /** Closes the bar's field, unless something is written in it. */
  leaveField(): Promise<void>
}

export interface VoiceServiceDeps {
  desktop: DesktopControl
  host: Pick<DesktopHost, 'unsupported' | 'windows' | 'field'> & VoiceEar & { /** Whether the computer is locked. */ locked?(): Promise<boolean> }
  chats: VoiceChats
  /** Not there: no phone can be controlled. */
  phones?: VoicePhones
  /** Who does the big tasks that are asked for from a phone, where no model is chosen, with the vendor's name. Null: nobody can. */
  helper?(): Promise<{ helper: VoiceHelper; vendor: string } | null>
  /** Programs that are never touched: Settings, Desktop control. */
  never(): string[]
  /** The saved Gemini key. */
  key(): Promise<string | null>
  /** How the person wants to talk to it, which is remembered. */
  talk(): VoiceTalk
  setTalk(patch: Partial<VoiceTalk>): void
  /** What they told about themself before, for the assistant that does the big tasks. */
  known?(): Known[]
  keep?(list: Known[]): void
  /** How long something took, for the list of times on this computer. */
  times?(time: VoiceTime): void
  /** What was said and what came of it, in words. Only when Celeste runs from its source code. */
  words?(said: VoiceSaid): void
  /** Celeste's own hidden search, for quick questions about the web. */
  web?: WebLook
  /** Something began, went on or is over. */
  changed(now: VoiceNow): void
  /** Its voice, for the phone that is the remote. */
  speak?(phone: string, piece: PhoneVoicePush): void
  clock?: (ms: number) => string
  /** App checks use a stand-in for Google. */
  url?: string
  limits?: Partial<Record<'idleMs' | 'replyMs' | 'finishMs' | 'talkLostMs' | 'taskOverMs' | 'graceMs' | 'meetMs', number>>
}

type Target = { kind: 'window' | 'app'; windowId: number }

interface Job {
  wish: string
  /** When it was asked for. */
  at: number
  /** It gave the computer back. Its turn in the chat ends a little later. */
  ended: boolean
  doing: string
  /** The question that waits, and that the person was told of: which one it is, or ''. */
  asks: string
  /** They said something to the assistant, and wait for its answer. */
  told: boolean
  /** The person stopped it, so nobody has to tell them that. */
  halted: boolean
  /** It goes on beside the person, who has the computer. */
  beside: boolean
}

interface Go {
  /** The person has the computer under this name, which is no chat's. */
  id: string
  /** The phone that it is asked for from, or null: this computer. */
  from: VoiceFrom | null
  /** What they say on that phone. */
  voice: PhoneVoice | null
  /** Its voice is heard on that phone. */
  aloud: boolean
  /** Which of the things that it says comes now (`PhoneVoicePush.at`). */
  says: number
  scope: DesktopScope
  /** The hands are on this phone, and not at the computer. */
  phone: PhoneHands | null
  helper: VoiceHelper | undefined
  /** The quick hands do what they can. */
  quick: boolean
  /** They stay when there is a big task, and an assistant does that beside them. */
  beside: boolean
  /** The last big task that was asked for, so that the next one waits until that has begun. */
  begins: Promise<unknown>
  /** What stands over the bar about the big task, and when that goes away. */
  task: VoiceTask | null
  fade: ReturnType<typeof setTimeout> | undefined
  /** There is a Gemini key, so there is somebody to talk to. */
  can: boolean
  /** Where the big tasks are done: given with Start, or made for the first one. */
  chat: string | null
  /** The chat for the first one, which nobody sees yet: its assistant is started, or starting (see `prepare`). */
  ready: string | null
  /** Files that go with the next thing they ask for. */
  files: AttachmentInfo[]
  /** What was said since Start, for whoever was not there. */
  past: Past
  control: VoiceControl | null
  talker: Talker | null
  job: Job | null
  /** What the bar shows while nothing is done. */
  rest: VoiceState
  muted: boolean
  /** There is no microphone, or nobody who listens. */
  deaf: boolean
  noises: number
  /** Whoever hears what is being said now. */
  hears: VoiceControl | Talker | null
  /** The newest wish: an older one that still waits for its turn is left. */
  newest: object | null
  timer: ReturnType<typeof setTimeout> | undefined
  brief: ReturnType<typeof setTimeout> | undefined
  /** Woken when an assistant's turn has ended. */
  waiting: (() => void)[]
  /** The mouse was moved at the computer while a phone has it, and this is shown until somebody presses Continue. */
  held: VoiceState | null
  over: boolean
}

/** A press on Yes that comes this soon after the question before was answered was meant for that one: the next question is in the same place. */
const HASTY_MS = 500
/** How long a new wish waits for the assistant to finish what it writes about the last one. */
const FINISH_MS = 6_000
/** How long Gemini waits to hear whether a big task could begin. After that it says that it did, and what went wrong is told later. */
const BEGIN_MS = 700
const STOP_MS = 5_000
/** How long a phone that has begun by itself may ask before it is known here. */
const MEET_MS = 12_000
const MOST_SOUND = 64_000
const NEXT: Record<VoiceHow, VoiceHow> = { free: 'press', press: 'write', write: 'free' }

const validTarget = (t: { kind: string; windowId?: unknown } | undefined): t is Target => (t?.kind === 'window' || t?.kind === 'app') && Number.isInteger(t.windowId)
const newChat = ({ vendor, model, effort, approval }: VoiceHelper, title: string): CreateSessionInput => ({ vendor, model, effort, approval, mode: 'voice', title })
/** The window and the phone's part of Core give them as they were saved, so only the shape is looked at. */
const validFiles = (files: unknown): files is AttachmentInfo[] => Array.isArray(files) && files.length <= VOICE_LIMITS.mostFiles && files.every((f) => typeof f?.id === 'string' && typeof f.name === 'string')
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const cut = (s: string, most: number) => (s.length > most ? `${s.slice(0, most).trimEnd()}…` : s)
/** The first words, for the chat's name until its assistant finds a better one. */
const firstWords = (s: string) => (oneLine(s).length <= 60 ? oneLine(s) : oneLine(s).slice(0, 61).replace(/\s+\S*$/, '').slice(0, 60))
const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

export class VoiceService {
  private go: Go | null = null
  private beginning = false
  private state: VoiceState | null = null
  /** The chat of the last big task: the screen still shows how that ended. */
  private chat: string | null = null
  /** A message that stops the turn is on its way: the computer is not taken away for that. */
  private telling = false
  /** When a question of a big task was last answered. */
  private answeredAt = 0
  /** The last words of what a phone had, for that phone. */
  private last: { phone: string; words: string } | null = null
  /** The phone that is controlled, or is being asked whether it may be. */
  private phone: PhoneHands | null = null
  /** How the last one ended, for a phone that was busy just then. */
  private left: { go: string; why: string } | null = null
  /** The models whose limit is used up. Kept here, so that starting again does not ask them again. */
  private readonly resting: Resting = new Map()
  private readonly unhinted: NonNullable<GeminiLiveDeps['unhinted']> = new Set()

  constructor(private readonly deps: VoiceServiceDeps) {}

  readonly api: VoiceApi = {
    'voice.windows': async () => {
      const unsupported = await this.deps.host.unsupported()
      if (unsupported) throw new Error(unsupported)
      return this.windows()
    },
    'voice.phones': () => this.deps.phones?.list().map(({ id, name }) => ({ id, name })) ?? [],
    'voice.begin': (ask) => this.begin(ask, null),
    'voice.say': (text) => {
      if (typeof text !== 'string' || !text.trim() || text.length > VOICE_LIMITS.maxTask) throw new Error('The request was not valid.')
      if (!this.go) throw new Error(VOICE_TEXT.remoteOver)
      if (this.go.from) throw new Error(VOICE_TEXT.remoteBusy(this.go.from.name))
      // They write in Celeste now. The field of the bar would keep the keyboard, and nothing is pressed while it is open.
      void this.deps.host.leaveField().catch(() => undefined)
      this.write(this.go, text.trim())
    },
    'voice.files': (files) => {
      if (!this.go) throw new Error(VOICE_TEXT.remoteOver)
      if (this.go.from) throw new Error(VOICE_TEXT.remoteBusy(this.go.from.name))
      this.attach(this.go, files)
    },
    'voice.talk': (patch) => this.setTalk(patch),
    'voice.stop': () => {
      if (this.go) this.deps.desktop.stop('You stopped it.')
      // The phone still asks whether it may be controlled.
      else if (this.phone) this.deps.phones?.withdraw(this.phone.go, VOICE_TEXT.stoppedAsking)
    },
    'voice.now': () => this.now()
  }

  private now(): VoiceNow {
    const { go } = this
    return { on: !!go, state: go?.held ?? this.state, sessionId: go ? go.chat : this.chat, ...(go?.from ? { by: go.from.name } : {}), ...(go?.scope.kind === 'phone' ? { phone: go.scope.name } : {}), ...(go?.files.length ? { files: go.files } : {}), ...(go?.task ? { task: { ...go.task } } : {}) }
  }

  private tell(state: VoiceState | null = this.state): void {
    this.state = state
    this.deps.changed(this.now())
  }

  // --- a phone as the remote --------------------------------------------------------------------------

  /** What paired phones may do here. Only the one that began can write, answer and press Continue. Any of them can stop it. */
  readonly remote = {
    /** How it is, as far as this phone may know it. */
    now: (phone: string): PhoneRemote => {
      const { go } = this
      if (!go) return { on: false, mine: false, by: null, ...(this.last?.phone === phone ? { ended: this.last.words, sessionId: this.chat } : {}) }
      const by = go.from?.name ?? null
      if (go.from?.id !== phone) return { on: true, mine: false, by }
      return {
        on: true,
        mine: true,
        by,
        state: go.held ?? this.state,
        question: this.waits(go),
        where: describeScope(go.scope),
        whole: go.scope.kind === 'screen',
        ...(go.phone ? { phone: true as const } : {}),
        until: this.deps.desktop.until(this.working(go) && go.chat ? go.chat : go.id),
        most: go.control && !go.beside ? VOICE_LIMITS.maxWritten : VOICE_LIMITS.maxTask,
        talk: this.hears(go),
        ...(go.can ? { aloud: go.aloud } : {}),
        ...(go.phone ? {} : { files: go.files.map(({ id, name, mime, size }) => ({ id, name, mime, size })) }),
        // The phone's clock can be a different one.
        ...(go.task ? { task: { by: go.task.by, wish: cut(go.task.wish, 200), doing: go.task.doing, ms: Math.max(0, Date.now() - go.task.since), ...(go.task.over ? { over: go.task.over } : {}) } } : {}),
        sessionId: go.chat
      }
    },

    /** For the start card: what can be chosen, and why it cannot begin now. */
    look: async (phone: { id: string; watch?: boolean | undefined }): Promise<PhoneRemoteInfo> => {
      const now = this.remote.now(phone.id)
      const [key, who] = await Promise.all([this.deps.key(), this.deps.helper?.().catch(() => null) ?? null])
      const why = now.on ? null : ((await this.cannotFrom()) ?? (key || who ? null : VOICE_TEXT.remoteNobody))
      const windows = now.on || why ? [] : await this.windows()
      const here = now.on ? null : key ? await this.deps.desktop.cannotStart(false) : VOICE_TEXT.phoneNoKey
      return { now, why, windows, quick: !!key, talk: !!key, helper: who && { label: who.helper.label, vendor: who.vendor }, watch: phone.watch === true, ...(this.deps.phones ? { phone: { why: here } } : {}) }
    },

    begin: async (phone: VoiceFrom, ask: Partial<PhoneRemoteAsk> | undefined): Promise<PhoneRemote> => {
      const { where, minutes, aloud, quick } = ask ?? {}
      if (!where || typeof minutes !== 'number') throw new Error('The request was not valid.')
      const { go } = this
      if (go && go.from?.id !== phone.id) throw new Error(go.from ? VOICE_TEXT.remoteBusy(go.from.name) : VOICE_TEXT.remoteHere)
      if (where.kind === 'phone') {
        await this.begin({ text: '', where: { kind: 'phone', phoneId: phone.id, go: where.go }, minutes }, { id: phone.id, name: cut(oneLine(phone.name), 40) || 'A phone' }, aloud === true)
        return this.remote.now(phone.id)
      }
      // The last one of this phone, which only waited for something to do, makes room by itself.
      const why = await this.cannotFrom(!!go)
      if (why) throw new Error(why)
      const who = await (this.deps.helper?.().catch(() => null) ?? null)
      if (!who && ((where.kind === 'screen' && quick !== true) || !(await this.deps.key()))) throw new Error(VOICE_TEXT.remoteNobody)
      await this.begin({ text: '', where, minutes, ...(who ? { helper: who.helper } : {}), ...(quick === true ? { quick } : {}) }, { id: phone.id, name: cut(oneLine(phone.name), 40) || 'A phone' }, aloud === true)
      return this.remote.now(phone.id)
    },

    /** `seen`: the question that was on the phone when they wrote it, or null. */
    say: (phone: string, text: unknown, seen: unknown): void => {
      const go = this.mine(phone)
      if (typeof text !== 'string' || !text.trim() || text.length > VOICE_LIMITS.maxTask) throw new Error('The request was not valid.')
      this.sees(go, seen ?? null)
      this.write(go, text.trim())
    },

    /** The files that go with the next thing they ask for: all of them. */
    files: (phone: string, files: AttachmentInfo[]): void => this.attach(this.mine(phone), files),
    /** The phone took a file back. */
    unfile: (phone: string, id: string): void => {
      const { go } = this
      if (go?.from?.id === phone && go.files.some((f) => f.id === id)) this.attach(go, go.files.filter((f) => f.id !== id))
    },

    /** A piece of what they say there. The first one tells which question was on the phone when they began. */
    talk: (phone: string, piece: unknown): void => {
      const go = this.mine(phone)
      if (!this.hears(go)) throw new Error(VOICE_TEXT.notHearing)
      go.voice ??= new PhoneVoice(
        {
          talk: (asked) => {
            this.sees(go, asked)
            this.hush(go)
            if (!go.control) this.tune(go, true)
            this.talk(go)
          },
          sound: (sound) => go.hears?.sound(sound),
          finish: () => go.hears?.finish(),
          unsaid: (lost) => {
            go.hears?.unsay()
            if (lost) this.note(go, VOICE_TEXT.notHeard)
          }
        },
        this.deps.limits?.talkLostMs
      )
      go.voice.take(piece as Partial<PhoneTalk> | undefined)
    },

    /** The person switches its voice on that phone on or off. */
    hear: (phone: string, on: unknown): void => {
      const go = this.mine(phone)
      if (typeof on !== 'boolean') throw new Error('The request was not valid.')
      if (!on) this.hush(go)
      go.aloud = on
      this.tell()
    },

    answer: (phone: string, id: unknown, answer: unknown): void => {
      const go = this.mine(phone)
      const waits = this.waits(go)
      if (!waits || waits.id !== id) throw new Error(VOICE_TEXT.questionGone)
      const { yes, words } = (answer && typeof answer === 'object' ? answer : {}) as { yes?: unknown; words?: unknown }
      if (waits.options ? typeof words !== 'string' || !words.trim() || words.length > VOICE_LIMITS.maxTask : typeof yes !== 'boolean') throw new Error('The request was not valid.')
      if (waits.options) return this.passes({ words: (words as string).trim() }, waits.id)
      if (!go.control?.waits) return this.passes({ yes: yes === true }, waits.id)
      this.answeredAt = Date.now()
      this.hush(go)
      go.control.answer(yes === true)
    },

    /** Continue, after the mouse was moved at the computer. */
    resume: (phone: string): void => {
      this.mine(phone)
      this.deps.desktop.resume()
    },

    stop: (phone: VoiceFrom): void => {
      if (this.go?.from) this.deps.desktop.stop(VOICE_TEXT.remoteStopped(cut(oneLine(phone.name), 40)))
    },

    /** The phone that is controlled asks what to do. It can ask before this has begun here: the person pressed Start there just now. */
    hands: async (phone: string, ask: unknown): Promise<PhoneHandsNext> => {
      const { go, last, done, over } = (ask && typeof ask === 'object' ? ask : {}) as Partial<PhoneHandsAsk>
      if (typeof go !== 'string' || !go || go.length > 80 || typeof last !== 'number') throw new Error('The request was not valid.')
      const until = Date.now() + (this.deps.limits?.meetMs ?? MEET_MS)
      for (;;) {
        if (this.left?.go === go) return { over: true, why: this.left.why }
        const { phone: hands } = this
        if (hands?.go === go && hands.phone === phone) return hands.next({ go, last, ...(done && typeof done === 'object' ? { done } : {}), ...(typeof over === 'string' ? { over } : {}) })
        if (over !== undefined || Date.now() >= until) return { over: true }
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    },

    /** That phone is not paired any more, or none is. */
    gone: (phone?: string): void => {
      if (this.phone && (phone === undefined || this.phone.phone === phone)) {
        if (this.go?.phone) return this.deps.desktop.stop('That phone is not connected to this computer any more.')
        this.deps.phones?.withdraw(this.phone.go, VOICE_TEXT.phoneAway)
      }
      if (this.go?.from && (phone === undefined || this.go.from.id === phone)) this.deps.desktop.stop('That phone is not connected to this computer any more.')
    }
  }

  /** What this phone began, for something that only that phone can do. */
  private mine(phone: string): Go {
    if (!this.go?.phone && !this.deps.desktop.allowed()) throw new Error(VOICE_TEXT.remoteOff)
    const { go } = this
    if (!go) throw new Error(VOICE_TEXT.remoteOver)
    if (go.from?.id !== phone) throw new Error(go.from ? VOICE_TEXT.remoteBusy(go.from.name) : VOICE_TEXT.remoteHere)
    return go
  }

  /** What waits now can be another question than the one that was on the phone, and "yes" must not be for that. */
  private sees(go: Go, seen: unknown): void {
    const waits = this.waits(go)
    if ((waits?.id ?? null) !== seen) throw new Error(waits ? VOICE_TEXT.questionCame : VOICE_TEXT.questionGone)
  }

  /** Why a phone cannot begin now, or null. `again`: it has the computer already, and only wants something else. */
  private async cannotFrom(again = false): Promise<string | null> {
    if (!this.deps.desktop.allowed()) return VOICE_TEXT.remoteOff
    if (await this.deps.host.locked?.()) return VOICE_TEXT.locked
    return again ? null : this.deps.desktop.cannotStart()
  }

  /** The question that waits for the person, of the quick hands or of an assistant. */
  private waits(go: Go): VoiceQuestion | null {
    return go.control?.waits ?? this.question(go)
  }

  // --- the beginning and the end ----------------------------------------------------------------------

  private async windows(): Promise<{ id: number; title: string; app: string }[]> {
    return (await this.deps.host.windows(this.deps.never())).map(({ id, title, app }) => ({ id, title, app }))
  }

  /** The list on the screen can be old: the window has to be there now, and still not be on the never list. */
  private async scopeOf(where: Exclude<VoiceAsk['where'], { kind: 'phone' }>): Promise<DesktopScope> {
    if (where.kind === 'screen') return { kind: 'screen' }
    const w = (await this.deps.host.windows(this.deps.never())).find((x) => x.id === where.windowId)
    if (!w) throw new Error('That window is not open any more. Choose another one.')
    return where.kind === 'app' ? { kind: 'app', app: w.app } : { kind: 'window', id: w.id, title: w.title, app: w.app }
  }

  private async begin(ask: VoiceAsk, from: VoiceFrom | null, aloud = false): Promise<void> {
    if (this.beginning) throw new Error('It is starting already.')
    this.beginning = true
    try {
      await this.starts(ask, from, aloud)
    } finally {
      this.beginning = false
    }
  }

  /** Begins with a phone. `go` is there when they began it on that phone: then it has said yes already. */
  private async startsPhone(ask: VoiceAsk, where: Extract<VoiceAsk['where'], { kind: 'phone' }>, from: VoiceFrom | null, aloud: boolean): Promise<void> {
    const { desktop, phones } = this.deps
    const text = typeof ask.text === 'string' ? ask.text.trim() : null
    if (text === null || text.length > VOICE_LIMITS.maxWritten || typeof where.phoneId !== 'string' || (from && (typeof where.go !== 'string' || !where.go || where.go.length > 80))) throw new Error('The request was not valid.')
    if (!from && this.go?.from) throw new Error(VOICE_TEXT.remoteBusy(this.go.from.name))
    if (this.go && this.working(this.go)) throw new Error('Something is being done already. Wait until it is finished, or stop it first.')
    if (!(await this.deps.key())) throw new Error(from ? VOICE_TEXT.phoneNoKey : VOICE_TEXT.noKey)
    if (ask.files?.length) throw new Error(VOICE_TEXT.phoneFiles)
    const phone = from ?? phones?.list().find((p) => p.id === where.phoneId)
    if (!phones || !phone) throw new Error(VOICE_TEXT.phoneAway)
    // The last one only waited for something to do.
    if (this.go) desktop.stop('Something new begins.')
    const cannot = await desktop.cannotStart(!from)
    if (cannot) throw new Error(cannot)

    const hands: PhoneHands = (this.phone = new PhoneHands(
      (from && where.go) || `phone-${crypto.randomUUID()}`,
      phone.id,
      {
        did: () => this.go?.phone === hands && desktop.worked(this.go.id),
        over: (why) => (this.go?.phone === hands ? desktop.stop(why) : this.lets(hands, why))
      },
      this.deps.limits?.meetMs === undefined ? {} : { meetMs: this.deps.limits.meetMs }
    ))
    const fails = (why: string): never => {
      this.lets(hands, why)
      throw new Error(why)
    }
    if (!from) {
      const no = await phones.ask(phone.id, hands.go).catch(message)
      if (no) fails(no)
    }
    if (!(await hands.meets())) fails(this.left?.go === hands.go ? this.left.why : VOICE_TEXT.phoneAway)

    const scope: DesktopScope = { kind: 'phone', name: cut(oneLine(phone.name), 40) }
    const state: VoiceState = text ? { kind: 'working', heard: text, done: [] } : { kind: 'ready' }
    const go = (this.go = this.made({ from, aloud, scope, phone: hands, helper: undefined, quick: true, beside: false, can: true, chat: null, files: [] }))
    this.chat = null
    this.last = null
    const not = await desktop.startByPerson(go.id, scope, VOICE_LIMITS.phoneMinutes, this.person(go, state))
    const why = not ?? (go.over ? 'It was stopped before it could begin.' : null)
    if (why) {
      go.over = true
      if (this.go === go) this.go = null
      fails(why)
    }
    this.tell(state)
    this.takeHands(go, text)
    void this.listen(go)
  }

  /** That phone is let go of, and told so the next time it asks. */
  private lets(hands: PhoneHands, why: string): void {
    hands.close(why)
    this.left = { go: hands.go, why }
    if (this.phone === hands) this.phone = null
  }

  private made(about: Pick<Go, 'from' | 'aloud' | 'scope' | 'phone' | 'helper' | 'quick' | 'beside' | 'can' | 'chat' | 'files'>): Go {
    return {
      ...about,
      id: `voice-${crypto.randomUUID()}`,
      voice: null,
      says: Date.now(),
      begins: Promise.resolve(),
      task: null,
      fade: undefined,
      ready: null,
      past: new Past(),
      control: null,
      talker: null,
      job: null,
      rest: { kind: 'ready' },
      muted: false,
      deaf: false,
      noises: 0,
      hears: null,
      newest: null,
      timer: undefined,
      brief: undefined,
      waiting: [],
      held: null,
      over: false
    }
  }

  private async starts(ask: VoiceAsk, from: VoiceFrom | null, aloud: boolean): Promise<void> {
    if (ask?.where?.kind === 'phone') return this.startsPhone(ask, ask.where, from, aloud)
    const text = typeof ask?.text === 'string' ? ask.text.trim() : null
    const whole = ask?.where?.kind === 'screen'
    if (text === null || text.length > VOICE_LIMITS.maxTask || !Number.isFinite(ask.minutes) || (!whole && !validTarget(ask.where)) || (ask.files !== undefined && !validFiles(ask.files))) throw new Error('The request was not valid.')
    const { desktop, chats } = this.deps
    if (!from && this.go?.from) throw new Error(VOICE_TEXT.remoteBusy(this.go.from.name))
    if (this.go && this.working(this.go)) throw new Error('Something is being done already. Wait until it is finished, or stop it first.')
    const can = !!(await this.deps.key())
    const files = ask.files ?? []
    const beside = ask.quick === true && can
    // The quick hands only press things by name, so a file is for an assistant.
    const quick = beside || (!whole && can && !ask.sessionId && !files.length)
    if (!quick && !ask.helper && !ask.sessionId) throw new Error('Choose who should do it.')
    const refused = ask.sessionId ? chats.refuses(ask.sessionId) : null
    if (refused) throw new Error(refused)
    const scope = await this.scopeOf(ask.where)
    // The last one only waited for something to do.
    if (this.go) desktop.stop('Something new begins.')

    const state: VoiceState = text ? { kind: 'working', heard: text, done: quick ? [] : [VOICE_TEXT.jobStarts] } : { kind: 'ready' }
    const go = (this.go = this.made({ from, aloud, scope, phone: null, helper: ask.helper, quick, beside, can, chat: ask.sessionId ?? null, files }))
    this.chat = null
    this.last = null
    const cannot = await desktop.startByPerson(go.id, scope, ask.minutes, this.person(go, state))
    // The bar was on the screen already, so it can have been stopped before this.
    const why = cannot ?? (go.over ? 'It was stopped before it could begin.' : null)
    if (why) {
      go.over = true
      if (this.go === go) this.go = null
      throw new Error(why)
    }
    this.tell(state)
    if (quick) this.takeHands(go, text)
    else this.tune(go)
    void this.listen(go)
    if (beside) this.prepare(go)
    if (quick) return
    if (!text) {
      this.prepare(go)
      return this.rests(go)
    }
    const failed = await this.task(go, text)
    if (!failed) return
    if (!go.over) desktop.stop(failed)
    throw new Error(failed)
  }

  private person(go: Go, state: VoiceState): Person {
    return {
      state,
      ask: (name, question) => go.control?.ask(name, question) ?? Promise.resolve(false),
      ended: (why) => this.ends(go, why),
      // Nobody presses anything then, and an assistant that is asked in a chat may have the computer.
      rests: () => !go.control,
      lends: () => !go.control || go.control.rests,
      task: () => go.task,
      ...(go.from
        ? {
            by: go.from.name,
            held: (now: VoiceState | null) => {
              go.held = now
              if (this.go === go) this.tell()
            }
          }
        : {})
    }
  }

  /** It is all over. Gives the last words for the bar. `state`: what the screen in Celeste goes on showing. */
  private ends(go: Go, why: string, state: VoiceState | null = null): string {
    go.over = true
    clearTimeout(go.timer)
    clearTimeout(go.brief)
    clearTimeout(go.fade)
    go.voice?.close()
    if (go.phone) this.lets(go.phone, why)
    if (go.ready) this.deps.chats.release(go.ready)
    go.ready = null
    const talked = Math.round((go.talker?.used ?? 0) / 1000) * 1000
    const moved = !!go.talker?.moved
    const last = go.control?.ended(why) ?? why
    go.talker?.close()
    go.control = go.talker = go.hears = null
    for (const wake of go.waiting.splice(0)) wake()
    const words = [last, talked ? `Talking took about ${talked.toLocaleString('en-US')} tokens.` : '', moved ? VOICE_TEXT.moved : ''].filter(Boolean).join(' ')
    if (this.go === go) {
      this.go = null
      this.chat = state ? go.chat : null
      if (go.from) this.last = { phone: go.from.id, words }
      this.tell(state)
    }
    return words
  }

  private working(go: Go): boolean {
    return !!go.job && !go.job.ended
  }

  // --- talking ----------------------------------------------------------------------------------------

  /** Whether there is somebody who hears them. */
  private hears(go: Go): boolean {
    return go.can && !go.deaf
  }

  /** Whether they can just say the next thing now. */
  private talks(go: Go): boolean {
    return go.can && !go.from && !go.muted && !go.deaf && this.deps.talk().how !== 'write'
  }

  /** The cursor goes to the field of the bar, unless they write on their phone. */
  private field(go: Go, back: boolean): void {
    if (!go.from) void this.deps.host.field(back).catch(() => undefined)
  }

  private live(go: Go, part: Part): (on: ConstructorParameters<typeof GeminiLive>[0]['on'], recap?: () => string) => GeminiLive {
    const { key, url } = this.deps
    return (on, recap) => {
      // What it says after this is something else.
      const onDone = (words: string) => (this.next(go), on.onDone(words))
      return new GeminiLive({ key, on: { ...on, onDone }, part, resting: this.resting, unhinted: this.unhinted, held: () => this.held(go), web: () => (part === 'phone' || part === 'computer') && !!this.deps.web?.enabled(), ...(recap ? { recap } : {}), ...(url ? { url } : {}) })
    }
  }

  private say(go: Go, piece: Uint8Array): void {
    if (go.over) return
    if (go.from) {
      if (go.aloud) this.deps.speak?.(go.from.id, { type: 'remoteVoice', at: go.says, sound: packVoice(piece) })
      return
    }
    const { how, aloud } = this.deps.talk()
    if (aloud && how !== 'write') this.deps.host.play(piece)
  }

  /** They answered or said something: what it is saying is over, here or on their phone. */
  private hush(go: Go): void {
    if (!go.from) return this.deps.host.hush()
    if (go.aloud) this.deps.speak?.(go.from.id, { type: 'remoteVoice', at: go.says, sound: '' })
    this.next(go)
  }

  private next(go: Go): void {
    go.says = Math.max(Date.now(), go.says + 1)
  }

  /**
   * Whoever talks with the person while an assistant works, or when only an assistant can do what they want. Not there when they only write: at the
   * computer they have chosen that, and on a phone it is so until they hold the button (`held`).
   */
  private tune(go: Go, held = false): void {
    const wanted = go.can && !go.over && (go.from ? held || !!go.talker : this.deps.talk().how !== 'write')
    if (!wanted) {
      if (go.hears === go.talker) go.hears = null
      go.talker?.close()
      go.talker = null
    } else if (!go.talker && !go.control) {
      go.talker = new Talker(
        {
          status: () => this.status(go),
          past: go.past,
          busy: () => this.working(go),
          start: async (task, now) => (await this.send(go, task, now)) ?? 'The assistant is on it.',
          tell: async (text, now) => (await this.send(go, text, now)) ?? 'The assistant was told.',
          halt: () => this.halt(go),
          question: () => this.question(go),
          answer: (id, heard, called) => this.answer(go, id, heard, called),
          plain: (text) => void this.send(go, text).then((why) => why && this.note(go, why)),
          show: (state, brief) => this.show(go, state, brief),
          sound: (piece) => this.say(go, piece),
          noise: (heard) => this.noise(go, heard),
          held: () => this.held(go),
          lost: (why) => {
            go.talker = null
            go.can = false
            this.noMore(go, why)
          }
        },
        this.live(go, 'talks')
      )
    }
  }

  /** Tells the microphone how it should listen now. */
  private async listen(go: Go): Promise<void> {
    if (go.from) return
    const why = await this.deps.host.listen({ how: this.deps.talk().how, muted: go.muted || go.deaf, can: go.can }).catch(message)
    if (why && !go.over && !go.deaf) this.noMore(go, why)
  }

  /** Talking does not work any more. They can still write. */
  private noMore(go: Go, why: string): void {
    go.deaf = true
    void this.listen(go)
    this.note(go, VOICE_TEXT.talkEnds(why))
    if (!this.working(go)) this.field(go, false)
  }

  /** They hold a button or a key while they talk: always on a phone, and on the computer when they have chosen that. */
  private held(go: Go): boolean {
    return !!go.from || this.deps.talk().how === 'press'
  }

  private noise(go: Go, heard: string): void {
    // They held the button, so they meant to say something.
    if (this.held(go)) this.note(go, heard ? VOICE_TEXT.notCaught : VOICE_TEXT.nothingFits(''))
    else if (this.deps.talk().how === 'free' && ++go.noises === VOICE_LIMITS.mostNoise) this.note(go, VOICE_TEXT.loud)
  }

  private async setTalk(patch: Partial<VoiceTalk>): Promise<void> {
    const how = patch?.how
    if ((how !== undefined && !(how in NEXT)) || (patch.aloud !== undefined && typeof patch.aloud !== 'boolean')) throw new Error('The request was not valid.')
    this.deps.setTalk({ ...(how ? { how } : {}), ...(patch.aloud === undefined ? {} : { aloud: patch.aloud }) })
    const go = this.go
    if (!go || go.from) return
    if (patch.aloud === false || how === 'write') this.deps.host.hush()
    if (!how) return
    go.muted = go.deaf = false
    go.noises = 0
    this.tune(go)
    await this.listen(go)
  }

  // --- the quick hands --------------------------------------------------------------------------------

  private takeHands(go: Go, text = ''): void {
    const { desktop, host } = this.deps
    const { helper, phone } = go
    const mine = () => go.control === control && !go.over
    const part: Part = phone ? 'phone' : go.beside ? (go.scope.kind === 'screen' ? 'computer' : 'window') : helper ? 'hands and help' : 'hands'
    const control: VoiceControl = (go.control = new VoiceControl(
      {
        names: (begins, light) => (phone ? phone.names(begins, light) : desktop.namesFor(go.id, begins, light)),
        ...(phone ? { further: (seen, down, over, name) => phone.further(seen, down, over, name), read: (seen, how, over) => phone.read(seen, how, over), same: (seen, over) => phone.same(seen, over) } : {}),
        act: (deed, seen, over) => (phone ? phone.act(deed, seen, over, (name, text) => control.ask(name, text)) : desktop.doFor(go.id, deed, seen, over)),
        ...(phone ? { keys: phoneKeys } : {}),
        show: (state) => {
          if (!mine()) return
          if ('heard' in state && state.heard) go.noises = 0
          desktop.showPerson(go.id, state)
          this.tell(desktop.both(go.id) ?? state)
        },
        field: (back) => this.field(go, back),
        files: () => this.attached(go, 'You cannot use a file. What needs one, you hand over.'),
        past: go.past,
        whole: !!phone || (go.beside && go.scope.kind === 'screen'),
        ...(phone ? { device: 'phone' as const } : go.beside && go.scope.kind === 'screen' ? { device: 'computer' as const } : {}),
        ...(this.deps.web && (part === 'phone' || part === 'computer') ? { web: (question: string, page?: string) => this.looksUp(question, page) } : {}),
        leaveField: () => void host.leaveField().catch(() => undefined),
        talks: () => this.talks(go),
        sound: (piece) => this.say(go, piece),
        aloud: () => this.aloud(go),
        noise: (heard) => this.noise(go, heard),
        held: () => this.held(go),
        times: (time) => this.deps.times?.({ ...time, where: this.where(go) }),
        ...(this.deps.words ? { words: (said: VoiceSaid) => this.deps.words?.({ ...said, where: this.where(go) }) } : {}),
        end: (why) => {
          if (mine()) desktop.stop(why)
        },
        ...(go.beside ? { beside: this.beside(go) } : helper ? { hand: (wish: string, now?: string[]) => this.hand(go, control, wish, helper, now) } : {})
      },
      this.live(go, part),
      { ...(phone ? PHONE_PACE : {}), ...(this.deps.limits?.graceMs === undefined ? {} : { graceMs: this.deps.limits.graceMs }) }
    ))
    control.start()
    if (text) control.write(text)
  }

  /** Something is too big for names and clicks. The person is asked, because from then on pictures of the window go to another vendor. */
  private async hand(go: Go, control: VoiceControl, wish: string, helper: VoiceHelper, now: string[] = []): Promise<boolean> {
    this.prepare(go)
    if (!(await control.ask(helper.label, VOICE_TEXT.askHand(helper.label))) || go.over || go.control !== control) return false
    control.ended('')
    if (go.hears === control) go.hears = null
    go.control = null
    this.tune(go)
    const why = await this.task(go, wish, now)
    // It could not begin, so the person still has the computer.
    if (why && !go.over && !go.control) this.takeHands(go)
    if (why) this.note(go, why)
    return true
  }

  /** The switch can have been turned off since. */
  private async looksUp(question: string, page?: string): Promise<string> {
    const { web } = this.deps
    return web?.enabled() ? lookUp(web, question, page) : 'Looking things up is switched off in Celeste: Settings, Browser. Tell them so, in one short sentence.'
  }

  // --- both at once -----------------------------------------------------------------------------------

  /** The assistant, as the quick hands know it. */
  private beside(go: Go): Beside {
    return {
      begin: (wish, now) => this.passOn(go, wish, now),
      tell: async (text, now) => (this.working(go) ? (this.pass(go, text, now) ?? 'The assistant was told.') : 'The assistant is not doing anything now. If they want something, do it yourself or call hand_over.'),
      status: () => (go.job || go.rest.kind !== 'ready' ? this.stands(go) : ''),
      busy: () => this.working(go),
      stop: () => {
        const works = this.working(go)
        if (works) this.halt(go)
        return works
      },
      waits: () => this.question(go),
      answer: (id, heard, called) => this.answer(go, id, heard, called),
      lost: (why) => this.lostHands(go, why)
    }
  }

  /** Something big, for the assistant. What it says is for Gemini, and it says it at once: the person does not wait until a program has started. */
  private async passOn(go: Go, wish: string, now: string[] = []): Promise<string> {
    if (!go.helper && !go.chat) return 'There is no assistant for that: none is connected in Celeste. Tell them so, in one short sentence.'
    let second = false
    const begins = go.begins
      .then(() => {
        if (go.over) return 'It is over.'
        second = this.working(go)
        return second ? this.pass(go, VOICE_TEXT.jobNext(wish), now) : this.task(go, wish, now)
      })
      .catch(message)
    go.begins = begins
    let told = false
    const why = await Promise.race([begins, new Promise<null>((resolve) => setTimeout(resolve, BEGIN_MS, null))])
    if (why) told = true
    void begins.then((late) => {
      if (!late || told || go.over) return
      this.note(go, late)
      this.news(go, `“${cut(oneLine(wish), 80)}” could not begin: ${late}`)
    })
    if (why) return `It could not begin: ${why} Tell them so, in one short sentence.`
    return second ? 'The assistant does that too, when it is done with the other one.' : 'The assistant is on it.'
  }

  /** Google cannot be reached any more. The assistant is still there: it goes on, and what they write goes to it. */
  private lostHands(go: Go, why: string): void {
    const { control } = go
    if (go.over || !control) return
    if (!go.helper && !go.chat) return this.deps.desktop.stop(why)
    control.ended('')
    if (go.hears === control) go.hears = null
    go.control = null
    go.quick = go.beside = go.can = false
    this.deps.desktop.showPerson(go.id, go.rest)
    this.noMore(go, why)
    if (!this.working(go)) this.rests(go)
  }

  /** The big task is over: for a moment that stands over the bar, and then nothing does. */
  private taskOver(go: Go, over: 'done' | 'stopped', words: string): void {
    if (!go.task) return
    go.task = { ...go.task, over, doing: words }
    clearTimeout(go.fade)
    go.fade = setTimeout(() => {
      go.task = null
      this.deps.desktop.refresh(go.id)
      if (this.go === go) this.tell()
    }, this.deps.limits?.taskOverMs ?? VOICE_LIMITS.taskOverMs)
  }

  /** Ends the big task, and not what the person has. */
  private endJob(go: Go, why: string, by: EndedBy, said?: string): void {
    if (go.job?.beside && go.chat) this.deps.desktop.endTask(go.chat, why, by, said)
    else this.deps.desktop.stop(why, by, said)
  }

  // --- a big task -------------------------------------------------------------------------------------

  /** Its assistant starts while the person still says what they want, so that the first task does not wait for a program. Nothing is sent to it. */
  private prepare(go: Go): void {
    if (go.over || go.ready) return
    try {
      if (go.chat) this.deps.chats.prepare(go.chat)
      else if (go.helper) go.ready = this.deps.chats.reserve(newChat(go.helper, 'Voice'))
    } catch {
      // The first task starts it then, and says what is wrong.
    }
  }

  /** What they want to give along with what they ask for next. */
  private attach(go: Go, files: unknown): void {
    if (!validFiles(files)) throw new Error('The request was not valid.')
    if (files.length && go.control && !go.helper && !go.chat) throw new Error(VOICE_TEXT.filesNobody)
    go.files = files
    // Somebody is there.
    if (!this.working(go) && !go.control) this.arm(go)
    this.tell()
  }

  /** The files that wait, for Gemini, or ''. */
  private attached(go: Go, how: string): string {
    return go.files.length ? `[They attached ${go.files.length === 1 ? 'a file' : `${go.files.length} files`}: ${go.files.map((f) => `“${cut(oneLine(f.name), 80)}”`).join(', ')}. ${how}]` : ''
  }

  /** Gives the files along. They stay when that does not work. */
  private give(go: Go, to: (files: AttachmentInfo[]) => void): void {
    const { files } = go
    go.files = []
    try {
      to(files)
    } catch (err) {
      go.files = files
      throw err
    }
    if (files.length) this.tell()
  }

  /** Gives an assistant something to do. Gives why it did not begin, or null. */
  private async task(go: Go, wish: string, now: string[] = []): Promise<string | null> {
    const text = wish.trim().slice(0, VOICE_LIMITS.maxTask)
    if (!text) return 'Nothing was asked for.'
    const mine = (go.newest = {})
    const beside = go.beside && !!go.control
    clearTimeout(go.timer)
    clearTimeout(go.fade)
    go.task = { by: this.by(go), wish: oneLine(text).slice(0, 500), doing: VOICE_TEXT.jobStarts, since: Date.now() }
    if (beside) this.deps.desktop.refresh(go.id)
    const why = await this.begins(go, text, mine, beside, now)
    if (why && go.newest === mine) {
      go.task = null
      if (!go.over) this.deps.desktop.refresh(go.id)
    }
    return why
  }

  /** Who does it, for the person to read. */
  private by(go: Go): string {
    return (go.chat && this.deps.chats.model?.(go.chat)) || go.helper?.label || 'The assistant'
  }

  private async begins(go: Go, text: string, mine: object, beside: boolean, now: string[]): Promise<string | null> {
    const { desktop, chats, host } = this.deps
    this.show(go, { kind: 'working', heard: text, done: [VOICE_TEXT.jobStarts] })
    // An open field would hold everything up.
    if (!beside) void host.leaveField().catch(() => undefined)
    if (!(await this.free(go))) return go.over ? 'It is over.' : VOICE_TEXT.notWaiting
    if (go.over || go.newest !== mine) return go.over ? 'It is over.' : 'Something else was asked for.'

    let made = false
    try {
      let refused: string | null = null
      try {
        refused = go.chat ? chats.refuses(go.chat) : null
      } catch (err) {
        // The chat was deleted. With a helper a new one can be made.
        if (!go.helper) throw err
        go.chat = null
      }
      if (refused) return refused
      if (!go.chat) {
        if (!go.helper) return 'Choose who should do it.'
        const ready = go.ready
        go.ready = null
        go.chat = chats.create(newChat(go.helper, firstWords(text)), ready)
        made = true
      }
    } catch (err) {
      return message(err)
    }
    const chat = go.chat
    const failed = (why: string): string => {
      go.job = null
      if (made) {
        go.chat = null
        chats.drop(chat)
      }
      this.tell()
      return why
    }

    const job: Job = (go.job = { wish: oneLine(text).slice(0, 500), at: Date.now(), ended: false, doing: VOICE_TEXT.jobStarts, asks: '', told: false, halted: false, beside })
    const how: DesktopJob = {
      wish: job.wish,
      task: () => go.task,
      ...(go.from ? { by: go.from.name } : {}),
      remember: (things) => this.remember(go, chat, things),
      changed: (state) => this.goes(go, job, state),
      ended: (why, by, said) => this.jobEnds(go, job, chat, why, by, said)
    }
    const cannot = beside ? desktop.beside(go.id, chat, how) : await desktop.handOver(go.id, chat, how)
    if (cannot) return failed(cannot)
    const until = desktop.until(chat)
    // Stopped on the bar before the assistant was told anything.
    if (until === null || job.ended) return failed('It was stopped before it could begin.')
    try {
      this.give(go, (files) => chats.begin(chat, text, jobLine(go.scope, (this.deps.clock ?? ((ms) => timeText(ms)))(until), !!go.from, beside, knownLine(this.deps.known?.() ?? [])) + this.along(go, now), files))
      go.past.allTold()
    } catch (err) {
      job.halted = true
      this.endJob(go, message(err), 'limit')
      return failed(message(err))
    }
    return null
  }

  /** Keeps what they told the assistant about themself, when it stands in their own words. Gives how that went, for the assistant. */
  private remember(go: Go, chat: string, things: Known[]): string {
    const { known, keep, chats } = this.deps
    if (!known || !keep || !things.length) return ''
    const said = [...go.past.said(), ...(chats.answers?.(chat) ?? [])]
    return things
      .map((k) => {
        const why = whyNotKept(k, said)
        if (!why) keep(withKnown(known(), k))
        return why ? `“${k.what}” was not kept. ${why}` : `“${k.what}” is kept for the next time.`
      })
      .join(' ')
  }

  private where(go: Go): 'computer' | 'remote' | 'phone' {
    return go.phone ? 'phone' : go.from ? 'remote' : 'computer'
  }

  /** What goes along with something for the assistant: all that was said since it last heard from them. */
  private along(go: Go, now: string[]): string {
    const lines = beforeLine([...go.past.untold(), ...now])
    return lines && `\n\n${lines}`
  }

  /** Waits until the assistant has finished what it writes about the last task, and stops that when it takes too long. */
  private async free(go: Go): Promise<boolean> {
    if (go.job && !(await this.idles(go, this.deps.limits?.finishMs ?? FINISH_MS)) && go.chat && !go.over) this.deps.chats.stop(go.chat)
    return !go.job || this.idles(go, STOP_MS)
  }

  private idles(go: Go, ms: number): Promise<boolean> {
    if (!go.job) return Promise.resolve(true)
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer)
        go.waiting = go.waiting.filter((w) => w !== wake)
        resolve(!go.job && !go.over)
      }
      const timer = setTimeout(wake, ms)
      go.waiting.push(wake)
    })
  }

  /** What a big task does now, as the bar shows it. What follows from it is done a moment later, when the bar has been told. */
  private goes(go: Go, job: Job, state: VoiceState): void {
    if (go.job !== job || job.ended) return
    if (go.task) go.task.doing = state.kind === 'working' ? (state.done[0] ?? '') : state.kind === 'asking' ? VOICE_TEXT.taskAsks : state.kind === 'paused' && state.go === 'continue' ? VOICE_TEXT.taskMouse : go.task.doing
    this.tell(job.beside ? (this.deps.desktop.both(go.id) ?? state) : state)
    if (state.kind === 'working' && state.done[0] !== job.doing && state.heard === job.wish) {
      job.doing = state.done[0] ?? ''
      if (job.told) {
        job.told = false
        queueMicrotask(() => this.answered(go))
      }
    }
    const waits = this.question(go)
    const asks = waits?.id ?? (state.kind === 'paused' && state.go === 'show' ? 'in the chat' : '')
    if (asks && asks !== job.asks) {
      const words = waits ? `The assistant may only go on when they have answered this. Ask them, in one short sentence: ${this.asked(waits)}` : 'The assistant asks something, and the question is in its chat in Celeste. It goes on when they have answered it there.'
      queueMicrotask(() => this.news(go, words, () => !waits || this.question(go)?.id === waits.id))
    }
    job.asks = asks
  }

  /** The question of a big task that waits for the person. */
  private question(go: Go): VoiceQuestion | null {
    return this.working(go) && go.chat ? this.deps.desktop.question(go.chat) : null
  }

  /** The question for Gemini, and what can be said to it. */
  private asked(q: VoiceQuestion): string {
    return `“${cut(q.text, 300)}” ${q.options ? `They can choose: ${q.options.map((o) => `“${cut(o, 80)}”`).join(', ')}. Or they say something of their own.` : 'They answer with yes or no.'}`
  }

  /** What they said to a question of a big task. Gives why that was no answer, for Gemini, or null when it was passed on. */
  private answer(go: Go, id: string, heard: string, called?: string): string | null {
    const waits = this.question(go)
    if (waits?.id !== id) return 'That question does not wait any more.'
    if (!heard.trim()) return 'Nobody was heard to say anything. Ask them once more, in a few words.'
    if (waits.options) this.passes({ words: (called ?? heard).trim() }, id)
    else {
      const yes = decided(heard, called)
      if (yes === null) return 'That was neither a yes nor a no. Ask them once more, in a few words.'
      this.passes({ yes }, id)
    }
    return null
  }

  private passes(answer: VoiceAnswer, id?: string): void {
    this.answeredAt = Date.now()
    if (this.go) this.hush(this.go)
    this.deps.desktop.answerJob(answer, id)
  }

  /** What the assistant said to something that the person said while it worked. */
  private answered(go: Go): void {
    if (!this.working(go) || !go.chat) return
    const words = lastWords(this.deps.chats.lastAnswer(go.chat))
    if (!words) return
    this.note(go, words)
    this.news(go, `The assistant answers: “${words}”`)
  }

  /** The computer is not the assistant's any more. Gives the last words for the bar, or gives the computer back to the person. */
  private jobEnds(go: Go, job: Job, chat: string, why: string, by: EndedBy, said?: string): string | { id: string; person: Person } {
    job.ended = true
    this.deps.times?.({ kind: 'task', where: this.where(go), beside: job.beside, by, took: Date.now() - job.at })
    clearTimeout(go.brief)
    const words = by === 'done' ? oneLine(said ?? '') || VOICE_TEXT.jobDone : why
    const state: VoiceState = by === 'done' ? { kind: 'done', heard: job.wish, done: [], said: words, chat } : { kind: 'note', text: words, done: [], chat }
    const told = by === 'done' ? `The task “${cut(job.wish, 80)}” is finished. The assistant says: “${words}”` : `The task “${cut(job.wish, 80)}” has stopped: “${words}”`
    if (job.beside) {
      if (by === 'person') queueMicrotask(() => this.deps.chats.stop(chat))
      // The person's part ends right after this.
      if (by === 'person' || by === 'over' || go.over) return words
      this.taskOver(go, by === 'done' ? 'done' : 'stopped', words)
      go.rest = state
      queueMicrotask(() => {
        if (go.over) return
        if (go.control) go.control.finished(state)
        else {
          this.show(go, null)
          this.rests(go)
        }
        if (!job.halted && by !== 'chat') this.news(go, told)
      })
      return words
    }
    go.task = null
    if (by === 'person' || by === 'chat' || by === 'over' || go.over) {
      // It would go on in the chat, and ask for the computer again.
      if (by === 'person') queueMicrotask(() => this.deps.chats.stop(chat))
      return this.ends(go, words, state)
    }
    go.rest = state
    this.tell(state)
    queueMicrotask(() => {
      if (go.over) return
      if (go.quick) this.takeHands(go)
      this.rests(go)
      if (!job.halted) this.news(go, told)
    })
    return { id: go.id, person: this.person(go, state) }
  }

  /** A chat has finished its turn, and nothing follows by itself. */
  idle(id: string, how: 'turn.completed' | 'turn.interrupted' | 'turn.failed' | 'turn.abandoned'): void {
    const go = this.go
    const job = go?.job
    if (!go || !job || go.chat !== id) return
    if (!job.ended) {
      if (how === 'turn.completed') this.endJob(go, 'It is finished.', 'done', lastWords(this.deps.chats.lastAnswer(id)))
      else if (how === 'turn.failed') this.endJob(go, VOICE_TEXT.jobFailed, 'limit')
      else this.endJob(go, 'It was stopped.', 'chat')
    }
    go.job = null
    for (const wake of go.waiting.splice(0)) wake()
  }

  /** Whether a chat's computer is left to it although its turn is being stopped: the person said something, and it goes on with that. */
  keeps(id: string): boolean {
    return this.telling && this.go?.chat === id && !!this.go.job
  }

  /** Something for the assistant: into the task that it is doing, or as the next one. Gives why that did not work, or null. */
  private send(go: Go, text: string, now: string[] = []): Promise<string | null> {
    return this.working(go) ? Promise.resolve(this.pass(go, text, now)) : this.task(go, text, now)
  }

  private pass(go: Go, text: string, now: string[] = []): string | null {
    const { desktop, chats } = this.deps
    const job = go.job
    const chat = go.chat
    if (!job || !chat) return 'Nothing is being done.'
    // They say something else instead of answering.
    if (this.question(go)) desktop.answerJob({ yes: false })
    job.doing = VOICE_TEXT.jobTold(text)
    desktop.doing(chat, job.doing)
    this.telling = true
    try {
      this.give(go, (files) => chats.say(chat, text.trim(), this.along(go, now).trim(), chats.steers(chat) ? 'steer' : 'stop', files))
      go.past.allTold()
      job.told = true
      return null
    } catch {
      return VOICE_TEXT.jobNotTold
    } finally {
      this.telling = false
    }
  }

  /** They want it to stop, and to go on with something else. */
  private halt(go: Go): string {
    const { chats } = this.deps
    if (!go.job || !go.chat) return 'Nothing was being done.'
    go.newest = null
    const chat = go.chat
    if (!go.job.ended) {
      go.job.halted = true
      this.endJob(go, VOICE_TEXT.stopped, 'limit')
    }
    chats.stop(chat)
    return 'It is stopped. They can ask for something new.'
  }

  // --- the bar ----------------------------------------------------------------------------------------

  /** Shows what is said now, or how it stands when that is null. `brief`: something to read, that makes room again while an assistant works. */
  private show(go: Go, state: VoiceState | null, brief = false): void {
    if (go.over) return
    clearTimeout(go.brief)
    if (state && 'heard' in state && state.heard) go.noises = 0
    if (go.control) return
    if (this.working(go) && go.chat) {
      const chat = go.chat
      this.deps.desktop.talking(chat, state)
      if (state && brief) go.brief = setTimeout(() => this.deps.desktop.talking(chat, null), this.deps.limits?.replyMs ?? VOICE_LIMITS.replyMs)
      return
    }
    if (state && brief) {
      go.rest = go.chat && state.kind === 'note' ? { ...state, chat: go.chat } : state
      this.arm(go)
    }
    const now = state && !brief ? state : go.rest
    this.deps.desktop.showPerson(go.id, now)
    this.tell(now)
  }

  private note(go: Go, text: string): void {
    if (go.control) go.control.note(text)
    else this.show(go, { kind: 'note', text, done: [] }, true)
  }

  /** Something that Celeste says by itself. The bar shows it already. */
  private news(go: Go, words: string, still?: () => boolean): void {
    if (!this.aloud(go) || still?.() === false) return
    if (go.beside && go.control) go.control.news(words, still)
    else go.talker?.tell(words, still)
  }

  private aloud(go: Go): boolean {
    if (!go.can || go.over) return false
    const { how, aloud } = this.deps.talk()
    return go.from ? go.aloud : aloud && how !== 'write'
  }

  /** Nothing is done now, and it waits for the next wish. */
  private rests(go: Go): void {
    if (go.over || go.control) return
    this.arm(go)
    if (!this.talks(go)) this.field(go, true)
  }

  private arm(go: Go): void {
    clearTimeout(go.timer)
    go.timer = setTimeout(() => {
      if (!go.over && !this.working(go) && !go.control) this.deps.desktop.stop(VOICE_TEXT.idle)
    }, this.deps.limits?.idleMs ?? VOICE_LIMITS.idleMs)
  }

  /** How it stands, for Gemini. */
  private status(go: Go): string {
    return [this.stands(go), this.attached(go, 'The assistant gets that with the next thing they ask for, so pass on what they want with it.')].filter(Boolean).join('\n')
  }

  private stands(go: Go): string {
    const job = go.job
    const waits = this.question(go)
    if (job && !job.ended) return `[The assistant is working on this: “${cut(job.wish, 300)}”. ${waits ? `It waits for the person's answer to this question: ${this.asked(waits)}` : job.asks ? 'It waits for an answer to a question in its chat in Celeste.' : `What it is doing now: “${job.doing}”`}]`
    const { rest } = go
    if (go.control && rest.kind === 'done') return `[The assistant has nothing to do now. Its last task was: “${cut(rest.heard, 300)}”. That is finished, and it said: “${rest.said ?? ''}”]`
    if (go.control) return '[The assistant has nothing to do now.]'
    if (rest.kind === 'done') return `[Nothing is being done now. The last task was: “${cut(rest.heard, 300)}”. It is finished, and the assistant said: “${rest.said ?? ''}”]`
    return go.chat && rest.kind === 'note' ? `[Nothing is being done now. The last thing that was said: “${rest.text}”]` : '[Nothing is being done now.]'
  }

  // --- what the person does ---------------------------------------------------------------------------

  /** Something was written, on the bar or in Celeste. */
  private write(go: Go, text: string): void {
    this.hush(go)
    if (go.control) {
      go.talker?.forget()
      const waits = go.control.waits ? null : this.question(go)
      const yes = waits && !waits.options ? saysYes(text) : null
      if (waits && yes !== null) return this.passes({ yes }, waits.id)
      if (waits?.options?.some((o) => o.trim().toLowerCase() === text.trim().toLowerCase())) return this.passes({ words: text }, waits.id)
      // So much is no order for a few presses, and the quick hands cannot use a file.
      if (go.beside && (go.files.length || text.length > VOICE_LIMITS.maxWritten)) return void this.passOn(go, text).then(() => this.working(go) && this.note(go, VOICE_TEXT.passedOn))
      return go.control.write(text)
    }
    // An assistant would read this only after its next step, and Gemini would have to think about it.
    if (this.working(go) && meansStop(text)) {
      go.talker?.forget()
      return void this.halt(go)
    }
    const waits = this.question(go)
    if (waits) {
      const yes = saysYes(text)
      // What is written to a question with a choice is the answer to it, as it is on the phone.
      if (waits.options) return this.passes({ words: text }, waits.id)
      if (yes !== null) return this.passes({ yes }, waits.id)
      // They say something else instead.
      this.deps.desktop.answerJob({ yes: false }, waits.id)
    }
    // On a phone it is there only because they talked before. What they write goes straight to the assistant all the same.
    if (go.from) go.talker?.forget()
    if (go.talker && !go.from) go.talker.write(text)
    else void this.send(go, text).then((why) => why && this.note(go, why))
  }

  /** They begin to say something. */
  private talk(go: Go): void {
    // What it still wanted to say is old now.
    if (go.control) go.talker?.forget()
    go.hears = go.control ?? go.talker
    go.hears?.talk()
  }

  /** What the person did on the bar, or said, as the main process tells it. */
  hear(heard: { what?: unknown; value?: unknown }): void {
    const go = this.go
    if (!go) return
    const { what, value } = heard
    const { control } = go
    // Whoever is at the computer can answer and stop it. All else is done on the phone.
    if (go.from && what !== 'yes' && what !== 'no' && what !== 'stopTask') return
    switch (what) {
      case 'write':
        if (typeof value === 'string' && value.trim()) this.write(go, value)
        else control?.fieldClosed()
        return
      case 'opened':
        return control?.fieldOpened()
      case 'closed':
        return control?.fieldClosed()
      case 'went':
        return control?.fieldClosed(true)
      case 'yes':
      case 'no':
        if (Date.now() - this.answeredAt < HASTY_MS) return
        if (!control?.waits) return this.question(go) ? this.passes({ yes: what === 'yes' }) : undefined
        this.answeredAt = Date.now()
        this.hush(go)
        return control.answer(what === 'yes')
      case 'stopTask':
        return void (this.working(go) && this.halt(go))
      case 'talk':
        return this.talk(go)
      case 'sound':
        if (value instanceof Uint8Array && value.byteLength <= MOST_SOUND) go.hears?.sound(value)
        return
      case 'pauses':
        return go.hears?.pause()
      case 'goesOn':
        return go.hears?.resume()
      case 'finish':
        return go.hears?.finish()
      case 'mute': {
        if (this.deps.talk().how === 'write') return void this.setTalk({ how: 'free' })
        go.muted = !go.muted && !go.deaf
        go.deaf = false
        return void this.listen(go)
      }
      case 'how':
        return void this.setTalk({ how: NEXT[this.deps.talk().how] })
      case 'deaf':
        return this.noMore(go, VOICE_TEXT.noMicrophone)
    }
  }
}
