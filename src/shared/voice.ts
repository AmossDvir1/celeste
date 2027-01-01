/*
 * Voice control: the person says or writes what to press, Gemini answers with the names of the buttons, and Celeste presses them (see
 * docs/plans/VOICE_CONTROL_PLAN.md). This file holds the rules that need no screen, no microphone and no network, so they can be tested:
 * how things are named for Gemini, which thing a name means, what is asked about first, the limits, and the sentences the person reads.
 */
import type { ApprovalMode, AttachmentInfo, Effort, VendorId } from './agent'
import { isConsequential, MEDIA_KEYS, parseKeys, type ElementInfo, type NamedThing, type Rect, type WindowHow } from './desktop'

/**
 * How the person talks to it. `free`: it listens all the time, and hears by itself when somebody speaks. `press`: only while a key is held, or after a
 * press on the bar. `write`: the microphone stays closed.
 */
export type VoiceHow = 'free' | 'press' | 'write'

/** The person's choice, which is remembered. `aloud`: it answers with a voice too, and not only on the bar. */
export interface VoiceTalk {
  how: VoiceHow
  aloud: boolean
}

/** Free talk is what a new Celeste does. */
export const VOICE_TALK: VoiceTalk = { how: 'free', aloud: true }
/** What a setting says, whatever was stored. */
export const isHow = (v: unknown): v is VoiceHow => v === 'free' || v === 'press' || v === 'write'

/** What the microphone is told. `can`: there is somebody to talk to, which takes a Gemini key. */
export interface EarHow {
  how: VoiceHow
  muted: boolean
  can: boolean
}

/** How it is with the microphone, for the bar. `says`: Celeste is talking itself. */
export interface EarView extends EarHow {
  key: VoiceTalkKeys | null
  hears: boolean
  says: boolean
}

/** The keys to hold while talking: the first one that no other program has. */
export const VOICE_TALK_KEYS = ['Control+Alt+Space', 'Control+Shift+Space'] as const
export type VoiceTalkKeys = (typeof VOICE_TALK_KEYS)[number]

export const VOICE_LIMITS = {
  /** A phone keeps its own time, and this is all it gives. */
  phoneMinutes: 15,
  /** Let go sooner than this, the talk key opens the field instead of listening. */
  tapMs: 300,
  /** The longest sentence that can be written. */
  maxWritten: 500,
  /** After a press for the person nobody else gets the mouse for so long: often they want the next thing at once. */
  graceMs: 4_000,
  /** How long the end of a big task stands over the bar. */
  taskOverMs: 12_000,
  /** The longest description of a big task. */
  maxTask: 4_000,
  /** The most files that go with one thing they ask for. */
  mostFiles: 10,
  /** How long a big task may take unless the person says otherwise, in minutes. */
  jobMinutes: 60,
  /** The most steps for one command: presses, fields written in, scrolls and keys. */
  maxClicks: 20,
  maxTalkMs: 120_000,
  /** So long before that they are told how long they can still talk. */
  talkEndsMs: 20_000,
  /** When nothing of what somebody says on their phone arrives for this long, the line counts as lost, and what they said as not said. */
  talkLostMs: 5_000,
  /** After "let me check": so long a call may take to come, before it is asked for. */
  promiseMs: 1_500,
  /** An answer that comes later than this, after the keys were let go or Enter was pressed, is dropped. */
  answerWithinMs: 10_000,
  /** How long the next name is looked for, while a program opens a screen. */
  appearMs: 2_000,
  /** What was searched for comes from the internet: the screen is given this long to change after it. */
  resultsMs: 2_500,
  /** A screen counts as finished when it has not changed for this long. It is not waited for longer than `appearMs`. */
  stillMs: 250,
  /** After a press the screen is given this long to change, before the next name is looked for: "Back" can be on the old screen and on the new one. */
  changeMs: 500,
  /** The same, when the next one is the button that was pressed just now: a slow program would get both presses on one screen. */
  changeAgainMs: 1_000,
  /** With nothing asked for this long, voice control ends. While a big task is being done it does not. */
  idleMs: 5 * 60_000,
  /** How long an answer stays on the bar while an assistant works. */
  replyMs: 9_000,
  /** After so many times that somebody spoke and there was not one word, it says that the room is too loud. */
  mostNoise: 3,
  /** How long a question on the bar waits. No answer is a no. */
  askMs: 30_000,
  /**
   * A conversation in which a request of one press reads more tokens than this is replaced by a fresh one. It reads the conversation twice, so this
   * is one of about 10,000 tokens. A free key may use 65,000 a minute, and what Google reads again counts in full: that is three such requests.
   */
  renewTokens: 20_000,
  /** The most tokens in one go, without what Google reads again at a twentieth of the price. Then voice control ends. */
  maxTokens: 1_500_000,
  /** Google closes a line on which nothing was sent for 120 seconds. A few words go out before that. */
  quietMs: 100_000,
  /** A model whose limit is used up is left alone for this long. The limit is for a day, but it does not say when that is over. */
  restMs: 60 * 60_000,
  /** The same when it stopped in the middle of a conversation: then it was the limit for a minute. */
  restShortMs: 60_000
} as const

/** The phone that controls the computer (docs/plans/VOICE_CONTROL_PLAN.md, 7.1). */
export interface VoiceFrom {
  id: string
  name: string
}
/** What the bar (or the phone, when it is the remote) shows. */
export type VoiceState =
  | { kind: 'ready' }
  /** It waits for the person: `go` says what the button beside it does (carry on, or show the question in Celeste). */
  | { kind: 'paused'; text: string; heard?: string; go?: 'continue' | 'show' }
  /** Somebody is talking to it. `heard`: what was understood so far. */
  | { kind: 'listening'; heard?: string }
  | { kind: 'working'; heard: string; done: string[] }
  /**
   * `question` is there when it is about more than pressing the button `label`. `options`: what they can choose from, instead of Yes and No. `chat`: the
   * chat that has the question too. `says`: `heard` is what they are saying now, or what was said last.
   */
  | { kind: 'asking'; heard: string; label: string; question?: string; options?: string[]; chat?: string; says?: 'now' | 'last' }
  /** All of it was done. The next command can follow at once. `said`: what the model said about it, when that is more than "Done". */
  | { kind: 'done'; heard: string; done: string[]; said?: string; chat?: string }
  /**
   * Not (all) done, and why, or what it has to say. The next command can follow at once. `again`: a written sentence that got no answer, to go back in
   * the field. `chat`, here and in `done`: the chat where the whole of it can be read.
   */
  | { kind: 'note'; text: string; done: string[]; again?: string; chat?: string }
  /** Voice control cannot go on. */
  | { kind: 'problem'; text: string }

/** What the voice screen shows: whether something is going on, how it goes, and the chat that a big task runs in. `by`: the phone it is asked for from. */
/**
 * A big task that an assistant does while the person can go on asking for quick things. `by`: the model's name. `doing`: what it does now, in a few
 * words. `since`: when it began, on the computer's clock.
 */
export interface VoiceTask {
  by: string
  wish: string
  doing: string
  since: number
  /** It is over, and `doing` says how it ended. This goes away by itself after a moment. */
  over?: 'done' | 'stopped'
}

export interface VoiceNow {
  on: boolean
  state: VoiceState | null
  sessionId: string | null
  by?: string
  /** It is about this phone, and nothing is done here. */
  phone?: string
  /** Files that they attached, and that go with the next thing they ask for. */
  files?: AttachmentInfo[]
  /** What goes on beside all this. */
  task?: VoiceTask
}

/** What can be chosen of the open windows: each of them and, after a program's last one, all of its windows, with those that it opens later. */
export function windowChoices(windows: { id: number; title: string; app: string }[]): { kind: 'window' | 'app'; windowId: number; title: string; app: string }[] {
  return windows.flatMap((w, i, all) => {
    const one = { windowId: w.id, title: w.title, app: w.app }
    return [{ kind: 'window' as const, ...one }, ...(all.findLastIndex((x) => x.app === w.app) === i ? [{ kind: 'app' as const, ...one }] : [])]
  })
}

/** Who does a big task: a model of a connected vendor, as a chat has one. */
export interface VoiceHelper {
  vendor: VendorId
  model: string
  effort: Effort | null
  approval: ApprovalMode
  /** The model's name, as the person knows it. */
  label: string
}

/**
 * What is asked for with Start. In a chat (`sessionId`) that chat's own assistant does it. In one window, and with a Gemini key, the quick way is tried
 * first. Without a `text` it listens: the person says what they want.
 */
export interface VoiceAsk {
  text: string
  /** Files for the first thing they ask for. */
  files?: AttachmentInfo[]
  /** `go`: that phone began it itself. */
  where: { kind: 'screen' } | { kind: 'window' | 'app'; windowId: number } | { kind: 'phone'; phoneId: string; go?: string }
  minutes: number
  sessionId?: string
  helper?: VoiceHelper
  /**
   * They were told that the names of what is on the screen go to Google, so quick things are done the quick way here too: on the whole computer, in a chat,
   * and with files. Big ones then go on beside that (`VoiceTask`).
   */
  quick?: boolean
}

/** What the bar says for a state: what was heard (or written), and under it how it goes. */
export function describeVoice(s: VoiceState): { heard: string; line: string } {
  const steps = (done: string[]) => done.join(' → ')
  switch (s.kind) {
    case 'ready':
      return { heard: '', line: '' }
    case 'listening':
      return { heard: '', line: s.heard?.trim() || VOICE_TEXT.listening }
    case 'working':
      return { heard: s.heard, line: !s.done.length ? 'Working…' : steps(s.done).endsWith('…') ? steps(s.done) : `${steps(s.done)} …` }
    case 'asking':
      return { heard: s.heard, line: `${s.question ?? VOICE_TEXT.ask(s.label)}${s.options?.length ? ` ${s.options.join(' · ')}` : ''}` }
    case 'done':
      return s.said ? { heard: steps(s.done) || s.heard, line: s.said } : { heard: s.heard, line: `Done: ${steps(s.done)}` }
    case 'note':
      return { heard: s.done.length ? `So far: ${steps(s.done)}` : '', line: s.text }
    case 'paused':
      return { heard: s.heard ?? '', line: s.text }
    case 'problem':
      return { heard: '', line: s.text }
  }
}

/** One thing the model asks for. A name is as the model gives it: "turn on Bluetooth", "double-click Summer tour". */
export type VoiceStep =
  | { do: 'press'; name: string }
  /** `enter`: and press Enter after it. `replace`: what is in the field now goes away. */
  | { do: 'write'; field: string; text: string; enter: boolean; replace: boolean }
  | { do: 'scroll'; down: boolean; over?: string }
  | { do: 'keys'; keys: string; times?: number }
  /** A program by its name, or a site by its address. */
  | { do: 'open'; program?: string; other?: boolean; site?: string }
  /** Everything that is written in the app in front, also where nothing can be tapped. `up`: what is further up, as in a chat. */
  /** `all`: down to the end, for what needs every row. */
  | { do: 'read'; up?: true; all?: true }
  /** What belongs to the computer or the phone itself, such as the battery or a timer (voice-device.ts). */
  | { do: 'device'; what: string; value: string }
  /** One window: of a program, or the one in front. */
  | { do: 'window'; how: string; program?: string }
  /** Something on the web, out of sight. `page`: the address of one that was found, to read it. */
  | { do: 'look'; question: string; page?: string }
  /** It would say now that something cannot be found or done, and is told what else there is to try. */
  | { do: 'stuck' }
  /** It is too big for names and clicks: an assistant that sees the window takes over. `text`: the whole wish. */
  | { do: 'hand'; text?: string }
  /** Nothing more is to be done of what they asked for. */
  | { do: 'halt' }
  /** For an assistant: a new task, or something about the one it is doing. */
  | { do: 'task'; text: string }
  | { do: 'tell'; text: string }
  /** What they answered to the question that waits. */
  | { do: 'answer'; text: string }

/** A question that waits for the person, in words that are short enough for the bar. Without `options` it is a yes or a no. */
export interface VoiceQuestion {
  /** Another question has another one. */
  id: string
  text: string
  options?: string[]
}

/** What they answered: yes or no or, when there is something to choose, their words. */
export type VoiceAnswer = { yes: boolean } | { words: string }

/**
 * Something that can be pressed or written in. `on` is there only for a switch whose state is known, and `field` for something that takes text.
 * A password field has no name, so it is never sent.
 */
export type VoiceThing = Pick<ElementInfo, 'id' | 'name'> & {
  on?: boolean
  field?: true
  /** What is in a field that only shows what fits it, such as an old search. Nothing is told of what is in any other field. */
  has?: string
  /** It is a field to search with, whatever it is called. */
  looks?: boolean
  /** What it belongs to: the tab it is on or, when other things have its name, the row it is in. */
  of?: string
  /** Only for a tab: whether it is the one that is open. */
  tab?: boolean
  /** What else is in it, on a phone: "Dark theme, font size" in the row "Display". Gemini is told, and it is no part of the name. */
  more?: string
}

/** Marks that turn the direction of a text around, or join its letters: a person cannot see them, and programs in Hebrew or Arabic put them in names. */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/** What two names must share to be the same: capitals, repeated spaces, "…" and "&" do not count. There is no "nearly the same". */
function plain(name: string): string {
  const flat = name.normalize('NFC').replace(INVISIBLE, '').replace(/\.\.\./g, '…').replace(/\s+/g, ' ').trim().toLowerCase()
  // A button that is called only "…" keeps its name.
  return flat.replace(/[…&]/g, ' ').replace(/\s+/g, ' ').trim() || flat
}

/** `also`: what it can be called besides its label. */
type Labelled = VoiceThing & { label: string; also: string[] }

/**
 * The things that have a name, each with a label no other has. Several called "Close tab" say which tab: a number alone would be a guess at which one that
 * is, and it moves on when one of them is closed. Where that does not tell them apart they are "More #1" and "More #2", in the order they were read.
 */
function labelled(things: VoiceThing[]): Labelled[] {
  // On one line: a name with a line break in it would look like two buttons to Gemini.
  const named = things.map((t) => ({ ...t, name: t.name.replace(/\s+/g, ' ').trim() })).filter((t) => plain(t.name) !== '')
  const groups = new Map<string, VoiceThing[]>()
  for (const t of named) groups.set(plain(t.name), [...(groups.get(plain(t.name)) ?? []), t])
  const given = new Map<string, number>()
  return named.map((t) => {
    const key = plain(t.name)
    const group = groups.get(key) ?? []
    const of = t.of ? ` (of “${t.of}”)` : ''
    if (group.length === 1) return { ...t, label: t.name + of, also: [t.name] }
    let n = given.get(key) ?? 0
    // A number that is already part of another button's real name is passed over.
    do n++
    while (groups.has(plain(`${t.name} #${n}`)))
    given.set(key, n)
    const alone = !!t.of && group.filter((x) => x.of && plain(x.of) === plain(t.of as string)).length === 1
    return { ...t, label: alone ? t.name + of : `${t.name} #${n}${of}`, also: [`${t.name} #${n}`] }
  })
}

/** The label without its marks: "Close tab (of “Mail”)" and "close tab of Mail" are the same. Only for what belongs to something. */
const bareOf = (name: string) => plain(name).replace(/["“”„«»()]/g, '').replace(/\s+/g, ' ').trim()

/** The whole names of all that is called `name`, for whoever has to choose one of them. */
export function fullNames(name: string, things: VoiceThing[]): string {
  const all = labelled(things).filter((t) => plain(t.name) === plain(name)).map((t) => `“${t.label}”`)
  return all.length > 12 ? `${all.slice(0, 12).join(', ')} and ${all.length - 12} more` : all.join(', ')
}

/** What a button can belong to. */
const HOLDERS = new Set(['tab', 'list item', 'tree item'])
const MOST_OF = 60
/** The name of a tab or a row, as what is in it says it. */
export const ofName = (name: string) => (name.length > MOST_OF ? `${name.slice(0, MOST_OF).trimEnd()}…` : name)

/**
 * Says of everything on a tab which tab that is, and of things with one name in which row each of them is. `all` has the tabs and rows also when they
 * cannot be pressed themselves.
 */
export function withOwners<T extends { name: string; bounds: Rect; role: string }>(things: T[], all: { role: string; name: string; bounds: Rect }[]): (T & { of?: string })[] {
  const holders = all.filter((h) => HOLDERS.has(h.role) && plain(h.name) !== '')
  if (!holders.length) return things
  const times = new Map<string, number>()
  for (const t of things) times.set(plain(t.name), (times.get(plain(t.name)) ?? 0) + 1)
  const size = (r: Rect) => r.width * r.height
  const inside = (a: Rect, b: Rect) => a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1
  return things.map((t) => {
    if (HOLDERS.has(t.role)) return t
    let its: (typeof holders)[number] | undefined
    for (const h of holders) if ((!its || size(h.bounds) < size(its.bounds)) && inside(t.bounds, h.bounds) && !sameName(h.name, t.name)) its = h
    return its && (its.role === 'tab' || (times.get(plain(t.name)) ?? 0) > 1) ? { ...t, of: ofName(its.name) } : t
  })
}

/** A thing as the person reads it: “Close tab (Mail)”. */
export const shownName = (thing: { name: string; of?: string }) => (thing.of ? `${thing.name} (${short(thing.of)})` : thing.name)

/** The keys that close the tab which is open, whichever that is. */
export const CLOSES_OPEN = new Set(['ctrl+w', 'ctrl+f4'])
/** Keys that hide every window. */
export const HIDES_ALL = new Set(['win+d', 'win+m'])
/** Whether they want that, and not only one window out of the way. */
export const wantsAllHidden = (text: string): boolean => /\b(?:all|every\w*|desktop|windows|home ?screen)\b|שולחן|(?<!\p{L})[הו]?כל(?!\p{L})|הכול|חלונות/iu.test(text)

/** The buttons on the tabs of a window, when there is more than one tab. */
export function onTabs(things: VoiceThing[]): VoiceThing[] {
  const tabs = things.filter((t) => t.tab !== undefined)
  return tabs.length > 1 ? things.filter((t) => t.of !== undefined && tabs.some((tab) => sameName(ofName(tab.name), t.of as string))) : []
}

/**
 * The same thing in a list that was read later: the one with its name and, when several have that name, the same place among them. Undefined
 * when it has gone, or when there are more or fewer of them now, so that it is not certain which one it was.
 */
export function findAgain<T extends VoiceThing>(thing: T, before: T[], now: T[]): T | undefined {
  const same = (list: T[]) => list.filter((t) => sameName(t.name, thing.name))
  const [was, is] = [same(before), same(now)]
  // What it belongs to says more than its place: another tab may have been opened or closed before it.
  const { of } = thing
  const its = (list: T[]) => list.filter((t) => t.of !== undefined && of !== undefined && sameName(t.of, of))
  if (its(was).length === 1) return its(is).length === 1 ? its(is)[0] : undefined
  return was.length === is.length ? is[was.findIndex((t) => t.id === thing.id)] : undefined
}

/** Whether two names are the same to a person. */
export const sameName = (a: string, b: string) => plain(a) === plain(b)

/** Whether two lists are the same screen: the same names in the same order, with every switch as it was. */
export const sameScreen = (a: VoiceThing[], b: VoiceThing[]) => a.length === b.length && a.every((t, i) => t.name === b[i]?.name && t.on === b[i]?.on && t.tab === b[i]?.tab)

/**
 * A row in a list and the link inside it often have one name, and pressing either does the same. Only the inner one is kept, or neither could be
 * asked for by its name.
 */
export function withoutDoubles<T extends { name: string; bounds: Rect }>(things: T[]): T[] {
  const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height
  return things.filter(
    (outer, i) =>
      !things.some((inner, k) => {
        if (k === i || !sameName(inner.name, outer.name) || !inside(inner.bounds, outer.bounds)) return false
        // Two of exactly the same size: the later one is the inner one, since a list is read from the outside in.
        return !inside(outer.bounds, inner.bounds) || k > i
      })
  )
}

/**
 * Where to click a thing: its middle, unless something else that can be pressed is there. A row in a list of songs has a button and links in it, and a
 * click on one of those does something else than a click on the row. Then it is a free place to the left or right of the middle.
 */
export function freePoint(b: Rect, others: Rect[]): { x: number; y: number } {
  const y = b.y + b.height / 2
  const inside = others.filter((o) => o !== b && o.width * o.height < b.width * b.height && o.x >= b.x - 1 && o.y >= b.y - 1 && o.x + o.width <= b.x + b.width + 1 && o.y + o.height <= b.y + b.height + 1)
  const free = (x: number) => !inside.some((o) => x >= o.x - 2 && x <= o.x + o.width + 2 && y >= o.y - 2 && y <= o.y + o.height + 2)
  for (const part of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9, 0.04, 0.96]) {
    const x = b.x + b.width * part
    if (free(x)) return { x: Math.round(x), y: Math.round(y) }
  }
  return { x: Math.round(b.x + b.width / 2), y: Math.round(y) }
}

/** Things with one name in the order a person counts them ("the first More"): top to bottom, then left to right. All others keep their places. */
export function inCountingOrder<T extends { name: string; x: number; y: number }>(things: T[]): T[] {
  const places = new Map<string, number[]>()
  things.forEach((t, i) => places.set(plain(t.name), [...(places.get(plain(t.name)) ?? []), i]))
  const out = [...things]
  for (const at of places.values()) {
    const sorted = at.map((i) => things[i] as T).sort((a, b) => a.y - b.y || a.x - b.x)
    at.forEach((i, k) => (out[i] = sorted[k] as T))
  }
  return out
}

const asSent = (t: Labelled) => {
  const marks = [t.on !== undefined ? `switch, ${t.on ? 'on' : 'off'}` : t.field ? `text field${t.has ? `, “${t.has.replace(/[()“”\s]+/g, ' ').trim()}” is in it` : ''}` : t.tab !== undefined ? `tab${t.tab ? ', open now' : ''}` : '', t.more?.replace(/\s+/g, ' ').trim() ?? ''].filter(Boolean)
  return marks.length ? `${t.label} (${marks.join('; ')})` : t.label
}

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

const STATE = /\s*\((?:switch\b[^)]*|text field\b[^)]*|tab(?:, open now)?)\)\s*$/i
const HOW = /^(?<how>double|right)[- ]?click (?:on )?(?<name>.+)$/i
const TURN = [/^(?:turn|switch) (?<turn>on|off) (?<name>.+)$/i, /^(?:turn|switch) (?<name>.+) (?<turn>on|off)$/i]

/** Whether it is "turn on …" or "turn off …". */
export const turns = (wanted: string) => TURN.some((r) => r.test(wanted.trim()))
/** Only the name of the thing: without "turn on", "double-click", what it is, whose it is and which of several. */
export function bareName(wanted: string): string {
  const text = withoutThinking(wanted).replace(/\s+/g, ' ').trim().replace(STATE, '')
  const name = TURN.map((r) => r.exec(text)?.groups?.['name']).find(Boolean) ?? HOW.exec(text)?.groups?.['name'] ?? text
  return name.replace(/\s*\(of “[^”]*”\)\s*$/, '').replace(/\s+#\d+$/, '').trim()
}

export type VoiceMatch =
  /** `press` is false for a switch that is already as the person wants it. `name` is the thing's own name, which is what `asksFirst` must be given. */
  | { ok: true; id: number; name: string; press: boolean; how?: 'double' | 'right' }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'several'; count: number }

/**
 * Which thing on the screen Gemini means. A name that fits none, or several, is never guessed at. "turn on Bluetooth" sets a switch instead
 * of pressing it, so asking for it twice does no harm; when the state of the thing is not known, it is pressed.
 */
/** A name without what is only there to divide it: "Name,number, @username" is "Name, number, @username". A sign that says something, as in "Volume +", stays. */
const undivided = (name: string): string => plain(name).replace(/(?<=[\p{L}\d])[-–](?=\p{L})/gu, ' ').replace(/(?<!\d)[\s,.;:!?…'‘’"“”„׳״()[\]|/\\@_·•]+|[\s,.;:!?…'‘’"“”„׳״()[\]|/\\@_·•]+(?!\d)/gu, '')

export function matchName(wanted: string, things: VoiceThing[]): VoiceMatch {
  const list = labelled(things)
  const text = withoutThinking(wanted).replace(/\s+/g, ' ').trim()
  const bare = text.replace(STATE, '')
  const find = (name: string) => {
    const p = plain(name)
    if (p === '') return undefined
    const named = list.find((t) => plain(t.label) === p || plain(asSent(t)) === p) ?? list.find((t) => t.also.some((also) => plain(also) === p))
    // With the name comes a part of what stands in brackets after it.
    return named ?? list.find((t) => (t.of !== undefined && bareOf(t.label) === bareOf(name)) || (t.more && [t.label, ...t.also].some((n) => p.startsWith(`${plain(n)} (`))))
  }
  // The whole text first: a button can really be called "Turn on notifications".
  const whole = find(text) ?? find(bare)
  if (whole) return { ok: true, id: whole.id, name: whole.name, press: true }

  const turn = TURN.map((r) => r.exec(bare)?.groups).find(Boolean)
  const target = turn?.['name'] ?? ''
  const set = find(target)
  // A state that is not known differs from both on and off, so that thing is pressed.
  if (set) return { ok: true, id: set.id, name: set.name, press: set.on !== (turn?.['turn']?.toLowerCase() === 'on') }

  const click = HOW.exec(bare)?.groups
  const clicked = click?.['name']?.replace(STATE, '') ?? ''
  const thing = find(clicked)
  if (thing) return { ok: true, id: thing.id, name: thing.name, press: true, how: click?.['how']?.toLowerCase() === 'right' ? 'right' : 'double' }

  // Written a little differently, and only one can be meant.
  const loose = undivided(bare)
  const alike = [...loose].length < 3 ? [] : list.filter((t) => [t.label, ...t.also].some((n) => undivided(n) === loose))
  const [one] = alike
  if (one && alike.length === 1) return { ok: true, id: one.id, name: one.name, press: true }

  const count = Math.max(...[bare, target, clicked].map((name) => (plain(name) === '' ? 0 : list.filter((t) => plain(t.name) === plain(name)).length)))
  return count > 1 ? { ok: false, reason: 'several', count } : { ok: false, reason: 'missing' }
}

/** Words that do not say which one. */
const SAYS_NO_MORE = new Set(['', 'press', 'click', 'tap', 'hit', 'choose', 'select', 'push', 'on', 'the', 'a', 'button', 'please', 'now', 'just', 'ok', 'okay', 'can', 'you'])

/**
 * Whether the person asked for the thing by this very name: "press More", or only "More". Then they mean one of them, and when there are several it
 * is theirs to say which. When they asked for something else ("play a song by …"), choosing between several is a part of what they asked for.
 * `owned`: each of them belongs to a tab or a row. Then any word more ("click Close tab of Mail") may say which one, and Gemini knows them all.
 */
export function asksByName(asked: string, name: string, owned = false): boolean {
  const words = plain(asked).replace(/[.!?,;:]/g, ' ').replace(/\s+/g, ' ').trim()
  const n = plain(name).replace(/[.!?,;:]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!words || !n) return true
  if (words === n) return true
  if (owned) return ` ${words} `.includes(` ${n} `) && ` ${words} `.replace(` ${n} `, ' ').split(' ').every((w) => SAYS_NO_MORE.has(w))
  const at = ` ${words} `
  return ['press', 'click', 'click on', 'tap', 'hit', 'choose', 'select', 'push'].some((verb) => at.includes(` ${verb} ${n} `) || at.includes(` ${verb} the ${n} `))
}

const STOP = /^(?:(?:please|ok|okay|no|hey|celeste) )*(?:stop|halt|abort|enough|that's enough|never ?mind)(?: (?:it|that|this|now|right now|please|everything|working|stop|celeste))*$/
/** The same in Hebrew. */
const STOP_HE = /^(?:לא )?(?:עצור|עצרי|תעצור|תעצרי|תפסיק|תפסיקי|הפסק|הפסיקי|מספיק|די|סטופ)(?: (?:עם זה|את זה|עכשיו|בבקשה|הכל|די))*$/

/** Words that say yes or no to a question, and nothing else. "Send it" is not here: with those words they can mean another button. */
const POLITE = "(?:please|ok|okay|well|um|uh|oh|hey|celeste|thanks|thank you|it|that|this|now|then|for me)"
const POLITE_WORD = new RegExp(`^${POLITE}$`)
const YES_WORDS = "(?:yes|yeah|yep|yup|yes please|sure|of course|certainly|absolutely|definitely|go ahead|go for it|go on|do it|do that|press it|ok|okay|all right|alright|fine|i do|you may|you can|i allow|i accept|i approve|i confirm|i agree|allow|allowed|accept|accepted|approve|approved|confirm|confirmed|agreed)"
const NO_WORDS = "(?:no|nope|nah|no way|not now|not yet|don't|do not|don't do it|don't do that|do not do it|do not do that|don't press it|cancel|deny|denied|decline|declined|reject|rejected|refuse|refused|i don't allow|i do not allow|not allowed|better not|leave it|absolutely not|certainly not|of course not)"
const YES = new RegExp(`^(?:${POLITE} )*${YES_WORDS}(?: (?:${POLITE}|${YES_WORDS}))*$`)
const NO = new RegExp(`^(?:${POLITE} )*${NO_WORDS}(?: (?:${POLITE}|${NO_WORDS}))*$`)
/** The same in Hebrew. */
const YES_HE = /^(?:(?:כן|בטח|ברור|אישור|מאשר|מאשרת|אשר|אשרי|תאשר|תאשרי|קדימה|בסדר|אוקיי|אוקי|סבבה|יאללה|בהחלט|אני מאשר|אני מאשרת|תעשה את זה|תעשי את זה|לך על זה)(?: (?:בבקשה|תודה|את זה|סלסט))?(?: |$))+$/
const NO_HE = /^(?:(?:לא|בטל|בטלי|תבטל|תבטלי|אל תעשה את זה|אל תעשי את זה|אל תאשר|אל תאשרי|לא מאשר|לא מאשרת|לא עכשיו|לא תודה|אני לא מאשר|אני לא מאשרת|בשום אופן לא)(?: (?:בבקשה|תודה|את זה|סלסט))?(?: |$))+$/

/** Whether these words are a yes or a no and nothing more. Null: they say something else. */
export function saysYes(text: string): boolean | null {
  const words = spokenWords(text)
  if (NO.test(words) || NO_HE.test(words)) return false
  return YES.test(words) || YES_HE.test(words) ? true : null
}

/**
 * What an answer to a yes-or-no question comes to. `heard`: the person's own words. `called`: what Gemini made of them, when it says that this is their
 * answer. When their words are plain those decide, and a yes that Gemini takes for a no is a no. Null: it was neither, or nobody was heard.
 * `button`: what the question is about, and "send it" is a yes to “Send”.
 */
export function decided(heard: string, called?: string, button?: string): boolean | null {
  if (!heard.trim()) return null
  const bare = (words: string) => spokenWords(words).split(' ').filter((w) => !POLITE_WORD.test(w)).join(' ')
  const names = !!button && !!bare(button) && bare(heard) === bare(button)
  const [own, its] = [saysYes(heard) ?? (names || null), called === undefined ? null : saysYes(called)]
  return own === null ? its : own && its !== false
}

/** What they chose of the options, or what they said instead. "The first one" and "2" are places in the list. */
export function chosen(words: string, options: string[], several = false): string | string[] {
  const said = spokenWords(words)
  const flat = options.map((o) => spokenWords(o))
  const whole = flat.indexOf(said)
  const inside = flat.flatMap((o, i) => (o && ` ${said} `.includes(` ${o} `) ? [i] : []))
  const place = /^(?:(?:the|number|option|choose|take|i take|i choose) )*(?:(\d)|(first|second|third|fourth|fifth|last))(?: (?:one|option|please))*$/.exec(said)
  const nth = place ? (place[1] ? Number(place[1]) - 1 : place[2] === 'last' ? options.length - 1 : ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(place[2] ?? '')) : -1
  const at = whole >= 0 ? [whole] : inside.length ? inside : options[nth] === undefined ? [] : [nth]
  if (several) return at.length ? at.map((i) => options[i] as string) : [words.trim()]
  return at.length === 1 ? (options[at[0] as number] as string) : words.trim()
}

/** What was said, without what does not change its meaning. */
const spokenWords = (text: string) => text.normalize('NFC').replace(INVISIBLE, '').replace(/[’`]/g, "'").replace(/[.,!?…"“”:;-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * Whether these words are nothing but "stop". While something is being done that is not passed on to anybody who would have to think about it. "Cancel" is
 * not here: that is what a button in a dialog is called.
 */
export function meansStop(text: string): boolean {
  const words = spokenWords(text)
  return STOP.test(words) || STOP_HE.test(words)
}

/** What the model says when it has nothing to say. */
const NOTHING_SAID = /^\W*(?:(?:all )?done|ok(?:ay)?|finished)\W*$/i

/**
 * Whether it tells the person that it cannot do or find something. It is asked once more then, before they hear it (section 24 of the plan). Only what it
 * says of itself, at the beginning: "Dana wrote that she can't come" is an answer. A question at the end is for the person to decide.
 */
const GIVES_UP = /^[^“"«:]{0,40}?\b(?:I|we)(?:['’]m| am| was| were|['’]re| are)?(?: \w+ly| also| still| just)? (?:can(?:no|['’])t|could(?: not|n['’]t)|un(?:fortunately )?able|not able|wasn['’]t able|(?:do not|don['’]t) (?:see|have)|did(?: not|n['’]t) find)\b/i
const GIVES_UP_HE = /^[^“"«:]{0,40}?(?:אני )?(?:לא (?:יכול|מצאתי|ניתן|רוא|מצליח|הצלחתי)|אי אפשר|אין לי (?:אפשרות|גישה|דרך))/
export const givesUp = (words: string): boolean => !/[?؟]\W*$/.test(words.trim()) && (GIVES_UP.test(words.trim()) || GIVES_UP_HE.test(words.trim()))
/**
 * Whether it says that there is none of what they asked about. That can be true, so it is only asked once more when it has not seen all there is: an old
 * search hides the rest, or it has read a part (section 25 of the plan).
 */
const DENIES = /^\W*(?:(?:sorry|unfortunately|sadly|it (?:looks|seems)(?: like| that)?|i (?:see|found)|i['’]m afraid)\W+)?(?:(?:that )?(?:there|you|they|he|she|it|we)(?:['’]\w+)? )?(?:(?:is|are|was|were|has|have|had|got|did|do|does) )?(?:currently |really )?(?:no|none|nothing|nobody|not|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|don['’]t|didn['’]t|doesn['’]t|hasn['’]t|haven['’]t)\b/i
const DENIES_HE = /^[^\p{L}]*(?:(?:לצערי|מצטער\S*|סליחה|נראה ש|כרגע)[^\p{L}]*)?(?:לא|אין|שום|אף)(?!\p{L})/u
export const denies = (words: string): boolean => !/[?؟]\W*$/.test(words.trim()) && (DENIES.test(words.trim()) || DENIES_HE.test(words.trim()))
/** Its first words could still become that. */
export const mayDeny = (soFar: string): boolean => denies(soFar) || soFar.trim().split(/\s+/).length < 5

/** Its first words could still become that, so its voice waits for the next ones. */
export const mayGiveUp = (soFar: string): boolean => givesUp(soFar) || (soFar.trim().split(/\s+/).length < 5 && /^\W*(?:I|we|I['’]\w*|sorry|unfortunately|sadly|אני|לצערי|סליחה|מצטער\S*|לא|אין|אי)(?![\p{L}])/iu.test(soFar))

/**
 * Whether the answer to this needs all of a list, and not only what is on the screen: a summary, what was important this week, how many, the fastest
 * (section 27 of the plan). It only counts for an answer, so “close all tabs” may be here too. Not what is at the top, such as the latest one, nor what
 * one place tells, such as how much something was: reading on would only make them wait.
 */
const FOR_ALL = /\b(?:summar\w+|sum(?: \w+)? up|recap|overview|go (?:through|over)|all|every|everything|everyone|each|most(?! recent)|least|best|worst|(?:fast|slow|long|short|bigg|high|low|old|cheap)est|how (?:many|often)|average|compare|important|urgent|(?:this|last|past|whole|the) (?:week|month|year))\b/i
const FOR_ALL_HE = /(?<!\p{L})(?:[ולבמהש]{0,2}(?:סיכום|סכם|סכמי|תסכם|תסכמי|לסכם|תקציר|כל|הכל|הכול|כולם|כולן|כמה(?! (?:זה|זמן|עולה|עלה|עולים|שילמתי))|הכי(?! חדש)|חשוב\S*|דחוף|דחופ\S*|ממוצע|שבוע|השבוע|חודש|החודש)|תעבור על|תעברי על|תשוו?ה|השוו?ה)(?!\p{L})/u
export const asksForAll = (text: string): boolean => FOR_ALL.test(text) || FOR_ALL_HE.test(text)
/** Whether it is a question or wants a summary. “Turn off all alarms” is neither, and what is said after that is only that it is done. */
export const wantsToKnow = (text: string): boolean =>
  /[?؟]|\b(?:what|which|who|whom|whose|when|where|why|how|summar\w+|sum(?: \w+)? up|recap|overview|compare|average|tell me|is there|are there|did|was|were)\b/i.test(text) ||
  /(?<!\p{L})(?:[וש]?(?:מה|מי|מתי|איפה|למה|איך|כמה|איזה|איזו|אילו|האם|יש)|\S?סיכום|סכמי?|תסכמי?|לסכם|תקציר|תשוו?ה|השוו?ה|תגידי?|ספרי?|תספרי?|ממוצע)(?!\p{L})/u.test(text)

/** What it can say it is about to do. The second list is also what it says when that is done: "Playing Yesterday". */
const WILL = 'check|look|see|find|search|open|go|read|get|try|do|take|start|scroll|turn|switch|set|write|type|play|pause|call|close|change|show|sort|pull|bring|fetch|click|tap|press|pass|handle|work|pick|choose|clear|select|add|make|put|run|continue|figure|calculate|compare|count'
const DOING = 'checking|looking|searching|reading|finding|getting|trying|fetching|pulling|loading|working on|comparing|counting|calculating'
const DOES = 'opening|playing|turning|switching|setting|going|scrolling|starting|closing|on it|on my way'
const FIRST = String.raw`^\W*(?:(?:ok(?:ay)?|sure(?: thing)?|al(?:l )?right|got it|right|yes|of course|no problem|great|well|and|now|then|so|first|next)\W+)*`
const PROMISES = new RegExp(String.raw`${FIRST}(?:(?:let me|let['’]s|(?:i|we)['’]ll|(?:i|we) will|i(?:['’]m| am) (?:going|about) to) (?:(?:just|now|quickly|first|then|also|go and|go ahead and|have a|take a) )*(?:${WILL})\b|(?:i(?:['’]m| am) )?(?:(?:now|just|still) )?(?:${DOING})\b|(?:just |only )?(?:one|a|wait a|give me a|just a) (?:moment|second|sec|minute)\b|hold on\b|hang on\b)`, 'i')
const PROMISES_FIRST = new RegExp(String.raw`${FIRST}(?:i(?:['’]m| am) )?(?:(?:now|just|still) )?(?:${DOES})\b`, 'i')
const PROMISES_HE = /^[^\p{L}]*(?:(?:אוקיי|אוקי|בסדר|טוב|בטח|כן|אין בעיה|הבנתי|מעולה|אז|ו?עכשיו|קודם)[^\p{L}]+)*(?:אני )?(?:(?:כבר|עכשיו|רק|מיד) )*(?:בודקת?|מחפשת?|קוראת?|מסתכלת?|מנסה|טוענת?|משווה|אבדוק|אפתח|אחפש|אנסה|אקרא|אסתכל|אכנס|נבדוק|נראה|ניגש(?:ת)?|אגש|אמצא|רגע|שני?יה|דקה|תנ[יו]? לי (?:רגע|שני?יה|לבדוק)|תן לי (?:רגע|שני?יה|לבדוק))(?![\p{L}])/iu
const PROMISES_FIRST_HE = /^[^\p{L}]*(?:(?:אוקיי|אוקי|בסדר|טוב|בטח|כן|אין בעיה|הבנתי|מעולה|אז|ו?עכשיו|קודם)[^\p{L}]+)*(?:אני )?(?:(?:כבר|עכשיו|רק|מיד) )*(?:פותחת?|נכנסת?|עוברת?|הולכת?|מפעילה?|מנגנת?|מכבה|מדליקה?|סוגרת?|מטפלת?|על זה)(?![\p{L}])/iu

/**
 * Whether its last sentence only says what it is about to do: "Let me check the battery." When no call comes with that, nobody does it, and the person
 * would have to say "go on" (section 26 of the plan). `did`: something was done for it already, so "Opening it" can be the end of it.
 */
export function promises(words: string, did = false): boolean {
  const last = withoutThinking(words).trim().split(/(?<=[.!?…؟])\s+/).filter(Boolean).at(-1) ?? ''
  if (/[?؟]\W*$/.test(last)) return false
  return PROMISES.test(last) || PROMISES_HE.test(last) || (!did && (PROMISES_FIRST.test(last) || PROMISES_FIRST_HE.test(last)))
}

const PASS = String.raw`(?:pass|forward|hand|relay|send|give|tell|let|ask|inform|update)`
const PASSED = String.raw`(?:passed|forwarded|handed|relayed|sent|given|told|informed|updated)`
const PASSING = String.raw`(?:passing|forwarding|handing|relaying|sending|giving|telling|letting|asking|informing|updating)`
/** "I'll pass that on", "it will be passed to the assistant", "I'm telling the assistant". */
const PASSES = new RegExp(String.raw`\b(?:(?:will|['’]ll|going to|let me) (?:\w+ )?(?:${PASS}\b|be (?:\w+ )?${PASSED}\b)|${PASSING}\b)[^.!?]{0,60}?(?:\bassistant\b|\bon to (?:it|him|her|them)\b|\b(?:on|along|over)(?=\W*(?:$|[.,!;])))`, 'i')
const PASSES_HE = /(?<!\p{L})(?:(?:תועבר|יועבר|יועברו|תימסר|יימסר)(?!\p{L})|(?:מעבירה?|אעביר|נעביר|מוסרת?|אמסור|אומרת?|אגיד|מעדכנת?|אעדכן|מבקשת?|אבקש)(?!\p{L})[^.!?]{0,60}?(?:[להמ]?עוזר\S*|אליו|אליה|הלאה|לו(?!\p{L})|לה(?!\p{L})))/u
/** "I've passed it on", "the assistant was told". */
const DID_PASS = new RegExp(String.raw`\b(?:(?:i|we)(?:['’]ve| have)? (?:\w+ )?${PASSED}\b[^.!?]{0,60}?\b(?:assistant|(?:it|that|this|them) (?:on|along|over))|(?:was|been|is) (?:\w+ )?(?:passed|forwarded|handed|relayed) (?:on|along|over|to)|assistant (?:was|has been|is) (?:told|informed|updated))\b`, 'i')
const DID_PASS_HE = /(?<!\p{L})(?:(?:העברתי|מסרתי|עדכנתי|אמרתי|ביקשתי)(?!\p{L})[^.!?]{0,60}?(?:[להמ]?עוזר\S*|אליו|אליה|הלאה)|(?:הועבר|הועברה|הועברו|נמסר|נמסרה)(?!\p{L}))/u

/**
 * Whether it says that it passes something on to the assistant. When it has not called anything, nobody does that (section 28 of the plan). `did`: also
 * when it says that it has done so, which can be the answer to a question about something earlier.
 */
export const passesOn = (words: string, did = true): boolean => !/[?؟]\W*$/.test(words.trim()) && (PASSES.test(words) || PASSES_HE.test(words) || (did && (DID_PASS.test(words) || DID_PASS_HE.test(words))))

const STAYS = /\b(?:i(?:['’]m| am)|still|i(?:['’]ll| will)) (?:(?:now|still|just|also) )?(?:continu(?:e|ing)|keep(?:ing)?|carry(?:ing)? on|verify(?:ing)?|mak(?:e|ing) sure|look(?:ing)? into|let you know|get back to you|on it)\b/i
const STAYS_HE = /(?<!\p{L})(?:(?:ממשיכ[הי]?|ממשיך|אמשיך|נמשיך)(?!\p{L})|(?:מוודאת?|אוודא|מאמתת?)(?!\p{L})|(?:אעדכן|אודיע|אחזור)(?!\p{L}) (?:אותך|לך|אליך))/u
/** Whether it says that it goes on with something. That is true only while somebody is at work. */
export const staysOn = (words: string): boolean => !/[?؟]\W*$/.test(words.trim()) && (STAYS.test(words) || STAYS_HE.test(words))

/** Whether its words so far are more than the beginning of "Done": only then its voice is worth hearing. */
export const worthHearing = (soFar: string): boolean => wordsToShow(soFar) !== undefined && !/^\W*(?:a|al|all|all d\w{0,3}|d|do|don|o|f\w{0,7})\W*$/i.test(soFar)

/** The model's own words for the person, or nothing when they are only "Done". */
export function wordsToShow(said: string): string | undefined {
  const text = withoutThinking(said).replace(/<ctrl\d+>/g, '').replace(/\s+/g, ' ').trim()
  if (!text || NOTHING_SAID.test(text)) return undefined
  return text.length > 220 ? `${text.slice(0, 220).trimEnd()}…` : text
}

/* ---------- what is asked about first ---------- */

/** The same words where apps are not in English, for a field that is called nothing else. Other languages are asked about. */
const SEARCH_ELSEWHERE = /^(?:(?:חיפוש|חפשו?|חפשי|buscar|búsqueda|rechercher?|suchen?|filtern|filtrer|filtrar|cercare?|ricerca|pesquisar|pesquisa|zoeken?|sök|søk|szukaj|поиск|искать|найти|بحث|ابحث)(?!\p{L})|検索|搜索|搜尋|검색)/iu
const OR = /(?<!\p{L})(?:או|ou|oder|o|u|e|y|et|und|или|и|أو)(?!\p{L})/iu
const looksElsewhere = (field: string) => SEARCH_ELSEWHERE.test(field.trim()) && field.trim().split(/\s+/).length <= 4 && !OR.test(field)
/** What is in a field that only shows what fits it hides all the rest, so words from an earlier search matter. The address of a site hides nothing. */
const NARROWS = /\b(?:search|find|filter)\b/i
const ADDRESS = /\b(?:address|url|web|google|bing|online)\b/i
export const narrows = (t: { name: string; looks?: boolean }): boolean => (t.looks === true || NARROWS.test(t.name) || looksElsewhere(t.name)) && !ADDRESS.test(t.name)

/** A field that looks for something: Enter in it sends nothing to anybody. In a language that it does not know, it is asked about. */
const LOOKS = /\b(search|find|filter|look (?:for|up)|address|url|go to|jump to|play|listen|hear|watch)\b/i
export const looksForSomething = (field: string): boolean => (LOOKS.test(field) || looksElsewhere(field)) && !asksFirst(field, false)
/** The same for a thing on the screen: a phone can know it by what the app calls it for itself. */
export const searches = (t: { name: string; looks?: boolean }): boolean => looksForSomething(t.name) || (t.looks === true && !asksFirst(t.name, false))

/** Words that say what a field is, and not which one. */
const FIELD_WORDS = new Set(['field', 'text', 'box', 'textbox', 'input', 'bar', 'the', 'a', 'an', 'your', 'enter', 'type', 'write', 'here', 'to', 'in', 'for', 'or', 'and', 'of', 'שדה', 'תיבת', 'טקסט', 'את', 'או'])
const fieldWords = (name: string): string[] => plain(name).split(/[^\p{L}\p{N}]+/u).filter((w) => w && !FIELD_WORDS.has(w))

/**
 * The field that was meant by a name that none of them has: Gemini gives names that it guessed, such as "Message" for "Type a message". One field that has
 * all the words of it, or the other way round. `only`: or the only field there is, as long as nothing is in it. A search is never written where a message
 * goes, nor the other way round.
 */
export function meantField(wanted: string, things: NamedThing[], only: boolean): NamedThing | undefined {
  const fields = things.filter((t) => t.field)
  const looks = looksForSomething(wanted)
  const [first] = fields
  if (looks && fields.length === 1 && first && searches(first)) return first
  const same = fields.filter((t) => searches(t) === looks)
  const words = fieldWords(wanted)
  const near = same.filter((t) => {
    const its = fieldWords(t.name)
    return words.length > 0 && its.length > 0 && (words.every((w) => its.includes(w)) || its.every((w) => words.includes(w)))
  })
  if (near.length === 1) return near[0]
  return only && !near.length && fields.length === 1 && same.length === 1 && !first?.has ? first : undefined
}

/** Keys that change nothing outside of what is shown, or that the program can take back. All others are asked about. */
const HARMLESS_KEYS = new Set<string>([...MEDIA_KEYS, 'ctrl+a', 'ctrl+c', 'ctrl+t', 'ctrl+n', 'ctrl+z', 'ctrl+y', 'ctrl+0', 'ctrl++', 'escape', 'tab', 'shift+tab', 'up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end', 'ctrl+home', 'ctrl+end', 'alt+left', 'alt+right', 'ctrl+f', 'ctrl+l', 'ctrl+tab', 'ctrl+shift+tab', 'f11'])

/** The same with the whole computer: another window, all windows aside, and what Windows itself shows. */
const WINDOWS_KEYS = new Set(['alt+tab', 'win+tab', 'win+d', 'win+m', 'win+e', 'win+i', 'win+a', 'win+n', 'win+s', 'win+up', 'win+down', 'win+left', 'win+right'])

export type VoiceKeys = { ok: true; keys: string; name: string; asks: boolean } | { ok: false }

/**
 * Keys that the model wants pressed. Those that leave the chosen window (the Windows key, Alt+Tab) are not pressed at all or, with the whole computer
 * (`whole`), only a few of them.
 */
export function voiceKeys(keys: string, whole = false): VoiceKeys {
  const p = parseKeys(withoutThinking(keys))
  if (whole && p.ok && WINDOWS_KEYS.has([...p.mods, p.key].join('+'))) return { ok: true, keys: [...p.mods, p.key].join('+'), name: keyName([...p.mods, p.key]), asks: false }
  if (!p.ok || p.mods.includes('win') || (p.mods.includes('alt') && ['tab', 'escape', 'space'].includes(p.key)) || (p.mods.includes('ctrl') && p.key === 'escape')) return { ok: false }
  const all = [...p.mods, p.key]
  const together = all.join('+')
  const order = ['ctrl', 'alt', 'shift'].filter((m) => p.mods.includes(m))
  return { ok: true, keys: together, name: keyName(all), asks: !HARMLESS_KEYS.has([...order, p.key].join('+')) }
}

const KEY_NAMES: Record<string, string> = { playpause: 'Play/Pause', nexttrack: 'Next track', previoustrack: 'Previous track', volumeup: 'Volume up', volumedown: 'Volume down' }
const keyName = (all: string[]) => all.map((k) => KEY_NAMES[k] ?? (k.length === 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1))).join('+')

/** Words that the phone's own list has and the computer's has not (PhoneControl.java): voice uses both. */
const PHONE_WORDS = /\b(call|subscribe|factory)\b/i
/** What a dialog's yes is called. "Delete this file?" ends in OK. */
const DIALOG_YES = /^(ok|okay|yes|continue)\b/i

/**
 * Whether the bar asks before this is pressed. `name` is what the thing itself is called on the screen, never what Gemini called it.
 * `inDialog`: it is in a window that belongs to the chosen one. `tab`: it is one, as Windows says it. A net, not a guarantee: it knows English words only.
 */
export function asksFirst(name: string, inDialog: boolean, tab = false): boolean {
  const n = name.replace(INVISIBLE, '').trim()
  return isConsequential(n.slice(0, 200), tab) || (tab ? n.search(PHONE_WORDS) === 0 : PHONE_WORDS.test(n)) || (inDialog && DIALOG_YES.test(n))
}

/** They want to see it in their browser, and not only to know it. "Google it" is no such wish: that is how people say "look it up". */
const BROWSER = /\b(?:browser|chrome|edge|firefox|safari|opera|site|website|web ?page|tab|online|\w+\.(?:com|org|net|co|io|gov))\b|\bdot com\b|דפדפן|כרום|נקודה קום|(?<!\p{L})(?:ב|ה|ל)?(?:אתר|לשונית)(?!\p{L})/iu
const SHOWS = /\bshow me\b|(?:^|[,.;] ?|\b(?:and|please|then|you|just|now|ok|okay) )open\b|(?<!\p{L})(?:ת?פתחי?|תראה לי|תראי לי|תציגי?|הצגי?)(?!\p{L})/iu
/** They want something that is open already. */
export const bringsUp = (text: string): boolean => /\b(?:to the front|bring (?:up|back)|switch(?: back)? to|go back to|back to)\b|לקדמת|לחזית|(?<!\p{L})(?:ת?חזור|ת?חזרי|ת?עבור|ת?עברי)(?!\p{L})/iu.test(text)
/** They speak of a site or a browser. */
export const saysBrowser = (text: string): boolean => BROWSER.test(text)
export const wantsBrowser = (text: string): boolean => BROWSER.test(text) || SHOWS.test(text)

/** What the address of a search page looks for, or ''. Pictures, maps and the like have to be seen, so those are not meant. */
export function searchOf(site: string): string {
  const url = /^https?:\/\//i.test(site) ? site : `https://${site}`
  if (!URL.canParse(url)) return ''
  const { hostname, pathname, searchParams: has } = new URL(url)
  if (!/^(?:www\.)?(?:google\.[a-z.]{2,6}|bing\.com|duckduckgo\.com)$/i.test(hostname) || !/^\/(?:search\/?)?$/.test(pathname)) return ''
  return has.has('tbm') || has.has('udm') || has.has('ia') ? '' : (has.get('q') ?? '').trim()
}

/* ---------- what the person reads ---------- */

/** Added wherever it can look something up by itself. */
const LOOKS_UP = 'What it looks up on the web goes to DuckDuckGo or Bing, and nothing opens for that.'

const short = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 40 ? `${t.slice(0, 40)}…` : t
}

/** "Ctrl+Alt+Space", as it is printed on a keyboard. */
export const talkKeysName = (keys: VoiceTalkKeys) => keys.replace('Control', 'Ctrl')

/** The last sentences of what a person agrees to with Start. */
const ASKS = 'It asks before it sends, buys or deletes something. Ctrl+Alt+Esc stops it at once.'
const FREE_KEY = 'With a free Gemini key Google may keep it and people may read it.'
/** What talking sends, and when. */
const spoken = (how: VoiceHow) => (how === 'free' ? 'Whenever somebody speaks near the microphone, that goes to Google' : how === 'press' ? 'What you say while you hold the key goes to Google' : '')

/** The sentences of the voice screen and the bar. */
export const VOICE_TEXT = {
  /** What the person agrees to with Start. The quick way: `model` is who takes over what is too big for it. */
  quickConsent: (model: string | null, how: VoiceHow) =>
    `${how === 'write' ? 'What you write goes to Google' : `${spoken(how)}, and so does what you write`}, with the names of everything that can be clicked in that window (also what is in a search field, and in a mail program subjects and people’s names). No picture is sent${model ? `, unless you let ${model} take over something big` : ''}. ${FREE_KEY} ${ASKS}`,
  /** A big task. */
  jobConsent: (vendor: string, whole: boolean, how: VoiceHow) =>
    `${how === 'write' ? '' : `${spoken(how)}, and so does what you write and what the assistant says and asks. ${FREE_KEY} `}While it works, ${vendor} gets pictures of ${whole ? 'your main screen, so close what is private' : 'that window and nothing else'}. It clicks, writes and presses keys${whole ? ', and opens programs' : ''}. ${ASKS}`,
  /** The whole computer with a Gemini key: quick things by name, and big ones beside them. */
  bothConsent: (vendor: string, whole: boolean, how: VoiceHow) =>
    `${how === 'write' ? 'What you write goes to Google' : `${spoken(how)}, and so does what you write`}, with the names of everything that can be clicked in ${whole ? 'the window in front' : 'that window'} (also what is in a search field, and in a mail program subjects and people’s names) and what the assistant says and asks. ${whole ? `${LOOKS_UP} ` : ''}${FREE_KEY} For a big task ${vendor} gets pictures of ${whole ? 'your main screen, so close what is private' : 'that window and nothing else'}. It clicks, writes and presses keys${whole ? ', and opens programs' : ''}. ${ASKS}`,
  how: { free: 'Free talk', press: 'Press to talk', write: 'Only writing' } as Record<VoiceHow, string>,
  /** What the field shows while it is empty. */
  example: 'What should I do in this window?',
  next: 'What next?',
  /** The same while a big task goes on. */
  more: 'Add something, or change it',
  /** The same when it can be talked to. */
  say: (how: VoiceHow, keys: VoiceTalkKeys | null) => (how === 'free' ? 'Just say it, or write it here' : keys ? `Hold ${talkKeysName(keys)} and talk, or write` : 'Press the microphone and talk, or write'),
  /** Over a question on the bar: how it can be answered besides pressing. */
  sayYes: (how: VoiceHow, keys: VoiceTalkKeys | null, choose: boolean) => {
    const what = choose ? 'say which one' : 'say yes or no'
    return how === 'free' ? `${what.charAt(0).toUpperCase()}${what.slice(1)}` : keys ? `Hold ${talkKeysName(keys)} and ${what}` : `Press the microphone and ${what}`
  },
  whole: 'What should I do?',
  listening: 'Listening…',
  loud: 'There is a lot of noise here, and I cannot tell when you talk to me. “Press to talk” works better now: press the words under the microphone.',
  stopped: 'I stopped that. What now?',
  talkEnds: (why: string) => `${why} You can still write.`,
  /** `of`: the tab or the row that it belongs to. */
  ask: (name: string, of?: string) => (of ? `Press “${short(name)}” for “${short(of)}”?` : `Press “${short(name)}”?`),
  askWrite: (text: string, field: string) => `Write “${short(text)}” in “${short(field)}” and press Enter?`,
  askReplace: (text: string, field: string) => `Replace what is in “${short(field)}” with “${short(text)}”?`,
  askOpen: (name: string) => `Open “${short(name)}”?`,
  opened: (name: string) => `opened ${short(name)}`,
  /** `name`: the program, or '' for the window in front. */
  arranged: (how: WindowHow, name: string) => `${{ minimize: 'minimized', maximize: 'maximized', restore: 'restored' }[how]} ${short(name) || 'the window'}`,
  notArranged: (name: string) => (name ? `No window of “${short(name)}” is open.` : 'That window could not be changed.'),
  hidesAll: 'That would have hidden every window, so I did not press it.',
  notOpened: (name: string) => `“${short(name)}” could not be opened.`,
  notWorked: (name: string) => `“${short(name)}” did not work.`,
  times: (name: string, times: number) => (times > 1 ? `${name} (${times} times)` : name),
  wrote: (text: string) => `wrote “${short(text)}”`,
  emptied: (field: string) => `emptied “${short(field)}”`,
  scrolled: (down: boolean) => (down ? 'scrolled down' : 'scrolled up'),
  reads: (app: string) => (app ? `reading ${short(app)}` : 'reading what is there'),
  hasRead: (app: string) => (app ? `read ${short(app)}` : 'read what is there'),
  looks: (words: string) => `looking up “${short(words)}”`,
  looked: (words: string) => `looked up “${short(words)}”`,
  notRead: 'I could not read what is on this screen.',
  notDevice: 'That did not work directly.',

  missing: (name: string) => `“${short(name)}” is not on this screen.`,
  several: (name: string, count: number) => `${count === 2 ? 'Two' : count} things are called “${short(name)}”. Say “the first ${short(name)}”.`,
  notCaught: 'I did not catch that. Say it once more.',
  nothingFits: (heard: string) => (heard.trim() ? `Nothing to press for “${short(heard)}”.` : 'I did not hear anything.'),
  notWaiting: 'It is taking long to finish the last thing. Say it again in a moment.',
  tooMany: `That needs more than ${VOICE_LIMITS.maxClicks} steps, so I stopped. Ask for the rest separately.`,
  notWritten: (field: string) => `Nothing was written in “${short(field)}”.`,
  noEnter: 'It is written, but I did not press Enter.',
  closesOpen: 'That would have closed the tab that is open now, so I did not press it.',
  password: 'That is a password field. Celeste never writes in those.',
  mouseMoved: 'You moved the mouse, so I stopped.',
  /** The same while a phone has control: whoever moved it is somebody else, or not there any more. */
  theirMouse: 'The mouse was moved at the computer, so I am waiting.',
  wentAway: 'You went to another window, so I stopped.',
  /** The same during a press, when it is not certain that it was the person and not a program. */
  otherWindow: 'Another window came to the front, so I stopped.',
  saidNo: (name: string) => `“${short(name)}” was not pressed.`,
  /** Before a big task goes to an assistant: from then on pictures leave the computer, and that is another cost. */
  askHand: (model: string) => `This is a big one. Let ${short(model)} do it? It sees pictures of this window.`,
  handsOver: (model: string) => `${short(model)} takes over…`,
  notHanded: 'Then I leave it. Ask me for a smaller part of it.',
  jobStarts: 'Taking a first look…',
  passedOn: 'The assistant is on it. You can go on asking me for things.',
  /** It has a question, which is on the bar. */
  taskAsks: 'Waits for your answer',
  taskMouse: 'Waits for the mouse',
  taskWorks: 'Working on it',
  /** What the assistant is told of a second big thing, in the person's name. */
  jobNext: (wish: string) => `When you are done with that, do this too: ${wish}`,
  jobMouse: 'You moved the mouse, so I am waiting.',
  jobQuestion: 'I have a question for you in Celeste.',
  jobTold: (text: string) => `Got it: “${short(text)}”`,
  jobNotTold: 'That did not get through. Say it again.',
  filesNobody: 'There is no assistant here that could use a file. Start again for the whole computer.',
  jobFailed: 'Something went wrong. The chat says what.',
  jobDone: 'Done. The whole answer is in the chat.',
  gone: (name: string) => `“${short(name)}” went away before I could press it.`,
  covered: (name: string) => `Something is in front of “${short(name)}”, so I did not press it.`,
  notFinished: 'I could not find the rest of the way.',
  unreadable: 'I cannot see any buttons in this window.',
  admin: 'This program runs as an administrator, and Celeste cannot control those.',
  keysHeld: 'Let go of all the keys, then say it again.',
  noAnswer: 'Google did not answer. Try again.',
  /** The same after something was done for it already. */
  noAnswerAfter: 'I did that much, and then Google did not answer. Ask me again for the rest.',
  offline: 'No connection to Google. Try again.',

  noMicrophone: 'Celeste cannot hear a microphone. Check Windows Settings, Privacy, Microphone. You can still write.',
  keyRefused: 'Google did not accept your Gemini key. Check it in Settings, AI vendors.',
  notOffered: 'Google does not offer this in your country.',
  blocked: 'Google has blocked your Gemini project, most often because of billing. See Projects in Google AI Studio.',
  limitReached: 'Google’s limit is used up, or it has a fault. Try later.',
  /** Added to the last words. */
  moved: 'Gemini Live 1 could not go on, so Gemini 4 Live took over.',
  noKey: 'This needs a Gemini key. Save one in Settings, AI vendors.',

  // A phone that is controlled, from the computer or from itself.
  /** What the person agrees to with Start, for a phone. */
  phoneConsent: (how: VoiceHow) =>
    `${how === 'write' ? 'What you write goes to Google' : `${spoken(how)}, and so does what you write`}, with the names of everything that can be tapped on the phone’s screen (also what is in a search field, and in a chat app people’s names and the start of messages). When it has to look something up in an app, all the text there goes to Google too, and so do the battery, the next alarm and the like when you ask for them. ${LOOKS_UP} No picture is sent. ${FREE_KEY} It taps, writes and opens apps, for 15 minutes at most, and touching the phone stops what it is doing. ${ASKS}`,
  /** The same on the phone itself. */
  hereConsent:
    `What you say while you hold Talk, and what you write, goes to Google, with the names of everything that can be tapped on this screen (also what is in a search field, and in a chat app people’s names and the start of messages). When it has to look something up in an app, all the text there goes to Google too, and so do the battery, the next alarm and the like when you ask for them. ${LOOKS_UP} No picture is sent. ${FREE_KEY} It taps, writes and opens apps, for 15 minutes at most. It asks before it sends, buys or deletes something.`,
  /** On its bar, before they asked for anything. */
  hereReady: 'Hold Talk and say what to do, or write it. Touch the app to stop what it is doing.',
  phoneAsks: (name: string) => `Look at ${name}: it asks you there.`,
  stoppedAsking: 'Then I leave your phone alone.',
  phoneOn: (name: string) => `On ${name}`,
  /** They control it from itself. */
  phoneItself: (name: string) => `${name} is being controlled from there`,
  phoneFiles: 'Files cannot go to a phone yet. Leave them out.',
  phoneAway: 'That phone cannot be reached now. Open Celeste on it, and try again.',
  phoneOld: 'Celeste on that phone is too old for this. Update it there first.',
  phoneLost: 'The line to the phone was lost, so voice control ended.',
  phoneTouched: 'You touched the phone, so I stopped.',
  phoneNever: 'Celeste never touches this app.',
  phoneCeleste: 'Celeste itself is in front there. Tell me which app to open.',
  phoneLocked: 'The phone is locked. Unlock it, and say it again.',
  phoneNoKey: 'This needs a Gemini key. Save one in Celeste on the computer: Settings, AI vendors.',
  windowClosed: 'The window was closed, so voice control ended.',
  idle: 'Nothing was asked for five minutes, so voice control ended.',
  tokensUsed: 'That was a lot for one go, so voice control ended. You can start it again.',

  // The phone as the remote for the computer.
  remote: (phone: string) => `${phone} is controlling this computer`,
  remoteWaits: 'It waits for what they write there.',
  remoteBusy: (phone: string) => `${phone} is controlling the computer. Stop that first.`,
  remoteHere: 'Somebody is controlling a window at the computer already. That has to be stopped there first.',
  remoteOff: 'Desktop control is switched off on the computer. It can only be switched on there: Settings, Desktop control.',
  remoteNobody: 'Celeste on the computer needs an AI vendor or a Gemini key for this. Connect one there: Settings, AI vendors.',
  locked: 'The computer is locked. Unlock it there.',
  remoteOver: 'It is over already. Start again.',
  questionGone: 'That question does not wait any more.',
  questionCame: 'It has asked something in the meantime. Answer that first.',
  /** What they said on the phone did not all arrive. */
  notHeard: 'The line was lost, and I did not hear all of that. Nothing was done with it. Say it again.',
  /** The phone's line is too slow for a voice. */
  slowLine: 'The line is too slow to talk now. Write it instead.',
  notHearing: 'Celeste cannot hear you now. Write it instead.',
  remoteStopped: (phone: string) => `Stopped on ${phone}.`,
  /** What the person agrees to with Allow on the phone. `quick`: there is a Gemini key, and it is about one window. `talk`: the phone can also be talked to. */
  remoteConsent: (o: { quick: boolean; whole: boolean; model: string | null; vendor: string; talk?: boolean }) =>
    o.quick && o.whole
      ? `What you write${o.talk ? ', and what you say while you hold the button,' : ''} goes to Google, with the names of everything that can be clicked in the window in front (also what is in a search field, and in a mail program subjects and people’s names) and what the assistant says and asks. ${LOOKS_UP} For a big task ${o.vendor} gets pictures of the main screen. It clicks, writes, presses keys and opens programs. ${FREE_KEY}`
      : o.quick
      ? `What you write${o.talk ? ', and what you say while you hold the button,' : ''} goes to Google, with the names of everything that can be clicked in that window (also what is in a search field, and in a mail program subjects and people’s names). No picture is sent there${o.model ? `, and ${o.model} gets pictures only if you let it take over something big` : ''}. ${FREE_KEY}`
      : `While it works, ${o.vendor} gets pictures of ${o.whole ? 'the main screen' : 'that window and nothing else'}. It clicks, writes and presses keys${o.whole ? ', and opens programs' : ''}.${o.talk ? ` What you say while you hold the button goes to Google, and after that also what the assistant says and asks. ${FREE_KEY}` : ''}`
} as const
