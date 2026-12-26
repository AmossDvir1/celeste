/*
 * Hold to talk, on the phone (docs/plans/VOICE_CONTROL_PLAN.md, 7.1): what the button does, without the page and the microphone, so it can be tested alone.
 *
 * The microphone is open only while the button is held. What it hears goes out at once, in pieces that carry their place, and nobody waits for the answer
 * to the one before: on mobile data that would come on top of every sentence. A tap sends nothing.
 */

import { toB64, type PhoneTalk } from './phone'
import { VOICE_LIMITS, VOICE_TEXT } from './voice'

/** 16 kHz, one channel, 16 bits. */
export const TALK_RATE = 16_000
/** The relay lets eight messages of a phone through in a second. This makes five of them. */
const PIECE_BYTES = (TALK_RATE / 5) * 2
/** The last word is still on its way through the microphone when the button is let go. */
const TAIL_MS = 100
/** A piece that is not answered after this long: the line is slow, and the button says so. */
const SLOW_MS = 1_500
const LOOK_MS = 250

export type TalkState =
  /** `tip`: how it is done. `why`: what went wrong. */
  | { kind: 'off'; tip?: string; why?: string }
  /** The button is down, and the microphone is not open yet. */
  | { kind: 'opening' }
  | { kind: 'on'; slow: boolean }
  /** They have let go, and the last of it is on its way. */
  | { kind: 'sending'; slow: boolean }

export interface TalkHands {
  /** Opens the microphone. What it hears comes in small pieces until `close`. Fails with a sentence for the person. */
  open(hears: (sound: Uint8Array) => void): Promise<void>
  /** Also one that is still opening. */
  close(): void
  send(piece: PhoneTalk): Promise<unknown>
  show(state: TalkState): void
}

interface Press {
  id: string
  asked: string | null
  /** The place of the next piece. */
  n: number
  sound: Uint8Array[]
  bytes: number
  /** Since when the button is down, and since when the microphone is open (0: not yet). */
  down: number
  since: number
  held: boolean
  over: boolean
  /** When each piece that is not answered yet went out. */
  waits: Set<{ at: number }>
}

const HOLD = 'Hold the button while you talk.'
/** On some phones the microphone needs a moment. Whoever talked into that must not think that they did it wrong. */
const NOT_YET = 'The microphone was still opening. Hold the button, and talk when it listens.'

export class HoldToTalk {
  private now: Press | null = null
  /** The press that is on, or was. */
  private last: Press | null = null
  private state: TalkState = { kind: 'off' }
  private looks: ReturnType<typeof setInterval> | undefined

  constructor(private readonly hands: TalkHands) {}

  /** The button goes down. `asked`: the question that is on the screen now. */
  hold(asked: string | null): void {
    if (this.now) return
    const p: Press = (this.now = { id: crypto.randomUUID(), asked, n: 0, sound: [], bytes: 0, down: Date.now(), since: 0, held: true, over: false, waits: new Set() })
    this.last = p
    this.show({ kind: 'opening' })
    this.hands.open((sound) => this.hears(p, sound)).then(
      () => {
        if (this.now !== p) return
        p.since = Date.now()
        this.looks = setInterval(() => this.look(p), LOOK_MS)
        this.show({ kind: 'on', slow: false })
      },
      // Android can take longer for its no than they hold the button, and puts a screen of its own in front for a moment, which ends the press.
      // They hear it all the same, unless they talk again by now.
      (err: unknown) => this.last === p && this.off({ why: err instanceof Error ? err.message : String(err) })
    )
  }

  /** It is let go: that was all. */
  letGo(): void {
    const p = this.now
    if (!p?.held) return
    p.held = false
    // Also the first time, when Android asks whether Celeste may use the microphone: nobody holds a button through that. What opens now is closed at once.
    if (!p.since || Date.now() - p.since < VOICE_LIMITS.tapMs) return this.off({ tip: Date.now() - p.down < VOICE_LIMITS.tapMs ? HOLD : NOT_YET })
    setTimeout(() => {
      if (this.now !== p || p.over) return
      p.over = true
      this.hands.close()
      this.show({ kind: 'sending', slow: false })
      this.send(p, 'said')
    }, TAIL_MS)
  }

  /** What they said so far counts as not said. */
  drop(why?: string): void {
    const p = this.now
    if (!p) return
    this.off(why ? { why } : {})
    // If this does not arrive either, the computer finds out by itself.
    if (p.n) this.hands.send({ id: p.id, n: p.n, sound: '', end: 'dropped' }).catch(() => undefined)
  }

  private hears(p: Press, sound: Uint8Array): void {
    if (this.now !== p || p.over || !p.since) return
    p.sound.push(sound)
    p.bytes += sound.byteLength
    // Until now it could still be a tap.
    if (p.bytes >= PIECE_BYTES && Date.now() - p.since >= VOICE_LIMITS.tapMs) this.send(p)
    if (Date.now() - p.since >= VOICE_LIMITS.maxTalkMs) this.letGo()
  }

  private send(p: Press, end?: 'said'): void {
    const all = new Uint8Array(p.bytes)
    let at = 0
    for (const s of p.sound.splice(0)) {
      all.set(s, at)
      at += s.byteLength
    }
    p.bytes = 0
    const mine = { at: Date.now() }
    p.waits.add(mine)
    this.hands.send({ id: p.id, n: p.n, sound: toB64(all), ...(p.n ? {} : { asked: p.asked }), ...(end ? { end } : {}) }).then(
      () => {
        p.waits.delete(mine)
        if (this.now === p && p.over && !p.waits.size) this.off({})
      },
      (err: unknown) => this.now === p && this.drop(err instanceof Error ? err.message : String(err))
    )
    p.n++
  }

  private look(p: Press): void {
    const oldest = Math.min(...[...p.waits].map((w) => w.at))
    const late = Date.now() - oldest
    // The computer takes it for lost by now, too.
    if (late >= VOICE_LIMITS.talkLostMs) return this.drop(VOICE_TEXT.slowLine)
    const slow = late >= SLOW_MS
    if ((this.state.kind === 'on' || this.state.kind === 'sending') && this.state.slow !== slow) this.show({ ...this.state, slow })
  }

  private off(how: { tip?: string; why?: string }): void {
    clearInterval(this.looks)
    this.now = null
    this.hands.close()
    this.show({ kind: 'off', ...how })
  }

  private show(state: TalkState): void {
    this.state = state
    this.hands.show(state)
  }
}

/** How loud it is, from 0 to 1, as the computer's own microphone counts it (src/main/voice/speech.ts). */
export function loudness(sound: Uint8Array): number {
  const x = new Int16Array(sound.buffer, sound.byteOffset, sound.byteLength >> 1)
  let sum = 0
  for (const v of x) sum += v * v
  const db = 20 * Math.log10(Math.sqrt(sum / Math.max(1, x.length)) / 32_768 + 1e-6)
  return Math.max(0, Math.min(1, (db + 55) / 40))
}
