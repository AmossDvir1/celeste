// What a paired phone's requests do. Only PHONE_METHODS get here (the bridge refuses the rest); this keeps each one to
// what a remote should do: files only as the phone sends them itself, project files only inside the project of a Develop
// session, only folders the person already used, their usual settings.

import type { AttachmentInfo, ContextRef, Effort, ModelInfo, VendorId } from '@shared/agent'
import type { CoreApi, SessionSummary } from '@shared/api'
import {
  likeNewest,
  PHONE_ATTACH_PART,
  PHONE_CONTEXT_MAX,
  PHONE_UPLOAD_MAX_BYTES,
  PHONE_UPLOAD_MAX_FILES,
  type PhoneBootstrap,
  type PhoneMessage,
  type PhoneMethod,
  type PhoneModelChoice,
  type PhoneModels,
  type PhoneNewSession,
  type PhoneProject,
  type PhoneRemote,
  type PhoneRemoteAsk,
  type PhoneRemoteInfo,
  type PhoneUploaded,
  type PhoneUploadPart,
  type PhoneWorkflow
} from '@shared/phone'
import { isMoonPattern } from '@shared/moons'
import type { PhoneHandsNext } from '@shared/phone-hands'
import type { VoiceHelper } from '@shared/voice'
import { checkInputs, type InputDef, type WorkflowFull } from '@shared/workflow'
import { readFilePart } from './file'

/** What a workflow's Start step asks for. */
const startInputs = (w: WorkflowFull): InputDef[] => {
  const start = w.definition.nodes.find((n) => n.type === 'start')
  return start && start.type === 'start' ? start.inputs : []
}

type Api = Pick<CoreApi, 'app.bootstrap' | 'sessions.create' | 'sessions.send'> & Partial<CoreApi>

const VENDORS: VendorId[] = ['copilot', 'claude']

/**
 * The models of the assistants connected on the computer, as its model menu lists them. Asking a vendor starts its
 * program, so only connected ones are asked, and the answer is kept for checking what a phone picks.
 */
async function connectedModels(a: Api, kept: Map<VendorId, ModelInfo[]>): Promise<ModelInfo[]> {
  const connected = VENDORS.filter((v) => a['app.bootstrap']().vendors[v])
  for (const v of [...kept.keys()]) if (!connected.includes(v)) kept.delete(v)
  await Promise.all(
    connected.map(async (v) => {
      const list = a['vendor.models'] ? await a['vendor.models'](v).catch(() => []) : []
      if (list.length) kept.set(v, list)
      else kept.delete(v)
    })
  )
  return VENDORS.flatMap((v) => kept.get(v) ?? [])
}

/** The model and effort a phone picked, checked against what the computer offers. Throws a message fit to show. */
async function checkChoice(a: Api, kept: Map<VendorId, ModelInfo[]>, choice: PhoneModelChoice, vendor?: VendorId): Promise<{ model: ModelInfo; effort: Effort | null }> {
  const find = () => VENDORS.flatMap((v) => kept.get(v) ?? []).find((m) => m.id === choice.model && (!vendor || m.vendor === vendor))
  const model = find() ?? (await connectedModels(a, kept), find())
  if (!model) throw new Error(vendor ? 'This chat cannot use that model. Its assistant stays the same.' : 'That model is not available on the computer now.')
  const effort = choice.effort && model.efforts.includes(choice.effort) ? choice.effort : model.efforts.length ? (model.defaultEffort ?? model.efforts[0] ?? null) : null
  return { model, effort }
}

/** A short title from the first message, as the sidebar shows it until a better one is written. */
export function titleFromText(text: string): string {
  const words = text.trim().replace(/\s+/g, ' ')
  if (!words) return 'New chat'
  return words.length > 60 ? `${words.slice(0, 59).trimEnd()}…` : words
}

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p

/** The projects the person used for Develop, newest first. A session in a separate copy counts for the project it was copied from. */
export async function recentProjects(a: Api): Promise<PhoneProject[]> {
  const sessions = a['app.bootstrap']().sessions.filter((s) => s.mode === 'develop' && s.cwd)
  const copies = new Map<string, string>()
  if (sessions.some((s) => s.worktree) && a['project.worktrees']) {
    for (const w of await a['project.worktrees']().catch(() => [])) if (w.repo) copies.set(w.path, w.repo)
  }
  const last = new Map<string, number>()
  for (const s of sessions) {
    const path = s.worktree ? copies.get(s.cwd as string) : s.cwd
    if (path) last.set(path, Math.max(last.get(path) ?? 0, s.updatedAt))
  }
  const out: PhoneProject[] = []
  for (const [path, lastUsed] of [...last].sort((x, y) => y[1] - x[1]).slice(0, 12)) {
    const seen = a['project.inspect'] ? await a['project.inspect'](path).catch(() => null) : { exists: true, branch: null }
    if (seen?.exists) out.push({ path, name: baseName(path), branch: seen.branch, lastUsed })
  }
  return out
}

interface Upload {
  name: string
  mime: string
  /** By part number: parts of one file may arrive together and again (a part sent a second time after its answer was lost). */
  parts: Map<number, Buffer>
  bytes: number
  width?: number
  height?: number
}

const MAX_PARTS = 4096

const UPLOAD_ID = /^[\w-]{8,64}$/
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const PART_CHARS = Math.ceil(PHONE_ATTACH_PART / 3) * 4
/** Files saved for a phone and not yet sent: kept per phone, the oldest let go past this many. */
const KEPT_UPLOADS = 2 * PHONE_UPLOAD_MAX_FILES

const pixels = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 100_000 ? n : undefined)

/** The phone shows the end of a tool's output (the last 6,000 characters), so this much of each is sent. */
export const PHONE_OUTPUT_KEEP = 8000

/**
 * A chat's log for the phone. One command can print tens of megabytes, and the whole log goes in one reply: past the
 * relay's frame limit (6 MB) it closes the computer's line, and the phone drops and asks again, over and over. The end of
 * each tool's output is all the phone ever shows, so only that is sent.
 */
export function phoneLog(log: Awaited<ReturnType<CoreApi['sessions.get']>>): Awaited<ReturnType<CoreApi['sessions.get']>> {
  if (!log) return log
  return {
    ...log,
    events: log.events.map((s) => {
      const e = s.event
      if (e.type === 'tool.output' && e.text.length > PHONE_OUTPUT_KEEP) return { ...s, event: { ...e, text: e.text.slice(-PHONE_OUTPUT_KEEP) } }
      if (e.type === 'tool.completed' && e.result && e.result.length > PHONE_OUTPUT_KEEP) return { ...s, event: { ...e, result: e.result.slice(-PHONE_OUTPUT_KEEP) } }
      return s
    })
  }
}

/** The computer's side of the remote (`VoiceService.remote`). It decides itself what this phone may do. */
export interface RemoteControl {
  now(phone: string): PhoneRemote
  look(phone: { id: string; watch?: boolean | undefined }): Promise<PhoneRemoteInfo>
  begin(phone: { id: string; name: string }, ask: Partial<PhoneRemoteAsk> | undefined): Promise<PhoneRemote>
  say(phone: string, text: unknown, seen: unknown): void
  talk(phone: string, piece: unknown): void
  hear(phone: string, on: unknown): void
  files(phone: string, files: AttachmentInfo[]): void
  unfile(phone: string, id: string): void
  answer(phone: string, id: unknown, answer: unknown): void
  resume(phone: string): void
  stop(phone: { id: string; name: string }): void
  hands(phone: string, ask: unknown): Promise<PhoneHandsNext>
}

/** The vendors' names, for a sentence. */
const VENDOR_NAMES: Record<VendorId, string> = { copilot: 'GitHub Copilot', claude: 'Claude Agent', openai: 'OpenAI Codex', gemini: 'Google Gemini' }

/**
 * Who does the big tasks that a phone asks for: the model of the person's newest voice session, else of their newest chat, else their usual one, else
 * the first one that there is. It has to see pictures. One that only plans could do nothing, so it asks before each step instead, as on the voice screen.
 */
export async function remoteHelper(a: Api): Promise<{ helper: VoiceHelper; vendor: string } | null> {
  const { sessions, settings, vendors } = a['app.bootstrap']()
  const works = sessions.filter((s) => vendors[s.vendor])
  const like = works.filter((s) => s.mode === 'voice').sort((x, y) => y.updatedAt - x.updatedAt)[0] ?? likeNewest(works, 'chat')
  const models = async (vendor: VendorId) => (await a['vendor.models']?.(vendor).catch(() => [])) ?? []
  const usual = async () => {
    const connected = Object.keys(vendors).filter((v) => vendors[v as VendorId]) as VendorId[]
    const can = (await Promise.all(connected.map(models))).flat().filter((m) => m.images !== false)
    return can.find((m) => m.id === settings.defaults.model) ?? can[0]
  }
  const own = like && (await models(like.vendor)).find((m) => m.id === like.model)
  const model = own?.images !== false && own ? own : await usual()
  if (!model) return null
  const from = model === own ? like : undefined
  const approval = from?.approval ?? settings.defaults.approval
  const vendor = VENDOR_NAMES[model.vendor]
  // A vendor's own choice is called "Default", which says nothing without the vendor.
  const label = /^(default|auto)\b/i.test(model.label) ? vendor : model.label
  return { helper: { vendor: model.vendor, model: model.id, effort: from ? from.effort : model.efforts.length ? (model.defaultEffort ?? model.efforts[0] ?? null) : null, approval: approval === 'plan' ? 'ask' : approval, label }, vendor }
}

export function phoneCalls(
  api: () => Api,
  computerName: () => string,
  remote?: () => RemoteControl
): (method: PhoneMethod, params: unknown[], phone?: { id: string; name?: string; watch?: boolean }) => Promise<unknown> {
  const kept = new Map<VendorId, ModelInfo[]>()
  const uploading = new Map<string, Upload>()
  /** Files finished a moment ago, so a last part sent again (its answer was lost) gets the same answer. */
  const finished = new Map<string, PhoneUploaded>()
  const saved = new Map<string, Map<string, AttachmentInfo>>()

  /** A file arrives in parts. The first creates it; the last, once every part before it is there, saves it as an attachment. */
  const receive = (a: Api, phoneId: string, p: Partial<PhoneUploadPart> | undefined): PhoneUploaded | { part: number } => {
    if (!a['attachments.save']) throw new Error('Not available from a phone.')
    if (!p || typeof p.upload !== 'string' || !UPLOAD_ID.test(p.upload)) throw new Error('That file could not be sent. Try again.')
    const key = `${phoneId}:${p.upload}`
    const fail = (message: string): never => {
      uploading.delete(key)
      throw new Error(message)
    }
    const again = finished.get(key)
    if (again && p.last) return again
    let up = uploading.get(key)
    if (p.part === 0 && !up) {
      const mine = [...uploading.keys()].filter((k) => k.startsWith(`${phoneId}:`))
      while (mine.length >= PHONE_UPLOAD_MAX_FILES) uploading.delete(mine.shift() as string)
      up = {
        name: baseName(String(p.name ?? '')).slice(0, 200) || 'file',
        mime: String(p.mime ?? '').slice(0, 100) || 'application/octet-stream',
        parts: new Map(),
        bytes: 0,
        width: pixels(p.width),
        height: pixels(p.height)
      }
      uploading.set(key, up)
    }
    const n = p.part
    if (!up || typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n >= MAX_PARTS) return fail('That file could not be sent. Try again.')
    const data = typeof p.data === 'string' ? p.data : ''
    if (data.length > PART_CHARS || !BASE64.test(data)) return fail('That file could not be sent. Try again.')
    if (!up.parts.has(n)) {
      const bytes = Buffer.from(data, 'base64')
      up.bytes += bytes.length
      if (up.bytes > PHONE_UPLOAD_MAX_BYTES) return fail('That file is over 25 MB.')
      up.parts.set(n, bytes)
    }
    if (!p.last) return { part: up.parts.size }
    const ordered: Buffer[] = []
    for (let i = 0; i <= n; i++) {
      const part = up.parts.get(i)
      if (!part) return fail('That file could not be sent. Try again.')
      ordered.push(part)
    }
    uploading.delete(key)
    if (!up.bytes) throw new Error('That file is empty.')
    const whole = Buffer.concat(ordered)
    const info = a['attachments.save']({
      name: up.name,
      mime: up.mime,
      data: whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.byteLength) as ArrayBuffer,
      ...(up.width && up.height ? { width: up.width, height: up.height } : {})
    })
    const mine = saved.get(phoneId) ?? new Map<string, AttachmentInfo>()
    saved.set(phoneId, mine)
    mine.set(info.id, info)
    while (mine.size > KEPT_UPLOADS) {
      const [oldest] = mine.keys()
      mine.delete(oldest as string)
      a['attachments.discard']?.(oldest as string)
    }
    const done: PhoneUploaded = { id: info.id, name: info.name, mime: info.mime, size: info.size }
    finished.set(key, done)
    while (finished.size > KEPT_UPLOADS) finished.delete(finished.keys().next().value as string)
    return done
  }

  /** The files this phone sent, by the ids it gives. Nothing else on the computer can be named. */
  const files = (phoneId: string, ids: unknown): AttachmentInfo[] => {
    if (ids === undefined || ids === null) return []
    if (!Array.isArray(ids)) throw new Error('That message could not be sent. Try again.')
    const unique = [...new Set(ids.map(String))]
    if (unique.length > PHONE_UPLOAD_MAX_FILES) throw new Error(`Attach at most ${PHONE_UPLOAD_MAX_FILES} files.`)
    const mine = saved.get(phoneId)
    return unique.map((id) => {
      const info = mine?.get(id)
      if (!info) throw new Error('A file is no longer on the computer. Attach it again.')
      return info
    })
  }
  const used = (phoneId: string, list: AttachmentInfo[]) => {
    const mine = saved.get(phoneId)
    for (const f of list) mine?.delete(f.id)
  }

  const control = () => {
    if (!remote) throw new Error('Not available from a phone.')
    return remote()
  }

  return async (method, params, phone) => {
    const a = api()
    const phoneId = phone?.id ?? ''
    const me = { id: phoneId, name: phone?.name ?? '' }
    switch (method) {
      case 'phone.remote':
        return control().look({ id: phoneId, watch: phone?.watch })
      case 'phone.remoteBegin':
        return control().begin(me, params[0] as Partial<PhoneRemoteAsk> | undefined)
      case 'phone.remoteSay':
        return control().say(phoneId, params[0], params[1])
      case 'phone.remoteTalk':
        return control().talk(phoneId, params[0])
      case 'phone.remoteHear':
        return control().hear(phoneId, params[0])
      case 'phone.remoteFiles':
        return control().files(phoneId, files(phoneId, params[0]))
      case 'phone.remoteAnswer':
        return control().answer(phoneId, params[0], params[1])
      case 'phone.remoteResume':
        return control().resume(phoneId)
      case 'phone.remoteStop':
        return control().stop(me)
      case 'phone.hands':
        return control().hands(phoneId, params[0])
      case 'phone.upload':
        return receive(a, phoneId, params[0] as Partial<PhoneUploadPart> | undefined)
      case 'phone.file': {
        // Only files of a chat's own folder, one part at a time (see file.ts).
        const [id, path, part] = params as [unknown, unknown, unknown]
        return readFilePart(a['app.bootstrap']().dataDir, id, path, part)
      }
      case 'phone.discard': {
        const id = String(params[0] ?? '')
        remote?.().unfile(phoneId, id)
        if (saved.get(phoneId)?.delete(id)) a['attachments.discard']?.(id)
        return undefined
      }

      case 'phone.models': {
        const reply: PhoneModels = { models: await connectedModels(a, kept), pinned: a['app.bootstrap']().settings.pinnedModels ?? [] }
        return reply
      }
      case 'phone.workflows': {
        if (!a['workflows.list'] || !a['workflows.get']) return []
        const get = a['workflows.get']
        return a['workflows.list']().flatMap((s): PhoneWorkflow[] => {
          const w = get(s.id)
          return w ? [{ id: w.id, name: w.name, description: w.description, inputs: startInputs(w) }] : []
        })
      }
      case 'phone.runWorkflow': {
        // A run started from the phone works in the workflow's own folder (a phone never names one), and asks before it does
        // anything, as every run does: that card reaches the phone too.
        const [id, given] = params as [unknown, Record<string, unknown> | undefined]
        const w = a['workflows.get']?.(String(id))
        if (!w || !a['workflows.run']) throw new Error('That workflow is no longer on the computer.')
        const inputs = checkInputs(startInputs(w), given && typeof given === 'object' ? given : {})
        return a['workflows.run'](w.id, inputs, { folder: '', startedBy: 'you' })
      }
      case 'phone.setModel': {
        // Only the model and its effort: a chat keeps its assistant, as on the computer.
        const [id, choice] = params as [unknown, PhoneModelChoice | undefined]
        const session = a['app.bootstrap']().sessions.find((s) => s.id === String(id))
        if (!session) throw new Error('This chat is no longer on the computer.')
        if (!a['sessions.update']) throw new Error('Not available from a phone.')
        const { model, effort } = await checkChoice(a, kept, { ...choice, model: String(choice?.model ?? '') }, session.vendor)
        return a['sessions.update'](session.id, { model: model.id, effort })
      }
      case 'phone.hello': {
        const b = a['app.bootstrap']()
        const reply: PhoneBootstrap = { computer: computerName(), version: b.version, userName: b.settings.userName, theme: b.settings.theme, sessions: b.sessions, moons: true, ...(remote ? { remote: remote().now(phoneId) } : {}) }
        return reply
      }
      case 'phone.projects':
        return recentProjects(a)
      case 'phone.newChat': {
        const text = String(params[0] ?? '').slice(0, 100_000)
        const sent = files(phoneId, params[2])
        if (!text.trim() && !sent.length) throw new Error('Write something first.')
        const how = (params[1] as PhoneNewSession | undefined) ?? { mode: 'chat' }
        const b = a['app.bootstrap']()
        const title = titleFromText(text.trim() ? text : (sent[0]?.name ?? ''))
        // A model the phone picked is checked before anything is made, a separate copy included.
        const picked = how.model ? await checkChoice(a, kept, how) : null
        // Two Moons: what they do is one of the four, and the other moon's model is one the computer offers, checked the same way.
        if (how.moons && !isMoonPattern(how.moons.pattern)) throw new Error('This computer does not know that kind of chat with two moons.')
        const otherMoon = how.moons?.model ? await checkChoice(a, kept, how.moons) : null
        let place: { cwd?: string; branch?: string } = {}
        if (how.mode === 'develop') {
          // Only a folder the person already used for Develop on the computer: a phone never names a new one.
          const project = (await recentProjects(a)).find((p) => p.path === how.project)
          if (!project) throw new Error('Choose one of your projects. New ones are added from the computer.')
          if (how.copy) {
            if (!a['project.createWorktree']) throw new Error('Separate copies are not available.')
            const copy = await a['project.createWorktree'](project.path, title)
            place = { cwd: copy.path, branch: copy.branch }
          } else place = { cwd: project.path, ...(project.branch ? { branch: project.branch } : {}) }
        }
        // It carries on with the assistant and model of the newest session of the same kind, else the newest of any kind,
        // else the person's defaults.
        const like = likeNewest(b.sessions, how.mode)
        const model = picked?.model.id ?? like?.model ?? b.settings.defaults.model
        const vendor = picked?.model.vendor ?? like?.vendor ?? (model.startsWith('claude') ? 'claude' : 'copilot')
        const effort = picked ? picked.effort : (like?.effort ?? null)
        const created: SessionSummary = a['sessions.create']({
          vendor,
          mode: how.mode,
          title,
          model,
          effort,
          // Plan mode is for one piece of work, and the phone neither shows nor changes it: a chat started there would only ever plan.
          approval: like && like.approval !== 'plan' ? like.approval : b.settings.defaults.approval,
          ...place,
          ...(how.moons ? { moons: { pattern: how.moons.pattern, vendor: otherMoon?.model.vendor ?? vendor, model: otherMoon?.model.id ?? model, effort: otherMoon ? otherMoon.effort : effort } } : {})
        })
        a['sessions.send'](created.id, { text, attachments: sent })
        used(phoneId, sent)
        return created
      }
      case 'sessions.rename': {
        // Only the name: the phone cannot change anything else about a chat through this.
        const [id, title] = params as [unknown, unknown]
        if (!a['sessions.update']) throw new Error('Not available from a phone.')
        const name = String(title ?? '').trim().slice(0, 200)
        if (!name) throw new Error('Give it a name first.')
        return a['sessions.update'](String(id), { title: name })
      }
      case 'sessions.pin': {
        // Only the pin: the phone cannot change anything else about a chat through this.
        const [id, pinned] = params as [unknown, unknown]
        if (!a['sessions.update']) throw new Error('Not available from a phone.')
        return a['sessions.update'](String(id), { pinned: pinned === true })
      }
      case 'sessions.send': {
        // Words, files the phone sent itself, and files of the project (the computer checks those stay inside it).
        const [id, input, mode] = params as [unknown, Partial<PhoneMessage> | undefined, unknown]
        const text = String(input?.text ?? '').slice(0, 100_000)
        const sent = files(phoneId, input?.attachments)
        const context = Array.isArray(input?.context) ? (input.context as ContextRef[]) : []
        if (context.length > PHONE_CONTEXT_MAX) throw new Error(`Add at most ${PHONE_CONTEXT_MAX} project files.`)
        if (!text.trim() && !sent.length && !context.length) throw new Error('Write something first.')
        const sendMode = mode === 'queue' || mode === 'stop' || mode === 'steer' ? mode : undefined
        const done = await a['sessions.send'](String(id), { text, attachments: sent, ...(context.length ? { context } : {}) }, sendMode)
        used(phoneId, sent)
        return done
      }
      case 'schedules.setEnabled': {
        // Off is always allowed. On only for a schedule that was switched off by hand: one paused because the workflow changed, or because
        // it kept failing, needs the person at the computer to look at it and approve it again.
        const [id, on] = params as [unknown, unknown]
        if (!a['schedules.setEnabled'] || !a['schedules.list']) throw new Error('Not available from a phone.')
        if (on === true) {
          const row = a['schedules.list']().find((s) => s.id === id)
          if (row?.pausedReason === 'edited' || row?.pausedReason === 'failures') throw new Error('Open Celeste on the computer to look at this schedule and approve it again.')
        }
        return a['schedules.setEnabled'](String(id), on === true)
      }
      case 'sessions.get':
        if (!a['sessions.get']) throw new Error('Not available from a phone.')
        return phoneLog(await a['sessions.get'](String(params[0])))
      default: {
        const fn = a[method as keyof CoreApi] as ((...x: unknown[]) => unknown) | undefined
        if (!fn) throw new Error('Not available from a phone.')
        return fn(...params)
      }
    }
  }
}
