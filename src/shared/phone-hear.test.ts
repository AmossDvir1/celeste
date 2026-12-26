import { describe, expect, it } from 'vitest'
import { fromB64 } from './phone'
import { Hearing, packVoice, unpackVoice } from './phone-hear'

/** A tone as Gemini sends it: 24 kHz, 16 bits. */
const tone = (peak: number, samples = 2400) => {
  const b = new Uint8Array(samples * 2)
  const v = new DataView(b.buffer)
  for (let i = 0; i < samples; i++) v.setInt16(i * 2, Math.round(peak * Math.sin((2 * Math.PI * 330 * i) / 24_000)), true)
  return b
}
const real = (b: Uint8Array) => Array.from({ length: b.length >> 1 }, (_, i) => new DataView(b.buffer, b.byteOffset).getInt16(i * 2, true) / 32_768)

describe('the voice on its way to the phone', () => {
  it('is half the size, and sounds the same whether it is loud or quiet', () => {
    for (const peak of [32_767, 5_000, 300]) {
      const sound = tone(peak)
      const packed = packVoice(sound)
      expect(fromB64(packed).length).toBe(sound.length / 2)
      const [was, is] = [real(sound), [...unpackVoice(packed)]]
      const power = (x: number[]) => x.reduce((sum, v) => sum + v * v, 0)
      const noise = power(is.map((v, i) => v - (was[i] as number)))
      // The rest is more than 25 dB below the voice, which nobody hears behind it.
      expect(10 * Math.log10(power(was) / noise)).toBeGreaterThan(25)
    }
  })

  it('keeps silence silent and the ends whole, and takes a piece out of the middle of a larger block', () => {
    expect([...unpackVoice(packVoice(new Uint8Array(8)))]).toEqual([0, 0, 0, 0])
    const ends = new Uint8Array(new Int16Array([-32_768, 32_767]).buffer)
    const [low, high] = unpackVoice(packVoice(ends))
    expect(low).toBeCloseTo(-1, 3)
    expect(high).toBeCloseTo(1, 3)
    const block = new Uint8Array(5)
    block.set(new Uint8Array(new Int16Array([16_384, -16_384]).buffer), 1)
    const [up, down] = unpackVoice(packVoice(block.subarray(1)))
    expect(up).toBeCloseTo(0.5, 1)
    expect(down).toBeCloseTo(-0.5, 1)
  })
})

describe('what is still played when it arrives', () => {
  const sound = packVoice(new Uint8Array(4))
  const setUp = () => {
    const did: string[] = []
    const hearing = new Hearing({ play: (s) => void did.push(`play ${s.length}`), hush: () => void did.push('hush') })
    return { did, hearing }
  }

  it('plays what comes, one thing after another', () => {
    const { did, hearing } = setUp()
    for (const at of [10, 10, 11]) hearing.take({ at, sound })
    expect(did).toEqual(['play 2', 'play 2', 'play 2'])
  })

  it('stops when the button goes down, also what is still on its way, and plays the answer', () => {
    const { did, hearing } = setUp()
    hearing.take({ at: 10, sound })
    hearing.holds(true)
    expect(did).toEqual(['play 2', 'hush'])
    // Something new began before the computer knew that they talk.
    hearing.take({ at: 11, sound })
    hearing.holds(false)
    for (const at of [10, 11]) hearing.take({ at, sound })
    expect(did).toEqual(['play 2', 'hush'])
    hearing.take({ at: 12, sound })
    expect(did).toEqual(['play 2', 'hush', 'play 2'])
  })

  it('stops when the computer says that it is over, and only that', () => {
    const { did, hearing } = setUp()
    hearing.take({ at: 10, sound })
    hearing.take({ at: 10, sound: '' })
    hearing.take({ at: 10, sound })
    hearing.take({ at: 11, sound })
    expect(did).toEqual(['play 2', 'hush', 'play 2'])
  })

  it('stops when it is switched off here', () => {
    const { did, hearing } = setUp()
    hearing.take({ at: 10, sound })
    hearing.hush()
    hearing.take({ at: 10, sound })
    expect(did).toEqual(['play 2', 'hush'])
  })
})
