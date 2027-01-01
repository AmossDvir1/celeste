import { describe, expect, it } from 'vitest'
import { DEVICE_PAGES } from '@shared/voice-device'
import { clockAt, deviceFacts, SETTINGS_PAGES, type DeviceApi } from './device'

const api = (power: Partial<NonNullable<ReturnType<DeviceApi['power']>>> | null, sound = { level: 0.504, muted: false }): (() => DeviceApi) => () => ({
  power: () => power && { plugged: false, flags: 0, percent: 80, saver: false, seconds: 0xffffffff, ...power },
  volume: (to) => (to === undefined ? sound : { level: to, muted: false })
})

describe('the computer itself', () => {
  it('reads the battery, also when there is none and when Windows does not know', async () => {
    expect(await deviceFacts({ what: 'battery' }, api({ plugged: true, flags: 8 }))).toEqual({ percent: 80, charging: true, saver: false })
    expect(await deviceFacts({ what: 'battery' }, api({ seconds: 5400, saver: true }))).toEqual({ percent: 80, charging: false, saver: true, minutes: 90 })
    expect(await deviceFacts({ what: 'battery' }, api({ plugged: true, flags: 0, percent: 98 }))).toMatchObject({ charging: false })
    expect(await deviceFacts({ what: 'battery' }, api({ flags: 128, percent: 255 }))).toEqual({ none: true })
    expect(await deviceFacts({ what: 'battery' }, api({ flags: 255, percent: 255 }))).toBeNull()
    expect(await deviceFacts({ what: 'battery' }, api(null))).toBeNull()
  })
  it('sets the volume, tells the time and the free storage', async () => {
    expect(await deviceFacts({ what: 'volume' }, api({}))).toEqual({ volume: 50, muted: false })
    expect(await deviceFacts({ what: 'volume', to: 30 }, api({}))).toEqual({ volume: 30, muted: false })
    expect(await deviceFacts({ what: 'time' }, api({}), new Date(2026, 11, 29, 7, 5))).toEqual({ at: '2026-12-29T07:05' })
    expect(clockAt(new Date(2026, 0, 2, 13, 0))).toBe('2026-01-02T13:00')
    const disk = await deviceFacts({ what: 'storage' }, api({}))
    expect(disk?.free).toBeGreaterThan(0)
    expect(disk?.total).toBeGreaterThan(disk?.free ?? 0)
  })
  it('has an address for every page of the settings', () => {
    for (const page of DEVICE_PAGES) expect(SETTINGS_PAGES[page]).toMatch(/^[a-z-]+$/)
  })
})
