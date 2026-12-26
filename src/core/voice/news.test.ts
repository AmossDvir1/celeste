import { describe, expect, it } from 'vitest'
import { NEWS_LIMITS, NewsQueue } from './news'

describe('what Celeste says by itself', () => {
  let now = 1_000
  const queue = () => ((now = 1_000), new NewsQueue(() => now))

  it('is said together, and once', () => {
    const q = queue()
    q.add('One.')
    q.add('Two.')
    expect(q.take()?.words).toBe('One. Two.')
    expect(q.take()).toBeNull()
  })

  it('what is old, or true no longer, is not said', () => {
    const q = queue()
    let still = true
    q.add('A question.', () => still)
    still = false
    expect(q.take()).toBeNull()
    q.add('Finished.')
    now += NEWS_LIMITS.oldMs
    expect(q.take()).toBeNull()
  })

  it('comes back once when it was cut off before anybody could hear it, and stays away when they have heard it', () => {
    const q = queue()
    q.add('Finished.')
    q.take()
    now += NEWS_LIMITS.crossedMs - 1
    q.cut()
    q.cut()
    expect(q.take()?.words).toBe('Finished.')
    q.cut()
    expect(q.take()).toBeNull()
    q.add('Another.')
    q.take()
    now += NEWS_LIMITS.crossedMs
    q.cut()
    expect(q.take()).toBeNull()
  })
})
