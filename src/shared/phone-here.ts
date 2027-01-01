/*
 * This phone controlled from itself (docs/plans/VOICE_CONTROL_PLAN.md, 7.2): what stands on Celeste's bar over the other apps. The bar is the phone's own
 * (HerePill.java), and shows only what it is told here, so this can be tested without a phone.
 */

import type { PhoneRemote } from './phone'
import type { TalkState } from './phone-talk'
import { VOICE_LIMITS, VOICE_TEXT, describeVoice } from './voice'

export interface HereBar {
  /** `opens`: they hold Talk, and the microphone is not open yet. */
  mood: 'rests' | 'opens' | 'listens' | 'works' | 'asks'
  /** Under the buttons. Empty: nothing is there, and the bar is as small as it gets. */
  text: string
  /** After so long the text goes away. 0: it stays until something else is there. */
  ms: number
  /** The question that waits, or empty, and whether Yes and No answer it. */
  question: string
  yesNo: boolean
  /** The longest sentence that can be written now. */
  most: number
  /** While they talk, near the end: for so many seconds more. */
  left?: number
}

/** Long enough to read it, and then it is out of the way of the app below. */
const READ_MS = 6_000

/** `wrong`: what did not work on this side, like a sentence that did not arrive. */
export function hereBar(now: PhoneRemote | null, talk: TalkState, online: boolean, wrong = ''): HereBar {
  const state = now?.state ?? null
  const question = now?.question ?? null
  const bar = (mood: HereBar['mood'], text: string, ms = 0): HereBar => ({ mood, text, ms, question: question?.id ?? '', yesNo: !!question && !question.options, most: now?.most ?? VOICE_LIMITS.maxWritten })
  const asks = question ? `${question.text}${question.options?.length ? ` ${question.options.join(' · ')}` : ''}` : ''

  if (talk.kind === 'on') return { ...bar('listens', talk.slow ? 'Slow line. Go on…' : (state?.kind === 'listening' && state.heard) || (state?.kind === 'asking' && state.says === 'now' && state.heard) || asks), ...(talk.left ? { left: talk.left } : {}) }
  if (talk.kind === 'opening') return bar('opens', asks)
  if (!online) return bar('rests', 'No connection to the computer.')
  // The question stays, whatever went wrong with the answer.
  const why = wrong || (talk.kind === 'off' ? (talk.why ?? talk.tip ?? '') : '')
  if (question) return bar('asks', why ? `${why} ${asks}` : asks)
  if (why) return bar(state?.kind === 'working' ? 'works' : 'rests', why, READ_MS)
  if (talk.kind === 'sending' && talk.slow) return bar('works', 'Sending…')
  if (!state) return bar('rests', '')
  if (state.kind === 'ready') return bar('rests', VOICE_TEXT.hereReady, READ_MS)
  const { line } = describeVoice(state)
  if (state.kind === 'working' || state.kind === 'listening') return bar('works', line)
  return bar('rests', line, READ_MS)
}
