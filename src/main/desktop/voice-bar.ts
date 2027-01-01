import { BrowserWindow, screen, type Display } from 'electron'
import { join } from 'node:path'
import { DESKTOP_HOTKEY, type DesktopBarState, type Point } from '@shared/desktop'
import { makeStar, moodOf, STAR_SHADER } from '@shared/star'
import { describeVoice, VOICE_LIMITS, VOICE_TEXT, type EarView } from '@shared/voice'
import { dataUrl, openBorder } from './bar'
import { TaskChip } from './task-chip'

/*
 * The star's own bar (docs/plans/VOICE_CONTROL_PLAN.md, 5.1): what the person asked for, how it goes, Yes and No, Stop, and a field to write in. It is there
 * for quick requests and for big tasks alike. Like the assistant's bar it is one of Celeste's own windows, so nothing can press it but the person, and it
 * is in no screenshot. It keeps one size whatever it says, so nothing under the person's hand ever moves.
 *
 * It can have the keyboard only while the field is open (`takeKeyboard` to `giveKeyboard`). At any other time a click on it leaves the keyboard with
 * the program behind it, as with the assistant's bar.
 *
 * When it can be talked to, it has a microphone too, with the way of talking under it. The microphone itself is somewhere else (src/main/voice/ear.ts).
 *
 * When a phone is the remote (`by`), it says which one, with what is done under it. There is nothing to write in then, and no microphone.
 *
 * The window round the screen shows a light that flies from the star to what is pressed. It is only for the eye: nothing waits for it.
 */

const HOTKEY = DESKTOP_HOTKEY.replace('Control', 'Ctrl')
const WIDTH = 700
const HEIGHT = 76
/** From the edge of the screen. */
const EDGE = 20
/** How long the last words stay: a sentence, or what a big task has to say. */
const FAREWELL_MS = { quick: 6_000, job: 20_000 }

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Celeste voice control</title>
<style>
  :root{color-scheme:dark;--back:#0b111e;--edge:#5b3563;--line:#2a3650;--ink:#f7f8fc;--muted:#aeb8d1;--faint:#8590ab;--soft:#1b2538;--stop:#ff8b9d}
  :root.light{color-scheme:light;--back:#fff;--edge:#e3b3cd;--line:#c8d0e3;--ink:#111b4c;--muted:#424e6e;--faint:#5a6482;--soft:#eef0f8;--stop:#b3203f}
  *{box-sizing:border-box;min-width:0}
  html,body{margin:0;height:100%;background:transparent;color:var(--ink);font:13px/16px "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;overflow:hidden;user-select:none}
  #card{height:100%;padding:0 14px 0 2px;border:1px solid var(--edge);border-radius:38px;background:var(--back);display:flex;align-items:center;gap:8px}
  #star{width:74px;height:74px;flex:none;cursor:grab}
  .words{flex:1;display:flex;flex-direction:column;justify-content:center;gap:1px;height:100%}
  .top{display:flex;gap:10px;align-items:baseline;color:var(--muted);cursor:grab}
  .top>#scope,.top>#heard{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #left{color:var(--faint);font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap}
  #line{font-size:15px;line-height:19px;font-weight:600;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  /* With the field below it, what was said is one quiet line. */
  .rest #line{font-size:13px;line-height:16px;font-weight:400;color:var(--muted);-webkit-line-clamp:2}
  .rest.said .top{display:none}
  #field{display:none;width:100%;height:30px;padding:0;border:0;background:none;color:var(--ink);font:16px/30px "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;outline:none;cursor:text}
  .rest #field{display:block}
  #field::placeholder{color:var(--faint);opacity:1}
  button{font:600 14px/1 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;height:40px;padding:0 16px;border-radius:20px;border:1px solid var(--line);background:none;color:var(--ink);cursor:pointer;white-space:nowrap;flex:none}
  button:hover{background:var(--soft)}
  .fill{background:#c9285e;border-color:#c9285e;color:#fff}.fill:hover{background:#b01f50}
  #stop{color:var(--stop);border-color:currentColor;display:flex;align-items:center;gap:8px}
  #stop::before{content:"";width:10px;height:10px;border-radius:3px;background:currentColor}
  .round{width:40px;padding:0;display:grid;place-items:center;border-color:transparent;color:var(--muted)}
  .round svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
  #talk{flex:none;width:80px;display:flex;flex-direction:column;align-items:center;gap:2px}
  #mic{width:36px;height:36px;border-radius:18px;color:var(--faint)}
  #mic.hears{color:var(--ink);background:rgba(201,40,94,.26);box-shadow:0 0 0 calc(var(--level,0)*8px) rgba(245,72,127,.3)}
  #mic.held{background:#c9285e;color:#fff}
  #mic .cut{display:none}#mic.off .cut{display:block}
  /* Beside a question there is only room for the microphone itself. */
  .asks #talk{width:36px}.asks #how{display:none}
  #how{height:16px;padding:0 4px;border:0;border-radius:6px;font-size:11px;font-weight:400;color:var(--muted)}
  .on #go{background:#c9285e;color:#fff}
  .rest #pen{display:none}#card:not(.rest) #go{display:none}
  [hidden]{display:none !important}
</style></head><body>
<div id="card" class="rest" role="region" aria-label="Voice control">
  <canvas id="star" width="148" height="148" aria-hidden="true"></canvas>
  <div class="words">
    <div class="top" id="top"><span id="scope"></span><span id="heard" dir="auto" hidden></span><span id="left"></span></div>
    <div id="line" dir="auto" aria-live="polite" hidden></div>
    <input id="field" dir="auto" aria-label="What to do" spellcheck="false" autocomplete="off">
  </div>
  <div id="talk" hidden><button id="mic" class="round"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.500 11a6.500 6.500 0 0 0 13 0M12 17.500V21"/><path class="cut" d="M4 4l16 16"/></svg></button><button id="how" title="Another way to talk to it"></button></div>
  <button id="go" class="round" aria-label="Do it" title="Do it (Enter)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button>
  <button id="pen" class="round" aria-label="Write" title="Add something, or change it"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16.500 4.500a2.100 2.100 0 0 1 3 3L8 19z"/></svg></button>
  <button id="see" class="round" aria-label="Show it in Celeste" title="Show it in Celeste" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg></button>
  <button id="yes" class="fill" hidden>Yes</button><button id="no" hidden>No</button>
  <button id="resume" class="fill" hidden>Continue</button><button id="show" class="fill" hidden>Show</button>
  <button id="more" hidden>+15 min</button>
  <button id="stop" title="${HOTKEY}">Stop</button>
  <button id="away" class="round" aria-label="Close" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
</div>
<script>
  const T = ${JSON.stringify({ first: VOICE_TEXT.example, whole: VOICE_TEXT.whole, next: VOICE_TEXT.next, more: VOICE_TEXT.more, listening: VOICE_TEXT.listening, how: VOICE_TEXT.how, max: VOICE_LIMITS.maxWritten, talk: VOICE_LIMITS.maxTalkMs, ends: VOICE_LIMITS.talkEndsMs })}
  const $ = (id) => document.getElementById(id)
  const root = document.documentElement, card = $('card'), field = $('field')
  const send = (what, value) => window.celesteBar.send(what, value)
  const still = matchMedia('(prefers-reduced-motion: reduce)')
  const star = (${makeStar.toString()})($('star'), 'ready', { shader: ${JSON.stringify(STAR_SHADER)}, light: () => root.classList.contains('light'), calm: () => still.matches })
  star.run()
  field.maxLength = T.max; field.placeholder = T.first
  let until = 0, talks = 0, over = false, now = { rest: true }, writing = false, job = false, talk = null
  window.celesteBar.onLevel((level) => { $('mic').style.setProperty('--level', level); star.hear(level) })
  const tick = () => {
    const s = Math.max(0, Math.round((until - Date.now()) / 1000))
    // The last seconds in which they can go on talking: in the place of the time, so nothing moves.
    const rest = now.listens ? talks + T.talk - Date.now() : Infinity
    $('left').textContent = over ? '' : rest <= T.ends ? Math.max(1, Math.ceil(rest / 1000)) + ' s to talk' : s > 7200 ? 'until you stop it' : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' left'
    $('more').hidden = over || now.phone || s > 300 || now.asks || !!now.go
  }
  setInterval(tick, 1000)
  // The field is there when it has something to wait for, and while the person writes.
  const lay = () => {
    const rest = !over && !now.by && (writing || !!now.rest)
    card.classList.toggle('rest', rest); card.classList.toggle('on', writing); card.classList.toggle('said', rest && !!now.line)
    const asks = !!now.asks && !writing, hears = !!talk && talk.hears && !talk.muted
    // Over a question it says how to answer it, and while they talk, what was understood.
    const top = !asks ? now.heard : now.says ? now.heard || T.listening : (hears && (now.choose ? talk.which : talk.yes)) || now.heard
    $('heard').textContent = top || ''; $('heard').title = now.heard || ''
    $('scope').hidden = !!top && !rest && !now.by; $('heard').hidden = !top || rest || !!now.by
    $('line').hidden = !now.line
    card.classList.toggle('asks', asks)
    $('yes').hidden = $('no').hidden = !asks || now.choose
    $('see').hidden = !asks || !now.see || now.choose
    $('resume').hidden = now.go !== 'continue' || writing; $('show').hidden = asks ? !now.see || !now.choose : now.go !== 'show' || (writing && job)
    // What is written is an answer too, when there is more to say than yes or no.
    $('pen').hidden = (asks && !now.choose) || over || !!now.by
    $('talk').hidden = over || !!now.by || !talk || !talk.can || (asks && talk.how === 'write')
    $('mic').className = 'round' + (hears && talk.how === 'free' ? ' hears' : '') + (hears && now.listens ? ' held' : '') + (talk && (talk.muted || talk.how === 'write') ? ' off' : '')
    $('mic').ariaLabel = $('mic').title = !talk ? '' : talk.how === 'press' ? 'Talk: press, say it, and it hears when you are done' : talk.muted || talk.how === 'write' ? 'Listen to me' : 'Stop listening'
    $('how').textContent = !talk ? '' : talk.how === 'free' && talk.muted ? 'Muted' : T.how[talk.how]
    field.placeholder = hears && !job ? talk.say : job ? T.more : now.line ? T.next : now.whole ? T.whole : T.first
    star.mood(talk && talk.says ? 'talking' : now.mood)
    tick()
  }
  const say = (s) => {
    if (s.listens && !now.listens) talks = Date.now()
    now = s
    $('line').textContent = s.line || ''
    $('line').title = s.line || ''
    lay()
  }
  window.setTalk = (v) => { talk = v; if (!v || !v.hears) $('mic').style.setProperty('--level', 0); lay() }
  window.isEmpty = () => !field.value.trim()
  window.setState = (s) => {
    // It goes on after its last words.
    if (over) { over = false; field.value = ''; $('top').hidden = $('stop').hidden = false; $('away').hidden = true }
    until = s.until; job = s.job
    root.classList.toggle('light', s.light)
    $('scope').textContent = s.scope; $('scope').title = s.scope
    say(s)
    if (s.again && !field.value) field.value = s.again
  }
  window.setWriting = (on) => {
    writing = on; lay()
    if (on) field.focus(); else field.blur()
  }
  window.lookAt = (x, y) => { star.look({ x, y }); clearTimeout(window.back); window.back = setTimeout(() => star.look(null), 1400) }
  window.farewell = (text, mood, show) => {
    over = true; writing = false; talk = null
    say({ heard: '', line: text, mood, go: show ? 'show' : '' })
    $('scope').hidden = true; $('top').hidden = true
    $('stop').hidden = true; $('away').hidden = false
  }
  field.addEventListener('mousedown', () => send('open'))
  field.addEventListener('keydown', (e) => {
    // While a word is being put together (Japanese, Chinese), Enter and Esc belong to that.
    if (e.isComposing) return
    if (e.key === 'Escape') { e.preventDefault(); send('close') }
    else if (e.key === 'Enter') { e.preventDefault(); give() }
  })
  const give = () => {
    const text = field.value.trim()
    if (!text) return send('close')
    field.value = ''
    send('write', text)
  }
  $('go').onclick = () => (field.value.trim() ? give() : send('open'))
  $('pen').onclick = () => send('open')
  // Dragged by the star or its first line. Windows does not drag a window that cannot have the keyboard, so the main process moves it along with the mouse.
  for (const handle of [$('star'), $('top')]) {
    handle.addEventListener('pointerdown', (e) => { if (e.button === 0) { handle.setPointerCapture(e.pointerId); send('grab') } })
    for (const kind of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(kind, () => send('drop'))
  }
  // Dropped things would open in the bar.
  for (const kind of ['dragover', 'drop']) window.addEventListener(kind, (e) => e.preventDefault())
  for (const [id, what] of [['stop', 'stop'], ['more', 'extend'], ['yes', 'yes'], ['no', 'no'], ['resume', 'resume'], ['show', 'show'], ['see', 'show'], ['away', 'away'], ['mic', 'mic'], ['how', 'how']]) $(id).onclick = () => send(what)
</script></body></html>`

/** The border of the screen, and the light that flies to what is pressed. It draws only while there is one. */
const SKY = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:transparent;overflow:hidden}
  div{box-sizing:border-box;position:fixed;inset:0;border:3px solid rgba(245,72,127,.85);box-shadow:inset 0 0 26px rgba(192,88,214,.5)}
  canvas{position:fixed;inset:0;width:100%;height:100%}
</style></head><body><div></div><canvas></canvas><script>
  const c = document.querySelector('canvas'), X = c.getContext('2d'), comets = [], rings = []
  const still = matchMedia('(prefers-reduced-motion: reduce)')
  let going = false, last = 0
  const frame = (ms) => {
    const dt = Math.min(.05, (ms - last) / 1000); last = ms
    const k = Math.min(1.5, devicePixelRatio || 1)
    if (c.width !== Math.round(innerWidth * k)) { c.width = Math.round(innerWidth * k); c.height = Math.round(innerHeight * k) }
    X.setTransform(k, 0, 0, k, 0, 0); X.clearRect(0, 0, innerWidth, innerHeight)
    for (const o of [...comets]) {
      o.t = Math.min(1, o.t + dt / .42)
      const q = 1 - (1 - o.t) ** 2.2, m = 1 - q
      const p = { x: m * m * o.a.x + 2 * m * q * o.c.x + q * q * o.b.x, y: m * m * o.a.y + 2 * m * q * o.c.y + q * q * o.b.y }
      o.trail.push(p); if (o.trail.length > 24) o.trail.shift()
      o.trail.forEach((u, i) => { const f = i / o.trail.length; X.fillStyle = 'rgba(' + (200 + 55 * f | 0) + ',' + (90 + 110 * f * f | 0) + ',' + (215 - 20 * f | 0) + ',' + f * f * .7 + ')'; X.beginPath(); X.arc(u.x, u.y, 1 + f * 5, 0, 7); X.fill() })
      const g = X.createRadialGradient(p.x, p.y, 0, p.x, p.y, 26); g.addColorStop(0, '#fff'); g.addColorStop(.2, 'rgba(255,150,185,.95)'); g.addColorStop(1, 'rgba(245,72,127,0)')
      X.fillStyle = g; X.fillRect(p.x - 26, p.y - 26, 52, 52)
      if (o.t === 1) { comets.splice(comets.indexOf(o), 1); if (o.ring) rings.push({ x: o.b.x, y: o.b.y, t: 0 }) }
    }
    for (const r of [...rings]) {
      r.t += dt / .7
      if (r.t >= 1) { rings.splice(rings.indexOf(r), 1); continue }
      X.strokeStyle = 'rgba(245,72,127,' + (1 - r.t) + ')'; X.lineWidth = 3 * (1 - r.t) + .5; X.beginPath(); X.arc(r.x, r.y, still.matches ? 22 : 6 + 40 * (1 - (1 - r.t) ** 3), 0, 7); X.stroke()
    }
    going = comets.length + rings.length > 0
    if (going) requestAnimationFrame(frame); else X.clearRect(0, 0, innerWidth, innerHeight)
  }
  window.fly = (a, b, ring) => {
    if (comets.length > 6) return
    if (!still.matches) comets.push({ a, b, ring, t: 0, trail: [], c: { x: (a.x + b.x) / 2 + (b.x < a.x ? -90 : 90), y: Math.min(a.y, b.y) - 40 } })
    else if (ring) rings.push({ x: b.x, y: b.y, t: 0 })
    if (!going) { going = true; last = performance.now(); requestAnimationFrame(frame) }
  }
</script></body></html>`

/** What the person did on the bar. */
export interface VoiceBarHandlers {
  onStop(): void
  onExtend(): void
  /** They want to write. */
  onOpen(): void
  /** Enter. */
  onWrite(text: string): void
  /** Esc, or Enter with nothing written. */
  onClose(): void
  onAnswer(yes: boolean): void
  /** The keyboard went to another window by itself while the field was open. */
  onLost(): void
  /** They let it go on after they moved the mouse. */
  onResume(): void
  /** They want to see the chat of a big task. */
  onShow(sessionId: string): void
  /** The microphone on the bar. */
  onMic(): void
  /** They want to talk to it in another way. */
  onHow(): void
  /** They stop the big task, and nothing else. */
  onStopTask(): void
}

export class VoiceBar {
  private bar: BrowserWindow | null = null
  private border: BrowserWindow | null = null
  /** The bar has the keyboard now. */
  private typing = false
  private leaving: ReturnType<typeof setTimeout> | undefined
  private dragging: ReturnType<typeof setInterval> | undefined
  /** The chat of a big task, for the button that shows it. */
  private chat = ''
  /** Celeste is in its light colours. */
  light = false

  private readonly chip: TaskChip

  constructor(private readonly on: VoiceBarHandlers) {
    this.chip = new TaskChip(
      () => this.bar,
      () => on.onStopTask()
    )
  }

  windows(): BrowserWindow[] {
    return [...(this.bar && !this.bar.isDestroyed() ? [this.bar] : []), ...this.chip.windows()]
  }

  isBorder(win: BrowserWindow): boolean {
    return win === this.border
  }

  async show(state: DesktopBarState, display: Display): Promise<void> {
    const v = state.job ?? state.voice
    if (!v) return
    // The last words of the time before are still there: the same bar goes on, where it is, unless this is another screen.
    if (this.leaving) {
      if (this.bar && !this.bar.isDestroyed() && screen.getDisplayMatching(this.bar.getBounds()).id !== display.id) this.hide()
      clearTimeout(this.leaving)
      this.leaving = undefined
    }
    this.chat = state.job ? state.sessionId : 'chat' in v ? (v.chat ?? '') : ''
    if (!this.bar || this.bar.isDestroyed()) await this.open(display)
    // The border says that this screen is being used. With a phone it is not.
    if (state.scope.kind === 'phone') this.dropBorder()
    else if (!this.border || this.border.isDestroyed()) this.border = await openBorder(display, SKY)
    const said = describeVoice(v)
    const page = {
      until: state.until,
      scope: state.by ? VOICE_TEXT.remote(state.by) : state.scope.kind === 'window' ? state.scope.title || state.scope.app : state.scope.kind === 'app' ? `All windows of ${state.scope.app}` : state.scope.kind === 'phone' ? `Your phone: ${state.scope.name}` : 'Whole computer',
      heard: said.heard,
      line: said.line || (state.by ? VOICE_TEXT.remoteWaits : ''),
      by: !!state.by,
      asks: v.kind === 'asking',
      choose: v.kind === 'asking' && !!v.options,
      says: v.kind === 'asking' && !!v.says,
      see: v.kind === 'asking' && !!v.chat,
      again: v.kind === 'note' ? (v.again ?? '') : '',
      go: v.kind === 'paused' ? (v.go ?? '') : !state.job && this.chat ? 'show' : '',
      listens: v.kind === 'listening' || (v.kind === 'asking' && v.says === 'now'),
      whole: state.scope.kind === 'screen' || state.scope.kind === 'phone',
      phone: state.scope.kind === 'phone',
      // Between two requests there is nothing to show but the field.
      rest: !state.job && !['working', 'asking', 'paused', 'listening'].includes(v.kind),
      mood: moodOf(v),
      job: !!state.job,
      light: this.light
    }
    await this.run(`window.setState(${JSON.stringify(page)})`)
    // Nothing waits for this. When the assistant has the bar for itself, that says already what it is doing.
    const { task } = state
    void this.chip.show(task ? { ...task, doing: state.job && !task.over ? VOICE_TEXT.taskWorks : task.doing, light: this.light, waits: v.kind === 'asking' || v.kind === 'paused' } : null)
  }

  /** `well`: it was finished, and not stopped. */
  hide(last?: string, well = false): void {
    this.drop()
    clearTimeout(this.leaving)
    this.leaving = undefined
    this.typing = false
    this.dropBorder()
    this.chip.hide()
    const bar = this.bar
    if (!bar || bar.isDestroyed()) return void (this.bar = null)
    if (last) {
      void this.run(`window.farewell(${JSON.stringify(last)}, ${JSON.stringify(well ? 'done' : 'ready')}, ${!!this.chat})`)
      this.leaving = setTimeout(() => this.hide(), this.chat ? FAREWELL_MS.job : FAREWELL_MS.quick)
      return
    }
    bar.destroy()
    this.bar = null
  }

  private dropBorder(): void {
    if (this.border && !this.border.isDestroyed()) this.border.destroy()
    this.border = null
  }

  /** How it is with the microphone. Null: there is none. */
  async talk(view: EarView | null): Promise<void> {
    await this.run(`window.setTalk(${JSON.stringify(view && { ...view, say: VOICE_TEXT.say(view.how, view.key), yes: VOICE_TEXT.sayYes(view.how, view.key, false), which: VOICE_TEXT.sayYes(view.how, view.key, true) })})`)
  }

  /** How loud the person talks. */
  level(level: number): void {
    const bar = this.bar
    if (bar && !bar.isDestroyed()) bar.webContents.send('voice-level', level)
  }

  /** Whether nothing is written in the field. */
  async isEmpty(): Promise<boolean> {
    const bar = this.bar
    return !!bar && !bar.isDestroyed() && (await bar.webContents.executeJavaScript('window.isEmpty()').catch(() => false)) === true
  }

  /** The bar gets the keyboard, and the cursor is in the field. Whether that worked. */
  async takeKeyboard(focus: (id: number) => void): Promise<boolean> {
    const bar = this.bar
    if (!bar || bar.isDestroyed()) return false
    bar.setFocusable(true)
    bar.setSkipTaskbar(true) // `setFocusable` puts it in the taskbar
    bar.focus()
    if (!bar.isFocused()) focus(Number(bar.getNativeWindowHandle().readBigUInt64LE(0)))
    for (let i = 0; i < 20 && !bar.isDestroyed() && !bar.isFocused(); i++) await new Promise((r) => setTimeout(r, 15))
    if (bar.isDestroyed() || !bar.isFocused()) return false
    this.typing = true
    bar.webContents.focus()
    await this.run('window.setWriting(true)')
    return true
  }

  /** From here on it cannot have the keyboard. Whoever calls this gives it to a window. */
  giveKeyboard(): void {
    this.typing = false
    const bar = this.bar
    if (!bar || bar.isDestroyed()) return
    bar.setFocusable(false)
    void this.run('window.setWriting(false)')
  }

  /** Goes to the other end of the screen when it is in front of something that is about to be pressed. The point is in screen pixels. */
  dodge(p: Point): void {
    const bar = this.bar
    if (!bar || bar.isDestroyed()) return
    const b = bar.getBounds()
    const under = (w: BrowserWindow) => {
      const r = screen.dipToScreenRect(null, w.getBounds())
      return p.x >= r.x - 4 && p.y >= r.y - 4 && p.x <= r.x + r.width + 4 && p.y <= r.y + r.height + 4
    }
    if (!this.windows().some(under)) return
    const area = screen.getDisplayMatching(b).workArea
    const top = b.y + b.height / 2 > area.y + area.height / 2
    bar.setBounds({ ...b, y: top ? area.y + EDGE : area.y + area.height - b.height - EDGE })
    this.chip.follow()
  }

  /** The star looks at what is pressed, and its light goes there. The point is in screen pixels. Nobody waits for this. */
  reach(p: Point): void {
    const bar = this.bar
    if (!bar || bar.isDestroyed()) return
    const to = screen.screenToDipPoint(p)
    const from = this.starAt()
    const far = Math.hypot(to.x - from.x, to.y - from.y) || 1
    void this.run(`window.lookAt(${((to.x - from.x) / far) * 0.9}, ${((to.y - from.y) / far) * 0.9})`)
    this.fly(from, to, true)
  }

  /** The star comes out of Celeste's window, when a request begins. */
  arrive(from: Point): void {
    this.fly(from, this.starAt(), false)
  }

  private starAt(): Point {
    const b = this.bar?.getBounds() ?? { x: 0, y: 0, height: 0 }
    return { x: b.x + 39, y: b.y + b.height / 2 }
  }

  private fly(from: Point, to: Point, ring: boolean): void {
    const border = this.border
    if (!border || border.isDestroyed()) return
    const b = border.getBounds()
    if (to.x < b.x || to.y < b.y || to.x > b.x + b.width || to.y > b.y + b.height) return
    const here = (p: Point) => JSON.stringify({ x: Math.round(p.x - b.x), y: Math.round(p.y - b.y) })
    void border.webContents.executeJavaScript(`window.fly(${here(from)}, ${here(to)}, ${ring})`).catch(() => undefined)
  }

  private grab(): void {
    this.drop()
    const from = screen.getCursorScreenPoint()
    const was = this.bar?.getBounds()
    if (!was) return
    this.dragging = setInterval(() => {
      const bar = this.bar
      if (!bar || bar.isDestroyed()) return this.drop()
      const now = screen.getCursorScreenPoint()
      const area = screen.getDisplayNearestPoint(now).workArea
      // It stays on the screen, whole, or Stop could be out of reach.
      const within = (v: number, low: number, high: number) => Math.round(Math.max(low, Math.min(v, high)))
      bar.setBounds({
        x: within(was.x + now.x - from.x, area.x, area.x + area.width - was.width),
        y: within(was.y + now.y - from.y, area.y, area.y + area.height - was.height),
        width: was.width,
        height: was.height
      })
      this.chip.follow()
    }, 16)
  }

  private drop(): void {
    clearInterval(this.dragging)
    this.dragging = undefined
  }

  private async run(script: string): Promise<void> {
    const bar = this.bar
    if (bar && !bar.isDestroyed()) await bar.webContents.executeJavaScript(script).catch(() => undefined)
  }

  private async open(display: Display): Promise<void> {
    const area = display.workArea
    const width = Math.min(WIDTH, area.width - 2 * EDGE)
    const bar = new BrowserWindow({
      frame: false,
      show: false,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      transparent: true,
      x: Math.round(area.x + (area.width - width) / 2),
      y: area.y + area.height - HEIGHT - EDGE,
      width,
      height: HEIGHT,
      webPreferences: { preload: join(__dirname, '../preload/bar.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false }
    })
    this.bar = bar
    bar.setAlwaysOnTop(true, 'screen-saver')
    bar.setContentProtection(true)
    bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    bar.webContents.on('will-navigate', (event) => event.preventDefault())
    bar.on('blur', () => {
      if (this.typing) this.on.onLost()
    })
    // Only this page can speak on this line. While the bar says goodbye it can only be closed, or show the chat.
    bar.webContents.ipc.on('voice-bar', (_event, what: unknown, value: unknown) => {
      if (this.bar !== bar) return
      if (what === 'show' && this.chat) {
        this.on.onShow(this.chat)
        if (this.leaving) this.hide()
        return
      }
      if (this.leaving) return what === 'away' ? this.hide() : what === 'grab' ? this.grab() : what === 'drop' ? this.drop() : undefined
      if (what === 'stop') this.on.onStop()
      else if (what === 'extend') this.on.onExtend()
      else if (what === 'resume') this.on.onResume()
      else if (what === 'grab') this.grab()
      else if (what === 'drop') this.drop()
      else if (what === 'mic') this.on.onMic()
      else if (what === 'how') this.on.onHow()
      else if (what === 'open') this.on.onOpen()
      else if (what === 'close') this.on.onClose()
      else if (what === 'yes' || what === 'no') this.on.onAnswer(what === 'yes')
      else if (what === 'write' && typeof value === 'string') this.on.onWrite(value.slice(0, VOICE_LIMITS.maxWritten))
    })
    await bar.loadURL(dataUrl(PAGE))
    bar.showInactive()
  }
}
