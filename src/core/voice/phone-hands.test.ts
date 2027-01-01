import { afterEach, describe, expect, it } from 'vitest'
import type { NamesResult } from '@shared/desktop'
import { VOICE_TEXT } from '@shared/voice'
import type { DeviceAsk } from '@shared/voice-device'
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
    expect(await hands.act({ do: 'open', program: 'Spotify' }, seen, never, says(true))).toMatchObject({ ok: false, why: 'missing', told: 'There is no app “Spotify” on this phone, and none that sounds like it.' })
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

describe('an app whose name was only heard', () => {
  const open = async (program: string, yes = true) => hands.act({ do: 'open', program }, await see(true), never, says(yes))

  it('is opened when only one sounds like that, and nothing is asked', async () => {
    await setUp({}, (p) => (p.apps['GoStrich'] = [{ name: 'Start' }]))
    expect(await open('Go Stretch')).toEqual({ ok: true, what: 'GoStrich' })
    expect(phone.did).toEqual(['open GoStrich'])
    expect(asked).toEqual([])
  })

  it('is opened when an address stands for it, and otherwise nothing is', async () => {
    await setUp({}, (p) => void ((p.apps['Google Chrome'] = []), (p.apps['Moovit'] = [{ name: 'Search' }])))
    expect(await hands.act({ do: 'open', program: 'moovit', of: ['moovitapp', 'moovit'] }, await see(true), never, says(true))).toEqual({ ok: true, what: 'Moovit' })
    expect(await hands.act({ do: 'open', program: 'google', of: ['google'] }, await see(true), never, says(true))).toMatchObject({ ok: false, why: 'missing' })
    expect(await hands.act({ do: 'window', how: 'minimize' }, await see(true), never, says(true))).toMatchObject({ ok: false, why: 'missing' })
    expect(phone.did).toEqual(['open Moovit'])
  })

  it('is asked about when several could be meant, or none of them surely', async () => {
    await setUp({}, (p) => void ((p.apps['Waze'] = []), (p.apps['Moovit'] = [])))
    const r = await open('Ways')
    expect(r).toMatchObject({ ok: false, why: 'missing', near: true })
    expect((r as { told: string }).told).toMatch(/These sound like it: .*“Waze”.*Did you mean/)
    expect(phone.did).toEqual([])
  })

  it('one that can change anything is asked about by its real name, and not opened after a no', async () => {
    await setUp({}, (p) => (p.apps['Termux Terminal'] = []))
    expect(await open('Termucks Terminol', false)).toMatchObject({ ok: false, why: 'stopped' })
    expect(asked.map(([name]) => name)).toContain('Termux Terminal')
    expect(phone.did).toEqual([])
  })

  it('an app from before says nothing about its names, and nothing of what a phone says is trusted', async () => {
    await setUp({}, (p) => (p.names = [7, null, '', { a: 1 }] as never))
    expect(await open('Spotify')).toMatchObject({ ok: false, why: 'missing', told: expect.stringContaining('none that sounds like it') })
  })
})

describe('what is written in an app', () => {
  const RUNS = Array.from({ length: 40 }, (_, i) => `Run ${i + 1} · ${i + 2}.5 km`)
  /** Eight rows on a screen, and two of them are on the next one too. */
  const pages = Array.from({ length: 7 }, (_, i) => RUNS.slice(i * 6, i * 6 + 8)).filter((p) => p.length)
  const history = (p: StandInPhone) => {
    p.texts['History'] = pages
    p.show('History', [{ name: 'Sort by' }])
  }

  /** All of it, in as many goes as it takes. */
  const whole = async (up = false) => {
    let rows: string[] = []
    for (let i = 0; i < 9; i++) {
      const r = await hands.read(await see(), { back: 0, ...(up ? { up } : {}), ...(i ? { on: true } : {}) }, never)
      if (!r?.ok) throw new Error('It was not read.')
      rows = up ? r.lines.concat(rows) : rows.concat(r.lines)
      if (!r.more) break
    }
    return rows.filter((l) => l.startsWith('Run'))
  }

  it('is read to the end, each row once, also when nothing of it can be tapped', async () => {
    await setUp({}, history)
    const seen = await see(true)
    expect(seen.things.map((t) => t.name)).toEqual(['Sort by'])
    expect(await whole()).toEqual(RUNS)
    // In short goes: between two of them they can want something else.
    expect(phone.did).toEqual(['read 4', 'read 4'])
    expect(count).toBe(2)
  })

  it('goes on after what was read, and back to the beginning when it went down there before', async () => {
    await setUp({}, (p) => (history(p), (p.mostPages = 3)))
    const first = await hands.read(await see(true), { back: 0 }, never)
    expect(first).toMatchObject({ more: true, went: 2 })
    const second = await hands.read(await see(), { back: 0, on: true }, never)
    const rows = [first, second].flatMap((r) => (r?.ok ? r.lines : [])).filter((l) => l.startsWith('Run'))
    expect(rows).toEqual(RUNS.slice(0, 32))
    expect(await hands.read(await see(), { back: 4 }, never)).toMatchObject({ back: 4, above: false })
    expect(phone.did).toEqual(['read 3', 'read 3', 'read 3 after 4 back'])
  })

  it('and the other way: from top to bottom all the same', async () => {
    await setUp({}, (p) => (history(p), (p.at = pages.length - 1)))
    const seen = await see(true)
    expect(await hands.read(seen, { back: 0 }, never)).toMatchObject({ above: true })
    expect(await whole(true)).toEqual(RUNS)
    expect(phone.did.slice(1)).toEqual(['read 4 up', 'read 4 up'])
  })

  it('a scroll that only brings up other text says so, and looking for a name goes on through it', async () => {
    await setUp({}, history)
    const seen = await see(true)
    expect(await hands.act({ do: 'scroll', down: true, at: { x: 5, y: 6 } }, seen, never, says(true))).toEqual({ ok: true, moved: true })
    expect(await hands.further(await see(), true, never)).toBe(true)
    phone.at = pages.length - 1
    expect(await hands.further(await see(), true, never)).toBe(false)
  })

  it('a page that is there as a whole comes at once, and it goes straight to a name in it', async () => {
    await setUp({}, (p) => (history(p), (p.whole = true), (p.below = [[{ name: 'Middle' }], [{ name: 'Export' }]])))
    const r = await hands.read(await see(true), { back: 0, enough: 100 }, never)
    expect(r).toMatchObject({ ok: true, more: true, went: 0 })
    expect(new Set(r?.ok ? r.lines.filter((l) => l.startsWith('Run')) : [])).toEqual(new Set(RUNS))
    expect(await hands.further(await see(), true, never, 'Export')).toBe('there')
    expect((await see()).things.map((t) => t.name)).toEqual(['Export'])
    expect(phone.did).toEqual(['read 1', 'straight to Export'])
  })

  it('goes back to the beginning of a list in one go, where the list can do that', async () => {
    await setUp({}, (p) => (history(p), (p.at = 5), (p.jumps = true)))
    expect(await hands.further(await see(true), false, never, 'Sort')).toBe('top')
    expect(phone.at).toBe(0)
    expect(phone.did).toEqual(['to the top'])
  })

  it('stops when that is enough, and knows whether the screen still shows what it read', async () => {
    await setUp({}, history)
    expect(await hands.same(await see(true), never)).toBe(false)
    expect(await hands.read(await see(), { back: 0, enough: 150 }, never)).toMatchObject({ more: true, went: 1 })
    expect(await hands.same(await see(), never)).toBe(true)
    phone.at = 0
    expect(await hands.same(await see(), never)).toBe(false)
  })

  it('what is in a search field is told, whatever that is called, and of no other field', async () => {
    await setUp({}, (p) =>
      p.show('Mail', [
        { name: 'Search in mail', role: 'field', filled: true, has: 'invoice' },
        { name: 'Leta i posten', role: 'field', filled: true, has: 'faktura', looks: true },
        { name: 'חיפוש בדואר', role: 'field', filled: true, has: 'חשבונית' },
        { name: 'Message', role: 'field', filled: true, has: 'my secret' },
        { name: 'Search or type URL', role: 'field', filled: true, has: 'example.com', looks: true }
      ])
    )
    expect((await see(true)).things.map((t) => t.has)).toEqual(['invoice', 'faktura', 'חשבונית', undefined, undefined])
  })

  it.each([
    ['locked', VOICE_TEXT.phoneLocked],
    ['never', VOICE_TEXT.phoneNever]
  ] as const)('%s: nothing is read', async (shut, why) => {
    await setUp({}, history)
    const seen = await see(true)
    phone.shut = shut
    expect(await hands.read(seen, { back: 0 }, never)).toEqual({ ok: false, why, ends: true })
  })

  it('they have touched the phone: it is over. An app from before cannot read, and that ends nothing', async () => {
    await setUp({}, history)
    const seen = await see(true)
    phone.old = true
    expect(await hands.read(seen, { back: 0 }, never)).toEqual({ ok: false, why: VOICE_TEXT.notRead, ends: false })
    phone.touched = true
    expect(await hands.read(seen, { back: 0 }, never)).toEqual({ ok: false, why: VOICE_TEXT.phoneTouched, ends: true })
  })

  it('only the shape of what comes is trusted', async () => {
    await setUp({}, history)
    const seen = await see(true)
    phone.lines = () => [{ t: 7, y: 1 }, null, { t: ' ' , y: 2 }, { t: 'No place' }, { t: 'x'.repeat(3_000), y: 3 }] as never
    const r = await hands.read(seen, { back: 0 }, never)
    expect(r?.ok && [...new Set(r.lines.map((l) => l.length))]).toEqual([1_000])
  })
})

describe('what belongs to the phone itself', () => {
  const ask = async (wish: DeviceAsk) => {
    const s = await see(true)
    return hands.act({ do: 'device', ask: wish }, s, never, says(true))
  }
  it('is asked of the phone, and nobody is asked about it', async () => {
    await setUp()
    expect(await ask({ what: 'battery' })).toEqual({ ok: true, facts: { percent: 80, charging: true, minutes: 40 } })
    expect(await ask({ what: 'volume', to: 30 })).toEqual({ ok: true, facts: { volume: 30 } })
    expect(await ask({ what: 'settings', to: 'wifi' })).toEqual({ ok: true, facts: {} })
    expect(phone.did).toEqual(['battery', 'volume 30', 'settings wifi'])
    expect((await see()).front).toBe('Settings')
    expect(asked).toEqual([])
  })
  it('that has no such thing, or is too old for this, is told with another way', async () => {
    await setUp({}, (p) => {
      p.facts = {}
    })
    expect(await ask({ what: 'flashlight', to: true })).toMatchObject({ ok: false, why: 'missing', told: expect.stringContaining('Go the way through the apps') })
    phone.old = true
    expect(await ask({ what: 'battery' })).toMatchObject({ ok: false, why: 'missing' })
    phone.old = false
    phone.shut = 'locked'
    expect(await ask({ what: 'battery' })).toMatchObject({ ok: false, why: 'stopped', text: VOICE_TEXT.phoneLocked })
  })
  it('a page that Android hides is told as that, and not as an empty one', async () => {
    await setUp()
    expect(await see()).not.toHaveProperty('hidden')
    phone.hidden = true
    phone.gen++
    expect(await see()).toMatchObject({ ok: true, things: [], hidden: true })
  })
  it('it says which kind of app is in front, and only a kind that is known counts', async () => {
    await setUp()
    phone.kind = 'mail'
    phone.gen++
    expect(await see()).toMatchObject({ kind: 'mail' })
    phone.kind = 'something else' as never
    phone.gen++
    expect(await see()).not.toHaveProperty('kind')
  })
})
