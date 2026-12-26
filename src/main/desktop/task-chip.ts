import { BrowserWindow, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import type { VoiceTask } from '@shared/voice'
import { dataUrl } from './bar'

/*
 * What stands over the star's bar while an assistant does a big task (docs/plans/VOICE_CONTROL_PLAN.md, section 20): who does it, what it does now, how long
 * it has been at it, and a way to stop only that. It is a window of its own, so the bar under it keeps its size and nothing on it ever moves. Like the bar it
 * never gets the keyboard, and it is in no screenshot.
 */

const WIDTH = 470
const HEIGHT = 34
/** Between it and the bar. */
const GAP = 6

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Celeste task</title>
<style>
  :root{color-scheme:dark;--back:#0b111e;--edge:#3b4a6b;--ink:#f7f8fc;--muted:#aeb8d1;--soft:#1b2538;--a:#f5487f;--b:#8f7bff;--done:#58d6a0}
  :root.light{color-scheme:light;--back:#fff;--edge:#c8d0e3;--ink:#111b4c;--muted:#424e6e;--soft:#eef0f8;--a:#c9285e;--b:#5a48d6;--done:#0b7a4b}
  *{box-sizing:border-box;min-width:0}
  html,body{margin:0;height:100%;background:transparent;color:var(--ink);font:13px/16px "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;overflow:hidden;user-select:none}
  #chip{position:relative;height:100%;padding:0 6px 0 14px;border:1px solid var(--edge);border-radius:17px;background:var(--back);display:flex;align-items:center;gap:9px;overflow:hidden}
  /* It goes on: a light runs along the lower edge. */
  #chip::after{content:"";position:absolute;left:0;bottom:0;height:2px;width:38%;background:linear-gradient(90deg,transparent,var(--b),var(--a),transparent);animation:run 1.7s cubic-bezier(.45,.05,.55,.95) infinite alternate}
  @keyframes run{from{transform:translateX(-20%)}to{transform:translateX(185%)}}
  #ring{flex:none;width:14px;height:14px;border-radius:50%;border:2px solid var(--edge);border-top-color:var(--a);border-right-color:var(--b);animation:turn .9s linear infinite}
  @keyframes turn{to{transform:rotate(1turn)}}
  #by{flex:none;max-width:130px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #doing{flex:1;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #time{flex:none;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
  button{flex:none;width:24px;height:24px;padding:0;border:0;border-radius:12px;background:none;color:var(--muted);display:grid;place-items:center;cursor:pointer}
  button:hover{background:var(--soft);color:var(--ink)}
  svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
  #mark{display:none;flex:none;color:var(--done)}#mark svg{width:15px;height:15px;stroke-width:3}
  .over #ring,.over::after,.over #end{display:none !important}
  .done #mark{display:block}
  .over #doing{color:var(--ink)}#chip.over{padding-right:16px}
  .waits #ring{animation-play-state:paused}.waits::after{animation-play-state:paused;opacity:.4}
  @media (prefers-reduced-motion:reduce){#ring{animation-duration:4s}#chip::after{animation:none;width:100%;opacity:.5}}
</style></head><body>
<div id="chip" role="status">
  <span id="ring" aria-hidden="true"></span><span id="mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
  <span id="by"></span><span id="doing" dir="auto"></span><span id="time"></span>
  <button id="end" aria-label="Stop this task" title="Stop this task"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
</div>
<script>
  const $ = (id) => document.getElementById(id)
  let since = 0, over = false
  const tick = () => {
    if (over) return
    const s = Math.max(0, Math.round((Date.now() - since) / 1000))
    $('time').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
  }
  setInterval(tick, 500)
  window.setTask = (t) => {
    document.documentElement.classList.toggle('light', t.light)
    since = t.since
    if (!t.over) over = false
    tick()
    over = !!t.over
    $('chip').className = (t.over ? 'over ' + t.over : '') + (t.waits ? ' waits' : '')
    $('by').textContent = t.by; $('by').title = t.wish
    $('doing').textContent = t.doing; $('doing').title = t.doing
  }
  $('end').onclick = () => window.celesteBar.send('stopTask')
  for (const kind of ['dragover', 'drop']) window.addEventListener(kind, (e) => e.preventDefault())
</script></body></html>`

export class TaskChip {
  private win: BrowserWindow | null = null
  private opening: Promise<void> | null = null
  private wanted: (VoiceTask & { light: boolean; waits: boolean }) | null = null

  constructor(
    private readonly bar: () => BrowserWindow | null,
    private readonly onStop: () => void
  ) {}

  windows(): BrowserWindow[] {
    return this.win && !this.win.isDestroyed() ? [this.win] : []
  }

  /** Null: there is no big task. */
  async show(task: (VoiceTask & { light: boolean; waits: boolean }) | null): Promise<void> {
    this.wanted = task
    if (!task) return this.hide()
    if (!this.win || this.win.isDestroyed()) {
      this.opening ??= this.open().finally(() => void (this.opening = null))
      await this.opening
    }
    const { win, wanted } = this
    if (!wanted) return this.hide()
    if (win && !win.isDestroyed()) await win.webContents.executeJavaScript(`window.setTask(${JSON.stringify(wanted)})`).catch(() => undefined)
  }

  hide(): void {
    this.wanted = null
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
  }

  /** Over the bar or, when that is at the upper edge of the screen, under it. */
  follow(): void {
    const at = this.place()
    if (at && this.win && !this.win.isDestroyed()) this.win.setBounds(at)
  }

  private place(): Rectangle | null {
    const bar = this.bar()
    if (!bar || bar.isDestroyed()) return null
    const b = bar.getBounds()
    const area = screen.getDisplayMatching(b).workArea
    const over = b.y - HEIGHT - GAP
    return { x: Math.round(b.x + (b.width - WIDTH) / 2), y: over >= area.y ? over : b.y + b.height + GAP, width: WIDTH, height: HEIGHT }
  }

  private async open(): Promise<void> {
    const at = this.place()
    if (!at) return
    const win = new BrowserWindow({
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
      ...at,
      webPreferences: { preload: join(__dirname, '../preload/bar.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false }
    })
    this.win = win
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setContentProtection(true)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    // Only this page can speak on this line, and this is all it can say.
    win.webContents.ipc.on('voice-bar', (_event, what: unknown) => {
      if (this.win === win && what === 'stopTask') this.onStop()
    })
    await win.loadURL(dataUrl(PAGE)).catch(() => undefined)
    if (win.isDestroyed() || this.win !== win) return
    this.follow()
    win.showInactive()
  }
}
