import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ADDRESS, DIRECT_MAX_FRAME, DIRECT_PIECE, gathered, outsideAddress, Reassembler, pieces } from './direct'

describe('gathering addresses', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const HOME = 'a=candidate:1 1 udp 1 10.0.0.2 5000 typ host'
  const SEEN = 'a=candidate:2 1 udp 1 203.0.113.7 5000 typ srflx raddr 0.0.0.0'
  const start = (enough: string | null) => {
    const pc = { iceGatheringState: 'gathering', localDescription: { sdp: HOME }, onicegatheringstatechange: null as (() => void) | null }
    let over = false
    void gathered(pc, ADDRESS.mostMs, enough).then(() => (over = true))
    const after = async (ms: number) => (await vi.advanceTimersByTimeAsync(ms), over)
    return { pc, after }
  }

  it('which address matters depends on the servers that can be asked', () => {
    expect(outsideAddress([])).toBeNull()
    expect(outsideAddress([{ urls: ['stun:a:1'] }, { urls: 'stun:b:1' }])).toBe(' typ srflx')
    expect(outsideAddress([{ urls: ['stun:a:1', 'turns:b:443'] }])).toBe(' typ relay')
  })

  it('waits for the address from outside on a slow computer, and not much longer', async () => {
    const { pc, after } = start(' typ srflx')
    expect(await after(7_000)).toBe(false)
    pc.localDescription.sdp += '\n' + SEEN
    expect(await after(ADDRESS.restMs - 1)).toBe(false)
    expect(await after(102)).toBe(true)
  })

  it('does not take the address that was seen for the one that was lent', async () => {
    const { pc, after } = start(' typ relay')
    pc.localDescription.sdp += '\n' + SEEN
    expect(await after(ADDRESS.mostMs - 1)).toBe(false)
    expect(await after(1)).toBe(true)
  })

  it('ends with the gathering, or when it takes too long', async () => {
    const ended = start(' typ srflx')
    ended.pc.iceGatheringState = 'complete'
    ended.pc.onicegatheringstatechange?.()
    expect(await ended.after(0)).toBe(true)
    const none = start(null)
    none.pc.localDescription.sdp += '\n' + SEEN
    expect(await none.after(ADDRESS.mostMs - 1)).toBe(false)
    expect(await none.after(1)).toBe(true)
  })
})

describe('frames over a data channel', () => {
  it('cuts a frame into pieces and puts it together again, even interleaved', () => {
    const a = 'A'.repeat(DIRECT_PIECE * 2 + 17)
    const b = '{"t":"rpc","note":"héllo ✓"}'
    const pa = pieces(a)
    const pb = pieces(b)
    expect(pa).toHaveLength(3)
    expect(pb).toHaveLength(1)
    const re = new Reassembler()
    const done: string[] = []
    // A small frame arrives between the pieces of a large one.
    for (const piece of [pa[0]!, pa[1]!, pb[0]!, pa[2]!]) {
      const whole = re.add(piece)
      if (whole !== null) done.push(whole)
    }
    expect(done).toEqual([b, a])
    for (const p of [...pa, ...pb]) expect(p.length).toBeLessThanOrEqual(DIRECT_PIECE + 16)
  })

  it('keeps an empty frame', () => {
    const re = new Reassembler()
    expect(pieces('')).toHaveLength(1)
    expect(re.add(pieces('')[0]!)).toBe('')
  })

  it('drops pieces that are out of order, malformed, or too large together', () => {
    const re = new Reassembler()
    const p = pieces('x'.repeat(DIRECT_PIECE * 3))
    expect(re.add(p[1]!)).toBeNull() // no first piece
    expect(re.add(p[0]!)).toBeNull()
    expect(re.add(p[2]!)).toBeNull() // skipped one
    expect(re.add(p[1]!)).toBeNull() // and the frame is gone
    for (const bad of ['', 'nocolon', ':x', 'a.b.c:x', 'a.0.2:x', 'a.-1.0:x', 'a'.repeat(30) + '.0.0:x']) expect(re.add(bad)).toBeNull()
    const big = new Reassembler()
    let last: string | null = 'unset'
    for (let n = 0; n <= DIRECT_MAX_FRAME / DIRECT_PIECE + 1; n++) last = big.add(`z.${n}.1:${'y'.repeat(DIRECT_PIECE)}`)
    expect(last).toBeNull()
    expect(big.add(`z.${DIRECT_MAX_FRAME / DIRECT_PIECE + 2}.0:end`)).toBeNull()
  })

  it('forgets a frame that never finished', () => {
    const re = new Reassembler()
    const p = pieces('x'.repeat(DIRECT_PIECE * 2))
    re.add(p[0]!, 1000)
    expect(re.add(p[1]!, 1000 + 31_000)).toBeNull()
  })
})
