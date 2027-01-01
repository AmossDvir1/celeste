import { appendFile, readFile, rm, stat, writeFile } from 'node:fs/promises'

/*
 * What was said on the voice screen and what came of it, in words (docs/plans/VOICE_CONTROL_PLAN.md, section 27), so that a request that went wrong can be
 * understood afterwards. It can hold what stands in a mail. So it is only there when Celeste runs from its source code, never in the app that people
 * install. It stays on this computer, is forgotten after a week, and is never sent anywhere.
 */

export interface VoiceSaid {
  /** What they were heard to say, or what they wrote. */
  heard: string
  by: 'said' | 'wrote'
  /** How it ended: 'silent' is when it said and did nothing, 'words' when it only said something, 'cancelled' when they took it back. */
  out: 'done' | 'note' | 'passed' | 'left' | 'silent' | 'words' | 'cancelled'
  /** Everything that was done for it, in order, and what did not work. */
  steps: string[]
  /** What the person was told. */
  said: string
  where?: string
}

const DAYS = 7
const MOST_BYTES = 1_000_000

export class VoiceWords {
  private turn: Promise<void>

  constructor(
    private readonly file: string,
    private readonly now: () => Date = () => new Date(),
    private readonly mostBytes = MOST_BYTES
  ) {
    this.turn = this.forget().catch(() => undefined)
  }

  add(said: VoiceSaid): void {
    const line = `${JSON.stringify({ at: this.now().toISOString(), ...said })}\n`
    this.turn = this.turn.then(() => this.write(line)).catch(() => undefined)
  }

  /** Everything is written. */
  settled(): Promise<void> {
    return this.turn
  }

  private async write(line: string): Promise<void> {
    await appendFile(this.file, line)
    if ((await stat(this.file)).size > this.mostBytes) await this.forget(true)
  }

  /** What is older than a week goes, and with `half` the older half of the rest too. */
  private async forget(half = false): Promise<void> {
    const since = new Date(this.now().getTime() - DAYS * 86_400_000).toISOString()
    const all = (await readFile(this.file, 'utf8')).split('\n').filter(Boolean)
    const young = all.filter((l) => (/^\{"at":"([^"]+)"/.exec(l)?.[1] ?? '') >= since)
    const kept = half ? young.slice(Math.ceil(young.length / 2)) : young
    if (kept.length === all.length) return
    if (kept.length) await writeFile(this.file, `${kept.join('\n')}\n`)
    else await rm(this.file, { force: true })
  }
}
