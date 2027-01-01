import { describe, expect, it } from 'vitest'
import { clockText, dayText, shortWhen, timeText, whenText } from './when'

const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).getTime()
const NOW = at(2026, 12, 31, 18, 0)
const am = { h12: true }
const day = { h12: false }

describe('how a date and a time are written', () => {
  it('writes the time as the computer has it, with AM and PM or 24 hours', () => {
    expect(timeText(at(2026, 12, 31, 16, 30), am)).toBe('4:30 PM')
    expect(timeText(at(2026, 12, 31, 16, 30), day)).toBe('16:30')
    expect(timeText(at(2026, 12, 31, 0, 5), am)).toBe('12:05 AM')
    expect(timeText(at(2026, 12, 31, 0, 5), day)).toBe('00:05')
    expect(timeText(Date.parse('2026-11-17T14:00:00Z'), { h12: false, timeZone: 'UTC' })).toBe('14:00')
  })

  it('says the year only when it is another one, and not close', () => {
    expect(dayText(at(2026, 1, 3, 9, 0), NOW)).toBe('Jan 3')
    expect(dayText(at(2025, 1, 3, 9, 0), NOW)).toBe('Jan 3, 2025')
    expect(dayText(at(2027, 9, 3, 9, 0), NOW)).toBe('Sep 3, 2027')
    expect(dayText(at(2027, 1, 1, 9, 0), NOW)).toBe('Jan 1')
    expect(dayText(at(2026, 12, 31, 9, 0), at(2027, 1, 1, 9, 0))).toBe('Dec 31')
  })

  it('leaves the day out today', () => {
    expect(whenText(at(2026, 12, 31, 9, 0), NOW, am)).toBe('9:00 AM')
    expect(whenText(at(2026, 12, 30, 9, 0), NOW, am)).toBe('Dec 30, 9:00 AM')
    expect(whenText(at(2025, 12, 31, 9, 0), NOW, day)).toBe('Dec 31, 2025, 09:00')
    expect(shortWhen(at(2026, 12, 31, 9, 0), NOW, am)).toBe('9:00 AM')
    expect(shortWhen(at(2026, 12, 30, 9, 0), NOW, am)).toBe('Dec 30')
  })

  it('writes a time that repeats the same way', () => {
    expect(clockText('08:15', true)).toBe('8:15 AM')
    expect(clockText('00:00', true)).toBe('12:00 AM')
    expect(clockText('12:00', true)).toBe('12:00 PM')
    expect(clockText('18:30', true)).toBe('6:30 PM')
    expect(clockText('08:15', false)).toBe('08:15')
  })
})
