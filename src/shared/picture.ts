// What becomes of the live picture of the computer's screen as its line comes and goes (phone/src/Watch.tsx). A line that stops for a moment, because the
// phone changed networks or the computer was busy, mostly comes back by itself, so that alone is no reason to give up.

export const PICTURE = {
  /** How long a line that stopped may take to come back by itself. */
  backMs: 8_000,
  /** How long it may take to find a way between the two at all. */
  wayMs: 25_000,
  /** How often a picture that was there is asked for again before the person is told. */
  again: 3,
  /** One that lasted this long starts counting from the beginning. */
  steadyMs: 30_000
} as const

/** What is known from one attempt to the next. */
export interface PictureTries {
  left: number
  /** There was a picture before. */
  was: boolean
}
export const newTries = (): PictureTries => ({ left: PICTURE.again, was: false })

export interface PictureNews {
  live(): void
  /** Ask for a new one. */
  again(): void
  /** `noWay`: the two never reached each other. */
  gone(why: 'lost' | 'noWay'): void
}

/** One attempt. */
export class PictureLine {
  private timer: ReturnType<typeof setTimeout> | undefined
  private since = 0
  private over = false

  constructor(
    private readonly tries: PictureTries,
    private readonly news: PictureNews
  ) {}

  /** Both sides know of each other: from now on they look for a way. */
  begin(): void {
    if (!this.since) this.wait(PICTURE.wayMs)
  }

  /** What `connectionState` is now. */
  change(state: string): void {
    if (this.over) return
    if (state === 'connected') {
      clearTimeout(this.timer)
      this.since ||= Date.now()
      this.tries.was = true
      this.news.live()
    } else if (state === 'disconnected') this.wait(PICTURE.backMs)
    else if (state === 'failed') this.end()
  }

  /** It is not looked at any more. */
  stop(): void {
    this.over = true
    clearTimeout(this.timer)
  }

  private wait(ms: number): void {
    if (this.over) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.end(), ms)
  }

  private end(): void {
    this.stop()
    const { tries } = this
    if (this.since && Date.now() - this.since >= PICTURE.steadyMs) tries.left = PICTURE.again
    if (!tries.was) return this.news.gone('noWay')
    if (tries.left <= 0) return this.news.gone('lost')
    tries.left--
    this.news.again()
  }
}
