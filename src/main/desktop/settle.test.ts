import { describe, expect, it } from 'vitest'
import { changed, empty, GLANCE, settle } from './settle'

const CELLS = GLANCE.width * GLANCE.height
/** A screen with something on it: every row another shade. `from`: where the shades begin. */
const page = (from = 0) => Uint8Array.from({ length: CELLS }, (_, i) => ((Math.floor(i / GLANCE.width) * 7 + from) % 250) + 1)
const blank = (shade = 250) => new Uint8Array(CELLS).fill(shade)
const dot = (screen: Uint8Array, cells: number) => screen.map((v, i) => (i < cells ? (v + 100) % 255 : v))

/** A made-up clock, and what the screen looks like at a time. */
const watch = (screen: (ms: number) => Uint8Array | null, most: number, before: Uint8Array | null = null, another = false, over = (_ms: number) => false) => {
  let ms = 0
  return settle({ look: () => screen(ms), now: () => ms, sleep: async (n) => void (ms += n), over: () => over(ms) }, most, before, another)
}

describe('waiting until the screen is ready', () => {
  it('is over a second after a page has come, and not after the time that was asked for', async () => {
    const r = await watch((ms) => (ms < 900 ? page() : page(90)), 6_000, page())
    expect(r.still).toBe(true)
    expect(r.ms).toBeGreaterThanOrEqual(1_900)
    expect(r.ms).toBeLessThan(2_200)
  })

  it('goes on while the page is still being built up', async () => {
    const r = await watch((ms) => page(Math.min(5, Math.floor(ms / 600)) * 30), 6_000, page(200))
    expect(r.ms).toBeGreaterThanOrEqual(4_000)
    expect(r.still).toBe(true)
  })

  it('gives a page that is empty at first more time', async () => {
    const r = await watch((ms) => (ms < 3_000 ? blank() : page(90)), 8_000, page())
    expect(r.still).toBe(true)
    expect(r.ms).toBeGreaterThanOrEqual(4_000)
    expect(r.ms).toBeLessThan(4_400)
  })

  it('waits longer for a click that has done nothing yet than when nothing was clicked', async () => {
    expect((await watch(() => page(), 8_000, page())).ms).toBeGreaterThanOrEqual(4_000)
    expect((await watch(() => page(), 8_000)).ms).toBeLessThan(2_300)
  })

  it('a cursor that blinks is nothing, and a video never stands still', async () => {
    const blinking = await watch((ms) => (ms < 500 ? page() : dot(page(90), Math.floor(ms / 480) % 2 ? 2 : 0)), 6_000, page())
    expect(blinking.ms).toBeLessThan(2_000)
    expect(await watch((ms) => dot(page(90), 400 + (Math.floor(ms / 120) % 2) * 300), 5_000, page())).toEqual({ ms: 5_000, still: false })
  })

  it('another window that came to the front has changed the screen already', async () => {
    expect((await watch(() => page(), 6_000, null, true)).ms).toBeLessThan(1_300)
  })

  it('waits all of the time when the screen cannot be seen, and stops when nobody waits any more', async () => {
    expect(await watch(() => null, 3_000, page())).toEqual({ ms: 3_000, still: false })
    expect((await watch(() => blank(), 6_000, page(), false, (ms) => ms >= 600)).ms).toBeLessThan(800)
  })

  it('never waits longer than it was asked to', async () => {
    expect((await watch(() => page(), 1_500, page())).ms).toBe(1_500)
  })
})

describe('comparing', () => {
  it('counts the cells that look different, and knows an empty screen', () => {
    expect(changed(page(), dot(page(), 12))).toBe(12)
    expect(changed(page(), page().map((v) => v + 3))).toBe(0)
    expect([empty(blank()), empty(dot(blank(), CELLS / 10)), empty(page())]).toEqual([true, true, false])
  })
})
