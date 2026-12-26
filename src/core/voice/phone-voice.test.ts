import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toB64, type PhoneTalk } from '@shared/phone'
import { VOICE_LIMITS, VOICE_TEXT } from '@shared/voice'
import { PhoneVoice } from './phone-voice'

let did: string[]
let why: string
let bytes: number
let voice: PhoneVoice

beforeEach(() => {
  vi.useFakeTimers()
  did = []
  why = ''
  bytes = 0
  voice = new PhoneVoice({
    talk: (asked) => {
      if (why) throw new Error(why)
      did.push(`talk ${asked}`)
    },
    sound: (piece) => ((bytes += piece.byteLength), did.push(`sound ${piece[0]}`)),
    finish: () => did.push('finish'),
    unsaid: (lost) => did.push(lost ? 'lost' : 'dropped')
  })
})
afterEach(() => {
  voice.close()
  vi.useRealTimers()
})

/** The piece at place `n`, which can be told by its first byte. */
const piece = (n: number, more: Partial<PhoneTalk> = {}): PhoneTalk => ({ id: 'a', n, sound: toB64(new Uint8Array([n, 0, 0, 0])), ...more })

describe('what is said on a phone', () => {
  it('goes on as it comes, and is over with the last piece', () => {
    voice.take(piece(0, { asked: 'ask-1' }))
    expect(did).toEqual(['talk ask-1', 'sound 0'])
    voice.take(piece(1))
    voice.take({ id: 'a', n: 2, sound: '', end: 'said' })
    expect(did).toEqual(['talk ask-1', 'sound 0', 'sound 1', 'finish'])
    vi.advanceTimersByTime(60_000)
    expect(did).toHaveLength(4)
  })

  it('is put in order again, whatever arrives first', () => {
    voice.take(piece(3, { end: 'said' }))
    voice.take(piece(1))
    expect(did).toEqual([])
    voice.take(piece(0))
    expect(did).toEqual(['talk null', 'sound 0', 'sound 1'])
    voice.take(piece(1))
    voice.take(piece(2))
    expect(did.slice(3)).toEqual(['sound 2', 'sound 3', 'finish'])
  })

  it('counts as not said when a piece does not come, and the phone is told', () => {
    voice.take(piece(0))
    voice.take(piece(2, { end: 'said' }))
    vi.advanceTimersByTime(VOICE_LIMITS.talkLostMs - 1)
    expect(did).not.toContain('lost')
    vi.advanceTimersByTime(1)
    expect(did).toEqual(['talk null', 'sound 0', 'lost'])
    expect(() => voice.take(piece(1))).toThrow(VOICE_TEXT.notHeard)
    expect(did).toHaveLength(3)
    voice.take(piece(0, { id: 'b' }))
    expect(did.slice(3)).toEqual(['talk null', 'sound 0'])
  })

  it('may take as long as it likes while pieces come', () => {
    for (let n = 0; n < 5; n++) {
      voice.take(piece(n))
      vi.advanceTimersByTime(VOICE_LIMITS.talkLostMs - 1)
    }
    expect(did).not.toContain('lost')
  })

  it('can be dropped at any time, without waiting for what is missing', () => {
    voice.take(piece(0))
    voice.take({ id: 'a', n: 5, sound: '', end: 'dropped' })
    expect(did).toEqual(['talk null', 'sound 0', 'dropped'])
    // One that was still on its way.
    voice.take(piece(1))
    // Dropped before anything of it came.
    voice.take({ id: 'b', n: 1, sound: '', end: 'dropped' })
    voice.take(piece(0, { id: 'b' }))
    expect(did).toHaveLength(3)
  })

  it('the next press ends one whose end did not come', () => {
    voice.take(piece(0))
    voice.take(piece(0, { id: 'b' }))
    voice.take(piece(1))
    voice.take(piece(1, { id: 'b', end: 'said' }))
    expect(did).toEqual(['talk null', 'sound 0', 'dropped', 'talk null', 'sound 0', 'sound 1', 'finish'])
  })

  it('is refused as a whole when it cannot begin', () => {
    why = 'Not now.'
    voice.take(piece(1))
    expect(() => voice.take(piece(0))).toThrow('Not now.')
    why = ''
    voice.take(piece(2, { end: 'said' }))
    vi.advanceTimersByTime(60_000)
    expect(did).toEqual([])
  })

  it('ends by itself after the longest time that somebody may talk', () => {
    const second = toB64(new Uint8Array(32_000))
    const seconds = VOICE_LIMITS.maxTalkMs / 1000
    for (let n = 0; n < seconds + 5; n++) voice.take({ id: 'a', n, sound: second })
    expect(bytes).toBe(seconds * 32_000)
    expect(did.filter((d) => d === 'finish')).toHaveLength(1)
    expect(did.at(-1)).toBe('finish')
  })

  it('takes whole samples only, and nothing that is no piece', () => {
    voice.take({ id: 'a', n: 0, sound: toB64(new Uint8Array(5)) })
    expect(bytes).toBe(4)
    for (const bad of [undefined, null, 'x', {}, { id: '', n: 0, sound: '' }, { id: 'x'.repeat(65), n: 0, sound: '' }, { id: 'c', n: -1, sound: '' }, { id: 'c', n: 0.5, sound: '' }, { id: 'c', n: 1e9, sound: '' }, { id: 'c', n: 0 }, { id: 'c', n: 0, sound: '***' }, { id: 'c', n: 0, sound: 'A'.repeat(100_000) }, { id: 'c', n: 0, sound: '', end: 'maybe' }]) {
      expect(() => voice.take(bad as never), JSON.stringify(bad)?.slice(0, 60)).toThrow('The request was not valid.')
    }
  })
})
