// A person at the test: the keys they hold while they talk, the small bar that tells them what to say, and their microphone.
import { app, BrowserWindow, globalShortcut, ipcMain, screen, session } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { RATE, speechBounds } from './voice.mjs'

const here = import.meta.dirname
const now = () => performance.now()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const TAP_MS = 300 // let go sooner than this, it was a tap
const TAIL_MS = 80 // the sound of the last word is still on its way when the keys are let go
const LONGEST_MS = 30_000
const VK = { control: 0x11, alt: 0x12, shift: 0x10, space: 0x20, f24: 0x87 }

export class Stopped extends Error {}

/**
 * The talk key. Windows tells when it goes down (a global shortcut, so nothing else that is typed is ever seen) but not when it is let go,
 * so from then on the state of these keys is asked every 10 ms.
 */
export class TalkKey {
  #down = null
  #held = false

  /** Takes the first of `wanted` that no other program has. */
  constructor(wanted, { pretend = false } = {}) {
    const koffi = createRequire(import.meta.url)('koffi')
    const user32 = koffi.load('user32.dll')
    this.stateOf = user32.func('int16 __stdcall GetAsyncKeyState(int vk)')
    const RECT = koffi.struct('SPKRECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' })
    koffi.struct('SPKGUI', { cbSize: 'uint32', flags: 'uint32', active: 'intptr', focus: 'intptr', capture: 'intptr', menuOwner: 'intptr', moveSize: 'intptr', caret: 'intptr', rcCaret: RECT })
    this.guiSize = koffi.sizeof('SPKGUI')
    this.guiInfo = user32.func('bool __stdcall GetGUIThreadInfo(uint32 thread, _Inout_ SPKGUI *info)')
    this.threadOf = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr h, _Out_ uint32 *pid)')
    this.layoutOf = user32.func('intptr __stdcall GetKeyboardLayout(uint32 thread)')
    this.taken = []
    for (const keys of wanted) {
      if (globalShortcut.register(keys, () => this.#pressed())) { this.keys = keys; break }
      this.taken.push(keys)
    }
    if (!this.keys) throw new Error(`Other programs already use ${wanted.join(' and ')}. Try another with --key, such as --key=Control+Alt+T`)
    this.vks = this.keys.split('+').map((k) => VK[k.toLowerCase()] ?? k.toUpperCase().charCodeAt(0))
    this.label = this.keys.replace('Control', 'Ctrl')
    if (pretend) this.press = user32.func('void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr extra)')
  }

  #pressed() {
    if (this.#held || !this.#down) return // Windows repeats it while it is held
    this.#held = true
    const down = this.#down
    this.#down = null
    down(now())
  }
  /** Resolves with the moment the keys go down. */
  down() { return new Promise((resolve) => { this.#down = resolve }) }
  /** Resolves with the moment the first of the keys is let go. */
  async up() {
    const limit = now() + LONGEST_MS
    while (now() < limit && this.vks.every((vk) => this.stateOf(vk) & 0x8000)) await sleep(10)
    const at = now()
    this.#held = false
    return at
  }
  /** Resolves when none of the keys is down any more: only then may something be clicked, or it would be a Ctrl+click. */
  async free() {
    const started = now()
    while (now() - started < 3000 && this.vks.some((vk) => this.stateOf(vk) & 0x8000)) await sleep(5)
    return now() - started
  }

  /** What the talk key might disturb in the program in front: the window, an open menu, the place of the keyboard, its language. */
  look(api) {
    const front = api.foreground()?.id ?? 0
    const thread = front ? this.threadOf(front, [0]) : 0
    const g = { cbSize: this.guiSize, flags: 0, active: 0, focus: 0, capture: 0, menuOwner: 0, moveSize: 0, caret: 0, rcCaret: { left: 0, top: 0, right: 0, bottom: 0 } }
    this.guiInfo(thread, g)
    // 4: a menu is open, 16: a pop-up menu. A program that draws its own menus shows only as "the keyboard moved".
    return { window: front, menu: (g.flags & (4 | 16)) !== 0, keyboard: `${g.focus} ${JSON.stringify(api.focusedField())}`, language: String(this.layoutOf(thread)) }
  }
  close() { globalShortcut.unregisterAll() }
}

/** The names of what changed between two looks. What was in them is not kept. */
export const changed = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k])

/** The bar: always on top, and it can never have the keyboard, as Celeste's own. */
export class Bar {
  #pressed = null
  #sound = null

  async open({ microphone }) {
    const { workArea } = screen.getPrimaryDisplay()
    this.area = workArea
    // Only this window, and only the microphone.
    session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => done(wc === this.win?.webContents && permission === 'media' && !details.mediaTypes?.includes('video')))
    this.win = new BrowserWindow({ ...this.#place(190), frame: false, resizable: false, focusable: false, alwaysOnTop: true, skipTaskbar: true, show: false, webPreferences: { preload: join(here, 'bar-preload.cjs'), sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } })
    this.win.setAlwaysOnTop(true, 'screen-saver')
    ipcMain.on('bar-press', (_e, id) => {
      if (id === 'stop') this.stopped = true
      const p = this.#pressed
      this.#pressed = null
      p?.(id)
    })
    ipcMain.on('bar-sound', (_e, piece) => this.#sound?.(new Int16Array(piece.buffer, piece.byteOffset, piece.byteLength / 2)))
    await this.win.loadFile(join(here, 'bar.html'))
    this.win.showInactive()
    this.handle = Number(this.win.getNativeWindowHandle().readBigUInt64LE())
    if (!microphone) return
    const opened = new Promise((resolve) => ipcMain.once('bar-microphone', (_e, r) => resolve(r)))
    this.win.webContents.send('microphone', { rate: RATE })
    const r = await Promise.race([opened, sleep(15_000).then(() => ({ error: 'it did not answer in 15 seconds' }))])
    if (r.error) throw new Error(`The microphone could not be opened: ${r.error}. Look in Windows Settings, Privacy & security, Microphone: “Let desktop apps access your microphone” must be on.`)
    this.microphone = r
  }
  #place(height) { return { width: 640, height, x: Math.round(this.area.x + (this.area.width - 640) / 2), y: this.area.y + this.area.height - height - 12 } }

  /** `view`: { part, big, small, state, buttons: [{ id, label }], list: [{ id, label }] }. */
  show(view) {
    this.view = view
    this.win.setBounds(this.#place(view.list ? 460 : 190))
    this.win.webContents.send('show', view)
  }
  state(state, small) { this.show({ ...this.view, state, small: small ?? this.view.small }) }
  /** Resolves with the button that is pressed. Stop ends the test, wherever it is. */
  async pressed() {
    const id = this.stopped ? 'stop' : await new Promise((resolve) => { this.#pressed = resolve })
    if (id === 'stop') throw new Stopped()
    return id
  }
  ask(view) { this.show(view); return this.pressed() }
  /** While `take` is a function it gets the sound. Otherwise the sound does not leave the bar's own page. */
  record(take) {
    this.#sound = take
    this.win.webContents.send('record', !!take)
  }
  close() { this.win?.destroy() }
}

export class Person {
  constructor({ bar, key, api, pretend }) { Object.assign(this, { bar, key, api, pretend }) }

  /** The keys go down, and up again. `sure` runs once it is certain that this is no tap. Null when Skip was pressed instead. */
  async #hold(view, { down, sure } = {}) {
    this.bar.show({ state: 'ready', buttons: [{ id: 'skip', label: 'Skip' }, { id: 'stop', label: 'Stop the test' }], ...view })
    await this.key.free()
    if (this.pretend) this.pretend(this.key, sure ? 'talk' : 'tap')
    const began = await Promise.race([this.key.down(), this.bar.pressed().then(() => null)])
    if (began === null) return null
    down?.()
    const timer = sure && setTimeout(sure, Math.max(0, began + TAP_MS - now()))
    const before = this.api && this.key.look(this.api)
    const letGo = await this.key.up()
    clearTimeout(timer)
    return { began, letGo, tap: letGo - began < TAP_MS, before }
  }
  async #disturbed(before) {
    if (!before) return undefined
    await sleep(250)
    return changed(before, this.key.look(this.api))
  }

  /** Asks for one short tap, and tells what it disturbed in the program in front. Null when it was skipped. */
  async tap(view) {
    for (let again = false; ; again = true) {
      const h = await this.#hold({ ...view, big: `Tap ${this.key.label}: down and up again at once`, small: again ? 'That was too long for a tap. Once more, quicker.' : 'Do not say anything yet. This checks whether the program behind minds these keys.' })
      if (!h) return null
      if (h.tap) return { ms: Math.round(h.letGo - h.began), disturbed: await this.#disturbed(h.before) }
    }
  }

  /** Waits until the person has held the keys and said it, and sends the sound while they talk. Null when it was skipped. */
  async say(live, view) {
    for (let again = false; ; again = true) {
      const pieces = []
      let told = false
      const h = await this.#hold({ ...view, small: again ? `That was too short. Hold ${this.key.label} while you talk.` : view.small }, {
        down: () => {
          this.bar.state('listening')
          this.bar.record((piece) => {
            pieces.push({ piece, at: now() })
            if (told) live.sound(piece)
          })
        },
        // Held back until now, so a tap sends nothing.
        sure: () => {
          told = true
          live.begin()
          for (const p of pieces) live.sound(p.piece)
        }
      })
      if (!h) return null
      if (!told) {
        this.bar.record(null)
        continue
      }
      if (live.closed) {
        this.bar.record(null)
        return { lost: true }
      }
      await sleep(TAIL_MS)
      this.bar.record(null)
      live.end()
      this.bar.state('thinking')
      if (!pieces.length) throw new Error('The microphone gave nothing at all.')
      const all = new Int16Array(pieces.reduce((n, p) => n + p.piece.length, 0))
      let at = 0
      for (const p of pieces) { all.set(p.piece, at); at += p.piece.length }
      const loudest = all.reduce((m, s) => Math.max(m, Math.abs(s)), 0)
      if (loudest < 150) throw new Error('No sound came from the microphone. Is it muted, or is another one chosen in Windows?')
      const lasted = (all.length * 1000) / RATE
      const { endMs } = speechBounds(all, 0.06)
      const lastWord = pieces.at(-1).at - (lasted - endMs)
      return { ended: h.letGo, spokenMs: Math.round(h.letGo - h.began), lateMs: Math.round(h.letGo - lastWord), cut: lasted - endMs < 20, loudest, disturbed: await this.#disturbed(h.before) }
    }
  }
}

app.on('will-quit', () => globalShortcut.unregisterAll())
