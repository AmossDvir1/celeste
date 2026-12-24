/*
 * Voice control: the person says or writes what to press, Gemini answers with the names of the buttons, and Celeste presses them (see
 * docs/plans/VOICE_CONTROL_PLAN.md). This file holds the rules that need no screen, no microphone and no network, so they can be tested:
 * how things are named for Gemini, which thing a name means, what is asked about first, the limits, and the sentences the person reads.
 */
import { isConsequential, type ElementInfo } from './desktop'

/** The keys to hold while talking: the first one that no other program has. */
export const VOICE_TALK_KEYS = ['Control+Alt+Space', 'Control+Shift+Space'] as const
export type VoiceTalkKeys = (typeof VOICE_TALK_KEYS)[number]

export const VOICE_LIMITS = {
  /** Let go sooner than this, the talk key opens the field instead of listening. */
  tapMs: 300,
  /** The longest sentence that can be written. */
  maxWritten: 500,
  /** The most presses for one command. */
  maxClicks: 10,
  maxTalkMs: 30_000,
  /** An answer that comes later than this, after the keys were let go or Enter was pressed, is dropped. */
  answerWithinMs: 10_000,
  /** How long the next name is looked for, while a program opens a screen. */
  appearMs: 2_000,
  /** How long a question on the bar waits. No answer is a no. */
  askMs: 30_000,
  /** A conversation with Gemini that has grown past this many tokens is replaced by a fresh one. */
  renewTokens: 3_000,
  /** The most tokens in one go. Then voice control ends. */
  maxTokens: 500_000
} as const

/** Who speaks or writes, and what is controlled: two separate things. */
export type VoiceFrom = { at: 'computer' } | { at: 'phone'; phoneId: string }
export type VoiceTarget = { kind: 'window' | 'app'; windowId: number } | { kind: 'phone'; phoneId: string }

/** What the bar (or the phone, when it is the remote) shows. */
export type VoiceState =
  | { kind: 'ready' }
  /** The field is open: nothing is pressed meanwhile. */
  | { kind: 'writing' }
  /** Someone at the computer moved the mouse while a phone was in control. */
  | { kind: 'paused'; text: string }
  | { kind: 'listening'; level: number }
  | { kind: 'working'; heard: string; done: string[] }
  | { kind: 'asking'; heard: string; label: string }
  /** Not done, and why. The next command can follow at once. */
  | { kind: 'note'; text: string }
  /** Voice control cannot go on. */
  | { kind: 'problem'; text: string }

/* ---------- names ---------- */

/** Something that can be pressed. `on` is there only for a switch whose state is known. A password field has no name, so it is never sent. */
export type VoiceThing = Pick<ElementInfo, 'id' | 'name'> & { on?: boolean }

/** Marks that turn the direction of a text around, or join its letters: a person cannot see them, and programs in Hebrew or Arabic put them in names. */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/** What two names must share to be the same: capitals, repeated spaces, "…" and "&" do not count. There is no "nearly the same". */
function plain(name: string): string {
  const flat = name.normalize('NFC').replace(INVISIBLE, '').replace(/\.\.\./g, '…').replace(/\s+/g, ' ').trim().toLowerCase()
  // A button that is called only "…" keeps its name.
  return flat.replace(/[…&]/g, ' ').replace(/\s+/g, ' ').trim() || flat
}

/** The things that have a name, each with a label no other has: several called "More" become "More #1" and "More #2", in the order they were read. */
function labelled(things: VoiceThing[]): (VoiceThing & { label: string })[] {
  // On one line: a name with a line break in it would look like two buttons to Gemini.
  const named = things.map((t) => ({ ...t, name: t.name.replace(/\s+/g, ' ').trim() })).filter((t) => plain(t.name) !== '')
  const times = new Map<string, number>()
  for (const t of named) times.set(plain(t.name), (times.get(plain(t.name)) ?? 0) + 1)
  const given = new Map<string, number>()
  return named.map((t) => {
    const key = plain(t.name)
    if (times.get(key) === 1) return { ...t, label: t.name }
    let n = given.get(key) ?? 0
    // A number that is already part of another button's real name is passed over.
    do n++
    while (times.has(plain(`${t.name} #${n}`)))
    given.set(key, n)
    return { ...t, label: `${t.name} #${n}` }
  })
}

const asSent = (t: VoiceThing & { label: string }) => (t.on === undefined ? t.label : `${t.label} (switch, ${t.on ? 'on' : 'off'})`)

/** The names as Gemini is told them, one for each thing. A switch comes with its state, so Gemini knows whether it has to be changed. */
export function namesForModel(things: VoiceThing[]): string[] {
  return labelled(things).map(asSent)
}

/**
 * Gemini sometimes writes its own thinking inside a name: "turn<ctrl94>thought … <ctrl95> on Bluetooth". That part is cut out. Thinking that
 * has no end is left in, so the name is found nowhere: what is left of it would be a guess.
 */
export function withoutThinking(name: string): string {
  return name.replace(/<ctrl94>.*?<ctrl95>/gs, '')
}

const STATE = /\s*\(switch\b[^)]*\)\s*$/i
const TURN = [/^(?:turn|switch) (?<turn>on|off) (?<name>.+)$/i, /^(?:turn|switch) (?<name>.+) (?<turn>on|off)$/i]

export type VoiceMatch =
  /** `press` is false for a switch that is already as the person wants it. `name` is the thing's own name, which is what `asksFirst` must be given. */
  | { ok: true; id: number; name: string; press: boolean }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'several'; count: number }

/**
 * Which thing on the screen Gemini means. A name that fits none, or several, is never guessed at. "turn on Bluetooth" sets a switch instead
 * of pressing it, so asking for it twice does no harm; when the state of the thing is not known, it is pressed.
 */
export function matchName(wanted: string, things: VoiceThing[]): VoiceMatch {
  const list = labelled(things)
  const text = withoutThinking(wanted).replace(/\s+/g, ' ').trim()
  const bare = text.replace(STATE, '')
  const find = (name: string) => {
    const p = plain(name)
    return p === '' ? undefined : list.find((t) => plain(t.label) === p || plain(asSent(t)) === p)
  }
  // The whole text first: a button can really be called "Turn on notifications".
  const whole = find(text) ?? find(bare)
  if (whole) return { ok: true, id: whole.id, name: whole.name, press: true }

  const turn = TURN.map((r) => r.exec(bare)?.groups).find(Boolean)
  const target = turn?.['name'] ?? ''
  const set = find(target)
  // A state that is not known differs from both on and off, so that thing is pressed.
  if (set) return { ok: true, id: set.id, name: set.name, press: set.on !== (turn?.['turn']?.toLowerCase() === 'on') }

  const count = Math.max(...[bare, target].map((name) => (plain(name) === '' ? 0 : list.filter((t) => plain(t.name) === plain(name)).length)))
  return count > 1 ? { ok: false, reason: 'several', count } : { ok: false, reason: 'missing' }
}

/* ---------- what is asked about first ---------- */

/** Words that the phone's own list has and the computer's has not (PhoneControl.java): voice uses both. */
const PHONE_WORDS = /\b(call|subscribe|factory)\b/i
/** What a dialog's yes is called. "Delete this file?" ends in OK. */
const DIALOG_YES = /^(ok|okay|yes|continue)\b/i

/**
 * Whether the bar asks before this is pressed. `name` is what the thing itself is called on the screen, never what Gemini called it.
 * `inDialog`: it is in a window that belongs to the chosen one. A net, not a guarantee: it knows English words only.
 */
export function asksFirst(name: string, inDialog: boolean): boolean {
  const n = name.replace(INVISIBLE, '').trim()
  return isConsequential(n.slice(0, 200)) || PHONE_WORDS.test(n) || (inDialog && DIALOG_YES.test(n))
}

/* ---------- what the person reads ---------- */

const short = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 40 ? `${t.slice(0, 40)}…` : t
}

/** "Ctrl+Alt+Space", as it is printed on a keyboard. */
export const talkKeysName = (keys: VoiceTalkKeys) => keys.replace('Control', 'Ctrl')

/** The sentences of the card and the bar. `keys` is null when other programs have both talk keys. */
export const VOICE_TEXT = {
  /** What the person agrees to with Start. */
  consent: (keys: VoiceTalkKeys | null, microphone: boolean) =>
    [
      microphone ? `While you ${keys ? `hold ${talkKeysName(keys)}` : 'talk'}, your voice goes to Google. So does what you write in the field, when you press Enter.` : 'What you write in the field goes to Google when you press Enter.',
      'With it go the names of everything that can be clicked in that window, and on each screen your command opens. In a mail program that can include subjects and people’s names. No picture is sent.',
      'With a free Gemini key, Google may use this to improve its products and people may read it: do not use it for anything private.'
    ].join(' '),
  ready: (keys: VoiceTalkKeys | null) => (keys ? `Hold ${talkKeysName(keys)} and talk` : 'Use Talk, or write.'),
  field: 'or write it here',
  writing: 'Enter: do it. Esc: back.',
  listening: 'Listening…',
  ask: (name: string) => `Press “${short(name)}”?`,

  missing: (name: string) => `“${short(name)}” is not on this screen.`,
  several: (name: string, count: number) => `${count === 2 ? 'Two' : count} things are called “${short(name)}”. Say “the first ${short(name)}”.`,
  nothingFits: (heard: string) => (heard.trim() ? `Nothing to press for “${short(heard)}”.` : 'I did not hear anything.'),
  tooMany: `That needs more than ${VOICE_LIMITS.maxClicks} presses, so I stopped. Ask for the rest separately.`,
  mouseMoved: 'You moved the mouse, so I stopped.',
  keysHeld: 'Let go of all the keys, then say it again.',
  noAnswer: 'Google did not answer. Say it again.',
  offline: 'No connection to Google. Hold the key to try again.',

  noMicrophone: 'Celeste cannot hear a microphone. Check Windows Settings, Privacy, Microphone. You can still write.',
  keyRefused: 'Google did not accept your Gemini key. Check it in Settings, AI vendors.',
  limitReached: 'Google’s limit is used up, or it has a fault. Try later.',
  windowClosed: 'The window was closed, so voice control ended.',
  tokensUsed: 'That was a lot for one go, so voice control ended. You can start it again.'
} as const
