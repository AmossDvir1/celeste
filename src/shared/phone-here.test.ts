import { describe, expect, it } from 'vitest'
import type { PhoneRemote } from './phone'
import { hereBar } from './phone-here'
import type { TalkState } from './phone-talk'
import { VOICE_TEXT } from './voice'

const on = (more: Partial<PhoneRemote> = {}): PhoneRemote => ({ on: true, mine: true, by: 'Galaxy S24', phone: true, most: 300, ...more })
const off: TalkState = { kind: 'off' }

describe('the bar over other apps', () => {
  it('says at first how it is used, and then gets out of the way', () => {
    expect(hereBar(on({ state: { kind: 'ready' } }), off, true)).toEqual({ mood: 'rests', text: VOICE_TEXT.hereReady, ms: 6_000, question: '', yesNo: false, most: 300 })
    expect(hereBar(null, off, true)).toMatchObject({ mood: 'rests', text: '' })
  })
  it('shows what is done for as long as it is done, and the result for a moment', () => {
    expect(hereBar(on({ state: { kind: 'working', heard: 'dark please', done: ['Display'] } }), off, true)).toMatchObject({ mood: 'works', text: 'Display …', ms: 0 })
    expect(hereBar(on({ state: { kind: 'done', heard: 'dark please', done: ['Display', 'Dark theme'] } }), off, true)).toMatchObject({ mood: 'rests', text: 'Done: Display → Dark theme', ms: 6_000 })
    expect(hereBar(on({ state: { kind: 'note', text: VOICE_TEXT.phoneTouched, done: [] } }), off, true)).toMatchObject({ mood: 'rests', text: VOICE_TEXT.phoneTouched, ms: 6_000 })
  })
  it('has Yes and No for a question, and only for one that they answer', () => {
    const state = { kind: 'asking', heard: 'send it', label: 'Send' } as const
    expect(hereBar(on({ state, question: { id: 'q1', text: 'Press “Send”?' } }), off, true)).toMatchObject({ mood: 'asks', text: 'Press “Send”?', ms: 0, question: 'q1', yesNo: true })
    expect(hereBar(on({ state, question: { id: 'q2', text: 'Which one?', options: ['Rina', 'Dan'] } }), off, true)).toMatchObject({ text: 'Which one? Rina · Dan', question: 'q2', yesNo: false })
  })
  it('keeps the question there while they answer it, and when the answer got lost', () => {
    const now = on({ state: { kind: 'asking', heard: 'send it', label: 'Send' }, question: { id: 'q1', text: 'Press “Send”?' } })
    expect(hereBar(now, { kind: 'opening' }, true)).toMatchObject({ mood: 'opens', text: 'Press “Send”?', yesNo: true })
    expect(hereBar(now, { kind: 'on', slow: false }, true)).toMatchObject({ mood: 'listens', text: 'Press “Send”?' })
    expect(hereBar(now, off, true, 'That did not arrive.')).toMatchObject({ mood: 'asks', text: 'That did not arrive. Press “Send”?', ms: 0, yesNo: true })
  })
  it('shows what they say while they say it', () => {
    expect(hereBar(on({ state: { kind: 'listening', heard: 'open the' } }), { kind: 'on', slow: false }, true)).toMatchObject({ mood: 'listens', text: 'open the' })
    expect(hereBar(on({ state: { kind: 'ready' } }), { kind: 'on', slow: false }, true)).toMatchObject({ mood: 'listens', text: '' })
    expect(hereBar(on({ state: { kind: 'ready' } }), { kind: 'on', slow: true }, true).text).toMatch(/Slow line/)
    expect(hereBar(on({ state: { kind: 'ready' } }), { kind: 'on', slow: false, left: 12 }, true)).toMatchObject({ mood: 'listens', left: 12 })
    expect(hereBar(on({ state: { kind: 'ready' } }), { kind: 'on', slow: false }, true)).not.toHaveProperty('left')
  })
  it('says what went wrong, and that there is no line', () => {
    expect(hereBar(on({ state: { kind: 'ready' } }), { kind: 'off', tip: 'Hold the button while you talk.' }, true)).toMatchObject({ text: 'Hold the button while you talk.', ms: 6_000 })
    expect(hereBar(on({ state: { kind: 'working', heard: 'x', done: [] } }), off, false)).toMatchObject({ mood: 'rests', text: 'No connection to the computer.', ms: 0 })
  })
})
