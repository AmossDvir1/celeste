/*
 * Celeste's own voice on the phone that is the remote (docs/plans/VOICE_CONTROL_PLAN.md, 7.1): how it is made small for the way there, and which pieces
 * are still worth playing when they arrive. The loudspeaker itself is in phone/src/mouth.ts.
 */

import { fromB64, toB64, type PhoneVoicePush } from './phone'

/** How Gemini speaks: 24 kHz, one channel. */
export const HEAR_RATE = 24_000

const STEPS = 127
const CURVE = 255

/**
 * Half the size, for mobile data: one byte for each sample instead of two, with finer steps where it is quiet, as the telephone does it (µ-law), but at
 * three times the telephone's rate.
 */
export function packVoice(sound: Uint8Array): string {
  const from = new DataView(sound.buffer, sound.byteOffset, sound.byteLength)
  const small = new Uint8Array(sound.byteLength >> 1)
  for (let i = 0; i < small.length; i++) {
    const v = from.getInt16(i * 2, true) / 32_768
    small[i] = 128 + Math.round((Math.sign(v) * Math.log1p(CURVE * Math.abs(v)) * STEPS) / Math.log1p(CURVE))
  }
  return toB64(small)
}

/** The samples again, each from -1 to 1. */
export function unpackVoice(packed: string): Float32Array<ArrayBuffer> {
  const small = fromB64(packed)
  const out = new Float32Array(small.length)
  for (let i = 0; i < small.length; i++) {
    const v = ((small[i] as number) - 128) / STEPS
    out[i] = (Math.sign(v) * Math.expm1(Math.abs(v) * Math.log1p(CURVE))) / CURVE
  }
  return out
}

export interface HearHands {
  play(sound: Float32Array<ArrayBuffer>): void
  /** What is being played stops at once. */
  hush(): void
}

/**
 * What the phone does with the pieces. Whoever takes the button wants to be heard, not to listen: what it was saying then is over, also the part that is
 * still on its way.
 */
export class Hearing {
  /** The newest thing that it said, and the newest that nobody wants to hear any more. */
  private last = 0
  private quiet = 0
  private held = false

  constructor(private readonly hands: HearHands) {}

  take({ at, sound }: Pick<PhoneVoicePush, 'at' | 'sound'>): void {
    this.last = Math.max(this.last, at)
    if (!sound) this.over(at)
    else if (this.held) this.quiet = Math.max(this.quiet, at)
    else if (at > this.quiet) this.hands.play(unpackVoice(sound))
  }

  /** The button to talk is down, or not any more. */
  holds(held: boolean): void {
    if (held && !this.held) this.hush()
    this.held = held
  }

  hush(): void {
    this.over(this.last)
  }

  private over(at: number): void {
    this.quiet = Math.max(this.quiet, at)
    this.hands.hush()
  }
}
