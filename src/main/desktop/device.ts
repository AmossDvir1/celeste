import { statfs } from 'node:fs/promises'
import type { DeviceAsk, DeviceFacts, DevicePage } from '@shared/voice-device'

/*
 * The battery, the storage, the clock and the volume of this computer, asked of Windows itself (docs/plans/VOICE_CONTROL_PLAN.md, section 26). Loaded only
 * when used, as in windows.ts. The names of the types here must not be those of windows.ts: koffi knows each name once.
 */

export interface DeviceApi {
  power(): { plugged: boolean; flags: number; percent: number; saver: boolean; seconds: number } | null
  /** 0 to 1, of whatever plays the sound now. Null: nothing can play any. */
  volume(to?: number): { level: number; muted: boolean } | null
}

/** Where the Settings app has these pages. */
export const SETTINGS_PAGES: Record<DevicePage, string> = {
  wifi: 'network-wifi', bluetooth: 'bluetooth', network: 'network-status', airplane: 'network-airplanemode', display: 'display', sound: 'sound', notifications: 'notifications', battery: 'powersleep', storage: 'storagesense', apps: 'appsfeatures',
  location: 'privacy-location', security: 'windowsdefender', privacy: 'privacy', accounts: 'yourinfo', date: 'dateandtime', language: 'regionlanguage', keyboard: 'typing', accessibility: 'easeofaccess', update: 'windowsupdate', about: 'about'
}

const two = (n: number) => String(n).padStart(2, '0')
export const clockAt = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`

/** Everything but the pages of the settings, which are a window (service.ts). Null: Windows did not say. */
export async function deviceFacts(ask: DeviceAsk, api: () => DeviceApi, now = new Date()): Promise<DeviceFacts | null> {
  switch (ask.what) {
    case 'battery': {
      const p = api().power()
      if (!p) return null
      // 128: there is none. 255: it does not know.
      if (p.flags !== 255 && p.flags & 128) return { none: true }
      if (p.percent > 100) return null
      const minutes = !p.plugged && p.seconds > 0 && p.seconds < 0xffffffff ? Math.round(p.seconds / 60) : 0
      return { percent: p.percent, charging: p.plugged && p.flags !== 255 && !!(p.flags & 8), saver: p.saver, ...(minutes ? { minutes } : {}) }
    }
    case 'storage': {
      const disk = await statfs(`${process.env['SystemDrive'] ?? 'C:'}\\`)
      return { free: disk.bavail * disk.bsize, total: disk.blocks * disk.bsize }
    }
    case 'time':
      return { at: clockAt(now) }
    case 'volume': {
      const v = api().volume(ask.to === undefined ? undefined : ask.to / 100)
      return v && { volume: Math.round(v.level * 100), muted: v.muted }
    }
    default:
      return null
  }
}

let loaded: DeviceApi | null = null
export function windowsDevice(): DeviceApi {
  return (loaded ??= load())
}

function load(): DeviceApi {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi') as typeof import('koffi')
  const kernel32 = koffi.load('kernel32.dll')
  const ole32 = koffi.load('ole32.dll')
  koffi.struct('CLDPOWER', { line: 'uint8', flags: 'uint8', percent: 'uint8', saver: 'uint8', left: 'uint32', full: 'uint32' })
  const GetSystemPowerStatus = kernel32.func('bool __stdcall GetSystemPowerStatus(_Out_ CLDPOWER *out)')

  koffi.struct('CLDGUID', { d1: 'uint32', d2: 'uint16', d3: 'uint16', d4: koffi.array('uint8', 8) })
  const guid = (s: string) => {
    const b = Buffer.from(s.replace(/-/g, ''), 'hex')
    return { d1: b.readUInt32BE(0), d2: b.readUInt16BE(4), d3: b.readUInt16BE(6), d4: [...b.subarray(8, 16)] }
  }
  const CoInitializeEx = ole32.func('int32 __stdcall CoInitializeEx(void *r, uint32 flags)')
  const CoCreateInstance = ole32.func('int32 __stdcall CoCreateInstance(CLDGUID *clsid, void *outer, uint32 ctx, CLDGUID *iid, _Out_ void **ppv)')
  const PEndpoint = koffi.proto('int32 __stdcall CLDGetDefaultAudioEndpoint(void *self, int32 flow, int32 role, _Out_ void **out)')
  const PActivate = koffi.proto('int32 __stdcall CLDActivate(void *self, CLDGUID *iid, uint32 ctx, void *params, _Out_ void **out)')
  const PSetLevel = koffi.proto('int32 __stdcall CLDSetLevel(void *self, float level, void *context)')
  const PGetLevel = koffi.proto('int32 __stdcall CLDGetLevel(void *self, _Out_ float *level)')
  const PSetMute = koffi.proto('int32 __stdcall CLDSetMute(void *self, int32 mute, void *context)')
  const PGetMute = koffi.proto('int32 __stdcall CLDGetMute(void *self, _Out_ int32 *mute)')
  const PRelease = koffi.proto('uint32 __stdcall CLDRelease(void *self)')
  type Fn = (...args: unknown[]) => number
  /** The function at this place in the list of an object. */
  const at = (obj: unknown, i: number, proto: unknown) => koffi.decode(koffi.decode(koffi.decode(obj, 'void *'), i * 8, 'void *'), proto as never) as unknown as Fn

  return {
    power() {
      const p = {} as { line: number; flags: number; percent: number; saver: number; left: number }
      return GetSystemPowerStatus(p) ? { plugged: p.line === 1, flags: p.flags, percent: p.percent, saver: p.saver === 1, seconds: p.left } : null
    },
    volume(to) {
      CoInitializeEx(null, 2) // already started by the window system on this thread, which is fine
      const open: unknown[] = []
      /** Something new from Windows, which has to be given back. */
      const get = (call: (out: unknown[]) => number): unknown => {
        const out: unknown[] = [null]
        if (call(out) < 0 || !out[0]) return null
        open.push(out[0])
        return out[0]
      }
      try {
        const all = get((out) => CoCreateInstance(guid('bcde0395-e52f-467c-8e3d-c4579291692e'), null, 1, guid('a95664d2-9614-4f35-a746-de8db63617e6'), out) as number)
        const device = all && get((out) => at(all, 4, PEndpoint)(all, 0, 1, out))
        const level = device && get((out) => at(device, 3, PActivate)(device, guid('5cdf2c82-841e-4546-9722-0cf74078229a'), 23, null, out))
        if (!level) return null
        if (to !== undefined) {
          if (at(level, 7, PSetLevel)(level, Math.max(0, Math.min(1, to)), null) < 0) return null
          // Somebody who wants it at 30 wants to hear it.
          if (to > 0) at(level, 14, PSetMute)(level, 0, null)
        }
        const [is, muted] = [[0], [0]]
        if (at(level, 9, PGetLevel)(level, is) < 0) return null
        at(level, 15, PGetMute)(level, muted)
        return { level: is[0] as number, muted: !!muted[0] }
      } finally {
        for (const o of open.reverse()) at(o, 2, PRelease)(o)
      }
    }
  }
}
