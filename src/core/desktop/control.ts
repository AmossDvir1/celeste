import { HELPER_REFUSAL } from '@shared/subagents'
import { z } from 'zod'
import type { ApprovalSlider } from '@shared/agent'
import type { DesktopGrantRecord } from '@shared/api'
import {
  blockedKeys,
  chooseScope,
  DESKTOP_LIMITS,
  DESKTOP_SLIDER,
  describeAction,
  describeScope,
  isConsequential,
  parseKeys,
  PAUSED_APPROVAL,
  PAUSED_MOUSE,
  pressesFocused,
  takesCommands,
  type DesktopAction,
  type DesktopBarState,
  type DesktopResult,
  type DesktopScope,
  type DesktopShot,
  type Deed,
  type ElementsResult,
  type FindResult,
  type Inspection,
  type NamedThing,
  type NamesResult,
  type OpenResult,
  type ProgramResult,
  type ResolveResult,
  type WindowInfo,
  type WindowHow
} from '@shared/desktop'
import type { VoiceTime } from '../voice/times'
import { asksFirst, findAgain, sameName, searches, VOICE_TEXT, type VoiceAnswer, type VoiceQuestion, type VoiceState, type VoiceTask } from '@shared/voice'
import type { DeviceAsk, DeviceFacts } from '@shared/voice-device'
import { parseUrl } from '@shared/browser'
import { timeText } from '@shared/when'
import type { ExtraTool, ExtraTools, ToolResult } from '../workflows/tools'

/*
 * The assistant's use of this computer's mouse and keyboard, after asking. The rules are in docs/DESKTOP_CONTROL_PLAN.md, section 3:
 * off until switched on in Settings, a consent card of Celeste's own, one chat at a time, a time limit, a stop the assistant cannot press,
 * a record of everything done, and a limit on how fast and how much. The tools are on Celeste's own tool server, so every vendor has
 * them, and each call is checked here when it is made.
 */

/** What the real computer does. The main process has the real one; the tests have a fake. */
export interface DesktopHost {
  /** Why control cannot work on this computer, or null when it can. */
  unsupported(): Promise<string | null>
  /** A picture of the screen. Later actions are aimed in its pixels. */
  screenshot(): Promise<DesktopShot>
  /** Keeps what the screen looks like, just before something is done that has to be waited for. Not every computer can tell when a screen is ready. */
  mark?(): Promise<void>
  /** Waits until the screen has changed and stands still, and no longer than this. */
  settle?(mostMs: number): Promise<{ ms: number; still: boolean }>
  /** Does one action. Refuses it, with the reason, if it would touch one of Celeste's own windows. */
  act(action: DesktopAction): Promise<DesktopResult>
  /** The control bar, the border and the stop key: shown with a state, taken away with null. Fails if they cannot be shown. `last`: words that stay a moment longer. */
  /** `well`: with the last words, that it was finished and not stopped. */
  bar(state: DesktopBarState | null, last?: string, well?: boolean): Promise<void>
  /** The windows on the screen (inside the scope while control is on), without Celeste's own and without the never list. */
  windows(never: string[]): Promise<WindowInfo[]>
  /** Brings a window to the front. Refused for Celeste's own, for the never list and for anything outside the scope. */
  focus(id: number): Promise<{ ok: true; title: string; app: string } | { ok: false; reason: string }>
  /** What is under an action: the name of the button it would press, whether the field it would type in takes a password. */
  inspect(action: DesktopAction): Promise<Inspection>
  /** What can be pressed or typed into in a window (the one given, or the one in front), numbered, in the screenshot's pixels. */
  elements(windowId?: number): Promise<ElementsResult>
  /** The point in the screenshot where an element from the last `elements` list is now, or why it cannot be found. */
  resolve(id: number): Promise<ResolveResult>
  /** The same for something by its name, read now. The numbers of the last list stay good. */
  find(name: string): Promise<FindResult>
  /** An installed program by its name. Refused for the never list. */
  /** `other`: another window of it than the one in front. Only for a person. */
  /** `of`: only a program that an address with these parts stands for (shared/names.ts). */
  program(name: string, other?: boolean, of?: string[]): Promise<ProgramResult>
  /** Makes one window small, large or as it was: of a program, or the one in front. Only for a person. */
  arrange(how: WindowHow, program?: string): Promise<{ ok: true; app: string; same?: true } | { ok: false; reason: string }>
  /** Starts a program that `program` found, and waits for its window. */
  open(id: string): Promise<OpenResult>
  /** Opens an address in the person's own browser, and waits for its window. */
  openAddress(url: string): Promise<OpenResult>
  /** What belongs to the computer itself, such as its volume. Null: Windows did not say, or could not do it. */
  device(ask: DeviceAsk): Promise<DeviceFacts | null>
  /** For a person who controls a window themself: what can be pressed in it now. `begins`: a new command, so the window comes to the front first. */
  /** `light`: with the whole computer only the beginning, and nothing is read. */
  names(begins: boolean, light?: boolean): Promise<NamesResult>
  /** Puts the cursor in the field of the person's bar. `back`: only if they are still at the window they control. */
  field(back: boolean): Promise<void>
}

export type DesktopLogEvent =
  | { type: 'desktop.started'; grantId: string; reason: string; until: number }
  | { type: 'desktop.action'; grantId: string; text: string; ok: boolean; note?: boolean; until?: number }
  | { type: 'desktop.ended'; grantId: string; why: string; actions: number }

export interface DesktopDeps {
  /** The master switch in Settings. */
  enabled(): boolean
  host: DesktopHost
  /**
   * Celeste's own card in the conversation. Resolves true only when the person pressed Allow. `short`: the same question for the bar of a big task. Once
   * `over` is aborted nobody waits for the answer any more, and the card is a no.
   */
  askConsent(sessionId: string, request: { title: string; detail: string; short?: string }, over?: AbortSignal): Promise<boolean>
  /** The same card with a slider for how long (it starts at `slider.value`). Resolves with the minutes the person chose, or null when they said no. */
  askDuration(sessionId: string, request: { title: string; detail: string; slider: ApprovalSlider }): Promise<number | null>
  /** Programs (or parts of a window title) that are never touched: Settings, Desktop control. Read each time, so a change counts at once. */
  never(): string[]
  /** Called when control ends, to keep a list of recent grants. */
  logGrant?(entry: DesktopGrantRecord): void
  /** How many questions are waiting for the person in this chat (an approval of a command, say). Control waits while there are any. */
  pendingApprovals(sessionId: string): number
  /** The first of them, for the bar of a big task, and the person's answer to it. */
  question?(sessionId: string): VoiceQuestion | null
  answer?(sessionId: string, id: string, answer: VoiceAnswer): void
  record(sessionId: string, event: DesktopLogEvent): void
  /** True for a session that is a helper: one mouse and keyboard for the whole computer, so a helper asks the assistant that started it. */
  isHelper?: (sessionId: string) => boolean
  /** How long something took, for the list of times on this computer. Never a word of what it was. */
  times?(time: VoiceTime): void
  now?: () => number
  /** Where the assistant is told the control ends, as a clock time. */
  clock?: (ms: number) => string
}

const REMEMBER = z.array(z.object({ what: z.string().max(30), is: z.string().max(120) })).max(3)

/** A wait that is no longer than this is waited as it is. */
const SHORT_MS = 1_000
/** How long a program or a page that was just opened may take until it is shown to the assistant. */
const OPENS_MS = 6_000

/** What the list of recent times calls it when the person has the computer themself. */
const REASON = 'You, in your own words'
const reasonOf = (person: Person) => (person.by ? `You, from ${person.by}` : REASON)

/** What an assistant is told when the person took the computer for something quick, in the middle of what it did. */
const TOOK = 'The person needed the computer for a moment, so this was not done, or not all of it. You have it again with your next call. Look at the screen first: another window may be in front now.'
const LOOK_FIRST = 'The person used the computer since you looked at it, so nothing was done. Take a look first (desktop_screenshot), and go on from there.'
/** What means something only on the screen that was looked at. */
const AIMED = new Set(['desktop_do', 'desktop_move', 'desktop_click', 'desktop_double_click', 'desktop_drag', 'desktop_scroll', 'desktop_type', 'desktop_key'])
/** How long an assistant waits for its turn, before it is told to try again. */
const TURN_MS = 45_000

/** The mouse was moved during a press for a person. */
const MOVED: Pressed = { ok: false, why: 'stopped', text: VOICE_TEXT.mouseMoved }

/** How far the wheel turns in one go, for a person: most of a screen. */
const SCROLL = 6

/** A person who controls a window themself, in their own words (src/core/voice). */
export interface Person {
  /** What the bar shows. */
  state: VoiceState
  /** Asks on the bar before something like Send is pressed. `question` when it is about more than pressing a button. */
  ask(name: string, question?: string): Promise<boolean>
  /** It is over. Gives the words that stay on the screen a moment longer. */
  ended(why: string): string
  /** Whether nobody presses anything now: it only waits for what the person wants next. Then an assistant may have the computer. */
  rests?(): boolean
  /** Whether the assistant that works beside them may have the mouse now. */
  lends?(): boolean
  /** What stands over the bar about a big task. */
  task?(): VoiceTask | null
  /**
   * The phone they do it from. Then a mouse that is moved at the computer is somebody else's, or theirs who came back to it: everything waits for Continue,
   * as it does for an assistant, and does not simply stop. `held` tells them so, with null once it goes on.
   */
  by?: string
  held?(state: VoiceState | null): void
}

/** A big task that the person asked for on the voice screen and started themself. An assistant does it, and the person's own bar shows it. */
export interface Job {
  /** What they asked for. */
  wish: string
  /** The phone they asked for it from. */
  by?: string
  /** What the bar shows now, for the window. */
  changed(state: VoiceState): void
  /** What stands over the bar about it. */
  task?(): VoiceTask | null
  /** The assistant wants something about the person to be kept for the next time. Gives how that went, for the assistant. */
  remember?(things: { what: string; is: string }[]): string
  /**
   * It is over. `said`: what the assistant said about it. Gives the words that stay on the screen a moment longer, or the person who has the computer
   * back, when they go on: then there is no moment without the bar.
   */
  ended(why: string, by: EndedBy, said?: string): string | { id: string; person: Person }
}

/**
 * Who ended control: the person (Stop, the stop key, closing Celeste), a limit, their Stop in the chat, or the assistant because it was done. `over`:
 * nobody can go on, because the time ran out or the bar cannot be shown.
 */
export type EndedBy = 'person' | 'limit' | 'over' | 'chat' | 'done'

/**
 * How a press for a person went. `text` is for them to read. Of something that was opened: `what` it is called, and whether it was in front already
 * (`same`). `moved`: something else is written there now, even if all that can be pressed is the same. `missing`: there is no such program, and `told` says
 * which come near (`near`).
 */
export type Pressed = { ok: true; what?: string; there?: true; same?: true; moved?: true; facts?: DeviceFacts } | { ok: false; why: 'ended' | 'writing' | 'stopped' | 'stale'; text: string } | { ok: false; why: 'missing'; text: string; told: string; near?: true }

/** For Gemini, after names that come near the one it gave. It has heard the person, so it can tell best. */
export const WHICH = 'When it is clear which of them they mean, open that one. Otherwise ask them in one short sentence, such as “Did you mean …?”.'

interface Grant {
  id: string
  sessionId: string
  reason: string
  startedAt: number
  until: number
  lastAt: number
  actions: number
  lines: string[]
  scope: DesktopScope
  /** There when a person controls the window themself, and not an assistant. */
  person?: Person
  /** There for a big task from the voice screen: what the assistant says it is doing now, and the question of its chat that waits. */
  job?: Job & { doing: string; question?: VoiceQuestion | null; /** What the person says to it now, or is told: shown instead of what is being done. */ talk?: VoiceState }
  /** Why nothing is happening until the person does something, or null. */
  paused: string | null
  /** Wakes whatever waits for the person to press Continue. */
  wake: (() => void)[]
  /** Aborted when control ends, so a wait or a queued action stops at once. */
  stop: AbortController
  /** The same when only its turn ends, because another one gets the computer. There is a new one for the next turn. */
  now: AbortController
  /** Its actions go one after another, never over each other. */
  queue: Promise<unknown>
  /** An assistant that has not had the computer yet: its chat says nothing of it. */
  waits?: boolean
  /** The person used the computer since it looked at the screen. */
  stale?: boolean
  timer: ReturnType<typeof setTimeout>
}

const SHAPES = {
  request: {
    reason: z.string().min(1).max(300).describe('Why you need to use the screen, in one sentence the user will read on a card'),
    app: z.string().max(100).optional().describe('The program to limit yourself to, such as “notepad” or “chrome”. Everything else is hidden from you and cannot be clicked.'),
    window: z.string().max(200).optional().describe('Part of the title of the one window to limit yourself to. Everything else is hidden from you and cannot be clicked.')
  },
  at: { x: z.number().describe('Pixels from the left edge of the screenshot'), y: z.number().describe('Pixels from the top edge of the screenshot') },
  pointer: {
    id: z.number().int().optional().describe('An element number from desktop_elements: exact, so use it whenever the thing is listed'),
    x: z.number().optional().describe('Pixels from the left edge of the screenshot, when there is no id'),
    y: z.number().optional().describe('Pixels from the top edge of the screenshot, when there is no id')
  },
  button: z.enum(['left', 'right', 'middle']).optional().describe('Default left'),
  /** One step of desktop_do. */
  step: z.object({
    do: z.enum(['click', 'double_click', 'right_click', 'move', 'drag', 'scroll', 'type', 'key', 'wait']),
    id: z.number().int().optional().describe('For the pointer: a number from the last desktop_elements'),
    name: z.string().max(200).optional().describe('For the pointer: the exact name of a button, menu item, tab, row or field. It is looked for when its turn comes, and waited for, so it may be on a screen that the steps before it open'),
    x: z.number().optional().describe('For the pointer, when there is no id and no name: pixels in the last screenshot'),
    y: z.number().optional(),
    to_x: z.number().optional().describe('Where a drag ends'),
    to_y: z.number().optional(),
    text: z.string().optional().describe('What to type'),
    keys: z.string().optional().describe('What to press, such as “ctrl+s”'),
    direction: z.enum(['up', 'down', 'left', 'right']).optional().describe('Of a scroll'),
    amount: z.number().int().min(1).max(20).optional().describe('Wheel clicks of a scroll, default 3'),
    seconds: z.number().optional().describe('Of a wait: the most. It is over sooner, as soon as the screen has changed and stands still, so give 8 after something that opens or loads')
  })
}

const TOOLS: (ExtraTool & { shape: z.ZodRawShape })[] = [
  {
    name: 'desktop_request_control',
    title: 'Ask to use this computer’s screen, mouse and keyboard',
    description:
      'Asks the user whether you may see and use this computer: take screenshots, move the mouse, click, scroll, type and press keys. Use it only for a task that cannot be done by a command, a file or another tool, for example clicking through a settings page or using an app that has no automation. If the task is in one program or one window, say which with app or window: you then see and can use only that, which is safer and what the user prefers; ask for the whole screen only when the task really needs it. The user is shown a card and decides; if they say no, do not ask again unless they ask you to. Control lasts a few minutes and the user can stop it at any time. Returns what you may do and how.',
    shape: SHAPES.request,
    readOnly: false
  },
  {
    name: 'desktop_release_control',
    title: 'Give the screen, mouse and keyboard back',
    description: 'Ends desktop control. Call it as soon as the task is done.',
    shape: {
      said: z.string().max(300).optional().describe('One or two short sentences for the user, who may only be looking at the screen: what is done, and what is not'),
      remember: z
        .array(z.object({ what: z.string().max(30), is: z.string().max(120) }))
        .max(3)
        .optional()
        .describe('Only for a task from the voice screen: what you had to ask the user about themself and that stays true, such as what “me” is among their contacts, exactly as they said it. Never a password, a code or a card number')
    },
    readOnly: false
  },
  {
    name: 'desktop_screenshot',
    title: 'Take a screenshot of the screen',
    description: 'A picture of what you may see: the main screen, or the window or program you were limited to (the rest is black). Positions you give by x and y are in this picture’s pixels, so take a new one after anything changes. Celeste’s own windows are not in it. Take it before desktop_elements.',
    shape: {},
    readOnly: false
  },
  {
    name: 'desktop_list_windows',
    title: 'List the open windows',
    description: 'The windows you may use, with the number each is known by, the program, the title and which one is in front. Use the number with desktop_focus_window.',
    shape: {},
    readOnly: false
  },
  {
    name: 'desktop_focus_window',
    title: 'Bring a window to the front',
    description: 'Brings a window from desktop_list_windows to the front, so you can see and use it. Take a new screenshot afterwards.',
    shape: { id: z.number().int().describe('The number from desktop_list_windows') },
    readOnly: false
  },
  {
    name: 'desktop_elements',
    title: 'List what can be clicked in a window',
    description:
      'Lists the buttons, links, fields, menu items, tabs and list rows in a window (the one in front unless you give `window`), each with a number, its kind, its name and its position in the screenshot. Prefer it to guessing at pixels: give the number as `id` to desktop_click, desktop_double_click, desktop_move or desktop_scroll and it lands exactly. Take a screenshot first, and list again after the screen changes. Some things (a game, a drawing, an image) are not listed: use the screenshot and x, y for those.',
    shape: { window: z.number().int().optional().describe('A window number from desktop_list_windows; default: the one in front') },
    readOnly: false
  },
  {
    name: 'desktop_do',
    title: 'Do several things on the screen',
    description: `Does up to ${DESKTOP_LIMITS.maxSteps} steps one after another (click, type, press keys, scroll, drag, wait) and then shows you the screen. Prefer it to the single tools: it is many times faster, because you do not have to answer between the steps. Put everything in one call that you can plan now. It stops at the first step that does not work and says which. A position (id, or x and y) is where the thing was when you last looked, so after a step that changes the screen use keys or a name instead. The same rules hold for each step as for the single tools.`,
    shape: {
      doing: z.string().max(120).optional().describe('What you are doing, in a few words for the user, who sees it while you work: “Invoice 3 of 20: writing the total”'),
      steps: z.array(SHAPES.step).min(1).max(DESKTOP_LIMITS.maxSteps),
      look: z.enum(['picture', 'list', 'both', 'none']).optional().describe('What you get back afterwards: a new screenshot (default), the numbered list of what can be clicked, both, or nothing')
    },
    readOnly: false
  },
  {
    name: 'desktop_open',
    title: 'Open a program or an address',
    description:
      'Starts a program that is installed on this computer, by its name in the Start menu, or opens an address in the user’s own browser, waits for the window, and shows you the screen. Their own browser is where they are signed in to their mail, their calendar and their other accounts; Celeste’s browser (the browser_ tools) is not. Only when you may use the whole screen.',
    shape: {
      name: z.string().min(1).max(100).optional().describe('A program, such as “Calculator” or “Spotify”'),
      address: z.string().min(1).max(2000).optional().describe('Instead of a program: a full address, such as “https://mail.google.com/mail/u/0/#search/invoice”')
    },
    readOnly: false
  },
  { name: 'desktop_move', title: 'Move the mouse', description: 'Moves the mouse pointer to an element (`id`) or a point (`x`, `y`).', shape: SHAPES.pointer, readOnly: false },
  { name: 'desktop_click', title: 'Click', description: 'Moves the mouse and clicks, on an element (`id`, from desktop_elements) or a point (`x`, `y`).', shape: { ...SHAPES.pointer, button: SHAPES.button }, readOnly: false },
  { name: 'desktop_double_click', title: 'Double-click', description: 'Moves the mouse and double-clicks with the left button, on an element (`id`) or a point (`x`, `y`).', shape: SHAPES.pointer, readOnly: false },
  {
    name: 'desktop_drag',
    title: 'Drag',
    description: 'Presses the left button at one point, moves to another and lets go.',
    shape: {
      from_x: z.number(),
      from_y: z.number(),
      to_x: z.number(),
      to_y: z.number()
    },
    readOnly: false
  },
  {
    name: 'desktop_scroll',
    title: 'Scroll',
    description: 'Moves the mouse to an element (`id`, from desktop_elements) or a point (`x`, `y`) and turns the wheel.',
    shape: { ...SHAPES.pointer, direction: z.enum(['up', 'down', 'left', 'right']), amount: z.number().int().min(1).max(20).optional().describe('Wheel clicks, default 3') },
    readOnly: false
  },
  {
    name: 'desktop_type',
    title: 'Type text',
    description: `Types text into whatever has the keyboard, so click the field first. Never type a password, a key or any secret: if something needs one, stop and ask the user to type it. At most ${DESKTOP_LIMITS.maxTextLength} characters.`,
    shape: { text: z.string().min(1) },
    readOnly: false
  },
  {
    name: 'desktop_key',
    title: 'Press a key',
    description: 'Presses a key or a combination, such as “enter”, “tab”, “escape”, “ctrl+c”, “alt+tab” or “ctrl+shift+t”. Letters, digits, f1 to f24, enter, tab, space, backspace, delete, escape, home, end, pageup, pagedown, the arrows and insert.',
    shape: { keys: z.string().min(1) },
    readOnly: false
  },
  {
    name: 'desktop_wait',
    title: 'Wait',
    description: `Waits for something to appear, up to ${DESKTOP_LIMITS.maxWaitSeconds} seconds.`,
    shape: { seconds: z.number().min(0.1).max(DESKTOP_LIMITS.maxWaitSeconds) },
    readOnly: false
  }
]

const POINTER_TOOLS = new Set(['desktop_move', 'desktop_click', 'desktop_double_click', 'desktop_scroll'])

/** A web page's address as people write it: "youtube.com" is one too. Null when it is none, or when it has a name and a password in it. */
export function siteOf(text: string): URL | null {
  const t = text.trim()
  const url = parseUrl(/^https?:\/\//i.test(t) ? t : `https://${t}`)
  return url && url.hostname.includes('.') && !url.username && !url.password ? url : null
}

const fail = (text: string): ToolResult => ({ text, isError: true })
const ok = (text: string): ToolResult => ({ text, isError: false })

const parse = <S extends z.ZodRawShape>(shape: S, args: unknown): { ok: true; data: z.infer<z.ZodObject<S>> } | { ok: false; error: ToolResult } => {
  const r = z.object(shape).safeParse(args ?? {})
  return r.success ? { ok: true, data: r.data } : { ok: false, error: fail(`Invalid arguments: ${r.error.issues.map((i) => `${i.path.join('.') || 'input'} ${i.message}`).join('; ')}`) }
}

export class DesktopControl implements ExtraTools {
  private grant: Grant | null = null
  /**
   * The other one, when the person and the assistant of a big task both have the computer (`beside`). One of them has the mouse, which is `grant`. The
   * person goes first: they get it as soon as they want something, and the assistant when they do not.
   */
  private parked: Grant | null = null
  /** The mouse or the keyboard is doing this now, for whoever it is. */
  private acting: Promise<unknown> = Promise.resolve()
  /** A card is on screen. Nothing else may ask while it is. */
  private asking: string | null = null
  /** Chats where the person said no. The assistant cannot keep asking. */
  private readonly refused = new Set<string>()
  private readonly now: () => number
  private readonly clock: (ms: number) => string

  constructor(private readonly deps: DesktopDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.clock = deps.clock ?? ((ms) => timeText(ms))
  }

  list(): ExtraTool[] {
    return TOOLS
  }

  /** Whether this chat has control right now (for the window to show). */
  active(sessionId?: string): boolean {
    return !!this.grant && (sessionId === undefined || !!this.of(sessionId))
  }

  /** What this chat, or this person, has of the computer: now, or as soon as it is their turn. */
  private of(sessionId: string): Grant | undefined {
    return [this.grant, this.parked].find((g): g is Grant => g?.sessionId === sessionId)
  }

  /** The assistant's part, when a big task goes on beside the person. */
  private task(): Grant | null {
    return this.parked && (this.grant?.person ? this.parked : this.grant)
  }

  /** Why somebody has not got the computer any more. */
  private gone(g: Grant): string {
    return this.parked === g ? TOOK : 'Control has ended.'
  }

  private acts(action: DesktopAction): Promise<DesktopResult> {
    const acting = this.deps.host.act(action)
    this.acting = acting.catch(() => undefined)
    return acting
  }

  /** Whether an assistant has control, or the person has it from a phone: a phone may watch only then, and not when they control a window at the computer. */
  watchable(): boolean {
    return !!this.grant && this.grant.scope.kind !== 'phone' && (!!this.parked || !this.grant.person || !!this.grant.person.by)
  }

  /** The master switch in Settings. */
  allowed(): boolean {
    return this.deps.enabled()
  }

  // --- ending ----------------------------------------------------------------------------------------

  /** Ends control, whatever the reason: the person pressed Stop, the time ran out, the chat ended, Celeste is closing. */
  stop(why: string, by: EndedBy = 'person', said?: string): void {
    const task = this.task()
    if (task) {
      const its = this.grant === task
      this.taskEnds(task, why, by, said)
      // Only the assistant cannot go on: the person can.
      if (its && by !== 'person' && by !== 'over') return
    }
    const g = this.grant
    if (!g) return
    this.grant = null
    clearTimeout(g.timer)
    g.stop.abort()
    g.now.abort()
    const last = g.person ? g.person.ended(why) : g.job?.ended(why, by, said)
    // It goes back to the person, for the time that is left. If the bar goes wrong then, it is over like any other time.
    if (typeof last === 'object') void this.takes(last.id, reasonOf(last.person), g.scope, g.until, { person: last.person })
    // The bar going wrong must never keep control on: it is already over.
    else void (by === 'done' && last ? this.deps.host.bar(null, last, true) : this.deps.host.bar(null, last)).catch(() => undefined)
    this.ended(g, why)
  }

  private ended(g: Grant, why: string): void {
    for (const wake of g.wake.splice(0)) wake()
    if (g.waits) return
    this.deps.record(g.sessionId, { type: 'desktop.ended', grantId: g.id, why, actions: g.actions })
    try {
      this.deps.logGrant?.({ at: g.startedAt, sessionId: g.sessionId, reason: g.reason, scope: describeScope(g.scope), ms: Math.max(0, this.now() - g.startedAt), actions: g.actions, why })
    } catch {
      // A list that cannot be kept must not get in the way of ending.
    }
  }

  /** The big task that goes on beside the person is over, and nothing changes for them. */
  endTask(sessionId: string, why: string, by: EndedBy, said?: string): void {
    const task = this.task()
    if (task?.sessionId === sessionId) this.taskEnds(task, why, by, said)
  }

  private taskEnds(task: Grant, why: string, by: EndedBy, said?: string): void {
    const person = (this.grant === task ? this.parked : this.grant) as Grant
    this.grant = person
    this.parked = null
    clearTimeout(task.timer)
    task.stop.abort()
    task.now.abort()
    this.arm(person)
    task.job?.ended(why, by, said)
    this.ended(task, why)
    void this.showBar(person).catch(() => undefined)
  }

  /** A chat was stopped or deleted: its control ends with it, and a refusal is forgotten. */
  sessionGone(sessionId: string, why = 'You stopped the chat.'): void {
    if (this.task()?.sessionId === sessionId) this.endTask(sessionId, why, 'chat')
    else if (this.grant?.sessionId === sessionId) this.stop(why, 'chat')
  }

  forget(sessionId: string): void {
    this.refused.delete(sessionId)
  }

  /** Adds another stretch of time. From the control bar. */
  extend(): void {
    const g = this.grant
    // The phone keeps its own time.
    if (!g || g.scope.kind === 'phone') return
    // At least another stretch from now; a grant that has more left than that keeps it.
    g.until = Math.max(g.until, this.now() + DESKTOP_LIMITS.extendMs)
    if (this.parked) this.parked.until = g.until
    this.arm(g)
    this.deps.record(g.sessionId, { type: 'desktop.action', grantId: g.id, text: 'Added 15 minutes', ok: true, until: g.until })
    void this.showBar(g).catch(() => undefined)
    // Their phone shows how long it is.
    if (g.person) g.person.held?.(g.paused ? this.personState(g, g.person) : null)
  }

  /** The person pressed Continue after moving the mouse. */
  resume(): void {
    const g = [this.grant, this.parked].find((x) => x?.paused === PAUSED_MOUSE)
    if (!g) return
    g.paused = null
    g.lastAt = this.now()
    this.record(g, 'You pressed Continue', true, true)
    // The bar first: that is also how the main process learns that the mouse is where it should be.
    void this.showBar(g).catch(() => undefined)
    g.person?.held?.(null)
    for (const wake of g.wake.splice(0)) wake()
  }

  /** One line in the conversation and on the bar: what was done, what was refused, or (a note) something that happened to the grant. */
  private record(g: Grant, text: string, ok: boolean, note = false): void {
    g.lines.push(ok || note ? text : `Refused: ${text}`)
    this.deps.record(g.sessionId, { type: 'desktop.action', grantId: g.id, text, ok, ...(note ? { note: true } : {}) })
  }

  private arm(g: Grant): void {
    clearTimeout(g.timer)
    g.timer = setTimeout(() => {
      if (this.grant === g) this.stop('The time ran out.', 'over')
    }, Math.max(0, g.until - this.now()))
    g.timer.unref?.()
  }

  private showBar(g: Grant): Promise<void> {
    // A phone that is controlled from itself shows that on its own screen, and nothing happens here.
    if (g.scope.kind === 'phone' && g.person?.by) return Promise.resolve()
    const task = this.task()
    if (task?.job && this.grant && this.parked) return this.showBoth(task, task.job, task === this.grant ? this.parked : this.grant)
    const job = g.job ? this.jobState(g, g.job) : undefined
    if (job) g.job?.changed(job)
    const about = g.person?.task?.() ?? g.job?.task?.()
    return this.deps.host.bar({
      sessionId: g.sessionId,
      until: g.until,
      lines: g.lines.slice(-DESKTOP_LIMITS.barLines),
      scope: g.scope,
      never: this.deps.never(),
      paused: g.paused,
      ...(g.person ? { voice: this.personState(g, g.person) } : {}),
      ...(job ? { job } : {}),
      ...(about ? { task: about } : {}),
      ...((g.person?.by ?? g.job?.by) ? { by: g.person?.by ?? g.job?.by } : {})
    })
  }

  /** The person has the bar, and what the assistant beside them does stands over it. A question of the assistant's has to be seen. */
  private showBoth(task: Grant, job: NonNullable<Grant['job']>, person: Grant): Promise<void> {
    const now = this.jobState(task, job)
    job.changed(now)
    const p = person.person as Person
    const own = this.personState(person, p)
    const about = p.task?.()
    return this.deps.host.bar({
      sessionId: person.sessionId,
      until: person.until,
      lines: (this.grant as Grant).lines.slice(-DESKTOP_LIMITS.barLines),
      scope: person.scope,
      never: this.deps.never(),
      paused: (this.grant as Grant).paused,
      voice: this.shows(own, now),
      ...(about ? { task: about } : {}),
      ...(this.grant === task ? { turn: 'task' as const } : {}),
      ...(p.by ? { by: p.by } : {})
    })
  }

  /** What they are saying, or what is being done for them, comes first. After that what the assistant needs of them. */
  private shows(own: VoiceState, job: VoiceState): VoiceState {
    return own.kind === 'listening' || own.kind === 'working' || own.kind === 'asking' || own.kind === 'paused' || job.kind === 'working' ? own : job
  }

  /** Shows the bar once more, because something that stands on it is different now. */
  refresh(id: string): void {
    const g = this.of(id)
    if (g) void this.showBar(g).catch(() => undefined)
  }

  /** What the bar shows of a person who has an assistant beside them, or null. */
  both(id: string): VoiceState | null {
    const task = this.task()
    const person = this.of(id)
    return task?.job && person?.person ? this.shows(this.personState(person, person.person), this.jobState(task, task.job)) : null
  }

  /** What a person's own bar shows: while the mouse has to be let go of, that. */
  private personState(g: Grant, person: Person): VoiceState {
    const { state } = person
    return g.paused === PAUSED_MOUSE ? { kind: 'paused', heard: ('heard' in state && state.heard) || '', text: VOICE_TEXT.theirMouse, go: 'continue' } : state
  }

  // --- a big task from the voice screen ---------------------------------------------------------------

  /** Why control cannot begin for the person now, or null. `here`: false when it is about a phone, and nothing of this computer. */
  async cannotStart(here = true): Promise<string | null> {
    if (here && !this.deps.enabled()) return 'Desktop control is switched off. Switch it on in Settings, Desktop control.'
    const unsupported = here ? await this.deps.host.unsupported() : null
    if (unsupported) return unsupported
    if (this.grant?.person) return 'You are controlling a window already. Stop that first.'
    if (this.grant) return 'An assistant is using the computer now. Stop it first, on the bar or in its chat.'
    return this.asking ? 'An assistant is asking to use the computer. Answer it first, in its chat.' : null
  }

  /**
   * Gives control to the assistant of a chat for a big task: the person chose what it may use and for how long, and pressed Start, so no card is
   * shown. From there on it is like any other assistant's control, with every question on the person's own bar. Resolves with null, or with why not.
   */
  async startJob(sessionId: string, scope: DesktopScope, minutes: number, job: Job): Promise<string | null> {
    const why = await this.cannotStart()
    if (why) return why
    this.refused.delete(sessionId)
    const from = DESKTOP_SLIDER
    const started = await this.begin(sessionId, job.wish, scope, Math.min(Math.max(minutes, from.min), from.until), { job })
    return typeof started === 'string' ? started : null
  }

  /**
   * The person hands the computer over to the assistant of a chat, for the time that is left to them. The bar stays where it is. Resolves with null, or
   * with why not.
   */
  async handOver(id: string, sessionId: string, job: Job): Promise<string | null> {
    const g = this.grantFor(id)
    if (typeof g === 'string' || !g.person) return typeof g === 'string' ? g : 'Control has ended.'
    this.refused.delete(sessionId)
    this.grant = null
    clearTimeout(g.timer)
    g.stop.abort()
    g.now.abort()
    g.person.held?.(null)
    this.deps.record(g.sessionId, { type: 'desktop.ended', grantId: g.id, why: 'An assistant goes on.', actions: g.actions })
    const next = await this.takes(sessionId, job.wish, g.scope, g.until, { job })
    return typeof next === 'string' ? next : null
  }

  /**
   * A big task begins beside the person, who keeps the computer. Its assistant gets it when it uses it, and gives it back as soon as the person wants
   * something. Gives why it cannot begin, or null.
   */
  beside(id: string, sessionId: string, job: Job): string | null {
    const g = this.of(id)
    if (!g?.person) return 'Control has ended.'
    if (this.parked) return 'Another big task is being done already.'
    this.refused.delete(sessionId)
    this.parked = { ...this.made(sessionId, job.wish, g.scope, g.until, { job }), waits: true }
    void this.showBar(g).catch(() => undefined)
    return null
  }

  /** The mouse and the keyboard change hands. What is being pressed is finished first. */
  private async swap(): Promise<void> {
    const [was, is] = [this.grant, this.parked]
    if (!was || !is) return
    this.grant = is
    this.parked = was
    clearTimeout(was.timer)
    is.lastAt = this.now()
    this.arm(is)
    // Whatever it waited for is over, and it is told why.
    was.now.abort()
    was.now = new AbortController()
    for (const wake of was.wake.splice(0)) wake()
    if (is.waits) {
      is.waits = false
      this.deps.record(is.sessionId, { type: 'desktop.started', grantId: is.id, reason: is.reason, until: is.until })
    }
    await this.acting
    // This is also how the main process learns whose turn it is.
    void this.showBar(is).catch(() => undefined)
  }

  /** The person wants something now. */
  private async back(id: string): Promise<void> {
    const task = this.task()
    if (!task || this.parked?.sessionId !== id) return
    task.stale = true
    await this.swap()
  }

  /** Waits until the person wants nothing, and gives the computer to their assistant. Gives why it did not get it, or null. */
  private async turnOf(task: Grant): Promise<string | null> {
    const until = this.now() + TURN_MS
    while (this.parked === task && this.grant) {
      if (this.grant.person?.lends?.() !== false && !this.grant.paused) await this.swap()
      else if (this.now() >= until) return 'The person is using the computer themself. Go on with what does not need it, or try again in a moment.'
      else await this.sleep(100, task.stop.signal)
    }
    return this.grant === task ? null : this.gone(task)
  }

  /** What the person says while a big task is being done, or what they are told: shown on the bar until it is null again. */
  talking(sessionId: string, talk: VoiceState | null): void {
    const g = this.grant
    if (g?.sessionId !== sessionId || !g.job) return
    if (talk) g.job.talk = talk
    else delete g.job.talk
    void this.showBar(g).catch(() => undefined)
  }

  /** Until when that chat has control, or null. */
  until(sessionId: string): number | null {
    return this.of(sessionId)?.until ?? null
  }

  private jobState(g: Grant, job: NonNullable<Grant['job']>): VoiceState {
    const { question, talk } = job
    // The question stays while something is said, which can be the answer to it.
    if (question) {
      const said = !talk ? undefined : talk.kind === 'note' ? talk.text : 'heard' in talk ? (talk.heard ?? '') : ''
      return { kind: 'asking', heard: said ?? job.wish, label: '', question: question.text, ...(question.options ? { options: question.options } : {}), chat: g.sessionId, ...(said === undefined ? {} : { says: talk?.kind === 'listening' ? 'now' : 'last' }) }
    }
    if (talk) return talk
    if (g.paused === PAUSED_MOUSE) return { kind: 'paused', heard: job.wish, text: job.by ? VOICE_TEXT.theirMouse : VOICE_TEXT.jobMouse, go: 'continue' }
    if (g.paused) return { kind: 'paused', heard: job.wish, text: VOICE_TEXT.jobQuestion, go: 'show' }
    return { kind: 'working', heard: job.wish, done: [job.doing] }
  }

  /** What a big task is doing now, in a few words for the bar. */
  doing(sessionId: string, text: string): void {
    const g = this.of(sessionId)
    const words = text.replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!g?.job || !words || g.job.doing === words) return
    g.job.doing = words
    void this.showBar(g).catch(() => undefined)
  }

  /** A question of that chat has come up in Celeste, or was answered. For a big task the bar says so: nobody looks at Celeste then. */
  questions(sessionId: string): void {
    const g = this.of(sessionId)
    if (!g?.job || g.paused === PAUSED_MOUSE) return
    const waits = this.deps.pendingApprovals(sessionId) > 0
    const question = waits ? (this.deps.question?.(sessionId) ?? null) : null
    if (waits === (g.paused === PAUSED_APPROVAL) && question?.id === g.job.question?.id) return
    g.job.question = question
    g.paused = waits ? PAUSED_APPROVAL : null
    // Their thinking is not the assistant's idleness.
    g.lastAt = this.now()
    for (const wake of g.wake.splice(0)) wake()
    void this.showBar(g).catch(() => undefined)
  }

  /** The question of that chat's big task that waits for the person, as the bar shows it. */
  question(sessionId: string): VoiceQuestion | null {
    return this.of(sessionId)?.job?.question ?? null
  }

  /** The person's answer on the bar, or with their voice, to what a big task asked. `id`: only if it is still that question. */
  answerJob(answer: VoiceAnswer, id?: string): void {
    const g = this.task() ?? this.grant
    const waits = g?.job?.question
    if (!g || !waits || (id !== undefined && waits.id !== id)) return
    this.deps.answer?.(g.sessionId, waits.id, answer)
    this.questions(g.sessionId)
  }

  /**
   * Asks the person before something that cannot be taken back, on a card in the chat. For a big task the bar has the same question (`questions`), and the
   * first answer counts, wherever it is given. When control ends, nobody waits for it any more.
   */
  private consent(g: Grant, request: { title: string; detail: string }, label: string, question?: string): Promise<boolean> {
    return this.deps.askConsent(g.sessionId, { ...request, ...(g.job ? { short: question ?? VOICE_TEXT.ask(label) } : {}) }, g.stop.signal)
  }

  // --- a person who controls a window themself --------------------------------------------------------

  /**
   * Gives control to the person: they chose what it is about and pressed Start, so no card is shown. The limits are those of an assistant. Resolves
   * with null, or with why it cannot start. `id` is no chat's, so no assistant can use this grant. With the whole computer nothing is pressed under
   * it: the person says what they want, and an assistant gets the computer for that.
   */
  async startByPerson(id: string, scope: DesktopScope, minutes: number, person: Person): Promise<string | null> {
    const why = await this.cannotStart(scope.kind !== 'phone')
    if (why) return why
    const from = DESKTOP_SLIDER
    const started = await this.begin(id, reasonOf(person), scope, Math.min(Math.max(minutes, from.min), from.until), { person })
    return typeof started === 'string' ? started : null
  }

  /** One more thing was done for them somewhere else: on their phone. */
  worked(id: string): void {
    const g = this.of(id)
    if (!g) return
    g.lastAt = this.now()
    g.actions++
  }

  /** Shows the person something else on the bar. */
  showPerson(id: string, state: VoiceState): void {
    const g = this.of(id)
    if (!g?.person) return
    g.person.state = state
    void this.showBar(g).catch(() => undefined)
    if (g.paused) g.person.held?.(this.personState(g, g.person))
  }

  /** The mouse was moved at the computer while a phone has control. Waits for Continue. Whether it goes on: not when it ended, or something else was asked for. */
  private async holds(g: Grant, person: Person, over?: AbortSignal): Promise<boolean> {
    if (this.grant === g && !g.paused) {
      g.paused = PAUSED_MOUSE
      this.record(g, 'The mouse was moved: paused', true, true)
      void this.showBar(g).catch(() => undefined)
      person.held?.(this.personState(g, person))
    }
    return this.goesOn(g, over)
  }

  private async goesOn(g: Grant, over?: AbortSignal): Promise<boolean> {
    const both = [g.stop.signal, ...(over ? [over] : [])]
    while (this.grant === g && g.paused && !over?.aborted) {
      await new Promise<void>((resolve) => {
        const done = () => {
          for (const s of both) s.removeEventListener('abort', done)
          resolve()
        }
        for (const s of both) s.addEventListener('abort', done)
        g.wake.push(done)
      })
    }
    return this.grant === g && !over?.aborted
  }

  /** What can be pressed in the person's window now. Control ends when the window has gone. */
  async namesFor(id: string, begins: boolean, light = false): Promise<NamesResult> {
    if (begins) await this.back(id)
    // To read them it needs no turn.
    const g = this.parked?.person && this.parked.sessionId === id ? this.parked : this.grantFor(id)
    if (typeof g === 'string' || !g.person) return { ok: false, closed: true }
    if (begins) {
      g.lastAt = this.now()
      if (!(await this.goesOn(g))) return { ok: false, closed: true }
    }
    let seen: NamesResult
    for (;;) {
      try {
        seen = await this.deps.host.names(begins, light)
      } catch {
        seen = { ok: false, closed: false }
      }
      // Somebody is at the computer. Their window stays in front until they, or the phone, say that it may go on.
      if (seen.ok || !seen.moved) break
      if (!(await this.holds(g, g.person))) return { ok: false, closed: true }
    }
    if (this.grant !== g && this.parked !== g) return { ok: false, closed: true }
    if (!seen.ok && seen.closed) this.stop(VOICE_TEXT.windowClosed)
    return seen
  }

  /** Does one thing for the person. `seen` is the list it was found in. Once `over` is aborted (they asked for something else), nothing is done. */
  async doFor(id: string, deed: Deed, seen: Extract<NamesResult, { ok: true }>, over: AbortSignal): Promise<Pressed> {
    await this.back(id)
    const ended: Pressed = { ok: false, why: 'ended', text: '' }
    const g = this.grantFor(id)
    const person = typeof g === 'string' ? undefined : g.person
    if (typeof g === 'string' || !person) return ended
    return this.serial(g, ended, async () => {
      for (;;) {
        if (!(await this.goesOn(g, over))) return ended
        const done = await this.deed(g, person, deed, seen, over)
        // Meanwhile something else may be on the screen, so after Continue it is done from the beginning, questions and all.
        if (done !== MOVED || !person.by) return done
        if (!(await this.holds(g, person, over))) return ended
      }
    })
  }

  private async deed(g: Grant, person: Person, deed: Deed, seen: Extract<NamesResult, { ok: true }>, over: AbortSignal): Promise<Pressed> {
    const ended: Pressed = { ok: false, why: 'ended', text: '' }
    const stopped = (text: string): Pressed => ({ ok: false, why: 'stopped', text })
    const gone = () => this.grant !== g || over.aborted
    if ((await this.mayAct(g)) || gone()) return ended

    /** One action of the mouse or the keyboard. `what`: what the person is told is covered, when something is in front of it. */
    const act = async (action: DesktopAction, what: string): Promise<Pressed> => {
      if (gone()) return ended
      let r: DesktopResult
      try {
        r = await this.acts(action)
      } catch (err) {
        r = { ok: false, reason: err instanceof Error ? err.message : String(err) }
      }
      if (this.grant !== g) return ended
      if (r.ok) {
        g.lastAt = this.now()
        g.actions++
        return { ok: true }
      }
      if (r.writing) return { ok: false, why: 'writing', text: '' }
      return r.moved ? MOVED : stopped(r.away ? VOICE_TEXT.otherWindow : r.outside ? VOICE_TEXT.covered(what) : r.reason)
    }
    /** Whether it is still where it was: what is under that point has its name, and nothing else has. That is one question and not a whole window. */
    const there = (thing: NamedThing, under: Inspection) => !!under.label && sameName(under.label, thing.name) && seen.things.filter((t) => sameName(t.name, thing.name)).length === 1
    const under = (thing: NamedThing) => this.deps.host.inspect({ type: 'click', at: { x: thing.x, y: thing.y }, button: 'left', count: 1 }).catch((): Inspection => ({}))
    const clickOn = async (thing: NamedThing, how?: 'double' | 'right', still = false): Promise<Pressed> => {
      const at = still ? thing : await this.whereNow(g, thing, seen.things)
      if (gone()) return ended
      if (!at) return 'still' in deed && deed.still ? { ok: false, why: 'stale', text: VOICE_TEXT.gone(thing.name) } : stopped(VOICE_TEXT.gone(thing.name))
      return act({ type: 'click', at: { x: at.x, y: at.y }, button: how === 'right' ? 'right' : 'left', count: how === 'double' ? 2 : 1 }, thing.name)
    }

    switch (deed.do) {
      case 'press': {
        const { thing, how } = deed
        // Its own name decides, and so does the name of what is really under the mouse there: never what the model called it. A click into a field does
        // nothing yet, and neither does opening a menu.
        const harmless = thing.field || how === 'right'
        const is: Inspection = harmless && !deed.still ? {} : await under(thing)
        const asked = harmless ? undefined : [thing.name, is.label ?? ''].find((name) => asksFirst(name, !!thing.dialog, is.tab))
        if (gone()) return ended
        if (asked !== undefined && !(await person.ask(asked, thing.of ? VOICE_TEXT.ask(asked, thing.of) : undefined))) return gone() ? ended : stopped(VOICE_TEXT.saidNo(asked))
        // While they thought about it anything can have moved.
        return clickOn(thing, how, !!deed.still && asked === undefined && there(thing, is))
      }

      case 'write': {
        const { thing, enter } = deed
        // On one line: a line break would be an Enter that nobody was asked about.
        const text = deed.text.replace(/\s+/g, ' ').trim()
        const looks = searches(thing)
        const no = () => (gone() ? ended : stopped(VOICE_TEXT.notWritten(thing.name)))
        if (enter && !looks && !(await person.ask(thing.name, VOICE_TEXT.askWrite(text, thing.name)))) return no()

        const clicked = await clickOn(thing, undefined, !!deed.still && there(thing, await under(thing)))
        if (!clicked.ok) return clicked
        // The program needs a moment to put its cursor there.
        await this.sleep(120, g.now.signal)
        if (gone()) return ended
        // What has the keyboard now, not what the list said: some pages open another field over the one that was clicked.
        const field = await this.deps.host.inspect({ type: 'type', text }).catch((): Inspection => ({}))
        if (gone()) return ended
        if (field.password) return stopped(VOICE_TEXT.password)
        if (field.value !== '') {
          // Words that are the person's own are never thrown away unasked. What is left of an old search is nobody's loss.
          if (deed.replace && !looks && !(await person.ask(thing.name, VOICE_TEXT.askReplace(text, thing.name)))) return no()
          const r = await act({ type: 'key', keys: deed.replace || looks ? 'ctrl+a' : 'ctrl+end' }, thing.name)
          if (!r.ok) return r
        }
        // Only to take away what is in it.
        if (!text) return field.value === '' ? clicked : act({ type: 'key', keys: 'delete' }, thing.name)
        const typed = await act({ type: 'type', text }, thing.name)
        if (!typed.ok || !enter) return typed
        await this.sleep(60, g.now.signal)
        const entered = await act({ type: 'key', keys: 'enter' }, thing.name)
        // Not tried again from the start: it would be written twice.
        return !entered.ok && (entered.why === 'writing' || (entered === MOVED && person.by)) ? stopped(VOICE_TEXT.noEnter) : entered
      }

      case 'scroll':
        return act({ type: 'scroll', at: { x: deed.at.x, y: deed.at.y }, dx: 0, dy: deed.down ? SCROLL : -SCROLL }, 'the middle of the window')

      case 'keys':
        if (deed.asks && !(await person.ask(deed.name))) return gone() ? ended : stopped(VOICE_TEXT.saidNo(deed.name))
        return act({ type: 'key', keys: deed.keys, ...(deed.times ? { times: deed.times } : {}) }, deed.name)

      case 'device': {
        if (g.scope.kind !== 'screen') return stopped(VOICE_TEXT.notDevice)
        const facts = await this.deps.host.device(deed.ask).catch(() => null)
        if (this.grant !== g) return ended
        if (!facts) return { ok: false, why: 'missing', text: VOICE_TEXT.notDevice, told: `${VOICE_TEXT.notDevice} Go the way through the programs and the settings of this computer instead.` }
        g.lastAt = this.now()
        g.actions++
        return { ok: true, facts }
      }

      case 'window': {
        const { how, program = '' } = deed
        if (g.scope.kind !== 'screen') return stopped(VOICE_TEXT.notArranged(''))
        const r = await this.deps.host.arrange(how, program).catch((err: unknown) => ({ ok: false as const, reason: err instanceof Error ? err.message : String(err) }))
        if (this.grant !== g) return ended
        if (!r.ok) return { ok: false, why: 'missing', text: VOICE_TEXT.notArranged(program), told: r.reason }
        g.lastAt = this.now()
        g.actions++
        return { ok: true, what: r.app, ...(r.same ? { same: true as const } : {}) }
      }

      case 'open': {
        if (g.scope.kind !== 'screen') return stopped(VOICE_TEXT.notOpened('site' in deed ? deed.site : deed.program))
        const { host } = this.deps
        const wrong = (err: unknown) => ({ ok: false as const, reason: err instanceof Error ? err.message : String(err) })
        let name: string
        let open: () => Promise<OpenResult>
        if ('site' in deed) {
          const url = siteOf(deed.site)
          if (!url) return { ok: false, why: 'missing', text: VOICE_TEXT.notOpened(deed.site), told: `“${deed.site}” is not an address.` }
          name = url.hostname.replace(/^www\./, '')
          open = () => host.openAddress(url.toString())
        } else {
          const program = await host.program(deed.program, deed.other, deed.of).catch((err: unknown): ProgramResult => wrong(err))
          if (gone()) return ended
          if (!program.ok) return { ok: false, why: 'missing', text: VOICE_TEXT.notOpened(deed.program), told: program.near ? `${program.reason} ${WHICH}` : program.reason, ...(program.near ? { near: true as const } : {}) }
          name = program.name
          open = () => host.open(program.id)
          // Whoever has one of these open can change anything, and "Uninstall …" is in the Start menu too.
          if ((takesCommands(name) || isConsequential(name)) && !(await person.ask(name, VOICE_TEXT.askOpen(name)))) return gone() ? ended : stopped(VOICE_TEXT.saidNo(name))
          if (gone()) return ended
        }
        const opened = await open().catch((err: unknown): OpenResult => wrong(err))
        if (this.grant !== g) return ended
        if (!opened.ok) return opened.writing ? { ok: false, why: 'writing', text: '' } : opened.moved ? MOVED : stopped(VOICE_TEXT.notOpened(name))
        g.lastAt = this.now()
        g.actions++
        return { ok: true, what: name, ...(opened.there ? { there: true as const } : {}), ...(opened.same ? { same: true as const } : {}) }
      }
    }
  }

  /** Where the thing is at this moment: read again until it stands still, because many programs slide a new screen in. Null when it has gone. */
  private async whereNow(g: Grant, thing: NamedThing, before: NamedThing[]): Promise<{ x: number; y: number } | null> {
    let last = thing
    for (let i = 0; i < 12; i++) {
      const now = await this.deps.host.names(false).catch((): NamesResult => ({ ok: false, closed: false }))
      const found = now.ok ? findAgain(thing, before, now.things) : undefined
      if (!found || this.grant !== g) return null
      if (found.x === last.x && found.y === last.y) return found
      last = found
      await this.sleep(40, g.now.signal)
    }
    return last
  }

  // --- the tools -------------------------------------------------------------------------------------

  async call(sessionId: string, name: string, args: unknown): Promise<ToolResult> {
    if (!TOOLS.some((t) => t.name === name)) return fail(`There is no tool called ${name}.`)
    if (this.deps.isHelper?.(sessionId)) return fail(HELPER_REFUSAL)
    if (name === 'desktop_request_control') return this.request(sessionId, args)
    const task = this.task()
    const beside = task?.sessionId === sessionId ? task : null
    if (name === 'desktop_release_control') {
      if (!this.active(sessionId)) return ok('You did not have control.')
      const { said, remember } = (args ?? {}) as { said?: unknown; remember?: unknown }
      const things = REMEMBER.safeParse(remember)
      const kept = things.success ? ((beside ?? this.grant)?.job?.remember?.(things.data) ?? '') : ''
      const [why, words] = ['The assistant said it was done.', typeof said === 'string' ? said.slice(0, 300) : undefined]
      if (beside) this.endTask(sessionId, why, 'done', words)
      else this.stop(why, 'done', words)
      return ok(`Control ended. Thank you.${kept && ` ${kept}`}`)
    }
    if (beside) {
      const held = await this.turnOf(beside)
      if (held) return fail(held)
      if (beside.stale && AIMED.has(name)) return fail(LOOK_FIRST)
    }

    const g = this.grantFor(sessionId)
    if (typeof g === 'string') return fail(g)

    if (name === 'desktop_wait') {
      const p = parse({ seconds: z.number() }, args)
      if (!p.ok) return p.error
      const seconds = Math.min(Math.max(p.data.seconds, 0.1), DESKTOP_LIMITS.maxWaitSeconds)
      const { ms, still } = await this.ready(g, seconds * 1000)
      if (g.stop.signal.aborted) return fail('Control ended while waiting.')
      return this.grant !== g ? fail(this.gone(g)) : this.touch(g, ok(still ? `Waited ${(ms / 1000).toFixed(1)} seconds: the screen stands still.` : `Waited ${seconds} seconds.`))
    }

    if (name === 'desktop_list_windows') {
      return this.turn(g, async () => {
        try {
          const list = await this.deps.host.windows(this.deps.never())
          g.lastAt = this.now()
          if (!list.length) return ok('No window is open that you may use.')
          return ok(list.map((w) => `${w.id}: “${w.title}” (${w.app})${w.focused ? ' — in front' : ''}`).join('\n'))
        } catch (err) {
          return fail(`The windows could not be listed: ${err instanceof Error ? err.message : String(err)}`)
        }
      })
    }

    if (name === 'desktop_focus_window') {
      const p = parse({ id: z.number().int() }, args)
      if (!p.ok) return p.error
      return this.turn(g, () => this.focusWindow(g, p.data.id))
    }

    if (name === 'desktop_screenshot') return this.turn(g, () => this.picture(g))

    if (name === 'desktop_elements') {
      const p = parse({ window: z.number().int().optional() }, args)
      if (!p.ok) return p.error
      return this.turn(g, () => this.listed(g, p.data.window))
    }

    if (name === 'desktop_do') {
      const p = parse({ doing: z.string().optional(), steps: z.array(SHAPES.step).min(1).max(DESKTOP_LIMITS.maxSteps), look: z.enum(['picture', 'list', 'both', 'none']).optional() }, args)
      if (!p.ok) return p.error
      return this.turn(g, () => this.several(g, p.data.steps, p.data.look ?? 'picture', p.data.doing))
    }

    if (name === 'desktop_open') {
      const p = parse({ name: z.string().min(1).max(100).optional(), address: z.string().min(1).max(2000).optional() }, args)
      if (!p.ok) return p.error
      const { name: program, address } = p.data
      if (!!program === !!address) return fail('Give either the name of a program or an address.')
      return this.turn(g, () => (address ? this.openAddress(g, address) : this.openProgram(g, program as string)))
    }

    if (POINTER_TOOLS.has(name)) {
      return this.turn(g, async () => {
        const aimed = await this.aim(args)
        if (!('args' in aimed)) return aimed
        const action = this.toAction(name, aimed.args)
        if (!('type' in action)) return action
        return this.perform(g, action)
      })
    }

    const action = this.toAction(name, args)
    if (!('type' in action)) return action
    return this.turn(g, () => this.perform(g, action))
  }

  /** What the assistant may see now. */
  private async picture(g: Grant): Promise<ToolResult> {
    try {
      const shot = await this.deps.host.screenshot()
      // What it sees now means nothing any more if it is not its turn.
      if (this.grant !== g) return fail(this.gone(g))
      g.lastAt = this.now()
      g.stale = false
      return {
        text: `Screenshot, ${shot.width} by ${shot.height} pixels, shown at exactly this size. For anything desktop_elements lists, give its number as id: that is exact. Otherwise give x and y in this picture’s pixels. If anything on the screen changes, take another before you click.`,
        isError: false,
        image: { mime: shot.mime, data: shot.data }
      }
    } catch (err) {
      return fail(`The screen could not be captured: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** What can be pressed in a window, numbered. */
  private async listed(g: Grant, window?: number): Promise<ToolResult> {
    try {
      const r = await this.deps.host.elements(window)
      g.lastAt = this.now()
      if (!r.ok) return fail(r.reason)
      if (!r.elements.length) return ok(`Nothing in ${r.window} can be pressed or typed into as far as Windows can tell. Use the screenshot and x, y instead.`)
      const lines = r.elements.map((e) => `${e.id}: ${e.role}${e.name ? ` “${e.name}”` : ''} at ${e.x},${e.y}`)
      return ok(
        [
          `${r.window}, positions in the screenshot's ${r.width} by ${r.height} pixels. Give the number as id to desktop_click and the others.`,
          ...lines,
          ...(r.truncated ? [`(More than ${r.elements.length} things; scroll or ask for another window to see the rest.)`] : [])
        ].join('\n')
      )
    } catch (err) {
      return fail(`The window could not be read: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * Several steps in one call, each held to the same rules as a call of its own, and then a look at the screen. This is what makes a long task
   * bearable: the slow part is not the clicking but the assistant's answer between two clicks.
   */
  private async several(g: Grant, steps: z.infer<typeof SHAPES.step>[], look: 'picture' | 'list' | 'both' | 'none', doing?: string): Promise<ToolResult> {
    if (doing) this.doing(g.sessionId, doing)
    const began = this.now()
    const report: string[] = []
    // A number stands for a place in the last list. They are all looked up now: what a step opens has places of its own.
    const places = new Map<number, ResolveResult>()
    for (const id of new Set(steps.flatMap((s) => (s.id === undefined ? [] : [s.id])))) {
      places.set(id, await this.deps.host.resolve(id).catch((err: unknown): ResolveResult => ({ ok: false, reason: err instanceof Error ? err.message : String(err) })))
    }
    let failed = false
    /** The last thing was a wait, so there is nothing more to wait for. */
    let waited = false
    for (const [i, s] of steps.entries()) {
      const nth = `${i + 1}. `
      const rest = steps.length - i
      if (this.now() - began > DESKTOP_LIMITS.maxStepsMs) {
        report.push(`The time for one call is up, so the last ${rest === 1 ? 'step was' : `${rest} steps were`} not done. Look at the screen and go on with a new call.`)
        break
      }
      waited = s.do === 'wait'
      if (!waited && steps[i + 1]?.do === 'wait') await this.deps.host.mark?.().catch(() => undefined)
      const r = await this.oneStep(g, s, places)
      if (this.grant !== g) return fail([...report, nth + r.text, this.gone(g)].join('\n'))
      report.push(nth + r.text)
      if (r.isError) {
        failed = true
        if (rest > 1) report.push(`The ${rest === 2 ? 'step' : `${rest - 1} steps`} after it ${rest === 2 ? 'was' : 'were'} not done.`)
        break
      }
    }
    if (look === 'none') return { text: report.join('\n'), isError: failed }
    // The program needs a moment to show what the last step did.
    if (!waited) await this.sleep(350, g.now.signal)
    if (this.grant !== g) return fail([...report, this.gone(g)].join('\n'))
    const shot = await this.picture(g)
    const list = look === 'picture' || shot.isError ? null : await this.listed(g)
    const text = [...report, shot.isError ? shot.text : `\nThe screen now is ${look === 'list' ? 'read below' : 'in the picture'}. Positions are in its pixels.`, ...(list ? [list.text] : [])].join('\n')
    return { text, isError: failed, ...(shot.image && look !== 'list' ? { image: shot.image } : {}) }
  }

  private async oneStep(g: Grant, s: z.infer<typeof SHAPES.step>, places: Map<number, ResolveResult>): Promise<ToolResult> {
    if (s.do === 'wait') {
      const seconds = Math.min(Math.max(s.seconds ?? 1, 0.1), DESKTOP_LIMITS.maxWaitSeconds)
      const { ms, still } = await this.ready(g, seconds * 1000)
      return this.touch(g, ok(still ? `Waited ${(ms / 1000).toFixed(1)} seconds: the screen stands still.` : `Waited ${seconds} seconds.`))
    }
    let tool: string
    let args: Record<string, unknown> = {}
    if (s.do === 'type' || s.do === 'key') {
      tool = `desktop_${s.do}`
      args = s.do === 'type' ? { text: s.text } : { keys: s.keys }
    } else if (s.do === 'drag') {
      tool = 'desktop_drag'
      args = { from_x: s.x, from_y: s.y, to_x: s.to_x, to_y: s.to_y }
    } else {
      let at: ResolveResult
      if (s.name !== undefined) at = await this.byName(g, s.name)
      else if (s.id !== undefined) at = places.get(s.id) ?? { ok: false, reason: 'That number is not on the list.' }
      else if (s.x !== undefined && s.y !== undefined) at = { ok: true, at: { x: s.x, y: s.y } }
      else at = { ok: false, reason: 'Give a name, an id from desktop_elements, or both x and y.' }
      if (this.grant !== g) return fail(this.gone(g))
      if (!at.ok) return fail(at.reason)
      tool = s.do === 'scroll' ? 'desktop_scroll' : s.do === 'move' ? 'desktop_move' : s.do === 'double_click' ? 'desktop_double_click' : 'desktop_click'
      args = { ...at.at, ...(s.do === 'right_click' ? { button: 'right' } : {}), ...(s.do === 'scroll' ? { direction: s.direction ?? 'down', amount: s.amount } : {}) }
    }
    const action = this.toAction(tool, args)
    if (!('type' in action)) return action
    const r = await this.did(g, action)
    const what = s.name !== undefined && s.do !== 'type' && s.do !== 'key' ? ` (“${s.name.slice(0, 60)}”)` : ''
    return r.ok ? ok(`${r.text}${what}`) : fail(r.text + what)
  }

  /** Waits until the screen stands still, and no longer than this. Where nobody can tell, and for a second or less, all of it is waited. */
  private async ready(g: Grant, mostMs: number, after: 'wait' | 'program' | 'page' = 'wait'): Promise<{ ms: number; still: boolean }> {
    const r = await this.stands(g, mostMs)
    if (mostMs > SHORT_MS) this.deps.times?.({ kind: 'wait', after, most: mostMs, took: r.ms, still: r.still })
    return r
  }

  private async stands(g: Grant, mostMs: number): Promise<{ ms: number; still: boolean }> {
    const began = this.now()
    const { signal } = g.now
    if (mostMs > SHORT_MS && this.deps.host.settle && !signal.aborted) {
      let stop = () => {}
      const over = new Promise<null>((resolve) => {
        stop = () => resolve(null)
        signal.addEventListener('abort', stop, { once: true })
      })
      const r = await Promise.race([this.deps.host.settle(mostMs).catch(() => null), over])
      signal.removeEventListener('abort', stop)
      if (r) return r
    }
    const left = mostMs - (this.now() - began)
    if (left > 0) await this.sleep(left, signal)
    return { ms: this.now() - began, still: false }
  }

  /** Where the thing with this name is. A screen that has just been opened gets the time to show it. */
  private async byName(g: Grant, name: string): Promise<ResolveResult> {
    const until = this.now() + 3_000
    for (;;) {
      let r: FindResult
      try {
        r = await this.deps.host.find(name)
      } catch (err) {
        r = { ok: false, reason: `The window could not be read: ${err instanceof Error ? err.message : String(err)}` }
      }
      if (r.ok || !r.missing || this.grant !== g || this.now() >= until) return r
      await this.sleep(250, g.now.signal)
    }
  }

  /** Starts a program and shows what came. Only with the whole screen: anywhere else its window would be out of bounds. */
  private async openProgram(g: Grant, name: string): Promise<ToolResult> {
    if (g.scope.kind !== 'screen') return fail(`You were given ${describeScope(g.scope)}, so no other program can be opened. If the task needs one, tell the user.`)
    const held = await this.mayAct(g)
    if (held) return fail(held)
    const program = await this.deps.host.program(name).catch((err: unknown): ProgramResult => ({ ok: false, reason: err instanceof Error ? err.message : String(err) }))
    if (this.grant !== g) return fail(this.gone(g))
    if (!program.ok) return fail(program.reason)
    // "Uninstall …" is in the Start menu too, and so are the windows that take commands.
    const commands = takesCommands(program.name)
    if (commands || isConsequential(program.name)) {
      const yes = await this.consent(g, { title: `Let the assistant open “${program.name.slice(0, 80)}”`, detail: commands ? 'It takes commands, and those can change anything on this computer.' : 'Its name says that it changes something on this computer that may not be easy to take back.' }, program.name, `Open “${program.name.slice(0, 60)}”?`)
      if (this.grant !== g) return fail(this.gone(g))
      if (!yes) {
        this.record(g, `Open “${program.name}” (not allowed)`, false)
        return fail(`Refused: the user did not allow opening “${program.name}”. Do not try it again.`)
      }
    }
    if (g.job && g.job.doing !== `Opening ${program.name}`) this.doing(g.sessionId, `Opening ${program.name}`)
    await this.deps.host.mark?.().catch(() => undefined)
    const opened = await this.deps.host.open(program.id).catch((err: unknown): OpenResult => ({ ok: false, reason: err instanceof Error ? err.message : String(err) }))
    if (this.grant !== g) return fail(this.gone(g))
    g.lastAt = this.now()
    g.actions++
    this.record(g, `Open “${program.name}”`, opened.ok)
    void this.showBar(g).catch(() => undefined)
    if (!opened.ok) return fail(opened.reason)
    const { still } = this.deps.host.settle ? await this.ready(g, OPENS_MS, 'program') : await this.ready(g, 500)
    if (this.grant !== g) return fail(this.gone(g))
    const shot = await this.picture(g)
    return { ...shot, text: `“${program.name}” is open: window ${opened.window}, “${opened.title}” (${opened.app}).${still ? '' : ' It may still be loading.'}\n${shot.text}` }
  }

  /** Opens an address in the person's own browser, where they are signed in. */
  private async openAddress(g: Grant, address: string): Promise<ToolResult> {
    if (g.scope.kind !== 'screen') return fail(`You were given ${describeScope(g.scope)}, so nothing else can be opened. If the task needs it, tell the user.`)
    const url = parseUrl(address.trim())
    // A name and a password in an address are no part of where it leads.
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return fail('That is not a full address, such as https://mail.google.com.')
    const held = await this.mayAct(g)
    if (held) return fail(held)
    const site = url.hostname.replace(/^www\./, '')
    if (g.job && g.job.doing !== `Opening ${site}`) this.doing(g.sessionId, `Opening ${site}`)
    await this.deps.host.mark?.().catch(() => undefined)
    const opened = await this.deps.host.openAddress(url.toString()).catch((err: unknown): OpenResult => ({ ok: false, reason: err instanceof Error ? err.message : String(err) }))
    if (this.grant !== g) return fail(this.gone(g))
    g.lastAt = this.now()
    g.actions++
    this.record(g, `Open ${site} in the browser`, opened.ok)
    void this.showBar(g).catch(() => undefined)
    if (!opened.ok) return fail(opened.reason)
    const { still } = this.deps.host.settle ? await this.ready(g, OPENS_MS, 'page') : await this.ready(g, 1_200, 'page')
    if (this.grant !== g) return fail(this.gone(g))
    const shot = await this.picture(g)
    return { ...shot, text: `${site} is ${still ? 'open' : 'opening'} in window ${opened.window}, “${opened.title}” (${opened.app}).${still ? '' : ' It may still be loading.'}\n${shot.text}` }
  }

  /** Turns an element number into the point it is at now, so everything after treats it like any other point and checks it the same way. */
  private async aim(args: unknown): Promise<{ args: Record<string, unknown> } | ToolResult> {
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
    if (a['id'] === undefined || a['id'] === null) {
      if (a['x'] === undefined || a['y'] === undefined) return fail('Give an element number as id (from desktop_elements), or both x and y.')
      return { args: a }
    }
    if (typeof a['id'] !== 'number' || !Number.isInteger(a['id'])) return fail('Invalid arguments: id must be a whole number from desktop_elements.')
    let r: ResolveResult
    try {
      r = await this.deps.host.resolve(a['id'])
    } catch (err) {
      return fail(`The element could not be found: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (!r.ok) return fail(r.reason)
    return { args: { ...a, x: r.at.x, y: r.at.y } }
  }

  private async request(sessionId: string, args: unknown): Promise<ToolResult> {
    const p = parse(SHAPES.request, args)
    if (!p.ok) return p.error
    if (!this.deps.enabled()) return fail('Desktop control is switched off. The user can switch it on in Settings, Desktop control. Do not try to work around this; tell them what you needed it for.')
    if (this.of(sessionId)) return ok('You already have control. Take a screenshot to see the screen.')
    // The person's own bar only waits for their next words. They have asked for this in a chat, so it makes room.
    if (!this.parked && this.grant?.person?.rests?.()) this.stop('An assistant asks for the computer.')
    const taken = this.taken()
    if (taken) return fail(taken)
    if (this.refused.has(sessionId)) return fail('The user said no earlier in this chat. Do not ask again unless they ask you to use the screen.')
    const unsupported = await this.deps.host.unsupported()
    if (unsupported) return fail(unsupported)

    // The program or window it asked to be limited to has to be there now.
    let scope: DesktopScope = { kind: 'screen' }
    if (p.data.app || p.data.window) {
      let windows: WindowInfo[]
      try {
        windows = await this.deps.host.windows(this.deps.never())
      } catch (err) {
        return fail(`The open windows could not be read: ${err instanceof Error ? err.message : String(err)}`)
      }
      const chosen = chooseScope(p.data, windows)
      if (!chosen.ok) return fail(chosen.reason)
      scope = chosen.scope
    }
    const never = this.deps.never()

    // Looked at again: something else can have started while the windows were read.
    const since = this.taken()
    if (since) return fail(since)
    this.asking = sessionId
    let minutes: number | null = null
    try {
      minutes = await this.deps.askDuration(sessionId, {
        slider: DESKTOP_SLIDER,
        title: scope.kind === 'screen' ? 'Let the assistant control this computer' : `Let the assistant use ${scope.kind === 'window' ? `“${scope.title.slice(0, 60)}”` : scope.kind === 'app' ? scope.app : scope.name}`,
        detail: [
          `Why: ${p.data.reason}`,
          '',
          scope.kind === 'screen'
            ? 'While this is on, the assistant can see everything on your main screen and click and type anywhere you can. What it sees goes to your AI vendor. Close anything private first, or say no and ask it to work in one window.'
            : `While this is on, the assistant can see and use ${describeScope(scope)}, and nothing else: the rest of the screen is hidden from it and refused to it. What it sees goes to your AI vendor.`,
          ...(never.length ? [`Hidden and never touched, whatever it asks: ${never.join(', ')}.`] : []),
          'It asks you again before it presses a button such as Send, Buy, Delete or Allow, and it does not type into password fields. If you move the mouse, it pauses.',
          'A bar stays on screen with a Stop button, and Ctrl+Alt+Esc stops it at once. Celeste’s own windows are off limits to it. Putting a project folder back to a checkpoint cannot undo a click.'
        ].join('\n')
      })
    } finally {
      this.asking = null
    }
    if (minutes === null) {
      this.refused.add(sessionId)
      return fail('The user said no. Do not ask again unless they ask you to use the screen. Tell them what you would have done, or do it another way.')
    }

    const g = await this.begin(sessionId, p.data.reason, scope, minutes)
    if (typeof g === 'string') return fail(`Control could not start: ${g}`)
    return ok(
      [
        `The user said yes. You have control until ${this.clock(g.until)}, or until they stop it. You may use ${describeScope(scope)}.`,
        'Start with desktop_screenshot, then desktop_elements to get numbers for the buttons, links and fields; click by id when the thing is listed (exact), and by x and y in the screenshot’s pixels when it is not. Take a new screenshot after anything changes and list again; do not guess what happened.',
        'Rules: never type a password, a key or any secret; if something asks for one, stop and ask the user to type it. Celeste’s own windows cannot be clicked or typed into, and you cannot type into a password field. Before you press a button called Send, Buy, Delete, Allow or the like, the user is asked. If the user moves the mouse, you wait until they say to continue. If a call is refused, read why and do not try to get round it. If the user presses Stop, every call is refused: stop and say what you did.',
        'Prefer desktop_do for anything of more than one step: it does up to ' + DESKTOP_LIMITS.maxSteps + ' in one call and shows you the screen afterwards, so it is many times faster than a call for each.',
        'Do not repeat an action that did not work more than twice. Call desktop_release_control as soon as you are done.'
      ].join('\n')
    )
  }

  /** Why nobody else can have the computer now, as an assistant is told, or null. */
  private taken(): string | null {
    if (this.grant?.person && !this.parked) return 'The user is controlling a window on this computer themself right now. Try again later.'
    if (this.grant) return 'Another chat is using the computer’s screen right now. Try again later.'
    return this.asking ? 'The user is already being asked. Wait for their answer.' : null
  }

  /** Control begins, with the bar that shows it. Resolves with why it could not. */
  private begin(sessionId: string, reason: string, scope: DesktopScope, minutes: number, by: { person?: Person; job?: Job } = {}): Promise<Grant | string> {
    return this.takes(sessionId, reason, scope, this.now() + minutes * 60_000, by)
  }

  private made(sessionId: string, reason: string, scope: DesktopScope, until: number, by: { person?: Person; job?: Job }): Grant {
    const now = this.now()
    return {
      id: `dc-${crypto.randomUUID()}`,
      sessionId,
      reason,
      startedAt: now,
      until,
      lastAt: now,
      actions: 0,
      lines: [],
      scope,
      ...(by.person ? { person: by.person } : {}),
      ...(by.job ? { job: { ...by.job, doing: VOICE_TEXT.jobStarts } } : {}),
      paused: null,
      wake: [],
      stop: new AbortController(),
      now: new AbortController(),
      queue: Promise.resolve(),
      timer: undefined as unknown as ReturnType<typeof setTimeout>
    }
  }

  private async takes(sessionId: string, reason: string, scope: DesktopScope, until: number, by: { person?: Person; job?: Job }): Promise<Grant | string> {
    const g = this.made(sessionId, reason, scope, until, by)
    this.grant = g
    this.arm(g)
    this.deps.record(sessionId, { type: 'desktop.started', grantId: g.id, reason, until: g.until })
    try {
      await this.showBar(g)
    } catch (err) {
      // Control is never on without the bar that shows it.
      this.stop('The control bar could not be shown.', 'over')
      return err instanceof Error ? err.message : String(err)
    }
    return g
  }

  /** The grant a call may use, or the message that says why there is none. */
  private grantFor(sessionId: string): Grant | string {
    const g = this.grant
    if (!g || g.sessionId !== sessionId) {
      if (!this.deps.enabled()) return 'Desktop control is switched off. The user can switch it on in Settings, Desktop control.'
      return 'You do not have control of the screen. Call desktop_request_control first, and say why you need it.'
    }
    const now = this.now()
    if (now >= g.until) {
      this.stop('The time ran out.', 'over')
      return 'Control ended because the time ran out. If the task is not finished, ask again with desktop_request_control.'
    }
    // A person who writes in the field does something too: their own control counts that itself.
    const idle = g.job ? DESKTOP_LIMITS.jobIdleMs : DESKTOP_LIMITS.idleMs
    // Beside the person it may work on something else for as long as that takes.
    if (!g.person && !this.parked && now - g.lastAt >= idle) {
      this.stop('Nothing was done for a while.', 'limit')
      return `Control ended because nothing was done for ${g.job ? 'fifteen' : 'five'} minutes. If the task is not finished, ask again with desktop_request_control.`
    }
    if (!this.deps.enabled()) {
      this.stop('Desktop control was switched off.', 'person')
      return 'Desktop control was switched off in Settings, so control ended.'
    }
    return g
  }

  private toAction(name: string, args: unknown): DesktopAction | ToolResult {
    switch (name) {
      case 'desktop_move': {
        const p = parse(SHAPES.at, args)
        return p.ok ? { type: 'move', at: { x: p.data.x, y: p.data.y } } : p.error
      }
      case 'desktop_click': {
        const p = parse({ ...SHAPES.at, button: SHAPES.button }, args)
        return p.ok ? { type: 'click', at: { x: p.data.x, y: p.data.y }, button: p.data.button ?? 'left', count: 1 } : p.error
      }
      case 'desktop_double_click': {
        const p = parse(SHAPES.at, args)
        return p.ok ? { type: 'click', at: { x: p.data.x, y: p.data.y }, button: 'left', count: 2 } : p.error
      }
      case 'desktop_drag': {
        const p = parse({ from_x: z.number(), from_y: z.number(), to_x: z.number(), to_y: z.number() }, args)
        return p.ok ? { type: 'drag', from: { x: p.data.from_x, y: p.data.from_y }, to: { x: p.data.to_x, y: p.data.to_y } } : p.error
      }
      case 'desktop_scroll': {
        const p = parse({ ...SHAPES.at, direction: z.enum(['up', 'down', 'left', 'right']), amount: z.number().int().min(1).max(20).optional() }, args)
        if (!p.ok) return p.error
        const n = p.data.amount ?? 3
        const dy = p.data.direction === 'down' ? n : p.data.direction === 'up' ? -n : 0
        const dx = p.data.direction === 'right' ? n : p.data.direction === 'left' ? -n : 0
        return { type: 'scroll', at: { x: p.data.x, y: p.data.y }, dx, dy }
      }
      case 'desktop_type': {
        const p = parse({ text: z.string().min(1) }, args)
        if (!p.ok) return p.error
        if (p.data.text.length > DESKTOP_LIMITS.maxTextLength) return fail(`That is ${p.data.text.length} characters; the most at once is ${DESKTOP_LIMITS.maxTextLength}. Type it in parts.`)
        return { type: 'type', text: p.data.text }
      }
      case 'desktop_key': {
        const p = parse({ keys: z.string().min(1) }, args)
        if (!p.ok) return p.error
        const keys = parseKeys(p.data.keys)
        if (!keys.ok) return fail(keys.reason)
        const blocked = blockedKeys(keys)
        if (blocked) return fail(`Refused: ${blocked}`)
        return { type: 'key', keys: p.data.keys.trim() }
      }
      default:
        return fail(`There is no tool called ${name}.`)
    }
  }

  /** What must be so before anything is done: there are actions left, it is not too fast, and nothing waits for the person. Gives why it may not go on, or null. */
  private async mayAct(g: Grant): Promise<string | null> {
    if (this.grant !== g) return this.gone(g)
    const most = g.job ? DESKTOP_LIMITS.jobMaxActions : DESKTOP_LIMITS.maxActions
    if (g.actions >= most) {
      this.stop(`It reached the limit of ${most} actions.`, 'limit')
      return `Control ended: the most actions in one go is ${most}. If the task is not finished, ask again.`
    }
    // Not too fast: wait out the gap instead of refusing, so a loop is slowed and a careful agent is not troubled. What a person asks for has its own
    // limits (so many presses for one sentence, and each waits for the screen), and nobody should wait a quarter of a second for their first click.
    const gap = g.person ? 0 : g.lastAt + DESKTOP_LIMITS.minGapMs - this.now()
    if (gap > 0) await this.sleep(gap, g.now.signal)
    if (this.grant !== g) return this.gone(g)
    return this.waitForPerson(g)
  }

  private async perform(g: Grant, action: DesktopAction): Promise<ToolResult> {
    const r = await this.did(g, action)
    return r.ok ? ok(`${r.text}. Take a screenshot to see what happened.`) : fail(r.text)
  }

  /** Does one thing for an assistant, after everything that has to be so and to be asked. */
  private async did(g: Grant, action: DesktopAction): Promise<{ ok: boolean; text: string }> {
    const fail = (text: string) => ({ ok: false, text })
    const text = describeAction(action)
    const held = await this.mayAct(g)
    if (held) return fail(held)
    if (g.stale) return fail(LOOK_FIRST)

    // What is under the action decides whether it needs a second yes, or is not allowed at all.
    if (action.type === 'type' || action.type === 'click' || (action.type === 'key' && pressesFocused(action.keys))) {
      let info: Inspection = {}
      try {
        info = await this.deps.host.inspect(action)
      } catch {
        // Not knowing is not a reason to refuse: the instructions and the card already say never to type a secret.
      }
      if (this.grant !== g) return fail(this.gone(g))
      if (action.type === 'type' && info.password) {
        // What it tried to type is a secret it should not have had: it is neither shown nor kept.
        this.record(g, 'Type into a password field', false)
        void this.showBar(g).catch(() => undefined)
        return fail('Refused: this looks like a password field. Never type a password or any secret. Ask the user to type it themselves, then carry on.')
      }
      if (info.label && isConsequential(info.label, info.tab) && (action.type !== 'click' || action.button === 'left')) {
        const label = info.label.length > 80 ? `${info.label.slice(0, 80)}…` : info.label
        g.paused = PAUSED_APPROVAL
        // The bar of a big task waits for the question itself.
        if (!g.job) void this.showBar(g).catch(() => undefined)
        let yes = false
        try {
          yes = await this.consent(
            g,
            {
              title: `Let the assistant press “${label}”`,
              detail: `It wants to ${text.charAt(0).toLowerCase()}${text.slice(1)}, on “${info.label.slice(0, 200)}”. Pressing a button like this can send, buy, delete or change something that cannot be taken back. Check what is on your screen first.`
            },
            label
          )
        } finally {
          if (this.grant === g) {
            g.paused = null
            if (g.job) g.job.question = null
          }
        }
        if (this.grant !== g) return fail(this.gone(g))
        if (!yes) {
          this.record(g, `${text} (“${label}”, not allowed)`, false)
          void this.showBar(g).catch(() => undefined)
          return fail(`Refused: the user did not allow pressing “${label}”. Do not try it again; tell them what you wanted to do, or do it another way.`)
        }
      }
    }

    let result: DesktopResult = { ok: false, reason: 'Nothing was done.' }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        result = await this.acts(action)
        // They write on the bar. What the assistant wanted to do is done after that.
        while (!result.ok && result.writing && this.grant === g) {
          await this.sleep(200, g.now.signal)
          if (this.grant === g) result = await this.acts(action)
        }
      } catch (err) {
        result = { ok: false, reason: err instanceof Error ? err.message : String(err) }
      }
      // Control may have been stopped while the action ran.
      if (this.grant !== g) return fail(this.gone(g))
      if (result.ok || !result.moved) break
      // The person moved the mouse: wait until they press Continue, then try the same action again from where the mouse is now.
      g.paused = PAUSED_MOUSE
      this.record(g, 'You moved the mouse: paused', true, true)
      void this.showBar(g).catch(() => undefined)
      const held = await this.waitForPerson(g)
      if (held) return fail(held)
    }
    g.lastAt = this.now()
    if (result.ok) g.actions++
    this.record(g, text, result.ok)
    void this.showBar(g).catch(() => undefined)
    return result.ok ? { ok: true, text: `Done: ${text}` } : fail(`Refused: ${result.reason}`)
  }

  /**
   * Waits while the person has something to do first: Continue after moving the mouse, or an answer to a question in Celeste. Gives a
   * message to hand back when it is still waiting after a minute, so a call does not hang for ever, or null when it may go on.
   */
  private async waitForPerson(g: Grant): Promise<string | null> {
    const deadline = this.now() + 60_000
    while (this.grant === g) {
      const pending = this.deps.pendingApprovals(g.sessionId) > 0
      // A question in Celeste holds control until it is answered. Continue after a mouse move is the person's own button.
      if (pending && !g.paused) {
        g.paused = PAUSED_APPROVAL
        if (g.job) g.job.question = this.deps.question?.(g.sessionId) ?? null
        void this.showBar(g).catch(() => undefined)
      } else if (!pending && g.paused === PAUSED_APPROVAL) {
        g.paused = null
        if (g.job) g.job.question = null
        void this.showBar(g).catch(() => undefined)
      }
      if (!g.paused) return null
      if (this.now() >= deadline) {
        const mouse = g.paused === PAUSED_MOUSE
        if (!mouse) {
          g.paused = null
          void this.showBar(g).catch(() => undefined)
        }
        return mouse ? 'Control is paused: the user moved the mouse and has not pressed Continue yet. Ask them to, then try again.' : 'Control is waiting for the user to answer a question in Celeste. Try again in a moment.'
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          g.stop.signal.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, 400)
        timer.unref?.()
        g.wake.push(done)
        g.stop.signal.addEventListener('abort', done, { once: true })
      })
    }
    return this.gone(g)
  }

  private async focusWindow(g: Grant, id: number): Promise<ToolResult> {
    if (this.grant !== g) return fail(this.gone(g))
    const gap = g.lastAt + DESKTOP_LIMITS.minGapMs - this.now()
    if (gap > 0) await this.sleep(gap, g.now.signal)
    if (this.grant !== g) return fail(this.gone(g))
    const held = await this.waitForPerson(g)
    if (held) return fail(held)
    let r: Awaited<ReturnType<DesktopHost['focus']>>
    try {
      r = await this.deps.host.focus(id)
    } catch (err) {
      r = { ok: false, reason: err instanceof Error ? err.message : String(err) }
    }
    if (this.grant !== g) return fail(this.gone(g))
    g.lastAt = this.now()
    const text = r.ok ? `Bring “${r.title.slice(0, 50)}” to the front` : 'Bring a window to the front'
    if (r.ok) g.actions++
    this.record(g, text, r.ok)
    void this.showBar(g).catch(() => undefined)
    return r.ok ? ok(`Done: ${text}. Take a screenshot to see it.`) : fail(`Refused: ${r.reason}`)
  }

  private touch(g: Grant, result: ToolResult): ToolResult {
    g.lastAt = this.now()
    return result
  }

  /** One thing at a time. What waits its turn is dropped if control ends first. */
  private serial<T>(g: Grant, ended: T, run: () => Promise<T>): Promise<T> {
    const next = g.queue.then(() => (g.stop.signal.aborted ? ended : run()))
    g.queue = next.catch(() => undefined)
    return next
  }

  private turn(g: Grant, run: () => Promise<ToolResult>): Promise<ToolResult> {
    return this.serial(g, fail('Control has ended.'), () => (this.grant === g ? run() : Promise.resolve(fail(this.gone(g)))))
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve()
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal.addEventListener('abort', done)
    })
  }
}
