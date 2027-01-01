/*
 * What belongs to the computer or the phone itself, and is asked or done at once, without going through any screen (docs/plans/VOICE_CONTROL_PLAN.md,
 * section 26): the battery, the volume, a timer, a page of the settings. Finding the battery by reading the settings took ten steps, and each step costs
 * a second and all that was said so far. Whoever does it answers with facts, which are numbers mostly, and what Gemini is told of them is worked out here.
 */

export const DEVICE_PAGES = ['wifi', 'bluetooth', 'network', 'airplane', 'display', 'sound', 'notifications', 'battery', 'storage', 'apps', 'location', 'security', 'privacy', 'accounts', 'date', 'language', 'keyboard', 'accessibility', 'update', 'about'] as const
export type DevicePage = (typeof DEVICE_PAGES)[number]

export type DeviceAsk =
  | { what: 'battery' | 'storage' | 'time' }
  /** 0 to 100. Without it: how loud it is. */
  | { what: 'volume'; to?: number }
  | { what: 'flashlight'; to: boolean }
  /** In seconds. */
  | { what: 'timer'; to: number }
  /** "07:30". Without it: when the next one rings. */
  | { what: 'alarm'; to?: string }
  | { what: 'settings'; to: DevicePage }

export type DeviceWhere = 'computer' | 'phone'
export const DEVICE_WHAT: Record<DeviceWhere, readonly DeviceAsk['what'][]> = {
  computer: ['battery', 'storage', 'time', 'volume', 'settings'],
  phone: ['battery', 'storage', 'time', 'volume', 'flashlight', 'timer', 'alarm', 'settings']
}

/** What came of it. `none`: there is no battery in it, or no alarm is set. `minutes`: until it is full or empty. */
export interface DeviceFacts {
  none?: boolean
  percent?: number
  charging?: boolean
  saver?: boolean
  minutes?: number
  free?: number
  total?: number
  volume?: number
  muted?: boolean
  /** The day and the time, as "2026-12-29T07:30" where it is. */
  at?: string
}

const DAY_S = 86_400
const OTHER_NAMES: Record<string, DevicePage> = {
  wlan: 'wifi', internet: 'network', mobiledata: 'network', data: 'network', connections: 'network', flightmode: 'airplane', airplanemode: 'airplane', screen: 'display', brightness: 'display', darkmode: 'display', darktheme: 'display',
  nightlight: 'display', wallpaper: 'display', volume: 'sound', sounds: 'sound', audio: 'sound', power: 'battery', programs: 'apps', applications: 'apps', gps: 'location', time: 'date', dateandtime: 'date', region: 'language', languages: 'language', updates: 'update', softwareupdate: 'update',
  system: 'about', aboutphone: 'about', account: 'accounts'
}

const two = (n: number) => String(n).padStart(2, '0')

function seconds(value: string): number | null {
  const v = value.trim().toLowerCase()
  const clock = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(v)
  if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3])
  let sum = 0
  // "5", "0.5", "90 seconds", "1 hour 30 minutes".
  const rest = v.replace(/(\d+(?:\.\d+)?)\s*(h|hours?|hrs?|m|min|mins|minutes?|s|secs?|seconds?)?(?=$|[\s,]|\d)/g, (_all, n: string, unit = 'm') => {
    sum += Number(n) * (unit.startsWith('h') ? 3600 : unit.startsWith('s') ? 1 : 60)
    return ''
  })
  return rest.replace(/\band\b|[\s,]/g, '') || sum <= 0 ? null : Math.round(sum)
}

function timeOfDay(value: string): string | null {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(value.trim())
  if (!m) return null
  const half = m[3]?.toLowerCase()
  const [hour, minute] = [Number(m[1]), Number(m[2] ?? 0)]
  if (minute > 59 || hour > 23 || (half && (hour < 1 || hour > 12))) return null
  return `${two(half ? (hour % 12) + (half === 'pm' ? 12 : 0) : hour)}:${two(minute)}`
}

/** What a call of Gemini asks for, or why that cannot be. */
export function deviceAsk(what: string, value: string, where: DeviceWhere): DeviceAsk | { no: string } {
  const is = DEVICE_WHAT[where].find((w) => w === what.trim().toLowerCase())
  const v = value.trim()
  switch (is) {
    case undefined:
      return { no: `This ${where} does not do “${what}” directly. Go the way through its ${where === 'phone' ? 'apps' : 'programs'} instead.` }
    case 'battery':
    case 'storage':
    case 'time':
      return { what: is }
    case 'volume': {
      if (!v) return { what: is }
      const n = Number(/^(\d+(?:\.\d+)?)\s*%?$/.exec(v)?.[1] ?? NaN)
      return Number.isFinite(n) ? { what: is, to: Math.min(100, Math.round(n)) } : { no: 'Give the volume as a number from 0 to 100. For a little louder or softer press volumeup or volumedown.' }
    }
    case 'flashlight':
      return /\b(on|true)\b/i.test(v) ? { what: is, to: true } : /\b(off|false)\b/i.test(v) ? { what: is, to: false } : { no: 'Give “on” or “off”.' }
    case 'timer': {
      const s = seconds(v)
      return s && s <= DAY_S ? { what: is, to: s } : { no: 'Give the minutes as a number, such as 5 or 0.5. If the person did not say how long, ask them.' }
    }
    case 'alarm': {
      if (!v) return { what: is }
      const at = timeOfDay(v)
      return at ? { what: is, to: at } : { no: 'Give the time as 07:30. If the person did not say when, ask them.' }
    }
    case 'settings': {
      const name = v.toLowerCase().replace(/[^a-z]/g, '').replace(/settings$/, '')
      const page = DEVICE_PAGES.find((p) => p === name) ?? OTHER_NAMES[name]
      return page ? { what: is, to: page } : { no: `There is no page “${v}”. These are there: ${DEVICE_PAGES.join(', ')}. For any other, open the settings and go on from there.` }
    }
  }
}

const lasts = (minutes: number) => {
  const [h, m] = [Math.floor(minutes / 60), Math.round(minutes % 60)]
  return [h ? `${h} hour${h > 1 ? 's' : ''}` : '', m || !h ? `${m} minute${m === 1 ? '' : 's'}` : ''].filter(Boolean).join(' ')
}
const span = (s: number) => (s % 60 ? (s < 60 ? `${s} seconds` : `${lasts(Math.floor(s / 60))} ${s % 60} seconds`) : lasts(s / 60))
const size = (bytes: number) => (bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : `${bytes < 1e10 ? (bytes / 1e9).toFixed(1) : Math.round(bytes / 1e9)} GB`)
/** "Wednesday, 30 December 2026, 07:30", from what the clock there says. */
const day = (at: string) => {
  const d = new Date(`${at}:00Z`)
  return Number.isNaN(d.getTime()) ? null : `${d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).replace(/^(\w+) /, '$1, ')}, ${at.slice(11, 16)}`
}

const ANSWER = 'If that is what they asked, tell them in one short sentence, in their language. If something is left to do, go on with it.'
const DID = 'If something is left to do, go on with it. If not, say “Done”.'

/** What Gemini is told. Null: nothing useful came back. */
export function deviceWords(ask: DeviceAsk, f: DeviceFacts, where: DeviceWhere): string | null {
  switch (ask.what) {
    case 'battery':
      if (f.none) return `This ${where} has no battery. ${ANSWER}`
      return f.percent === undefined ? null : `The battery is at ${f.percent} percent, and it is ${f.charging ? 'charging' : 'not charging'}${f.minutes ? `, ${f.charging ? 'full' : 'empty'} in about ${lasts(f.minutes)}` : ''}.${f.saver ? ' Battery saver is on.' : ''} ${ANSWER}`
    case 'storage':
      return f.free === undefined || !f.total ? null : `${size(f.free)} of ${size(f.total)} are free. ${ANSWER}`
    case 'time':
      return f.at && day(f.at) ? `It is ${day(f.at)}. ${ANSWER}` : null
    case 'volume':
      return f.volume === undefined ? null : ask.to === undefined ? `The volume is ${f.volume} of 100${f.muted ? ', but the sound is off' : ''}. ${ANSWER}` : `The volume is ${f.volume} of 100 now. ${DID}`
    case 'flashlight':
      return `The flashlight is ${ask.to ? 'on' : 'off'} now. ${DID}`
    case 'timer':
      return `The clock app was given a timer of ${span(ask.to)}. ${DID}`
    case 'alarm':
      if (ask.to) return `The clock app was given an alarm for ${ask.to}. ${DID}`
      return f.none ? `No alarm is set. ${ANSWER}` : f.at && day(f.at) ? `The next alarm is on ${day(f.at)}. ${ANSWER}` : null
    case 'settings':
      return `The settings are open at the page “${ask.to}”.`
  }
}

/** The same for the bar, in a few words. */
export function deviceShown(ask: DeviceAsk, f: DeviceFacts): string {
  switch (ask.what) {
    case 'battery':
      return f.percent === undefined ? 'looked at the battery' : `battery ${f.percent}%`
    case 'storage':
      return f.free === undefined ? 'looked at the storage' : `${size(f.free)} free`
    case 'time':
      return 'looked at the clock'
    case 'volume':
      return f.volume === undefined ? 'volume' : `volume ${f.volume}`
    case 'flashlight':
      return `flashlight ${ask.to ? 'on' : 'off'}`
    case 'timer':
      return `timer, ${span(ask.to)}`
    case 'alarm':
      return ask.to ? `alarm, ${ask.to}` : 'looked at the alarms'
    case 'settings':
      return `opened the settings: ${ask.to}`
  }
}

/** A phone tells it, so only the shape is trusted. */
export function validFacts(raw: unknown): DeviceFacts {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const n = (k: string, most: number) => (typeof r[k] === 'number' && Number.isFinite(r[k]) && (r[k] as number) >= 0 && (r[k] as number) <= most ? { [k]: Math.round(r[k] as number) } : {})
  const b = (k: string) => (typeof r[k] === 'boolean' ? { [k]: r[k] as boolean } : {})
  return { ...b('none'), ...n('percent', 100), ...b('charging'), ...b('saver'), ...n('minutes', 60 * 24 * 60), ...n('free', 1e16), ...n('total', 1e16), ...n('volume', 100), ...b('muted'), ...(typeof r['at'] === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(r['at']) ? { at: r['at'] } : {}) }
}
