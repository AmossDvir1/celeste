// The phone protocol: how the Celeste app on an Android phone talks to Celeste on a computer on the same Wi-Fi.
// See docs/PHONE_PLAN.md. Both ends import this file: Core (Node) and the phone app (a WebView), so the crypto is
// WebCrypto only (X25519, HKDF, AES-GCM, SHA-256), which both have.
//
// Pairing, with no code to type:
//   1. The phone makes a key pair and a random nonce, and sends a commitment to both: SHA-256(phone key ‖ nonce).
//   2. The computer answers with its own key and nonce.
//   3. The phone reveals its key and nonce. The computer checks them against the commitment.
//   4. Both show three emoji made from (computer key, phone key, both nonces). The person compares them and presses
//      Allow on the computer. Because the phone committed before it saw the computer's nonce, someone in the middle
//      gets one guess at matching the pictures, not millions (the same idea as Bluetooth's numeric comparison).
// After that, every request and every push is sealed with AES-GCM under a key both sides derive from their two key pairs.

import type { Effort, ModelInfo } from './agent'
import type { CorePush, SessionSummary } from './api'
import type { MoonPattern } from './moons'
import type { VoiceAnswer, VoiceQuestion, VoiceState } from './voice'
import type { InputDef } from './workflow'

export const PHONE_PROTOCOL = 1
/** mDNS service type the computer announces while phones may connect: `_celeste._tcp`. */
export const PHONE_SERVICE = 'celeste'
/** How long a request may be in flight before the computer refuses it as stale. */
export const PHONE_MAX_SKEW_MS = 120_000

/** What the phone may call. Everything else is refused before it reaches Core: a phone is never an admin. */
export const PHONE_METHODS = [
  'phone.hello',
  'phone.newChat',
  'phone.projects',
  'phone.models',
  'phone.setModel',
  'phone.reply',
  'phone.ack',
  'phone.attach',
  /** A file the person attaches to a message, in parts: `[PhoneUploadPart]`. `phone.discard` drops one that is not sent. */
  'phone.upload',
  'phone.discard',
  /** One part of a file the assistant made in a chat: `[sessionId, path, part]` → `PhoneFilePart`. */
  'phone.file',
  'phone.control',
  /** The phone's push token (Firebase), so the computer can wake it when the app is closed: `[token]`, or `[null]` to forget it. */
  'phone.push',
  /** The addresses to open the direct link with (`[]` → `PhoneLinkInfo`), and the phone's offer of one (`[PhoneLinkOffer]` → `PhoneLinkAnswer`). */
  'phone.linkInfo',
  'phone.link',
  /** Watch the computer's screen while the assistant uses it (`[PhoneLinkOffer]` → `PhoneLinkAnswer`, a video offer); `phone.watchStop` ends it. */
  'phone.watch',
  'phone.watchStop',
  /**
   * This phone as the remote for the computer: `[]` → `PhoneRemoteInfo`, `[PhoneRemoteAsk]`, `[text, question id or null]`, `[question id, VoiceAnswer]`,
   * then Continue and Stop. All but Stop are refused while Desktop control is off, and to every phone but the one that began.
   */
  'phone.remote',
  'phone.remoteBegin',
  'phone.remoteSay',
  /** The same with the voice, in pieces: `[PhoneTalk]`. */
  'phone.remoteTalk',
  /** Whether its voice is heard on this phone: `[boolean]`. */
  'phone.remoteHear',
  'phone.remoteFiles',
  'phone.remoteAnswer',
  'phone.remoteResume',
  'phone.remoteStop',
  /** The phone asks what to do on its own screen, while the person controls it with their voice: `[PhoneHandsAsk]` → `PhoneHandsNext`. */
  'phone.hands',
  'phone.workflows',
  'phone.runWorkflow',
  'sessions.get',
  'sessions.send',
  /** Edit, remove, send now, resume or clear the messages waiting behind a running turn. */
  'sessions.queue',
  'sessions.interrupt',
  /** Stop one command the assistant started in the background. */
  'sessions.stopBackground',
  /** Read the end of what a background command has written. */
  'sessions.backgroundOutput',
  /** Delete a chat for good (the computer's own undo is not offered on the phone). */
  'sessions.remove',
  'sessions.restore',
  /** Give a chat another name, and pin it to the top of the list or let it go. */
  'sessions.rename',
  'sessions.pin',
  'sessions.respondApproval',
  'sessions.respondAsk',
  /** The project folder of a Develop session, folder by folder, to choose files to add to a message. */
  'sessions.listFiles',
  'workflows.list',
  'runs.list',
  'runs.get',
  'runs.respondApproval',
  'runs.respondAsk',
  /** The schedules, and switching one off or on. Not making, changing or removing one: approving unattended work stays on the computer. */
  'schedules.list',
  'schedules.setEnabled'
] as const
export type PhoneMethod = (typeof PHONE_METHODS)[number]
export const isPhoneMethod = (m: string): m is PhoneMethod => (PHONE_METHODS as readonly string[]).includes(m)

/** The pushes a phone receives. Terminals, vendor sign-ins, devices and tools stay on the computer. */
export const PHONE_PUSHES: CorePush['type'][] = ['event', 'summary', 'removed', 'run', 'runEvent', 'workflows', 'schedules']

/** A phone that was allowed to connect. */
export interface PhoneRecord {
  id: string
  name: string
  /** The phone's public key, base64. */
  key: string
  pairedAt: number
  lastSeen: number
  /** How to wake this phone when its app is closed (Firebase Cloud Messaging, through the relay). */
  push?: { token: string; at: number }
  /** The person allowed this phone to watch the computer's screen while the assistant uses it. Off until switched on. */
  watch?: boolean
}

/** What the computer says about itself, before and after pairing. */
export interface PhoneHello {
  protocol: number
  /** The computer's name, as people know it ("DANA-PC"). */
  name: string
  /** A short id for this Celeste, so a phone can tell two computers with the same name apart. */
  id: string
  version: string
  /** The computer's public key, base64. */
  key: string
}

/** What `phone.hello` answers once paired: enough to draw the chat list. */
export interface PhoneBootstrap {
  computer: string
  version: string
  userName: string
  theme: 'dark' | 'light' | 'system'
  sessions: SessionSummary[]
  /** Where to find this computer away from home, when it has a relay. The phone keeps it with its pairing. */
  relay?: PhoneRelayInfo | null
  /** It can start a chat with two moons from a phone. An older Celeste does not say so, and would make an ordinary chat of it. */
  moons?: boolean
  /** A phone can be its remote, and how that is now. An older Celeste does not say so. */
  remote?: PhoneRemote
}

/**
 * How it is with the remote (docs/plans/VOICE_CONTROL_PLAN.md, 7.1). A phone that has nothing to do with it only learns that somebody controls the
 * computer, and who: what is asked for there is not its business.
 */
export interface PhoneRemote {
  on: boolean
  /** This phone has it. The rest is there only then. */
  mine: boolean
  /** The phone that has it, or null: somebody at the computer itself. */
  by: string | null
  state?: VoiceState | null
  /** The question that waits. An answer says which one it is for: on its way there another one can have come up. */
  question?: VoiceQuestion | null
  /** What it may use, in words, and whether that is the whole computer. */
  where?: string
  whole?: boolean
  /** It is about this phone itself, and nothing is done at the computer. */
  phone?: true
  until?: number | null
  /** The longest sentence that can be written now. */
  most?: number
  /** It can be talked to. Not there when Celeste is older than that. */
  talk?: boolean
  /** Its voice is heard on this phone. Not there when nobody talks (no Gemini key), or when Celeste is older than that. */
  aloud?: boolean
  /** The files that go with the next thing they ask for. Not there when Celeste is older than that. */
  files?: PhoneUploaded[]
  /** A big task that an assistant does. `ms`: for how long already. Not there when there is none, or when Celeste is older than that. */
  task?: { by: string; wish: string; doing: string; ms: number; over?: 'done' | 'stopped' }
  /** The chat of a big task. */
  sessionId?: string | null
  /** How this phone's last one ended. */
  ended?: string
}
/** Sent on a phone's stream only, because each phone learns something else. */
export interface PhoneRemotePush {
  type: 'remote'
  now: PhoneRemote
}

/** A piece of what Celeste says, for the phone that is the remote and wants to hear it. */
export interface PhoneVoicePush {
  type: 'remoteVoice'
  /** Which of the things that it says this belongs to: when it began, by the computer's clock. A later one is always larger. */
  at: number
  /** 24 kHz, one channel, packed (phone-hear.ts). Empty: that is over, because they answered or said something else. */
  sound: string
}

/**
 * A piece of what somebody says while they hold the button: 16 kHz, one channel, 16 bits. Each piece goes in a call of its own, so they can arrive in
 * another order than they were said.
 */
export interface PhoneTalk {
  /** Which press of the button it belongs to. */
  id: string
  /** Its place, from 0. */
  n: number
  /** Base64. */
  sound: string
  /** With the first piece: the question that was on the phone when they began, or null. */
  asked?: string | null
  /** With the last piece. `dropped`: all of it counts as not said, whatever is still on its way. */
  end?: 'said' | 'dropped'
}

/** What the start card on the phone shows. */
export interface PhoneRemoteInfo {
  now: PhoneRemote
  /** Why it cannot begin now, in a sentence, or null. */
  why: string | null
  windows: { id: number; title: string; app: string }[]
  /** There is a Gemini key: in one window the quick way, by names and without pictures. */
  quick: boolean
  /** It can be talked to from a phone. Not there when Celeste is older than that. */
  talk?: boolean
  /** Who does what is too big for that, and all of it when there is no key. Null: nobody, so only one window can be chosen. */
  helper: { label: string; vendor: string } | null
  /** The switch "Show my screen on it" is on for this phone. */
  watch: boolean
  /** Whether this phone can be controlled itself, and why that cannot begin now, or null. Not there when Celeste is older than that. */
  phone?: { why: string | null }
}
export interface PhoneRemoteAsk {
  /** `phone`: this one, which has said yes to `go` and asks for work already. */
  where: { kind: 'screen' } | { kind: 'window' | 'app'; windowId: number } | { kind: 'phone'; go: string }
  minutes: number
  /** Its voice should be heard on the phone. An older app does not say so, and could not play it. */
  aloud?: boolean
  /** The phone has told them what goes to Google then (`VoiceAsk.quick`). An older app does not say so. */
  quick?: boolean
}
export type PhoneRemoteAnswer = VoiceAnswer

/**
 * The session a new one from the phone is like (its model, its effort, how it asks): the newest of the same kind, else of any kind, that the person
 * started and that works. A helper or a second moon has a model and a mode given to it, and two reviews are always in plan mode.
 */
export function likeNewest<T extends Pick<SessionSummary, 'mode' | 'updatedAt' | 'parentId' | 'moons'>>(sessions: T[], mode: 'chat' | 'develop'): T | undefined {
  const own = sessions.filter((s) => !s.parentId && s.moons?.pattern !== 'reviews').sort((x, y) => y.updatedAt - x.updatedAt)
  return own.find((s) => s.mode === mode) ?? own[0]
}

/** A project the phone may start a Develop session in: one the person already used for Develop on the computer. */
export interface PhoneProject {
  path: string
  name: string
  /** The branch it is on now, if it is a git project. */
  branch: string | null
  lastUsed: number
}

/** The models the phone may pick, from the assistants connected on the computer, and the ones the person pinned there. */
export interface PhoneModels {
  models: ModelInfo[]
  pinned: string[]
}

/** A model from `phone.models`, and its effort. Left out, the session carries on with the person's usual one. */
export interface PhoneModelChoice {
  model?: string
  effort?: Effort | null
}

/** How the phone starts a session. A Develop session needs one of `phone.projects`; a phone can never name another folder. */
export type PhoneNewSession = ({ mode: 'chat' } | { mode: 'develop'; project: string; /** Work in a separate copy (a git worktree) on a new branch. */ copy?: boolean }) &
  PhoneModelChoice & {
    /** A chat with two agents (docs/plans/TWO_MOONS_PLAN.md): what they do, and the model of the OTHER one (the chat's own is the pen's). Left out, it uses the same. */
    moons?: { pattern: MoonPattern } & PhoneModelChoice
  }

/**
 * Phone abilities: what the assistant may ask the phone to do (docs/PHONE_PLAN.md, step A2). Each is switched on in the app,
 * and each request (except `status`) is approved on the phone by the person holding it.
 */
export type PhoneAbility =
  | 'status'
  | 'notifications'
  | 'notification_reply'
  | 'notification_dismiss'
  | 'open'
  | 'alarm'
  | 'location'
  /** Photos and files the person picks on the phone; they arrive with `phone.attach` before the reply. */
  | 'photos'
  | 'files'
  | 'calendar'
  | 'calendar_add'
  /** Texts and calls: the phone's own app opens with everything filled in, and the person presses Send or Call. */
  | 'message'
  | 'call'
  /** Phone control (step A3): asked for once, on the phone, for a limited time; then the actions below need no card each. */
  | 'control_request'
  | 'control_screen'
  | 'control_tap'
  | 'control_type'
  | 'control_swipe'
  | 'control_key'
  | 'control_release'
  /** The person at the computer wants to control this phone with their voice: a card asks, and with a yes the phone asks for work (`phone.hands`). */
  | 'control_voice'
export interface PhoneRequest {
  id: string
  ability: PhoneAbility
  args: Record<string, unknown>
  /** The chat that asks, for the card on the phone. */
  chat: string
}
/** Sent on a phone's stream only: the computer asks it to do something. Not a CorePush; other windows never see it. */
export interface PhoneRequestPush {
  type: 'phoneRequest'
  request: PhoneRequest
}
/** Sent on a phone's stream when the person pressed Stop in the chat: drop these requests' cards, and end phone control. */
export interface PhoneCancelPush {
  type: 'phoneCancel'
  ids: string[]
  endControl: boolean
  /** Why control ends, for the phone to show. Left out: Stop was pressed in the chat. */
  why?: string
}

/** The phone's answer, with `phone.reply`. */
export interface PhoneReply {
  id: string
  ok: boolean
  text: string
  /** A screenshot, for phone control: JPEG, base64. */
  image?: { mime: string; data: string }
}

/** A workflow the phone may start: what Start asks for, and nothing of what its steps do (the run's own card shows that). */
export interface PhoneWorkflow {
  id: string
  name: string
  description: string
  inputs: InputDef[]
}

/**
 * What happened to phone control on the phone, with `phone.control`, for the card in the computer's chat. The computer
 * writes the start and each action itself; only what the person does on the phone comes from there.
 */
export interface PhoneControlReport {
  state: 'paused' | 'resumed' | 'ended'
  /** Why it ended, in the person's words ("The user pressed Stop on the phone."). */
  why?: string
  /** How many actions it took, when it ended. */
  actions?: number
}

/**
 * Part of a file the person picked on the phone (a photo or a document), with `phone.attach`, sent before the
 * `phone.reply` that answers the request. Files go one after another, each in parts, in order.
 */
export interface PhoneAttachPart {
  /** The request it answers. */
  id: string
  /** Which file, from 0. */
  file: number
  name: string
  mime: string
  /** Which part of the file, from 0. */
  part: number
  /** The part's bytes, base64. */
  data: string
  /** The file's last part. */
  last: boolean
}
/** Bytes in one part: base64 twice over (here, then sealed), a part stays well under the bridge's 4 MB limit on a call. */
export const PHONE_ATTACH_PART = 1_048_576
export const PHONE_ATTACH_MAX_FILES = 10
/** All the files for one request together. */
export const PHONE_ATTACH_MAX_BYTES = 40 * 1_048_576

/**
 * Part of a file the person attaches to a message on the phone, with `phone.upload`. The parts of one file go under the same
 * `upload`: part 0 first, then the others in any order (and again, if an answer was lost), then the last, which saves it on
 * the computer once every part before it is there, and answers with its `PhoneUploaded`.
 */
export interface PhoneUploadPart {
  /** Chosen by the phone for this file: 8 to 64 letters, digits, `_` and `-`. */
  upload: string
  name: string
  mime: string
  /** Which part of the file, from 0. */
  part: number
  /** The part's bytes, base64 (at most `PHONE_ATTACH_PART` bytes). */
  data: string
  /** The file's last part. */
  last: boolean
  /** Of an image. */
  width?: number
  height?: number
}
/** A file saved from `phone.upload`; its `id` goes in the `attachments` of a message. */
export interface PhoneUploaded {
  id: string
  name: string
  mime: string
  size: number
}
/**
 * One part of a file the assistant made in a chat, sent by the computer for `phone.file` (`[sessionId, path, part]`). A file goes in
 * parts of `PHONE_ATTACH_PART` bytes, never as one message: the relay, the direct link and a Wi-Fi call each refuse one that is large.
 */
export interface PhoneFilePart {
  name: string
  mime: string
  /** Bytes in the whole file, the same in every part; if it changes between parts the file was written meanwhile. */
  size: number
  /** Which part this is, from 0, and how many there are. */
  part: number
  parts: number
  /** The part's bytes, base64. */
  data: string
}
/** The largest file the phone fetches from the computer. */
export const PHONE_FILE_MAX_BYTES = 100 * 1_048_576

/** The most a phone may attach to one message, as on the computer. */
export const PHONE_UPLOAD_MAX_FILES = 10
export const PHONE_UPLOAD_MAX_BYTES = 25 * 1_048_576
/** Files and folders of the project a message may carry (Develop), as on the computer. */
export const PHONE_CONTEXT_MAX = 20

/** What `sessions.send` takes from a phone: the words, the ids of files sent with `phone.upload`, and files of the project (Develop). */
export interface PhoneMessage {
  text: string
  attachments?: string[]
  context?: { path: string; kind: 'file' | 'dir' }[]
}

/** A pairing waiting for the person at the computer. */
export interface PhonePairRequest {
  pairId: string
  name: string
  emoji: string[]
  at: number
}

/** What Settings → Phone shows. */
export interface PhoneStatus {
  enabled: boolean
  /** Listening and announced on the network. */
  running: boolean
  port: number | null
  /** The computer's addresses on the local network. The first is the likeliest. */
  addresses: string[]
  phones: PhoneRecord[]
  /** The page that installs the app, for the QR code. Null when not running. */
  installUrl: string | null
  /** An app file (APK) is there to hand out. */
  apk: boolean
  pending: PhonePairRequest | null
  error?: string
  /** Something about the network that keeps phones out (Windows: it is set to Public), with how to fix it. */
  network?: string
  /** Away from home: `off` when there is no relay or no paired phone, else the line to the relay. */
  relay: 'off' | 'connecting' | 'connected'
}

/** The pictures the two screens compare. 64 that are easy to tell apart and to say out loud. */
export const SAS_EMOJI = [
  '🦊', '🌙', '🎈', '🐢', '🍋', '🚲', '🎸', '🌵', '🐙', '🍉', '🚀', '🎩', '🐝', '🍄', '⚓', '🎲',
  '🦋', '🍩', '🔑', '🐳', '🌈', '🍒', '🧭', '🐧', '🌻', '🍕', '🛶', '🦉', '🍪', '🔔', '🐞', '⛄',
  '🦒', '🍍', '📷', '🐸', '🌋', '🥕', '🎁', '🦀', '🍇', '🧲', '🐼', '🌶', '🛸', '🦔', '🥨', '🎯',
  '🐬', '🍓', '🧩', '🦜', '🌽', '🎺', '🐌', '🍎', '🪁', '🦈', '🥥', '💡', '🐿', '🌰', '🎻', '🦩'
]

const enc = new TextEncoder()
const dec = new TextDecoder()
const subtle = () => globalThis.crypto.subtle

export function toB64(bytes: Uint8Array | ArrayBuffer): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let s = ''
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i] as number)
  return btoa(s)
}
export function fromB64(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text)
  const out = new Uint8Array(new ArrayBuffer(s.length))
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}
export function randomB64(bytes = 16): string {
  return toB64(globalThis.crypto.getRandomValues(new Uint8Array(new ArrayBuffer(bytes))))
}
const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(new ArrayBuffer(parts.reduce((n, p) => n + p.length, 0)))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** A private key as JSON (a JWK). */
export type Jwk = Record<string, unknown>

/** A key pair that can be kept as text: the private half as a JWK, the public half as raw base64. */
export interface StoredKeyPair {
  pub: string
  priv: Jwk
}

/**
 * X25519 done outside WebCrypto, for phones whose WebView is older than Chrome 133 (which added X25519 to WebCrypto).
 * The phone app passes an audited pure-JS one (@noble/curves). Keys look the same either way (an OKP JWK and raw bytes),
 * so a phone whose WebView is updated later keeps its pairing.
 */
export interface X25519Fallback {
  /** A new private key (32 random bytes) and its public key. */
  keyPair(): { priv: Uint8Array; pub: Uint8Array }
  shared(priv: Uint8Array, peerPub: Uint8Array): Uint8Array
}
let fallback: X25519Fallback | null = null
let nativeX25519: Promise<boolean> | null = null
/** `force` is for tests: true uses the fallback even where WebCrypto has X25519, false goes back to asking WebCrypto. */
export function setX25519Fallback(impl: X25519Fallback | null, force?: boolean): void {
  fallback = impl
  if (force !== undefined) nativeX25519 = force ? Promise.resolve(false) : null
}
function hasNativeX25519(): Promise<boolean> {
  nativeX25519 ??= Promise.resolve(subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])).then(
    () => true,
    () => false
  )
  return nativeX25519
}
async function useFallback(): Promise<X25519Fallback | null> {
  if (await hasNativeX25519()) return null
  if (!fallback) throw new Error('This phone’s web view is too old for Celeste’s encryption. Update “Android System WebView” from the Play Store.')
  return fallback
}
const b64url = (b: Uint8Array) => toB64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64url = (s: string) => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))

export async function makeKeyPair(): Promise<StoredKeyPair> {
  const f = await useFallback()
  if (f) {
    const { priv, pub } = f.keyPair()
    return { pub: toB64(pub), priv: { kty: 'OKP', crv: 'X25519', d: b64url(priv), x: b64url(pub), ext: true, key_ops: ['deriveBits'] } }
  }
  const pair = (await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])) as unknown as { publicKey: CryptoKey; privateKey: CryptoKey }
  return { pub: toB64(await subtle().exportKey('raw', pair.publicKey)), priv: (await subtle().exportKey('jwk', pair.privateKey)) as Jwk }
}

async function sharedBits(priv: Jwk, peerPub: string): Promise<ArrayBuffer> {
  const f = await useFallback()
  if (f) {
    const bits = f.shared(fromB64url(String(priv['d'])), fromB64(peerPub))
    return concat(bits).buffer
  }
  const mine = await subtle().importKey('jwk', priv as never, { name: 'X25519' }, false, ['deriveBits'])
  const theirs = await subtle().importKey('raw', fromB64(peerPub), { name: 'X25519' }, false, [])
  return subtle().deriveBits({ name: 'X25519', public: theirs }, mine, 256)
}

/**
 * The raw 32-byte key one computer and one phone share. Either side computes it from its private half and the other's
 * public half. The phone hands it to its background service, which seals and opens with plain AES-GCM.
 */
export async function sessionKeyBytes(priv: Jwk, peerPub: string, computerPub: string, phonePub: string): Promise<Uint8Array<ArrayBuffer>> {
  const bits = await sharedBits(priv, peerPub)
  const base = await subtle().importKey('raw', bits, 'HKDF', false, ['deriveBits'])
  const out = await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('celeste-phone-v1'), info: concat(fromB64(computerPub), fromB64(phonePub)) }, base, 256)
  return new Uint8Array(out)
}

/** The shared key, ready for `seal` and `open`. */
export async function sessionKey(priv: Jwk, peerPub: string, computerPub: string, phonePub: string): Promise<CryptoKey> {
  const raw = await sessionKeyBytes(priv, peerPub, computerPub, phonePub)
  return subtle().importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

/** Seals a value for the other side: base64 of a 12-byte IV followed by the AES-GCM ciphertext. `label` binds it to its use. */
export async function seal(key: CryptoKey, value: unknown, label: string): Promise<string> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)))
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(label) }, key, enc.encode(JSON.stringify(value)))
  return toB64(concat(iv, new Uint8Array(ct)))
}

/** Opens what `seal` made, or throws when it was changed, made with another key, or for another use. */
export async function open<T = unknown>(key: CryptoKey, box: string, label: string): Promise<T> {
  const bytes = fromB64(box)
  if (bytes.length < 29) throw new Error('Too short')
  const pt = await subtle().decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: enc.encode(label) }, key, bytes.slice(12))
  return JSON.parse(dec.decode(pt)) as T
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest('SHA-256', concat(...parts)))
}

/** Step 1: what the phone sends before it sees anything of the computer's. */
export async function commitment(phonePub: string, phoneNonce: string): Promise<string> {
  return toB64(await sha256(enc.encode('celeste-commit'), fromB64(phonePub), fromB64(phoneNonce)))
}

/** Step 4: the three pictures. The same on both screens unless someone is in the middle. */
export async function pairingEmoji(computerPub: string, phonePub: string, phoneNonce: string, computerNonce: string): Promise<string[]> {
  const h = await sha256(enc.encode('celeste-sas'), fromB64(computerPub), fromB64(phonePub), fromB64(phoneNonce), fromB64(computerNonce))
  return [0, 1, 2].map((i) => SAS_EMOJI[(h[i] as number) & 63] as string)
}

/** Labels for `seal`, so a sealed request can never be replayed as a response or a push. */
export const LABEL = {
  request: 'celeste-rpc-request',
  response: 'celeste-rpc-response',
  push: 'celeste-push',
  listen: 'celeste-listen',
  /** The public-signalling backup (src/shared/signal.ts). */
  signal: 'celeste-signal'
} as const

// ── Away from home: the relay (docs/PHONE_PLAN.md 7.1, relay/README.md) ──────────────────────────────────────────────
// The computer and the phone each open a WebSocket outward to the relay, which passes text between them and reads none
// of it: every request, reply and push inside is sealed exactly as on the Wi-Fi. Pairing never goes through the relay.

/** The project's relay (relay/, deployed to the project's Cloudflare account on 11 November 2026). Empty would mean away-from-home is not offered. */
export const DEFAULT_RELAY_URL = 'wss://celeste-relay.celesteapp.workers.dev'
/** WebSocket subprotocols: how each side says who it is. The computer adds its room secret as a second one. */
export const RELAY_HOST_PROTOCOL = 'celeste.host'
export const RELAY_PHONE_PROTOCOL = 'celeste.phone'

/** Where a phone finds its computer away from home. The room name is a secret both sides keep. */
export interface PhoneRelayInfo {
  /** Like wss://relay.example.workers.dev */
  url: string
  room: string
}

/** An address a WebRTC peer uses to find the other: STUN to learn its own, TURN to be carried when it cannot be reached. */
export interface IceServer {
  urls: string[]
  username?: string
  credential?: string
}

/** What the computer gives the phone to open a direct link: the servers, or null when it cannot make one. */
export interface PhoneLinkInfo {
  servers: IceServer[] | null
}
/** The phone's session description, with its candidates gathered (no trickling: two calls open a link). */
export interface PhoneLinkOffer {
  sdp: string
}
export interface PhoneLinkAnswer {
  sdp: string
}

/**
 * What a wake carries (sealed for the phone, in one Firebase data message): either something the person should see, or
 * one of the pushes the app's stream carries. The phone opens it with the same key as everything else.
 */
export type PhoneWake =
  | { type: 'notify'; kind: 'approval' | 'ask'; id: string; sessionId: string; chat: string; text: string }
  /** A workflow run needs the person, or a scheduled run failed or finished: shown as a plain notice (the phone's app has nothing to open for it yet). `chat` is the title. */
  | { type: 'notify'; kind: 'run'; id: string; sessionId: string; chat: string; text: string; runId?: string }
  | PhoneRequestPush
  | PhoneCancelPush

/** What a phone sends through the relay: the same sealed boxes as `POST /rpc` and `GET /events`. */
export type RelayPhoneFrame = { t: 'rpc'; id: number; phone: string; box: string } | { t: 'listen'; phone: string; auth: string }
/** What the computer answers through the relay. */
export type RelayHostFrame =
  | { t: 'rpc'; id: number; status: number; box?: string; error?: string }
  | { t: 'listen'; ok: true }
  | { t: 'listen'; ok: false; error: string }
  | { t: 'push'; box: string }

const b64urlText = (b: Uint8Array) => toB64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/**
 * The computer's room on the relay and the secret that proves the room is its own, both made from its private key, so
 * there is nothing more to store and nobody else can work them out.
 */
export async function relayRoom(priv: Jwk): Promise<{ room: string; secret: string }> {
  const d = enc.encode(String(priv['d']))
  const room = await sha256(enc.encode('celeste-relay-room'), d)
  const secret = await sha256(enc.encode('celeste-relay-host'), d)
  return { room: b64urlText(room.slice(0, 16)), secret: b64urlText(secret) }
}

/** The WebSocket address of a room. */
export function relaySocketUrl(url: string, room: string): string {
  return `${url.replace(/\/+$/, '').replace(/^http/, 'ws')}/v1/${room}`
}

/** A sealed request's contents. `n` is random and `ts` is the phone's clock: together they stop a recorded request being sent again. */
export interface SealedCall {
  id: number
  method: PhoneMethod
  params: unknown[]
  ts: number
  n: string
}
export type SealedReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string }
