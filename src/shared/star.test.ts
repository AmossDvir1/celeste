import { describe, expect, it } from 'vitest'
import { moodOf } from './star'

describe('the mood of the star', () => {
  it('goes with what is happening', () => {
    expect(moodOf(null)).toBe('ready')
    expect(moodOf({ kind: 'ready' })).toBe('ready')
    expect(moodOf({ kind: 'working', done: [] })).toBe('thinking')
    expect(moodOf({ kind: 'working', done: ['Save'] })).toBe('working')
    expect(moodOf({ kind: 'asking' })).toBe('asking')
    expect(moodOf({ kind: 'paused' })).toBe('asking')
    expect(moodOf({ kind: 'done' })).toBe('done')
    expect(moodOf({ kind: 'note' })).toBe('ready')
  })
})
