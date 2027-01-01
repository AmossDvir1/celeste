/**
 * How Celeste writes a date or a time, everywhere, on the computer and on the phone: "4:30 PM", "Dec 31", "Dec 31, 4:30 PM", and
 * the year only for a day far from now. The words are English, like the rest of the app. The clock is the computer's or the
 * phone's own: with AM and PM, or 24 hours ("16:30").
 */

let twelve: boolean | undefined
/** Whether this computer or phone writes the time with AM and PM. */
export const twelveHours = (): boolean => (twelve ??= new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 === true)

export interface WhenOptions {
  /** With AM and PM. Left out: as this computer or phone has it. */
  h12?: boolean
  /** The IANA name of a time zone. Left out: this computer's. */
  timeZone?: string
}

export function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString()
}

/** "4:30 PM", or "16:30". */
export function timeText(at: number, { h12 = twelveHours(), timeZone }: WhenOptions = {}): string {
  // Newer versions put a narrow space before AM and PM, others a normal one.
  return new Date(at).toLocaleTimeString('en-US', { hour: h12 ? 'numeric' : '2-digit', minute: '2-digit', hourCycle: h12 ? 'h12' : 'h23', timeZone }).replace(/\s/g, ' ')
}

/** "Dec 31", or "Feb 3, 2025" when it is another year and not close: on New Year's Eve, tomorrow is "Jan 1". */
export function dayText(at: number, now = Date.now(), { timeZone }: WhenOptions = {}): string {
  const far = Math.abs(at - now) > 183 * 86_400_000 && new Date(at).getFullYear() !== new Date(now).getFullYear()
  const year = far ? 'numeric' : undefined
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year, timeZone })
}

/** The time today, and the day with the time on any other day. */
export function whenText(at: number, now = Date.now(), o: WhenOptions = {}): string {
  return sameDay(at, now) ? timeText(at, o) : `${dayText(at, now, o)}, ${timeText(at, o)}`
}

/** The time today, and only the day on any other day: for a list, where there is little room. */
export function shortWhen(at: number, now = Date.now(), o: WhenOptions = {}): string {
  return sameDay(at, now) ? timeText(at, o) : dayText(at, now, o)
}

/** A time that repeats, kept as "08:15": "8:15 AM", or "08:15". */
export function clockText(time: string, h12 = twelveHours()): string {
  const [h, m] = time.split(':').map(Number) as [number, number]
  return h12 ? `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` : time
}
