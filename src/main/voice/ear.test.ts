import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VOICE_LIMITS, VOICE_TEXT, type EarView } from '@shared/voice'

// The rules of the microphone: when it is open, what leaves this process, and what the key does. The page, the keys and the speech are stood in for.

const s = vi.hoisted(() => ({
  shortcuts: new Map<string, () => void>(),
  taken: [] as string[],
  pages: [] as { hears: (event: unknown, what: string, value?: unknown) => void; sent: [string, unknown][]; destroyed: boolean; gone: () => void; allows: (kind: string, details: object) => boolean }[],
  file: '',
  /** What the page answers when the microphone is to be opened. */
  opens: '',
  /** What the next piece of sound is. */
  speech: null as null | 'begins' | 'pauses' | 'goes on' | 'ends'
}))
vi.mock('electron', () => ({
  globalShortcut: {
    register: (key: string, down: () => void) => !s.taken.includes(key) && !!s.shortcuts.set(key, down),
    unregister: (key: string) => s.shortcuts.delete(key)
  },
  session: {
    fromPartition: () => {
      type Check = (page: unknown, kind: string, origin: string, details: object) => boolean
      const own = { check: (() => false) as Check, setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: (f: Check): void => void (own.check = f) }
      return own
    }
  },
  BrowserWindow: class {
    page: (typeof s.pages)[number]
    webContents
    constructor(options: { show: boolean; webPreferences: { session: { check(p: unknown, k: string, o: string, d: object): boolean } } }) {
      expect(options.show).toBe(false)
      const page = (this.page = { hears: () => undefined, sent: [], destroyed: false, gone: () => undefined, allows: (kind, details) => options.webPreferences.session.check(null, kind, '', details) } as (typeof s.pages)[number])
      s.pages.push(page)
      this.webContents = {
        ipc: { on: (_channel: string, hears: typeof page.hears) => (page.hears = hears) },
        setWindowOpenHandler: () => undefined,
        on: (what: string, then: () => void) => void (what === 'render-process-gone' && (page.gone = then)),
        send: (_channel: string, what: string, value: unknown) => {
          page.sent.push([what, value])
          if (what === 'open') queueMicrotask(() => page.hears(null, 'open', s.opens))
        }
      }
    }
    async loadFile(file: string) {
      s.file = file
    }
    isDestroyed() {
      return this.page.destroyed
    }
    destroy() {
      this.page.destroyed = true
    }
  }
}))
vi.mock('./speech', () => ({
  RATE: 16000,
  FRAME: 320,
  Speech: class {
    level = 0
    hear() {
      const now = s.speech
      s.speech = null
      return now
    }
    reset() {}
  }
}))

import { Ear } from './ear'

let log: string[]
let view: EarView
let ear: Ear
let held: boolean
let masks: number
const page = () => s.pages.at(-1) as (typeof s.pages)[number]
/** So many pieces of 40 ms, numbered. */
let n = 0
const sound = (pieces = 1, says: typeof s.speech = null) => {
  s.speech = says
  for (let i = 0; i < pieces; i++) page().hears(null, 'sound', new Int16Array(640).fill(++n).buffer)
}
const passed = () => log.filter((l) => l.startsWith('sound ')).map((l) => Number(l.slice(6)))
const doings = () => log.filter((l) => !l.startsWith('sound '))
const listen = (how: 'free' | 'press' | 'write', muted = false, can = true) => ear.set({ how, muted, can })
const press = (ms: number) => {
  held = true
  s.shortcuts.get('Control+Alt+Space')?.()
  vi.advanceTimersByTime(ms)
}
const letGo = () => {
  held = false
  vi.advanceTimersByTime(20)
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(s, { taken: [], pages: [], opens: '', speech: null })
  s.shortcuts.clear()
  log = []
  n = masks = 0
  held = false
  ear = new Ear(
    {
      talk: () => log.push('talk'),
      sound: (piece) => log.push(`sound ${new Int16Array(piece.buffer)[0]}`),
      pauses: () => log.push('pauses'),
      goesOn: () => log.push('goes on'),
      finish: () => log.push('finish'),
      tap: () => log.push('tap'),
      mute: () => log.push('mute'),
      deaf: () => log.push('deaf'),
      view: (v) => (view = v),
      level: () => undefined
    },
    () => ({ isDown: () => held, mask: () => void masks++ })
  )
})
afterEach(() => {
  ear.close()
  vi.useRealTimers()
})

describe('free talk', () => {
  it('passes nothing on until somebody talks, then also what came just before, until they are quiet', async () => {
    expect(await listen('free')).toBeNull()
    expect(view).toEqual({ how: 'free', muted: false, can: true, key: 'Control+Alt+Space', hears: true, says: false })
    sound(50)
    expect(log).toEqual([])
    sound(1, 'begins')
    sound(3)
    sound(1, 'ends')
    sound(20)
    expect(doings()).toEqual(['talk', 'finish'])
    // 600 ms before it was noticed belong to it.
    expect(passed()).toEqual(Array.from({ length: 19 }, (_, i) => i + 37))
  })

  it('says that they have probably finished, and goes on passing on what it hears until that is sure', async () => {
    await listen('free')
    sound(50)
    sound(1, 'begins')
    sound(3)
    sound(1, 'pauses')
    sound(3)
    sound(1, 'goes on')
    sound(2)
    sound(1, 'ends')
    expect(doings()).toEqual(['talk', 'pauses', 'goes on', 'finish'])
    expect(passed()).toEqual(Array.from({ length: 26 }, (_, i) => i + 37))
    // The piece in which they pause is there before that is said.
    expect(log[log.indexOf('pauses') - 1]).toBe('sound 55')
  })

  it('ends by itself after the longest that is allowed', async () => {
    await listen('free')
    sound(1, 'begins')
    sound(VOICE_LIMITS.maxTalkMs / 40 + 50)
    expect(doings()).toEqual(['talk', 'finish'])
  })

  it('muted, the microphone is closed, and the key opens it again', async () => {
    await listen('free')
    press(50)
    expect(doings()).toEqual(['mute'])
    await listen('free', true)
    expect(page().sent.at(-1)?.[0]).toBe('shut')
    expect(view).toMatchObject({ muted: true, hears: false })
    sound(1, 'begins')
    expect(passed()).toEqual([])
  })

  it('what it says stops when somebody talks, and is not played on', async () => {
    await listen('free')
    await ear.play(new Uint8Array(4))
    expect(page().sent.at(-1)?.[0]).toBe('play')
    page().hears(null, 'says', true)
    expect(view.says).toBe(true)
    sound(1, 'begins')
    expect(page().sent.at(-1)?.[0]).toBe('hush')
    await ear.play(new Uint8Array(4))
    expect(page().sent.at(-1)?.[0]).toBe('hush')
  })
})

describe('its voice', () => {
  /** The page itself, with a loudspeaker that keeps what it is given. */
  const loudspeaker = async () => {
    await listen('free')
    const script = /<script>([\s\S]*)<\/script>/.exec(readFileSync(s.file, 'utf8'))?.[1] as string
    const played: { at: number; rate: number; samples: number[] }[] = []
    let hear: (what: string, value: unknown) => void = () => undefined
    class AudioContext {
      currentTime = 0
      createGain = () => ({ connect: () => undefined })
      createBuffer = (_channels: number, length: number, rate: number) => ({ data: new Float32Array(length), rate, duration: length / rate, getChannelData(): Float32Array { return this.data } })
      createBufferSource = () => ({
        buffer: null as null | ReturnType<AudioContext['createBuffer']>,
        connect: () => undefined,
        start(at: number) {
          played.push({ at, rate: this.buffer?.rate ?? 0, samples: [...(this.buffer?.data ?? [])].map((v) => Math.round(v * 32768)) })
        }
      })
    }
    // Its arrays are ours, as the bytes come from outside of the page there too.
    runInNewContext(script, { window: { celesteEar: { send: () => undefined, on: (h: typeof hear) => (hear = h) } }, AudioContext, Int16Array, Float32Array, Set, Math })
    return { played, play: (bytes: Uint8Array) => hear('play', bytes) }
  }

  it('is played as it came: two bytes are one sample, and one piece follows the other without a gap', async () => {
    const { play, played } = await loudspeaker()
    const samples = [0, 863, -1719, 32767, -32768, 5]
    play(new Uint8Array(Int16Array.from(samples).buffer))
    // A part of something larger, that begins at an odd place.
    const larger = new Uint8Array(13)
    larger.set(new Uint8Array(Int16Array.from(samples).buffer), 1)
    play(larger.subarray(1))
    expect(played.map((p) => p.samples)).toEqual([samples, samples])
    expect(played.map((p) => p.rate)).toEqual([24_000, 24_000])
    expect((played[1]?.at ?? 0) - (played[0]?.at ?? 0)).toBeCloseTo(samples.length / 24_000, 9)
  })
})

describe('press to talk', () => {
  it('passes on what is said while the key is held, and nothing else', async () => {
    await listen('press')
    sound(10, 'begins')
    expect(log).toEqual([])
    press(100)
    sound(2)
    expect(log).toEqual([])
    vi.advanceTimersByTime(300)
    sound(3)
    sound(1, 'ends')
    letGo()
    sound(5)
    expect(doings()).toEqual(['talk', 'finish'])
    // 160 ms before the key belong to it.
    expect(passed()).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
    // Going down and coming up, so that no program takes the keys for its own.
    expect(masks).toBe(2)
  })

  it('a tap is for writing, and nothing of it is sent', async () => {
    await listen('press')
    press(100)
    sound(2)
    // Windows says it again and again while it is held.
    s.shortcuts.get('Control+Alt+Space')?.()
    letGo()
    sound(5)
    expect(log).toEqual(['tap'])
  })

  it('the microphone on the bar begins, and a second press or silence ends it', async () => {
    await listen('press')
    ear.press()
    sound(2)
    sound(1, 'ends')
    ear.press()
    ear.press()
    expect(doings()).toEqual(['talk', 'finish', 'talk', 'finish'])
  })
})

describe('the key and the microphone', () => {
  it('only writing: the microphone is never opened, and the key goes to the field', async () => {
    await listen('write')
    expect(s.pages).toEqual([])
    press(500)
    letGo()
    expect(log).toEqual(['tap'])
    ear.press()
    expect(log).toEqual(['tap', 'mute'])
  })

  it('without anybody to talk to there is no key and no microphone', async () => {
    await listen('free', false, false)
    expect(s.shortcuts.size).toBe(0)
    expect(s.pages).toEqual([])
  })

  it('takes the other key when the first is in use, and none when both are', async () => {
    s.taken = ['Control+Alt+Space']
    await listen('press')
    expect(view.key).toBe('Control+Shift+Space')
    ear.close()
    s.taken = ['Control+Alt+Space', 'Control+Shift+Space']
    await listen('press')
    expect(view.key).toBeNull()
  })

  it('says why it cannot hear, and that the microphone has gone', async () => {
    s.opens = 'NotFoundError'
    expect(await listen('free')).toBe(VOICE_TEXT.noMicrophone)
    s.opens = ''
    expect(await listen('free')).toBeNull()
    sound(1, 'begins')
    page().hears(null, 'deaf')
    expect(doings()).toEqual(['talk', 'finish', 'deaf'])
    expect(view.hears).toBe(false)
  })

  it('its page may use the microphone and nothing else, and everything is gone at the end', async () => {
    await listen('free')
    expect([page().allows('media', { mediaType: 'audio' }), page().allows('media', { mediaType: 'video' }), page().allows('geolocation', {})]).toEqual([true, false, false])
    ear.close()
    expect(page().destroyed).toBe(true)
    expect(s.shortcuts.size).toBe(0)
    sound(1, 'begins')
    expect(log).toEqual([])
    await ear.play(new Uint8Array(4))
    expect(s.pages).toHaveLength(1)
  })

  it('a page that breaks down is as if the microphone had gone, and the next try makes a new one', async () => {
    await listen('free')
    page().gone()
    expect(log).toEqual(['deaf'])
    expect(await listen('free')).toBeNull()
    expect(s.pages).toHaveLength(2)
  })
})
