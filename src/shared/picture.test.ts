import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newTries, PICTURE, PictureLine } from './picture'

const attempt = (tries = newTries()) => {
  const news: string[] = []
  const line = new PictureLine(tries, { live: () => news.push('live'), again: () => news.push('again'), gone: (why) => news.push(why) })
  return { news, line, tries }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('the line of the live picture', () => {
  it('that stops for a moment comes back, and nobody is told', () => {
    const { news, line } = attempt()
    line.begin()
    line.change('connecting')
    line.change('connected')
    line.change('disconnected')
    vi.advanceTimersByTime(PICTURE.backMs - 1)
    line.change('connected')
    vi.advanceTimersByTime(60_000)
    expect(news).toEqual(['live', 'live'])
  })

  it('that does not come back is asked for again, by itself, and only so often', () => {
    const { news, line, tries } = attempt()
    line.begin()
    line.change('connected')
    line.change('disconnected')
    vi.advanceTimersByTime(PICTURE.backMs)
    expect(news).toEqual(['live', 'again'])
    for (let i = 1; i < PICTURE.again; i++) {
      const next = attempt(tries)
      next.line.begin()
      next.line.change('failed')
      expect(next.news).toEqual(['again'])
    }
    const last = attempt(tries)
    last.line.begin()
    vi.advanceTimersByTime(PICTURE.wayMs)
    expect(last.news).toEqual(['lost'])
  })

  it('counts from the beginning after one that lasted', () => {
    const { line, news } = attempt({ left: 0, was: true })
    line.change('connected')
    vi.advanceTimersByTime(PICTURE.steadyMs)
    line.change('failed')
    expect(news).toEqual(['live', 'again'])
    const short = attempt({ left: 0, was: true })
    short.line.change('connected')
    vi.advanceTimersByTime(1_000)
    short.line.change('failed')
    expect(short.news).toEqual(['live', 'lost'])
  })

  it('that never found a way is told as that, at once when it is known and else after a while', () => {
    const known = attempt()
    known.line.begin()
    known.line.change('failed')
    expect(known.news).toEqual(['noWay'])
    const silent = attempt()
    silent.line.begin()
    silent.line.change('connecting')
    vi.advanceTimersByTime(PICTURE.wayMs - 1)
    expect(silent.news).toEqual([])
    vi.advanceTimersByTime(1)
    expect(silent.news).toEqual(['noWay'])
  })

  it('says nothing any more when nobody looks at it, and only one thing at its end', () => {
    const left = attempt()
    left.line.begin()
    left.line.change('connected')
    left.line.change('disconnected')
    left.line.stop()
    left.line.change('failed')
    vi.advanceTimersByTime(60_000)
    expect(left.news).toEqual(['live'])
    const twice = attempt()
    twice.line.begin()
    twice.line.change('disconnected')
    twice.line.change('failed')
    twice.line.change('failed')
    vi.advanceTimersByTime(60_000)
    expect(twice.news).toEqual(['noWay'])
  })

  it('that was connected before the answer was worked through has found its way', () => {
    const { line, news } = attempt()
    line.change('connected')
    line.begin()
    vi.advanceTimersByTime(PICTURE.wayMs * 2)
    expect(news).toEqual(['live'])
  })
})
