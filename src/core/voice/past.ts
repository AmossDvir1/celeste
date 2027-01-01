/*
 * What the person and Celeste's voice said to each other since Start, and what was done for them meanwhile, in a few short lines
 * (docs/plans/VOICE_CONTROL_PLAN.md, section 21). It is there for whoever was not: an assistant that gets a task ("now edit it"), and a conversation with
 * Gemini that begins in the middle. What was not meant for Celeste is never put in here.
 */

export type PastWho = 'person' | 'voice' | 'done'

/** So much is kept, and so much of it is told to a conversation with Gemini. */
const KEPT = 14
const RECAP = 8
const LONGEST = 240

const FOR_GEMINI: Record<PastWho, string> = { person: 'The person: ', voice: 'You: ', done: 'Done for them: ' }
const FOR_ASSISTANT: Record<PastWho, string> = { person: 'They: ', voice: 'Celeste’s voice: ', done: 'Done for them: ' }

export class Past {
  private readonly lines: { who: PastWho; text: string; told: boolean }[] = []

  /** `told`: the assistant knows this already, because it got it as a task or said it itself. */
  add(who: PastWho, text: string, told = false): void {
    const line = text.replace(/\s+/g, ' ').trim()
    if (!line) return
    this.lines.push({ who, text: line.length > LONGEST ? `${line.slice(0, LONGEST)}…` : line, told })
    if (this.lines.length > KEPT) this.lines.shift()
  }

  /** For a conversation with Gemini that begins in the middle. */
  recap(): string {
    const lines = this.lines.slice(-RECAP).map((l) => FOR_GEMINI[l.who] + l.text)
    return lines.length ? `[What was said before, the oldest first:\n${lines.join('\n')}]` : ''
  }

  /** The person's own words. */
  said(): string[] {
    return this.lines.filter((l) => l.who === 'person').map((l) => l.text)
  }

  /** What the assistant does not know yet. */
  untold(): string[] {
    return this.lines.filter((l) => !l.told).map((l) => FOR_ASSISTANT[l.who] + l.text)
  }

  /** It knows all of it now. */
  allTold(): void {
    for (const l of this.lines) l.told = true
  }
}
