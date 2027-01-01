import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VoiceTimes, type VoiceTime } from './times'

let folder: string
let file: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'celeste-times-'))
  file = join(folder, 'voice-times.jsonl')
})
afterEach(() => rm(folder, { recursive: true, force: true }))
const lines = async () => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)

describe('the list of times', () => {
  it('has the numbers and when it was, one on each line, in order', async () => {
    const times = new VoiceTimes(file, () => new Date('2026-12-27T12:00:00Z'))
    times.add({ kind: 'quick', where: 'phone', by: 'said', answer: 412.6, press: null, early: true })
    times.add({ kind: 'wait', most: 6_000, took: 1_900, still: true })
    await times.settled()
    expect(await lines()).toEqual([
      { at: '2026-12-27T12:00:00.000Z', kind: 'quick', where: 'phone', by: 'said', answer: 413, press: null, early: true },
      { at: '2026-12-27T12:00:00.000Z', kind: 'wait', most: 6_000, took: 1_900, still: true }
    ])
  })

  it('takes nothing that has a word of its own in it', async () => {
    const times = new VoiceTimes(file)
    for (const more of [{ text: 'call Dana' }, { what: ['done'] }, { what: { a: 1 } }, { took: Number.NaN }]) times.add({ kind: 'quick', ...more } as unknown as VoiceTime)
    await times.settled()
    expect(await lines()).toEqual([])
  })

  it('forgets the older half when it has become too long, and a file that cannot be written stops nothing', async () => {
    const times = new VoiceTimes(file, () => new Date(0), 2_000)
    for (let i = 0; i < 100; i++) times.add({ kind: 'wait', took: i })
    await times.settled()
    const all = await lines()
    expect(all.length).toBeLessThan(40)
    expect(all.at(-1)).toMatchObject({ took: 99 })
    const lost = new VoiceTimes(join(folder, 'nowhere', 'x.jsonl'))
    lost.add({ kind: 'wait', took: 1 })
    await expect(lost.settled()).resolves.toBeUndefined()
  })
})
