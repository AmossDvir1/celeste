import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAUSED_MOUSE, type DesktopBarState, type Rect } from '@shared/desktop'
import type { EarEvents } from '../voice/ear'
import { VOICE_TEXT } from '@shared/voice'
import type { VoiceBarHandlers } from './voice-bar'

interface Rec {
  id: number
  ownerId: number
  pid: number
  title: string
  app: string
  bounds: Rect
  minimized: boolean
  enabled: boolean
}

// The real service, with the screen, the windows, the keyboard hook and the input stood in for. What is checked is what the service
// decides: what it refuses, what it converts, and that it is always possible to stop it.
const s = vi.hoisted(() => {
  interface FakeWindow {
    isDestroyed(): boolean
    isVisible(): boolean
    isMinimized(): boolean
    getBounds(): Rect
    isFocused(): boolean
    setContentProtection(on: boolean): void
    protectedNow: boolean
  }
  return {
    windows: [] as FakeWindow[],
    barWindows: [] as FakeWindow[],
    shortcuts: new Map<string, () => void>(),
    registerOk: true,
    barFails: false,
    bar: null as unknown,
    barHandlers: undefined as undefined | { onStop(): void; onExtend(): void; onResume(): void },
    capture: { shot: { mime: 'image/jpeg' as const, data: 'AAAA', width: 1500, height: 844 }, geometry: { origin: { x: 0, y: 0 }, scaleX: 1.28, scaleY: 1.28, width: 1500, height: 844 } },
    captures: [] as unknown[][],
    calls: [] as string[],
    driverFails: false,
    cursor: { x: 0, y: 0 },
    // What Windows says: the windows topmost first, who has the keyboard, and what is under a click or in the field with the keyboard.
    win: { list: [] as Rec[], fg: null as Rec | null, fields: [{}] as { label?: string; password?: boolean }[], fieldCalls: 0, element: {} as { label?: string; password?: boolean }, elements: [] as { role: string; name: string; bounds: Rect; password?: boolean; on?: boolean }[], byWindow: {} as Record<number, unknown[]>, focusOk: true, focused: 0, admins: [] as number[], shown: {} as Record<number, string>, stuck: false },
    /** Happens between two pieces of a text that is being typed. */
    typing: () => undefined as void,
    voiceBar: { state: null as unknown, last: undefined as string | undefined, keyboard: false, takes: true, dodged: [] as unknown[], reached: [] as unknown[], arrived: 0, well: undefined as boolean | undefined, on: undefined as unknown as VoiceBarHandlers, empty: true, talk: null as unknown, levels: [] as number[] },
    ear: { on: undefined as unknown as EarEvents, windows: [] as FakeWindow[], how: [] as unknown[], why: null as string | null, played: [] as number[], hushed: 0, pressed: 0, closed: 0 },
    held: [] as string[],
    idle: 'active',
    // What is installed, and what starting something does.
    links: { opened: [] as string[], onOpen: () => undefined as void },
    programs: { list: [] as { id: string; name: string }[], started: [] as string[], onStart: () => undefined as void }
  }
})

vi.mock('electron', () => ({
  app: { on: vi.fn(), off: vi.fn() },
  BrowserWindow: { getAllWindows: () => [...s.windows, ...s.barWindows] },
  globalShortcut: {
    register: (key: string, cb: () => void) => {
      if (s.registerOk) s.shortcuts.set(key, cb)
      return s.registerOk
    },
    unregister: (key: string) => void s.shortcuts.delete(key)
  },
  powerMonitor: { getSystemIdleState: () => s.idle },
  shell: {
    openPath: async () => '',
    openExternal: async (url: string) => {
      s.links.opened.push(url)
      s.links.onOpen()
    }
  },
  screen: { dipToScreenRect: (_w: unknown, r: Rect) => r, getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) }
}))

vi.mock('./bar', () => ({
  ControlBar: class {
    constructor(handlers: { onStop(): void; onExtend(): void; onResume(): void }) {
      s.barHandlers = handlers
    }
    windows() {
      return s.barWindows
    }
    isBorder() {
      return false
    }
    async show(state: DesktopBarState) {
      if (s.barFails) throw new Error('no bar')
      s.bar = state
    }
    hide() {
      s.bar = null
      s.barWindows.length = 0
    }
  }
}))

vi.mock('./voice-bar', () => ({
  VoiceBar: class {
    constructor(on: VoiceBarHandlers) {
      s.voiceBar.on = on
    }
    windows() {
      return s.barWindows
    }
    isBorder() {
      return false
    }
    async show(state: DesktopBarState) {
      if (s.barFails) throw new Error('no bar')
      s.voiceBar.state = state
    }
    light = false
    reach(p: unknown) {
      s.voiceBar.reached.push(p)
    }
    arrive() {
      s.voiceBar.arrived++
    }
    hide(last?: string, well?: boolean) {
      s.voiceBar.state = null
      s.voiceBar.last = last
      s.voiceBar.well = well
      if (!last) s.barWindows.length = 0
    }
    async takeKeyboard() {
      s.voiceBar.keyboard = s.voiceBar.takes
      s.calls.push('keyboard to the bar')
      return s.voiceBar.takes
    }
    giveKeyboard() {
      s.voiceBar.keyboard = false
      s.calls.push('keyboard back')
    }
    dodge(p: unknown) {
      s.voiceBar.dodged.push(p)
    }
    async talk(view: unknown) {
      s.voiceBar.talk = view
    }
    level(level: number) {
      s.voiceBar.levels.push(level)
    }
    async isEmpty() {
      return s.voiceBar.empty
    }
  }
}))

vi.mock('../voice/ear', () => ({
  Ear: class {
    constructor(on: EarEvents) {
      s.ear.on = on
    }
    windows() {
      return s.ear.windows
    }
    async set(how: unknown) {
      s.ear.how.push(how)
      return s.ear.why
    }
    async play(piece: Uint8Array) {
      s.ear.played.push(piece.length)
    }
    hush() {
      s.ear.hushed++
    }
    press() {
      s.ear.pressed++
    }
    close() {
      s.ear.closed++
    }
  }
}))

vi.mock('./programs', () => ({
  Programs: class {
    async files() {
      return []
    }
    async prepare() {}
    async find(name: string) {
      const found = s.programs.list.find((p) => p.name === name)
      return found ? { ok: true, ...found } : { ok: false, reason: 'No such program.' }
    }
    async ofSite() {
      return { ok: false, reason: 'No such program.' }
    }
    name(id: string) {
      return s.programs.list.find((p) => p.id === id)?.name
    }
    async start(id: string) {
      s.programs.started.push(id)
      s.programs.onStart()
    }
  }
}))

vi.mock('./screen', () => ({
  capture: async (...args: unknown[]) => {
    s.captures.push(args)
    return s.capture
  },
  displayOf: () => ({ id: 1 })
}))

vi.mock('./windows', () => ({
  createWindowsApi: () => ({
    list: () => s.win.list,
    foreground: () => s.win.fg,
    at: (p: { x: number; y: number }) => s.win.list.find((w) => p.x >= w.bounds.x && p.y >= w.bounds.y && p.x < w.bounds.x + w.bounds.width && p.y < w.bounds.y + w.bounds.height) ?? null,
    idAt: (p: { x: number; y: number }) => s.win.list.find((w) => p.x >= w.bounds.x && p.y >= w.bounds.y && p.x < w.bounds.x + w.bounds.width && p.y < w.bounds.y + w.bounds.height)?.id ?? 0,
    byId: (id: number) => s.win.list.find((w) => w.id === id) ?? null,
    focus: (id: number) => {
      s.win.focused = id
      if (s.win.byWindow[id]) s.calls.push(`focus ${id}`)
      return s.win.focusOk
    },
    arrange: (id: number, how: string) => {
      s.calls.push(`${how} ${id}`)
      if (!s.win.stuck) s.win.shown[id] = { minimize: 'small', maximize: 'large', restore: 'normal' }[how] as string
    },
    shown: (id: number) => s.win.shown[id] ?? 'normal',
    aboveUs: (pid: number) => s.win.admins.includes(pid),
    focusedField: () => s.win.fields[Math.min(s.win.fieldCalls++, s.win.fields.length - 1)] ?? {},
    elementAt: () => s.win.element,
    taskbar: () => (s.win.byWindow[900] ? 900 : 0),
    elementsOf: (id: number) => s.win.byWindow[id] ?? s.win.elements
  })
}))

vi.mock('./driver', async (original) => ({
  ...(await original<typeof import('./driver')>()),
  createWindowsDriver: () => ({
    cursor: () => s.cursor,
    move: (p: { x: number; y: number }) => {
      s.cursor = p
      s.calls.push(`move ${p.x},${p.y}`)
    },
    button: (b: string, down: boolean) => {
      if (s.driverFails && !down) throw new Error('stuck')
      s.calls.push(`${b} ${down ? 'down' : 'up'}`)
    },
    wheel: (dx: number, dy: number) => void s.calls.push(`wheel ${dx},${dy}`),
    text: async (t: string, over: () => boolean) => {
      for (let at = 0; at < t.length; at += 40) {
        if (at) s.typing()
        if (over()) return false
        s.calls.push(`text ${t.slice(at, at + 40)}`)
      }
      return true
    },
    keys: async (mods: string[], key: string) => void s.calls.push(`keys ${[...mods, key].join('+')}`),
    isDown: (key: string) => s.held.includes(key),
    mask: () => void s.calls.push('mask')
  })
}))

import { DesktopService } from './service'

const fakeWindow = (bounds: Rect, focused = false) => ({
  isDestroyed: () => false,
  isVisible: () => true,
  gone: false,
  isMinimized() {
    return this.gone
  },
  isMinimizable: () => true,
  minimize() {
    this.gone = true
  },
  getBounds: () => bounds,
  isFocused: () => focused,
  setContentProtection(on: boolean) {
    this.protectedNow = on
  },
  protectedNow: false
})

// Celeste's window covers the left of the screen; its Allow button is at (500, 400). The bar is at the top.
const CELESTE: Rect = { x: 0, y: 0, width: 900, height: 700 }
const BAR: Rect = { x: 700, y: 12, width: 520, height: 132 }
const state: DesktopBarState = { sessionId: 's1', until: Date.now() + 900_000, lines: [], scope: { kind: 'screen' }, never: [], paused: null }
const rec = (id: number, title: string, app: string, bounds: Rect, over: Partial<Rec> = {}): Rec => ({ id, ownerId: id, pid: 5000 + id, title, app, bounds, minimized: false, enabled: true, ...over })
// Programs, topmost first. Their screen positions are chosen so that a point in the picture (1.28 screen pixels each) lands in only one.
const NOTEPAD = rec(10, 'notes.txt - Notepad', 'notepad', { x: 1000, y: 200, width: 640, height: 480 })
const SAVE_AS = rec(11, 'Save As', 'notepad', { x: 1100, y: 300, width: 300, height: 200 }, { ownerId: 10 })
const BROWSER = rec(20, 'Inbox - Mail', 'chrome', { x: 1000, y: 800, width: 500, height: 200 })
const VAULT = rec(30, 'KeePass', 'keepass', { x: 1700, y: 100, width: 200, height: 300 })
// Where those are in the picture.
const IN_NOTEPAD = { x: 900, y: 300 }
const IN_BROWSER = { x: 900, y: 700 }
const IN_VAULT = { x: 1360, y: 150 }
const scoped = (scope: DesktopBarState['scope'], never: string[] = []): DesktopBarState => ({ ...state, scope, never })

let stops: string[]
let extended: number
let resumed: number
let told: string[][]
let shown: string[]
let service: DesktopService
const call = (method: string, arg?: unknown) => service.handle(method, arg)
// The picture is 1500 wide for a 1920 screen: a point in it is 1.28 screen pixels per picture pixel.
const click = (x: number, y: number) => call('act', { type: 'click', at: { x, y }, button: 'left', count: 1 })

beforeEach(() => {
  s.windows = [fakeWindow(CELESTE)]
  s.barWindows = []
  s.shortcuts.clear()
  s.registerOk = true
  s.barFails = false
  s.bar = null
  s.calls = []
  s.driverFails = false
  stops = []
  extended = 0
  s.captures = []
  s.cursor = { x: 0, y: 0 }
  s.win = { list: [], fg: null, fields: [{}], fieldCalls: 0, element: {}, elements: [], byWindow: {}, focusOk: true, focused: 0, admins: [], shown: {}, stuck: false }
  s.typing = () => undefined
  s.voiceBar = { ...s.voiceBar, state: null, last: undefined, keyboard: false, takes: true, dodged: [], reached: [], arrived: 0, well: undefined, empty: true, talk: null, levels: [] }
  s.ear = { ...s.ear, windows: [], how: [], why: null, played: [], hushed: 0, pressed: 0, closed: 0 }
  s.held = []
  s.idle = 'active'
  s.programs = { list: [], started: [], onStart: () => undefined }
  s.links = { opened: [], onOpen: () => undefined }
  shown = []
  told = []
  resumed = 0
  service = new DesktopService({ stop: (why) => stops.push(why), extend: () => void extended++, resume: () => void resumed++, voice: (what, value) => told.push([what, ...(value === undefined ? [] : [String(value)])]), show: (id) => shown.push(id) })
})

describe('starting', () => {
  it('registers the stop key, hides Celeste’s windows from the screen, and shows the bar', async () => {
    await call('bar', state)
    expect(s.shortcuts.has('Control+Alt+Esc')).toBe(true)
    expect((s.windows[0] as { protectedNow: boolean }).protectedNow).toBe(true)
    expect(s.bar).toEqual(state)
  })

  it('stops control when the key is pressed, and when the bar’s Stop is', async () => {
    await call('bar', state)
    s.shortcuts.get('Control+Alt+Esc')?.()
    s.barHandlers?.onStop()
    s.barHandlers?.onExtend()
    expect(stops).toEqual(['You pressed the stop key.', 'You pressed Stop.'])
    expect(extended).toBe(1)
  })

  it('does not start at all when the stop key is taken by another program', async () => {
    s.registerOk = false
    await expect(call('bar', state)).rejects.toThrow(/stop key/)
    expect(s.bar).toBeNull()
    expect((s.windows[0] as { protectedNow: boolean }).protectedNow).toBe(false)
    expect(await call('act', { type: 'type', text: 'x' })).toMatchObject({ ok: false, reason: 'Control is not on.' })
  })

  it('takes everything down if the bar cannot be shown', async () => {
    s.barFails = true
    await expect(call('bar', state)).rejects.toThrow('no bar')
    expect(s.shortcuts.size).toBe(0)
    expect((s.windows[0] as { protectedNow: boolean }).protectedNow).toBe(false)
  })

  it('takes everything down at the end, and shows Celeste’s windows to the screen again', async () => {
    await call('bar', state)
    await call('bar', null)
    expect(s.shortcuts.size).toBe(0)
    expect(s.bar).toBeNull()
    expect((s.windows[0] as { protectedNow: boolean }).protectedNow).toBe(false)
  })

  it('refuses a bar state that is not a bar state', async () => {
    await expect(call('bar', { sessionId: 1 })).rejects.toThrow(/not valid/)
    await expect(call('nonsense')).rejects.toThrow(/Unknown/)
  })

  it('says why it cannot work on another system', () => {
    const was = process.platform
    Object.defineProperty(process, 'platform', { value: 'linux' })
    try {
      expect(service.unsupported()).toMatch(/Windows/)
    } finally {
      Object.defineProperty(process, 'platform', { value: was })
    }
  })
})

describe('acting', () => {
  beforeEach(async () => {
    await call('bar', state)
    await call('screenshot')
  })

  it('refuses everything while control is not on', async () => {
    await call('bar', null)
    expect(await click(1400, 700)).toMatchObject({ ok: false, reason: 'Control is not on.' })
    await expect(call('screenshot')).rejects.toThrow(/not on/)
    expect(s.calls).toEqual([])
  })

  it('refuses a point before there has been a screenshot to aim in', async () => {
    await call('bar', null)
    await call('bar', state)
    expect(await click(1400, 700)).toMatchObject({ ok: false, reason: expect.stringContaining('Take a screenshot first') })
    expect(s.calls).toEqual([])
  })

  it('converts a point in the picture into a point on the screen, and clicks there', async () => {
    expect(await click(1000, 500)).toEqual({ ok: true })
    expect(s.calls).toEqual(['move 1280,640', 'left down', 'left up'])
  })

  it('double-clicks, right-clicks, scrolls and drags', async () => {
    await call('act', { type: 'click', at: { x: 1000, y: 500 }, button: 'right', count: 2 })
    expect(s.calls).toEqual(['move 1280,640', 'right down', 'right up', 'right down', 'right up'])
    s.calls = []
    await call('act', { type: 'scroll', at: { x: 1000, y: 500 }, dx: 0, dy: 3 })
    expect(s.calls).toEqual(['move 1280,640', 'wheel 0,3'])
    s.calls = []
    await call('act', { type: 'drag', from: { x: 1000, y: 500 }, to: { x: 1100, y: 500 } })
    expect(s.calls[0]).toBe('move 1280,640')
    expect(s.calls[1]).toBe('left down')
    expect(s.calls.at(-1)).toBe('left up')
    expect(s.calls.at(-2)).toBe('move 1408,640')
  })

  it('types and presses keys', async () => {
    expect(await call('act', { type: 'type', text: 'hello' })).toEqual({ ok: true })
    expect(await call('act', { type: 'key', keys: 'ctrl+shift+t' })).toEqual({ ok: true })
    expect(s.calls).toEqual(['text hello', 'keys ctrl+shift+t'])
  })

  it('refuses a point outside the picture', async () => {
    expect(await click(1500, 100)).toMatchObject({ ok: false, reason: expect.stringContaining('outside the screenshot') })
    expect(await click(-5, 100)).toMatchObject({ ok: false })
    expect(s.calls).toEqual([])
  })

  it('refuses an action that is not valid', async () => {
    for (const bad of [{ type: 'click', at: { x: 'a', y: 1 }, button: 'left', count: 1 }, { type: 'type', text: '' }, { type: 'format' }, { type: 'scroll', at: { x: 1, y: 1 }, dx: 0, dy: 999 }, null]) {
      expect(await call('act', bad)).toMatchObject({ ok: false, reason: 'The action was not valid.' })
    }
    expect(s.calls).toEqual([])
  })

  it('never sends the keys that lock the computer or the stop key, even if Core were to ask', async () => {
    for (const keys of ['win+l', 'ctrl+alt+delete', 'ctrl+alt+esc', 'nonsense+key']) {
      expect(await call('act', { type: 'key', keys })).toMatchObject({ ok: false })
    }
    expect(s.calls).toEqual([])
  })

  it('reports a failure of the input, and lets go of the mouse button it held', async () => {
    s.driverFails = true
    const r = await call('act', { type: 'drag', from: { x: 1000, y: 500 }, to: { x: 1100, y: 500 } })
    expect(r).toMatchObject({ ok: false, reason: 'stuck' })
    expect(s.calls).toContain('left down')
  })
})

describe('Celeste’s own windows cannot be used, so the assistant cannot approve for itself or stop itself', () => {
  beforeEach(async () => {
    s.barWindows.push(fakeWindow(BAR))
    await call('bar', state)
    await call('screenshot')
  })

  // The Allow button is at (500, 400) on the screen, which is (390, 312) in the picture.
  it('refuses a click on Celeste’s Allow button', async () => {
    expect(await click(390, 312)).toMatchObject({ ok: false, reason: expect.stringContaining('inside a Celeste window') })
    expect(s.calls).toEqual([])
  })

  it('refuses a click on the bar’s Stop button, a drag into Celeste, a scroll over it and a move onto it', async () => {
    // The bar's Stop button: (1150, 60) on the screen.
    expect(await click(898, 47)).toMatchObject({ ok: false })
    expect(await call('act', { type: 'drag', from: { x: 1200, y: 700 }, to: { x: 390, y: 312 } })).toMatchObject({ ok: false })
    expect(await call('act', { type: 'scroll', at: { x: 390, y: 312 }, dx: 0, dy: 3 })).toMatchObject({ ok: false })
    expect(await call('act', { type: 'move', at: { x: 390, y: 312 } })).toMatchObject({ ok: false })
    expect(s.calls).toEqual([])
  })

  it('refuses typing and keys while a Celeste window has the keyboard', async () => {
    s.windows = [fakeWindow(CELESTE, true)]
    expect(await call('act', { type: 'type', text: 'yes' })).toMatchObject({ ok: false, reason: expect.stringContaining('in front') })
    expect(await call('act', { type: 'key', keys: 'enter' })).toMatchObject({ ok: false, reason: expect.stringContaining('in front') })
    expect(s.calls).toEqual([])
  })

  it('does not count a window that is hidden or minimised, and does not block anything outside', async () => {
    s.windows = [{ ...fakeWindow(CELESTE), isMinimized: () => true }]
    expect(await click(390, 312)).toEqual({ ok: true })
    s.windows = [fakeWindow(CELESTE)]
    expect(await click(1000, 500)).toEqual({ ok: true })
  })

  it('allows a click where another program’s window is in front of Celeste, and refuses it where Celeste is on top', async () => {
    const dialog = rec(40, 'New Document', 'photoshop', { x: 300, y: 200, width: 400, height: 400 })
    const celesteOnTop = rec(41, 'Celeste', 'electron', CELESTE, { pid: process.pid })
    s.win.list = [dialog, celesteOnTop]
    expect(await click(390, 312)).toEqual({ ok: true }) // (500, 400): inside both, the dialog is in front
    expect(s.calls).toContain('left down')
    s.calls = []
    s.win.list = [celesteOnTop, dialog]
    expect(await click(390, 312)).toMatchObject({ ok: false, reason: expect.stringContaining('inside a Celeste window') })
    expect(s.calls).toEqual([])
  })

  it('refuses a drag that ends on Celeste even when it starts on a window in front of it', async () => {
    const dialog = rec(40, 'New Document', 'photoshop', { x: 100, y: 100, width: 300, height: 300 })
    s.win.list = [dialog, rec(41, 'Celeste', 'electron', CELESTE, { pid: process.pid })]
    expect(await call('act', { type: 'drag', from: { x: 150, y: 150 }, to: { x: 390, y: 312 } })).toMatchObject({ ok: false })
    expect(s.calls).toEqual([])
  })

  it('takes a window that opens during control into account at once', async () => {
    s.windows.push(fakeWindow({ x: 1200, y: 400, width: 400, height: 300 }))
    expect(await click(1000, 400)).toMatchObject({ ok: false })
  })
})

describe('closing', () => {
  it('tells Core to end control, once, and only if it is on', async () => {
    service.stopAll('You closed Celeste.')
    expect(stops).toEqual([])
    await call('bar', state)
    service.stopAll('You closed Celeste.')
    service.stopAll('again')
    expect(stops).toEqual(['You closed Celeste.'])
    expect(s.bar).toBeNull()
    expect(s.shortcuts.size).toBe(0)
  })

  it('takes the bar down when Core goes away', async () => {
    await call('bar', state)
    service.reset()
    expect(s.bar).toBeNull()
    expect(s.shortcuts.size).toBe(0)
    expect(stops).toEqual([])
  })

  it('knows which windows are its own, so closing the last of Celeste’s is noticed', async () => {
    const bar = fakeWindow(BAR)
    s.barWindows.push(bar)
    await call('bar', state)
    expect(service.owns(bar as never)).toBe(true)
    expect(service.owns(s.windows[0] as never)).toBe(false)
  })
})

describe('Stop is at once, also when Core is busy with something else', () => {
  it('nothing more is pressed, typed, opened or shown, until Core has taken the bar away', async () => {
    s.programs.list = [{ id: 'calc', name: 'Calculator' }]
    await call('bar', state)
    await call('screenshot')
    s.barHandlers?.onStop()
    const off = { ok: false, reason: 'Control is not on.' }
    expect(await click(1300, 200)).toEqual(off)
    expect(await call('act', { type: 'type', text: 'x' })).toEqual(off)
    expect(await call('open', { id: 'calc' })).toMatchObject({ ok: false })
    s.win.list = [NOTEPAD]
    expect(await call('focus', { id: 10 })).toEqual(off)
    // Core had sent this before it heard of the Stop.
    s.bar = null
    await call('bar', { ...state, lines: ['Clicked'] })
    expect(s.bar).toBeNull()
    expect(s.calls).toEqual([])
    expect(s.programs.started).toEqual([])
    // The stop key does it again, for whoever is in doubt.
    s.shortcuts.get('Control+Alt+Esc')?.()
    expect(stops).toEqual(['You pressed Stop.', 'You pressed the stop key.'])
    await call('bar', null)
    await call('bar', state)
    expect(await call('act', { type: 'type', text: 'x' })).toEqual({ ok: true })
  })

  it('a click whose button is not down yet is not made, and neither is a drag, a turn of the wheel or a second click', async () => {
    const at = { x: 1300, y: 200 }
    const late: [object, string[]][] = [
      [{ type: 'click', at, button: 'left', count: 1 }, ['move 1664,256']],
      [{ type: 'scroll', at, dx: 0, dy: 3 }, ['move 1664,256']],
      [{ type: 'drag', from: at, to: { x: 1300, y: 300 } }, ['move 1664,256']]
    ]
    for (const [action, done] of late) {
      s.calls = []
      await call('bar', state)
      await call('screenshot')
      const landing = call('act', action)
      s.barHandlers?.onStop()
      expect(await landing).toMatchObject({ ok: false })
      expect(s.calls).toEqual(done)
      await call('bar', null)
    }
    s.calls = []
    await call('bar', state)
    await call('screenshot')
    const landing = call('act', { type: 'click', at, button: 'left', count: 2 })
    await vi.waitFor(() => expect(s.calls).toContain('left up'))
    s.barHandlers?.onStop()
    await landing
    expect(s.calls.filter((c) => c === 'left down')).toHaveLength(1)
  })

  it('the rest of a long text is not typed', async () => {
    await call('bar', state)
    s.typing = () => s.barHandlers?.onStop()
    expect(await call('act', { type: 'type', text: 'a'.repeat(200) })).toMatchObject({ ok: false })
    expect(s.calls).toEqual([`text ${'a'.repeat(40)}`])
  })

  it('a computer that locks or goes to sleep is the same, and nothing happens when nobody has control', async () => {
    service.stopNow('The computer was locked.')
    expect(stops).toEqual([])
    await call('bar', state)
    service.stopNow('The computer was locked.')
    expect(stops).toEqual(['The computer was locked.'])
    expect(await call('act', { type: 'type', text: 'x' })).toMatchObject({ ok: false })
  })
})

describe('a program that runs as an administrator', () => {
  it('is not clicked or typed into: Windows would drop that and say nothing', async () => {
    s.win.list = [NOTEPAD, BROWSER]
    s.win.fg = NOTEPAD
    s.win.admins = [NOTEPAD.pid]
    await call('bar', state)
    await call('screenshot')
    const no = { ok: false, reason: VOICE_TEXT.admin }
    expect(await click(IN_NOTEPAD.x, IN_NOTEPAD.y)).toEqual(no)
    expect(await call('act', { type: 'type', text: 'x' })).toEqual(no)
    expect(s.calls).toEqual([])
    expect(await click(IN_BROWSER.x, IN_BROWSER.y)).toEqual({ ok: true })
  })
})

describe('scope: one window, one program, or the whole screen', () => {
  const act = (kind: 'click' | 'type' | 'key', at = IN_NOTEPAD) =>
    kind === 'click' ? call('act', { type: 'click', at, button: 'left', count: 1 }) : kind === 'type' ? call('act', { type: 'type', text: 'hello' }) : call('act', { type: 'key', keys: 'enter' })

  beforeEach(() => {
    s.win.list = [SAVE_AS, NOTEPAD, BROWSER, VAULT]
    s.win.fg = NOTEPAD
  })

  describe('a window', () => {
    beforeEach(async () => {
      await call('bar', scoped({ kind: 'window', id: 10, title: NOTEPAD.title, app: 'notepad' }))
      await call('screenshot')
    })

    it('clicks inside it, and types while it has the keyboard', async () => {
      expect(await act('click')).toEqual({ ok: true })
      expect(await act('type')).toEqual({ ok: true })
      expect(await act('key')).toEqual({ ok: true })
    })

    it('refuses a click on another window, and says which and why', async () => {
      const r = await act('click', IN_BROWSER)
      expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('Inbox - Mail') })
      expect(r).toMatchObject({ reason: expect.stringContaining('outside what you were given') })
      expect(s.calls).toEqual([])
    })

    it('refuses a click where there is no window at all', async () => {
      expect(await act('click', { x: 100, y: 800 })).toMatchObject({ ok: false, reason: expect.stringContaining('not in any window') })
    })

    it('refuses a drag that ends outside, and a scroll over another window', async () => {
      expect(await call('act', { type: 'drag', from: IN_NOTEPAD, to: IN_BROWSER })).toMatchObject({ ok: false })
      expect(await call('act', { type: 'scroll', at: IN_BROWSER, dx: 0, dy: 3 })).toMatchObject({ ok: false })
      expect(s.calls).toEqual([])
    })

    it('allows a dialog the window opened, which is owned by it', async () => {
      expect(await act('click', { x: 1000, y: 300 })).toEqual({ ok: true }) // (1280, 384): inside Save As
      s.win.fg = SAVE_AS
      expect(await act('type')).toEqual({ ok: true })
    })

    it('refuses typing and keys while another window has the keyboard', async () => {
      s.win.fg = BROWSER
      expect(await act('type')).toMatchObject({ ok: false, reason: expect.stringContaining('The keyboard') })
      expect(await act('key')).toMatchObject({ ok: false })
      expect(s.calls).toEqual([])
    })

    it('refuses everything when the window has been closed', async () => {
      s.win.list = [BROWSER]
      expect(await act('click')).toMatchObject({ ok: false, reason: expect.stringContaining('has been closed') })
      await expect(call('screenshot')).rejects.toThrow(/is closed/)
    })

    it('takes a picture of the window only, with everything else painted over', async () => {
      s.captures = []
      await call('screenshot')
      const [, crop, redaction] = s.captures[0] as [unknown, Rect, { base: string; layers: { rect: Rect; show: boolean }[] }]
      // The window and the dialog it owns, as one box.
      expect(crop).toEqual({ x: 1000, y: 200, width: 640, height: 480 })
      expect(redaction.base).toBe('hide')
      // Bottom to top, so what is in front paints over what is behind. Only the window and its dialog are shown.
      expect(redaction.layers.map((l) => l.show)).toEqual([false, false, true, true])
      expect(redaction.layers[0]).toMatchObject({ rect: VAULT.bounds })
    })

    it('says so when the window is minimized instead of giving a picture of nothing', async () => {
      s.win.list = [{ ...NOTEPAD, minimized: true }, BROWSER]
      await expect(call('screenshot')).rejects.toThrow(/minimized or not open/)
    })
  })

  describe('a program', () => {
    beforeEach(async () => {
      await call('bar', scoped({ kind: 'app', app: 'notepad' }))
      await call('screenshot')
    })

    it('allows all its windows and nothing else', async () => {
      expect(await act('click')).toEqual({ ok: true })
      expect(await act('click', IN_BROWSER)).toMatchObject({ ok: false })
    })

    it('takes a picture of the whole display with the other programs painted over', async () => {
      s.captures = []
      await call('screenshot')
      const [, crop, redaction] = s.captures[0] as [unknown, unknown, { base: string; layers: { show: boolean }[] }]
      expect(crop).toBeUndefined()
      expect(redaction.base).toBe('hide')
      expect(redaction.layers.filter((l) => l.show).length).toBe(2)
    })
  })

  describe('the never list', () => {
    it('refuses a program on it even when the whole screen was given', async () => {
      await call('bar', scoped({ kind: 'screen' }, ['keepass']))
      await call('screenshot')
      expect(await act('click', IN_VAULT)).toMatchObject({ ok: false, reason: expect.stringContaining('never controlled') })
      expect(await act('click')).toEqual({ ok: true })
      s.win.fg = VAULT
      expect(await act('type')).toMatchObject({ ok: false })
    })

    it('matches a word in a window title too, in any case', async () => {
      await call('bar', scoped({ kind: 'screen' }, ['INBOX']))
      await call('screenshot')
      expect(await act('click', IN_BROWSER)).toMatchObject({ ok: false })
    })

    it('paints it over in the picture of the whole screen, and leaves the rest', async () => {
      await call('bar', scoped({ kind: 'screen' }, ['keepass']))
      s.captures = []
      await call('screenshot')
      const [, , redaction] = s.captures[0] as [unknown, unknown, { base: string; layers: { rect: Rect; show: boolean }[] }]
      expect(redaction.base).toBe('show')
      expect(redaction.layers).toEqual([{ rect: VAULT.bounds, show: false }])
    })

    it('has no redaction at all when the screen is given and the list is empty', async () => {
      await call('bar', scoped({ kind: 'screen' }))
      s.captures = []
      await call('screenshot')
      expect((s.captures[0] as unknown[])[2]).toBeUndefined()
    })

    it('is checked when the person changes it in Settings, at the next update of the bar', async () => {
      await call('bar', scoped({ kind: 'screen' }))
      await call('screenshot')
      expect(await act('click', IN_VAULT)).toEqual({ ok: true })
      await call('bar', scoped({ kind: 'screen' }, ['keepass']))
      expect(await act('click', IN_VAULT)).toMatchObject({ ok: false })
    })
  })

  describe('the list of windows and bringing one to the front', () => {
    beforeEach(() => {
      s.win.list = [NOTEPAD, BROWSER, VAULT, rec(40, 'Celeste', 'electron', { x: 0, y: 0, width: 900, height: 700 }, { pid: process.pid })]
    })

    it('leaves out Celeste’s own windows and the never list, and says which is in front', async () => {
      const list = (await call('windows', { never: ['keepass'] })) as { id: number; focused: boolean }[]
      expect(list.map((w) => w.id)).toEqual([10, 20])
      expect(list.find((w) => w.id === 10)?.focused).toBe(true)
    })

    it('only lists what is inside the scope while control is on', async () => {
      await call('bar', scoped({ kind: 'app', app: 'chrome' }))
      expect(((await call('windows', { never: [] })) as { id: number }[]).map((w) => w.id)).toEqual([20])
    })

    it('brings a window of the scope to the front', async () => {
      await call('bar', scoped({ kind: 'screen' }))
      expect(await call('focus', { id: 20 })).toEqual({ ok: true, title: 'Inbox - Mail', app: 'chrome' })
      expect(s.win.focused).toBe(20)
    })

    it('refuses a window outside the scope, a never-list window, a Celeste window and one that is gone', async () => {
      await call('bar', scoped({ kind: 'window', id: 10, title: NOTEPAD.title, app: 'notepad' }, ['keepass']))
      expect(await call('focus', { id: 20 })).toMatchObject({ ok: false, reason: expect.stringContaining('outside what you were given') })
      await call('bar', scoped({ kind: 'screen' }, ['keepass']))
      expect(await call('focus', { id: 30 })).toMatchObject({ ok: false, reason: expect.stringContaining('never controlled') })
      expect(await call('focus', { id: 40 })).toMatchObject({ ok: false, reason: expect.stringContaining('Celeste') })
      expect(await call('focus', { id: 99 })).toMatchObject({ ok: false })
      expect(s.win.focused).toBe(0)
    })

    it('says so when Windows will not bring it forward', async () => {
      await call('bar', scoped({ kind: 'screen' }))
      s.win.focusOk = false
      expect(await call('focus', { id: 20 })).toMatchObject({ ok: false, reason: expect.stringContaining('did not bring') })
      // Windows needs a moment while another window is on its way out.
      setTimeout(() => (s.win.focusOk = true), 100)
      expect(await call('focus', { id: 20 })).toMatchObject({ ok: true })
    })

    it('does nothing while control is not on', async () => {
      expect(await call('focus', { id: 20 })).toMatchObject({ ok: false, reason: 'Control is not on.' })
    })
  })
})

describe('elements: exact positions from Windows instead of aiming at a picture', () => {
  const SAVE = { role: 'button', name: 'Save', bounds: { x: 1100, y: 300, width: 100, height: 40 } }
  const OFFSCREEN = { role: 'button', name: 'Far', bounds: { x: 5000, y: 300, width: 100, height: 40 } }
  const PASSWORD = { role: 'password field', name: '', bounds: { x: 1100, y: 400, width: 100, height: 40 }, password: true }
  beforeEach(async () => {
    await call('bar', state)
    s.win.list = [NOTEPAD, BROWSER]
    s.win.fg = NOTEPAD
    s.win.elements = [SAVE, OFFSCREEN, PASSWORD]
  })

  it('needs a screenshot first, and control to be on', async () => {
    expect(await call('elements', {})).toMatchObject({ ok: false, reason: expect.stringContaining('screenshot first') })
    await call('bar', null)
    expect(await call('elements', {})).toMatchObject({ ok: false, reason: 'Control is not on.' })
  })

  it('numbers the elements of the window in front, in the picture’s pixels, leaving out what is off the picture', async () => {
    await call('screenshot')
    const r = (await call('elements', {})) as { ok: true; elements: unknown[]; window: string; width: number }
    expect(r.ok).toBe(true)
    expect(r.elements).toEqual([
      { id: 1, role: 'button', name: 'Save', x: 898, y: 250 },
      { id: 2, role: 'password field', name: '', x: 898, y: 328 }
    ])
    expect(r.window).toContain('notepad')
  })

  it('turns a number into the point it is at, and the click lands on it', async () => {
    await call('screenshot')
    await call('elements', {})
    const at = (await call('resolve', { id: 1 })) as { ok: true; at: { x: number; y: number } }
    expect(at.ok).toBe(true)
    expect(await call('act', { type: 'click', at: at.at, button: 'left', count: 1 })).toEqual({ ok: true })
    expect(s.calls[0]).toBe('move 1150,320')
  })

  it('does not know a number that was not listed, or a list from before the window moved', async () => {
    await call('screenshot')
    expect(await call('resolve', { id: 1 })).toMatchObject({ ok: false, reason: expect.stringContaining('desktop_elements again') })
    await call('elements', {})
    expect(await call('resolve', { id: 9 })).toMatchObject({ ok: false })
    s.win.list = [{ ...NOTEPAD, bounds: { ...NOTEPAD.bounds, x: 1010 } }, BROWSER]
    expect(await call('resolve', { id: 1 })).toMatchObject({ ok: false, reason: expect.stringContaining('moved') })
  })

  it('leaves out what another window covers', async () => {
    await call('screenshot')
    s.win.list = [SAVE_AS, NOTEPAD]
    const r = (await call('elements', {})) as { ok: true; elements: unknown[] }
    expect(r.elements).toEqual([])
  })

  it('will not read Celeste’s windows, the never list, or a window outside the scope', async () => {
    await call('screenshot')
    const own = rec(1, 'Celeste', 'celeste', { x: 0, y: 0, width: 500, height: 500 }, { pid: process.pid })
    s.win.list = [own, NOTEPAD, BROWSER, VAULT]
    expect(await call('elements', { window: 1 })).toMatchObject({ ok: false, reason: expect.stringContaining('off limits') })
    await call('bar', { ...state, never: ['keepass'] })
    expect(await call('elements', { window: 30 })).toMatchObject({ ok: false, reason: expect.stringContaining('never controlled') })
    await call('bar', scoped({ kind: 'app', app: 'notepad' }))
    expect(await call('elements', { window: 20 })).toMatchObject({ ok: false, reason: expect.stringContaining('outside what you were given') })
  })

  it('forgets the list when control ends', async () => {
    await call('screenshot')
    await call('elements', {})
    await call('bar', null)
    await call('bar', state)
    await call('screenshot')
    expect(await call('resolve', { id: 1 })).toMatchObject({ ok: false })
  })
})

describe('what is under an action', () => {
  beforeEach(async () => {
    s.win.list = [NOTEPAD]
    await call('bar', state)
    await call('screenshot')
    s.win.fieldCalls = 0 // the picture asked once already
  })

  it('tells what a click would press', async () => {
    s.win.element = { label: 'Delete', password: false }
    expect(await call('inspect', { type: 'click', at: IN_NOTEPAD, button: 'left', count: 1 })).toEqual({ label: 'Delete', password: false })
  })

  it('looks twice at the field that has the keyboard before typing, because a page only describes itself when asked', async () => {
    s.win.fields = [{}, { label: 'Password', password: true }]
    expect(await call('inspect', { type: 'type', text: 'x' })).toEqual({ password: true, label: 'Password' })
    expect(s.win.fieldCalls).toBe(2)
  })

  it('says it is not a password field when neither look says so', async () => {
    s.win.fields = [
      { label: 'Name', password: false },
      { label: 'Name', password: false }
    ]
    expect(await call('inspect', { type: 'type', text: 'x' })).toMatchObject({ password: false })
  })

  it('looks at the field for Enter and Space, and at nothing for other keys and moves', async () => {
    s.win.fields = [{ label: 'Send' }]
    expect(await call('inspect', { type: 'key', keys: 'enter' })).toEqual({ label: 'Send' })
    expect(await call('inspect', { type: 'key', keys: 'ctrl+c' })).toEqual({})
    expect(await call('inspect', { type: 'move', at: IN_NOTEPAD })).toEqual({})
    expect(await call('inspect', { nonsense: true })).toEqual({})
  })

  it('answers nothing while control is not on', async () => {
    await call('bar', null)
    expect(await call('inspect', { type: 'type', text: 'x' })).toEqual({})
  })
})

describe('when the person moves the mouse', () => {
  beforeEach(async () => {
    await call('bar', state)
    await call('screenshot')
    await click(1000, 500)
  })

  it('holds the next action back and says why, so Core can pause', async () => {
    s.cursor = { x: s.cursor.x + 200, y: s.cursor.y }
    s.calls = []
    expect(await click(1000, 500)).toMatchObject({ ok: false, moved: true })
    expect(s.calls).toEqual([])
  })

  it('holds back typing too: the person is using the computer', async () => {
    s.cursor = { x: 5, y: 700 }
    expect(await call('act', { type: 'type', text: 'x' })).toMatchObject({ ok: false, moved: true })
  })

  it('does not take a small shift of the pointer for the person', async () => {
    s.cursor = { x: s.cursor.x + 6, y: s.cursor.y }
    expect(await click(1000, 500)).toEqual({ ok: true })
  })

  it('carries on from where the mouse is when the person presses Continue', async () => {
    s.cursor = { x: 5, y: 700 }
    expect(await click(1000, 500)).toMatchObject({ moved: true })
    s.barHandlers?.onResume()
    expect(resumed).toBe(1)
    expect(await click(1000, 500)).toEqual({ ok: true })
  })

  it('forgets where the mouse was when control ends, so the next time starts clean', async () => {
    await call('bar', null)
    s.cursor = { x: 5, y: 700 }
    await call('bar', state)
    await call('screenshot')
    expect(await click(1000, 500)).toEqual({ ok: true })
  })
})

describe('a person who controls a window in their own words', () => {
  const mine: DesktopBarState = { ...state, sessionId: 'voice-1', scope: { kind: 'window', id: 10, title: 'notes.txt - Notepad', app: 'notepad' }, voice: { kind: 'ready' } }
  const at = (name: string, x: number, y: number, over: object = {}) => ({ role: 'button', name, bounds: { x: x - 10, y: y - 5, width: 20, height: 10 }, ...over })
  const names = async (begins = false) => {
    const r = (await call('names', { begins })) as { ok: boolean; things?: { name: string }[] }
    return r.things?.map((x) => x.name)
  }
  beforeEach(async () => {
    s.windows = []
    s.win.list = [NOTEPAD, BROWSER]
    s.win.fg = NOTEPAD
    s.win.byWindow = { 10: [at('Save', 1100, 300), at('Open', 1200, 300)], 20: [at('Private', 1100, 850)] }
    await call('bar', mine)
  })
  const press = (x = 1100, y = 300) => call('act', { type: 'click', at: { x, y }, button: 'left', count: 1 })

  it('has its own bar, the same stop key, and no phone can watch', async () => {
    expect(s.voiceBar.state).toMatchObject({ voice: { kind: 'ready' } })
    expect(s.bar).toBeNull()
    s.shortcuts.get('Control+Alt+Esc')?.()
    expect(stops).toEqual(['You pressed the stop key.'])
    await expect(call('watch.start', { phoneId: 'p1', offer: 'v=0 a real offer', servers: [] })).rejects.toThrow(/not using the computer/)
    await expect(call('bar', { ...mine, voice: { kind: 'nonsense' } })).rejects.toThrow(/not valid/)
  })

  describe('from their phone', () => {
    const away: DesktopBarState = { ...mine, by: 'Galaxy S24' }
    beforeEach(() => call('bar', away))

    it('says which phone, has no field, and that phone may watch', async () => {
      expect(s.voiceBar.state).toMatchObject({ by: 'Galaxy S24' })
      await call('field', { back: false })
      expect([s.voiceBar.keyboard, told]).toEqual([false, []])
      // It gets as far as the picture itself, which is not there in a test.
      const why = await call('watch.start', { phoneId: 'p1', offer: 'v=0 a real offer', servers: [] }).catch(String)
      expect(why).not.toMatch(/not using the computer/)
    })

    it('leaves the window where it is when somebody moved the mouse, until it goes on', async () => {
      await names(true)
      await press()
      s.cursor = { x: 5, y: 5 }
      s.win.focused = 0
      s.win.fg = BROWSER
      expect(await call('names', { begins: true })).toEqual({ ok: false, closed: false, moved: true })
      expect(await press()).toMatchObject({ ok: false })
      expect(s.win.focused).toBe(0)
      await call('bar', { ...away, paused: PAUSED_MOUSE })
      expect(await call('names', { begins: true })).toMatchObject({ moved: true })
      // Continue was pressed on the phone, so it is Core that says it.
      await call('bar', away)
      expect(await names(true)).toEqual(['Save', 'Open'])
      expect(s.win.focused).toBe(10)
      expect(await press()).toEqual({ ok: true })
    })

    it('knows whether the computer is locked', async () => {
      expect(await call('locked')).toBe(false)
      s.idle = 'locked'
      expect(await call('locked')).toBe(true)
    })
  })

  it('shows a question and Gemini’s own words as they are', async () => {
    for (const voice of [{ kind: 'asking', heard: 'x', label: 'Notes', question: 'Write “x” in “Notes” and press Enter?' }, { kind: 'asking', heard: 'yes', label: '', question: 'Which one?', options: ['A', 'B'], chat: 'c1', says: 'now' }, { kind: 'done', heard: 'x', done: ['A'], said: 'It is on.' }]) {
      await call('bar', { ...mine, voice })
      expect((s.voiceBar.state as { voice?: unknown }).voice).toEqual(voice)
    }
  })

  it('clicks a row beside the button that is in it', async () => {
    s.win.byWindow[10] = [at('Blue Train', 1200, 400, { role: 'list item', bounds: { x: 1100, y: 380, width: 200, height: 40 } }), at('Play', 1200, 400, { bounds: { x: 1180, y: 385, width: 40, height: 30 } })]
    const got = (await call('names', { begins: false })) as { things: { name: string; x: number }[] }
    expect(got.things.find((t) => t.name === 'Play')?.x).toBe(1200)
    expect(got.things.find((t) => t.name === 'Blue Train')?.x).toBe(1160)
  })

  it('gives the names in the chosen window only, with their places on the screen and the state of a switch, without a picture', async () => {
    s.win.byWindow[10] = [at('Save', 1100, 300), at('Sound', 1200, 300, { on: true }), at('', 1300, 300), at('Volume', 1300, 330, { role: 'slider' }), at('', 1300, 360, { role: 'password field', password: true })]
    expect(await call('names', { begins: false })).toEqual({
      ok: true,
      things: [
        { id: 1, name: 'Save', x: 1100, y: 300 },
        { id: 2, name: 'Sound', x: 1200, y: 300, on: true }
      ],
      middle: { x: 1320, y: 440 }
    })
    expect(s.captures).toEqual([])
  })

  it('leaves out what is behind another window, but not what is behind the bar', async () => {
    s.win.list = [rec(77, 'Chat', 'chat', { x: 1190, y: 290, width: 40, height: 40 }), rec(78, 'bar', 'celeste', { x: 1090, y: 290, width: 40, height: 40 }, { pid: process.pid }), NOTEPAD]
    s.barWindows = [{ ...fakeWindow({ x: 1090, y: 290, width: 40, height: 40 }), getNativeWindowHandle: () => Buffer.from([78, 0, 0, 0, 0, 0, 0, 0]) } as never]
    expect(await names()).toEqual(['Save'])
  })

  it('counts things with one name from the top, and takes a row and the link in it for one', async () => {
    s.win.byWindow[10] = [at('More', 1100, 400), at('Mail', 1200, 350, { bounds: { x: 1150, y: 330, width: 100, height: 40 } }), at('Mail', 1200, 350), at('More', 1300, 300)]
    expect((await call('names', { begins: false })) as object).toMatchObject({ things: [{ name: 'More', y: 300 }, { name: 'Mail' }, { name: 'More', y: 400 }] })
  })

  it('on the whole computer reads the window with the keyboard, whatever else lies on top all the time', async () => {
    const video = rec(77, 'Small video', 'player', { x: 1500, y: 700, width: 200, height: 100 })
    // Windows leaves this one there after a notification.
    const old = rec(78, 'New notification', 'shellexperiencehost', { x: 1524, y: 1032, width: 396, height: 0 })
    s.win.byWindow[77] = [at('Pause', 1600, 750)]
    await call('bar', { ...mine, scope: { kind: 'screen' } })
    s.win.list = [old, video, NOTEPAD, BROWSER]
    expect(await names()).toEqual(['Save', 'Open'])
    await call('field', { back: true })
    expect(told).toEqual([['opened']])
    // The bar has the keyboard now, and it is still about that window.
    s.win.fg = null
    expect(await names()).toEqual(['Save', 'Open'])
    s.voiceBar.on.onClose()
    // Nobody has it: then it is the topmost that can be seen.
    expect(await names()).toEqual(['Pause'])
  })

  it('reads the dialog, and only that, while it holds its window', async () => {
    s.win.list = [SAVE_AS, { ...NOTEPAD, enabled: false }]
    s.win.byWindow[11] = [at('OK', 1200, 400)]
    expect(await call('names', { begins: false })).toMatchObject({ ok: true, things: [{ id: 1, name: 'OK', x: 1200, y: 400, dialog: true }] })
  })

  it('reads a tool window together with its window', async () => {
    s.win.list = [{ ...SAVE_AS, title: 'Tools', bounds: { x: 1150, y: 380, width: 100, height: 60 } }, NOTEPAD]
    s.win.byWindow[11] = [at('Brush', 1200, 400)]
    expect(await names()).toEqual(['Brush', 'Save', 'Open'])
  })

  it('brings the window to the front for a new command only', async () => {
    s.win.fg = BROWSER
    await names(false)
    expect(s.win.focused).toBe(0)
    await names(true)
    expect(s.win.focused).toBe(10)
  })

  it('says it when the window has gone, and not when it cannot be read at the moment', async () => {
    s.win.list = [{ ...NOTEPAD, enabled: false }]
    expect(await call('names', { begins: false })).toEqual({ ok: false, closed: false })
    s.win.list = [BROWSER]
    expect(await call('names', { begins: false })).toEqual({ ok: false, closed: true })
  })

  it('presses at the place on the screen, and has the bar go out of the way', async () => {
    expect(await press()).toEqual({ ok: true })
    expect(s.calls).toEqual(['move 1100,300', 'left down', 'left up'])
    expect(s.voiceBar.dodged).toEqual([{ x: 1100, y: 300 }])
  })

  it('says what takes text, also when it has no name', async () => {
    s.win.byWindow[10] = [at('Search', 1100, 300, { role: 'dropdown', field: true }), at('', 1200, 300, { role: 'text field', field: true })]
    expect(await call('names', { begins: false })).toMatchObject({ things: [{ name: 'Search', field: true }, { name: 'Text field', field: true }] })
  })

  it('writes, presses keys and scrolls in the window, and presses nothing outside it', async () => {
    expect(await call('act', { type: 'type', text: 'hello' })).toEqual({ ok: true })
    expect(await call('act', { type: 'key', keys: 'enter' })).toEqual({ ok: true })
    expect(await call('act', { type: 'scroll', at: { x: 1100, y: 300 }, dx: 0, dy: 6 })).toEqual({ ok: true })
    expect(s.calls).toEqual(['text hello', 'keys enter', 'move 1100,300', 'wheel 0,6'])
    s.calls = []
    expect(await press(1100, 850)).toMatchObject({ ok: false, outside: true })
    // The keyboard is in another program now.
    s.win.fg = BROWSER
    expect(await call('act', { type: 'type', text: 'hello' })).toMatchObject({ ok: false, outside: true })
    expect(await call('act', { type: 'key', keys: 'enter' })).toMatchObject({ ok: false, outside: true })
    expect(s.calls).toEqual([])
  })

  it('sees a mouse that was moved during a command, and forgets it when a new one begins or the person answers', async () => {
    await press()
    s.cursor = { x: 5, y: 5 }
    expect(await press()).toMatchObject({ ok: false, moved: true })
    await names(true)
    expect(await press()).toEqual({ ok: true })
    s.cursor = { x: 5, y: 5 }
    s.voiceBar.on.onAnswer(true)
    expect(told).toEqual([['yes']])
    expect(await press()).toEqual({ ok: true })
  })

  describe('another window comes to the front', () => {
    /** So much later: whatever happens now has nothing to do with the last press. */
    const later = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ms)
    beforeEach(async () => {
      await names(true)
    })
    afterEach(() => void vi.restoreAllMocks())

    it('the person went there, so nothing more is pressed, and their next command begins anew', async () => {
      expect(await press()).toEqual({ ok: true })
      later(2_000)
      s.win.fg = BROWSER
      await names()
      s.calls = []
      expect(await press()).toEqual({ ok: false, away: true, reason: VOICE_TEXT.otherWindow })
      expect(await call('act', { type: 'type', text: 'x' })).toMatchObject({ ok: false, away: true })
      expect(s.calls).toEqual([])
      await names(true)
      expect(await press()).toEqual({ ok: true })
    })

    it('a window of Celeste counts as another one, but not the bar', async () => {
      later(2_000)
      s.win.fg = rec(40, 'Celeste', 'celeste', CELESTE, { pid: process.pid })
      expect(await press()).toMatchObject({ ok: false, away: true })
      s.barWindows = [{ ...fakeWindow({ x: 0, y: 0, width: 10, height: 10 }), getNativeWindowHandle: () => Buffer.from([40, 0, 0, 0, 0, 0, 0, 0]) } as never]
      expect(await press()).toEqual({ ok: true })
    })

    it('what was pressed has opened it: that is not the person', async () => {
      await press()
      s.win.fg = BROWSER
      await names()
      expect(await press()).toEqual({ ok: true })
    })

    it('it was never in front, or they looked somewhere else before they said Yes', async () => {
      later(2_000)
      s.win.fg = BROWSER
      s.voiceBar.on.onAnswer(true)
      expect(await press()).toEqual({ ok: true })
      s.win.focusOk = false
      await names(true)
      expect(await press()).toEqual({ ok: true })
    })

    it('the rest of a long text does not land there', async () => {
      s.calls = []
      later(2_000)
      s.typing = () => void (s.win.fg = BROWSER)
      expect(await call('act', { type: 'type', text: 'a'.repeat(100) })).toMatchObject({ ok: false, away: true })
      expect(s.calls).toEqual([`text ${'a'.repeat(40)}`])
    })
  })

  it('says that the program runs as an administrator, instead of an empty list', async () => {
    s.win.admins = [NOTEPAD.pid]
    expect(await call('names', { begins: true })).toEqual({ ok: false, closed: false, admin: true })
  })

  describe('the field', () => {
    beforeEach(async () => {
      await names(true)
      s.calls = []
    })

    it('gets the keyboard, and nothing is pressed until it is given back to the window', async () => {
      s.voiceBar.on.onOpen()
      expect(await press()).toMatchObject({ ok: false, writing: true })
      expect(s.voiceBar.keyboard).toBe(true)
      s.voiceBar.on.onClose()
      expect(s.calls).toEqual(['keyboard to the bar', 'keyboard back', 'focus 10'])
      expect(told).toEqual([['opened'], ['closed']])
      expect(await press()).toEqual({ ok: true })
    })

    it('opens again after a command, but not when the person went somewhere else or moved the mouse', async () => {
      await press()
      s.win.fg = BROWSER
      await call('field', { back: true })
      expect(told).toEqual([])
      s.win.fg = NOTEPAD
      s.cursor = { x: 500, y: 500 }
      await call('field', { back: true })
      expect(told).toEqual([])
      s.cursor = { x: 1100, y: 300 }
      await call('field', { back: true })
      expect(told).toEqual([['opened']])
      expect(s.voiceBar.keyboard).toBe(true)
    })

    it('gives the keyboard back before the sentence is told', async () => {
      await call('field', { back: false })
      s.voiceBar.on.onWrite('open settings')
      expect(s.calls.slice(-2)).toEqual(['keyboard back', 'focus 10'])
      expect(told).toEqual([['opened'], ['write', 'open settings']])
    })

    it('waits for the press that is on its way, and holds one back that has not landed', async () => {
      const landing = press()
      s.voiceBar.on.onOpen() // the mouse is there, the button is not down yet
      expect(await landing).toMatchObject({ ok: false, writing: true })
      await new Promise((r) => setTimeout(r, 0))
      expect(s.calls).toEqual(['move 1100,300', 'keyboard to the bar'])
    })

    it('leaves the keyboard where the person went', async () => {
      await call('field', { back: false })
      s.calls = []
      s.voiceBar.on.onLost()
      expect(s.calls).toEqual(['keyboard back'])
      expect(told.at(-1)).toEqual(['went'])
    })

    it('does not hold the presses back when the bar did not get the keyboard', async () => {
      s.voiceBar.takes = false
      await call('field', { back: false })
      expect(told).toEqual([['opened'], ['closed']])
      expect(await press()).toEqual({ ok: true })
    })

    it('gives the keyboard back at the end, and does not open after it', async () => {
      await call('field', { back: false })
      s.calls = []
      await call('bar', null)
      expect(s.calls).toEqual(['keyboard back', 'focus 10'])
      s.voiceBar.on.onOpen()
      expect(told).toEqual([['opened']])
    })
  })

  it('keeps the last words when it is told twice that it is over', async () => {
    s.barWindows = [fakeWindow(BAR)]
    await call('bar', { last: 'You pressed Stop.' })
    await call('bar', null)
    expect(s.voiceBar.last).toBe('You pressed Stop.')
    expect(await call('names', { begins: true })).toEqual({ ok: false, closed: false })
    expect(await press()).toMatchObject({ ok: false })
  })

  it('is not there for an assistant: no names, no field', async () => {
    await call('bar', null)
    await call('bar', state)
    expect(await call('names', { begins: true })).toEqual({ ok: false, closed: false })
    await call('field', { back: false })
    expect(told).toEqual([])
    expect(await call('act', { type: 'type', text: 'hello' })).toEqual({ ok: true })
  })
})

describe('a big task that the person gave to an assistant', () => {
  const working = { kind: 'working', heard: 'tidy my downloads', done: ['Taking a first look…'] }
  const job = { ...state, sessionId: 'chat-1', job: working } as DesktopBarState
  const waits = { ...job, job: { kind: 'paused', heard: 'tidy my downloads', text: 'I have a question for you in Celeste.', go: 'show' } } as DesktopBarState
  const minimized = () => s.windows.map((w) => w.isMinimized())
  const at = (name: string, x: number, y: number, over: object = {}) => ({ role: 'button', name, bounds: { x: x - 10, y: y - 5, width: 20, height: 10 }, ...over })
  beforeEach(async () => {
    s.win.list = [NOTEPAD, BROWSER]
    s.win.fg = NOTEPAD
    await call('bar', job)
    await call('screenshot')
  })

  it('has the star’s bar, and Celeste makes room', async () => {
    expect(s.voiceBar.state).toMatchObject({ job: working })
    expect(s.bar).toBeNull()
    expect(s.voiceBar.arrived).toBe(1)
    expect(minimized()).toEqual([true])
    expect(s.shortcuts.has('Control+Alt+Esc')).toBe(true)
  })

  it('the star reaches for what is clicked', async () => {
    await click(IN_NOTEPAD.x, IN_NOTEPAD.y)
    expect(s.voiceBar.reached).toEqual([{ x: 1152, y: 384 }])
  })

  it('shows Celeste for a question, and takes it away again when that was answered', async () => {
    await call('bar', waits)
    s.voiceBar.on.onShow('chat-1')
    expect(shown).toEqual(['chat-1'])
    ;(s.windows[0] as unknown as { gone: boolean }).gone = false
    await call('bar', waits)
    expect(minimized()).toEqual([false])
    await call('bar', job)
    expect(minimized()).toEqual([true])
  })

  it('the same for a question that the bar shows itself: then the mouse is where they left it', async () => {
    const asking = { ...job, job: { kind: 'asking', heard: 'x', label: '', question: 'Press “Send”?', chat: 'chat-1' } } as DesktopBarState
    await click(IN_NOTEPAD.x, IN_NOTEPAD.y)
    await call('bar', asking)
    s.voiceBar.on.onShow('chat-1')
    ;(s.windows[0] as unknown as { gone: boolean }).gone = false
    await call('bar', asking)
    expect(minimized()).toEqual([false])
    s.cursor = { x: 5, y: 5 }
    await call('bar', job)
    expect(minimized()).toEqual([true])
    expect(await click(IN_NOTEPAD.x, IN_NOTEPAD.y)).toEqual({ ok: true })
  })

  it('leaves Celeste alone when the person opened it themself', async () => {
    ;(s.windows[0] as unknown as { gone: boolean }).gone = false
    await call('bar', waits)
    await call('bar', job)
    expect(minimized()).toEqual([false])
  })

  it('says goodbye as something finished, or not', async () => {
    await call('bar', { last: 'All tidy.', well: true })
    expect(s.voiceBar).toMatchObject({ last: 'All tidy.', well: true })
  })

  it('finds something by its name in the window in front, in the picture’s pixels', async () => {
    s.win.byWindow = { 10: [at('Save', 1100, 300), at('Row', 1200, 300), at('Row', 1200, 400)], 20: [at('Private', 1100, 850)] }
    const save = (await call('find', { name: 'save' })) as { ok: boolean; at: { x: number; y: number } }
    expect(save.ok).toBe(true)
    expect(Math.round(save.at.x)).toBe(859)
    expect(Math.round(save.at.y)).toBe(234)
    expect(await call('find', { name: 'Row' })).toMatchObject({ ok: false, reason: expect.stringContaining('2 things are called “Row”') })
    expect(await call('find', { name: 'Private' })).toMatchObject({ ok: false, missing: true })
  })

  it('finds it without a picture before that', async () => {
    await call('bar', null)
    s.win.list = [NOTEPAD]
    s.win.byWindow = { 10: [at('Save', 1100, 300)] }
    await call('bar', job)
    expect(await call('find', { name: 'Save' })).toMatchObject({ ok: true })
  })

  it('opens a program and gives the window that came', async () => {
    s.programs.list = [{ id: 'c', name: 'Calculator' }]
    s.programs.onStart = () => {
      s.win.list = [rec(77, 'Calculator', 'calculatorapp', { x: 100, y: 100, width: 300, height: 400 }), ...s.win.list]
      s.win.fg = s.win.list[0] ?? null
    }
    expect(await call('program', { name: 'Calculator' })).toEqual({ ok: true, id: 'c', name: 'Calculator' })
    expect(await call('open', { id: 'c' })).toEqual({ ok: true, window: 77, title: 'Calculator', app: 'calculatorapp' })
    expect(await call('open', { id: 'something else' })).toMatchObject({ ok: false })
    expect(s.programs.started).toEqual(['c'])
  })

  it('opens an address in their browser: a new window, the one that is there, or one that was behind', async () => {
    const edge = (title: string) => rec(80, title, 'msedge', { x: 0, y: 0, width: 900, height: 700 })
    s.links.onOpen = () => {
      s.win.list = [edge('Inbox'), ...s.win.list]
      s.win.fg = s.win.list[0] ?? null
    }
    expect(await call('openAddress', { url: 'https://mail.example.com/' })).toEqual({ ok: true, window: 80, title: 'Inbox', app: 'msedge' })
    // It is in front already, and only shows something else.
    s.links.onOpen = () => {
      s.win.list = [edge('Calendar'), ...s.win.list.slice(1)]
      s.win.fg = s.win.list[0] ?? null
    }
    expect(await call('openAddress', { url: 'https://calendar.example.com/' })).toMatchObject({ ok: true, window: 80, title: 'Calendar' })
    // It stays behind another program, which is not taken for it.
    s.win.fg = s.win.list.find((w) => w.app === 'notepad') ?? null
    s.links.onOpen = () => undefined
    expect(await call('openAddress', { url: 'https://example.com/' })).toMatchObject({ ok: true, window: 80, app: 'msedge' })
    expect(s.links.opened).toEqual(['https://mail.example.com/', 'https://calendar.example.com/', 'https://example.com/'])
  }, 15_000)

  it('opens a page of the settings and waits for its window, also when that is in front already', async () => {
    s.links.onOpen = () => {
      s.win.list = [rec(81, 'Settings', 'ApplicationFrameHost', { x: 0, y: 0, width: 900, height: 700 }), ...s.win.list.filter((w) => w.id !== 81)]
      s.win.fg = s.win.list[0] ?? null
    }
    expect(await call('device', { what: 'settings', to: 'wifi' })).toEqual({})
    const at = Date.now()
    expect(await call('device', { what: 'settings', to: 'display' })).toEqual({})
    expect(Date.now() - at).toBeLessThan(1_500)
    expect(s.links.opened).toEqual(['ms-settings:network-wifi', 'ms-settings:display'])
    expect(await call('device', { what: 'time' })).toEqual({ at: expect.stringMatching(/^\d{4}-/) })
    // Only what is known: it can never become an address of somebody else's choice.
    await expect(call('device', { what: 'settings', to: 'wifi&run=x' })).rejects.toThrow()
    await expect(call('device', { what: 'volume', to: 500 })).rejects.toThrow()
    await call('bar', null)
    await call('bar', { ...job, scope: { kind: 'app', app: 'notepad' } })
    expect(await call('device', { what: 'time' })).toBeNull()
  }, 15_000)

  it('opens no address while it has one window, and nothing that is none', async () => {
    await expect(call('openAddress', { url: 'file:///C:/x' })).rejects.toThrow()
    await call('bar', null)
    await call('bar', { ...job, scope: { kind: 'app', app: 'notepad' } })
    expect(await call('openAddress', { url: 'https://example.com/' })).toMatchObject({ ok: false, reason: expect.stringContaining('whole screen') })
    expect(s.links.opened).toEqual([])
  })

  it('never opens a program that is on the never list, or any while it has one window', async () => {
    s.programs.list = [{ id: 'k', name: 'KeePass' }]
    await call('bar', { ...job, never: ['keepass'] })
    expect(await call('program', { name: 'KeePass' })).toMatchObject({ ok: false, reason: expect.stringContaining('never controlled') })
    await call('bar', null)
    await call('bar', { ...job, scope: { kind: 'app', app: 'notepad' } })
    expect(await call('program', { name: 'KeePass' })).toMatchObject({ ok: false, reason: expect.stringContaining('whole screen') })
    expect(await call('open', { id: 'k' })).toMatchObject({ ok: false })
    expect(s.programs.started).toEqual([])
  })
})

describe('quick things on the whole computer', () => {
  const mine = (over: object = {}): DesktopBarState => ({ ...state, scope: { kind: 'screen' }, voice: { kind: 'ready' }, ...over }) as DesktopBarState
  const button = (name: string, x: number) => ({ role: 'button', name, bounds: { x, y: 1040, width: 40, height: 40 } })
  const chrome = () => rec(60, 'News - Google Chrome', 'chrome', { x: 0, y: 0, width: 900, height: 700 })
  const spotify = (over: object = {}) => ({ ...rec(61, 'Miles Davis - So What', 'spotify', { x: 100, y: 100, width: 900, height: 700 }), ...over })
  /** The taskbar has been read, and what is under the mouse is `label`. */
  const ready = async (label: string | undefined, windows = [chrome(), spotify()]) => {
    s.win.list = windows
    s.win.fg = windows[0] ?? null
    s.win.byWindow = { 900: [button('Google Chrome - 1 running window pinned', 500), button('Spotify - 1 running window pinned', 560), button('Calculator pinned', 620)], 60: [{ role: 'button', name: 'Reload', bounds: { x: 10, y: 10, width: 20, height: 20 } }] }
    s.win.element = label ? { label } : {}
    await call('bar', mine())
    await new Promise((r) => setTimeout(r, 450))
  }

  it('gives the names in whatever is in front, and which program that is, and brings nothing there', async () => {
    await ready(undefined)
    s.calls.length = 0
    expect(await call('names', { begins: true })).toMatchObject({ ok: true, front: 'chrome', things: [{ name: 'Reload' }] })
    expect(s.win.focused).toBe(0)
    // Only that a new command begins: nothing is read for it.
    expect(await call('names', { begins: true, light: true })).toEqual({ ok: true, things: [] })
    s.win.list = [{ ...chrome(), minimized: true }]
    s.win.fg = null
    expect(await call('names', { begins: true })).toEqual({ ok: true, things: [] })
    s.win.list = []
    // No window is no reason to stop.
    expect(await call('names', { begins: true })).toEqual({ ok: true, things: [] })
    expect(s.win.focused).toBe(0)
  })

  it('brings a program that is open to the front with a click on its button in the taskbar', async () => {
    await ready('Spotify - 1 running window pinned')
    const found = (await call('program', { name: 'Spotify' })) as { id: string }
    expect(found).toMatchObject({ ok: true, name: 'Spotify' })
    const p = call('open', found)
    setTimeout(() => (s.win.fg = s.win.list[1] ?? null), 60)
    expect(await p).toMatchObject({ ok: true, window: 61, app: 'spotify' })
    expect(s.calls.join(' ')).toContain('580,1060')
    expect(s.win.focused).toBe(0)
    expect(s.programs.started).toEqual([])
    // It is in front now: a click there would hide it.
    s.calls.length = 0
    expect(await call('open', found)).toMatchObject({ ok: true, same: true })
    expect(s.calls).toEqual([])
  })

  it('goes there without the taskbar when its button is not where it was, or stands for several windows', async () => {
    await ready('Something else')
    s.calls.length = 0
    expect(await call('open', { id: 'open:Spotify' })).toMatchObject({ ok: true, window: 61 })
    expect(s.win.focused).toBe(61)
    expect(s.calls.join(' ')).not.toContain('1060')
    await call('bar', null)
    s.win.focused = 0
    await ready('Spotify - 2 running windows pinned', [chrome(), spotify(), { ...spotify(), id: 62, ownerId: 62 }])
    s.calls.length = 0
    expect(await call('open', { id: 'open:Spotify' })).toMatchObject({ ok: true, window: 61 })
    expect(s.win.focused).toBe(61)
    expect(s.calls.join(' ')).not.toContain('1060')
  })

  it('makes one window small or large, by its program or its title or the one in front, and no other', async () => {
    await ready(undefined, [chrome(), spotify()])
    s.calls.length = 0
    s.win.shown = {}
    expect(await call('arrange', { how: 'minimize', program: 'Spotify' })).toEqual({ ok: true, app: 'Spotify' })
    expect(await call('arrange', { how: 'minimize', program: 'Spotify' })).toEqual({ ok: true, app: 'Spotify', same: true })
    expect(await call('arrange', { how: 'maximize' })).toEqual({ ok: true, app: 'chrome' })
    expect(await call('arrange', { how: 'restore', program: 'Miles Davis' })).toEqual({ ok: true, app: 'Miles Davis' })
    expect(s.calls.filter((c) => /^(minimize|maximize|restore)/.test(c))).toEqual(['minimize 61', 'maximize 60', 'restore 61'])
    s.win.stuck = true
    expect(await call('arrange', { how: 'minimize', program: 'Chrome' })).toMatchObject({ ok: false })
    s.win.stuck = false
    s.programs.list = []
    expect(await call('arrange', { how: 'minimize', program: 'Paint' })).toMatchObject({ ok: false, reason: expect.stringMatching(/No window of “Paint” is open\. These are: chrome, spotify/) })
    await expect(call('arrange', { how: 'close' })).rejects.toThrow()
  })

  it('an address stands for the program that is open, but never for the browser itself', async () => {
    await ready(undefined, [chrome(), spotify({ title: 'Trip to Rome - Adobe Lightroom Classic', app: 'lightroom' })])
    expect(await call('program', { name: 'lightroom', of: ['lightroom', 'adobe'] })).toEqual({ ok: true, id: 'window:61', name: 'Adobe Lightroom Classic' })
    s.programs.list = []
    expect(await call('program', { name: 'google', of: ['google'] })).toMatchObject({ ok: false })
  })

  it('switches to the other window of a program, and says when there is none', async () => {
    const word = (id: number, title: string) => rec(id, title, 'winword', { x: 0, y: 0, width: 900, height: 700 })
    await ready(undefined, [word(70, 'Letter - Word'), chrome(), word(71, 'Report - Word')])
    const other = await call('program', { name: 'Word', other: true })
    expect(other).toEqual({ ok: true, id: 'window:71', name: 'Word' })
    expect(await call('open', other as object)).toMatchObject({ ok: true, window: 71, there: true })
    expect(s.win.focused).toBe(71)
    // And back again, from the one that is in front now.
    s.win.list = [word(71, 'Report - Word'), word(70, 'Letter - Word'), chrome()]
    s.win.fg = s.win.list[0] ?? null
    expect(await call('program', { name: 'Word', other: true })).toMatchObject({ id: 'window:70' })
    expect(await call('program', { name: 'Google Chrome', other: true })).toMatchObject({ ok: false, reason: expect.stringContaining('Only one window') })
    // It was closed in between.
    s.win.list = [chrome()]
    expect(await call('open', { id: 'window:70' })).toMatchObject({ ok: false })
  })

  it('switches to a window by what is in its title, but a program of that name comes first', async () => {
    const excel = rec(72, 'Budget 2027.xlsx - Excel', 'excel', { x: 0, y: 0, width: 900, height: 700 })
    const shell = rec(73, 'npm run budget', 'windowsterminal', { x: 0, y: 0, width: 900, height: 700 })
    await ready(undefined, [chrome(), shell, excel])
    // Every word counts, so that nothing is taken for something else.
    expect(await call('program', { name: 'the old budget' })).toMatchObject({ ok: false })
    expect(await call('program', { name: 'the budget' })).toMatchObject({ ok: true, id: 'window:72' })
    expect(await call('program', { name: 'budget' })).toEqual({ ok: true, id: 'window:72', name: 'budget' })
    expect(await call('open', { id: 'window:72' })).toMatchObject({ ok: true, window: 72 })
    expect(s.win.focused).toBe(72)
    expect(await call('program', { name: 'bud' })).toMatchObject({ ok: false })
    s.programs.list = [{ id: 'b', name: 'Budget' }]
    expect(await call('program', { name: 'Budget' })).toEqual({ ok: true, id: 'b', name: 'Budget' })
    // One that is never controlled is not found by its title either.
    s.programs.list = []
    await call('bar', mine({ never: ['excel'] }))
    expect(await call('program', { name: 'budget' })).toMatchObject({ ok: false })
  })

  it('starts one that is not open, with its button when it has one', async () => {
    s.programs.list = [{ id: 'calc', name: 'Calculator' }, { id: 'paint', name: 'Paint' }]
    await ready('Calculator pinned')
    const comes = (id: number, title: string, app: string) => () => {
      s.win.list = [rec(id, title, app, { x: 0, y: 0, width: 300, height: 400 }), ...s.win.list]
      s.win.fg = s.win.list[0] ?? null
    }
    setTimeout(comes(77, 'Calculator', 'calculatorapp'), 150)
    expect(await call('open', (await call('program', { name: 'Calculator' })) as object)).toMatchObject({ ok: true, window: 77 })
    expect([s.programs.started, s.calls.join(' ').includes('640,1060')]).toEqual([[], true])
    s.programs.onStart = comes(78, 'Untitled - Paint', 'mspaint')
    expect(await call('open', (await call('program', { name: 'Paint' })) as object)).toMatchObject({ ok: true, window: 78 })
    expect(s.programs.started).toEqual(['paint'])
  })

  it('a program in which anything can be done is found by its real name, so that it is asked about', async () => {
    s.programs.list = [{ id: 'wt', name: 'Terminal' }]
    await ready(undefined, [chrome(), rec(63, 'PowerShell', 'windowsterminal', { x: 0, y: 0, width: 300, height: 400 })])
    expect(await call('program', { name: 'Terminal' })).toEqual({ ok: true, id: 'wt', name: 'Terminal' })
    // And one on the never list is not found among the open ones either.
    await call('bar', mine({ never: ['spotify'] }))
    s.win.list = [chrome(), spotify()]
    expect(await call('program', { name: 'Spotify' })).toMatchObject({ ok: false })
  })

  it('while it is the assistant’s turn the names can still be read, and its points are the picture’s again', async () => {
    await ready(undefined)
    await call('bar', mine({ turn: 'task' }))
    expect(await call('names', { begins: false })).toMatchObject({ ok: true, front: 'chrome' })
    expect(await call('act', { type: 'click', at: { x: 5, y: 5 }, button: 'left', count: 1 })).toMatchObject({ ok: false, reason: expect.stringContaining('screenshot first') })
    await call('bar', mine())
    expect(await call('act', { type: 'click', at: { x: 5, y: 5 }, button: 'left', count: 1 })).toEqual({ ok: true })
  })

  it('presses a key as often as is asked for', async () => {
    await ready(undefined)
    s.calls.length = 0
    await call('act', { type: 'key', keys: 'volumedown', times: 3 })
    expect(s.calls.filter((c) => c.includes('volumedown'))).toHaveLength(3)
    await expect(call('act', { type: 'key', keys: 'volumedown', times: 5000 })).resolves.toMatchObject({ ok: false })
  })
})

describe('talking', () => {
  const how = { how: 'free', muted: false, can: true }
  const mine = (over: object = {}): DesktopBarState => ({ ...state, voice: { kind: 'ready' }, ...over }) as DesktopBarState

  it('the microphone is only there while the person’s own bar is, and never for an assistant that asked by itself', async () => {
    await call('ear', how)
    await call('bar', state)
    await call('ear', how)
    await call('ear.play', new Uint8Array(4))
    expect(s.ear).toMatchObject({ how: [], played: [] })
    await call('bar', null)
    await call('bar', mine())
    s.ear.why = 'No microphone.'
    expect(await call('ear', how)).toBe('No microphone.')
    await call('ear.play', new Uint8Array(4))
    expect(s.ear).toMatchObject({ how: [how], played: [4] })
    await expect(call('ear', { how: 'shout' })).rejects.toThrow(/not valid/)
    const before = s.ear.closed
    await call('bar', null)
    expect(s.ear.closed).toBe(before + 1)
  })

  it('Stop closes the microphone at once, and so does a Core that went away', async () => {
    await call('bar', mine())
    await call('ear', how)
    const before = s.ear.closed
    s.voiceBar.on.onStop()
    expect(s.ear.closed).toBe(before + 1)
    // Core did not know of it yet.
    expect(await call('ear', how)).toBeNull()
    await call('ear.play', new Uint8Array(4))
    s.voiceBar.on.onOpen()
    expect(s.ear).toMatchObject({ how: [how], played: [] })
    expect(told).toEqual([])
    expect(await call('names', { begins: true })).toEqual({ ok: false, closed: false })
    await call('bar', { last: 'You pressed Stop.' })
    await call('bar', mine())
    const again = s.ear.closed
    service.reset()
    expect(s.ear.closed).toBe(again + 1)
    expect(await call('act', { type: 'type', text: 'x' })).toMatchObject({ ok: false })
  })

  it('what is heard goes to Core, and how it stands to the bar', async () => {
    await call('bar', mine())
    s.ear.on.talk()
    s.ear.on.sound(new Uint8Array([1, 2]))
    s.ear.on.finish()
    s.ear.on.mute()
    s.voiceBar.on.onHow()
    s.voiceBar.on.onMic()
    s.ear.on.level(0.5)
    s.ear.on.view({ ...how, how: 'free', key: null, hears: true, says: false })
    expect(told).toEqual([['talk'], ['sound', '1,2'], ['finish'], ['mute'], ['how']])
    expect(s.ear.pressed).toBe(1)
    expect(s.voiceBar.levels).toEqual([0.5])
    expect(s.voiceBar.talk).toMatchObject({ hears: true })
  })

  it('a tap of the key puts the cursor in the field, with the whole computer too', async () => {
    s.win.list = [NOTEPAD]
    s.win.fg = NOTEPAD
    await call('bar', mine())
    s.ear.on.tap()
    await vi.waitFor(() => expect(told).toContainEqual(['opened']))
    expect(s.voiceBar.keyboard).toBe(true)
    // Something was said instead: the field closes when nothing is written in it.
    s.voiceBar.empty = false
    await call('field', { back: true, leave: true })
    expect(s.voiceBar.keyboard).toBe(true)
    s.voiceBar.empty = true
    await call('field', { back: true, leave: true })
    expect(told.at(-1)).toEqual(['closed'])
  })

  it('nothing is clicked while they still hold the talk key', async () => {
    s.win.list = [NOTEPAD]
    s.win.fg = NOTEPAD
    await call('bar', mine({ scope: { kind: 'window', id: 10, title: 'notes.txt', app: 'notepad' } }))
    await call('names', { begins: true })
    s.held = ['ctrl']
    expect(await call('act', { type: 'type', text: 'x' })).toMatchObject({ ok: false, writing: true })
    s.held = []
    expect(await call('act', { type: 'type', text: 'x' })).toMatchObject({ ok: true })
  })

  it('the computer passes from the person to an assistant and back under the same bar', async () => {
    s.win.list = [NOTEPAD]
    s.win.fg = NOTEPAD
    const minimized = () => (s.windows[0] as unknown as { gone: boolean }).gone
    await call('bar', mine())
    expect(minimized()).toBe(true)
    const closed = s.ear.closed
    await call('bar', { ...state, job: { kind: 'working', heard: 'x', done: [] } })
    expect(await click(900, 300)).toMatchObject({ ok: false, reason: expect.stringContaining('Take a screenshot first') })
    await call('screenshot')
    expect(await click(900, 300)).toMatchObject({ ok: true })
    await call('bar', mine({ voice: { kind: 'done', heard: 'x', done: [], said: 'It is there.', chat: 's1' } }))
    expect(s.voiceBar.state).toMatchObject({ voice: { chat: 's1' } })
    expect(s.ear.closed).toBe(closed)
    // What the assistant had seen is not the next one's.
    await call('bar', { ...state, job: { kind: 'working', heard: 'y', done: [] } })
    expect(await click(900, 300)).toMatchObject({ ok: false, reason: expect.stringContaining('Take a screenshot first') })
  })
})

describe('the tabs of a browser', () => {
  it('every close button comes with its tab, and the open one is marked', async () => {
    const strip = ['Apples', 'Berries'].flatMap((name, i) => [
      { role: 'tab', name, open: i === 1, bounds: { x: 100 + i * 200, y: 10, width: 200, height: 40 } },
      { role: 'button', name: 'Close tab', bounds: { x: 270 + i * 200, y: 20, width: 16, height: 16 } }
    ])
    s.win.list = [rec(60, 'Berries - Edge', 'msedge', { x: 0, y: 0, width: 900, height: 700 })]
    s.win.fg = s.win.list[0] ?? null
    s.win.byWindow = { 60: strip }
    await call('bar', { ...state, scope: { kind: 'screen' }, voice: { kind: 'ready' } })
    const seen = (await call('names', { begins: true })) as { front: string; title: string; things: object[] }
    expect(seen).toMatchObject({ front: 'msedge', title: 'Berries - Edge' })
    expect(seen.things).toMatchObject([{ name: 'Apples', tab: false }, { name: 'Close tab', of: 'Apples' }, { name: 'Berries', tab: true }, { name: 'Close tab', of: 'Berries' }])
    expect(JSON.stringify(seen.things)).not.toMatch(/role|bounds/)
  })
})
