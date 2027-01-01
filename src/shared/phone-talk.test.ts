import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromB64, type PhoneTalk } from './phone'
import { CANCELLED, HoldToTalk, loudness, SLIDE, type TalkState } from './phone-talk'
import { VOICE_LIMITS, VOICE_TEXT } from './voice'

let talk: HoldToTalk
let states: TalkState[]
let sent: { piece: PhoneTalk; done: () => void; fails: (why: string) => void }[]
let hears: ((sound: Uint8Array) => void) | null
let opens: { ok: () => void; no: (why: string) => void }
let turn = 0
/** The line answers by itself after so many milliseconds. Null: only when a test says so. */
let answers: number | null

beforeEach(() => {
  vi.useFakeTimers()
  states = []
  sent = []
  hears = null
  answers = 20
  talk = new HoldToTalk({
    open: (on) => {
      const mine = ++turn
      return new Promise((resolve, reject) => (opens = { ok: () => (mine === turn && (hears = on), resolve()), no: (why) => reject(new Error(why)) }))
    },
    close: () => (turn++, void (hears = null)),
    send: (piece) =>
      new Promise((resolve, reject) => {
        sent.push({ piece, done: () => resolve(null), fails: (why) => reject(new Error(why)) })
        if (answers !== null) setTimeout(() => resolve(null), answers)
      }),
    show: (state) => states.push(state)
  })
})
afterEach(() => vi.useRealTimers())

const after = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const state = () => states.at(-1)
const pieces = () => sent.map((s) => s.piece)
/** Down, and the microphone is open. */
const hold = async (asked: string | null = null) => {
  talk.hold(asked)
  opens.ok()
  await after(0)
}
/** They talk: 40 ms at a time, as the microphone gives it. */
const speak = async (ms: number) => {
  for (let i = 0; i < ms / 40; i++) {
    await after(40)
    hears?.(new Uint8Array(1280).fill(7))
  }
}
const bytes = (list: PhoneTalk[]) => list.reduce((n, p) => n + fromB64(p.sound).byteLength, 0)

describe('Sliding off the button', () => {
  it('up or down takes back what was said: the computer is told, and nothing else goes out', async () => {
    for (const way of [-SLIDE.away - 1, SLIDE.away + 1]) {
      sent = []
      await hold()
      await speak(1000)
      talk.slide(way / 2)
      expect(state()).toEqual({ kind: 'on', slow: false })
      talk.slide(way)
      expect(state()).toEqual({ kind: 'on', slow: false, away: true })
      talk.letGo()
      expect(state()).toEqual({ kind: 'off', tip: CANCELLED })
      expect(hears).toBeNull()
      await after(500)
      expect(pieces().at(-1)).toMatchObject({ sound: '', end: 'dropped' })
      expect(pieces().filter((p) => p.end === 'said')).toEqual([])
    }
  })

  it('back on the button it goes on, with all that was said meanwhile', async () => {
    await hold()
    await speak(400)
    talk.slide(-80)
    await speak(400)
    // A finger is never quite still: near the border it does not go back and forth.
    talk.slide(-50)
    expect(state()).toMatchObject({ away: true })
    talk.slide(-10)
    expect(state()).toEqual({ kind: 'on', slow: false })
    await speak(400)
    talk.letGo()
    await after(500)
    expect(pieces().at(-1)?.end).toBe('said')
    expect(bytes(pieces())).toBe(1200 * 32)
  })

  it('also before the microphone is open, and on a slow line', async () => {
    talk.hold(null)
    talk.slide(90)
    expect(state()).toEqual({ kind: 'opening', away: true })
    opens.ok()
    await after(0)
    expect(state()).toEqual({ kind: 'on', slow: false, away: true })
    answers = null
    await speak(3000)
    expect(state()).toEqual({ kind: 'on', slow: true, away: true })
    talk.letGo()
    expect(state()).toEqual({ kind: 'off', tip: CANCELLED })
    // Nobody holds it any more.
    talk.slide(200)
    expect(state()).toEqual({ kind: 'off', tip: CANCELLED })
    talk.cancel()
    expect(states.filter((s) => s.kind === 'off')).toHaveLength(1)
  })
})

describe('Hold to talk', () => {
  it('sends what is said while it is held, in pieces with their place, and closes the microphone', async () => {
    await hold('ask-1')
    expect(states.map((s) => s.kind)).toEqual(['opening', 'on'])
    await speak(1000)
    talk.letGo()
    // The end of the last word.
    await speak(80)
    await after(30)
    expect(hears).toBeNull()
    expect(state()).toEqual({ kind: 'sending', slow: false })
    await after(20)
    expect(state()).toEqual({ kind: 'off' })
    const all = pieces()
    expect(all.map((p) => p.n)).toEqual(all.map((_, i) => i))
    expect(new Set(all.map((p) => p.id)).size).toBe(1)
    expect(all.map((p) => p.asked)).toEqual(['ask-1', ...all.slice(1).map(() => undefined)])
    expect(all.map((p) => p.end)).toEqual([...all.slice(1).map(() => undefined), 'said'])
    expect(bytes(all)).toBe((1080 / 40) * 1280)
    await after(60_000)
    expect(sent).toHaveLength(all.length)
  })

  it('stays well under what the relay lets through', async () => {
    await hold()
    await speak(10_000)
    expect(sent.length).toBeLessThanOrEqual(50)
  })

  it('does not wait for the answers', async () => {
    answers = null
    await hold()
    await speak(1000)
    expect(sent.length).toBeGreaterThan(3)
  })

  it('a tap sends nothing, and says how it is done', async () => {
    await hold()
    await speak(VOICE_LIMITS.tapMs - 40)
    talk.letGo()
    expect(state()).toEqual({ kind: 'off', tip: 'Hold the button while you talk.' })
    expect(hears).toBeNull()
    await after(1000)
    expect(sent).toEqual([])
  })

  it('let go before the microphone is open: it says so at once, and what opens after that is closed', async () => {
    for (const [ms, tip] of [
      [100, 'Hold the button while you talk.'],
      // Some phones need so long for the microphone. They held it, so it does not say that they should have.
      [1500, 'The microphone was still opening. Hold the button, and talk when it listens.']
    ] as const) {
      talk.hold(null)
      await after(ms)
      expect(state()).toEqual({ kind: 'opening' })
      talk.letGo()
      expect(state()).toEqual({ kind: 'off', tip })
      opens.ok()
      await after(0)
      expect(state()).toEqual({ kind: 'off', tip })
      expect(hears).toBeNull()
    }
    expect(sent).toHaveLength(0)
    await hold()
    expect(state()).toEqual({ kind: 'on', slow: false })
  })

  it('the same when it had only just opened', async () => {
    talk.hold(null)
    await after(600)
    opens.ok()
    await speak(200)
    talk.letGo()
    expect(state()).toEqual({ kind: 'off', tip: 'The microphone was still opening. Hold the button, and talk when it listens.' })
    await after(5000)
    expect(sent).toHaveLength(0)
  })

  it('a new press while the last microphone still opens listens to the new one only', async () => {
    talk.hold(null)
    talk.letGo()
    const late = opens
    await hold()
    late.ok()
    late.no('Too late.')
    await after(0)
    expect(state()).toEqual({ kind: 'on', slow: false })
    await speak(1000)
    talk.letGo()
    await after(200)
    expect(new Set(pieces().map((p) => p.id)).size).toBe(1)
    expect(state()).toEqual({ kind: 'off' })
  })

  it('without a microphone it says why', async () => {
    talk.hold(null)
    opens.no('Not allowed.')
    await after(0)
    expect(state()).toEqual({ kind: 'off', why: 'Not allowed.' })
  })

  it('also when that comes only after it was let go or interrupted, but not into the next press', async () => {
    for (const end of [() => talk.letGo(), () => talk.drop()]) {
      await hold()
      expect(state()).toEqual({ kind: 'on', slow: false })
      talk.drop()
      talk.hold(null)
      await after(500)
      end()
      const late = opens
      late.no('Not allowed.')
      await after(0)
      expect(state()).toEqual({ kind: 'off', why: 'Not allowed.' })
    }
    talk.hold(null)
    talk.drop()
    const late = opens
    await hold()
    late.no('Not allowed.')
    await after(0)
    expect(state()).toEqual({ kind: 'on', slow: false })
  })

  it('says that the line is slow, and gives up when it is too slow', async () => {
    answers = null
    await hold()
    await speak(1000)
    expect(state()).toEqual({ kind: 'on', slow: false })
    await speak(1000)
    expect(state()).toEqual({ kind: 'on', slow: true })
    for (const s of sent) s.done()
    await after(300)
    expect(state()).toEqual({ kind: 'on', slow: false })
    await speak(VOICE_LIMITS.talkLostMs + 500)
    expect(state()).toEqual({ kind: 'off', why: VOICE_TEXT.slowLine })
    expect(hears).toBeNull()
    expect(pieces().at(-1)).toMatchObject({ sound: '', end: 'dropped' })
  })

  it('also after it was let go', async () => {
    answers = null
    await hold()
    await speak(1000)
    talk.letGo()
    await after(2_000)
    expect(state()).toEqual({ kind: 'sending', slow: true })
    // Not a second one before the first is through.
    talk.hold(null)
    expect(state()).toEqual({ kind: 'sending', slow: true })
    await after(VOICE_LIMITS.talkLostMs)
    expect(state()).toEqual({ kind: 'off', why: VOICE_TEXT.slowLine })
  })

  it('a piece that does not arrive ends it, once, with the reason', async () => {
    answers = null
    await hold()
    await speak(1000)
    sent[1]?.fails('Can’t reach DANA-PC.')
    sent[2]?.fails('Can’t reach DANA-PC.')
    await after(0)
    expect(state()).toEqual({ kind: 'off', why: 'Can’t reach DANA-PC.' })
    expect(pieces().filter((p) => p.end)).toHaveLength(1)
    const before = states.length
    talk.letGo()
    await after(10_000)
    expect(states).toHaveLength(before)
  })

  it('can be dropped, and then the computer is told', async () => {
    await hold()
    await speak(1000)
    talk.drop('Stopped.')
    expect(state()).toEqual({ kind: 'off', why: 'Stopped.' })
    expect(pieces().at(-1)).toEqual({ id: pieces()[0]?.id, n: sent.length - 1, sound: '', end: 'dropped' })
    talk.drop()
    expect(state()).toEqual({ kind: 'off', why: 'Stopped.' })
  })

  it('counts the last seconds in which they can go on', async () => {
    await hold()
    await speak(VOICE_LIMITS.maxTalkMs - VOICE_LIMITS.talkEndsMs - 1000)
    expect(state()).toEqual({ kind: 'on', slow: false })
    await speak(1500)
    expect(state()).toEqual({ kind: 'on', slow: false, left: 20 })
    await speak(5000)
    expect(state()).toMatchObject({ kind: 'on', left: 15 })
    // Also while they slide off it and back.
    talk.slide(90)
    expect(state()).toMatchObject({ away: true, left: 15 })
    talk.slide(0)
    await speak(14_000)
    expect(state()).toEqual({ kind: 'on', slow: false, left: 1 })
  })

  it('ends by itself after the longest time, as at the computer', async () => {
    await hold()
    await speak(VOICE_LIMITS.maxTalkMs + 1000)
    expect(state()).toEqual({ kind: 'off' })
    expect(pieces().at(-1)?.end).toBe('said')
    expect(bytes(pieces()) / 32).toBeLessThanOrEqual(VOICE_LIMITS.maxTalkMs + 200)
  })
})

it('counts how loud it is from 0 to 1', () => {
  const tone = (size: number) => new Uint8Array(new Int16Array(640).map((_, i) => size * Math.sin(i / 5)).buffer)
  expect(loudness(new Uint8Array(1280))).toBe(0)
  expect(loudness(new Uint8Array(0))).toBe(0)
  expect(loudness(tone(300))).toBeGreaterThan(0.1)
  expect(loudness(tone(300))).toBeLessThan(loudness(tone(3000)))
  expect(loudness(tone(32_000))).toBe(1)
})
