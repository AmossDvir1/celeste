// A person's hands, for the checks that need the real mouse and keyboard (voice-check.mjs, voice-job-check.mjs, voice-talk-check.mjs). Windows only.
import koffi from 'koffi'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** The windows that a check may type into. Anywhere else nothing is typed. */
export const mine = new Set()
const user32 = koffi.load('user32.dll')
const KEYBD = koffi.struct('CHKKEYBDINPUT', { wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr' })
const MOUSE = koffi.struct('CHKMOUSEINPUT', { dx: 'int32', dy: 'int32', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr' })
const INPUT = koffi.struct('CHKINPUT', { type: 'uint32', u: koffi.union({ mi: MOUSE, ki: KEYBD }) })
koffi.struct('CHKLAST', { cbSize: 'uint32', dwTime: 'uint32' })
const SendInput = user32.func('uint32 __stdcall SendInput(uint32 n, CHKINPUT *inputs, int size)')
export const SetCursorPos = user32.func('bool __stdcall SetCursorPos(int x, int y)')
const GetForegroundWindow = user32.func('intptr __stdcall GetForegroundWindow()')
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(intptr h)')
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr h, _Out_ uint32 *pid)')
const AttachThreadInput = user32.func('bool __stdcall AttachThreadInput(uint32 a, uint32 b, bool on)')
const GetCurrentThreadId = koffi.load('kernel32.dll').func('uint32 __stdcall GetCurrentThreadId()')
const GetLastInputInfo = user32.func('bool __stdcall GetLastInputInfo(_Inout_ CHKLAST *p)')
const GetTickCount = koffi.load('kernel32.dll').func('uint32 __stdcall GetTickCount()')
export const front = () => Number(GetForegroundWindow())
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(intptr h, _Out_ uint16 *text, int most)')
/** Which window has the keyboard, for a check that did not expect that one. */
export const frontName = () => {
  const h = GetForegroundWindow()
  const text = new Uint16Array(200)
  const pid = [0]
  GetWindowThreadProcessId(h, pid)
  return `window ${Number(h)} “${String.fromCharCode(...text.subarray(0, GetWindowTextW(h, text, 200)))}” of process ${pid[0]}`
}
/** Brings a window of the check to the front without the mouse, as a program does that opens by itself. */
export const bringToFront = (hwnd) => {
  const me = GetCurrentThreadId()
  const them = GetWindowThreadProcessId(front(), [0])
  AttachThreadInput(me, them, true)
  SetForegroundWindow(hwnd)
  AttachThreadInput(me, them, false)
  return front() === hwnd
}
const FindWindowExW = user32.func('int64 __stdcall FindWindowExW(int64 parent, int64 after, str16 cls, str16 title)')
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(int64 hwnd)')
/** The visible window of a browser that this script started, by its process. */
export const browserWindow = (pid) => {
  for (let h = 0; (h = Number(FindWindowExW(0, h, 'Chrome_WidgetWin_1', null))); ) {
    const p = [0]
    GetWindowThreadProcessId(h, p)
    if (p[0] === pid && IsWindowVisible(h)) return h
  }
  return 0
}
export const sinceTouched = () => {
  const l = { cbSize: 8, dwTime: 0 }
  GetLastInputInfo(l)
  return (GetTickCount() - l.dwTime) >>> 0
}
const key = (vk, up, scan = 0, flags = 0) => ({ type: 1, u: { ki: { wVk: vk, wScan: scan, dwFlags: flags | (up ? 2 : 0), time: 0, dwExtraInfo: 0 } } })
const mouse = (flags) => ({ type: 0, u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } })
const give = (list) => SendInput(list.length, list, koffi.sizeof(INPUT))
export const press = (...vks) => {
  if (!mine.has(front())) throw new Error('A window that is not of this check has the keyboard, so nothing was typed.')
  give([...vks.map((v) => key(v, false)), ...[...vks].reverse().map((v) => key(v, true))])
}
/** Presses keys and holds them. Gives the way to let go. */
export const hold = (...vks) => {
  if (!mine.has(front())) throw new Error('A window that is not of this check has the keyboard, so nothing was pressed.')
  give(vks.map((v) => key(v, false)))
  return () => give([...vks].reverse().map((v) => key(v, true)))
}
/** The keys to talk with, as the bar names them: another program can have the first ones already. */
export const talkKeys = (name) => [0x11, name.includes('Ctrl+Alt+Space') ? 0x12 : 0x10, 0x20]
export const type = async (text, gap = 8) => {
  for (const ch of text) {
    if (!mine.has(front())) throw new Error('A window that is not of this check has the keyboard, so the typing was stopped.')
    give([key(0, false, ch.charCodeAt(0), 4), key(0, true, ch.charCodeAt(0), 4)])
    await sleep(gap)
  }
}
export const ENTER = 0x0d
export const ESC = 0x1b
export const clickAt = async (p) => {
  SetCursorPos(p.x, p.y)
  await sleep(40)
  give([mouse(2)])
  await sleep(25)
  give([mouse(4)])
}
export const drag = async (from, to) => {
  SetCursorPos(from.x, from.y)
  await sleep(60)
  give([mouse(2)])
  for (let i = 1; i <= 15; i++) {
    await sleep(15)
    SetCursorPos(Math.round(from.x + ((to.x - from.x) * i) / 15), Math.round(from.y + ((to.y - from.y) * i) / 15))
  }
  await sleep(60)
  give([mouse(4)])
}

/** Asks a window to close, as its cross does. */
const PostMessageW = user32.func('bool __stdcall PostMessageW(intptr h, uint32 msg, uintptr w, intptr l)')
export const closeWindow = (hwnd) => PostMessageW(hwnd, 0x10, 0, 0)

/** Waits until nobody has touched the mouse and keyboard for ten seconds. */
export async function nobodyIsHere() {
  for (let waited = 0; sinceTouched() < 10_000; waited++) {
    if (waited === 0) console.log('Waiting until nobody has touched the mouse and keyboard for 10 seconds…')
    if (waited > 120) throw new Error('The computer is in use. Run this when nobody needs the mouse.')
    await sleep(1000)
  }
}

const BAR = 'Celeste voice control'
export const EAR = 'Celeste microphone'
/** Whether Celeste's own window has made room. With `restore` it is brought back first, as a click in the taskbar does. */
export const celesteIsAway = (app, restore = false) =>
  app.evaluate(
    ({ BrowserWindow }, [titles, back]) => {
      const win = BrowserWindow.getAllWindows().find((w) => !titles.includes(w.webContents.getTitle()) && w.isMinimizable())
      if (back) win.restore()
      return win.isMinimized()
    },
    [[BAR, EAR], restore]
  )

/** The star's bar of a running Celeste: its page, where it is, and pressing it. Undefined when it does not come. */
export async function theBar(app) {
  const until = Date.now() + 15_000
  let page
  while (!page && Date.now() < until) {
    for (const w of app.windows()) if ((await w.title().catch(() => '')) === BAR) page = w
    if (!page) await sleep(50)
  }
  if (!page) return undefined
  const info = () =>
    app.evaluate(({ BrowserWindow }, title) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents?.getTitle() === title)
      return w && { hwnd: Number(w.getNativeWindowHandle().readBigUInt64LE(0)), ...w.getBounds() }
    }, BAR)
  /** The middle of something on it, in screen pixels. */
  const at = async (id) => {
    const r = await page.locator(id).boundingBox()
    return app.evaluate(
      ({ BrowserWindow, screen }, [p, title]) => {
        const b = BrowserWindow.getAllWindows().find((x) => x.webContents.getTitle() === title).getBounds()
        return screen.dipToScreenPoint({ x: Math.round(b.x + p.x), y: Math.round(b.y + p.y) })
      },
      [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }, BAR]
    )
  }
  const text = (id) => page.locator(id).textContent({ timeout: 1000 }).catch(() => '')
  return { page, info, at, press: async (id) => clickAt(await at(id)), line: () => text('#line'), scope: () => text('#scope'), heard: () => text('#heard') }
}
