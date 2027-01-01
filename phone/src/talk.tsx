import { useEffect, useMemo, useRef, useState } from 'react'
import { LoaderCircle, Mic, Trash2 } from 'lucide-react'
import { HoldToTalk, TALK_RATE, loudness, type TalkState } from '@shared/phone-talk'
import { mouth } from './mouth'
import { useApp } from './store'
import { buzz } from './ui'

/*
 * Hold to talk (docs/plans/VOICE_CONTROL_PLAN.md, 7.1): the microphone of this page, and the button. What happens between the two is in
 * src/shared/phone-talk.ts. The sound goes to the computer, sealed like everything else, and nothing of it is kept here.
 */

/** 40 milliseconds. */
const PIECE = TALK_RATE / 25
const PIECES = `registerProcessor("pieces", class extends AudioWorkletProcessor { constructor() { super(); this.p = new Int16Array(${PIECE}); this.n = 0 } process(inputs) { for (const v of inputs[0][0] || []) { this.p[this.n++] = Math.max(-1, Math.min(1, v)) * 32767; if (this.n === ${PIECE}) { this.port.postMessage(this.p.buffer.slice(0)); this.n = 0 } } return true } })`

/** Android does not let Celeste have the microphone. The person can change that, and only in Android's settings. */
const REFUSED = 'Android does not let Celeste use the microphone. Allow it there: Permissions, Microphone.'
export const TAKEN = 'The microphone cannot be used now. Another app may have it.'

class Microphone {
  private ear: AudioContext | null = null
  private ready: Promise<unknown> = Promise.resolve()
  private stream: MediaStream | null = null
  private node: AudioWorkletNode | null = null
  private turn = 0

  /** All that takes time and needs no microphone. */
  warm(): void {
    if (this.ear) return
    try {
      const ear = (this.ear = new AudioContext({ sampleRate: TALK_RATE }))
      const page = URL.createObjectURL(new Blob([PIECES], { type: 'text/javascript' }))
      this.ready = ear.audioWorklet.addModule(page).then(() => (URL.revokeObjectURL(page), this.stream ? undefined : ear.suspend()))
      this.ready.catch(() => undefined)
    } catch {
      this.ear = null
    }
  }

  async open(hears: (sound: Uint8Array) => void): Promise<void> {
    const mine = ++this.turn
    this.warm()
    const { ear } = this
    try {
      if (!ear) throw new Error('No sound here')
      // Its voice stops while they talk (mouth.ts), so there is no echo to take out: with that on, Android would switch the phone to the sound of a call.
      const [stream] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } }),
        // While the microphone opens and not after it: on a phone both take a moment.
        this.ready.then(() => (mine === this.turn ? ear.resume() : undefined))
      ])
      if (mine !== this.turn) return stream.getTracks().forEach((t) => t.stop())
      this.stream = stream
      const node = (this.node = new AudioWorkletNode(ear, 'pieces'))
      node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => mine === this.turn && hears(new Uint8Array(e.data))
      ear.createMediaStreamSource(stream).connect(node).connect(ear.destination)
    } catch (err) {
      // From the beginning the next time.
      if (mine === this.turn) this.free()
      throw new Error(err instanceof DOMException && err.name === 'NotAllowedError' ? REFUSED : TAKEN)
    }
  }

  close(): void {
    this.turn++
    for (const t of this.stream?.getTracks() ?? []) t.stop()
    this.node?.disconnect()
    this.stream = this.node = null
    void this.ear?.suspend().catch(() => undefined)
  }

  free(): void {
    this.close()
    void this.ear?.close().catch(() => undefined)
    this.ear = null
  }
}

export interface Talking {
  state: TalkState
  /** What went wrong was that Android said no. */
  refused: boolean
  hold(): void
  /** So far above or below where the finger went down: far enough, and letting go takes it back. */
  slide(way: number): void
  letGo(): void
  drop(why?: string): void
  /** Whoever wants to show how loud they talk. Gives how to stop that. */
  levels(tell: (level: number) => void): () => void
}

/** `asked`: the question that is on the screen. `can`: there is somebody at the computer who listens. */
export function useTalking(asked: string | null, can: boolean): Talking {
  const [state, setState] = useState<TalkState>({ kind: 'off' })
  const now = useRef(asked)
  now.current = asked
  const it = useMemo(() => {
    const microphone = new Microphone()
    const tells = new Set<(level: number) => void>()
    const loud = (level: number) => tells.forEach((tell) => tell(level))
    let was: TalkState['kind'] = 'off'
    let away = false
    const talk = new HoldToTalk({
      open: (hears) => microphone.open((sound) => (loud(loudness(sound)), hears(sound))),
      close: () => (microphone.close(), loud(0)),
      send: (piece) => useApp.getState().link?.call('phone.remoteTalk', piece) ?? Promise.reject(new Error('There is no connection to the computer.')),
      show: (next) => {
        mouth.holds(next.kind === 'opening' || next.kind === 'on')
        // They need not look: one short buzz when it listens, and another when it does no longer.
        if (next.kind !== was && (next.kind === 'on' || was === 'on')) buzz(next.kind === 'on' ? 14 : 6)
        was = next.kind
        const off = 'away' in next && !!next.away
        if (off !== away && next.kind !== 'off') buzz(10)
        away = off
        setState(next)
      }
    })
    return { microphone, talk, levels: (tell: (level: number) => void) => (tells.add(tell), () => void tells.delete(tell)) }
  }, [])

  useEffect(() => {
    if (!can) return
    it.microphone.warm()
    const hidden = () => document.hidden && it.talk.drop()
    document.addEventListener('visibilitychange', hidden)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      it.talk.drop()
      it.microphone.free()
    }
  }, [it, can])

  return { state, refused: state.kind === 'off' && state.why === REFUSED, hold: () => it.talk.hold(now.current), slide: (way) => it.talk.slide(way), letGo: () => it.talk.letGo(), drop: (why) => it.talk.drop(why), levels: it.levels }
}

/** Large, and pressed for as long as somebody talks. `label`: what it says while nobody does. */
export function TalkButton({ talking, label, disabled }: { talking: Talking; label: string; disabled: boolean }) {
  const { state, hold, slide, letGo, drop, levels } = talking
  const button = useRef<HTMLButtonElement>(null)
  const from = useRef(0)
  const moves = (way: number) => button.current?.style.setProperty('--slide', `${Math.max(-16, Math.min(16, way / 5)).toFixed(1)}px`)
  useEffect(() => levels((level) => button.current?.style.setProperty('--level', level.toFixed(2))), [levels])
  // Without the button nobody could let it go.
  const gone = useRef(drop)
  gone.current = drop
  useEffect(() => () => gone.current(), [])
  const on = state.kind === 'on'
  const away = 'away' in state && !!state.away
  const says = away ? 'Let go to cancel' : on ? (state.slow ? 'Slow line. Go on…' : 'Let go when you are done') : state.kind === 'opening' ? 'One moment…' : state.kind === 'sending' && state.slow ? 'Sending…' : label
  return (
    <button
      ref={button}
      type="button"
      className={`talkbtn${on ? ' on' : ''}${state.kind === 'opening' ? ' opening' : ''}${away ? ' away' : ''}`}
      aria-label={label}
      aria-pressed={on}
      // Never while it is held: a button that is switched off does not notice that it is let go.
      disabled={disabled && state.kind === 'off'}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        // The finger may slide off it while they talk.
        e.currentTarget.setPointerCapture(e.pointerId)
        from.current = e.clientY
        moves(0)
        hold()
      }}
      onPointerMove={(e) => {
        if (state.kind !== 'on' && state.kind !== 'opening') return
        moves(e.clientY - from.current)
        slide(e.clientY - from.current)
      }}
      onPointerUp={() => (moves(0), letGo())}
      onPointerCancel={() => (moves(0), drop(on ? 'That was interrupted, and nothing was done with it. Say it again.' : undefined))}
      // The keyboard of the phone stays as it is: closing it would move the button away from under the finger.
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== ' ' && e.key !== 'Enter') return
        e.preventDefault()
        if (!e.repeat) hold()
      }}
      onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && letGo()}
    >
      {state.kind === 'sending' && state.slow ? <LoaderCircle size={20} className="spin" /> : away ? <Trash2 size={20} /> : <Mic size={20} />}
      <span>
        {says}
        {on && !away && <small>{state.left ? `${state.left} ${state.left === 1 ? 'second' : 'seconds'} left` : 'Slide up or down to cancel'}</small>}
      </span>
    </button>
  )
}
