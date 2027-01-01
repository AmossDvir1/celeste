/*
 * Desktop control: what the assistant may ask this computer's mouse and keyboard to do, and the rules that are the same everywhere
 * (see docs/DESKTOP_CONTROL_PLAN.md). Pure, so Core, the main process and the tests all use the same words.
 */

import type { VoiceState, VoiceTask, VoiceThing } from './voice'
import type { DeviceAsk } from './voice-device'
import type { AppKind } from './voice-skills'

/** Where on the screenshot, in the screenshot's own pixels. */
export interface Point {
  x: number
  y: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type MouseButton = 'left' | 'right' | 'middle'

export type DesktopAction =
  | { type: 'move'; at: Point }
  | { type: 'click'; at: Point; button: MouseButton; count: 1 | 2 }
  | { type: 'drag'; from: Point; to: Point }
  | { type: 'scroll'; at: Point; dx: number; dy: number }
  | { type: 'type'; text: string }
  /** `times`: pressed so often, one after the other, such as a key for the volume. Once when it is not said. */
  | { type: 'key'; keys: string; times?: number }

/** A picture of the screen, scaled down. `width` and `height` are the picture's pixels: the coordinates the assistant gives are in them. */
export interface DesktopShot {
  mime: 'image/jpeg' | 'image/png'
  /** Base64. */
  data: string
  width: number
  height: number
}

/**
 * `moved` is set when the action was held back because the person moved the mouse since the last action, `writing` when they are writing in the
 * bar's field (it can be tried again after that), and `outside` when the point is not in what may be used: something else is in front of it. `away` is
 * only for a person who controls a window themself: another window has come to the front since the last action.
 */
export type DesktopResult = { ok: true } | { ok: false; reason: string; moved?: true; writing?: true; outside?: true; away?: true }

/** What the assistant may see and use: the whole main screen, one program's windows, or one window (and the dialogs it opens). */
export type DesktopScope = { kind: 'screen' } | { kind: 'app'; app: string } | { kind: 'window'; id: number; title: string; app: string } | /** Nothing here: a paired phone, which a person controls with their voice. */ { kind: 'phone'; name: string }

/** A window on the screen, as the assistant is told about it. `id` is what `desktop_focus_window` takes. `app` is the program's name in lower case, without ".exe". */
export interface WindowInfo {
  id: number
  title: string
  app: string
  focused: boolean
}

/** What is under an action: the name of the button or field it would press, and whether the field takes a password. */
export interface Inspection {
  label?: string
  /** It is a tab: it shows something else, and does nothing. */
  tab?: true
  password?: boolean
  /** What is written in a field now, when it is asked for a person who controls a window themself. It stays on this computer. */
  value?: string
}

/**
 * One thing in a window that can be pressed or typed into, as the assistant is told about it. `id` is what the pointer tools take in
 * place of x and y; `x` and `y` are the middle of it in the screenshot's pixels.
 */
export interface ElementInfo {
  id: number
  role: string
  name: string
  x: number
  y: number
}

export type ElementsResult =
  | { ok: true; elements: ElementInfo[]; window: string; width: number; height: number; truncated: boolean }
  | { ok: false; reason: string }

/** Something with a name that can be pressed, and its middle, in the screen's own pixels. `dialog`: it is in a window that belongs to the chosen one. */
export type NamedThing = VoiceThing & Point & { dialog?: true }

/** What can be pressed in the window a person controls, and the middle of it. `closed`: there is no such window any more. */
export type NamesResult = { ok: true; things: NamedThing[]; middle?: Point; /** With the whole computer: which window that is. */ front?: string; /** Which kind of app that is, when a phone says so. */ kind?: AppKind; /** The phone hides what is on this page. */ hidden?: true; /** What that window is called, often the name of what is open in it. Not for Google. */ title?: string } | { ok: false; closed: boolean; /** It runs as an administrator. */ admin?: true; /** Somebody moved the mouse at the computer while a phone has control, so their window was left in front. */ moved?: true; /** Why, in a sentence for the person. */ why?: string }

/** One thing that is done for a person who controls a window themself. */
export type Deed =
  /** `still`: the list is a moment old. What is under the mouse decides, and when the thing is not found any more, `why` is "stale" and nothing was done. */
  | { do: 'press'; thing: NamedThing; how?: 'double' | 'right'; still?: true }
  | { do: 'write'; thing: NamedThing; text: string; enter: boolean; replace: boolean; still?: true }
  | { do: 'scroll'; at: Point; down: boolean }
  /** `asks`: these keys can do something, so the person is asked first. */
  | { do: 'keys'; keys: string; name: string; asks: boolean; times?: number }
  /** A program, or a site in their own browser. Only with the whole computer. */
  /** `of`: the parts of an address (names.ts). Only a program that this address stands for, and otherwise it is "missing". */
  | { do: 'open'; program: string; /** Another window of it than the one in front. */ other?: true; of?: string[] }
  | { do: 'open'; site: string }
  /** One window, of the program or the one in front, and all others stay as they are. Only with the whole computer. */
  | { do: 'window'; how: WindowHow; program?: string }
  /** What belongs to the computer or the phone itself. Only with all of it. */
  | { do: 'device'; ask: DeviceAsk }

/** What can be done with one window. */
export const WINDOW_HOW = ['minimize', 'maximize', 'restore'] as const
export type WindowHow = (typeof WINDOW_HOW)[number]

export type ResolveResult = { ok: true; at: Point } | { ok: false; reason: string }

/** Where something with a name is now, in the screenshot. `missing`: it is not there (yet), so it can be looked for again. */
export type FindResult = { ok: true; at: Point } | { ok: false; reason: string; missing?: true }

/** A program that is installed, found by its name. */
/** `near`: there is none with that name, but `reason` has some that sound like it. */
export type ProgramResult = { ok: true; id: string; name: string } | { ok: false; reason: string; near?: true }
/**
 * A program was started, and this is the window it showed. For a person it is a click in the taskbar when that has a button for it: then it can be held
 * back as any other click (`moved`, `writing`). `there`: its window was open before, so what is in it is there at once. `same`: it was in front already.
 */
export type OpenResult = { ok: true; window: number; title: string; app: string; there?: true; same?: true } | { ok: false; reason: string; moved?: true; writing?: true }

/** What the control bar shows while control is on. It is also how Core tells the main process the rules of the grant. */
export interface DesktopBarState {
  sessionId: string
  /** When control ends if nothing extends it, in milliseconds since 1970. */
  until: number
  /** The last few things done, newest last. */
  lines: string[]
  scope: DesktopScope
  /** Programs (or parts of a window title) that are never touched, from Settings. */
  never: string[]
  /** Why control is waiting for the person (they moved the mouse, an approval is open), or null. */
  paused: string | null
  /** The person controls the window themself, in their own words: the bar is another one, with a field to write in. */
  voice?: VoiceState
  /** An assistant does a big task that the person asked for on the voice screen: it works as any assistant does, and the person's own bar shows it. */
  job?: VoiceState
  /** A big task goes on beside the person, who keeps the bar: `voice` is what it shows, and this stands over it. */
  task?: VoiceTask
  /** Whose turn it is with the mouse, while there is a `task`. The person's when it is not said. */
  turn?: 'task'
  /** The phone that all this is asked for from. Whoever is at the computer reads its name on the bar, can stop it and answer its questions, and no more. */
  by?: string
}

export const DESKTOP_LIMITS = {
  /** How long a grant lasts when the person does not change it on the card. */
  grantMs: 20 * 60_000,
  /** The most the slider on the card gives. */
  maxGrantMs: 120 * 60_000,
  /** "Until I stop it": the longest it lasts, so a grant that is forgotten still ends (and it ends after idleMs of nothing anyway). */
  longGrantMs: 12 * 60 * 60_000,
  /** What the bar's +15 min button adds. */
  extendMs: 15 * 60_000,
  /** A grant with no action for this long ends. */
  idleMs: 5 * 60_000,
  /** The most actions in one grant. */
  maxActions: 500,
  /** The same two for a big task that the person started themself, with a time they chose: twenty things of a kind take many steps, and thought between them. */
  jobIdleMs: 15 * 60_000,
  jobMaxActions: 3000,
  /** The most steps in one call of desktop_do, and how long one call may take: some vendors give up on a tool after a minute. */
  maxSteps: 30,
  maxStepsMs: 45_000,
  /** The least time between two actions, so a loop cannot run away. */
  minGapMs: 250,
  maxTextLength: 2000,
  maxWaitSeconds: 10,
  /** The longest side of a screenshot, and the most 28 by 28 pixel patches in it. Past either, models shrink the picture and aim off. */
  shotMaxSide: 1560,
  shotMaxTokens: 1500,
  barLines: 3
} as const

/** The slider on the card that asks: how long one yes lasts, in minutes. It starts at the default. */
export const DESKTOP_SLIDER = { min: 5, max: DESKTOP_LIMITS.maxGrantMs / 60_000, step: 5, value: DESKTOP_LIMITS.grantMs / 60_000, until: DESKTOP_LIMITS.longGrantMs / 60_000 } as const

/** "20 minutes", "1 hour", "2 hours", "until you stop it". */
export function describeDuration(ms: number): string {
  if (ms >= DESKTOP_LIMITS.longGrantMs) return 'until you stop it'
  const minutes = Math.round(ms / 60_000)
  return minutes === 60 ? '1 hour' : minutes % 60 === 0 ? `${minutes / 60} hours` : `${minutes} minutes`
}

/** Why control is waiting, as the control bar says it. The first has a Continue button; the second ends by itself when the question is answered. */
export const PAUSED_MOUSE = 'You moved the mouse. Press Continue to let the assistant carry on, or Stop.'
export const PAUSED_APPROVAL = 'Waiting for you to answer a question in Celeste. Nothing happens until you do.'

/** The key that ends control at once, from anywhere. Celeste registers it; the assistant cannot press it (it is refused as a key). */
export const DESKTOP_HOTKEY = 'Control+Alt+Esc'

/* ---------- keys ---------- */

const MODIFIERS: Record<string, string> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
  win: 'win',
  windows: 'win',
  super: 'win',
  meta: 'win',
  cmd: 'win',
  command: 'win'
}

const KEY_ALIASES: Record<string, string> = {
  return: 'enter',
  esc: 'escape',
  del: 'delete',
  ins: 'insert',
  pgup: 'pageup',
  pgdn: 'pagedown',
  pagedown: 'pagedown',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  ' ': 'space',
  spacebar: 'space',
  bksp: 'backspace',
  'play/pause': 'playpause',
  play: 'playpause',
  pause: 'playpause',
  mediaplaypause: 'playpause',
  next: 'nexttrack',
  medianexttrack: 'nexttrack',
  previous: 'previoustrack',
  mediaprevioustrack: 'previoustrack',
  audiovolumeup: 'volumeup',
  audiovolumedown: 'volumedown',
  volumemute: 'mute',
  audiovolumemute: 'mute'
}

/** They work whatever is in front: Windows gives them to the program that plays something. */
export const MEDIA_KEYS = ['playpause', 'nexttrack', 'previoustrack', 'volumeup', 'volumedown', 'mute'] as const

const NAMED_KEYS = new Set([
  'enter', 'tab', 'space', 'backspace', 'delete', 'escape', 'home', 'end', 'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'insert', ...MEDIA_KEYS
])

export type ParsedKeys = { ok: true; mods: string[]; key: string } | { ok: false; reason: string }

/**
 * "Ctrl+Shift+T" or "enter" as the modifiers and the one key. Names are lower case: letters, digits, f1 to f24, and the named keys
 * (enter, tab, space, backspace, delete, escape, home, end, pageup, pagedown, the arrows, insert). A modifier alone is not a key.
 */
export function parseKeys(input: string): ParsedKeys {
  const parts = input
    .trim()
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
  // "ctrl++" and "+" mean the plus key.
  const names: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i] as string
    if (p === '' && i === parts.length - 1 && parts.length > 1) names.push('+')
    else if (p !== '') names.push(p)
  }
  if (names.length === 0) return { ok: false, reason: 'No key was given.' }
  const raw = names[names.length - 1] as string
  const key = KEY_ALIASES[raw] ?? raw
  const mods: string[] = []
  for (const m of names.slice(0, -1)) {
    const mod = MODIFIERS[m]
    if (!mod) return { ok: false, reason: `“${m}” is not a modifier. Use ctrl, alt, shift or win, then the key: “ctrl+c”.` }
    if (!mods.includes(mod)) mods.push(mod)
  }
  const known = NAMED_KEYS.has(key) || /^[a-z0-9]$/.test(key) || /^f([1-9]|1\d|2[0-4])$/.test(key) || key === '+'
  if (!known) {
    if (MODIFIERS[key]) return { ok: false, reason: `“${raw}” on its own is not a key to press. Press it together with another: “ctrl+c”.` }
    return { ok: false, reason: `“${raw}” is not a key I know. Use a letter, a digit, f1 to f24, enter, tab, space, backspace, delete, escape, home, end, pageup, pagedown, an arrow, insert, or ${MEDIA_KEYS.join(', ')}.` }
  }
  return { ok: true, mods, key }
}

/** Why a key combination is never sent, or null. These end the person's session or are Celeste's own stop. */
export function blockedKeys(parsed: Extract<ParsedKeys, { ok: true }>): string | null {
  const { mods, key } = parsed
  const has = (m: string) => mods.includes(m)
  if (has('win') && key === 'l') return 'Win+L locks the computer, and nothing can be controlled while it is locked.'
  if (has('ctrl') && has('alt') && key === 'delete') return 'Ctrl+Alt+Delete belongs to Windows and cannot be sent.'
  if (has('ctrl') && has('alt') && key === 'escape') return 'Ctrl+Alt+Esc is the key that stops desktop control, and only the person may press it.'
  if (key === 'space' && has('ctrl') && (has('alt') || has('shift'))) return 'That is the key with which the person talks to Celeste, and only they may press it.'
  return null
}

/* ---------- what it is called in the conversation ---------- */

const where = (p: Point) => `(${Math.round(p.x)}, ${Math.round(p.y)})`

/** One line for the conversation and the control bar. Typed text is cut short. */
export function describeAction(a: DesktopAction): string {
  switch (a.type) {
    case 'move':
      return `Move the mouse to ${where(a.at)}`
    case 'click':
      return `${a.count === 2 ? 'Double-click' : a.button === 'left' ? 'Click' : a.button === 'right' ? 'Right-click' : 'Middle-click'} at ${where(a.at)}`
    case 'drag':
      return `Drag from ${where(a.from)} to ${where(a.to)}`
    case 'scroll':
      return `Scroll ${a.dy !== 0 ? (a.dy > 0 ? 'down' : 'up') : a.dx > 0 ? 'right' : 'left'} at ${where(a.at)}`
    case 'type':
      return `Type “${a.text.length > 40 ? `${a.text.slice(0, 40)}…` : a.text}”`.replace(/\r?\n/g, '↵')
    case 'key':
      return `Press ${a.keys}${(a.times ?? 1) > 1 ? ` ${a.times} times` : ''}`
  }
}

/* ---------- scope, the never list, and what needs a second yes ---------- */

/** "C:\Program Files\KeePass\KeePass.exe" as "keepass". */
export function appName(exePath: string): string {
  const base = exePath.split(/[\\/]/).pop() ?? ''
  return base.replace(/\.exe$/i, '').toLowerCase()
}

const normApp = (s: string) => s.trim().toLowerCase().replace(/\.exe$/, '')

/** Whether a window is one of the programs or titles the person put on the never list. */
export function neverMatches(never: string[], w: { app: string; title: string }): boolean {
  const title = w.title.toLowerCase()
  return never.some((entry) => {
    const e = normApp(entry)
    return e !== '' && (w.app === e || title.includes(e))
  })
}

/** One line for the card, the bar and the conversation. */
export function describeScope(scope: DesktopScope): string {
  switch (scope.kind) {
    case 'screen':
      return 'the whole main screen'
    case 'app':
      return `only the windows of ${scope.app}`
    case 'window':
      return `only the window “${scope.title.length > 60 ? `${scope.title.slice(0, 60)}…` : scope.title}” (${scope.app})`
    case 'phone':
      return `the phone “${scope.name}”`
  }
}

/**
 * The scope the assistant asked for, matched against the windows that are open now (newest first, as the system lists them, and without
 * Celeste's own and the never list's). It is not told which windows exist when none matches: their titles can be private.
 */
export function chooseScope(request: { app?: string; window?: string }, windows: WindowInfo[]): { ok: true; scope: DesktopScope } | { ok: false; reason: string } {
  const app = request.app?.trim()
  const title = request.window?.trim()
  if (app && title) return { ok: false, reason: 'Give either an app or a window, not both.' }
  if (title) {
    const t = title.toLowerCase()
    const w = windows.find((x) => x.title.toLowerCase().includes(t))
    if (!w) return { ok: false, reason: `No open window has “${title}” in its title. Open the app first, or ask for the whole screen if the task really needs it.` }
    return { ok: true, scope: { kind: 'window', id: w.id, title: w.title, app: w.app } }
  }
  if (app) {
    const a = normApp(app)
    const w = windows.find((x) => x.app === a) ?? windows.find((x) => x.app.startsWith(a))
    if (!w) return { ok: false, reason: `No open window belongs to a program called “${app}”. Open the app first, or ask for the whole screen if the task really needs it.` }
    return { ok: true, scope: { kind: 'app', app: w.app } }
  }
  return { ok: true, scope: { kind: 'screen' } }
}

/** Whether a window, by its program and title, is inside the scope. Owned windows (a dialog the program opened) are the same program. */
export function inScope(scope: DesktopScope, w: { id: number; app: string; ownerId: number }): boolean {
  switch (scope.kind) {
    case 'screen':
      return true
    case 'app':
      return w.app === scope.app
    case 'window':
      return w.id === scope.id || w.ownerId === scope.id
    case 'phone':
      return false
  }
}

const CONSEQUENTIAL =
  /\b(send|buy|purchase|pay|checkout|order|delete|remove|erase|discard|uninstall|install|format|reset|empty|confirm|submit|sign|transfer|post|publish|share|accept|agree|allow|grant|authori[sz]e|approve)\b/i

/** Programs that take commands, or that change Windows itself: whoever has one of these open can change anything, past every other question. */
const COMMANDS = /\b(power\s?shell|pwsh|command prompt|command line|terminal|termux|windowsterminal|console|openconsole|conhost|mintty|cmd|bash|wsl|ubuntu|debian|registry editor|regedit)\b|^run$/i
export function takesCommands(program: string): boolean {
  return COMMANDS.test(program.trim())
}

/**
 * Whether the name of a button or field is one whose press has a result that cannot be taken back. A net, not a guarantee. `tab`: it is a tab, which only
 * shows something else (“How you pay”). That is asked about too when its name begins with such a word (“Pay now”): some pages call a button a tab.
 */
export function isConsequential(label: string | undefined, tab = false): boolean {
  if (!label || label.length > 200) return false
  const at = label.trim().search(CONSEQUENTIAL)
  return tab ? at === 0 : at >= 0
}

/** Keys that press what has the keyboard (so what has it is checked against the list above). */
export function pressesFocused(keys: string): boolean {
  const p = parseKeys(keys)
  return p.ok && (p.key === 'enter' || p.key === 'space') && !p.mods.includes('alt') && !p.mods.includes('win')
}

/* ---------- Celeste's own windows ---------- */

export function insideRect(p: Point, r: Rect): boolean {
  return p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height
}

/** What the main process knows when it is asked to act: where Celeste's own windows are, in screen pixels, and whether one has the keyboard. */
export interface GuardContext {
  celesteRects: Rect[]
  celesteHasFocus: boolean
  /**
   * Whether a window of another program is the one on top at this screen point. Celeste's windows are left out of screenshots, so a point
   * can look like another program's while Celeste is really in front; a point inside a Celeste window's bounds is only allowed when
   * this says another program covers it. Left out: any point inside a Celeste window's bounds is refused.
   */
  coveredByOther?: (p: Point) => boolean
}

/** The points on the screen that an action touches (the ends of a drag, the place of a click). Typing and keys have none. */
export function pointsOf(a: DesktopAction): Point[] {
  switch (a.type) {
    case 'move':
    case 'click':
    case 'scroll':
      return [a.at]
    case 'drag':
      return [a.from, a.to]
    default:
      return []
  }
}

/**
 * Why an action is refused because of Celeste's own windows, or null. An agent that can click anywhere could otherwise click Allow on
 * Celeste's own approval card, and a click sent through the system looks like a real one. `screenPoints` are the action's points in
 * screen pixels (see `pointsOf`, after converting from the screenshot).
 */
export function refuseForCeleste(a: DesktopAction, screenPoints: Point[], ctx: GuardContext): string | null {
  for (const p of screenPoints) {
    if (ctx.celesteRects.some((r) => insideRect(p, r)) && !ctx.coveredByOther?.(p)) return 'That point is inside a Celeste window. Celeste’s own windows are off limits, so nothing can be approved or stopped from here.'
  }
  if ((a.type === 'type' || a.type === 'key') && ctx.celesteHasFocus) return 'A Celeste window is in front, and it cannot be typed into. Click on the window you want to type in first.'
  return null
}
