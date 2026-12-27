import { afterEach, describe, expect, it } from 'vitest'
import type { NamesResult } from '@shared/desktop'
import { VOICE_TEXT } from '@shared/voice'
import { StandInPhone } from '../testing/phone-screen'
import { PhoneHands, phoneKeys, PHONE_HANDS } from './phone-hands'

// The computer's side of a phone that is controlled, against a phone that keeps the same rules as the real one.

type Seen = Extract<NamesResult, { ok: true }>
let hands: PhoneHands
let phone: StandInPhone
let over: string | null
let count: number
const never = new AbortController().signal

async function setUp(limits: Partial<typeof PHONE_HANDS> = {}, change: (p: StandInPhone) => void = () => undefined): Promise<void> {
  over = null
  count = 0
  hands = new PhoneHands('go-1', 'p1', { did: () => void count++, over: (why) => (over = why) }, limits)
  phone = new StandInPhone('go-1', (ask) => hands.next(ask))
  change(phone)
  void phone.run()
  expect(await hands.meets()).toBe(true)
}
afterEach(() => {
  hands.close('The test is over.')
  phone.vanish()
})
const see = async (begins = false): Promise<Seen> => {
  const seen = await hands.names(begins)
  if (!seen.ok) throw new Error('Nothing is seen.')
  return seen
}
const thing = (seen: Seen, name: string) => {
  const t = seen.things.find((x) => x.name === name)
  if (!t) throw new Error(`There is no ${name}.`)
  return t
}
const asked: [string, string | undefined][] = []
const says = (yes: boolean) => {
  asked.length = 0
  return async (name: string, question?: string) => (asked.push([name, question]), yes)
}
const press = async (name: string, yes = true, seen?: Seen) => {
  const s = seen ?? (await see(true))
  return hands.act({ do: 'press', thing: thing(s, name) }, s, never, says(yes))
}

describe('what is on the phone', () => {
  it('is told by name, with the app in front and the place of each thing', async () => {
    await setUp()
    const seen = await see(true)
    expect(seen.front).toBe('Home')
    expect(seen.things.map((t) => t.name)).toEqual(['Phone', 'Camera'])
    expect(seen.things[0]).toMatchObject({ x: 540, y: 150 })
  })

  it('what else is in a row is told beside its name', async () => {
    await setUp({}, (p) => p.show('Settings', [{ name: 'Display', more: 'Dark theme, font size' }]))
    expect((await see(true)).things[0]).toMatchObject({ name: 'Display', more: 'Dark theme, font size' })
  })

  it('comes along with a tap, so nobody asks for it again', async () => {
    await setUp({}, (p) => (p.taps['Camera'] = () => p.show('Camera', [{ name: 'Shutter' }])))
    expect(await press('Camera')).toEqual({ ok: true })
    const { looks } = phone
    expect((await see()).things.map((t) => t.name)).toEqual(['Shutter'])
    expect(phone.looks).toBe(looks)
    expect(count).toBe(1)
  })

  it('looked at twice at once, the phone waits for another screen by itself and is not asked over and over', async () => {
    await setUp()
    await see(true)
    const { looks } = phone
    setTimeout(() => phone.show('Mail'), 60)
    const at = Date.now()
    expect((await see()).front).toBe('Mail')
    expect(Date.now() - at).toBeGreaterThanOrEqual(40)
    expect(phone.looks).toBe(looks + 1)
  })

  it.each([
    ['locked', VOICE_TEXT.phoneLocked],
    ['never', VOICE_TEXT.phoneNever],
    ['celeste', VOICE_TEXT.phoneCeleste]
  ] as const)('%s: nothing of it is told, and the person hears why', async (shut, why) => {
    await setUp({}, (p) => (p.shut = shut))
    expect(await hands.names(true)).toEqual({ ok: false, closed: false, why })
  })

  it('only the shape of what a phone tells is trusted', async () => {
    await setUp()
    phone.apps['Home'] = [{ name: 'x'.repeat(1_000) }, { name: 'No place', x: Number.NaN }, { name: 7 as never }]
    expect((await see(true)).things.map((t) => t.name.length)).toEqual([160])
  })
})

describe('doing something', () => {
  it('a tap, a long one, words, a key, an app and a site', async () => {
    await setUp({}, (p) => (p.apps['Home'] = [{ name: 'Phone' }, { name: 'Search apps', role: 'field', filled: true }]))
    const yes = says(true)
    let seen = await see(true)
    await hands.act({ do: 'press', thing: thing(seen, 'Phone'), how: 'right' }, seen, never, yes)
    seen = await see()
    // What is left of an old search is nobody's loss, so nobody is asked.
    await hands.act({ do: 'write', thing: thing(seen, 'Search apps'), text: 'maps', enter: true, replace: false }, seen, never, yes)
    seen = await see()
    await hands.act({ do: 'scroll', down: true, at: { x: 5, y: 6 } }, seen, never, yes)
    await hands.act({ do: 'keys', keys: 'volumeup', name: 'Volume up', asks: false, times: 3 }, seen, never, yes)
    expect(await hands.act({ do: 'open', program: 'mail' }, seen, never, yes)).toEqual({ ok: true, what: 'Mail' })
    expect(await hands.act({ do: 'open', program: 'Mail' }, seen, never, yes)).toEqual({ ok: true, what: 'Mail', same: true })
    expect(await hands.act({ do: 'open', site: 'youtube.com/results?search_query=jazz' }, seen, never, yes)).toEqual({ ok: true, what: 'youtube.com' })
    expect(phone.did).toEqual(['long Phone', 'write maps instead and Enter in Search apps', 'scroll down', 'volumeup x3', 'open Mail', 'open Mail', 'site https://youtube.com/results?search_query=jazz'])
    expect(asked).toEqual([])
    expect(count).toBe(7)
  })

  it('what is there no more is not tapped, whatever has its place now', async () => {
    await setUp()
    const old = await see(true)
    phone.show('Home', [{ name: 'Delete all' }, { name: 'Camera' }])
    expect(await press('Phone', true, old)).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.gone('Phone') })
    expect(await hands.act({ do: 'press', thing: thing(old, 'Phone'), still: true }, old, never, says(true))).toMatchObject({ why: 'stale' })
    expect(phone.did).toEqual([])
  })

  it('an app that is not there, and an address that is none', async () => {
    await setUp()
    const seen = await see(true)
    expect(await hands.act({ do: 'open', program: 'Spotify' }, seen, never, says(true))).toMatchObject({ ok: false, why: 'missing', told: 'There is no app “Spotify” on this phone.' })
    expect(await hands.act({ do: 'open', site: 'my notes' }, seen, never, says(true))).toMatchObject({ ok: false, why: 'missing' })
  })

  it('an answer that got lost is told again, and nothing is done twice', async () => {
    await setUp()
    const seen = await see(true)
    phone.loses = 2
    expect(await press('Camera', true, seen)).toEqual({ ok: true })
    expect(phone.did).toEqual(['tap Camera'])
  })
})

describe('asking first', () => {
  it('Send: a yes does it, and without one it is not even tried', async () => {
    await setUp({}, (p) => (p.front = 'Mail'))
    expect(await press('Send', false)).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.saidNo('Send') })
    expect(phone.did).toEqual([])
    expect(await press('Send')).toEqual({ ok: true })
    expect(asked).toHaveLength(1)
    expect(phone.did).toEqual(['tap Send'])
  })

  it('a word that only the phone knows is asked about too, once', async () => {
    await setUp({}, (p) => (p.apps['Home'] = [{ name: 'Jetzt bezahlen' }]))
    expect(await press('Jetzt bezahlen', false)).toMatchObject({ ok: false, why: 'stopped' })
    expect(phone.did).toEqual([])
    expect(await press('Jetzt bezahlen')).toEqual({ ok: true })
    expect(asked).toEqual([['Jetzt bezahlen', undefined]])
  })

  it('Enter after words that are no search, and words that are there already', async () => {
    await setUp({}, (p) => (p.apps['Home'] = [{ name: 'Message', role: 'field', filled: true }]))
    const seen = await see(true)
    const field = thing(seen, 'Message')
    expect(await hands.act({ do: 'write', thing: field, text: 'on my way', enter: true, replace: false }, seen, never, says(false))).toMatchObject({ ok: false, why: 'stopped' })
    expect(asked).toEqual([['Message', VOICE_TEXT.askWrite('on my way', 'Message')]])
    expect(await hands.act({ do: 'write', thing: field, text: 'on my way', enter: false, replace: true }, seen, never, says(false))).toMatchObject({ ok: false, why: 'stopped' })
    expect(asked).toEqual([['Message', VOICE_TEXT.askReplace('on my way', 'Message')]])
    expect(phone.did).toEqual([])
    expect(await hands.act({ do: 'write', thing: field, text: 'on my way', enter: false, replace: false }, seen, never, says(false))).toEqual({ ok: true })
    expect(asked).toEqual([])
  })

  it('an app that takes commands', async () => {
    await setUp({}, (p) => (p.apps['Termux'] = []))
    const seen = await see(true)
    expect(await hands.act({ do: 'open', program: 'Termux' }, seen, never, says(false))).toMatchObject({ ok: false, why: 'stopped' })
    expect(asked).toEqual([['Termux', VOICE_TEXT.askOpen('Termux')]])
    expect(phone.did).toEqual([])
  })
})

describe('the person’s own hand', () => {
  it('stops what is being done, and does not count any more with the next thing they ask for', async () => {
    await setUp()
    const seen = await see(true)
    await press('Phone', true, seen)
    phone.touched = true
    expect(await press('Camera', true, await see())).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.phoneTouched })
    expect(await press('Camera')).toEqual({ ok: true })
    expect(phone.did).toEqual(['tap Phone', 'tap Camera'])
  })
})

describe('the end', () => {
  it('Stop on the phone ends it here, also in the middle of something', async () => {
    await setUp()
    await see(true)
    phone.stop()
    expect(over).toBe('You stopped it on the phone.')
    expect(await hands.names(true)).toEqual({ ok: false, closed: true })
  })

  it('Stop here is the answer to the question that waits there', async () => {
    await setUp()
    hands.close('You pressed Stop.')
    await new Promise((r) => setTimeout(r, 10))
    expect(phone.ended).toBe('You pressed Stop.')
    expect(over).toBeNull()
  })

  it('a phone that asks no more has lost the line, and nobody waits for ever', async () => {
    await setUp({ lostMs: 60 })
    const seen = await see(true)
    phone.vanish()
    expect(await press('Phone', true, seen)).toMatchObject({ ok: false, why: 'ended' })
    expect(over).toBe(VOICE_TEXT.phoneLost)
  })

  it('with nothing to do it asks again and again, and that is no loss', async () => {
    await setUp({ waitMs: 15, lostMs: 80 })
    await new Promise((r) => setTimeout(r, 200))
    expect(over).toBeNull()
    expect((await see(true)).front).toBe('Home')
  })

  it('a phone that never comes is not waited for longer than that', async () => {
    const alone = new PhoneHands('go-2', 'p1', { did: () => undefined, over: () => undefined }, { meetMs: 20 })
    expect(await alone.meets()).toBe(false)
  })
})

describe('the keys of a phone', () => {
  it('are few, and go by what people call them', () => {
    expect(phoneKeys('Back')).toEqual({ ok: true, keys: 'back', name: 'Back', asks: false })
    expect(phoneKeys('Escape')).toMatchObject({ keys: 'back' })
    expect(phoneKeys('volumedown')).toMatchObject({ keys: 'volumedown' })
    expect(phoneKeys('ctrl+a')).toEqual({ ok: false })
  })
})
