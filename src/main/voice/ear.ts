import { BrowserWindow, globalShortcut, session } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VOICE_LIMITS, VOICE_TALK_KEYS, VOICE_TEXT, type EarHow, type EarView, type VoiceTalkKeys } from '@shared/voice'
import { FRAME, RATE, Speech } from './speech'

/*
 * The microphone, the talk key, and Celeste's own voice (docs/plans/VOICE_CONTROL_PLAN.md, 6.1). The sound is taken and played in one hidden window with a
 * session of its own, that may use the microphone and nothing else: in one window, because then what it says is taken out of what it hears.
 *
 * What it hears stays in this process until somebody talks: in free talk until there is speech (speech.ts), and with the key only while it is held. Only
 * then Core gets the sound, and gives it to Google. Muted, the microphone is closed and not only ignored. The window is gone as soon as the bar is.
 */

const PIECE = 2 * FRAME
const PIECE_MS = (PIECE / RATE) * 1000
/** What was heard just before speech was noticed (it takes about 0.4 s), or before the key was down, belongs to it. */
const BEFORE = { free: 600, press: 160 }
/** For the eye it need not be more often. */
const LEVEL_MS = 80
const KEY_MS = 10
const OPEN_MS = 8_000

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:">
<title>Celeste microphone</title></head><body><script>
  const { send, on } = window.celesteEar
  const PIECES = 'registerProcessor("pieces", class extends AudioWorkletProcessor { constructor() { super(); this.p = new Int16Array(${PIECE}); this.n = 0 } process(inputs) { for (const v of inputs[0][0] || []) { this.p[this.n++] = Math.max(-1, Math.min(1, v)) * 32767; if (this.n === ${PIECE}) { this.port.postMessage(this.p.buffer.slice(0)); this.n = 0 } } return true } })'
  let stream = null, ear = null, turn = 0
  const shut = () => { turn++; for (const t of stream ? stream.getTracks() : []) t.stop(); if (ear) ear.close(); stream = ear = null }
  const open = async () => {
    shut()
    const mine = turn
    const s = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    if (mine !== turn) return s.getTracks().forEach((t) => t.stop())
    stream = s
    ear = new AudioContext({ sampleRate: ${RATE} })
    await ear.audioWorklet.addModule(URL.createObjectURL(new Blob([PIECES], { type: 'text/javascript' })))
    if (mine !== turn) return
    const node = new AudioWorkletNode(ear, 'pieces')
    node.port.onmessage = (e) => { if (mine === turn) send('sound', e.data) }
    ear.createMediaStreamSource(s).connect(node).connect(ear.destination)
    // A headset that was pulled out: there may be another microphone.
    s.getAudioTracks()[0].onended = () => { if (mine === turn) open().catch(() => send('deaf')) }
  }
  let mouth = null, volume = null, until = 0
  const saying = new Set()
  const play = (bytes) => {
    mouth = mouth || new AudioContext({ sampleRate: 24000 })
    if (!volume) { volume = mouth.createGain(); volume.connect(mouth.destination) }
    // What comes in are bytes, two for each sample. Made straight from them, the array would take each byte for a sample.
    const x = new Int16Array(bytes.slice().buffer, 0, bytes.length >> 1), b = mouth.createBuffer(1, x.length, 24000), c = b.getChannelData(0)
    for (let i = 0; i < x.length; i++) c[i] = x[i] / 32768
    const s = mouth.createBufferSource()
    s.buffer = b; s.connect(volume)
    until = Math.max(until, mouth.currentTime + (saying.size ? 0 : 0.05))
    s.start(until); until += b.duration
    if (!saying.size) send('says', true)
    saying.add(s)
    s.onended = () => { if (saying.delete(s) && !saying.size) send('says', false) }
  }
  const hush = () => {
    if (!saying.size) return
    const now = mouth.currentTime
    volume.gain.setTargetAtTime(0, now, 0.012)
    for (const s of saying) s.stop(now + 0.06)
    saying.clear(); volume = null; until = 0
    send('says', false)
  }
  on((what, value) => {
    if (what === 'open') open().then(() => send('open', ''), (e) => { shut(); send('open', e && e.name || 'Error') })
    else if (what === 'shut') shut()
    else if (what === 'play') play(value)
    else if (what === 'hush') hush()
  })
</script></body></html>`

export interface EarEvents {
  /** Somebody begins to talk to it. What they say follows, up to `finish`. */
  talk(): void
  /** 16 kHz, one channel, 16 bits. */
  sound(piece: Uint8Array): void
  /** They have probably finished. What is heard goes on being told, and then either `goesOn` or `finish`. */
  pauses(): void
  goesOn(): void
  finish(): void
  /** They tapped the key: they want to write. */
  tap(): void
  /** They want it to stop listening, or to listen again. */
  mute(): void
  /** The microphone has gone, and there is no other. */
  deaf(): void
  view(view: EarView): void
  /** How loud it is, from 0 to 1. */
  level(level: number): void
}

/** The keys as the keyboard has them, and a key that means nothing to any program. */
export interface EarKeys {
  isDown(key: string): boolean
  /** Without it the program in front would take Ctrl and Alt, or Ctrl and Shift, for its own: a menu opens, or the keyboard changes its language. */
  mask(): void
}

export class Ear {
  private win: BrowserWindow | null = null
  private ready: Promise<void> = Promise.resolve()
  private how: EarHow | null = null
  private key: VoiceTalkKeys | null = null
  /** The microphone is open. */
  private open = false
  private opened: ((why: string) => void) | null = null
  private readonly speech = new Speech()
  /** The last pieces, while nobody talks. */
  private before: Uint8Array[] = []
  private talking: { by: 'free' | 'key' | 'click'; since: number; told: boolean; pieces: Uint8Array[]; heard: number } | null = null
  private says = false
  private levelAt = 0
  private level = 0
  private watching: ReturnType<typeof setInterval> | undefined
  private file: string | null = null

  constructor(
    private readonly on: EarEvents,
    private readonly keys: () => EarKeys
  ) {}

  windows(): BrowserWindow[] {
    return this.win && !this.win.isDestroyed() ? [this.win] : []
  }

  // --- what Core wants --------------------------------------------------------------------------------

  /** Listens in this way from now on, or not at all. Gives why it cannot hear, or null. */
  async set(how: EarHow | null): Promise<string | null> {
    if (!how) {
      this.close()
      return null
    }
    const before = this.how
    this.how = how
    if (before && before.how !== how.how) this.end()
    if (how.can && !this.key) this.key = VOICE_TALK_KEYS.find((k) => globalShortcut.register(k, () => this.down())) ?? null
    const wants = how.can && how.how !== 'write' && !how.muted
    if (!wants) {
      this.end()
      if (this.open) this.send('shut')
      this.open = false
      this.speech.reset()
      this.before = []
    }
    this.tell()
    if (!wants || this.open) return null
    const why = await this.listen()
    // It changed its mind meanwhile, or it is over.
    if (this.how !== how) return null
    this.open = !why
    if (this.open) this.tell()
    return why ? VOICE_TEXT.noMicrophone : null
  }

  private async listen(): Promise<string> {
    try {
      await this.page()
    } catch {
      return 'no window'
    }
    if (!this.how) return ''
    return new Promise((resolve) => {
      const done = (why: string) => {
        clearTimeout(timer)
        if (this.opened === done) this.opened = null
        resolve(why)
      }
      const timer = setTimeout(() => done('late'), OPEN_MS)
      this.opened?.('again')
      this.opened = done
      this.send('open')
    })
  }

  /** What it says: 24 kHz, one channel, 16 bits. */
  async play(piece: Uint8Array): Promise<void> {
    if (!this.how || this.talking?.told) return
    await this.page().catch(() => undefined)
    if (this.how) this.send('play', piece)
  }

  hush(): void {
    this.send('hush')
  }

  close(): void {
    this.how = null
    this.talking = null
    this.open = false
    this.says = false
    this.before = []
    this.level = 0
    this.speech.reset()
    clearInterval(this.watching)
    this.watching = undefined
    if (this.key) globalShortcut.unregister(this.key)
    this.key = null
    this.opened?.('closed')
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
  }

  private tell(): void {
    if (this.how) this.on.view({ ...this.how, key: this.key, hears: this.open, says: this.says })
  }

  // --- the key, and the microphone on the bar ----------------------------------------------------------

  /** The key went down. Windows tells it again and again while it is held. */
  private down(): void {
    if (this.watching || !this.how) return
    const keys = this.keys()
    keys.mask()
    this.watching = setInterval(() => {
      if (keys.isDown('space')) return
      clearInterval(this.watching)
      this.watching = undefined
      keys.mask()
      this.up()
    }, KEY_MS)
    if (this.how.how === 'free') this.on.mute()
    else if (this.how.how === 'press' && this.open) this.begin('key')
    else this.on.tap()
  }

  private up(): void {
    const t = this.talking
    if (t?.by !== 'key') return
    if (performance.now() - t.since >= VOICE_LIMITS.tapMs) return this.end()
    // Only a tap: nothing was sent.
    this.talking = null
    this.on.tap()
  }

  /** The microphone on the bar was pressed. */
  press(): void {
    if (this.how?.how !== 'press') return this.on.mute()
    if (this.talking) this.end()
    else if (this.open) this.begin('click')
  }

  private begin(by: 'free' | 'key' | 'click'): void {
    this.hush()
    const pieces = this.before.slice(-Math.round((by === 'free' ? BEFORE.free : BEFORE.press) / PIECE_MS))
    this.before = []
    if (by !== 'free') this.speech.reset()
    this.talking = { by, since: performance.now(), told: false, pieces, heard: 0 }
    // With the key it can still be a tap.
    if (by !== 'key') this.pass()
  }

  /** What was kept goes to Core. */
  private pass(): void {
    const t = this.talking
    if (!t) return
    if (!t.told) this.on.talk()
    t.told = true
    for (const p of t.pieces) this.on.sound(p)
    t.pieces = []
  }

  private end(): void {
    const t = this.talking
    if (!t) return
    this.pass()
    this.talking = null
    this.on.finish()
  }

  // --- the sound ---------------------------------------------------------------------------------------

  private hear(bytes: Uint8Array): void {
    const how = this.how
    if (!how || !this.open || bytes.byteLength !== PIECE * 2) return
    // A copy of its own: the last pieces are kept, and what came in is part of a larger block.
    const piece = Uint8Array.from(bytes)
    const samples = new Int16Array(piece.buffer)
    let begins = false
    let ends = false
    let turns: 'pauses' | 'goes on' | null = null
    for (const at of [0, FRAME]) {
      const now = this.speech.hear(samples.subarray(at, at + FRAME), this.says)
      if (now === 'begins') begins = true
      else if (now === 'ends') ends = true
      else if (now) turns = now
    }
    this.show(this.speech.level)
    const t = this.talking
    if (t) {
      t.pieces.push(piece)
      t.heard += PIECE_MS
      if (t.told || performance.now() - t.since >= VOICE_LIMITS.tapMs) this.pass()
      if (turns && t.told && t.by !== 'key' && !ends) turns === 'pauses' ? this.on.pauses() : this.on.goesOn()
      // The key says when it is over. In free talk, and after a press on the bar, the silence does.
      if ((ends && t.by !== 'key') || t.heard >= VOICE_LIMITS.maxTalkMs) {
        this.speech.reset()
        this.end()
      }
      return
    }
    this.before.push(piece)
    if (this.before.length > BEFORE.free / PIECE_MS) this.before.shift()
    if (begins && how.how === 'free') this.begin('free')
  }

  private show(level: number): void {
    const now = performance.now()
    if (now - this.levelAt < LEVEL_MS || Math.abs(level - this.level) < 0.03) return
    this.levelAt = now
    this.level = level
    this.on.level(level)
  }

  // --- the window --------------------------------------------------------------------------------------

  private send(what: string, value?: Uint8Array): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('voice-ear', what, value)
  }

  private page(): Promise<void> {
    if (!this.win || this.win.isDestroyed()) this.ready = this.make()
    return this.ready
  }

  private async make(): Promise<void> {
    const own = session.fromPartition(`celeste-ear-${randomBytes(6).toString('hex')}`)
    const microphone = (kind: string, details: { mediaTypes?: string[]; mediaType?: string }) => kind === 'media' && !(details.mediaTypes ?? [details.mediaType]).includes('video')
    own.setPermissionRequestHandler((_page, kind, answer, details) => answer(microphone(kind, details as { mediaTypes?: string[] })))
    own.setPermissionCheckHandler((_page, kind, _origin, details) => microphone(kind, details as { mediaType?: string }))
    const win = (this.win = new BrowserWindow({
      show: false,
      width: 200,
      height: 120,
      skipTaskbar: true,
      focusable: false,
      webPreferences: { preload: join(__dirname, '../preload/ear.js'), session: own, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', devTools: false }
    }))
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.ipc.on('voice-ear', (_event, what: unknown, value: unknown) => {
      if (this.win !== win) return
      if (what === 'sound' && value instanceof ArrayBuffer) this.hear(new Uint8Array(value))
      else if (what === 'open') this.opened?.(typeof value === 'string' ? value : 'Error')
      else if (what === 'says') {
        this.says = value === true
        this.tell()
      } else if (what === 'deaf' && this.open) {
        this.open = false
        this.end()
        this.tell()
        this.on.deaf()
      }
    })
    // It broke down: as if the microphone had gone.
    win.webContents.on('render-process-gone', () => {
      if (this.win !== win) return
      this.win = null
      if (!win.isDestroyed()) win.destroy()
      const was = this.open
      this.open = false
      this.talking = null
      if (was) this.on.deaf()
    })
    await win.loadFile(this.pageFile())
  }

  /** The microphone needs a page that counts as secure, which a file is and a `data:` address is not. */
  private pageFile(): string {
    if (!this.file) {
      const dir = join(tmpdir(), 'celeste-ear')
      mkdirSync(dir, { recursive: true })
      this.file = join(dir, `ear-${process.pid}.html`)
    }
    writeFileSync(this.file, PAGE)
    return this.file
  }
}
