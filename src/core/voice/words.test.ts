import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VoiceWords, type VoiceSaid } from './words'

let folder: string
let file: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'celeste-words-'))
  file = join(folder, 'voice-words.jsonl')
})
afterEach(() => rm(folder, { recursive: true, force: true }))
const lines = async () => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as VoiceSaid & { at: string })
const said = (heard: string): VoiceSaid => ({ heard, by: 'said', out: 'done', steps: ['open Notes'], said: '' })

describe('the list of what was said', () => {
  it('has one request on each line, in order', async () => {
    const words = new VoiceWords(file, () => new Date('2026-12-29T12:00:00Z'))
    words.add(said('open my notes'))
    words.add(said('תסגור את זה'))
    await words.settled()
    expect(await lines()).toMatchObject([{ at: '2026-12-29T12:00:00.000Z', heard: 'open my notes', steps: ['open Notes'] }, { heard: 'תסגור את זה' }])
  })

  it('forgets what is older than a week when it begins, and the older half when it is too long', async () => {
    const old = (at: string) => `${JSON.stringify({ at, ...said(at) })}\n`
    await writeFile(file, old('2026-12-20T12:00:00.000Z') + old('2026-12-28T12:00:00.000Z'))
    const now = () => new Date('2026-12-29T12:00:00Z')
    await new VoiceWords(file, now).settled()
    expect((await lines()).map((l) => l.heard)).toEqual(['2026-12-28T12:00:00.000Z'])
    const words = new VoiceWords(file, now, 2_000)
    for (let i = 0; i < 60; i++) words.add(said(String(i)))
    await words.settled()
    expect((await lines()).length).toBeLessThan(25)
    expect((await lines()).at(-1)?.heard).toBe('59')
  })

  it('a file that cannot be written stops nothing', async () => {
    const words = new VoiceWords(join(folder, 'nowhere', 'x.jsonl'))
    words.add(said('x'))
    await expect(words.settled()).resolves.toBeUndefined()
  })
})
