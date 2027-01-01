import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises, VOICE_LIMITS, VOICE_TEXT } from '@shared/voice'
import { startGemini, type StandInGemini, type StandInOptions, type Step } from '../testing/gemini-live'
import { GeminiLive, type GeminiLiveDeps, type LiveCall, type Resting } from './live'

const KEY = 'AIza-stand-in/key+1'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** One piece of 40 ms that can be told from the others. */
const piece = (n: number) => new Uint8Array(1280).fill(n)
const voice = (...pieces: Uint8Array[]) => Buffer.concat(pieces)

let gemini: StandInGemini
let live: GeminiLive
let calls: LiveCall[]
let log: string[]
let words: string[]
/** How long the pieces of its voice were that it passed on. */
let heard: number[]
let troubles: { text: string; ends: boolean }[]
let printed: unknown[]

async function start(o: Partial<StandInOptions> = {}, deps: Partial<Omit<GeminiLiveDeps, 'on'>> = {}): Promise<void> {
  gemini = await startGemini({ key: KEY, ...o })
  calls = []
  log = []
  troubles = []
  words = []
  heard = []
  printed = []
  for (const how of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, how).mockImplementation((...all) => void printed.push(...all))
  live = new GeminiLive({
    key: async () => KEY,
    url: gemini.url,
    on: {
      onSteps: (c) => (calls.push(c), log.push(`press ${c.steps.map((s) => (s.do === 'press' ? s.name : JSON.stringify(s))).join(', ')}`)),
      onHeard: (text) => log.push(`heard ${text}`),
      onSpeaks: () => log.push('speaks'),
      onSound: (piece) => heard.push(piece.byteLength),
      onDone: (said) => (words.push(said), log.push('done')),
      onTrouble: (t) => (troubles.push(t), log.push(`trouble ${t.text}`))
    },
    ...deps
  })
}

afterEach(async () => {
  live.close()
  await gemini.stop()
  vi.restoreAllMocks()
})

const times = (what: string) => log.filter((l) => l === what).length
/** Waits until it is so. */
async function until(ok: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error(`Waited in vain. So far: ${log.join(' | ')}`)
    await sleep(5)
  }
}
const logged = async (what: string, n = 1) => (await until(() => times(what) >= n), expect(times(what)).toBe(n))
const opened = (n: number) => until(() => gemini.conversations.length === n)
const ready = async (n = 1) => (await opened(n), await sleep(30))
/** A whole command that ends well. */
async function command(text: string, names: string[]): Promise<void> {
  const [presses, ends] = [calls.length, times('done')]
  live.write(text, names)
  await until(() => calls.length === presses + 1)
  live.answer(calls.at(-1)?.id ?? '', (screen) => `Clicked.\n${screen}`, names)
  await logged('done', ends + 1)
}
const settings: Partial<StandInOptions> = { steps: () => [{ click: ['Settings'] }] }

describe('opening', () => {
  it('sends the settings of the test, and nothing of the screen', async () => {
    await start()
    live.open()
    live.open()
    await ready()
    const [c] = gemini.conversations
    expect(gemini.knocks).toBe(1)
    expect(c?.got.length).toBe(1)
    expect(c?.setup).toMatchObject({
      model: 'models/gemini-live-1',
      generationConfig: { responseModalities: ['AUDIO'] },
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
      contextWindowCompression: { slidingWindow: {} },
      tools: [{ functionDeclarations: ['click', 'write', 'scroll', 'press_keys', 'stop', 'answer_question'].map((name) => ({ name, behavior: 'BLOCKING' })) }]
    })
    expect(c?.got[0]).not.toContain('On the screen, one on each line')
    expect(log).toEqual([])
  })

  it('there are two languages, in what it is told and in what Google writes down', async () => {
    for (const part of ['hands', 'window', 'computer', 'phone', 'talks'] as const) {
      await start({}, { part })
      live.open()
      await ready()
      const { setup } = gemini.conversations[0] ?? {}
      expect(setup).toMatchObject({ inputAudioTranscription: { languageCodes: ['he-IL', 'en-US'] } })
      expect(JSON.stringify(setup)).toMatch(/UNMISTAKABLY IN HEBREW OR ENGLISH/)
      if (part === 'talks') break
      live.close()
      await gemini.stop()
    }
  })

  it('it can look something up on the web only when it is told of that', async () => {
    const setups: Record<string, string> = {}
    for (const [name, deps] of Object.entries({ phone: { part: 'phone', web: () => true }, computer: { part: 'computer', web: () => true }, off: { part: 'phone', web: () => false } } as const)) {
      await start({ steps: () => [{ call: 'search_web', args: { question: 'museum hours', page: '' } }] }, deps)
      live.open()
      await ready()
      setups[name] = JSON.stringify(gemini.conversations[0]?.setup)
      if (name === 'computer') {
        live.write('When does it open', [])
        await until(() => calls.length === 1)
        expect(calls[0]?.steps).toEqual([{ do: 'look', question: 'museum hours' }])
      }
      live.close()
      await gemini.stop()
    }
    await start()
    for (const s of [setups['phone'], setups['computer']]) expect(s).toMatch(/call search_web.*Never open a browser.*"name":"search_web"/)
    expect(setups['computer']).toContain('Only what takes many pages')
    expect(setups['computer']).not.toContain('is for hand_over.\'')
    expect(setups['off']).not.toContain('search_web')
  })

  it('whoever holds a button always gets an answer, and in free talk it may have been somebody else', async () => {
    const told = async (deps: Partial<Omit<GeminiLiveDeps, 'on'>>) => {
      await start({}, deps)
      live.open()
      await ready()
      return JSON.stringify(gemini.conversations[0]?.setup)
    }
    const [free, held] = [/say nothing at all/, /never leave it without an answer/]
    const phone = await told({ part: 'phone' })
    expect(phone).toMatch(held)
    expect(phone).not.toMatch(free)
    live.close()
    await gemini.stop()
    const computer = await told({ part: 'computer' })
    expect(computer).toMatch(free)
    expect(computer).not.toMatch(held)
    live.close()
    await gemini.stop()
    const remote = await told({ part: 'computer', held: () => true })
    expect(remote).toMatch(held)
    expect(remote).not.toMatch(free)
  })
})

describe('a question that waits', () => {
  it('the answer is passed on, and afterwards it is asked about the request, also when that was forgotten', async () => {
    await start({ steps: (_q, n) => (n === 1 ? [{ call: 'answer_question', args: { answer: 'yes' } }] : [{ click: ['Back'] }]) })
    live.talk([], '[A question waits.]')
    live.finish()
    await until(() => calls.length === 1)
    expect(calls[0]?.steps).toEqual([{ do: 'answer', text: 'yes' }])
    live.ask((screen) => `Go on.\n${screen}`, ['Back'])
    await until(() => calls.length === 2)
    live.forget()
    live.ask((screen) => `And on.\n${screen}`, ['Back'])
    await until(() => calls.length === 3)
    expect(gemini.conversations.flatMap((c) => c.questions).at(-1)?.text).toContain('And on.')
  })
})

describe('passing a big request on', () => {
  it('is only spoken of when there is somebody to take it', async () => {
    await start({ steps: () => [{ call: 'hand_over', args: { request: 'Sort these by how much I like them', why: 'it has to look' } }] }, { part: 'hands and help' })
    live.write('sort these by how much I like them', ['Search'])
    await until(() => calls.length === 1)
    expect(calls[0]?.steps).toEqual([{ do: 'hand', text: 'Sort these by how much I like them' }])
    const setup = JSON.stringify(gemini.conversations[0]?.setup)
    expect(setup).toContain('"name":"hand_over"')
    expect(setup).toContain('call hand_over')
    live.close()
    await gemini.stop()
    await start()
    live.open()
    await ready()
    expect(JSON.stringify(gemini.conversations[0]?.setup)).not.toMatch(/hand_over|HAND/)
  })
})

describe('the whole computer, with an assistant beside it', () => {
  const setupOf = () => JSON.stringify(gemini.conversations[0]?.setup)
  const names = () => [...setupOf().matchAll(/"name":"(\w+)"/g)].map((m) => m[1])

  it('it can open things, press the keys for whatever plays, and give what is big away', async () => {
    await start({ steps: () => [{ calls: [{ name: 'open', args: { program: ' Spotify ' } }, { name: 'open', args: { program: 'Word', other: true } }, { name: 'open', args: { site: 'youtube.com' } }, { name: 'open', args: {} }, { name: 'press_keys', args: { keys: 'volumedown', times: 5 } }, { name: 'press_keys', args: { keys: 'mute', times: 'x' } }, { name: 'press_keys', args: { keys: 'volumeup', times: 5000 } }] }] }, { part: 'computer' })
    live.write('some jazz', { front: 'chrome', names: ['Search'] }, '[The assistant is working on this: “the hotel”.]')
    await until(() => calls.length === 7)
    expect(calls.map((c) => c.steps)).toEqual([[{ do: 'open', program: 'Spotify' }], [{ do: 'open', program: 'Word', other: true }], [{ do: 'open', site: 'youtube.com' }], [], [{ do: 'keys', keys: 'volumedown', times: 5 }], [{ do: 'keys', keys: 'mute' }], [{ do: 'keys', keys: 'volumeup', times: 50 }]])
    expect(names()).toEqual(['click', 'open', 'window', 'write', 'scroll', 'press_keys', 'device', 'hand_over', 'tell_assistant', 'stop', 'answer_question'])
    expect(setupOf()).toMatch(/also when it takes ten steps/)
    expect(setupOf()).not.toMatch(/"OPEN"|HAND |undefined/)
    const asked = gemini.conversations[0]?.questions[0]?.text ?? ''
    expect(asked).toContain('In front: chrome')
    expect(asked).toContain('the hotel')
    expect(asked).toMatch(/“some jazz”$/)
  })

  it('one window is minimized by the name of its program, or the one in front', async () => {
    await start({ steps: () => [{ calls: [{ name: 'window', args: { how: 'minimize', program: ' Word ' } }, { name: 'window', args: { how: 'maximize', program: '' } }] }] }, { part: 'computer' })
    live.write('put Word away', ['Search'])
    await until(() => calls.length === 2)
    expect(calls.map((c) => c.steps)).toEqual([[{ do: 'window', how: 'minimize', program: 'Word' }], [{ do: 'window', how: 'maximize' }]])
  })

  it('with one window it knows of no other, and opens nothing', async () => {
    await start({}, { part: 'window' })
    live.write('some jazz', ['Search'])
    await until(() => gemini.conversations[0]?.questions.length === 1)
    expect(names()).toEqual(['click', 'write', 'scroll', 'press_keys', 'hand_over', 'tell_assistant', 'stop', 'answer_question'])
    expect(setupOf()).not.toMatch(/open opens|playpause|the mouse and the keyboard of a person/)
    expect(setupOf()).toMatch(/You control one window/)
    expect(setupOf()).toMatch(/call hand_over/)
  })
})

describe('what Gemini can ask for', () => {
  it('comes as steps, each answered under the name of its function, and its own words come at the end', async () => {
    await start({
      steps: () => [
        { call: 'write', args: { field: 'Search', text: 'jazz', enter: true } },
        { calls: [{ name: 'scroll', args: { direction: 'down', over: 'Blue Train' } }, { name: 'press_keys', args: { keys: 'escape' } }] },
        { click: ['Play'] },
        { talk: 0, say: 'Blue Train is on, by John Coltrane.' }
      ]
    })
    live.write('play some jazz', ['Search (text field)'])
    const told = async (n: number) => {
      await until(() => calls.length === n)
      return calls.at(-1)
    }
    const first = await told(1)
    expect(first?.steps).toEqual([{ do: 'write', field: 'Search', text: 'jazz', enter: true, replace: false }])
    live.answer(first?.id ?? '', (screen) => screen, ['Blue Train'])
    await told(3)
    expect(calls.slice(1).map((c) => c.steps)).toEqual([[{ do: 'scroll', down: true, over: 'Blue Train' }], [{ do: 'keys', keys: 'escape' }]])
    for (const c of calls.slice(1)) live.answer(c.id, (screen) => screen, ['Blue Train', 'Play'])
    const last = await told(4)
    expect(last?.steps).toEqual([{ do: 'press', name: 'Play' }])
    live.answer(last?.id ?? '', (screen) => screen, ['Pause'])
    await logged('done')
    expect(words).toEqual(['Blue Train is on, by John Coltrane.'])
    // The stand-in ends the line when an answer has a wrong name or number.
    expect(gemini.conversations[0]?.closed).toBeNull()
  })

  it('is nothing when it makes no sense', async () => {
    await start({ steps: () => [{ call: 'format_disk', args: {} }] })
    live.write('hello', ['Search'])
    await until(() => calls.length === 1)
    expect(calls[0]?.steps).toEqual([])
  })
})

describe('a written command', () => {
  it('goes out with the names in one message, and comes back as buttons to press', async () => {
    await start({ steps: () => [{ click: ['Settings', 'turn on Bluetooth'] }] })
    live.open()
    await ready()
    live.write('  turn on bluetooth ', ['Settings', 'More #1', 'More #2'])
    await logged('press Settings, turn on Bluetooth')
    live.answer(calls[0]?.id ?? '', (screen) => `Clicked: Settings.\n${screen}`, ['Back', 'Bluetooth (switch, on)'])
    await logged('done')
    const [c] = gemini.conversations
    expect(c?.questions).toEqual([{ text: 'On the screen, one on each line:\nSettings\nMore #1\nMore #2\n\nThe person asks: “turn on bluetooth”', sound: Buffer.alloc(0), told: [] }])
    expect(c?.results.map((r) => r.text)).toEqual(['Clicked: Settings.\nOn the screen, one on each line:\nBack\nBluetooth (switch, on)'])
    expect(log).toEqual(['press Settings, turn on Bluetooth', 'speaks', 'done'])
  })
  it('opens the line by itself, and does not repeat names that are still the same', async () => {
    await start(settings)
    await command('one', ['Settings'])
    await command('two', ['Settings'])
    live.write('three', [])
    await logged('press Settings', 3)
    expect(gemini.conversations[0]?.results[0]?.text).toBe('Clicked.\nThe screen is the same as before.')
    expect(gemini.conversations[0]?.questions.map((q) => q.text?.split('\n').slice(0, 2))).toEqual([
      ['On the screen, one on each line:', 'Settings'],
      ['The screen is the same as before.', ''],
      ['There is nothing to click on the screen.', '']
    ])
  })
  it('can be asked about once more, in the same conversation', async () => {
    await start({ steps: (_q, n) => (n === 1 ? [{ click: ['Nowhere'] }, { talk: 500 }] : [{ click: ['Mail'] }]) })
    live.write('open my mail', ['Mail'])
    await logged('press Nowhere')
    live.answer(calls[0]?.id ?? '', () => 'There is no button “Nowhere”.', ['Mail'])
    await logged('speaks')
    live.ask((screen) => `Not finished.\n${screen}`, ['Mail'])
    await logged('press Mail')
    expect(gemini.conversations.length).toBe(1)
    expect(gemini.conversations[0]?.questions[1]?.text).toBe('Not finished.\nThe screen is the same as before.')
    // The end of what it was saying is not the end of this.
    expect(times('done')).toBe(0)
  })
  it('is cut at the longest that is allowed', async () => {
    await start({}, { limits: { maxWritten: 5 } })
    live.write('open the settings', [])
    await logged('done')
    expect(gemini.conversations[0]?.questions[0]?.text).toMatch(/“open ”$/)
  })
})

describe('a spoken command', () => {
  it('tells the names first, then the voice, and says what was heard so far', async () => {
    await start(settings)
    live.open()
    await ready()
    live.talk(['Settings', 'Mail'])
    for (const n of [1, 2, 3]) live.sound(piece(n))
    live.finish()
    await logged('press Settings')
    const [c] = gemini.conversations
    expect(c?.questions).toMatchObject([{ text: null, sound: voice(piece(1), piece(2), piece(3)), told: ['On the screen, one on each line:\nSettings\nMail'] }])
    expect(c?.got.slice(1).map((m) => Object.keys((JSON.parse(m) as { realtimeInput?: object }).realtimeInput ?? { names: 0 })[0])).toEqual(['names', 'activityStart', 'audio', 'audio', 'audio', 'activityEnd'])
    expect(log).toEqual(['heard Open the', 'heard Open the settings.', 'press Settings'])
  })
  it('sends no sound before it begins or after it ends, and at most as much as is allowed', async () => {
    await start(settings, { limits: { maxTalkMs: 80 } })
    live.open()
    await ready()
    live.sound(piece(9))
    live.talk([])
    for (const n of [1, 2, 3]) live.sound(piece(n))
    live.finish()
    live.sound(piece(9))
    await logged('press Settings')
    await sleep(30)
    expect(gemini.conversations[0]?.questions[0]?.sound).toEqual(voice(piece(1), piece(2)))
    expect(troubles).toEqual([])
  })
})

describe('they have probably finished', () => {
  const openSettings = { steps: () => [{ click: ['Settings'] }, { talk: 10, say: 'It is open now.', sound: 100 }] } satisfies Partial<StandInOptions>
  const begins = async (o: Partial<StandInOptions> = openSettings) => {
    await start(o)
    live.open()
    await ready()
    live.talk(['Settings'])
    for (const n of [1, 2]) live.sound(piece(n))
  }

  it('it is asked at once, and what it answers is told only when that is sure', async () => {
    await begins()
    live.pause()
    live.sound(piece(3))
    await logged('heard Open the settings.')
    await sleep(80)
    // The answer is there, and nothing may be pressed yet.
    expect(calls).toEqual([])
    live.finish()
    expect(calls.map((c) => c.steps)).toEqual([[{ do: 'press', name: 'Settings' }]])
    live.answer(calls[0]?.id ?? '', () => 'Clicked.', [])
    await logged('done')
    expect(words).toEqual(['It is open now.'])
    expect(gemini.conversations.flatMap((c) => c.questions).map((q) => q.sound)).toEqual([voice(piece(1), piece(2))])
  })

  it('it is told at once when the answer comes after they have finished', async () => {
    await begins({ steps: () => [{ click: ['Settings'], after: 150 }] })
    live.pause()
    await sleep(30)
    live.finish()
    expect(calls).toEqual([])
    await logged('press Settings')
  })

  it('when they go on, the first answer is dropped, and it hears all of it from the beginning', async () => {
    let n = 0
    await begins({ steps: () => (++n === 1 ? [{ click: ['Wrong'] }] : [{ click: ['Settings'] }]), hears: (_v, i) => (i === 1 ? 'Open the' : 'Open the settings.') })
    live.pause()
    live.sound(piece(3))
    await sleep(80)
    live.resume()
    live.sound(piece(4))
    live.finish()
    await logged('press Settings')
    await sleep(80)
    expect(calls.map((c) => c.steps)).toEqual([[{ do: 'press', name: 'Settings' }]])
    const last = gemini.conversations.flatMap((c) => c.questions).at(-1)
    expect(last?.sound).toEqual(voice(piece(1), piece(2), piece(3), piece(4)))
    expect(last?.told.join('\n')).toContain('They had not finished yet')
    expect(troubles).toEqual([])
  })

  it('also when only words came, or nothing: none of it is told before', async () => {
    await begins({ steps: () => [{ talk: 5, say: 'It is noon.', sound: 100 }] })
    live.pause()
    await sleep(120)
    expect([words, heard, times('speaks')]).toEqual([[], [], 0])
    live.finish()
    expect(words).toEqual(['It is noon.'])
    expect(heard).toEqual([4800])
  })

  it('does nothing when nobody talks', async () => {
    await start(settings)
    live.open()
    await ready()
    live.pause()
    live.resume()
    await sleep(30)
    expect(gemini.conversations[0]?.questions).toEqual([])
    expect(troubles).toEqual([])
  })
})

describe('its own voice', () => {
  it('is passed on when it has something to say, all of it, whichever comes first', async () => {
    await start({ steps: () => [{ talk: 40, say: 'It is in the second drawer.', sound: 300 }] })
    live.write('where is it', [])
    await logged('done')
    expect(heard).toEqual([4800, 4800, 4800])
  })
  it('is left out when that is only “Done”', async () => {
    await start({ steps: () => [{ talk: 10, say: 'All done.', sound: 300 }] })
    live.write('open it', [])
    await logged('done')
    expect(heard).toEqual([])
    expect(words).toEqual(['All done.'])
  })
  it('stops with the next command', async () => {
    await start({ steps: (_q, n) => (n === 1 ? [{ talk: 5_000, say: 'A long story.', sound: 200 }] : ['nothing']) })
    live.write('one', [])
    await logged('speaks')
    live.talk([])
    live.finish()
    await logged('done')
    expect(heard).toEqual([])
    expect(words).toEqual([''])
  })
})

describe('the one who talks while an assistant works', () => {
  it('can start, tell and stop, and knows nothing of clicking', async () => {
    await start({ steps: () => [{ call: 'start_task', args: { task: 'Tidy the desktop' } }, { call: 'tell_assistant', args: { message: 'only the pictures' } }, { call: 'stop_task', args: {} }, { talk: 0, say: 'On it.' }] }, { part: 'talks' })
    live.write('tidy up', '[Nothing is being done now.]')
    for (const n of [1, 2, 3]) {
      await until(() => calls.length === n)
      live.answer(calls[n - 1]?.id ?? '', () => 'Good.', '')
    }
    await logged('done')
    expect(calls.flatMap((c) => c.steps)).toEqual([{ do: 'task', text: 'Tidy the desktop' }, { do: 'tell', text: 'only the pictures' }, { do: 'halt' }])
    const [c] = gemini.conversations
    expect(c?.questions[0]?.text).toBe('[Nothing is being done now.]\n\nThe person asks: “tidy up”')
    expect(c?.setup).toMatchObject({ tools: [{ functionDeclarations: ['start_task', 'tell_assistant', 'stop_task', 'answer_question'].map((name) => ({ name, behavior: 'BLOCKING' })) }] })
    expect(JSON.stringify(c?.setup)).not.toMatch(/HEARS|press_keys/)
  })
  it('is told how the work goes before the voice, only when that has changed', async () => {
    await start({}, { part: 'talks' })
    for (const [n, status] of ['[Working.]', '[Working.]', '[Finished.]'].entries()) {
      live.talk(status)
      live.sound(piece(n))
      live.finish()
      await logged('done', n + 1)
    }
    expect(gemini.conversations[0]?.questions.map((q) => q.told)).toEqual([['[Working.]'], [], ['[Finished.]']])
  })
  it('a conversation that begins in the middle is told what was said before, and the first one of a command what else it has to know', async () => {
    await start({ steps: () => ['nothing'] }, { recap: () => '[Before: hello.]' })
    live.talk(['Search'], 'You were busy with this.')
    live.finish()
    await logged('done')
    live.talk(['Search'])
    live.finish()
    await logged('done', 2)
    expect(gemini.conversations[0]?.questions.map((q) => q.told)).toEqual([['[Before: hello.]\nYou were busy with this.\nOn the screen, one on each line:\nSearch'], []])
  })
  it('says what it is told to say', async () => {
    await start({ steps: () => [{ talk: 0, say: 'It is finished.', sound: 100 }] }, { part: 'talks' })
    live.tell('[Tell the person: it is finished.]')
    await logged('done')
    expect(gemini.conversations[0]?.questions[0]?.text).toBe('[Tell the person: it is finished.]')
    expect(heard).toEqual([4800])
  })
})

describe('a line on which nobody says anything', () => {
  it('is kept open, and the next command goes to the same conversation', async () => {
    expect(VOICE_LIMITS.quietMs).toBeLessThan(120_000)
    await start({ ...settings, idleMs: 200 }, { limits: { quietMs: 60 } })
    await command('one', ['Settings'])
    await sleep(600)
    expect(gemini.conversations[0]?.closed).toBeNull()
    await command('two', ['Settings'])
    expect(gemini.knocks).toBe(1)
    const [first, second] = gemini.conversations[0]?.questions ?? []
    expect(first?.told).toEqual([])
    expect(new Set(second?.told)).toEqual(new Set(['[Still here.]']))
    expect(log).toEqual(['press Settings', 'speaks', 'done', 'press Settings', 'speaks', 'done'])
  })
  it('also before anything was asked', async () => {
    await start({ ...settings, idleMs: 200 }, { limits: { quietMs: 60 } })
    live.open()
    await sleep(500)
    live.talk(['Settings'])
    live.sound(piece(1))
    live.finish()
    await logged('press Settings')
    expect(gemini.knocks).toBe(1)
  })
  it('hears nothing of that while it answers, while buttons are pressed, or while the person talks', async () => {
    await start({ steps: () => [{ click: ['Settings'] }, { talk: 250, say: 'It is open now.' }] }, { limits: { quietMs: 40 } })
    const still = () => gemini.conversations[0]?.got.filter((m) => m.includes('Still here')).length
    // Counted in the moment it is done: 40 ms later it may say it again, and a busy computer looks later than that.
    let whenDone: number | undefined
    const written = log
    written.push = (...lines) => {
      if (lines[0] === 'done') whenDone = still()
      return Array.prototype.push.apply(written, lines)
    }
    live.talk(['Settings'])
    await ready()
    await sleep(150)
    live.finish()
    await logged('press Settings')
    await sleep(150)
    live.answer(calls[0]?.id ?? '', () => 'Clicked.', [])
    await logged('done')
    expect(whenDone).toBe(0)
    expect(words).toEqual(['It is open now.'])
    await until(() => (still() ?? 0) > 0)
  })
  it('is left alone after the end', async () => {
    await start({}, { limits: { quietMs: 40 } })
    live.open()
    await ready()
    live.close()
    const got = gemini.conversations[0]?.got.length
    await sleep(150)
    expect(gemini.conversations[0]?.got.length).toBe(got)
  })
})

describe('when a model is used up', () => {
  const quota = { code: 1011, reason: 'You exceeded your current quota, please check your plan' }
  const FIRST = 'gemini-live-1'
  const SECOND = 'gemini-4-live'
  const models = () => gemini.conversations.map((c) => String(c.setup['model']).slice('models/'.length))
  /** Refuses these models. */
  const without = (...gone: string[]): Partial<StandInOptions> => ({ ...settings, refuses: (_n, model) => (model && gone.includes(model) ? quota : undefined) })

  it('at the start, the other one gets all that was said, and nobody notices', async () => {
    await start(without(FIRST))
    live.talk(['Settings'])
    for (const n of [1, 2, 3]) live.sound(piece(n))
    live.finish()
    await logged('press Settings')
    expect(models()).toEqual([SECOND])
    expect(gemini.conversations[0]?.questions[0]).toMatchObject({ sound: voice(piece(1), piece(2), piece(3)), told: [expect.stringContaining('Settings')] })
    expect(troubles).toEqual([])
    expect(live.moved).toBe(true)
  })
  it('while the line is opened ahead of time, the other one is ready before the first word', async () => {
    await start(without(FIRST))
    live.open()
    await ready()
    expect(models()).toEqual([SECOND])
    await command('one', ['Settings'])
    expect(gemini.knocks).toBe(2)
  })
  it('in the middle of a command, the other one gets it with what was said before', async () => {
    await start({ steps: (_q, n) => (n === 1 ? ['silent'] : [{ click: ['Settings'] }]) }, { recap: () => '[Before: hello.]' })
    live.write('open the settings', ['Settings'])
    await until(() => gemini.conversations[0]?.questions.length === 1)
    gemini.conversations[0]?.drop(quota.code, quota.reason)
    await logged('press Settings')
    expect(models()).toEqual([FIRST, SECOND])
    expect(gemini.conversations[1]?.questions[0]?.text).toBe('[Before: hello.]\nOn the screen, one on each line:\nSettings\n\nThe person asks: “open the settings”')
    expect(troubles).toEqual([])
  })
  it('in the middle of a sentence, nothing of it is lost', async () => {
    await start(settings)
    live.open()
    await ready()
    live.talk(['Settings'])
    live.sound(piece(1))
    await sleep(20)
    gemini.conversations[0]?.drop(quota.code, quota.reason)
    await sleep(20)
    live.sound(piece(2))
    live.finish()
    await logged('press Settings')
    expect(models()).toEqual([FIRST, SECOND])
    expect(gemini.conversations[1]?.questions[0]?.sound).toEqual(voice(piece(1), piece(2)))
  })
  it('between two commands nothing is opened, and the next one goes to the other', async () => {
    await start(settings)
    await command('one', ['Settings'])
    gemini.conversations[0]?.drop(quota.code, quota.reason)
    await sleep(50)
    expect(gemini.knocks).toBe(1)
    await command('two', ['Settings'])
    expect(models()).toEqual([FIRST, SECOND])
  })
  it('a conversation that was only open for too long goes on with the same model', async () => {
    await start({ steps: (_q, n) => (n === 1 ? ['silent'] : [{ click: ['Settings'] }]) })
    live.write('one', ['Settings'])
    await until(() => gemini.conversations[0]?.questions.length === 1)
    gemini.conversations[0]?.drop(1011, 'Deadline expired before operation could complete.')
    await logged('press Settings')
    expect(models()).toEqual([FIRST, FIRST])
    expect(live.moved).toBe(false)
  })
  it.each([
    ['both are used up', without(FIRST, SECOND)],
    ['the other one is not offered here', { refuses: (_n: number, model?: string) => (model === FIRST ? quota : model ? { code: 1008, reason: 'not found' } : undefined) }],
    ['what was paid is used up', { refuses: () => ({ status: 402 }) }]
  ])('when %s it says so once, and starting again asks both again', async (_name, o) => {
    const resting: Resting = new Map()
    await start(o, { resting })
    live.write('one', ['Settings'])
    await logged(`trouble ${VOICE_TEXT.limitReached}`)
    await sleep(30)
    expect(troubles).toEqual([{ text: VOICE_TEXT.limitReached, ends: true }])
    expect(gemini.knocks).toBe(2)
    expect(resting.size).toBe(0)
  })
  it('the next line knows it too, and goes back to the first after a while', async () => {
    const resting: Resting = new Map()
    let used = true
    const refuses: StandInOptions['refuses'] = (_n, model) => (used && model === FIRST ? quota : undefined)
    await start({ ...settings, refuses }, { resting, limits: { restMs: 400 } })
    await command('one', ['Settings'])
    const again = () => (live.close(), (live = new GeminiLive((live as unknown as { deps: GeminiLiveDeps }).deps)))
    again()
    await command('two', ['Settings'])
    expect(models()).toEqual([SECOND, SECOND])
    expect(gemini.knocks).toBe(3)
    used = false
    await sleep(420)
    again()
    await command('three', ['Settings'])
    expect(models()).toEqual([SECOND, SECOND, FIRST])
  })
  it('a limit for a minute is over much sooner', async () => {
    const resting: Resting = new Map()
    await start(settings, { resting })
    await command('one', ['Settings'])
    gemini.conversations[0]?.drop(quota.code, quota.reason)
    await until(() => resting.size === 1)
    expect((resting.get(FIRST) ?? 0) - Date.now()).toBeLessThanOrEqual(VOICE_LIMITS.restShortMs)
    expect(VOICE_LIMITS.restShortMs).toBeLessThan(VOICE_LIMITS.restMs)
  })
  it('a long conversation goes back to the first one as soon as it can', async () => {
    let used = true
    await start({ ...settings, size: 0, grows: 700, refuses: (_n, model) => (used && model === FIRST ? quota : undefined) }, { limits: { renewTokens: 3000, restMs: 1 } })
    await command('one', ['Settings'])
    used = false
    for (const text of ['two', 'three']) await command(text, ['Settings'])
    await ready(2)
    await command('four', ['Settings'])
    expect(models()).toEqual([SECOND, FIRST])
    expect(gemini.conversations.map((c) => c.questions.length)).toEqual([3, 1])
  })
  it('a project that is blocked is said at once, also when it happens to the second one', async () => {
    await start({ refuses: (_n, model) => (model === FIRST ? quota : model ? { code: 1008, reason: 'Your project has been denied access.' } : undefined) })
    live.write('one', ['Settings'])
    await logged(`trouble ${VOICE_TEXT.blocked}`)
    expect(troubles).toEqual([{ text: VOICE_TEXT.blocked, ends: true }])
    expect(gemini.knocks).toBe(2)
  })
  it('a setup that the first one does not take is not called a wrong key', async () => {
    await start({ ...settings, refuses: (_n, model) => (model === FIRST ? { code: 1007, reason: 'Invalid value at setup' } : undefined) })
    await command('one', ['Settings'])
    expect(models()).toEqual([SECOND])
  })
  it('a model that does not take the list of languages goes on without it, and is not asked with it again', async () => {
    const unhinted = new Set<typeof FIRST | typeof SECOND>()
    await start({ ...settings, refuses: (n, model) => (model && n === 1 ? { code: 1007, reason: 'Unknown name "languageCodes" at setup.input_audio_transcription' } : undefined) }, { unhinted })
    await command('one', ['Settings'])
    expect(models()).toEqual([FIRST])
    expect(gemini.conversations[0]?.setup).toMatchObject({ inputAudioTranscription: {} })
    expect(JSON.stringify(gemini.conversations[0]?.setup)).not.toContain('languageCodes')
    expect([...unhinted]).toEqual([FIRST])
    expect(troubles).toEqual([])
  })
})

describe('when the line is closed', () => {
  it('after two quiet minutes nothing is opened, and the next command opens a new line without losing its first word', async () => {
    await start({ ...settings, idleMs: 300, opensAfter: (n) => (n === 1 ? 0 : 400) })
    live.open()
    await until(() => gemini.conversations[0]?.closed === 1008)
    await sleep(50)
    expect(gemini.knocks).toBe(1)
    expect(log).toEqual([])
    live.talk(['Settings'])
    for (const n of [1, 2, 3, 4]) {
      live.sound(piece(n))
      await sleep(20)
    }
    expect(gemini.conversations[1]?.got.length).toBe(1) // only its setup: the voice is still waiting here
    await until(() => (gemini.conversations[1]?.got.length ?? 0) > 1)
    live.sound(piece(5))
    live.finish()
    await logged('press Settings')
    expect(gemini.conversations[1]?.questions).toMatchObject([{ text: null, sound: voice(...[1, 2, 3, 4, 5].map(piece)), told: ['On the screen, one on each line:\nSettings'] }])
  })
  it('also when the person has already finished before the new line is there', async () => {
    await start({ ...settings, opensAfter: () => 100 })
    live.talk(['Settings'])
    live.sound(piece(1))
    live.finish()
    await logged('press Settings')
    expect(gemini.conversations[0]?.questions[0]?.sound).toEqual(voice(piece(1)))
  })
  it.each([1008, undefined])('in the middle of a sentence, all of it goes to a new one (code %s)', async (code) => {
    await start(settings)
    live.open()
    await ready()
    live.talk(['Settings'])
    live.sound(piece(1))
    await sleep(20)
    gemini.conversations[0]?.drop(code)
    await sleep(20)
    live.sound(piece(2))
    live.finish()
    await logged('press Settings')
    expect(gemini.conversations[1]?.questions[0]).toMatchObject({ sound: voice(piece(1), piece(2)), told: [expect.stringContaining('Settings')] })
    expect(troubles).toEqual([])
  })
  it('while Gemini is thinking, the command is given again, and what was heard begins again', async () => {
    await start({ steps: (_q, n) => (n === 1 ? ['silent'] : [{ click: ['Settings'] }]) })
    live.talk(['Settings'])
    live.sound(piece(1))
    live.finish()
    await logged('heard Open the settings.')
    gemini.conversations[0]?.drop()
    await logged('press Settings')
    expect(log).toEqual(['heard Open the', 'heard Open the settings.', 'heard Open the', 'heard Open the settings.', 'press Settings'])
  })
  it('twice for one command, it says so and the next command works', async () => {
    await start({ steps: (_q, n) => (n < 3 ? ['silent'] : [{ click: ['Settings'] }]) })
    live.write('one', ['Settings'])
    for (const n of [0, 1]) {
      await until(() => gemini.conversations[n]?.questions.length === 1)
      gemini.conversations[n]?.drop()
    }
    await logged(`trouble ${VOICE_TEXT.noAnswer}`)
    expect(troubles).toEqual([{ text: VOICE_TEXT.noAnswer, ends: false }])
    expect(gemini.knocks).toBe(2)
    await command('two', ['Settings'])
  })
  it('while buttons are being pressed, the command is done, and asking again goes to a new line with all the names', async () => {
    await start(settings)
    live.write('one', ['Settings'])
    await logged('press Settings')
    gemini.conversations[0]?.drop()
    await sleep(30)
    expect(times('done')).toBe(0)
    live.answer(calls[0]?.id ?? '', () => 'Clicked.', ['Back'])
    await logged('done')
    live.ask((screen) => `Not finished.\n${screen}`, ['Back'])
    await logged('press Settings', 2)
    expect(gemini.conversations[1]?.questions[0]?.text).toBe('Not finished.\nOn the screen, one on each line:\nBack')
  })
  it('while it talks, the command is simply done', async () => {
    await start({ steps: () => [{ talk: 5000 }] })
    live.write('one', [])
    await logged('speaks')
    gemini.conversations[0]?.drop(1008)
    await logged('done')
    expect(gemini.knocks).toBe(1)
  })
  it('soon, as Google says beforehand, the next command goes to a new one', async () => {
    await start(settings)
    await command('one', ['Settings'])
    gemini.conversations[0]?.say({ goAway: { timeLeft: '30s' } })
    await sleep(30)
    expect(gemini.knocks).toBe(1)
    await command('two', ['Settings'])
    expect(gemini.conversations.map((c) => c.questions.length)).toEqual([1, 1])
    await until(() => gemini.conversations[0]?.closed === 1000)
  })
})

describe('a conversation that has grown long', () => {
  // A request of one call is counted twice: 1,400, then 2,800, then 4,200.
  const long: Partial<StandInOptions> = { ...settings, size: 0, grows: 700 }
  const at = { limits: { renewTokens: 3000 } }
  it('lasts for about twenty requests, and three of the longest fit in a free minute', async () => {
    // What a fresh conversation held in the test of 24 Dec 2026, and what a request added to it.
    await start({ ...settings, size: 1250, grows: 450 })
    for (let n = 1; n <= 19; n++) await command(`request ${n}`, ['Settings'])
    expect(gemini.knocks).toBe(1)
    await command('one more', ['Settings'])
    await ready(2)
    expect(VOICE_LIMITS.renewTokens * 3).toBeLessThan(65_000)
  })
  it('above the limit is replaced in the background, and the next command goes to the fresh one', async () => {
    await start(long, at)
    await command('one', ['Settings'])
    await command('two', ['Settings'])
    expect(gemini.knocks).toBe(1)
    await command('three', ['Settings'])
    await ready(2)
    expect(gemini.conversations[1]?.got.length).toBe(1)
    // What belongs to the command that made it long stays where it was.
    live.ask(() => 'One check.', ['Settings'])
    await logged('press Settings', 4)
    expect(gemini.conversations.map((c) => c.questions.length)).toEqual([4, 0])
    live.answer(calls[3]?.id ?? '', () => 'Clicked.', ['Settings'])
    await logged('done', 4)
    await command('four', ['Settings'])
    expect(gemini.conversations.map((c) => c.questions.length)).toEqual([4, 1])
    expect(gemini.conversations[1]?.questions[0]?.text).toContain('On the screen, one on each line:\nSettings')
    await until(() => gemini.conversations[0]?.closed === 1000)
    expect(gemini.knocks).toBe(2)
  })
  it('is not taken for long because one request needed several answers', async () => {
    await start({ size: 500, grows: 100, steps: (_q, n) => (n === 1 ? ['A'] : ['A', 'B', 'C', 'D', 'E']).map((b) => ({ click: [b] })) }, at)
    await command('one', ['A'])
    live.write('two', ['A'])
    for (const n of [1, 2, 3, 4, 5]) {
      await until(() => calls.length === n + 1)
      live.answer(calls[n]?.id ?? '', () => 'Clicked.', ['A'])
    }
    await logged('done', 2)
    await sleep(30)
    expect(gemini.knocks).toBe(1) // counted twice, then six times: 1,200 and 4,200
  })
  it('is kept in a crowded window, where a fresh one would be just as large', async () => {
    await start({ ...settings, size: 2500, grows: 500 }, at)
    for (const text of ['one', 'two', 'three']) await command(text, ['Settings'])
    await sleep(30)
    expect(gemini.knocks).toBe(1) // 6,000, 7,000 and 8,000
    for (const text of ['four', 'five', 'six', 'seven', 'eight']) await command(text, ['Settings'])
    await opened(2) // 13,000 is more than twice the first
  })
  it('stays in use while there is no fresh one, and that is tried once for each command', async () => {
    await start({ ...long, refuses: (n) => (n === 1 ? undefined : { code: 1011, reason: 'quota' }) }, { limits: { ...at.limits, restMs: 0 } })
    for (const text of ['one', 'two', 'three', 'four', 'five']) await command(text, ['Settings'])
    await sleep(30)
    live.ask(() => 'One check.', ['Settings'])
    await logged('press Settings', 6)
    live.answer(calls[5]?.id ?? '', () => 'Clicked.', ['Settings'])
    await logged('done', 6)
    await sleep(30)
    expect(gemini.conversations[0]?.questions.length).toBe(6)
    expect(gemini.knocks).toBe(4)
    expect(troubles).toEqual([])
  })
  it('stays in use as long as it can when the first model gives no fresh one, and the other one comes after it', async () => {
    await start({ ...long, refuses: (n, model) => (n > 1 && model === 'gemini-live-1' ? { code: 1011, reason: 'quota' } : undefined) }, at)
    for (const text of ['one', 'two', 'three', 'four', 'five']) await command(text, ['Settings'])
    await sleep(30)
    expect(gemini.knocks).toBe(2)
    expect(gemini.conversations[0]?.questions.length).toBe(5)
    expect(live.moved).toBe(false)
    gemini.conversations[0]?.drop(1011, 'quota')
    await sleep(30)
    await command('six', ['Settings'])
    expect(gemini.conversations.map((c) => c.setup['model'])).toEqual(['models/gemini-live-1', 'models/gemini-4-live'])
    expect(troubles).toEqual([])
  })
  it('stays in use while the fresh one is still opening: nobody waits', async () => {
    await start({ ...long, opensAfter: (n) => (n === 1 ? 0 : 400) }, at)
    for (const text of ['one', 'two', 'three', 'four']) await command(text, ['Settings'])
    expect(gemini.conversations.map((c) => c.questions.length)).toEqual([4, 0])
    expect(gemini.knocks).toBe(2)
  })
  it('does not count what Google had read before', async () => {
    await start(settings)
    live.open()
    await ready()
    gemini.conversations[0]?.say({ usageMetadata: { promptTokenCount: 9000, cachedContentTokenCount: 8000, totalTokenCount: 9100 } })
    await until(() => live.used > 0)
    expect(live.used).toBe(1100)
  })
  it('ends voice control when too much was used in one go', async () => {
    await start(long, { limits: { maxTokens: 4000 } })
    await command('one', ['Settings'])
    live.write('two', ['Settings'])
    await logged('press Settings', 2)
    live.answer(calls[1]?.id ?? '', () => 'Clicked.', [])
    await logged(`trouble ${VOICE_TEXT.tokensUsed}`)
    expect(troubles).toEqual([{ text: VOICE_TEXT.tokensUsed, ends: true }])
  })
})

describe('what belongs to a command that is over', () => {
  it('is dropped when it crosses the new question on the way', async () => {
    await start({ steps: (_q, n) => [n === 1 ? { crossing: ['Delete'] } : { click: ['Settings'] }] })
    live.open()
    await ready()
    live.write('delete it', ['Delete'])
    await until(() => gemini.conversations[0]?.questions.length === 1)
    live.write('no, open the settings', ['Settings'])
    await logged('press Settings')
    await sleep(30)
    expect(log).toEqual(['press Settings'])
  })
  it('is dropped while the person is saying the next thing', async () => {
    await start({ steps: (_q, n) => [n === 1 ? { crossing: ['Delete'] } : { click: ['Settings'] }] })
    live.open()
    await ready()
    live.write('delete it', ['Delete'])
    await until(() => gemini.conversations[0]?.questions.length === 1)
    live.talk(['Settings'])
    live.sound(piece(1))
    await sleep(200)
    live.finish()
    await logged('press Settings')
    expect(log.filter((l) => !l.startsWith('heard'))).toEqual(['press Settings'])
    expect(gemini.conversations.length).toBe(1)
  })
  it('is answered for the model when nobody will press it any more', async () => {
    await start({ steps: (_q, n) => [{ click: [`Button ${n}`] }] })
    live.write('one', [])
    await logged('press Button 1')
    live.write('two', [])
    await logged('press Button 2')
    expect(gemini.conversations[0]?.results).toEqual([{ id: calls[0]?.id, text: 'That request is over. Nothing more was clicked.' }])
    // Too late: this answer is for a call that is over.
    live.answer(calls[0]?.id ?? '', () => 'Clicked.', [])
    await sleep(30)
    expect(gemini.conversations[0]?.results.length).toBe(1)
    expect(troubles).toEqual([])
  })
  it('is dropped after the person stopped it, and the line stays', async () => {
    await start(settings)
    live.open()
    await ready()
    live.write('one', ['Settings'])
    live.forget()
    await until(() => gemini.conversations[0]?.results.length === 1)
    await sleep(50)
    expect(log).toEqual([])
    await command('two', ['Settings'])
    expect(gemini.knocks).toBe(1)
  })
  it('half a sentence is not answered: the line is closed instead', async () => {
    await start(settings)
    live.open()
    await ready()
    live.talk(['Settings'])
    live.sound(piece(1))
    live.forget()
    await until(() => gemini.conversations[0]?.closed === 1000)
    expect(gemini.conversations[0]?.questions).toEqual([])
    await command('two', ['Settings'])
  })
  it('after closing, nothing more is told or opened', async () => {
    await start(settings)
    live.write('one', ['Settings'])
    await opened(1)
    live.close()
    live.open()
    live.write('two', [])
    live.talk([])
    live.sound(piece(1))
    live.finish()
    await sleep(60)
    expect(log).toEqual([])
    expect(gemini.knocks).toBe(1)
    await until(() => gemini.conversations[0]?.closed !== null)
  })
})

describe('trouble', () => {
  it.each<[string, Partial<StandInOptions>, Partial<Omit<GeminiLiveDeps, 'on'>>, string]>([
    ['a wrong key', { key: 'another' }, {}, VOICE_TEXT.keyRefused],
    ['no key', {}, { key: async () => null }, VOICE_TEXT.keyRefused],
    ['a key that cannot be read', {}, { key: () => Promise.reject(new Error(KEY)) }, VOICE_TEXT.keyRefused],
    ['a key that is refused at the door', { refuses: () => ({ status: 403 }) }, {}, VOICE_TEXT.keyRefused],
    ['a used up limit', { refuses: () => ({ code: 1011, reason: `quota of ${KEY}` }) }, {}, VOICE_TEXT.limitReached],
    ['a used up limit, told at the door', { refuses: () => ({ status: 429 }) }, {}, VOICE_TEXT.limitReached],
    // Google's own words for the first two (24 Dec 2026, a made-up key and none). The next two are from its help pages.
    ['a key that Google does not know', { refuses: () => ({ code: 1007, reason: 'API key not valid. Please pass a valid API key.' }) }, {}, VOICE_TEXT.keyRefused],
    ['a refusal without a reason that says more', { refuses: () => ({ code: 1008, reason: 'Permission denied on the service.' }) }, {}, VOICE_TEXT.blocked],
    ['a project that is blocked, as when a payment is missing', { refuses: () => ({ code: 1008, reason: 'Your project has been denied access. Please contact support.' }) }, {}, VOICE_TEXT.blocked],
    ['a key that was reported as leaked', { refuses: () => ({ code: 1008, reason: 'Your API key was reported as leaked. Please use another API key.' }) }, {}, VOICE_TEXT.keyRefused],
    ['a refusal without any reason', { refuses: () => ({ code: 1008, reason: '' }) }, {}, VOICE_TEXT.blocked],
    ['a country without it', { refuses: () => ({ code: 1007, reason: 'User location is not supported for the API use.' }) }, {}, VOICE_TEXT.notOffered]
  ])('with %s it ends, says why, and never names the key', async (_name, o, deps, text) => {
    await start(o, deps)
    live.write('open the settings', ['Settings'])
    await logged(`trouble ${text}`)
    expect(troubles).toEqual([{ text, ends: true }])
    live.write('again', [])
    await sleep(30)
    expect(log.length).toBe(1)
    const all = JSON.stringify([log, printed.map(String)])
    for (const secret of [KEY, encodeURIComponent(KEY), 'key=']) expect(all).not.toContain(secret)
  })
  it('without a connection it stays, and the next command tries again', async () => {
    let at = 'ws://127.0.0.1:9/' // nothing listens there
    await start(settings)
    const url = gemini.url
    live = new GeminiLive({ ...(live as unknown as { deps: GeminiLiveDeps }).deps, get url() { return at } })
    live.open()
    await logged(`trouble ${VOICE_TEXT.offline}`)
    live.write('one', [])
    await logged(`trouble ${VOICE_TEXT.offline}`, 2)
    expect(troubles.every((t) => !t.ends)).toBe(true)
    expect(JSON.stringify([log, printed.map(String)])).not.toContain('key=')
    at = url
    await command('two', ['Settings'])
  })
  it('a line that never gets ready is the same', async () => {
    await start({ opensAfter: () => 5000 }, { limits: { answerWithinMs: 80 } })
    live.open()
    await logged(`trouble ${VOICE_TEXT.offline}`)
    expect(troubles).toEqual([{ text: VOICE_TEXT.offline, ends: false }])
  })
  it('when no answer comes in time, another conversation is asked the same, once', async () => {
    await start({ steps: (_q, n) => (n === 1 ? ['silent'] : [{ click: ['Settings'] }]) }, { limits: { answerWithinMs: 150 } })
    live.open()
    await ready()
    live.talk(['Settings'])
    live.sound(piece(3))
    live.finish()
    await logged('press Settings')
    expect(troubles).toEqual([])
    expect(gemini.conversations.map((c) => c.questions.map((q) => q.sound.equals(voice(piece(3)))))).toEqual([[true], [true]])
  })
  it('it is not waited for again, and the next command gets a new line', async () => {
    await start({ steps: (_q, n) => (n < 3 ? ['silent'] : [{ click: ['Settings'] }]) }, { limits: { answerWithinMs: 150 } })
    live.open()
    await ready()
    live.write('one', ['Settings'])
    await logged(`trouble ${VOICE_TEXT.noAnswer}`)
    gemini.conversations[0]?.say({ toolCall: { functionCalls: [{ id: 'late', name: 'click', args: { buttons: ['Delete'] } }] } })
    await command('two', ['Settings'])
    expect(times('press Delete')).toBe(0)
    expect(gemini.conversations.map((c) => c.questions.length)).toEqual([1, 1, 1])
  })
  it('whoever knows that an answer is missing can have another conversation asked for it', async () => {
    await start({ steps: (_q, n) => (n === 1 ? [{ click: ['Mail'] }, 'silent'] : [{ talk: 10, say: 'Two are new.', along: true }]) }, { limits: { answerWithinMs: 150 } })
    const { on } = (live as unknown as { deps: GeminiLiveDeps }).deps
    on.onSilent = () => (live.ask(() => 'What you were told: two new ones. Answer now.', [], true), true)
    live.write('What is new in my mail?', [])
    await logged('press Mail')
    live.answer(calls[0]?.id ?? '', () => 'Two new ones.', [])
    await logged('done')
    expect(words).toEqual(['Two are new.'])
    expect(gemini.conversations.map((c) => c.questions.length)).toEqual([1, 1])
  })
  it('a model that says nothing after the pressing has simply finished', async () => {
    await start({ steps: () => [{ click: ['Settings'] }, 'silent'] }, { limits: { answerWithinMs: 150 } })
    live.write('one', ['Settings'])
    await logged('press Settings')
    await sleep(200) // pressing may take as long as it needs
    live.answer(calls[0]?.id ?? '', () => 'Clicked.', [])
    await logged('done')
    expect(troubles).toEqual([])
  })
  it('odd messages do no harm', async () => {
    await start({ steps: () => [{ click: 'Settings' }, { click: ['A', 7, null, 'B'] }] })
    live.open()
    await ready()
    for (const m of ['not JSON', 'null', '[]', '7', {}, { toolCall: {} }, { toolCall: { functionCalls: [{ name: 'click' }] } }, { usageMetadata: { promptTokenCount: 'many' } }, { serverContent: { modelTurn: {} } }]) gemini.conversations[0]?.say(m)
    live.write('one', [])
    await logged('press ')
    live.answer(calls[0]?.id ?? '', () => 'Nothing was named.', [])
    await logged('press A, B')
    expect(troubles).toEqual([])
  })
})

describe('the end of an answer', () => {
  it('is told as soon as all of it is here, and not when it would have been heard', async () => {
    await start({ steps: (_q, n) => (n === 1 ? [{ talk: 0, say: 'It was the second one.', holds: 700 }] : [{ click: ['Back'] }]) })
    const at = Date.now()
    live.write('Which one?', [])
    await logged('done')
    expect(Date.now() - at).toBeLessThan(500)
    expect(words).toEqual(['It was the second one.'])
    // What Google still sends of it ends nothing of the next one.
    live.forget()
    live.write('Go back', ['Back'])
    await until(() => calls.length === 1)
    await sleep(800)
    expect(times('done')).toBe(1)
  })

  it('and only once', async () => {
    await start({ steps: () => [{ talk: 0, say: 'It was the second one.', holds: 60 }] })
    live.write('Which one?', [])
    await logged('done')
    await sleep(200)
    expect(times('done')).toBe(1)
    live.write('And now?', [])
    await logged('done', 2)
  })
})

describe('another language than theirs', () => {
  const foreign: string[] = []
  const on = (o: object) => Object.assign((live as unknown as { deps: GeminiLiveDeps }).deps.on, { onForeign: (w: string) => foreign.push(w), ...o })
  afterEach(() => void foreign.splice(0))

  it('nobody hears it, and it says the same in theirs', async () => {
    await start({ steps: (_q, n) => [{ talk: 40, say: n === 2 ? 'הסוללה על 80 אחוז.' : 'Батарея заряжена на 80 процентов.', sound: 300, along: true }], hears: () => 'כמה סוללה יש' })
    on({})
    live.talk([])
    live.sound(piece(1))
    live.finish()
    await logged('done')
    expect(foreign).toEqual(['Батарея заряжена на 80 процентов.'])
    expect(words).toEqual(['הסוללה על 80 אחוז.'])
    expect(heard).toHaveLength(3)
    expect(gemini.conversations).toHaveLength(1)
    expect(gemini.conversations[0]?.questions[1]?.text).toMatch(/in a language that they do not speak/)
  })

  it('it is asked for that once, because a translation can be in any language', async () => {
    await start({ steps: () => [{ talk: 40, say: '¿Dónde está la estación de tren? No sé si hay una.', sound: 300, along: true }] })
    on({})
    live.write('Where is the station, in Spanish?', [])
    await logged('done')
    expect(foreign).toHaveLength(1)
    expect(words).toEqual(['¿Dónde está la estación de tren? No sé si hay una.'])
    expect(heard).toHaveLength(3)
    // With the next command it begins again.
    live.write('And now?', [])
    await logged('done', 2)
    expect(foreign).toHaveLength(2)
  })

  it('an English request is not answered in Hebrew, nor a Hebrew one in English', async () => {
    let asked = 'What is the battery now'
    await start({ steps: (_q, n) => [{ talk: 40, say: n === 2 ? 'It is at 80 percent.' : n === 4 ? 'הסוללה על 80 אחוז.' : n === 1 ? 'הסוללה על 80 אחוז.' : 'The battery is at 80 percent.', sound: 300, along: true }], hears: () => asked })
    on({})
    const talk = async (times: number) => {
      live.talk([])
      live.sound(piece(1))
      live.finish()
      await logged('done', times)
    }
    await talk(1)
    expect(words).toEqual(['It is at 80 percent.'])
    expect(heard).toHaveLength(3)
    expect(gemini.conversations[0]?.questions[1]?.text).toMatch(/They spoke English/)
    asked = 'כמה סוללה נשארה'
    await talk(2)
    expect(words.at(-1)).toBe('הסוללה על 80 אחוז.')
    expect(heard).toHaveLength(6)
    expect(gemini.conversations[0]?.questions[3]?.text).toMatch(/They spoke Hebrew/)
    expect(foreign).toHaveLength(2)
  })

  it('it is told the language with what it reads, when that can lead it astray', async () => {
    await start({ steps: () => [{ click: ['Mail'] }, { talk: 10, say: 'Two are new.', sound: 100, along: true }], hears: () => 'Open my mail and sum it up' })
    on({ onSteps: (call: LiveCall) => live.answer(call.id, () => 'דואר נכנס · דנה · פגישה מחר', []) })
    live.talk([])
    live.sound(piece(1))
    live.finish()
    await logged('done')
    expect(gemini.conversations[0]?.results.at(-1)?.text).toMatch(/They spoke English: say everything to them in English/)
    live.write('Open my mail', [])
    await logged('done', 2)
    expect(foreign).toEqual([])
  })

  it('while they may still go on nothing is asked, and when the line is lost then, it is over', async () => {
    await start({ steps: (_q, n) => [{ talk: 20, say: n === 2 ? 'It is on.' : 'Он уже включён.', sound: 100, along: true }] })
    on({})
    live.talk([])
    live.sound(piece(1))
    live.pause()
    await sleep(250)
    expect(foreign).toEqual([])
    expect(gemini.conversations[0]?.questions).toHaveLength(1)
    live.finish()
    await logged('done')
    expect(words).toEqual(['It is on.'])
  })
})

describe('it says that it cannot', () => {
  it('nobody hears an answer that comes too early, but a question of its own they do', async () => {
    const said: string[] = []
    let early = true
    await start({ steps: (q) => [{ talk: 40, say: /Which/.test(q.text ?? '') ? 'Which account do you mean?' : /Read/.test(q.text ?? '') ? 'Three: from Dana, Noa and the bank.' : 'There is one, from Dana.', sound: 300, along: true }] })
    Object.assign((live as unknown as { deps: GeminiLiveDeps }).deps.on, { early: () => early, onGivesUp: (w: string) => (said.push(w), (early = false), live.ask(() => 'Read it all.', []), true) })
    live.write('Sum up my mail', [])
    await logged('done')
    expect(said).toEqual(['There is one, from Dana.'])
    expect(words).toEqual(['Three: from Dana, Noa and the bank.'])
    expect(heard).toHaveLength(3)
    early = true
    live.write('Which ones?', [])
    await logged('done', 2)
    expect(said).toHaveLength(1)
    expect(words.at(-1)).toBe('Which account do you mean?')
    expect(heard).toHaveLength(6)
  })

  it('nobody hears it when it is asked once more, and otherwise all of it', async () => {
    const said: string[] = []
    let again = true
    await start({ steps: (_q, n) => [{ talk: 40, say: n === 2 ? 'It was the second one.' : 'I can’t see that here.', sound: 300, along: true }] })
    Object.assign((live as unknown as { deps: GeminiLiveDeps }).deps.on, { onGivesUp: (w: string) => (said.push(w), again && live.ask(() => 'Read it.', []), again) })
    live.write('Which one?', [])
    await logged('done')
    expect(said).toEqual(['I can’t see that here.'])
    expect(words).toEqual(['It was the second one.'])
    expect(heard).toHaveLength(3)
    again = false
    live.write('And that?', [])
    await logged('done', 2)
    expect(words.at(-1)).toBe('I can’t see that here.')
    expect(heard).toHaveLength(6)
  })

  it('when it has not seen all there is, nobody hears either that there is none', async () => {
    const said: string[] = []
    let doubts = true
    await start({ steps: (_q, n) => [{ talk: 40, say: n === 2 ? 'Two, from Dana and Noa.' : 'You have no mail from today.', sound: 300, along: true }] })
    Object.assign((live as unknown as { deps: GeminiLiveDeps }).deps.on, { doubts: () => doubts, onGivesUp: (w: string) => (said.push(w), doubts && live.ask(() => 'Look again.', []), doubts) })
    live.write('Any mail?', [])
    await logged('done')
    expect(said).toEqual(['You have no mail from today.'])
    expect(words).toEqual(['Two, from Dana and Noa.'])
    expect(heard).toHaveLength(3)
    // It has seen it all, so a no is a no.
    doubts = false
    live.write('And that?', [])
    await logged('done', 2)
    expect(said).toHaveLength(1)
    expect(words.at(-1)).toBe('You have no mail from today.')
    expect(heard).toHaveLength(6)
  })

  it('reads on to the end only when every row is needed', async () => {
    await start({ steps: () => [{ call: 'read', args: { all: true } }] }, { part: 'phone' })
    live.write('Which was the fastest?', [])
    await until(() => calls.length > 0)
    expect(calls.at(-1)?.steps).toEqual([{ do: 'read', all: true }])
  })

  it('a phone has the tools to look things up, and the computer passes on what it cannot do', async () => {
    for (const part of ['phone', 'computer'] as const) {
      await start({}, { part })
      live.open()
      await ready()
      const setup = JSON.stringify(gemini.conversations[0]?.setup)
      expect(setup.includes('"name":"read"')).toBe(part === 'phone')
      expect(setup.includes('"name":"not_found"')).toBe(part === 'phone')
      expect(setup).not.toContain('to read something out')
      if (part === 'computer') expect(setup).toContain('call hand_over, also when you have clicked already')
      if (part === 'phone') {
        live.close()
        await gemini.stop()
        vi.restoreAllMocks()
      }
    }
  })
})

describe('what comes after its words', () => {
  const more: (true | undefined)[] = []
  /** Asked something, by somebody who forgets a request that is done, as control.ts does. */
  async function asked(steps: Step[], on: Partial<GeminiLiveDeps['on']> = {}) {
    more.length = 0
    await start({ steps: (q) => (q.text?.includes('calculator') ? [{ talk: 300 }] : q.text?.includes('Do it now') ? [{ talk: 0, say: 'It is at 80 percent.' }] : [...steps]) }, { limits: { promiseMs: 150 } })
    const events = (live as unknown as { deps: GeminiLiveDeps }).deps.on
    const { onSteps, onDone } = events
    Object.assign(events, { promises, onSteps: (c: LiveCall) => (more.push(c.more), onSteps(c), setTimeout(() => live.answer(c.id, (s) => `Opened.\n${s}`, ['Battery']), 30)), onDone: (said: string) => (onDone(said), live.forget()), ...on })
    live.open()
    await ready()
    live.write('How full is the battery?', ['Settings'])
  }
  const opens: Step = { call: 'open', args: { program: 'Settings' } }
  const answer: Step = { talk: 0, say: 'It is at 80 percent.' }
  const told = () => gemini.conversations[0]?.results.map((r) => r.text.split('\n')[0])

  it('waits for the call after “let me check”, and the request is not over', async () => {
    await asked([{ talk: 0, say: 'Let me check the battery.', goes: 80 }, opens, answer])
    await logged('done')
    expect(log).toEqual(['speaks', 'press {"do":"open","program":"Settings"}', 'speaks', 'done'])
    expect([words, more, told()]).toEqual([['It is at 80 percent.'], [undefined], ['Opened.']])
  })

  it('a call that comes after all was said goes on with the same request', async () => {
    await asked([{ talk: 0, say: 'Your battery, of course.', goes: 80 }, opens, answer])
    await logged('done', 1)
    await until(() => times('done') === 2)
    expect([words, more, told()]).toEqual([['Your battery, of course.', 'It is at 80 percent.'], [true], ['Opened.']])
  })

  it('but not once they have asked for something else', async () => {
    await asked([{ talk: 0, say: 'Your battery, of course.', goes: 80 }, opens, answer])
    await logged('done')
    live.write('Open the calculator', ['Settings'])
    await until(() => times('done') === 2)
    expect(calls).toEqual([])
  })

  it('when nothing comes after it, it is asked to do it, and without that it is the end', async () => {
    const asks: string[] = []
    await asked([{ talk: 0, say: 'Let me check the battery.', holds: 2000 }], { onPromises: (said) => (asks.push(said), live.ask((s) => `Do it now. ${s}`, ['Settings']), true) })
    await logged('done')
    expect([asks, words]).toEqual([['Let me check the battery.'], ['It is at 80 percent.']])
    live.close()
    await gemini.stop()
    await asked([{ talk: 0, say: 'Let me check the battery.', holds: 2000 }])
    await sleep(80)
    expect(times('done')).toBe(0)
    await logged('done')
  })

  it('a sentence is heard to its end, also when it acts meanwhile and after all was said', async () => {
    await asked([{ talk: 0, say: 'Let me check the battery.', goes: 5, mid: true, rest: 4 }, opens, { talk: 0, say: 'It is at 80 percent.', rest: 3, holds: 200 }])
    await logged('done')
    await sleep(60)
    expect(heard).toHaveLength(1 + 4 + 1 + 3)
  })

  it('“Done” is still not heard, and what is left of its voice neither once they want something else', async () => {
    await asked([{ talk: 0, say: 'Done', rest: 3, holds: 200 }])
    await logged('done')
    await sleep(60)
    expect(heard).toEqual([])
  })
})

describe('what belongs to the phone itself, and what helps in one kind of app', () => {
  const inFront = (front: string, names: string[], kind?: 'mail' | 'music') => ({ front, names, ...(kind ? { kind } : {}) })

  it('passes a direct question on, and what is on the screen is told when it is needed again', async () => {
    await start({ steps: (q) => (q.text?.includes('battery') ? [{ call: 'device', args: { what: 'battery' } }, { talk: 0, say: '80 percent.' }] : [{ call: 'device', args: { what: 'volume', value: 30 } }, { talk: 0 }]) }, { part: 'phone' })
    live.write('How full is the battery?', inFront('Clock', ['Alarm']))
    await until(() => calls.length === 1)
    expect(calls[0]?.steps).toEqual([{ do: 'device', what: 'battery', value: '' }])
    live.answer(calls[0]?.id as string, () => 'The battery is at 80 percent.', inFront('Mail', ['Compose']))
    await logged('done')
    expect(gemini.conversations[0]?.results[0]?.text).toBe('The battery is at 80 percent.')
    live.forget()
    live.write('Volume at 30', inFront('Mail', ['Compose']))
    await until(() => calls.length === 2)
    expect(calls[1]?.steps).toEqual([{ do: 'device', what: 'volume', value: '30' }])
    expect(gemini.conversations[0]?.questions[1]?.text).toContain('Compose')
    const setup = JSON.stringify(gemini.conversations[0]?.setup)
    expect(setup).toContain('"flashlight"')
    expect(setup).toContain('airplane')
  })

  it('says that a page is hidden, and not that there is nothing on it', async () => {
    await start({ steps: () => [{ talk: 0 }] }, { part: 'phone' })
    live.write('Which network am I on?', { front: '', names: [], hidden: true })
    await logged('done')
    const told = gemini.conversations[0]?.questions[0]?.text ?? ''
    expect(told).toContain('Android hides it from every app')
    expect(told).not.toMatch(/nothing to click|No window is in front/)
  })

  it('tells what helps with mail once, where a mail app is in front for the first time', async () => {
    await start({ steps: () => [{ talk: 0 }] }, { part: 'phone' })
    const asks = async (words: string, scene: ReturnType<typeof inFront>, n: number) => {
      live.write(words, scene)
      await logged('done', n)
      live.forget()
      return gemini.conversations[0]?.questions[n - 1]?.text ?? ''
    }
    expect(await asks('hello', inFront('Clock', ['Alarm']), 1)).not.toContain('[About')
    expect(await asks('any new mail?', inFront('Mail', ['Compose'], 'mail'), 2)).toContain('[About mail')
    expect(await asks('and from Dana?', inFront('Mail', ['Compose', 'Dana'], 'mail'), 3)).not.toContain('[About')
    expect(await asks('play jazz', inFront('Player', ['Library'], 'music'), 4)).toContain('[About music')
  })
})
