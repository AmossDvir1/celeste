import type { PhoneDeed, PhoneDone, PhoneLine, PhoneHandsAsk, PhoneHandsNext, PhoneScreen, PhoneThing } from '@shared/phone-hands'
import type { DeviceAsk, DeviceFacts } from '@shared/voice-device'
import type { AppKind } from '@shared/voice-skills'

/*
 * A phone that is controlled with the voice, for the tests: it asks what to do as VoiceHands.java does, keeps the same rules, and its apps are lists of
 * names. Only the taps themselves are stood in for.
 */

type Thing = Partial<PhoneThing> & { name: string }

export class StandInPhone {
  apps: Record<string, Thing[]> = { Home: [{ name: 'Phone' }, { name: 'Camera' }], Mail: [{ name: 'Inbox' }, { name: 'Send' }] }
  front = 'Home'
  gen = 1
  dialog = false
  shut: PhoneScreen['shut']
  /** What was done on it, in words. */
  did: string[] = []
  /** What comes further down in the app in front, one screen after another. */
  below: Thing[][] = []
  private above: Thing[][] = []
  /** What is written in an app without being anything to tap, one screen after another, and which of them is shown now. */
  texts: Record<string, string[][]> = {}
  at = 0
  /** So many screens are read in one go at most, and what the names of its apps are when one is not there. */
  mostPages = 12
  names: string[] | null = null
  /** Pages that are there as a whole, as in a browser: all of it is read at once, and it goes straight to a name in it. */
  whole = false
  /** Its lists can go back to their beginning in one go. */
  jumps = false
  /** What is written in a field takes the old words away. */
  writes = false
  /** An app from before it could read. */
  old = false
  /** Words that only this phone asks about. */
  risky = /\b(send|pay|bezahlen)\b/i
  /** What a tap on something leads to. */
  taps: Record<string, () => void> = {}
  touched = false
  /** Its answer to this many questions gets lost on the way, so it asks the same once more. */
  loses = 0
  ended: string | null = null
  looks = 0
  /** How long each trip takes. */
  tripMs = 0
  private last = 0
  private done: PhoneDone | undefined
  private over: string | undefined
  private running = false

  constructor(
    readonly go: string,
    private readonly ask: (ask: PhoneHandsAsk) => Promise<PhoneHandsNext>
  ) {}

  /** Another screen is there now. */
  show(app: string, things = this.apps[app] ?? []): void {
    this.apps[app] = things
    if (app !== this.front) this.at = 0
    this.front = app
    this.gen++
  }

  kind?: AppKind
  /** Its app has marked this page as sensitive. */
  hidden = false
  /** What it answers to a question about itself. */
  facts: Partial<Record<DeviceAsk['what'], DeviceFacts>> = { battery: { percent: 80, charging: true, minutes: 40 }, storage: { free: 41e9, total: 256e9 }, time: { at: '2026-12-29T11:28' }, volume: { volume: 30 }, flashlight: {}, timer: {}, alarm: { at: '2026-12-30T07:30' }, settings: {} }

  /** What is written on this screen, and below it what can be tapped. */
  lines(): PhoneLine[] {
    const page = this.texts[this.front]?.[this.at] ?? []
    return [...page.map((t, i) => ({ t, y: 100 + i * 80 })), ...this.screen().things.map((t) => ({ t: t.name, y: 2_000 + t.y }))]
  }

  screen(): PhoneScreen {
    if (this.shut) return { app: '', gen: this.gen, w: 1080, h: 2340, things: [], shut: this.shut }
    const things = (this.apps[this.front] ?? []).map((t, i): PhoneThing => ({ id: i + 1, role: 'button', x: 40, y: 100 + i * 120, w: 1000, h: 100, ...t }))
    return { app: this.front, gen: this.gen, w: 1080, h: 2340, things, ...(this.dialog ? { dialog: true } : {}), ...(this.kind ? { kind: this.kind } : {}), ...(this.hidden ? { hidden: true as const, things: [] } : {}) }
  }

  stop(why = 'You stopped it on the phone.'): void {
    this.over = why
    if (this.running) void this.ask({ go: this.go, last: this.last, over: why }).catch(() => undefined)
    this.ended = why
  }

  /** Nothing is heard of it any more. */
  vanish(): void {
    this.running = false
  }

  async run(): Promise<void> {
    this.running = true
    while (this.running && this.ended === null) {
      const { done } = this
      await this.trip()
      const next = await this.ask({ go: this.go, last: this.last, ...(done ? { done } : {}) }).catch(() => null)
      if (!this.running || this.ended !== null) return
      await this.trip()
      if (this.loses > 0) {
        this.loses--
        continue
      }
      if (!next) {
        await new Promise((resolve) => setTimeout(resolve, 1))
        continue
      }
      if ('over' in next) {
        this.ended = next.why ?? ''
        return
      }
      // Asked for already: only the answer has to go there again.
      if (next.n === this.last) continue
      if (next.fresh) this.touched = false
      this.done = await this.does(next.deed)
      this.last = next.n
    }
  }

  private trip(): Promise<void> {
    return this.tripMs ? new Promise((resolve) => setTimeout(resolve, this.tripMs)) : Promise.resolve()
  }

  private async does(deed: PhoneDeed): Promise<PhoneDone> {
    const no = (why: PhoneDone['why'], more: Partial<PhoneDone> = {}): PhoneDone => ({ ok: false, ...(why ? { why } : {}), ...more, screen: this.screen() })
    if (deed.do === 'look') {
      this.looks++
      const until = Date.now() + (deed.wait ?? 0)
      while (deed.than === this.gen && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5))
      return { ok: true, screen: this.screen() }
    }
    if (this.touched) return no('touched')
    if (this.shut === 'locked') return no('locked')
    switch (deed.do) {
      case 'tap':
      case 'write': {
        if (this.shut) return no(this.shut)
        const thing = this.screen().things.find((t) => t.id === deed.id && t.name === deed.name)
        if (!thing) return no('stale')
        if (deed.do === 'write') {
          const field = this.apps[this.front]?.find((t) => t.name === deed.name)
          if (this.writes && field) Object.assign(field, { has: deed.text, filled: !!deed.text })
          this.did.push(`write ${deed.text}${deed.replace ? ' instead' : ''}${deed.enter ? ' and Enter' : ''} in ${thing.name}`)
          this.gen++
          return { ok: true, screen: this.screen() }
        }
        if (this.risky.test(thing.name) && !deed.asked) return no('ask', { name: thing.name })
        this.did.push(`${deed.how ?? 'tap'} ${thing.name}`)
        this.taps[thing.name]?.()
        return { ok: true, screen: this.screen() }
      }
      case 'app': {
        if (deed.list && !this.old) return no('missing', { apps: this.names ?? Object.keys(this.apps) })
        const name = Object.keys(this.apps).find((a) => a.toLowerCase() === deed.name.toLowerCase())
        if (!name) return no('missing', { apps: this.names ?? Object.keys(this.apps) })
        const same = name === this.front
        this.did.push(`open ${name}`)
        this.shut = undefined
        if (!same) this.show(name)
        return { ok: true, name, ...(same ? { same } : {}), screen: this.screen() }
      }
      case 'device': {
        if (this.old) return no('failed')
        const facts = this.facts[deed.what]
        if (!facts) return no('missing')
        this.did.push(`${deed.what}${deed.to === undefined ? '' : ` ${deed.to}`}`)
        if (deed.what === 'settings') this.show('Settings')
        return { ok: true, facts, screen: this.screen() }
      }
      case 'site':
        this.did.push(`site ${deed.url}`)
        this.show('Chrome', [{ name: 'Address', role: 'field' }])
        return { ok: true, screen: this.screen() }
      case 'read': {
        if (this.old) return no('failed')
        if (this.shut) return no(this.shut)
        const all = this.texts[this.front] ?? [[]]
        const back = Math.min(deed.back, this.at)
        this.at -= back
        const by = deed.up ? -1 : 1
        const from = this.at
        const pages = [this.whole ? all.flat().map((t, i) => ({ t, y: 100 + i * 80 })) : this.lines()]
        const enough = () => !!deed.enough && pages.flat().reduce((n, l) => n + l.t.length + 1, 0) >= deed.enough
        while (!this.whole && all[this.at + by] && pages.length < Math.min(deed.most, this.mostPages) && !enough()) {
          this.at += by
          pages.push(this.lines())
        }
        this.did.push(`read ${pages.length}${deed.up ? ' up' : ''}${back ? ` after ${back} back` : ''}`)
        return { ok: true, pages, back, more: !!all[this.at + by], above: !deed.up && !this.whole && from > 0, went: Math.abs(this.at - from), screen: this.screen() }
      }
      case 'scroll':
        if (deed.name && this.whole) {
          const at = this.below.findIndex((s) => s.some((t) => t.name === deed.name))
          if (at >= 0) {
            this.did.push(`straight to ${deed.name}`)
            this.show(this.front, this.below[at] as Thing[])
            return { ok: true, moved: true, there: true, screen: this.screen() }
          }
        }
        if (deed.name && this.jumps && !deed.down && this.at > 0) {
          this.at = 0
          this.did.push('to the top')
          return { ok: true, moved: true, top: true, screen: this.screen() }
        }
        if (this.texts[this.front]) {
          const to = this.at + (deed.down ? 1 : -1)
          if (!this.texts[this.front]?.[to]) return no('failed')
          this.at = to
          if (!deed.looks) this.did.push(`scroll ${deed.down ? 'down' : 'up'}`)
          return { ok: true, moved: true, screen: this.screen() }
        }
        if (deed.looks) {
          const [from, to] = deed.down ? [this.below, this.above] : [this.above, this.below]
          const next = deed.down ? from.shift() : from.pop()
          if (!next) return no('failed')
          const now = this.apps[this.front] ?? []
          if (deed.down) to.push(now)
          else to.unshift(now)
          this.show(this.front, next)
          return { ok: true, screen: this.screen() }
        }
        this.did.push(`scroll ${deed.down ? 'down' : 'up'}`)
        this.gen++
        return { ok: true, screen: this.screen() }
      case 'key':
        this.did.push(`${deed.key}${deed.times > 1 ? ` x${deed.times}` : ''}`)
        if (deed.key === 'home') this.show('Home')
        return { ok: true, screen: this.screen() }
    }
  }
}
