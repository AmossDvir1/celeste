/*
 * What Celeste says by itself, when a big task is finished or asks something (docs/plans/VOICE_CONTROL_PLAN.md, section 20). It waits until nobody is
 * talking and nothing is being done for the person, so that it never cuts into something else. What was told too late is not told any more.
 */

export interface News {
  words: string
  /** Whether it is still worth saying. */
  still: () => boolean
  since: number
  /** It was cut off once: it is not said a third time. */
  again: boolean
}

export const NEWS_LIMITS = {
  /** Older than this, it is on the bar and in the chat, and no news any more. */
  oldMs: 90_000,
  /** They began to talk this soon after it began: they had not heard it yet, so it is said again later. After that they wanted it to be quiet. */
  crossedMs: 2_000
}

export class NewsQueue {
  private waits: News[] = []
  private told: News[] = []
  private toldAt = 0

  constructor(private readonly now: () => number = Date.now) {}

  add(words: string, still: () => boolean = () => true): void {
    this.waits.push({ words, still, since: this.now(), again: false })
  }

  /** All that has to be said now, together, or null. */
  take(): { words: string; still: () => boolean } | null {
    const now = (this.told = this.waits.splice(0).filter((n) => n.still() && this.now() - n.since < NEWS_LIMITS.oldMs))
    if (!now.length) return null
    this.toldAt = this.now()
    return { words: now.map((n) => n.words).join(' '), still: () => now.some((n) => n.still()) }
  }

  /** Somebody said something while it was being told. */
  cut(): void {
    if (this.now() - this.toldAt < NEWS_LIMITS.crossedMs) this.waits.unshift(...this.told.filter((n) => !n.again).map((n) => ({ ...n, again: true })))
    this.told = []
  }

  clear(): void {
    this.waits = []
    this.told = []
  }
}
