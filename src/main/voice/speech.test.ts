import { describe, expect, it } from 'vitest'
import { FRAME, RATE, Speech } from './speech'

// Made-up sound: a voice is a deep tone with its overtones that comes and goes like syllables, and a fan or a keyboard is noise.
// The tuning itself was done with real sentences, and with fans, typing and hum over them.

let seed = 1
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
const noise = (loud: number) => () => random() * loud
const voice = (loud: number, gaps = 0.65) => (t: number) => {
  let v = 0
  for (let n = 1; n <= 12; n++) v += Math.sin(2 * Math.PI * 130 * n * t) / n
  return v * loud * Math.max(0, 1 - gaps + gaps * Math.sin(2 * Math.PI * 4 * t))
}
/** What it says over so many milliseconds of this sound, with the time of each. */
function hears(speech: Speech, ms: number, sound: (t: number) => number, over = false): string[] {
  const said: string[] = []
  for (let f = 0; f < ms / 20; f++) {
    const frame = new Int16Array(FRAME)
    for (let i = 0; i < FRAME; i++) frame[i] = Math.max(-32768, Math.min(32767, sound((f * FRAME + i) / RATE) * 32767))
    const now = speech.hear(frame, over)
    if (now) said.push(`${now} ${f * 20}`)
  }
  return said
}
const quiet = noise(0.001)

describe('speech', () => {
  it('begins soon after somebody begins to talk, and ends when they are quiet', () => {
    const s = new Speech()
    expect(hears(s, 1_000, quiet)).toEqual([])
    const [begins, ...more] = hears(s, 2_000, voice(0.1))
    expect(begins).toMatch(/^begins/)
    expect(Number(begins?.split(' ')[1])).toBeLessThan(600)
    expect(more).toEqual([])
    const [pauses, ends] = hears(s, 2_000, quiet)
    expect(pauses).toMatch(/^pauses/)
    expect(Number(ends?.split(' ')[1]) - Number(pauses?.split(' ')[1])).toBeGreaterThan(250)
    expect(ends).toMatch(/^ends/)
    expect(Number(ends?.split(' ')[1])).toBeGreaterThan(400)
    expect(Number(ends?.split(' ')[1])).toBeLessThan(1_300)
  })

  it('says that they go on after a pause, and says so only once in a sentence', () => {
    const s = new Speech()
    const only = (list: string[]) => list.map((l) => l.replace(/ \d+$/, ''))
    hears(s, 1_000, quiet)
    expect(only(hears(s, 1_500, voice(0.1)))).toEqual(['begins'])
    expect(only(hears(s, 560, quiet))).toEqual(['pauses'])
    expect(only(hears(s, 1_500, voice(0.1)))).toEqual(['goes on'])
    expect(only(hears(s, 560, quiet))).toEqual([])
    expect(only(hears(s, 1_500, voice(0.1)))).toEqual([])
    expect(only(hears(s, 2_000, quiet))).toEqual(['ends'])
    expect(only(hears(s, 1_500, voice(0.1)))).toEqual(['begins'])
    expect(only(hears(s, 2_000, quiet))).toEqual(['pauses', 'ends'])
  })

  it('is not a fan that is switched on, and not a knock', () => {
    const s = new Speech()
    hears(s, 1_000, quiet)
    expect(hears(s, 4_000, noise(0.05))).toEqual([])
    hears(s, 500, quiet)
    expect(hears(s, 60, noise(0.6))).toEqual([])
    expect(hears(s, 1_000, quiet)).toEqual([])
  })

  it('is not what is left of Celeste’s own voice, and still a person who talks over it', () => {
    const s = new Speech()
    hears(s, 1_000, quiet)
    expect(hears(s, 3_000, voice(0.004), true)).toEqual([])
    expect(hears(s, 3_000, voice(0.2, 0.45), true)[0]).toMatch(/^begins/)
  })

  it('says how loud it is, from 0 to 1', () => {
    const s = new Speech()
    hears(s, 1_000, quiet)
    expect(s.level).toBeLessThan(0.1)
    hears(s, 1_060, voice(0.3))
    expect(s.level).toBeGreaterThan(0.2)
    expect(s.level).toBeLessThanOrEqual(1)
  })
})
