/*
 * The hands of voice control on a phone (docs/plans/VOICE_CONTROL_PLAN.md, 7.2). The person controls their phone, from the computer or from the phone
 * itself, and everything but the taps is what it is for a window: this file only stands where the mouse stands otherwise.
 *
 * The phone asks what to do and brings along how the last thing went, with the screen after it (src/shared/phone-hands.ts). So after a tap the names are
 * here already, and nobody waits for one more trip. What the person is asked about first is decided twice, with both lists of words: here, by the name
 * of the thing, and on the phone, by what is really under the finger there. The phone never does what its own rules forbid, whatever it is told.
 */

import { isConsequential, takesCommands, type Deed, type NamedThing, type NamesResult } from '@shared/desktop'
import { isOfSite, nearest } from '@shared/names'
import { PHONE_KEYS, type PhoneDeed, type PhoneDone, type PhoneHandsAsk, type PhoneHandsNext, type PhoneKey, type PhoneLine, type PhoneNo, type PhoneScreen, type PhoneThing } from '@shared/phone-hands'
import { asksFirst, freePoint, inCountingOrder, narrows, searches, VOICE_TEXT, withOwners, withoutDoubles, type VoiceKeys } from '@shared/voice'
import { validFacts } from '@shared/voice-device'
import { validKind } from '@shared/voice-skills'
import { siteOf, WHICH, type Pressed } from '../desktop/control'
import type { Reading } from './control'
import { joinPages } from './pages'

type Seen = Extract<NamesResult, { ok: true }>

export const PHONE_HANDS = {
  /** How long the phone's question may wait at the computer. The relay lets it wait 25 seconds. */
  waitMs: 20_000,
  /** A phone that has not asked for so long is gone. The longest thing that it does is to open an app. */
  lostMs: 20_000,
  /** After the yes on the phone, or the press on Start there. */
  meetMs: 12_000,
  /** The most names that are looked at. */
  things: 200
}
/** So many screens are read in one go, in two or three seconds. Somebody who wants something else by then does not wait longer for it. */
const READS_AT_ONCE = 4
/** Two questions for the names that come so close together are somebody who waits for another screen. So the phone waits for it, and answers then. */
const AGAIN_MS = 250
const WAIT_MS = 250

/** The phone waits by itself until something has changed and its screen stands still, so nothing of that is waited for here once more. */
export const PHONE_PACE = { stillMs: 0, changeMs: 0, changeAgainMs: 0, resultsMs: 0, appearMs: 2_000 }

const KEYS: Record<string, PhoneKey> = { escape: 'back', esc: 'back', 'go back': 'back', 'home screen': 'home', 'recent apps': 'recents', overview: 'recents', 'app switch': 'recents', 'notification shade': 'notifications', play: 'playpause', pause: 'playpause', next: 'nexttrack', previous: 'previoustrack' }
const KEY_NAMES: Record<PhoneKey, string> = { back: 'Back', home: 'Home', recents: 'Recent apps', notifications: 'Notifications', playpause: 'Play/Pause', nexttrack: 'Next track', previoustrack: 'Previous track', volumeup: 'Volume up', volumedown: 'Volume down', mute: 'Mute' }

export function phoneKeys(keys: string): VoiceKeys {
  const k = keys.trim().toLowerCase()
  const key = KEYS[k] ?? PHONE_KEYS.find((x) => x === k)
  return key ? { ok: true, keys: key, name: KEY_NAMES[key], asks: false } : { ok: false }
}

const bounds = (t: PhoneThing) => ({ x: t.x, y: t.y, width: t.w, height: t.h })
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
/** A phone tells what is in its apps, so only the shape is trusted. */
function valid(s: PhoneScreen | undefined): PhoneScreen | null {
  if (!s || !whole(s.gen) || !Array.isArray(s.things)) return null
  const things = s.things.filter((t) => t && typeof t.name === 'string' && [t.id, t.x, t.y, t.w, t.h].every(whole)).slice(0, PHONE_HANDS.things)
  return { ...s, app: typeof s.app === 'string' ? s.app.slice(0, 80) : '', w: whole(s.w) ? s.w : 0, h: whole(s.h) ? s.h : 0, things: things.map((t) => ({ ...t, name: t.name.slice(0, 160), ...(typeof t.more === 'string' ? { more: t.more.slice(0, 100) } : {}) })) }
}

/** The same for what was read, and for the names of its apps. */
const MOST = { pages: 60, lines: 900, line: 1_000, apps: 600 }
const validPages = (pages: unknown): PhoneLine[][] =>
  Array.isArray(pages) ? pages.slice(0, MOST.pages).map((p) => (Array.isArray(p) ? (p as PhoneLine[]).filter((l) => l && typeof l.t === 'string' && l.t.trim() !== '' && whole(l.y)).slice(0, MOST.lines).map((l) => ({ t: l.t.replace(/\s+/g, ' ').trim().slice(0, MOST.line), y: l.y })) : [])) : []
const validApps = (apps: unknown): string[] => (Array.isArray(apps) ? apps.filter((a): a is string => typeof a === 'string' && a.trim() !== '').slice(0, MOST.apps).map((a) => a.trim().slice(0, 80)) : [])

interface Work {
  n: number
  deed: PhoneDeed
  fresh?: true
  done(r: PhoneDone): void
}

export interface PhoneHandsDeps {
  /** One more thing was done. */
  did(): void
  /** The person has ended it on the phone, or the line is lost. */
  over(why: string): void
}

export class PhoneHands {
  private n = 0
  private work: Work | null = null
  /** The phone's question that waits for something to do. */
  private asks: ((next: PhoneHandsNext) => void) | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private silence: ReturnType<typeof setTimeout> | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private screen: PhoneScreen | null = null
  /** It came with the last thing that was done, and nobody has looked at it yet. */
  private news = false
  private lookedAt = 0
  private begins = true
  private why: string | null = null
  /** The last screen of what was read, to go on after it. */
  private page: PhoneLine[] = []
  private readonly seen = new WeakMap<Seen, PhoneScreen>()
  private met: (there: boolean) => void = () => undefined
  private readonly there = new Promise<boolean>((resolve) => (this.met = resolve))
  private readonly limits: typeof PHONE_HANDS

  constructor(
    /** Which go it is, as the phone knows it too. */
    readonly go: string,
    readonly phone: string,
    private readonly deps: PhoneHandsDeps,
    limits: Partial<typeof PHONE_HANDS> = {}
  ) {
    this.limits = { ...PHONE_HANDS, ...limits }
  }

  // --- the phone's side ------------------------------------------------------------------------------

  /** Whether the phone has begun to ask for work. */
  meets(): Promise<boolean> {
    const timer = setTimeout(() => this.met(false), this.limits.meetMs)
    return this.there.finally(() => clearTimeout(timer))
  }

  /** The phone asks what to do. It brings along how the last thing went, once more if it does not know that this arrived. */
  next(ask: PhoneHandsAsk): Promise<PhoneHandsNext> {
    this.asks?.(null)
    clearTimeout(this.silence)
    if (this.why !== null) return Promise.resolve({ over: true, why: this.why })
    if (typeof ask.over === 'string') {
      this.over(ask.over.slice(0, 300) || 'You stopped it on the phone.')
      return Promise.resolve({ over: true })
    }
    this.met(true)
    const { work } = this
    if (work && ask.last === work.n && ask.done) {
      this.work = null
      work.done(ask.done)
    }
    return new Promise((resolve) => {
      const answer = (next: PhoneHandsNext) => {
        if (this.asks !== answer) return
        this.asks = null
        clearTimeout(this.timer)
        // From here on it is the phone's turn.
        this.silence = setTimeout(() => this.over(VOICE_TEXT.phoneLost), this.limits.lostMs)
        resolve(next)
      }
      this.asks = answer
      this.timer = setTimeout(() => answer(null), this.limits.waitMs)
      // The answer to the last question was lost on its way: here it is again.
      this.give()
    })
  }

  private give(): void {
    const { work } = this
    if (work) this.asks?.({ n: work.n, deed: work.deed, ...(work.fresh ? { fresh: true } : {}) })
  }

  private over(why: string): void {
    if (this.why !== null) return
    this.close(why)
    this.deps.over(why)
  }

  /** It is over, and the phone is told. */
  close(why: string): void {
    if (this.why !== null) return
    this.why = why
    clearTimeout(this.silence)
    this.met(false)
    this.asks?.({ over: true, why })
    clearTimeout(this.silence)
    this.work?.done({ ok: false, why: 'failed' })
    this.work = null
  }

  /** One thing after another. Null when it is over, or when nobody wants it any more by the time it could be done. */
  private do(deed: PhoneDeed, over?: AbortSignal): Promise<PhoneDone | null> {
    const turn = this.queue.then(() => {
      if (this.why !== null || over?.aborted) return null
      return new Promise<PhoneDone | null>((resolve) => {
        const fresh = this.begins && deed.do !== 'look'
        if (fresh) this.begins = false
        this.work = {
          n: ++this.n,
          deed,
          ...(fresh ? { fresh: true as const } : {}),
          done: (r) => {
            const screen = valid(r.screen)
            if (screen) this.screen = screen
            this.news = !!screen
            this.lookedAt = 0
            resolve(this.why === null ? r : null)
          }
        }
        this.give()
      })
    })
    this.queue = turn.catch(() => undefined)
    return turn
  }

  // --- the side of voice control ---------------------------------------------------------------------

  async names(begins: boolean, light = false): Promise<NamesResult> {
    // Whatever they touched until now was before they asked for this.
    if (begins) this.begins = true
    if (light && this.screen) return this.result(this.screen)
    if (!this.news) {
      const again = Date.now() - this.lookedAt < AGAIN_MS && this.screen
      const r = await this.do(again ? { do: 'look', than: again.gen, wait: WAIT_MS } : { do: 'look' })
      if (!r) return { ok: false, closed: true }
      this.lookedAt = Date.now()
    }
    this.news = false
    return this.screen ? this.result(this.screen) : { ok: false, closed: false }
  }

  private result(screen: PhoneScreen): NamesResult {
    if (screen.shut) return { ok: false, closed: false, why: this.shut(screen.shut) }
    const all = screen.things.map((t) => ({ ...t, bounds: bounds(t) }))
    const things = withOwners(withoutDoubles(all), all).map((t): NamedThing => {
      const tab = t.role === 'tab'
      return {
        id: t.id,
        name: t.name,
        ...(t.more ? { more: t.more } : {}),
        ...freePoint(t.bounds, all.map((x) => x.bounds)),
        ...(t.on !== undefined && !tab ? { on: t.on } : {}),
        ...(tab ? { tab: t.on === true } : {}),
        ...(t.role === 'field' ? { field: true as const, ...(t.looks === true ? { looks: true } : {}), ...(typeof t.has === 'string' && t.has.trim() && narrows({ name: t.name, looks: t.looks === true }) ? { has: t.has.trim().slice(0, 60) } : {}) } : {}),
        ...(t.of ? { of: t.of } : {}),
        ...(screen.dialog ? { dialog: true as const } : {})
      }
    })
    const seen: Seen = { ok: true, things: inCountingOrder(things), front: screen.app, ...(validKind(screen.kind) ? { kind: validKind(screen.kind) } : {}), ...(screen.hidden === true ? { hidden: true as const } : {}), middle: { x: Math.round(screen.w / 2), y: Math.round(screen.h / 2) } }
    this.seen.set(seen, screen)
    return seen
  }

  /** Goes on in the list that is on the screen, to look for something there. False: that was the end of it. */
  async further(seen: Seen, down: boolean, over: AbortSignal, name = ''): Promise<boolean | 'there' | 'top'> {
    const { middle } = seen
    const was = this.screen?.gen
    if (!middle) return false
    const r = await this.do({ do: 'scroll', down, x: middle.x, y: middle.y, looks: true, ...(name ? { name } : {}) }, over)
    return r?.ok === true && (r.there === true || r.top === true) ? (r.there ? 'there' : 'top') : r?.ok === true && (this.screen?.gen !== was || r.moved === true)
  }

  /** Everything that is written in the app in front, also what cannot be tapped. Null: it is over, or nobody wants it any more. */
  /** Whether what was read last is still what the screen shows. */
  async same(seen: Seen, over: AbortSignal): Promise<boolean> {
    const { x, y } = seen.middle ?? { x: 0, y: 0 }
    if (!this.page.length) return false
    const page = validPages((await this.do({ do: 'read', x, y, back: 0, most: 1 }, over))?.pages)[0]
    return page?.length === this.page.length && page.every((l, i) => l.t === this.page[i]?.t)
  }

  async read(seen: Seen, how: { back: number; up?: boolean; on?: boolean; enough?: number }, over: AbortSignal): Promise<Reading | null> {
    const { x, y } = seen.middle ?? { x: 0, y: 0 }
    const r = await this.do({ do: 'read', x, y, back: how.back, most: READS_AT_ONCE, ...(how.enough ? { enough: how.enough } : {}), ...(how.up ? { up: true as const } : {}) }, over)
    if (!r || this.why !== null || over.aborted) return null
    const { why } = r
    if (why === 'locked' || why === 'celeste' || why === 'never') return { ok: false, why: this.shut(why), ends: true }
    if (why === 'touched') return { ok: false, why: VOICE_TEXT.phoneTouched, ends: true }
    // An app from before 27 Dec 2026 does not know how to read.
    if (!r.ok || !r.pages) return { ok: false, why: VOICE_TEXT.notRead, ends: false }
    this.deps.did()
    const pages = validPages(r.pages)
    // Upwards the screens come from the bottom to the top, and what was read before is at the end.
    const last = how.on ? this.page : []
    const lines = how.up ? joinPages([...pages].reverse(), [], last) : joinPages(pages, last)
    this.page = pages.at(-1) ?? []
    return { ok: true, lines, more: r.more === true, above: r.above === true, back: whole(r.back) ? r.back : 0, went: whole(r.went) ? Math.max(0, r.went) : Math.max(0, pages.length - 1) }
  }

  private shut(why: NonNullable<PhoneScreen['shut']>): string {
    return why === 'locked' ? VOICE_TEXT.phoneLocked : why === 'celeste' ? VOICE_TEXT.phoneCeleste : VOICE_TEXT.phoneNever
  }

  /** Does one thing. `ask`: the person is asked, and anything but a yes is a no. */
  async act(deed: Deed, seen: Seen, over: AbortSignal, ask: (name: string, question?: string) => Promise<boolean>): Promise<Pressed> {
    const ended = { ok: false as const, why: 'ended' as const, text: '' }
    const stopped = (text: string): Pressed => ({ ok: false, why: 'stopped', text })
    const gone = () => this.why !== null || over.aborted
    /** Why the phone did not do it. `failed`: what to say when it does not know itself. */
    const no = (r: PhoneDone | null, failed: string, still = false): Pressed => {
      if (!r || gone()) return ended
      const why: PhoneNo = r.why ?? 'failed'
      if (why === 'stale') return still ? { ok: false, why: 'stale', text: failed } : stopped(failed)
      if (why === 'locked' || why === 'celeste' || why === 'never') return stopped(this.shut(why))
      return stopped(why === 'touched' ? VOICE_TEXT.phoneTouched : why === 'password' ? VOICE_TEXT.password : why === 'noenter' ? VOICE_TEXT.noEnter : failed)
    }
    const good = (more: Partial<Extract<Pressed, { ok: true }>> = {}): Pressed => {
      this.deps.did()
      return { ok: true, ...more }
    }
    const { gen } = this.seen.get(seen) ?? this.screen ?? { gen: 0 }
    const raw = (id: number) => this.seen.get(seen)?.things.find((t) => t.id === id)

    switch (deed.do) {
      case 'press': {
        const { thing, how } = deed
        const mine = !thing.field && asksFirst(thing.name, !!thing.dialog)
        if (mine && !(await ask(thing.name, thing.of ? VOICE_TEXT.ask(thing.name, thing.of) : undefined))) return gone() ? ended : stopped(VOICE_TEXT.saidNo(thing.name))
        if (gone()) return ended
        const tap: PhoneDeed = { do: 'tap', gen, id: thing.id, name: thing.name, x: thing.x, y: thing.y, ...(how ? { how: how === 'right' ? ('long' as const) : ('double' as const) } : {}) }
        let r = await this.do({ ...tap, ...(mine ? { asked: true as const } : {}) }, over)
        // What is under the finger is called something else than the thing in the list, or the phone knows a word that is not known here.
        if (r?.why === 'ask' && !mine && !gone()) {
          const name = r.name?.trim().slice(0, 160) || thing.name
          if (!(await ask(name))) return gone() ? ended : stopped(VOICE_TEXT.saidNo(name))
          r = await this.do({ ...tap, asked: true }, over)
        }
        return r?.ok ? good() : no(r, VOICE_TEXT.gone(thing.name), !!deed.still)
      }

      case 'write': {
        const { thing, enter } = deed
        const text = deed.text.replace(/\s+/g, ' ').trim()
        const looks = searches(thing)
        const left = () => (gone() ? ended : stopped(VOICE_TEXT.notWritten(thing.name)))
        if (enter && !looks && !(await ask(thing.name, VOICE_TEXT.askWrite(text, thing.name)))) return left()
        // Words that are the person's own are never thrown away unasked. What is left of an old search is nobody's loss.
        const replace = deed.replace || looks
        if (replace && !looks && raw(thing.id)?.filled && !(await ask(thing.name, VOICE_TEXT.askReplace(text, thing.name)))) return left()
        if (gone()) return ended
        const r = await this.do({ do: 'write', gen, id: thing.id, name: thing.name, text, enter, replace }, over)
        return r?.ok ? good() : no(r, VOICE_TEXT.notWritten(thing.name), !!deed.still)
      }

      case 'scroll': {
        const r = await this.do({ do: 'scroll', down: deed.down, x: Math.round(deed.at.x), y: Math.round(deed.at.y) }, over)
        return r?.ok ? good(r.moved ? { moved: true } : {}) : no(r, VOICE_TEXT.unreadable)
      }

      case 'keys': {
        const r = await this.do({ do: 'key', key: deed.keys as PhoneKey, times: deed.times ?? 1 }, over)
        return r?.ok ? good() : no(r, VOICE_TEXT.notWorked(deed.name))
      }

      case 'device': {
        const { ask: wish } = deed
        const r = await this.do({ do: 'device', what: wish.what, ...('to' in wish && wish.to !== undefined ? { to: wish.to } : {}) }, over)
        if (r?.ok) return good({ facts: validFacts(r.facts) })
        // It has no such thing or no such page, or its app is from before this.
        if (r && !gone() && (r.why === 'missing' || r.why === 'failed')) return { ok: false, why: 'missing', text: VOICE_TEXT.notDevice, told: `${VOICE_TEXT.notDevice} Go the way through the apps and the settings of this phone instead.` }
        return no(r, VOICE_TEXT.notDevice)
      }

      // On a phone an app has all of the screen.
      case 'window':
        return { ok: false, why: 'missing', text: VOICE_TEXT.notArranged(''), told: 'There are no windows on a phone. To leave an app press home.' }

      case 'open': {
        if ('site' in deed) {
          const url = siteOf(deed.site)
          if (!url) return { ok: false, why: 'missing', text: VOICE_TEXT.notOpened(deed.site), told: `“${deed.site}” is not an address.` }
          const r = await this.do({ do: 'site', url: url.toString() }, over)
          const what = url.hostname.replace(/^www\./, '')
          return r?.ok ? good({ what }) : no(r, VOICE_TEXT.notOpened(what))
        }
        let { program } = deed
        if (deed.of) {
          const { of } = deed
          const r = await this.do({ do: 'app', name: program, list: true }, over)
          if (gone()) return ended
          const name = validApps(r?.apps).filter((n) => isOfSite(n, of)).sort((a, b) => a.length - b.length)[0]
          // An app from before this has opened the one that is called just that.
          if (!name) return r?.ok ? good({ what: r.name?.slice(0, 80) || program }) : { ok: false, why: 'missing', text: VOICE_TEXT.notOpened(program), told: 'There is no such app on this phone.' }
          program = name
        }
        // Whoever has one of these open can change anything.
        if ((takesCommands(program) || isConsequential(program)) && !(await ask(program, VOICE_TEXT.askOpen(program)))) return gone() ? ended : stopped(VOICE_TEXT.saidNo(program))
        if (gone()) return ended
        let r = await this.do({ do: 'app', name: program }, over)
        let near: string[] = []
        if (r?.why === 'missing' && !gone()) {
          const heard = nearest(program, validApps(r.apps))
          const [name] = heard.near
          near = heard.near
          if (heard.sure && name) {
            if ((takesCommands(name) || isConsequential(name)) && !(await ask(name, VOICE_TEXT.askOpen(name)))) return gone() ? ended : stopped(VOICE_TEXT.saidNo(name))
            if (gone()) return ended
            r = await this.do({ do: 'app', name }, over)
          }
        }
        if (r?.why === 'missing' && !gone()) {
          const told = `There is no app “${program}” on this phone`
          return near.length
            ? { ok: false, why: 'missing', text: VOICE_TEXT.notOpened(program), told: `${told}. These sound like it: ${near.map((n) => `“${n}”`).join(', ')}. ${WHICH}`, near: true }
            : { ok: false, why: 'missing', text: VOICE_TEXT.notOpened(program), told: `${told}, and none that sounds like it.` }
        }
        return r?.ok ? good({ what: r.name?.slice(0, 80) || program, ...(r.same ? { same: true as const } : {}) }) : no(r, VOICE_TEXT.notOpened(program))
      }
    }
  }
}
