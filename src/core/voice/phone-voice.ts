/*
 * What somebody says on their phone while they hold the button (docs/plans/VOICE_CONTROL_PLAN.md, 7.1). It comes in pieces, each in a call of its own, and
 * on the Wi-Fi those can arrive in another order than they were said. Here they are in order again.
 *
 * When a piece is missing and does not come, all of it counts as not said: half a sentence can mean the opposite of the whole one.
 */

import { fromB64, type PhoneTalk } from '@shared/phone'
import { VOICE_LIMITS, VOICE_TEXT } from '@shared/voice'

export interface PhoneVoiceHands {
  /** They begin. `asked`: the question that was on their phone. Throws a sentence when that cannot be now. */
  talk(asked: string | null): void
  /** 16 kHz, one channel, 16 bits. */
  sound(piece: Uint8Array): void
  finish(): void
  /** It counts as not said. `lost`: because not all of it arrived. */
  unsaid(lost: boolean): void
}

/** Two bytes for each of the 16,000 samples of a second. */
const MOST_BYTES = (VOICE_LIMITS.maxTalkMs / 1000) * 32_000
/** The base64 of two seconds. The phone sends a fifth of one at a time, and more when its line was busy. */
const MOST_TEXT = 88_000
const MOST_PIECES = 1_000
/** So many presses are remembered after they are over: a piece of one can still be on its way. */
const REMEMBERS = 8

interface Said {
  id: string
  /** The piece that comes next. */
  next: number
  /** Those that came too early. */
  early: Map<number, { sound: Uint8Array; asked: string | null; last: boolean }>
  begun: boolean
  bytes: number
}

export class PhoneVoice {
  private now: Said | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The presses that are over, and whether they were lost. */
  private readonly over = new Map<string, boolean>()

  constructor(
    private readonly hands: PhoneVoiceHands,
    private readonly lostMs: number = VOICE_LIMITS.talkLostMs
  ) {}

  take(piece: Partial<PhoneTalk> | undefined): void {
    const { id, n, sound, asked, end } = piece && typeof piece === 'object' ? piece : {}
    if (typeof id !== 'string' || !id || id.length > 64 || typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MOST_PIECES || typeof sound !== 'string' || sound.length > MOST_TEXT || (end !== undefined && end !== 'said' && end !== 'dropped')) throw new Error('The request was not valid.')
    const lost = this.over.get(id)
    // They are still talking, and have to be told.
    if (lost) throw new Error(VOICE_TEXT.notHeard)
    if (lost === false) return
    // They hold it again already, and the end of the last time did not come.
    if (this.now && this.now.id !== id) this.unsaid(false)
    if (end === 'dropped') return this.now ? this.unsaid(false) : this.done(id, false)
    const s = (this.now ??= { id, next: 0, early: new Map(), begun: false, bytes: 0 })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.unsaid(true), this.lostMs)
    if (n < s.next) return
    s.early.set(n, { sound: bytesOf(sound), asked: typeof asked === 'string' ? asked : null, last: end === 'said' })
    for (let p = s.early.get(s.next); p && this.now === s; p = s.early.get(s.next)) {
      s.early.delete(s.next++)
      if (!s.begun) this.begin(s, p.asked)
      const fits = p.sound.subarray(0, MOST_BYTES - s.bytes)
      s.bytes += fits.byteLength
      if (fits.byteLength) this.hands.sound(fits)
      if (!p.last && s.bytes < MOST_BYTES) continue
      this.done(s.id, false)
      this.hands.finish()
    }
  }

  /** It is all over. */
  close(): void {
    clearTimeout(this.timer)
    this.now = null
  }

  private begin(s: Said, asked: string | null): void {
    try {
      this.hands.talk(asked)
      s.begun = true
    } catch (err) {
      this.done(s.id, false)
      throw err
    }
  }

  private unsaid(lost: boolean): void {
    const s = this.now
    if (!s) return
    this.done(s.id, lost)
    if (s.begun) this.hands.unsaid(lost)
  }

  private done(id: string, lost: boolean): void {
    this.close()
    this.over.set(id, lost)
    for (const old of this.over.keys()) if (this.over.size > REMEMBERS) this.over.delete(old)
  }
}

/** Whole samples only. */
function bytesOf(sound: string): Uint8Array {
  let bytes: Uint8Array
  try {
    bytes = fromB64(sound)
  } catch {
    throw new Error('The request was not valid.')
  }
  return bytes.subarray(0, bytes.byteLength & ~1)
}
