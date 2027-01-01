import { appendFile, readFile, stat, writeFile } from 'node:fs/promises'

/*
 * How long things take on the voice screen, on this computer only (docs/plans/VOICE_CONTROL_PLAN.md, section 23): so that slow parts can be found from
 * what really happened. There is never a word in it, neither the person's nor a window's: only numbers, yes or no, and the few words of the list below.
 * scripts/voice-times.mjs shows what is in it.
 */

const WORDS = ['quick', 'wait', 'task', 'computer', 'remote', 'phone', 'said', 'wrote', 'done', 'note', 'passed', 'left', 'program', 'page', 'person', 'limit', 'over', 'chat', 'press', 'write', 'scroll', 'keys', 'open', 'window', 'read', 'stuck', 'settings', 'mail', 'music', 'heard', 'silent', 'words', 'cancelled', 'hebrew', 'english', 'both', 'foreign', 'none'] as const
type Word = (typeof WORDS)[number]

export type VoiceTime = { kind: Word } & Record<string, Word | number | boolean | null>

const MOST_BYTES = 400_000

export class VoiceTimes {
  private turn: Promise<void> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly now: () => Date = () => new Date(),
    private readonly mostBytes = MOST_BYTES
  ) {}

  /** Writes one down. Something with any other word in it is left out whole, and a file that cannot be written stops nothing. */
  add(time: VoiceTime): void {
    const values = Object.entries(time).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v) : v] as const)
    if (values.some(([, v]) => (typeof v === 'string' ? !(WORDS as readonly string[]).includes(v) : typeof v === 'number' ? !Number.isFinite(v) : v !== null && typeof v !== 'boolean'))) return
    const line = `${JSON.stringify({ at: this.now().toISOString(), ...Object.fromEntries(values) })}\n`
    this.turn = this.turn.then(() => this.write(line)).catch(() => undefined)
  }

  /** Everything is written. */
  settled(): Promise<void> {
    return this.turn
  }

  private async write(line: string): Promise<void> {
    await appendFile(this.file, line)
    if ((await stat(this.file)).size <= this.mostBytes) return
    const lines = (await readFile(this.file, 'utf8')).split('\n').filter(Boolean)
    await writeFile(this.file, `${lines.slice(Math.ceil(lines.length / 2)).join('\n')}\n`)
  }
}
