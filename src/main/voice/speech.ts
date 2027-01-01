/*
 * Hears when somebody speaks (docs/plans/VOICE_CONTROL_PLAN.md, 6.1), for free talk. It runs here, on the sound of the microphone, so nothing leaves the
 * computer while nobody says anything. It does not know who speaks, nor what: that the words were not meant for Celeste is found out afterwards.
 *
 * Speech is louder than the room, and a good part of it has a pitch. A fan, typing and a door have none.
 */

export const RATE = 16_000
/** 20 ms. */
export const FRAME = RATE / 50

const FRAME_MS = 20
/** Out of the last of these frames, so many have to be loud, and so many have to have a pitch. While Celeste itself talks it takes more: a rest of that is always in the microphone. */
const BEGINS = { frames: 15, loud: 10, pitch: 5 }
const BEGINS_OVER = { frames: 24, loud: 19, pitch: 10 }
/** Quiet for this long is the end of a sentence. People stop for up to half a second to think. */
export const ENDS_AFTER_MS = 700
/**
 * Quiet for this long is probably the end of it, so Gemini is asked already. Nothing is done with its answer before the sentence has really ended, and
 * when they go on it is dropped. Once in a sentence: whoever stops often to think is not asked about half a sentence again and again.
 */
export const PAUSES_AFTER_MS = 340
/** In a loud room it is never quiet. But nobody talks for this long without a single vowel. */
const NO_VOWEL_MS = 1_000
/** At first the room is listened to, and this is how long it takes to know it. */
const FIRST_FRAMES = 25

/** How loud, in decibels below the loudest there is. */
function loudness(frame: Int16Array): number {
  let sum = 0
  for (const s of frame) sum += s * s
  return 10 * Math.log10(sum / Math.max(1, frame.length) / 32768 ** 2 + 1e-10)
}

/** How much a sound repeats itself, as a voice does 70 to 400 times a second: 1 is a pure tone. */
function pitch(x: Float32Array): number {
  const from = 20
  const to = 114
  const n = x.length - to
  let own = 0
  for (let i = 0; i < n; i++) own += (x[i] as number) ** 2
  let best = 0
  for (let lag = from; lag <= to; lag++) {
    let both = 0
    let other = 0
    for (let i = 0; i < n; i++) {
      const b = x[i + lag] as number
      both += (x[i] as number) * b
      other += b * b
    }
    best = Math.max(best, both / Math.sqrt(own * other + 1))
  }
  return best
}

export class Speech {
  /** Somebody speaks now. */
  on = false
  /** How loud it is, from 0 to 1, for the eye. */
  level = 0
  /** How loud the room is when nobody speaks. */
  private room = -60
  private last: { loud: boolean; pitch: boolean }[] = []
  private quiet = 0
  /** Frames since the last one with a pitch. */
  private flat = 0
  /** It was probably the end: `now` while it still looks like that, `was` when they went on. */
  private paused: 'no' | 'now' | 'was' = 'no'
  private heard = 0
  /** The last 40 ms at half the rate: enough for the lowest voice. */
  private readonly tail = new Float32Array(FRAME)

  /** The next 20 ms. `over`: Celeste is talking itself. */
  hear(frame: Int16Array, over = false): 'begins' | 'pauses' | 'goes on' | 'ends' | null {
    const half = FRAME / 2
    this.tail.copyWithin(0, half)
    for (let i = 0; i < half; i++) this.tail[half + i] = ((frame[2 * i] ?? 0) + (frame[2 * i + 1] ?? 0)) / 2

    const db = loudness(frame)
    this.level = Math.max(0, Math.min(1, (db + 55) / 40))
    const loud = db > Math.max(this.room + 10, -52) + (over ? 12 : 0)
    const sings = (loud || this.on) && pitch(this.tail) > 0.6
    // The room gets quieter at once and louder slowly, and hardly at all while somebody speaks.
    const up = this.on || sings ? 0.01 : this.heard++ < FIRST_FRAMES ? Math.max(0.08, (db - this.room) * 0.2) : 0.08
    this.room = Math.max(-75, Math.min(-28, db < this.room ? this.room + (db - this.room) * 0.3 : this.room + up))

    if (this.on) {
      if (db < Math.max(this.room + 7, -56)) this.quiet++
      // One click of a mouse in a silence does not begin it again.
      else this.quiet = Math.max(0, this.quiet - 6)
      this.flat = sings ? 0 : this.flat + 1
      if (this.quiet * FRAME_MS >= ENDS_AFTER_MS || this.flat * FRAME_MS >= NO_VOWEL_MS) {
        this.reset()
        return 'ends'
      }
      if (this.paused === 'no' && this.quiet * FRAME_MS >= PAUSES_AFTER_MS) {
        this.paused = 'now'
        return 'pauses'
      }
      if (this.paused === 'now' && !this.quiet) {
        this.paused = 'was'
        return 'goes on'
      }
      return null
    }
    const need = over ? BEGINS_OVER : BEGINS
    this.last.push({ loud, pitch: sings })
    if (this.last.length > need.frames) this.last.splice(0, this.last.length - need.frames)
    if (this.last.filter((f) => f.loud).length < need.loud || this.last.filter((f) => f.pitch).length < need.pitch) return null
    this.on = true
    this.quiet = this.flat = 0
    this.paused = 'no'
    return 'begins'
  }

  /** The sentence is over, whatever is heard. */
  reset(): void {
    this.on = false
    this.last = []
    this.quiet = 0
    this.paused = 'no'
  }
}
