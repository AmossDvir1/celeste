import { describe, expect, it } from 'vitest'
import type { PhoneLine } from '@shared/phone-hands'
import { joinPages } from './pages'

/** A screen that shows `count` rows from `from` on, between a title and a bar that never move. */
const rows = Array.from({ length: 20 }, (_, i) => `Run ${i + 1} · ${i + 3}.0 km`)
const screen = (from: number, count: number): PhoneLine[] => [{ t: 'History', y: 40 }, ...rows.slice(from, from + count).map((t, i) => ({ t, y: 100 + i * 80 })), { t: 'Home', y: 900 }, { t: 'Stats', y: 900 }]

describe('what was read, one screen after another', () => {
  it('has every row once, and the title and the bar once', () => {
    expect(joinPages([screen(0, 8), screen(6, 8), screen(12, 8)])).toEqual(['History', ...rows.slice(0, 8), 'Home', 'Stats', ...rows.slice(8)])
  })

  it('screens that do not overlap leave nothing out', () => {
    expect(joinPages([screen(0, 5), screen(5, 5)])).toEqual(['History', ...rows.slice(0, 5), 'Home', 'Stats', ...rows.slice(5, 10)])
  })

  it('a row that was cut at the edge is there once, and whole', () => {
    const [a, b] = [screen(0, 4), screen(3, 4)]
    a[4] = { t: 'Run 4', y: 340 }
    expect(joinPages([a, b])).toEqual(['History', ...rows.slice(0, 4), 'Home', 'Stats', ...rows.slice(4, 7)])
    // The same at the upper edge.
    const c = screen(3, 4)
    c[1] = { t: '6.0 km', y: 100 }
    expect(joinPages([screen(0, 4), c])).toEqual(['History', ...rows.slice(0, 4), 'Home', 'Stats', ...rows.slice(4, 7)])
  })

  it('the same screen again adds nothing', () => {
    expect(joinPages([screen(0, 4), screen(0, 4)])).toEqual(joinPages([screen(0, 4)]))
  })

  it('goes on after what was read before, without that', () => {
    expect(joinPages([screen(6, 8), screen(12, 8)], screen(4, 8))).toEqual(rows.slice(12))
  })

  it('or before it, when it goes up', () => {
    expect(joinPages([screen(0, 8), screen(6, 8)], [], screen(12, 8))).toEqual(rows.slice(0, 12))
  })

  it('rows that say the same are all kept', () => {
    const same = (from: number, n: number): PhoneLine[] => ['Mon', '5 km', 'Tue', '5 km', 'Wed', '5 km', 'Thu', '5 km'].slice(from, from + n).map((t, i) => ({ t, y: 100 + i * 50 }))
    expect(joinPages([same(0, 4), same(2, 4), same(4, 4)])).toEqual(['Mon', '5 km', 'Tue', '5 km', 'Wed', '5 km', 'Thu', '5 km'])
  })

  it('a title that is also in the list does not stop it', () => {
    const page = (list: string[]): PhoneLine[] => [{ t: '5 km', y: 20 }, ...list.map((t, i) => ({ t, y: 100 + i * 50 }))]
    expect(joinPages([page(['Mon', '5 km', 'Tue']), page(['5 km', 'Tue', 'Wed'])])).toEqual(['5 km', 'Mon', '5 km', 'Tue', 'Wed'])
  })

  it('nor does a tab that is called like the title', () => {
    const page = (list: string[]): PhoneLine[] => [{ t: 'History', y: 20 }, ...list.map((t, i) => ({ t, y: 100 + i * 50 })), { t: 'Today', y: 900 }, { t: 'History', y: 900 }]
    const all = joinPages([page(['Run 1', '5:00 /km', 'Run 2']), page(['Run 2', '5:37 /km', 'Run 3', '6:14 /km']), page(['6:14 /km', 'Run 4', '6:51 /km'])])
    expect(all.filter((l) => !/^(?:History|Today)$/.test(l))).toEqual(['Run 1', '5:00 /km', 'Run 2', '5:37 /km', 'Run 3', '6:14 /km', 'Run 4', '6:51 /km'])
  })

  it('nothing gives nothing', () => {
    expect(joinPages([])).toEqual([])
    expect(joinPages([[]])).toEqual([])
  })
})
