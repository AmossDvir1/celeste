import { narrows } from '@shared/voice'
import { appName, type Inspection, type Point, type Rect, type WindowHow } from '@shared/desktop'

/**
 * What Windows knows about the windows on the screen and about the field that has the keyboard. Everything above this speaks in these
 * records, so a fake can stand in for it in the tests. Loaded only when used, and only on Windows (user32 and dwmapi through koffi; UI
 * Automation through its COM interface, which needs no program of ours either).
 */
export interface WinRecord {
  /** The window's handle. */
  id: number
  /** The window that owns this one (a dialog's owner is the window that opened it), or itself. */
  ownerId: number
  pid: number
  title: string
  /** The program, lower case, without ".exe". */
  app: string
  /** The visible frame, in screen pixels. */
  bounds: Rect
  minimized: boolean
  /** Whether it takes clicks: a window waits like this while its dialog is open. */
  enabled: boolean
}

export interface WindowsApi {
  /**
   * The windows a person would see in a window switcher, topmost first. With `all`: every window that is drawn on the screen, menus and
   * pop-ups included, which is what deciding what a picture may show needs (click-through overlays are still left out).
   */
  list(all?: boolean): WinRecord[]
  /** The window that has the keyboard, or null. */
  foreground(): WinRecord | null
  /** The window under a point, or null. */
  at(p: Point): WinRecord | null
  /** The handle of the window under a point, or 0: the same window as `at`, without asking anything about it. */
  idAt(p: Point): number
  /** One window by its handle, or null when it has gone. */
  byId(id: number): WinRecord | null
  /**
   * Whether a program runs as an administrator and Celeste does not. Windows then drops every click and key that Celeste sends there, and mostly does not
   * even say so. False when Windows does not tell.
   */
  aboveUs(pid: number): boolean
  /** Asks a window to be small, large or as it was. It is not waited for: a program that hangs would hold everything up. */
  arrange(id: number, how: WindowHow): void
  shown(id: number): 'small' | 'large' | 'normal' | null
  /** Brings a window to the front (and out of the taskbar if it was minimized). Whether it is in front now. */
  focus(id: number): boolean
  /** The field that has the keyboard: whether it takes a password and what it is called. Empty when the system cannot say. */
  /** `withValue`: also what is written in it now. */
  focusedField(withValue?: boolean): Inspection
  /** The button or field under a point: what it is called. */
  elementAt(p: Point): Inspection
  /**
   * The things in a window a person could press or type into, in reading order (buttons, links, fields, menu items, tabs, list rows),
   * in screen pixels. Elements that are off screen, disabled or have no size are left out, and a password field has no name here.
   * At most `max`.
   */
  elementsOf(windowId: number, max?: number): UiElement[]
  /** A small grey picture of a part of the screen, or of the main screen: one byte for each cell. Null when Windows gives none. */
  glance(area: Rect | null, width: number, height: number): Uint8Array | null
  /** The taskbar, for `elementsOf`, or 0. */
  taskbar?(): number
}

/** One thing in a window that can be pressed or typed into. */
export interface UiElement {
  /** Plain words: "button", "text field", "link". */
  role: string
  name: string
  /** In screen pixels. */
  bounds: Rect
  password?: boolean
  /** A switch or a box to tick that is on or off now. Not there for anything else. */
  on?: boolean
  /** Only for a tab: whether it is the one that is open. */
  open?: boolean
  /** It takes text: a text field, or a search field that also opens a list, which Windows calls a dropdown. */
  field?: true
  /** What is in a field that only shows what fits it, such as an old search. No other field is looked into. */
  has?: string
}

/** The kinds of element worth listing, by their UI Automation control type. */
export const UIA_ROLES: Record<number, string> = {
  50000: 'button',
  50002: 'checkbox',
  50003: 'dropdown',
  50004: 'text field',
  50005: 'link',
  50007: 'list item',
  50011: 'menu item',
  50013: 'radio button',
  50015: 'slider',
  50016: 'spinner',
  50019: 'tab',
  50024: 'tree item',
  50031: 'split button'
}

/**
 * What a tab is called without what the browser adds to it. Edge and Chrome say how much memory it uses ("Mail - Memory usage - 19.1 MB"), which is
 * another number every few seconds, so the tab would have another name each time.
 */
export const tabName = (name: string): string => name.replace(/ - [^-]{2,40} - [\d.,]+\s*(?:[KMGT]B|[קמג]["״]ב)$/i, '')

const GA_ROOT = 2
const GW_OWNER = 4
const WS_EX_TOOLWINDOW = 0x80
const WS_EX_TRANSPARENT = 0x20
const DWMWA_EXTENDED_FRAME_BOUNDS = 9
const DWMWA_CLOAKED = 14

// IUIAutomation and IUIAutomationElement are COM interfaces; these are the places of the calls we make in their tables of functions.
const UIA_GET_FOCUSED_ELEMENT = 8
const UIA_ELEMENT_FROM_POINT = 7
const UIA_ELEMENT_FROM_HANDLE = 6
const UIA_CONTROL_VIEW_CONDITION = 18
const UIA_CREATE_CACHE_REQUEST = 20
const UIA_CREATE_PROPERTY_CONDITION = 23
const UIA_CREATE_AND_CONDITION = 25
const UIA_CREATE_OR_CONDITION_FROM_ARRAY = 30
const UIACACHE_ADD_PROPERTY = 3
const UIACACHE_PUT_ELEMENT_MODE = 11
const UIAELEMENT_FIND_ALL_CACHED = 8
const UIAELEMENT_PROPERTY = 10
const UIAELEMENT_CACHED_PROPERTY = 12
const UIAELEMENT_CONTROL_TYPE = 21
const UIAELEMENT_NAME = 23
const UIAELEMENT_ISPASSWORD = 35
const UIAELEMENT_CACHED_CONTROL_TYPE = 53
const UIAELEMENT_CACHED_NAME = 55
const UIAELEMENT_CACHED_ISPASSWORD = 67
const UIAELEMENT_CACHED_BOUNDING_RECT = 75
const UIAARRAY_LENGTH = 3
const UIAARRAY_GET_ELEMENT = 4
const TREE_SCOPE_DESCENDANTS = 4
const RELEASE = 2
const PROP_BOUNDING_RECT = 30001
const PROP_CONTROL_TYPE = 30003
const PROP_NAME = 30005
const PROP_IS_ENABLED = 30010
const PROP_IS_PASSWORD = 30019
const PROP_IS_OFFSCREEN = 30022
const PROP_HAS_TEXT = 30040
const PROP_VALUE = 30045
const PROP_VALUE_IS_READONLY = 30046
const PROP_IS_SELECTED = 30079
const PROP_TOGGLE_STATE = 30086
const VT_I4 = 3
const VT_BSTR = 8
const VT_BOOL = 11
const VARIANT_TRUE = 0xffff

const SRCCOPY = 0x00cc0020
/** Averages what it makes smaller, so that a thin line that moves is not missed. */
const HALFTONE = 4

export function createWindowsApi(): WindowsApi {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi') as typeof import('koffi')
  const user32 = koffi.load('user32.dll')
  const dwm = koffi.load('dwmapi.dll')
  const kernel32 = koffi.load('kernel32.dll')
  const ole32 = koffi.load('ole32.dll')
  const oleaut32 = koffi.load('oleaut32.dll')
  const advapi32 = koffi.load('advapi32.dll')

  const RECT = koffi.struct('CLWRECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' })
  const POINT = koffi.struct('CLWPOINT', { x: 'int32', y: 'int32' })
  const CLWEnumProc = koffi.proto('bool __stdcall CLWEnumProc(intptr hwnd, intptr lparam)')
  const EnumWindows = user32.func('bool __stdcall EnumWindows(CLWEnumProc *cb, intptr lparam)')
  const FindWindowW = user32.func('intptr __stdcall FindWindowW(str16 cls, str16 name)')
  const IsWindow = user32.func('bool __stdcall IsWindow(intptr h)')
  const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr h)')
  const IsIconic = user32.func('bool __stdcall IsIconic(intptr h)')
  const IsWindowEnabled = user32.func('bool __stdcall IsWindowEnabled(intptr h)')
  const ShowWindow = user32.func('bool __stdcall ShowWindow(intptr h, int cmd)')
  const ShowWindowAsync = user32.func('bool __stdcall ShowWindowAsync(intptr h, int cmd)')
  const IsZoomed = user32.func('bool __stdcall IsZoomed(intptr h)')
  const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(intptr h, _Out_ uint16 *buf, int max)')
  const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr h, _Out_ uint32 *pid)')
  const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr h, _Out_ CLWRECT *r)')
  const GetAncestor = user32.func('intptr __stdcall GetAncestor(intptr h, uint32 flags)')
  const GetWindow = user32.func('intptr __stdcall GetWindow(intptr h, uint32 which)')
  const GetForegroundWindow = user32.func('intptr __stdcall GetForegroundWindow()')
  const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(intptr h)')
  const BringWindowToTop = user32.func('bool __stdcall BringWindowToTop(intptr h)')
  const AttachThreadInput = user32.func('bool __stdcall AttachThreadInput(uint32 from, uint32 to, bool attach)')
  const WindowFromPoint = user32.func('intptr __stdcall WindowFromPoint(CLWPOINT p)')
  const GetWindowLongW = user32.func('int32 __stdcall GetWindowLongW(intptr h, int idx)')
  const GetCurrentThreadId = kernel32.func('uint32 __stdcall GetCurrentThreadId()')
  const DwmFrame = dwm.func('int32 __stdcall DwmGetWindowAttribute(intptr h, uint32 attr, _Out_ CLWRECT *out, uint32 size)')
  const DwmInt = dwm.func('int32 __stdcall DwmGetWindowAttribute(intptr h, uint32 attr, _Out_ int32 *out, uint32 size)')
  const OpenProcess = kernel32.func('intptr __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)')
  const CloseHandle = kernel32.func('bool __stdcall CloseHandle(intptr h)')
  const OpenProcessToken = advapi32.func('bool __stdcall OpenProcessToken(intptr process, uint32 access, _Out_ intptr *token)')
  const GetTokenInformation = advapi32.func('bool __stdcall GetTokenInformation(intptr token, int32 what, _Out_ uint32 *out, uint32 size, _Out_ uint32 *used)')
  const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(intptr h, uint32 flags, _Out_ uint16 *buf, _Inout_ uint32 *size)')

  // For a small grey picture of the screen (settle.ts). Loaded with the first one.
  let small: ((area: Rect | null, width: number, height: number) => Uint8Array | null) | undefined
  const smaller = (): NonNullable<typeof small> => {
    const gdi32 = koffi.load('gdi32.dll')
    const GetDC = user32.func('intptr __stdcall GetDC(intptr h)')
    const ReleaseDC = user32.func('int __stdcall ReleaseDC(intptr h, intptr dc)')
    const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int what)')
    const CreateCompatibleDC = gdi32.func('intptr __stdcall CreateCompatibleDC(intptr dc)')
    const CreateCompatibleBitmap = gdi32.func('intptr __stdcall CreateCompatibleBitmap(intptr dc, int w, int h)')
    const SelectObject = gdi32.func('intptr __stdcall SelectObject(intptr dc, intptr what)')
    const DeleteDC = gdi32.func('bool __stdcall DeleteDC(intptr dc)')
    const DeleteObject = gdi32.func('bool __stdcall DeleteObject(intptr what)')
    const SetStretchBltMode = gdi32.func('int __stdcall SetStretchBltMode(intptr dc, int mode)')
    const StretchBlt = gdi32.func('bool __stdcall StretchBlt(intptr to, int x, int y, int w, int h, intptr from, int fx, int fy, int fw, int fh, uint32 how)')
    koffi.struct('CLWBITMAPHEAD', { size: 'uint32', w: 'int32', h: 'int32', planes: 'uint16', bits: 'uint16', packed: 'uint32', bytes: 'uint32', px: 'int32', py: 'int32', used: 'uint32', needed: 'uint32' })
    const GetDIBits = gdi32.func('int __stdcall GetDIBits(intptr dc, intptr bitmap, uint32 from, uint32 lines, _Out_ uint8 *out, _Inout_ CLWBITMAPHEAD *head, uint32 use)')
    return (area, width, height) => {
      const from = area ?? { x: 0, y: 0, width: GetSystemMetrics(0) as number, height: GetSystemMetrics(1) as number }
      const screen = GetDC(0) as number
      if (!screen) return null
      const dc = CreateCompatibleDC(screen) as number
      const bitmap = CreateCompatibleBitmap(screen, width, height) as number
      try {
        const was = SelectObject(dc, bitmap)
        SetStretchBltMode(dc, HALFTONE)
        const drawn = StretchBlt(dc, 0, 0, width, height, screen, from.x, from.y, from.width, from.height, SRCCOPY)
        SelectObject(dc, was)
        const px = new Uint8Array(width * height * 4)
        // The height below nothing: the first line is the top one.
        const head = { size: 40, w: width, h: -height, planes: 1, bits: 32, packed: 0, bytes: 0, px: 0, py: 0, used: 0, needed: 0 }
        if (!drawn || GetDIBits(dc, bitmap, 0, height, px, head, 0) !== height) return null
        const grey = new Uint8Array(width * height)
        for (let i = 0; i < grey.length; i++) grey[i] = ((px[4 * i] as number) * 29 + (px[4 * i + 1] as number) * 150 + (px[4 * i + 2] as number) * 77) >> 8
        return grey
      } finally {
        DeleteObject(bitmap)
        DeleteDC(dc)
        ReleaseDC(0, screen)
      }
    }
  }

  const text = (buf: Uint16Array, n: number) => String.fromCharCode(...buf.subarray(0, Math.max(0, n)))
  const titleOf = (h: number) => {
    const buf = new Uint16Array(512)
    return text(buf, GetWindowTextW(h, buf, 512) as number)
  }
  const exeOf = (pid: number): string => {
    const h = OpenProcess(0x1000, false, pid) as number // PROCESS_QUERY_LIMITED_INFORMATION
    if (!h) return ''
    try {
      const buf = new Uint16Array(1024)
      const size = [1024]
      return QueryFullProcessImageNameW(h, 0, buf, size) ? text(buf, size[0] as number) : ''
    } finally {
      CloseHandle(h)
    }
  }
  const elevated = (pid: number): boolean => {
    const h = OpenProcess(0x1000, false, pid) as number
    if (!h) return false
    const token = [0]
    try {
      if (!OpenProcessToken(h, 8, token)) return false // TOKEN_QUERY
      const on = [0]
      return !!GetTokenInformation(token[0], 20, on, 4, [0]) && on[0] !== 0 // TokenElevation
    } finally {
      if (token[0]) CloseHandle(token[0])
      CloseHandle(h)
    }
  }
  let weAre: boolean | undefined
  const frameOf = (h: number): Rect => {
    const f = { left: 0, top: 0, right: 0, bottom: 0 }
    // The visible frame, without the invisible border Windows adds round a window for resizing; the plain rectangle if it cannot say.
    if (DwmFrame(h, DWMWA_EXTENDED_FRAME_BOUNDS, f, 16) !== 0) GetWindowRect(h, f)
    return { x: f.left, y: f.top, width: f.right - f.left, height: f.bottom - f.top }
  }
  /**
   * The window a dialog belongs to, all the way up. Not GetAncestor: that one misses a dialog without the style WS_POPUP, which many programs open.
   * Owners that nobody can see are left out: some programs hang all their windows on one of those, and then every window would belong to it.
   */
  const ownerOf = (h: number): number => {
    let top = h
    for (let i = 0; i < 8; i++) {
      const up = GetWindow(top, GW_OWNER) as number
      if (!up || !IsWindowVisible(up)) return top
      const f = frameOf(up)
      if (f.width < 2 || f.height < 2) return top
      top = up
    }
    return top
  }
  const record = (h: number): WinRecord | null => {
    if (!h || !IsWindow(h)) return null
    const pid = [0]
    GetWindowThreadProcessId(h, pid)
    return { id: h, ownerId: ownerOf(h), pid: pid[0] as number, title: titleOf(h), app: appName(exeOf(pid[0] as number)), bounds: frameOf(h), minimized: !!IsIconic(h), enabled: !!IsWindowEnabled(h) }
  }

  const list = (all = false): WinRecord[] => {
    const handles: number[] = []
    const cb = koffi.register((h: number) => {
      handles.push(h)
      return true
    }, koffi.pointer(CLWEnumProc))
    try {
      EnumWindows(cb, 0)
    } finally {
      koffi.unregister(cb)
    }
    const out: WinRecord[] = []
    for (const h of handles) {
      if (!IsWindowVisible(h)) continue
      const style = GetWindowLongW(h, -20) as number
      if (all ? style & WS_EX_TRANSPARENT : style & WS_EX_TOOLWINDOW) continue
      const cloaked = [0] // windows of other virtual desktops and suspended apps are "visible" but cloaked
      DwmInt(h, DWMWA_CLOAKED, cloaked, 4)
      if (cloaked[0]) continue
      const r = record(h)
      if (r && (all || r.title)) out.push(r)
    }
    return out
  }

  const topLevel = (h: number) => (h ? (GetAncestor(h, GA_ROOT) as number) || h : 0)
  const idAt = (p: Point): number => topLevel(WindowFromPoint({ x: Math.round(p.x), y: Math.round(p.y) }) as number)

  // ---- UI Automation, by its COM interface.
  const GUID = koffi.struct('CLWGUID', { d1: 'uint32', d2: 'uint16', d3: 'uint16', d4: koffi.array('uint8', 8) })
  const guid = (s: string) => {
    const b = Buffer.from(s.replace(/[{}-]/g, ''), 'hex')
    return { d1: b.readUInt32BE(0), d2: b.readUInt16BE(4), d3: b.readUInt16BE(6), d4: [...b.subarray(8, 16)] }
  }
  const CoInitializeEx = ole32.func('int32 __stdcall CoInitializeEx(void *r, uint32 flags)')
  const CoCreateInstance = ole32.func('int32 __stdcall CoCreateInstance(CLWGUID *clsid, void *outer, uint32 ctx, CLWGUID *iid, _Out_ void **ppv)')
  const SysFreeString = oleaut32.func('void __stdcall SysFreeString(void *s)')
  const PGetFocused = koffi.proto('int32 __stdcall GetFocusedElement(void *self, _Out_ void **out)')
  const PElementFromPoint = koffi.proto('int32 __stdcall ElementFromPoint(void *self, CLWPOINT p, _Out_ void **out)')
  const PGetBool = koffi.proto('int32 __stdcall GetBool(void *self, _Out_ int32 *out)')
  const PGetBstr = koffi.proto('int32 __stdcall GetBstr(void *self, _Out_ void **out)')
  const PRelease = koffi.proto('uint32 __stdcall Release(void *self)')
  const PElementFromHandle = koffi.proto('int32 __stdcall ElementFromHandle(void *self, intptr hwnd, _Out_ void **out)')
  const PFindAllCached = koffi.proto('int32 __stdcall FindAllBuildCache(void *self, int32 scope, void *cond, void *request, _Out_ void **out)')
  koffi.struct('CLWVARIANT', { vt: 'uint16', r1: 'uint16', r2: 'uint16', r3: 'uint16', val: 'int64', pad: 'int64' })
  const PCondition = koffi.proto('int32 __stdcall CreatePropertyCondition(void *self, int32 property, CLWVARIANT value, _Out_ void **out)')
  const PGetProperty = koffi.proto('int32 __stdcall GetCachedPropertyValue(void *self, int32 property, _Out_ CLWVARIANT *out)')
  const PAnd = koffi.proto('int32 __stdcall CreateAndCondition(void *self, void *a, void *b, _Out_ void **out)')
  const POr = koffi.proto('int32 __stdcall CreateOrConditionFromNativeArray(void *self, void **list, int32 count, _Out_ void **out)')
  const PSetInt = koffi.proto('int32 __stdcall SetInt(void *self, int32 value)')
  const PGetItem = koffi.proto('int32 __stdcall GetElement(void *self, int32 i, _Out_ void **out)')
  const PGetRect = koffi.proto('int32 __stdcall GetRect(void *self, _Out_ CLWRECT *out)')

  // Objects of one kind share one table of functions, so each function is looked up once and kept: a list of buttons makes a thousand calls.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tables = new Map<bigint, any[]>()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const slot = (obj: unknown, i: number, proto: any): any => {
    const table = koffi.decode(obj, 'void *')
    const key = koffi.address(table)
    let functions = tables.get(key)
    if (!functions) tables.set(key, (functions = []))
    return (functions[i] ??= koffi.decode(koffi.decode(table, i * 8, 'void *'), proto))
  }
  let automation: unknown = null
  const uia = (): unknown => {
    if (automation) return automation
    CoInitializeEx(null, 2) // already started by the window system on this thread, which is fine
    const out: unknown[] = [null]
    const hr = CoCreateInstance(guid('ff48dba4-60ef-4201-aa87-54103eef594e'), null, 1, guid('30cbe57d-d9d0-452a-ab13-7ac5ac4825ee'), out) as number
    if (hr !== 0 || !out[0]) throw new Error('UI Automation is not available.')
    automation = out[0]
    return automation
  }
  const describe = (el: unknown, isPassword = UIAELEMENT_ISPASSWORD, named = UIAELEMENT_NAME): Inspection => {
    const pw = [0]
    const name: unknown[] = [null]
    const r1 = slot(el, isPassword, PGetBool)(el, pw) as number
    const r2 = slot(el, named, PGetBstr)(el, name) as number
    let label: string | undefined
    if (r2 === 0 && name[0]) {
      label = koffi.decode(name[0], 'char16_t', -1) as string
      SysFreeString(name[0])
    }
    return { password: r1 === 0 ? pw[0] !== 0 : undefined, label: label || undefined }
  }
  const withElement = (get: (a: unknown, out: unknown[]) => number, withValue = false): Inspection => {
    try {
      const a = uia()
      const out: unknown[] = [null]
      if (get(a, out) !== 0 || !out[0]) return {}
      try {
        const kind = [0]
        const tab = slot(out[0], UIAELEMENT_CONTROL_TYPE, PGetBool)(out[0], kind) === 0 && UIA_ROLES[kind[0] as number] === 'tab'
        const info: Inspection = { ...describe(out[0]), ...(tab ? { tab } : {}) }
        // What is in a password field is not read at all.
        const value = withValue && info.password === false ? valueOf(out[0]) : undefined
        return value === undefined ? info : { ...info, value }
      } finally {
        slot(out[0], RELEASE, PRelease)(out[0])
      }
    } catch {
      return {}
    }
  }

  const release = (o: unknown) => {
    if (o) slot(o, RELEASE, PRelease)(o)
  }
  /**
   * What elementsOf asks for, made once: which elements (Windows leaves the others out before they are sent), and the facts to send along
   * with each. Every question to another program is a trip to it and back, so one question for the whole list is what makes this fast.
   */
  let asking: { which: unknown; facts: unknown; fields: unknown; words: unknown } | null = null
  const question = (a: unknown): NonNullable<typeof asking> => {
    if (asking) return asking
    const out: unknown[] = [null]
    const made = (hr: number) => {
      if (hr !== 0 || !out[0]) throw new Error('UI Automation is not available.')
      return out[0]
    }
    const is = (property: number, vt: number, val: number) => made(slot(a, UIA_CREATE_PROPERTY_CONDITION, PCondition)(a, property, { vt, r1: 0, r2: 0, r3: 0, val, pad: 0 }, out))
    const both = (x: unknown, y: unknown) => made(slot(a, UIA_CREATE_AND_CONDITION, PAnd)(a, x, y, out))
    const roles = Object.keys(UIA_ROLES).map((type) => is(PROP_CONTROL_TYPE, VT_I4, Number(type)))
    const role = made(slot(a, UIA_CREATE_OR_CONDITION_FROM_ARRAY, POr)(a, roles, roles.length, out))
    const usable = both(is(PROP_IS_OFFSCREEN, VT_BOOL, 0), is(PROP_IS_ENABLED, VT_BOOL, VARIANT_TRUE))
    const which = both(both(made(slot(a, UIA_CONTROL_VIEW_CONDITION, PGetFocused)(a, out)), role), usable)
    const facts = made(slot(a, UIA_CREATE_CACHE_REQUEST, PGetFocused)(a, out))
    for (const property of [PROP_BOUNDING_RECT, PROP_CONTROL_TYPE, PROP_NAME, PROP_IS_PASSWORD, PROP_IS_SELECTED, PROP_TOGGLE_STATE, PROP_VALUE_IS_READONLY, PROP_HAS_TEXT]) slot(facts, UIACACHE_ADD_PROPERTY, PSetInt)(facts, property)
    slot(facts, UIACACHE_PUT_ELEMENT_MODE, PSetInt)(facts, 0) // only the facts, no line back to each element
    // What is in the fields is asked for by itself, and only when there is one to search with.
    const takes = ['50003', '50004'].map((type) => is(PROP_CONTROL_TYPE, VT_I4, Number(type)))
    const fields = both(made(slot(a, UIA_CREATE_OR_CONDITION_FROM_ARRAY, POr)(a, takes, takes.length, out)), both(usable, is(PROP_IS_PASSWORD, VT_BOOL, 0)))
    const words = made(slot(a, UIA_CREATE_CACHE_REQUEST, PGetFocused)(a, out))
    for (const property of [PROP_BOUNDING_RECT, PROP_VALUE]) slot(words, UIACACHE_ADD_PROPERTY, PSetInt)(words, property)
    slot(words, UIACACHE_PUT_ELEMENT_MODE, PSetInt)(words, 0)
    return (asking = { which, facts, fields, words })
  }
  /** 0 is off and 1 is on. Everything that is no switch says 2, "neither", and so does a box that is ticked for a part of a list only. */
  const isOn = (el: unknown): boolean | undefined => {
    const value = { vt: 0, r1: 0, r2: 0, r3: 0, val: 0, pad: 0 }
    if ((slot(el, UIAELEMENT_CACHED_PROPERTY, PGetProperty)(el, PROP_TOGGLE_STATE, value) as number) !== 0 || value.vt !== VT_I4) return undefined
    const state = Number(BigInt(value.val) & 0xffffffffn)
    return state === 0 ? false : state === 1 ? true : undefined
  }
  const isTrue = (el: unknown, property: number): boolean | undefined => {
    const value = { vt: 0, r1: 0, r2: 0, r3: 0, val: 0, pad: 0 }
    if ((slot(el, UIAELEMENT_CACHED_PROPERTY, PGetProperty)(el, property, value) as number) !== 0 || value.vt !== VT_BOOL) return undefined
    return (BigInt(value.val) & 0xffffn) !== 0n
  }
  /** Whether text can be put in it. A list to choose from says that it is not locked either, but it has no text of its own. */
  const takesText = (el: unknown, role: string): boolean => isTrue(el, PROP_VALUE_IS_READONLY) === false && (role === 'text field' || isTrue(el, PROP_HAS_TEXT) === true)
  /** What is written in a field now, or undefined when the program does not say. */
  const valueOf = (el: unknown, how = UIAELEMENT_PROPERTY): string | undefined => {
    const value = { vt: 0, r1: 0, r2: 0, r3: 0, val: 0, pad: 0 }
    if ((slot(el, how, PGetProperty)(el, PROP_VALUE, value) as number) !== 0 || value.vt !== VT_BSTR) return undefined
    const at = BigInt(value.val)
    if (!at) return ''
    const text = koffi.decode(at, 'char16_t', -1) as string
    SysFreeString(at)
    return text
  }
  /** Puts to the search fields among these what is in them. */
  const lookInto = (root: unknown, fields: UiElement[]): void => {
    const { fields: which, words } = question(uia())
    const found: unknown[] = [null]
    const n = [0]
    try {
      if ((slot(root, UIAELEMENT_FIND_ALL_CACHED, PFindAllCached)(root, TREE_SCOPE_DESCENDANTS, which, words, found) as number) !== 0 || !found[0]) return
      if ((slot(found[0], UIAARRAY_LENGTH, PGetBool)(found[0], n) as number) !== 0) return
      for (let i = 0; i < Math.min(n[0] as number, 50); i++) {
        const item: unknown[] = [null]
        if ((slot(found[0], UIAARRAY_GET_ELEMENT, PGetItem)(found[0], i, item) as number) !== 0 || !item[0]) continue
        const el = item[0]
        try {
          const r = { left: 0, top: 0, right: 0, bottom: 0 }
          if ((slot(el, UIAELEMENT_CACHED_BOUNDING_RECT, PGetRect)(el, r) as number) !== 0) continue
          const field = fields.find((f) => f.bounds.x === r.left && f.bounds.y === r.top && f.bounds.x + f.bounds.width === r.right && f.bounds.y + f.bounds.height === r.bottom)
          const has = field ? (valueOf(el, UIAELEMENT_CACHED_PROPERTY) ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) : ''
          // Some programs give the name of an empty field as what is in it.
          if (field && has && has !== field.name) field.has = has
        } finally {
          release(el)
        }
      }
    } finally {
      release(found[0])
    }
  }
  const elementsOf = (windowId: number, max = 200): UiElement[] => {
    const a = uia()
    const { which, facts } = question(a)
    const out: UiElement[] = []
    const root: unknown[] = [null]
    if ((slot(a, UIA_ELEMENT_FROM_HANDLE, PElementFromHandle)(a, windowId, root) as number) !== 0 || !root[0]) return out
    const found: unknown[] = [null]
    try {
      if ((slot(root[0], UIAELEMENT_FIND_ALL_CACHED, PFindAllCached)(root[0], TREE_SCOPE_DESCENDANTS, which, facts, found) as number) !== 0 || !found[0]) return out
      const n = [0]
      if ((slot(found[0], UIAARRAY_LENGTH, PGetBool)(found[0], n) as number) !== 0) return out
      for (let i = 0; i < (n[0] as number) && out.length < max; i++) {
        const item: unknown[] = [null]
        if ((slot(found[0], UIAARRAY_GET_ELEMENT, PGetItem)(found[0], i, item) as number) !== 0 || !item[0]) continue
        const el = item[0]
        try {
          const type = [0]
          if ((slot(el, UIAELEMENT_CACHED_CONTROL_TYPE, PGetBool)(el, type) as number) !== 0) continue
          const role = UIA_ROLES[type[0] as number]
          if (!role) continue
          const r = { left: 0, top: 0, right: 0, bottom: 0 }
          if ((slot(el, UIAELEMENT_CACHED_BOUNDING_RECT, PGetRect)(el, r) as number) !== 0) continue
          if (r.right - r.left < 2 || r.bottom - r.top < 2) continue
          const info = describe(el, UIAELEMENT_CACHED_ISPASSWORD, UIAELEMENT_CACHED_NAME)
          const on = isOn(el)
          const field = !info.password && (role === 'text field' || role === 'dropdown') && takesText(el, role)
          const name = (info.label ?? '').replace(/\s+/g, ' ').trim()
          out.push({
            role: info.password ? 'password field' : role,
            name: info.password ? '' : (role === 'tab' ? tabName(name) : name).slice(0, 120),
            bounds: { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top },
            ...(info.password ? { password: true } : {}),
            ...(on === undefined ? {} : { on }),
            ...(role === 'tab' ? { open: isTrue(el, PROP_IS_SELECTED) === true } : {}),
            ...(field ? { field: true as const } : {})
          })
        } finally {
          release(el)
        }
      }
      const looks = out.filter((e) => e.field && narrows(e))
      if (looks.length) lookInto(root[0], looks)
    } finally {
      release(found[0])
      release(root[0])
    }
    return out
  }

  return {
    list,
    elementsOf,
    foreground: () => {
      const h = topLevel(GetForegroundWindow() as number)
      return h ? record(h) : null
    },
    at: (p) => {
      const h = idAt(p)
      return h ? record(h) : null
    },
    idAt,
    byId: (id) => record(id),
    glance: (area, width, height) => (small ??= smaller())(area, width, height),
    taskbar: () => Number(FindWindowW('Shell_TrayWnd', null)) || 0,
    aboveUs: (pid) => !(weAre ??= elevated(process.pid)) && elevated(pid),
    // SW_MINIMIZE, SW_MAXIMIZE, SW_RESTORE
    arrange: (id, how) => void ShowWindowAsync(id, how === 'minimize' ? 6 : how === 'maximize' ? 3 : 9),
    shown: (id) => (!IsWindow(id) ? null : IsIconic(id) ? 'small' : IsZoomed(id) ? 'large' : 'normal'),
    focus: (id) => {
      if (!IsWindow(id)) return false
      if (IsIconic(id)) ShowWindow(id, 9) // SW_RESTORE
      // Windows only lets the program that has the keyboard hand it on, so this thread joins the one that has it for a moment.
      const front = GetForegroundWindow() as number
      const mine = GetCurrentThreadId() as number
      const theirs = front ? (GetWindowThreadProcessId(front, [0]) as number) : 0
      if (theirs && theirs !== mine) AttachThreadInput(mine, theirs, true)
      try {
        BringWindowToTop(id)
        SetForegroundWindow(id)
      } finally {
        if (theirs && theirs !== mine) AttachThreadInput(mine, theirs, false)
      }
      return topLevel(GetForegroundWindow() as number) === (GetAncestor(id, GA_ROOT) as number || id)
    },
    focusedField: (withValue = false) => withElement((a, out) => slot(a, UIA_GET_FOCUSED_ELEMENT, PGetFocused)(a, out) as number, withValue),
    elementAt: (p) => withElement((a, out) => slot(a, UIA_ELEMENT_FROM_POINT, PElementFromPoint)(a, { x: Math.round(p.x), y: Math.round(p.y) }, out) as number)
  }
}
