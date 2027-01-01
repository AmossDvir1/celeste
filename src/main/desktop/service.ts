import { app, BrowserWindow, globalShortcut, powerMonitor, screen, shell, type Display } from 'electron'
import { z } from 'zod'
import {
  blockedKeys,
  DESKTOP_HOTKEY,
  DESKTOP_LIMITS,
  describeScope,
  inScope,
  neverMatches,
  parseKeys,
  PAUSED_MOUSE,
  pointsOf,
  pressesFocused,
  takesCommands,
  refuseForCeleste,
  type DesktopAction,
  type DesktopBarState,
  type DesktopResult,
  type DesktopScope,
  type DesktopShot,
  type ElementInfo,
  type ElementsResult,
  type FindResult,
  type Inspection,
  type NamedThing,
  type NamesResult,
  type OpenResult,
  type Point,
  type ProgramResult,
  type Rect,
  type ResolveResult,
  type WindowInfo,
  WINDOW_HOW,
  type WindowHow
} from '@shared/desktop'
import { isOfSite } from '@shared/names'
import { freePoint, fullNames, inCountingOrder, matchName, VOICE_TEXT, withOwners, withoutDoubles } from '@shared/voice'
import { ControlBar } from './bar'
import { createWindowsDriver, sleep, type InputDriver } from './driver'
import { toScreen, type ShotGeometry } from './geometry'
import { Programs } from './programs'
import { GLANCE, settle } from './settle'
import { DEVICE_PAGES, type DeviceAsk, type DeviceFacts } from '@shared/voice-device'
import { deviceFacts, SETTINGS_PAGES, windowsDevice } from './device'
import { capture, displayOf, type Redaction } from './screen'
import { Ear } from '../voice/ear'
import { VoiceBar } from './voice-bar'
import { WatchService } from './watch'
import { createWindowsApi, type UiElement, type WinRecord, type WindowsApi } from './windows'

/*
 * The real computer, for Core's desktop tools (see src/core/desktop/control.ts). Core decides whether the assistant may act, and for how
 * long. This side does the acting, and refuses on its own account whatever would touch Celeste's own windows, so that holds even if
 * something upstream were wrong. It also shows the control bar and listens for the stop key.
 */

const point = z.object({ x: z.number().finite(), y: z.number().finite() })
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), at: point }),
  z.object({ type: z.literal('click'), at: point, button: z.enum(['left', 'right', 'middle']), count: z.union([z.literal(1), z.literal(2)]) }),
  z.object({ type: z.literal('drag'), from: point, to: point }),
  z.object({ type: z.literal('scroll'), at: point, dx: z.number().int().min(-20).max(20), dy: z.number().int().min(-20).max(20) }),
  z.object({ type: z.literal('type'), text: z.string().min(1).max(2000) }),
  z.object({ type: z.literal('key'), keys: z.string().min(1).max(60), times: z.number().int().min(1).max(60).optional() })
])
const scopeShape = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('screen') }),
  z.object({ kind: z.literal('app'), app: z.string().min(1).max(100) }),
  z.object({ kind: z.literal('window'), id: z.number().int(), title: z.string().max(500), app: z.string().max(100) }),
  z.object({ kind: z.literal('phone'), name: z.string().max(100) })
])
const words = z.string().max(600)
const steps = z.array(words).max(100)
const voiceState = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ready') }),
  z.object({ kind: z.literal('paused'), text: words, heard: words.optional(), go: z.enum(['continue', 'show']).optional() }),
  z.object({ kind: z.literal('listening'), heard: words.optional() }),
  z.object({ kind: z.literal('working'), heard: words, done: steps }),
  z.object({ kind: z.literal('asking'), heard: words, label: words, question: words.optional(), options: z.array(z.string().max(120)).max(12).optional(), chat: z.string().max(100).optional(), says: z.enum(['now', 'last']).optional() }),
  z.object({ kind: z.literal('done'), heard: words, done: steps, said: words.optional(), chat: z.string().max(100).optional() }),
  z.object({ kind: z.literal('note'), text: words, done: steps, again: words.optional(), chat: z.string().max(100).optional() }),
  z.object({ kind: z.literal('problem'), text: words })
])
const barState = z.object({
  sessionId: z.string(),
  until: z.number(),
  lines: z.array(z.string().max(300)).max(10),
  scope: scopeShape,
  never: z.array(z.string().max(100)).max(50),
  paused: z.string().max(300).nullable(),
  voice: voiceState.optional(),
  job: voiceState.optional(),
  task: z.object({ by: words, wish: words, doing: words, since: z.number(), over: z.enum(['done', 'stopped']).optional() }).optional(),
  turn: z.literal('task').optional(),
  by: z.string().max(100).optional()
})
const lastWords = z.object({ last: words, well: z.boolean().optional() })
const namesArg = z.object({ begins: z.boolean(), light: z.literal(true).optional() })
const fieldArg = z.object({ back: z.boolean(), leave: z.boolean().optional() })
const earArg = z.object({ how: z.enum(['free', 'press', 'write']), muted: z.boolean(), can: z.boolean() })
const settleArg = z.object({ mostMs: z.number().min(0).max(DESKTOP_LIMITS.maxWaitSeconds * 1000) })
const windowsArg = z.object({ never: z.array(z.string().max(100)).max(50) })
const watchArg = z.object({
  phoneId: z.string().min(1).max(40),
  offer: z.string().min(10).max(40_000).startsWith('v=0'),
  servers: z
    .array(z.object({ urls: z.array(z.string().max(300).regex(/^(stun|turns?):/)).min(1).max(8), username: z.string().max(300).optional(), credential: z.string().max(300).optional() }))
    .max(8)
})
const focusArg = z.object({ id: z.number().int() })
const elementsArg = z.object({ window: z.number().int().optional() })
const resolveArg = z.object({ id: z.number().int() })
const findArg = z.object({ name: z.string().min(1).max(200) })
const programArg = z.object({ name: z.string().min(1).max(100), other: z.literal(true).optional(), of: z.array(z.string().max(63)).min(1).max(10).optional() })
const arrangeArg = z.object({ how: z.enum(WINDOW_HOW), program: z.string().min(1).max(100).optional() })
const openArg = z.object({ id: z.string().min(1).max(1000) })
const addressArg = z.object({ url: z.string().min(1).max(2100).regex(/^https?:\/\//i) })

/** How long a program gets to show its window. */
const OPEN_MS = 20_000
/** A program that was open already may only come to the front, or not even that. */
const OPEN_AGAIN_MS = 3_000
/** The same for an address in their browser. */
const ADDRESS_MS = 12_000
const deviceArg = z.discriminatedUnion('what', [
  z.object({ what: z.enum(['battery', 'storage', 'time']) }),
  z.object({ what: z.literal('volume'), to: z.number().min(0).max(100).optional() }),
  z.object({ what: z.literal('settings'), to: z.enum(DEVICE_PAGES) })
])
/** A page of the Settings app: so long until its window is there, and so long for another page in the same window. */
const SETTINGS_MS = 4_000
const SETTINGS_AGAIN_MS = 500
/** How long a window that is there already gets to come to the front after a click in the taskbar. */
const FRONT_MS = 900
const ARRANGE_MS = 1_500
/** The name of the program, where most put it in their title. */
const lastPart = (title: string) => (title.split(/ [-–—|] /).at(-1) ?? '').trim()
const squeezed = (s: string) => s.toLowerCase().replace(/[®™©]/g, '').replace(/[^\p{L}\p{N}]/gu, '')
const isBrowser = (app: string) => /^(msedge|chrome|firefox|brave|opera|vivaldi|arc|chromium|librewolf|waterfox|zen|floorp|duckduckgo|iexplore)/i.test(app)

/** How long a list of elements stays good: after that the screen has likely changed and the assistant is asked to list again. */
const ELEMENTS_FRESH_MS = 120_000
const MAX_ELEMENTS = 200

/** Not offered to a person who names what to press: a click in the middle of a slider sets it to the middle, and a password field has no name. */
const NOT_NAMED = new Set(['slider', 'spinner', 'password field'])

/** How far the mouse may be from where the assistant left it before the person is taken to have moved it. */
const MOVED_PIXELS = 12

/** Another window that comes to the front this soon after a press was opened by that press, and not by the person. */
const OWN_DOING_MS = 1_000

const OFF = { ok: false as const, reason: 'Control is not on.' }

/** The one of a program's windows that can have the keyboard: a menu or a hint has no title. */
const named = (windows: WinRecord[]) => (windows.find((w) => w.title) ?? windows[0]) as WinRecord

export class DesktopService {
  private geometry: ShotGeometry | null = null
  /** The elements last listed, where they were on the screen then and in which window, so an id can be turned into a point later. */
  private listed: { at: number; windowId: number; frame: Rect; items: Map<number, Point> } | null = null
  private driver: InputDriver | null = null
  private api: WindowsApi | null = null
  private scope: DesktopScope = { kind: 'screen' }
  private never: string[] = []
  /** Where the mouse was when the assistant last acted, to see whether the person has moved it since. */
  private lastCursor: Point | null = null
  private readonly bar: ControlBar
  /** The person controls a window themself, in their own words (docs/plans/VOICE_CONTROL_PLAN.md): another bar, with a field, and points are the screen's own. */
  private byPerson = false
  /** The person has it too while it is an assistant's turn: then names can be read, and nothing of theirs is pressed. */
  private personThere = false
  /** The star's bar is on the screen: for the person's own requests, and for a big task that they gave to an assistant. */
  private ownBar = false
  /** The buttons of the taskbar as they were read last. Whether one is still in its place is asked before it is clicked. */
  private taskbar: { name: string; at: Point }[] = []
  private settingsWindow: number | undefined
  private readingTaskbar: ReturnType<typeof setTimeout> | undefined
  /** All of it is asked for from a phone. Whoever moves the mouse here is somebody else, and nobody writes or talks here. */
  private remote = false
  /** The mouse was moved, and it waits for Continue. That can be pressed on the phone too, so it is Core that says when it goes on. */
  private waited = false
  /** A question waits for the person. */
  private asked = false
  /** Celeste came to the front for that question, so it goes away again afterwards. */
  private cameForIt = false
  private readonly programs = new Programs()
  private readonly voiceBar: VoiceBar
  /** The microphone, the talk key and Celeste's voice, while the person's own bar is there. */
  private readonly ear: Ear
  /** The field of that bar is open: nothing is pressed, or the rest of a word would be typed into the program behind it. */
  private writing = false
  /** The window whose names were read last: it gets the keyboard back from the field. */
  private theirs = 0
  /** The press that is on its way. */
  private acting: Promise<unknown> = Promise.resolve()
  /** The computer's screen as video, for a phone the person allowed (docs/PHONE_PLAN.md 7.3). Only while the assistant has the screen. */
  private readonly watch = new WatchService({
    ready: () => (this.active && (!this.byPerson || this.remote) ? null : 'The assistant is not using the computer now.'),
    mask: () => {
      if (this.scope.kind === 'screen') return null
      try {
        const screenRect = screen.dipToScreenRect(null, screen.getPrimaryDisplay().bounds)
        // The list is front to back and the mask is bottom to top, so a window in front of an allowed one paints over it.
        const layers = [...this.windowsApi().list(true)]
          .filter((w) => w.pid !== process.pid && !w.minimized)
          .reverse()
          .map((w) => ({ x: w.bounds.x, y: w.bounds.y, width: w.bounds.width, height: w.bounds.height, show: this.allowed(w) }))
        return { screen: { x: screenRect.x, y: screenRect.y, width: screenRect.width, height: screenRect.height }, layers }
      } catch {
        return { screen: { x: 0, y: 0, width: 1, height: 1 }, layers: [] }
      }
    },
    blocked: () => {
      if (!this.never.length) return false
      try {
        return this.windowsApi()
          .list(true)
          .some((w) => w.pid !== process.pid && !w.minimized && neverMatches(this.never, w))
      } catch {
        // Windows would not say what is on the screen: show nothing.
        return true
      }
    }
  })
  private active = false
  /** Stop was pressed, or the computer locked, and Core has not taken the bar away yet: nothing is pressed or heard any more. */
  private halted = false
  /** What the screen looked like before the last thing that was done, for `settle`. */
  private before: { id: number; area: Rect | null; seen: Uint8Array | null } | null = null
  /** The person's window was in front since their command began, and when something was pressed last. */
  private wasInFront = false
  private actedAt = 0
  private readonly protectNew = (_event: unknown, win: BrowserWindow) => this.protect(win, true)

  constructor(
    private readonly core: { stop(why: string): void; extend(): void; resume(): void; voice(what: 'opened' | 'closed' | 'went' | 'write' | 'yes' | 'no' | 'talk' | 'sound' | 'pauses' | 'goesOn' | 'finish' | 'mute' | 'how' | 'deaf' | 'stopTask', value?: string | Uint8Array): void; show?(sessionId: string): void }
  ) {
    this.voiceBar = new VoiceBar({
      onStop: () => this.stopNow('You pressed Stop.'),
      onExtend: () => core.extend(),
      onOpen: () => void this.openField(),
      onClose: () => this.closeField('closed'),
      onLost: () => this.closeField('went'),
      onWrite: (text) => {
        this.closeField('closed', false)
        core.voice('write', text)
      },
      onAnswer: (yes) => {
        this.closeField('closed')
        // They moved the mouse to answer, and may have looked at another window first.
        this.lastCursor = null
        this.wasInFront = false
        core.voice(yes ? 'yes' : 'no')
      },
      onResume: () => {
        this.lastCursor = null
        core.resume()
      },
      onShow: (sessionId) => {
        this.cameForIt = this.active
        core.show?.(sessionId)
      },
      onStopTask: () => {
        this.lastCursor = null
        core.voice('stopTask')
      },
      onMic: () => this.ear.press(),
      onHow: () => core.voice('how')
    })
    this.ear = new Ear(
      {
        talk: () => core.voice('talk'),
        sound: (piece) => core.voice('sound', piece),
        pauses: () => core.voice('pauses'),
        goesOn: () => core.voice('goesOn'),
        finish: () => core.voice('finish'),
        tap: () => void this.openField(),
        mute: () => core.voice('mute'),
        deaf: () => core.voice('deaf'),
        view: (view) => void this.voiceBar.talk(view),
        level: (level) => this.voiceBar.level(level)
      },
      () => this.driverOrThrow()
    )
    this.bar = new ControlBar({
      onStop: () => this.stopNow('You pressed Stop.'),
      onExtend: () => core.extend(),
      onResume: () => {
        // What the person did with the mouse is theirs: from here the assistant carries on from where the mouse is now.
        this.lastCursor = null
        core.resume()
      }
    })
  }

  /** Why control cannot work here, or null. */
  unsupported(): string | null {
    if (process.platform !== 'win32') return 'Desktop control works on Windows for now. macOS and Linux come later.'
    return null
  }

  /** Core asks: a screenshot, an action, or the bar. Anything else is refused. */
  async handle(method: string, arg: unknown): Promise<unknown> {
    switch (method) {
      case 'unsupported':
        return this.unsupported()
      case 'locked':
        return powerMonitor.getSystemIdleState(60) === 'locked'
      case 'screenshot':
        return this.screenshot()
      case 'mark':
        this.mark()
        return null
      case 'settle': {
        const parsed = settleArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.settle(parsed.data.mostMs)
      }
      case 'windows': {
        const parsed = windowsArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.windows(parsed.data.never)
      }
      case 'focus': {
        const parsed = focusArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.focus(parsed.data.id)
      }
      case 'elements': {
        const parsed = elementsArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.elements(parsed.data.window)
      }
      case 'resolve': {
        const parsed = resolveArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.resolve(parsed.data.id)
      }
      case 'find': {
        const parsed = findArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.find(parsed.data.name)
      }
      case 'program': {
        const parsed = programArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.program(parsed.data.name, parsed.data.other, parsed.data.of)
      }
      case 'arrange': {
        const parsed = arrangeArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.arrange(parsed.data.how, parsed.data.program)
      }
      case 'open': {
        const parsed = openArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.open(parsed.data.id)
      }
      case 'openAddress': {
        const parsed = addressArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.openAddress(parsed.data.url)
      }
      case 'device': {
        const parsed = deviceArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.device(parsed.data as DeviceAsk)
      }
      case 'inspect': {
        const parsed = action.safeParse(arg)
        if (!parsed.success) return {} satisfies Inspection
        return this.inspect(parsed.data as DesktopAction)
      }
      case 'act': {
        const parsed = action.safeParse(arg)
        if (!parsed.success) return { ok: false, reason: 'The action was not valid.' } satisfies DesktopResult
        const acting = this.act(parsed.data as DesktopAction)
        this.acting = acting.catch(() => undefined)
        return acting
      }
      case 'names': {
        const parsed = namesArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.names(parsed.data.begins, parsed.data.light)
      }
      case 'field': {
        const parsed = fieldArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        // They said something while the field was open: it closes, unless something is written in it.
        if (parsed.data.leave) {
          if (this.writing && (await this.voiceBar.isEmpty())) this.closeField('closed')
          return null
        }
        // A command has ended. Someone who went somewhere else meanwhile keeps the keyboard.
        if (!parsed.data.back || this.stillThere()) await this.openField()
        return null
      }
      case 'ear': {
        const parsed = earArg.nullable().safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        // The microphone is never open without the bar that shows it.
        return this.on && this.ownBar ? this.ear.set(parsed.data) : null
      }
      case 'ear.play':
        if (this.on && this.ownBar && arg instanceof Uint8Array) await this.ear.play(arg)
        return null
      case 'ear.hush':
        this.ear.hush()
        return null
      case 'watch.start': {
        const parsed = watchArg.safeParse(arg)
        if (!parsed.success) throw new Error('The request was not valid.')
        return this.watch.start(parsed.data.phoneId, parsed.data.offer, parsed.data.servers)
      }
      case 'watch.stop':
        this.watch.stop(typeof arg === 'string' ? arg : undefined)
        return null
      case 'bar': {
        const over = lastWords.safeParse(arg)
        if (arg === null || over.success) {
          this.end(over.data?.last, over.data?.well)
          return null
        }
        const parsed = barState.safeParse(arg)
        if (!parsed.success) throw new Error('The bar state was not valid.')
        await this.begin(parsed.data)
        return null
      }
      default:
        throw new Error(`Unknown desktop call ${method}.`)
    }
  }

  /** Something may be pressed and heard. */
  private get on(): boolean {
    return this.active && !this.halted
  }

  /**
   * Stop, the stop key, or a computer that locks or goes to sleep. From this moment nothing is pressed and the microphone is closed, also when Core is busy
   * with something else. Core ends it for itself, and then takes the bar away with its last words.
   */
  stopNow(why: string): void {
    if (!this.active) return
    if (!this.halted) {
      this.halted = true
      this.ear.close()
    }
    this.core.stop(why)
  }

  /** Control is over, or Core went away: take everything down. */
  reset(): void {
    this.end()
  }

  /** Celeste is closing or its last window went: end control in Core too (which records it), and take everything down here. */
  stopAll(why: string): void {
    // The last words of a person's own bar need not wait.
    if (!this.active) return this.voiceBar.hide()
    this.core.stop(why)
    this.end()
  }

  /** The bar has the colours of Celeste's own window. */
  setDark(dark: boolean): void {
    this.voiceBar.light = !dark
  }

  /** One of the bar's own windows, which are not "a window of Celeste" for deciding whether Celeste is still open. */
  owns(win: BrowserWindow): boolean {
    return this.bars().includes(win) || this.isBorder(win) || this.ear.windows().includes(win)
  }

  /** The bars that are seen. */
  private bars(): BrowserWindow[] {
    return [...this.bar.windows(), ...this.voiceBar.windows()]
  }

  private isBorder(win: BrowserWindow): boolean {
    return this.bar.isBorder(win) || this.voiceBar.isBorder(win)
  }

  // --- the bar and the stop key ----------------------------------------------------------------------

  private async begin(state: DesktopBarState): Promise<void> {
    // What Core still had to say before it heard of the Stop.
    if (this.halted) return
    let starts = false
    this.scope = state.scope
    this.never = state.never
    this.remote = !!state.by
    // What was done with the mouse meanwhile is theirs: it goes on from where the mouse is now.
    if (this.waited && !state.paused) this.lastCursor = null
    this.waited = state.paused === PAUSED_MOUSE
    const byPerson = !!state.voice && state.turn !== 'task'
    this.personThere = !!state.voice
    if (!this.active) {
      // The stop key first: control is never on if it cannot be stopped from the keyboard.
      if (!globalShortcut.register(DESKTOP_HOTKEY, () => this.stopNow('You pressed the stop key.'))) {
        throw new Error(`The stop key ${DESKTOP_HOTKEY.replace('Control', 'Ctrl')} is taken by another program, so control cannot start.`)
      }
      this.active = true
      this.byPerson = byPerson
      this.ownBar = this.personThere || !!state.job
      for (const win of BrowserWindow.getAllWindows()) this.protect(win, true)
      app.on('browser-window-created', this.protectNew)
      if (this.ownBar) starts = true
      // Windows can take its time to say what is installed, and nobody should wait for that later.
      if (this.ownBar && state.scope.kind === 'screen') {
        void this.programs.prepare()
        void this.programs.files()
        if (byPerson) this.readTaskbar()
      }
    } else if (this.ownBar && this.byPerson !== byPerson) {
      // The person has given the computer to an assistant, or has it back. What one of them saw and aimed at means nothing to the other.
      this.byPerson = byPerson
      if (this.byPerson && !this.remote) this.watch.stop()
      this.geometry = null
      this.listed = null
      this.lastCursor = null
      if (!this.writing) this.theirs = 0
    }
    // They have answered, on the bar, with their voice or in Celeste: that goes away again, and the mouse is where they left it.
    const shown = state.job ?? state.voice
    const asked = shown?.kind === 'asking' || (shown?.kind === 'paused' && shown.go === 'show')
    if (this.asked && !asked) {
      this.lastCursor = null
      if (this.cameForIt) this.stepAside()
      this.cameForIt = false
    }
    this.asked = asked
    try {
      if (this.ownBar) {
        await this.voiceBar.show(state, this.displayOfTheirs())
        // With a phone nothing is done on this screen.
        if (starts && this.active && state.scope.kind !== 'phone') this.stepAside(true)
      } else await this.bar.show(state)
    } catch (err) {
      this.end()
      throw err
    }
  }

  /** Celeste makes room: the work is on the rest of the screen, and the star's bar is all that is needed of Celeste. */
  private stepAside(arrives = false): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || this.owns(win) || !win.isVisible() || win.isMinimized() || !win.isMinimizable()) continue
      if (arrives) {
        const b = win.getBounds()
        this.voiceBar.arrive({ x: b.x + b.width / 2, y: b.y + b.height / 3 })
      }
      win.minimize()
    }
    this.lastCursor = null
  }

  /** `last`: what a person's own bar says for a moment longer. `well`: it was finished, and not stopped. */
  private end(last?: string, well = false): void {
    // A phone watching the screen stops with the control that allowed it.
    this.watch.stop()
    if (!this.active && !this.bars().length) return
    // Told twice (by the last window that closed, and then by Core): the last words stay.
    if (!this.active && !last && this.voiceBar.windows().length) return
    if (this.writing) this.giveKeyboardBack()
    this.ear.close()
    this.active = false
    this.halted = false
    this.wasInFront = false
    this.byPerson = false
    this.personThere = false
    clearTimeout(this.readingTaskbar)
    this.taskbar = []
    this.ownBar = false
    this.remote = false
    this.waited = false
    this.asked = false
    this.cameForIt = false
    this.theirs = 0
    this.geometry = null
    this.listed = null
    this.lastCursor = null
    this.scope = { kind: 'screen' }
    this.never = []
    globalShortcut.unregister(DESKTOP_HOTKEY)
    app.off('browser-window-created', this.protectNew)
    this.bar.hide()
    this.voiceBar.hide(last, well)
    for (const win of BrowserWindow.getAllWindows()) this.protect(win, false)
  }

  /** Windows that are protected are left out of screen capture, so the assistant cannot see Celeste's own windows. */
  private protect(win: BrowserWindow, on: boolean): void {
    if (!win.isDestroyed()) win.setContentProtection(on)
  }

  // --- the field of the person's own bar -------------------------------------------------------------

  /** The person wants to write. From this moment nothing is pressed, and the bar gets the keyboard when the press that is on its way has landed. */
  private async openField(): Promise<void> {
    if (!this.on || !this.ownBar || this.writing || this.remote) return
    this.writing = true
    // A big task can be in any window: the one in front now gets the keyboard back.
    if (!this.byPerson || this.scope.kind === 'screen' || this.scope.kind === 'phone') this.theirs = this.windowsApi().foreground()?.id ?? 0
    this.core.voice('opened')
    await this.acting
    if (!this.writing) return
    const has = await this.voiceBar.takeKeyboard((id) => void this.windowsApi().focus(id))
    if (!has) this.closeField('closed')
  }

  /** Whether the person is still at the window they control: it is in front, and the mouse is where the last press left it. */
  private stillThere(): boolean {
    const front = this.windowsApi().foreground()
    if (this.scope.kind === 'phone') return !!front && front.id === this.theirs
    if (!front || !this.theirWindows().some((w) => w.id === front.id)) return false
    return !this.mouseMoved()
  }

  /** `went`: the person chose another window, so the keyboard stays there. */
  private closeField(how: 'closed' | 'went', tell = true): void {
    if (!this.writing) return
    if (how === 'closed') this.giveKeyboardBack()
    else {
      this.writing = false
      this.voiceBar.giveKeyboard()
    }
    // They moved the mouse to the field and back.
    this.lastCursor = null
    if (tell) this.core.voice(how)
  }

  /** The keyboard goes back to the window it was taken from, before anything is pressed. */
  private giveKeyboardBack(): void {
    this.writing = false
    this.voiceBar.giveKeyboard()
    if (this.theirs && this.windowsApi().byId(this.theirs)) this.windowsApi().focus(this.theirs)
  }

  // --- what a person can press in their window -------------------------------------------------------

  /**
   * The windows that take clicks in what the person chose, the topmost first: the one in front with what belongs to it (dialogs, menus, tool windows).
   * While a dialog holds its window, that is the dialog alone. What is in front is the one with the keyboard: others can lie over it all the time, such as
   * a small video, or the one without a size that Windows leaves on top after a notification.
   */
  private theirWindows(): WinRecord[] {
    const open = this.windowsApi()
      .list(true)
      .filter((w) => w.enabled && this.allowed(w) && (w.minimized || (w.bounds.width > 0 && w.bounds.height > 0)))
    const keyboard = this.writing ? this.theirs : this.windowsApi().foreground()?.id
    // A window without a title is a menu or a hint: it comes with the window it belongs to.
    const usual = (w: WinRecord) => !w.minimized && !!w.title
    const front = open.find((w) => w.id === keyboard && usual(w)) ?? open.find(usual) ?? open[0]
    return front ? open.filter((w) => w === front || (w.ownerId === front.ownerId && !w.minimized)) : []
  }

  private displayOfTheirs(): Display {
    const w = this.theirWindows().find((x) => !x.minimized)
    return w ? displayOf(w.bounds) : screen.getPrimaryDisplay()
  }

  /**
   * What can be pressed in the person's window now, by name, with its place on the screen. No picture is taken. `begins`: a new command, so the window
   * comes to the front first, and wherever the mouse is now is where the person left it. `light`: only that, and nothing is read. Reading a whole window
   * takes a quarter of a second on a busy computer.
   */
  private async names(begins: boolean, light = false): Promise<NamesResult> {
    if (!this.on || !this.personThere) return { ok: false, closed: false }
    const api = this.windowsApi()
    if (this.scope.kind === 'screen') return this.namesInFront(begins, light)
    let windows = this.theirWindows()
    // A program that closes one window and opens the next has none for a moment.
    for (let i = 0; !windows.length && i < 10; i++) {
      if (this.scope.kind === 'window' && !api.byId(this.scope.id)) break
      await sleep(100)
      if (!this.on) return { ok: false, closed: false }
      windows = this.theirWindows()
    }
    if (!windows.length) return { ok: false, closed: this.scope.kind !== 'window' || !api.byId(this.scope.id) }
    if (begins) {
      // Somebody uses this computer, and it is not the one who asks for things on the phone: nothing is brought to the front under their hand.
      if (this.remote && this.mouseMoved()) return { ok: false, closed: false, moved: true }
      this.lastCursor = null
      this.wasInFront = false
      const front = api.foreground()
      const top = named(windows)
      if (!this.writing && (top.minimized || !windows.some((w) => w.id === front?.id))) {
        api.focus(top.id)
        await sleep(30)
        windows = this.theirWindows()
      }
    }
    if (this.byPerson) {
      this.theirs = windows.length ? named(windows).id : 0
      const now = api.foreground()
      if (now && windows.some((w) => w.id === now.id)) this.wasInFront = true
      // What was pressed has opened it.
      else if (Date.now() - this.actedAt < OWN_DOING_MS) this.wasInFront = false
    }
    return this.namesOf(windows)
  }

  /** The same with the whole computer: whatever is in front, and nothing is brought there. With no window at all there is only nothing to press by name. */
  private namesInFront(begins: boolean, light = false): NamesResult {
    if (begins && this.byPerson) {
      if (this.remote && this.mouseMoved()) return { ok: false, closed: false, moved: true }
      this.lastCursor = null
    }
    if (light) return { ok: true, things: [] }
    const windows = this.theirWindows().filter((w) => !w.minimized)
    if (this.byPerson && !this.writing) this.theirs = windows.length ? named(windows).id : 0
    if (!windows.length) return { ok: true, things: [] }
    const top = named(windows)
    const seen = this.namesOf(windows)
    // Programs from the Store all run in one that Windows has for them.
    return seen.ok ? { ...seen, front: (/^applicationframehost$/i.test(top.app) ? top.title : top.app).slice(0, 80), title: top.title.slice(0, 200) } : seen
  }

  private namesOf(windows: WinRecord[]): NamesResult {
    const api = this.windowsApi()
    if (windows.length && api.aboveUs(named(windows).pid)) return { ok: false, closed: false, admin: true }
    const bars = this.barIds()
    const things: (NamedThing & { bounds: Rect; role: string })[] = []
    const all: UiElement[] = []
    for (const w of windows) {
      if (w.minimized) continue
      const elements = api.elementsOf(w.id, MAX_ELEMENTS)
      all.push(...elements)
      const places = elements.map((e) => e.bounds)
      for (const e of elements) {
        // Many search fields have no name of their own, only a picture of a looking glass beside them.
        const name = e.name || (e.field ? 'Text field' : '')
        if (!name || NOT_NAMED.has(e.role) || things.length >= MAX_ELEMENTS) continue
        const at = freePoint(e.bounds, places)
        // What is behind another window cannot be pressed. The bar goes out of the way by itself.
        const over = api.idAt(at)
        if (over !== w.id && !bars.includes(over)) continue
        things.push({ id: 0, name, ...at, bounds: e.bounds, role: e.role, ...(e.on === undefined ? {} : { on: e.on }), ...(e.open === undefined ? {} : { tab: e.open }), ...(e.field ? { field: true as const } : {}), ...(e.has ? { has: e.has } : {}), ...(w.id === w.ownerId ? {} : { dialog: true as const }) })
      }
    }
    const b = windows.length ? named(windows).bounds : null
    return {
      ok: true,
      things: inCountingOrder(withOwners(withoutDoubles(things), all)).map(({ bounds: _bounds, role: _role, ...t }, i) => ({ ...t, id: i + 1 })),
      ...(b ? { middle: { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } } : {})
    }
  }

  /** Whether the mouse is somewhere else than where the last action left it. */
  private mouseMoved(): boolean {
    const was = this.lastCursor
    if (!was) return false
    const now = this.driverOrThrow().cursor()
    return Math.hypot(now.x - was.x, now.y - was.y) > MOVED_PIXELS
  }

  /** Whether the person has gone to another window since their command began, or something else has come to the front by itself. */
  private wentAway(): boolean {
    if (!this.byPerson || !this.wasInFront) return false
    const front = this.windowsApi().foreground()
    return !!front && !this.allowed(front) && !this.barIds().includes(front.id)
  }

  /** A point of an action as a point on the screen. A person's points are that already, and the bar is not in the way of them. */
  private toPoint(p: Point): ReturnType<typeof toScreen> {
    if (this.byPerson) {
      const point = { x: Math.round(p.x), y: Math.round(p.y) }
      this.voiceBar.dodge(point)
      return { ok: true, point }
    }
    if (!this.geometry) return { ok: false, reason: 'Take a screenshot first: points are given in its pixels.' }
    const at = toScreen(p, this.geometry)
    if (at.ok && this.ownBar) this.voiceBar.dodge(at.point)
    return at
  }

  /** The bar's windows, as Windows numbers them. */
  private barIds(): number[] {
    return this.bars().map((w) => Number(w.getNativeWindowHandle().readBigUInt64LE(0)))
  }

  // --- seeing and doing ------------------------------------------------------------------------------

  private windowsApi(): WindowsApi {
    if (!this.api) this.api = createWindowsApi()
    return this.api
  }

  /** Whether the assistant may see and use a window: it is inside the scope and not on the never list. Celeste's own windows never are. */
  private allowed(w: WinRecord): boolean {
    return w.pid !== process.pid && inScope(this.scope, w) && !neverMatches(this.never, w)
  }

  private async screenshot(): Promise<DesktopShot> {
    if (!this.active) throw new Error('Control is not on.')
    const api = this.windowsApi()
    // A browser page only describes itself to Windows after something has asked; asking now means the answers are there when a click needs them.
    api.focusedField()
    const scope = this.scope
    const windows = scope.kind === 'screen' && !this.never.length ? [] : api.list(true).filter((w) => w.pid !== process.pid && !w.minimized)
    let result: Awaited<ReturnType<typeof capture>>
    if (scope.kind === 'screen') {
      const hidden = windows.filter((w) => neverMatches(this.never, w))
      const redaction: Redaction | undefined = hidden.length ? { base: 'show', layers: hidden.reverse().map((w) => ({ rect: w.bounds, show: false })) } : undefined
      result = await capture(screen.getPrimaryDisplay(), undefined, redaction)
    } else {
      if (scope.kind === 'window' && !api.byId(scope.id)) throw new Error(`The window “${scope.title}” is closed, so there is nothing to look at. End control and ask again if you need another window.`)
      const shown = windows.filter((w) => this.allowed(w))
      if (!shown.length) throw new Error(`There is nothing on the screen to see: ${describeScope(scope)} is minimized or not open. Bring it to the front with desktop_focus_window.`)
      const display = displayOf((shown[0] as WinRecord).bounds)
      const onIt = shown.filter((w) => displayOf(w.bounds).id === display.id)
      const left = Math.min(...onIt.map((w) => w.bounds.x))
      const top = Math.min(...onIt.map((w) => w.bounds.y))
      const right = Math.max(...onIt.map((w) => w.bounds.x + w.bounds.width))
      const bottom = Math.max(...onIt.map((w) => w.bounds.y + w.bounds.height))
      // Bottom to top, so a window in front of another one paints over it.
      const layers = [...windows].reverse().map((w) => ({ rect: w.bounds, show: this.allowed(w) }))
      result = await capture(display, scope.kind === 'window' ? { x: left, y: top, width: right - left, height: bottom - top } : undefined, { base: 'hide', layers })
    }
    this.geometry = result.geometry
    return result.shot
  }

  private glance(area: Rect | null): Uint8Array | null {
    try {
      return this.windowsApi().glance(area, GLANCE.width, GLANCE.height)
    } catch {
      return null
    }
  }

  /** The window in front, and where it is. Null for the whole screen, when that is one of Celeste's own or none at all. */
  private front(): { id: number; area: Rect | null } {
    const w = this.windowsApi().foreground()
    return w && w.pid !== process.pid && w.bounds.width > 1 && w.bounds.height > 1 ? { id: w.id, area: w.bounds } : { id: 0, area: null }
  }

  /** Keeps what the screen looks like, just before something is done that it has to wait for. */
  private mark(): void {
    if (!this.active) return
    const { id, area } = this.front()
    this.before = { id, area, seen: this.glance(area) }
  }

  /** Waits until the screen stands still (settle.ts). It looks at the window in front only, so that something that moves beside it does not matter. */
  private async settle(mostMs: number): Promise<{ ms: number; still: boolean }> {
    const was = this.before
    this.before = null
    const now = this.front()
    const same = !!was && was.id === now.id
    const area = same ? was.area : now.area
    return settle({ look: () => this.glance(area), now: () => performance.now(), sleep, over: () => !this.active }, mostMs, same ? was.seen : null, !!was && !same)
  }

  /** The windows the assistant may be told about: not Celeste's, not on the never list, and inside the scope when control is on. */
  private windows(never: string[]): WindowInfo[] {
    const api = this.windowsApi()
    const front = api.foreground()
    return api
      .list()
      .filter((w) => w.pid !== process.pid && !neverMatches(never, w) && (!this.active || this.allowed(w)))
      .map((w) => ({ id: w.id, title: w.title, app: w.app, focused: front?.ownerId === w.id || front?.id === w.id }))
  }

  private async focus(id: number): Promise<{ ok: true; title: string; app: string } | { ok: false; reason: string }> {
    if (!this.on) return OFF
    const w = this.windowsApi().byId(id)
    if (!w) return { ok: false, reason: 'There is no such window any more.' }
    if (w.pid === process.pid) return { ok: false, reason: 'That is a Celeste window. Celeste’s own windows are off limits.' }
    if (neverMatches(this.never, w)) return { ok: false, reason: 'That window is on the list of programs that are never controlled (Settings, Desktop control).' }
    if (!inScope(this.scope, w)) return { ok: false, reason: `That window is outside what you were given: ${describeScope(this.scope)}.` }
    // Windows can need a moment, and a second time while another window is on its way out (Celeste's own, that makes room).
    for (let i = 0; i < 6; i++) {
      if (this.windowsApi().focus(id)) return { ok: true, title: w.title, app: w.app }
      await sleep(80)
      if (!this.on) return OFF
    }
    return { ok: false, reason: 'Windows did not bring that window to the front. Click on it instead, if it is on the screen.' }
  }

  /**
   * What can be pressed or typed into in a window, with a number each, in the screenshot's pixels. Windows says where each thing is, so
   * this is exact where aiming at a picture is not. The window is the one given, or the one in front (or the top one the assistant may
   * use). Anything outside the scope, on the never list, covered by another window or off the picture is left out.
   */
  private elements(windowId?: number): ElementsResult {
    if (!this.active) return { ok: false, reason: 'Control is not on.' }
    const g = this.geometry
    if (!g) return { ok: false, reason: 'Take a screenshot first: positions are given in its pixels.' }
    const api = this.windowsApi()
    let win: WinRecord | null = null
    if (windowId !== undefined) {
      win = api.byId(windowId)
      if (!win) return { ok: false, reason: 'There is no such window any more. Call desktop_list_windows.' }
      if (win.pid === process.pid) return { ok: false, reason: 'That is a Celeste window. Celeste’s own windows are off limits.' }
      if (neverMatches(this.never, win)) return { ok: false, reason: 'That window is on the list of programs that are never controlled (Settings, Desktop control).' }
      if (!inScope(this.scope, win)) return { ok: false, reason: `That window is outside what you were given: ${describeScope(this.scope)}.` }
      if (win.minimized) return { ok: false, reason: 'That window is minimized. Bring it to the front with desktop_focus_window.' }
    } else {
      const front = api.foreground()
      win = front && !front.minimized && this.allowed(front) ? front : (api.list().find((w) => !w.minimized && this.allowed(w)) ?? null)
      if (!win) return { ok: false, reason: `There is no window to read: ${describeScope(this.scope)} is minimized or not open. Bring it to the front with desktop_focus_window.` }
    }
    const found = api.elementsOf(win.id, MAX_ELEMENTS + 1)
    const bars = this.ownBar ? this.barIds() : []
    const items = new Map<number, Point>()
    const elements: ElementInfo[] = []
    for (const e of found) {
      const center = { x: Math.round(e.bounds.x + e.bounds.width / 2), y: Math.round(e.bounds.y + e.bounds.height / 2) }
      const x = Math.round((center.x - g.origin.x) / g.scaleX)
      const y = Math.round((center.y - g.origin.y) / g.scaleY)
      if (x < 0 || y < 0 || x >= g.width || y >= g.height) continue
      const over = api.idAt(center)
      // The star's bar goes out of the way by itself.
      if (over !== win.id && !bars.includes(over)) continue
      if (elements.length >= MAX_ELEMENTS) break
      const id = elements.length + 1
      items.set(id, center)
      elements.push({ id, role: e.role, name: e.name, x, y })
    }
    this.listed = { at: Date.now(), windowId: win.id, frame: win.bounds, items }
    return { ok: true, elements, window: `${win.title || win.app} (${win.app})`, width: g.width, height: g.height, truncated: found.length > MAX_ELEMENTS }
  }

  /** The point in the screenshot that an element from the last list is at now, or why it cannot be found. */
  private resolve(id: number): ResolveResult {
    const stale = { ok: false as const, reason: `Element ${id} is not on the last list, or the list is out of date. Call desktop_elements again.` }
    if (!this.active) return { ok: false, reason: 'Control is not on.' }
    const g = this.geometry
    const list = this.listed
    if (!g || !list || Date.now() - list.at > ELEMENTS_FRESH_MS) return stale
    const center = list.items.get(id)
    if (!center) return stale
    const win = this.windowsApi().byId(list.windowId)
    const f = win?.bounds
    if (!win || !f || f.x !== list.frame.x || f.y !== list.frame.y || f.width !== list.frame.width || f.height !== list.frame.height) {
      return { ok: false, reason: 'The window has moved, changed size or closed since the list was made. Call desktop_elements again.' }
    }
    const x = (center.x - g.origin.x) / g.scaleX
    const y = (center.y - g.origin.y) / g.scaleY
    if (x < 0 || y < 0 || x >= g.width || y >= g.height) return { ok: false, reason: 'That element is outside the screenshot now. Take a screenshot and call desktop_elements again.' }
    return { ok: true, at: { x, y } }
  }

  /**
   * Where something with this name is now, in the last screenshot's pixels: in the window in front, and in the menus and dialogs that belong to it. The
   * list that `elements` gave keeps its numbers.
   */
  private async find(name: string): Promise<FindResult> {
    if (!this.active) return { ok: false, reason: 'Control is not on.' }
    // A name can be pressed by somebody who has not looked yet: then the measures are taken now.
    if (!this.geometry) await this.screenshot()
    const g = this.geometry
    if (!g) return { ok: false, reason: 'Take a screenshot first.' }
    const api = this.windowsApi()
    const bars = this.barIds()
    const front = api.foreground()
    const open = api.list(true).filter((w) => !w.minimized && w.enabled && this.allowed(w))
    const top = open.find((w) => w.id === front?.id) ?? open.find((w) => w.title) ?? open[0]
    if (!top) return { ok: false, missing: true, reason: `There is no window to read: ${describeScope(this.scope)} is minimized or not open.` }
    const things: (NamedThing & { bounds: Rect; role: string })[] = []
    const all: UiElement[] = []
    for (const w of open.filter((x) => x === top || x.ownerId === top.ownerId || (x.pid === top.pid && !x.title))) {
      const elements = api.elementsOf(w.id, MAX_ELEMENTS)
      all.push(...elements)
      const places = elements.map((e) => e.bounds)
      for (const e of elements) {
        if (!e.name) continue
        const at = freePoint(e.bounds, places)
        const over = api.idAt(at)
        if (over !== w.id && !bars.includes(over)) continue
        things.push({ id: 0, name: e.name, ...at, bounds: e.bounds, role: e.role, ...(e.on === undefined ? {} : { on: e.on }), ...(e.open === undefined ? {} : { tab: e.open }), ...(e.field ? { field: true as const } : {}), ...(e.has ? { has: e.has } : {}) })
      }
    }
    const list = inCountingOrder(withOwners(withoutDoubles(things), all)).map((t, i) => ({ ...t, id: i + 1 }))
    const m = matchName(name, list)
    const where = top.title || top.app
    if (!m.ok) {
      return m.reason === 'several'
        ? { ok: false, reason: `${m.count} things are called “${name}” in “${where}”. Give the whole name of the one you mean: ${fullNames(name, list)}. Or give a position.` }
        : { ok: false, missing: true, reason: `Nothing called “${name}” is in “${where}”. Look at the screen, or use the exact name from desktop_elements.` }
    }
    const thing = list.find((t) => t.id === m.id) as (typeof list)[number]
    const x = (thing.x - g.origin.x) / g.scaleX
    const y = (thing.y - g.origin.y) / g.scaleY
    if (x < 0 || y < 0 || x >= g.width || y >= g.height) return { ok: false, reason: `“${name}” is there, but outside the last screenshot. Take another one first.` }
    return { ok: true, at: { x, y } }
  }

  // --- opening programs ------------------------------------------------------------------------------

  private async program(name: string, other = false, of?: string[]): Promise<ProgramResult> {
    if (!this.active || this.scope.kind !== 'screen') return { ok: false, reason: 'Programs can only be opened while you may use the whole screen.' }
    if (of) return this.ofSite(of)
    // One that is open is there at once, without a look at what is installed. What takes commands is asked about by its real name.
    const there = this.byPerson && !takesCommands(name) ? this.windowOf(name) : undefined
    if (there && !takesCommands(there.app)) {
      if (!other) return { ok: true, id: `open:${name}`, name }
      const next = this.anotherOf(there)
      return next ? { ok: true, id: `window:${next.id}`, name } : { ok: false, reason: `Only one window of “${name}” is open.` }
    }
    const found = await this.programs.find(name)
    // “Switch to the budget”: a document in a window that is open, unless a program is called just that.
    const titled = this.byPerson && !(found.ok && squeezed(found.name) === squeezed(name)) ? this.windowTitled(name) : undefined
    if (titled) return { ok: true, id: `window:${titled.id}`, name }
    if (found.ok && neverMatches(this.never, { app: found.name.toLowerCase(), title: found.name })) return { ok: false, reason: 'That program is on the list of programs that are never controlled (Settings, Desktop control).' }
    return found
  }

  /** The program that an address stands for: one that is open, or one that is installed. Nothing that only sounds like it. */
  private async ofSite(parts: string[]): Promise<ProgramResult> {
    const open = this.byPerson ? this.windowsApi().list().find((w) => !!w.title && w.id === w.ownerId && !isBrowser(w.app) && !takesCommands(w.app) && this.allowed(w) && (isOfSite(w.app, parts) || isOfSite(lastPart(w.title), parts))) : undefined
    if (open) return { ok: true, id: `window:${open.id}`, name: isOfSite(lastPart(open.title), parts) ? lastPart(open.title) : open.app }
    const found = await this.programs.ofSite(parts)
    return found.ok && neverMatches(this.never, { app: found.name.toLowerCase(), title: found.name }) ? { ok: false, reason: 'That program is on the list of programs that are never controlled (Settings, Desktop control).' } : found
  }

  /** Makes one window small, large or as it was. Windows does that at once, whatever is in front of it, and no other window changes. */
  private async arrange(how: WindowHow, program = ''): Promise<{ ok: true; app: string; same?: true } | { ok: false; reason: string }> {
    if (!this.on || this.scope.kind !== 'screen') return OFF
    const api = this.windowsApi()
    const now = api.foreground()
    let w = program ? (this.windowOf(program) ?? this.windowTitled(program)) : (now && (api.byId(now.ownerId) ?? now))
    if (!w && program) {
      // "Edge" is called Microsoft Edge in its title.
      const found = await this.programs.find(program)
      if (found.ok) w = this.windowOf(found.name)
      if (!this.on) return OFF
    }
    if (!w || (!program && !w.title)) return { ok: false, reason: program ? `No window of “${program}” is open. These are: ${[...new Set(api.list().filter((x) => !!x.title && this.allowed(x)).map((x) => x.app))].slice(0, 12).join(', ')}.` : 'No window is in front.' }
    if (!this.allowed(w)) return { ok: false, reason: 'That window may not be changed.' }
    const id = w.ownerId || w.id
    const app = program || w.app
    const was = api.shown(id)
    // One that was large before it was made small is large again.
    const is = () => {
      const state = api.shown(id)
      return how === 'minimize' ? state === 'small' : how === 'maximize' ? state === 'large' : state === 'normal' || (!!state && state !== was && state !== 'small')
    }
    if (is()) return { ok: true, app, same: true }
    api.arrange(id, how)
    for (const until = Date.now() + ARRANGE_MS; Date.now() < until; ) {
      await sleep(30)
      if (is()) return { ok: true, app }
      if (!this.on) return OFF
    }
    return { ok: false, reason: 'That window did not change. It may be one that cannot.' }
  }

  /** Starts it and waits for its window, or for the window it had already. */
  private async open(id: string): Promise<OpenResult> {
    if (!this.on || this.scope.kind !== 'screen') return { ok: false, reason: 'Programs can only be opened while you may use the whole screen.' }
    const api = this.windowsApi()
    const quick = this.byPerson
    if (quick && id.startsWith('window:')) {
      const w = api.list().find((x) => x.id === Number(id.slice(7)) && this.allowed(x))
      return w ? this.bringUp(w, '') : { ok: false, reason: 'That window is not open any more.' }
    }
    const name = id.startsWith('open:') ? id.slice(5) : this.programs.name(id)
    if (!name) return { ok: false, reason: 'Find the program first.' }
    if (quick) {
      const there = this.windowOf(name)
      if (there) return this.bringUp(there, name)
      if (id.startsWith('open:')) return { ok: false, reason: 'That window is not open any more.' }
    }
    const known = new Set(api.list().map((w) => w.id))
    const front = api.foreground()?.id
    const clicked = quick ? await this.clickInTaskbar(name) : null
    if (clicked && (clicked.moved || clicked.writing)) return clicked
    if (!clicked) await this.programs.start(id, (path) => shell.openPath(path))
    if (quick) this.readTaskbar(2_000)
    const began = Date.now()
    const looksLikeIt = (w: WinRecord) => {
      const words = name.toLowerCase()
      return w.title.toLowerCase().includes(words) || words.replace(/\s/g, '').includes(w.app) || w.app.includes(words.replace(/\s/g, ''))
    }
    while (Date.now() - began < OPEN_MS) {
      await sleep(quick ? 50 : 150)
      if (!this.on) return { ok: false, reason: 'Control has ended.' }
      const open = api.list().filter((w) => this.allowed(w) && w.title)
      const now = api.foreground()
      const again = Date.now() - began > OPEN_AGAIN_MS
      const win =
        open.find((w) => !known.has(w.id)) ??
        // It was open already, and has come to the front.
        (now && now.id !== front ? open.find((w) => w.id === now.id && (again || looksLikeIt(w))) : undefined) ??
        (again ? open.find(looksLikeIt) : undefined)
      if (!win) continue
      if (api.foreground()?.id !== win.id) api.focus(win.id)
      // Some show a small picture first and their real window after it. For the person the names are read until they stay the same.
      if (!quick) await sleep(300)
      const last = (api.foreground() && open.find((w) => w.id === api.foreground()?.id)) || api.byId(win.id) || win
      return { ok: true, window: last.id, title: last.title || win.title, app: last.app }
    }
    return { ok: false, reason: `“${name}” was started, but no window of it came in ${OPEN_MS / 1000} seconds. It may still be loading, or show itself only beside the clock. Look at the screen.` }
  }

  /** The window of a program that is open: the topmost, when there are several. Its name is what the program is called, or stands at the end of the title. */
  private windowOf(name: string): WinRecord | undefined {
    const want = squeezed(name)
    if (want.length < 2) return undefined
    return this.windowsApi()
      .list()
      .find((w) => {
        if (!w.title || !this.allowed(w)) return false
        const app = squeezed(w.app)
        return app === want || (want.length > 3 && (app.startsWith(want) || want.endsWith(app))) || squeezed(lastPart(w.title)) === want
      })
  }

  /** Another window of the same program: of several, the one that was in front last. */
  private anotherOf(w: WinRecord): WinRecord | undefined {
    const api = this.windowsApi()
    const front = api.foreground()
    const now = front?.app === w.app ? front.ownerId : w.ownerId
    return api.list().find((x) => x.app === w.app && !!x.title && x.id === x.ownerId && x.id !== now && this.allowed(x))
  }

  /** The window with all these words in its title: of several, the one that was in front last. Not one in which anything can be done. */
  private windowTitled(name: string): WinRecord | undefined {
    const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x && !/^(the|a|an|my)$/.test(x))
    if (words.join('').length < 3) return undefined
    const has = (title: string) => {
      const its = new Set(title.toLowerCase().split(/[^\p{L}\p{N}]+/u))
      return words.every((x) => its.has(x))
    }
    return this.windowsApi().list().find((w) => !!w.title && w.id === w.ownerId && has(w.title) && this.allowed(w) && !takesCommands(w.app) && !takesCommands(w.title))
  }

  /**
   * Brings a window to the front, with a click in the taskbar when that has a button for this one alone. A click on the one in front would hide it.
   * `name`: the program's, or '' when it is this very window that is meant.
   */
  private async bringUp(w: WinRecord, name: string): Promise<OpenResult> {
    const api = this.windowsApi()
    const is = { ok: true as const, window: w.id, title: w.title, app: w.app, there: true as const }
    const inFront = () => {
      const now = api.foreground()
      return !!now && (now.id === w.id || now.ownerId === w.id)
    }
    if (inFront() && !w.minimized) return { ...is, same: true }
    const alone = !!name && api.list().filter((x) => x.app === w.app).length === 1
    const clicked = alone ? await this.clickInTaskbar(name) : null
    if (clicked && (clicked.moved || clicked.writing)) return clicked
    if (clicked) for (const until = Date.now() + FRONT_MS; Date.now() < until; await sleep(30)) if (inFront()) return is
    if (!this.on) return { ok: false, reason: 'Control has ended.' }
    if (this.ownBar) this.voiceBar.reach({ x: w.bounds.x + w.bounds.width / 2, y: w.bounds.y + 20 })
    const up = await this.focus(w.id)
    return up.ok ? is : up
  }

  /** Clicks a program's button in the taskbar. Null when it has none, or not where it was: then there is another way. */
  private async clickInTaskbar(name: string): Promise<{ ok: false; reason: string; moved?: true; writing?: true } | { ok: true; moved?: never; writing?: never } | null> {
    const want = squeezed(name)
    const fits = (label: string | undefined) => !!label && want.length > 1 && (squeezed(label) === want || label.toLowerCase().startsWith(`${name.toLowerCase()} `))
    const button = this.taskbar.find((b) => fits(b.name))
    if (!button || !fits(this.windowsApi().elementAt(button.at).label)) return null
    const r = await this.act({ type: 'click', at: button.at, button: 'left', count: 1 })
    if (r.ok) return { ok: true }
    return 'moved' in r && r.moved ? { ok: false, reason: r.reason, moved: true } : 'writing' in r && r.writing ? { ok: false, reason: r.reason, writing: true } : null
  }

  /** Reads the buttons of the taskbar ahead of time, because that can take most of a second. */
  private readTaskbar(inMs = 400): void {
    clearTimeout(this.readingTaskbar)
    this.readingTaskbar = setTimeout(() => {
      if (!this.on || !this.personThere) return
      try {
        const api = this.windowsApi()
        const id = api.taskbar?.() ?? 0
        this.taskbar = id ? api.elementsOf(id, MAX_ELEMENTS).filter((e) => e.role === 'button' && e.name).map((e) => ({ name: e.name, at: { x: Math.round(e.bounds.x + e.bounds.width / 2), y: Math.round(e.bounds.y + e.bounds.height / 2) } })) : []
      } catch {
        this.taskbar = []
      }
    }, inMs)
  }

  /** Opens an address in the person's own browser. That is open already more often than not, and then the address only gets a tab in it. */
  private async openAddress(url: string): Promise<OpenResult> {
    if (!this.on || this.scope.kind !== 'screen') return { ok: false, reason: 'Addresses can only be opened while you may use the whole screen.' }
    const api = this.windowsApi()
    const known = new Set(api.list().map((w) => w.id))
    const before = api.foreground()
    const quick = this.byPerson
    await shell.openExternal(url)
    const began = Date.now()
    while (Date.now() - began < ADDRESS_MS) {
      await sleep(quick ? 50 : 150)
      if (!this.on) return { ok: false, reason: 'Control has ended.' }
      const late = Date.now() - began > OPEN_AGAIN_MS
      const now = api.foreground()
      const open = api.list().filter((w) => w.title)
      const win =
        open.find((w) => !known.has(w.id) && isBrowser(w.app)) ??
        // It came to the front, or was there and shows something else now.
        (now && isBrowser(now.app) && (now.id !== before?.id || now.title !== before.title || late) ? open.find((w) => w.id === now.id) : undefined) ??
        (late ? open.find((w) => isBrowser(w.app)) : undefined)
      if (!win) continue
      if (!this.allowed(win) || neverMatches(this.never, win)) return { ok: false, reason: 'It was opened, but their browser is on the list of programs that are never controlled (Settings, Desktop control).' }
      if (api.foreground()?.id !== win.id) api.focus(win.id)
      if (!quick) await sleep(300)
      const last = api.byId(win.id) ?? win
      return { ok: true, window: last.id, title: last.title || win.title, app: last.app }
    }
    return { ok: false, reason: 'The address was opened, but no window of a browser was seen. Look at the screen.' }
  }

  /** What belongs to the computer itself. A page of the settings is a window, and is there when this comes back. */
  private async device(ask: DeviceAsk): Promise<DeviceFacts | null> {
    if (!this.on || this.scope.kind !== 'screen') return null
    if (ask.what !== 'settings') return deviceFacts(ask, windowsDevice)
    const api = this.windowsApi()
    const before = api.foreground()?.id
    await shell.openExternal(`ms-settings:${SETTINGS_PAGES[ask.to]}`)
    const began = Date.now()
    while (Date.now() - began < SETTINGS_MS) {
      await sleep(50)
      if (!this.on) return null
      const now = api.foreground()?.id
      if (now && now !== before) {
        this.settingsWindow = now
        break
      }
      // It was in front already, and only shows another page.
      if (now && now === this.settingsWindow && Date.now() - began > SETTINGS_AGAIN_MS) break
    }
    return {}
  }

  /** What is under an action: for a click, the name of the button; for typing and for Enter and Space, the field that has the keyboard. */
  private async inspect(a: DesktopAction): Promise<Inspection> {
    if (!this.active) return {}
    const api = this.windowsApi()
    if (a.type === 'click') {
      const p = this.toPoint(a.at)
      return p.ok ? api.elementAt(p.point) : {}
    }
    if (a.type === 'type') {
      // A person's window was read a moment ago, so it describes itself already.
      if (this.byPerson) return api.focusedField(true)
      // A browser's page only describes itself to the system after it has been asked once, so the first answer can be the empty window.
      const first = api.focusedField()
      await sleep(200)
      const second = api.focusedField()
      return { password: first.password || second.password, label: second.label ?? first.label }
    }
    if (a.type === 'key' && pressesFocused(a.keys)) return api.focusedField()
    return {}
  }

  /** Why an action is outside the scope or on the never list, or null. Where a point is, or who has the keyboard, is asked of Windows now. */
  private refuseForScope(a: DesktopAction, points: Point[]): string | null {
    const scope = this.scope
    if (scope.kind === 'screen' && !this.never.length) return null
    const api = this.windowsApi()
    if (scope.kind === 'window' && !api.byId(scope.id)) return `The window “${scope.title}” has been closed. End control and ask again if you need another window.`
    const judge = (w: WinRecord | null, what: string): string | null => {
      if (!w) return scope.kind === 'screen' ? null : `${what} is not in any window, and you were given ${describeScope(scope)}.`
      if (w.pid === process.pid) return null // Celeste's own windows have their own refusal, which is the same everywhere
      if (neverMatches(this.never, w)) return `${what} is in a program that is never controlled (Settings, Desktop control).`
      if (!inScope(scope, w)) {
        const covered = scope.kind === 'window' && w.id !== scope.id ? ' If something else is in front of it, bring it forward with desktop_focus_window.' : ''
        return `${what} is in “${w.title}” (${w.app}), outside what you were given: ${describeScope(scope)}.${covered}`
      }
      return null
    }
    for (const p of points) {
      const refused = judge(api.at(p), 'That point')
      if (refused) return refused
    }
    if (a.type === 'type' || a.type === 'key') return judge(api.foreground(), 'The keyboard')
    return null
  }

  /** Celeste's own windows, in screen pixels. The border is left out: it lets every click through. */
  private celesteRects(): Rect[] {
    const rects: Rect[] = []
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || this.isBorder(win)) continue
      rects.push(screen.dipToScreenRect(null, win.getBounds()))
    }
    return rects
  }

  private async act(a: DesktopAction): Promise<DesktopResult> {
    if (!this.on) return OFF
    const held: DesktopResult = { ok: false, writing: true, reason: 'The person is writing.' }
    if (this.writing) return held
    const driver = this.driverOrThrow()
    // They still hold the talk key, or part of it: a click with Ctrl means something else.
    if (this.ownBar && ['ctrl', 'alt', 'shift', 'win'].some((key) => driver.isDown(key))) return held

    // Pointer actions are aimed in the last screenshot's pixels.
    const aimed = pointsOf(a)
    const points = []
    if (aimed.length) {
      for (const p of aimed) {
        const r = this.toPoint(p)
        if (!r.ok) return r
        points.push(r.point)
      }
    }
    if (a.type === 'key') {
      const keys = parseKeys(a.keys)
      if (!keys.ok) return { ok: false, reason: keys.reason }
      const blocked = blockedKeys(keys)
      if (blocked) return { ok: false, reason: blocked }
    }
    // The person's own hand wins: if they moved the mouse since the last action, nothing more happens until they say to carry on.
    if (this.mouseMoved()) {
      return { ok: false, moved: true, reason: 'The person moved the mouse, so control is paused until they press Continue on the control bar.' }
    }
    const away: DesktopResult = { ok: false, away: true, reason: VOICE_TEXT.otherWindow }
    if (this.wentAway()) return away
    const celesteHasFocus = BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isFocused())
    const refused = refuseForCeleste(a, points, {
      celesteRects: this.celesteRects(),
      celesteHasFocus,
      coveredByOther: (p) => {
        try {
          const top = this.windowsApi().at(p)
          return !!top && top.pid !== process.pid
        } catch {
          return false // Not knowing who is on top counts as Celeste.
        }
      }
    })
    if (refused) return { ok: false, reason: refused, ...(this.byPerson ? { outside: true as const } : {}) }
    const outside = this.refuseForScope(a, points)
    if (outside) return { ok: false, reason: outside, outside: true }
    const goesTo = points.length ? this.windowsApi().at(points.at(-1) as Point) : this.windowsApi().foreground()
    if (goesTo && this.windowsApi().aboveUs(goesTo.pid)) return { ok: false, reason: VOICE_TEXT.admin }
    // Only for the eye, so nothing waits for it.
    if (this.ownBar && points.length && a.type !== 'move') this.voiceBar.reach(points.at(-1) as Point)

    try {
      switch (a.type) {
        case 'move':
          driver.move(points[0] as { x: number; y: number })
          break
        case 'click': {
          driver.move(points[0] as { x: number; y: number })
          await sleep(40)
          // The person has clicked in the field in the meantime, or has pressed Stop.
          if (this.writing) return held
          for (let i = 0; i < a.count; i++) {
            if (i) await sleep(60)
            if (!this.on) return OFF
            driver.button(a.button, true)
            await sleep(25)
            driver.button(a.button, false)
          }
          break
        }
        case 'drag': {
          const [from, to] = points as [{ x: number; y: number }, { x: number; y: number }]
          driver.move(from)
          await sleep(50)
          // Once it is held it goes all the way: letting go halfway could drop something in the wrong place.
          if (!this.on) return OFF
          driver.button('left', true)
          const steps = 12
          try {
            for (let i = 1; i <= steps; i++) {
              driver.move({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps })
              await sleep(12)
            }
          } finally {
            // The button is always let go, or it stays held down on the person's computer.
            driver.button('left', false)
          }
          break
        }
        case 'scroll':
          driver.move(points[0] as { x: number; y: number })
          await sleep(30)
          if (!this.on) return OFF
          driver.wheel(a.dx, a.dy)
          break
        case 'type':
          // The rest of a long text must not land in a window that the person has gone to.
          if (!(await driver.text(a.text, () => !this.on || this.wentAway()))) return this.on ? away : OFF
          break
        case 'key': {
          const keys = parseKeys(a.keys) as Extract<ReturnType<typeof parseKeys>, { ok: true }>
          for (let i = 0; i < (a.times ?? 1); i++) {
            if (i && (!this.on || this.writing)) break
            await driver.keys(keys.mods, keys.key)
          }
          break
        }
      }
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) }
    }
    this.lastCursor = driver.cursor()
    this.actedAt = Date.now()
    return { ok: true }
  }

  private driverOrThrow(): InputDriver {
    if (!this.driver) this.driver = createWindowsDriver()
    return this.driver
  }
}
