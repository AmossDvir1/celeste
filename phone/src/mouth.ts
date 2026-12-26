import type { PhoneVoicePush } from '@shared/phone'
import { HEAR_RATE, Hearing } from '@shared/phone-hear'

/*
 * Celeste's own voice on this phone, while the phone is the remote (docs/plans/VOICE_CONTROL_PLAN.md, 7.1). It plays wherever the person is in the app, and
 * only while the app is on the screen. What is still worth playing is decided in src/shared/phone-hear.ts.
 */

/** So many seconds are kept ready before it begins: on mobile data the pieces do not come evenly. */
const AHEAD = 0.12
/** The loudspeaker is given back to Android after this much silence. */
const REST_MS = 2_000

let out: AudioContext | null = null
let volume: GainNode | null = null
let until = 0
let rest: ReturnType<typeof setTimeout> | undefined
let tell: (says: boolean) => void = () => undefined
const saying = new Set<AudioBufferSourceNode>()

const quiet = () => {
  tell(false)
  clearTimeout(rest)
  rest = setTimeout(() => void out?.suspend().catch(() => undefined), REST_MS)
}

const hearing = new Hearing({
  play(sound) {
    if (document.hidden || !sound.length) return
    try {
      out ??= new AudioContext({ sampleRate: HEAR_RATE })
    } catch {
      return
    }
    clearTimeout(rest)
    if (out.state === 'suspended') void out.resume().catch(() => undefined)
    if (!volume) {
      volume = out.createGain()
      volume.connect(out.destination)
    }
    const piece = out.createBuffer(1, sound.length, HEAR_RATE)
    piece.copyToChannel(sound, 0)
    const s = out.createBufferSource()
    s.buffer = piece
    s.connect(volume)
    until = Math.max(until, out.currentTime + (saying.size ? 0 : AHEAD))
    s.start(until)
    until += piece.duration
    if (!saying.size) tell(true)
    saying.add(s)
    s.onended = () => saying.delete(s) && !saying.size && quiet()
  },
  hush() {
    if (!saying.size || !out || !volume) return
    // Not cut off in the middle of a wave, which would click.
    const now = out.currentTime
    volume.gain.setTargetAtTime(0, now, 0.012)
    for (const s of saying) s.stop(now + 0.06)
    saying.clear()
    volume = null
    until = 0
    quiet()
  }
})
document.addEventListener('visibilitychange', () => document.hidden && hearing.hush())

export const mouth = {
  take: (piece: PhoneVoicePush) => hearing.take(piece),
  /** The button to talk is down, or not any more. */
  holds: (held: boolean) => hearing.holds(held),
  hush: () => hearing.hush(),
  /** Whoever wants to know whether it is talking. */
  onSays: (to: (says: boolean) => void) => void (tell = to)
}
