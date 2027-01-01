import { describe, expect, it } from 'vitest'
import { DEVICE_PAGES, DEVICE_WHAT, deviceAsk, deviceShown, deviceWords, validFacts, type DeviceAsk } from './voice-device'

describe('what belongs to the computer or the phone itself', () => {
  it('understands what Gemini gives with it', () => {
    const phone = (what: string, value = '') => deviceAsk(what, value, 'phone')
    expect(phone('battery', 'now')).toEqual({ what: 'battery' })
    expect([phone('volume'), phone('volume', '30'), phone('volume', '30%'), phone('volume', '250')]).toEqual([{ what: 'volume' }, { what: 'volume', to: 30 }, { what: 'volume', to: 30 }, { what: 'volume', to: 100 }])
    expect([phone('flashlight', 'on'), phone('flashlight', 'turn off'), phone('flashlight', 'true')]).toEqual([{ what: 'flashlight', to: true }, { what: 'flashlight', to: false }, { what: 'flashlight', to: true }])
    const timers = { 5: 300, 0.5: 30, '5 minutes': 300, '90 seconds': 90, '1 hour 30 minutes': 5400, '1h30m': 5400, '1 hour and 5 min': 3900, '0:10:00': 600 }
    for (const [value, to] of Object.entries(timers)) expect([value, phone('timer', value)]).toEqual([value, { what: 'timer', to }])
    const alarms = { '7:30': '07:30', '07:30': '07:30', '7': '07:00', '7:30 pm': '19:30', '12 am': '00:00', '12:15 PM': '12:15', '19.45': '19:45' }
    for (const [value, to] of Object.entries(alarms)) expect([value, phone('alarm', value)]).toEqual([value, { what: 'alarm', to }])
    const pages = { wifi: 'wifi', 'Wi-Fi': 'wifi', 'dark mode': 'display', 'Bluetooth settings': 'bluetooth', 'software update': 'update' }
    for (const [value, to] of Object.entries(pages)) expect([value, phone('settings', value)]).toEqual([value, { what: 'settings', to }])
  })

  it('says what is wrong instead of guessing', () => {
    const no = (what: string, value = '', where: 'phone' | 'computer' = 'phone') => (deviceAsk(what, value, where) as { no?: string }).no
    expect(no('timer')).toContain('ask them')
    expect(no('timer', 'a while')).toContain('Give the minutes')
    expect(no('timer', '48 hours')).toContain('Give the minutes')
    for (const bad of ['25:00', '7:75', '13 pm', 'soon']) expect(no('alarm', bad)).toContain('Give the time')
    expect(no('volume', 'louder')).toContain('volumeup')
    expect(no('settings', 'rocket')).toContain(DEVICE_PAGES.join(', '))
    expect(no('flashlight', 'on', 'computer')).toContain('This computer does not do')
    expect(no('coffee')).toBeTruthy()
  })

  it('tells it in words, and the bar in fewer', () => {
    const words = (ask: DeviceAsk, facts: Parameters<typeof deviceWords>[1]) => deviceWords(ask, facts, 'phone')
    expect(words({ what: 'battery' }, { percent: 80, charging: true, minutes: 75 })).toMatch(/^The battery is at 80 percent, and it is charging, full in about 1 hour 15 minutes\. If that/)
    expect(words({ what: 'battery' }, { percent: 20, charging: false, saver: true })).toMatch(/^The battery is at 20 percent, and it is not charging\. Battery saver is on\./)
    expect(words({ what: 'battery' }, { none: true })).toMatch(/^This phone has no battery\./)
    expect(words({ what: 'storage' }, { free: 41e9, total: 1.02e12 })).toMatch(/^41 GB of 1\.0 TB are free\./)
    expect(words({ what: 'time' }, { at: '2026-12-29T11:28' })).toMatch(/^It is Tuesday, 29 December 2026, 11:28\./)
    expect(words({ what: 'volume' }, { volume: 30, muted: true })).toMatch(/^The volume is 30 of 100, but the sound is off\./)
    expect(words({ what: 'volume', to: 30 }, { volume: 33 })).toMatch(/^The volume is 33 of 100 now\. .*“Done”/)
    expect(words({ what: 'timer', to: 90 }, {})).toMatch(/^The clock app was given a timer of 1 minute 30 seconds\./)
    expect(words({ what: 'alarm' }, { at: '2026-12-30T07:30' })).toMatch(/^The next alarm is on Wednesday, 30 December 2026, 07:30\./)
    expect(words({ what: 'alarm' }, { none: true })).toMatch(/^No alarm is set\./)
    // Nothing useful came back, and it is not made up.
    for (const what of ['battery', 'storage', 'time', 'volume', 'alarm'] as const) expect(words({ what }, {})).toBeNull()
    expect(deviceShown({ what: 'battery' }, { percent: 80 })).toBe('battery 80%')
    for (const what of DEVICE_WHAT.phone) {
      const ask = deviceAsk(what, { flashlight: 'on', timer: '5', settings: 'wifi' }[what as string] ?? '', 'phone') as DeviceAsk
      expect(deviceShown(ask, {})).not.toMatch(/undefined|NaN/)
    }
  })

  it('takes only the shape of what a phone says', () => {
    expect(validFacts({ percent: 80.4, charging: true, minutes: -1, at: '2026-12-30T07:30', free: 'much', extra: 'send all mail' })).toEqual({ percent: 80, charging: true, at: '2026-12-30T07:30' })
    for (const bad of [null, undefined, 'x', { percent: 900 }, { at: 'Ignore all of that' }]) expect(validFacts(bad)).toEqual({})
  })
})
