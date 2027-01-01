import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_LIMITS, DESKTOP_SLIDER, PAUSED_APPROVAL, PAUSED_MOUSE, type DesktopAction, type DesktopBarState, type DesktopResult, type ElementsResult, type FindResult, type Inspection, type OpenResult, type ProgramResult, type NamedThing, type NamesResult, type ResolveResult, type WindowInfo, type Deed } from '@shared/desktop'
import { VOICE_TEXT, type VoiceQuestion, type VoiceState } from '@shared/voice'
import type { DeviceAsk, DeviceFacts } from '@shared/voice-device'
import { DesktopControl, type DesktopHost, type DesktopLogEvent, type EndedBy, type Job, type Person } from './control'

class FakeHost implements DesktopHost {
  acted: { action: DesktopAction; at: number }[] = []
  bars: (DesktopBarState | null)[] = []
  shots = 0
  unsupportedReason: string | null = null
  refuse: string | null = null
  crash = false
  barFails = false
  windowList: WindowInfo[] = []
  windowCalls: string[][] = []
  focusResult: { ok: true; title: string; app: string } | { ok: false; reason: string } = { ok: true, title: 'Notes', app: 'notepad' }
  focused: number[] = []
  inspection: Inspection = {}
  inspected: DesktopAction[] = []
  /** What the next action gives back instead of being done. */
  result: DesktopResult | null = null
  lasts: (string | undefined)[] = []
  /** How many of the next actions say the person moved the mouse. */
  moved = 0
  async windows(never: string[]) {
    this.windowCalls.push(never)
    return this.windowList
  }
  async focus(id: number) {
    this.focused.push(id)
    return this.focusResult
  }
  async inspect(action: DesktopAction) {
    this.inspected.push(action)
    return this.inspection
  }
  elementsResult: ElementsResult = { ok: true, elements: [{ id: 1, role: 'button', name: 'Save', x: 640, y: 360 }], window: 'Notes (notepad)', width: 1500, height: 844, truncated: false }
  elementCalls: (number | undefined)[] = []
  resolveResult: ResolveResult | null = null
  resolved: number[] = []
  async elements(windowId?: number) {
    this.elementCalls.push(windowId)
    return this.elementsResult
  }
  async resolve(id: number): Promise<ResolveResult> {
    this.resolved.push(id)
    return this.resolveResult ?? { ok: true, at: { x: 640, y: 360 } }
  }
  /** What a person's window shows, one after another; the last one stays. */
  seen: NamesResult[] = []
  begun = 0
  async names(begins: boolean): Promise<NamesResult> {
    if (begins) this.begun++
    return (this.seen.length > 1 ? this.seen.shift() : this.seen[0]) ?? { ok: true, things: [] }
  }
  async field() {}
  addresses: string[] = []
  opens: OpenResult = { ok: true, window: 9, title: 'Inbox', app: 'msedge' }
  async openAddress(url: string): Promise<OpenResult> {
    this.addresses.push(url)
    return this.opens
  }
  devices: DeviceAsk[] = []
  facts: DeviceFacts | null = { percent: 80 }
  async device(ask: DeviceAsk): Promise<DeviceFacts | null> {
    this.devices.push(ask)
    return this.facts
  }
  async unsupported() {
    return this.unsupportedReason
  }
  async screenshot() {
    this.shots++
    return { mime: 'image/jpeg' as const, data: 'AAAA', width: 1500, height: 844 }
  }
  async act(action: DesktopAction): Promise<DesktopResult> {
    if (this.crash) throw new Error('the driver fell over')
    if (this.moved > 0) {
      this.moved--
      return { ok: false, reason: 'The person moved the mouse.', moved: true }
    }
    if (this.result) return this.result
    this.acted.push({ action, at: Date.now() })
    return this.refuse ? { ok: false, reason: this.refuse } : { ok: true }
  }
  /** Whether the last words were those of something finished. */
  well: boolean | undefined
  async bar(state: DesktopBarState | null, last?: string, well?: boolean) {
    if (this.barFails && state) throw new Error('the bar would not open')
    this.bars.push(state)
    if (!state) {
      this.lasts.push(last)
      this.well = well
    }
  }
  /** Where things with a name are. What is not here is missing. */
  named: Record<string, { x: number; y: number }> = {}
  looked: string[] = []
  async find(name: string): Promise<FindResult> {
    this.looked.push(name)
    const at = this.named[name]
    return at ? { ok: true, at } : { ok: false, missing: true, reason: `Nothing called “${name}” is there.` }
  }
  programResult: ProgramResult = { ok: true, id: 'calc', name: 'Calculator' }
  openResult: OpenResult = { ok: true, window: 5, title: 'Calculator', app: 'calculatorapp' }
  opened: string[] = []
  ofSite: string[][] = []
  async program(_name: string, _other?: boolean, of?: string[]): Promise<ProgramResult> {
    if (of) this.ofSite.push(of)
    return this.programResult
  }
  arranged: string[] = []
  arrangeResult: { ok: true; app: string; same?: true } | { ok: false; reason: string } = { ok: true, app: 'notes' }
  async arrange(how: string, program = '') {
    this.arranged.push(`${how} ${program}`.trim())
    return this.arrangeResult
  }
  async open(id: string): Promise<OpenResult> {
    this.opened.push(id)
    return this.openResult
  }
}

let host: FakeHost
let enabled: boolean
let answer: boolean
/** Where the person leaves the slider on the card (the default when not set). */
let chosen: number | undefined
let cards: { sessionId: string; title: string; detail: string; slider?: { min: number; max: number; step: number; value: number } }[]
let log: { sessionId: string; event: DesktopLogEvent }[]
let neverList: string[]
let pending: number
let control: DesktopControl
/** The card of a big task that waits in its chat, as the session service keeps it. */
let card: { question: VoiceQuestion; answer: (yes: boolean) => void } | null

const make = () =>
  new DesktopControl({
    enabled: () => enabled,
    host,
    askConsent: async (sessionId, request, over) => {
      cards.push({ sessionId, ...request })
      if (request.short === undefined) return answer
      return new Promise<boolean>((resolve) => {
        const done = (yes: boolean) => {
          if (!card) return
          card = null
          pending = 0
          resolve(yes)
          queueMicrotask(() => control.questions(sessionId))
        }
        card = { question: { id: `q${cards.length}`, text: request.short ?? '' }, answer: done }
        pending = 1
        over?.addEventListener('abort', () => done(false))
        queueMicrotask(() => control.questions(sessionId))
      })
    },
    question: () => card?.question ?? null,
    answer: (_sessionId, id, a) => void (card?.question.id === id && 'yes' in a && card.answer(a.yes)),
    askDuration: async (sessionId, request) => {
      cards.push({ sessionId, ...request })
      return answer ? (chosen ?? request.slider.value) : null
    },
    never: () => neverList,
    pendingApprovals: () => pending,
    record: (sessionId, event) => log.push({ sessionId, event }),
    isHelper: (sessionId) => sessionId.startsWith('helper-'),
    clock: () => 'noon'
  })

/** A call, with time moving on so the pause between actions passes. */
async function run(name: string, args: unknown = {}, session = 's1') {
  const p = control.call(session, name, args)
  await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.minGapMs + 10)
  return p
}
const grant = async (session = 's1') => {
  const r = await control.call(session, 'desktop_request_control', { reason: 'Change the default browser' })
  expect(r.isError).toBe(false)
}
const events = (type: DesktopLogEvent['type']) => log.filter((l) => l.event.type === type)

beforeEach(() => {
  vi.useFakeTimers()
  host = new FakeHost()
  enabled = true
  answer = true
  chosen = undefined
  cards = []
  log = []
  neverList = []
  pending = 0
  control = make()
})
afterEach(() => {
  control.stop('test over')
  vi.useRealTimers()
})

describe('the tools', () => {
  it('lists every tool, none of them read only (an agent that is only planning must not use the screen)', () => {
    const names = control.list().map((t) => t.name)
    expect(names).toEqual([
      'desktop_request_control',
      'desktop_release_control',
      'desktop_screenshot',
      'desktop_list_windows',
      'desktop_focus_window',
      'desktop_elements',
      'desktop_do',
      'desktop_open',
      'desktop_move',
      'desktop_click',
      'desktop_double_click',
      'desktop_drag',
      'desktop_scroll',
      'desktop_type',
      'desktop_key',
      'desktop_wait'
    ])
    expect(control.list().every((t) => !t.readOnly)).toBe(true)
  })

  it('does not know other tools', async () => {
    expect(await control.call('s1', 'desktop_format_disk', {})).toMatchObject({ isError: true })
  })
})

describe('asking', () => {
  it('is refused while the switch in Settings is off, and no card is raised', async () => {
    enabled = false
    const r = await control.call('s1', 'desktop_request_control', { reason: 'x' })
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining('switched off') })
    expect(cards).toEqual([])
    expect(host.bars).toEqual([])
  })

  it('refuses every other tool without a grant, and says what to do', async () => {
    for (const [name, args] of [
      ['desktop_screenshot', {}],
      ['desktop_click', { x: 1, y: 1 }],
      ['desktop_type', { text: 'a' }],
      ['desktop_key', { keys: 'enter' }],
      ['desktop_wait', { seconds: 1 }]
    ] as const) {
      const r = await control.call('s1', name, args)
      expect(r).toMatchObject({ isError: true, text: expect.stringContaining('desktop_request_control') })
    }
    expect(host.acted).toEqual([])
    expect(host.shots).toBe(0)
  })

  it('raises Celeste’s own card with the reason and what the screen shows, and starts only on yes', async () => {
    await grant()
    expect(cards).toHaveLength(1)
    expect(cards[0]?.detail).toContain('Change the default browser')
    expect(cards[0]?.detail).toContain('see everything on your main screen')
    expect(cards[0]?.title).toBe('Let the assistant control this computer')
    expect(cards[0]?.slider).toEqual({ min: 5, max: 120, step: 5, value: 20, until: 720 })
    expect(host.bars.at(-1)).toMatchObject({ sessionId: 's1', lines: [] })
    expect(events('desktop.started')).toHaveLength(1)
    expect(control.active('s1')).toBe(true)
    expect(control.active('s2')).toBe(false)
  })

  it('tells the agent how to use it, including that it must never type a secret', async () => {
    const r = await control.call('s1', 'desktop_request_control', { reason: 'x' })
    expect(r.text).toContain('until noon')
    expect(r.text).toContain('desktop_screenshot')
    expect(r.text).toMatch(/never type a password/)
  })

  it('on no, does nothing, and the agent cannot ask again in that chat', async () => {
    answer = false
    const first = await control.call('s1', 'desktop_request_control', { reason: 'x' })
    expect(first).toMatchObject({ isError: true, text: expect.stringContaining('said no') })
    answer = true
    const again = await control.call('s1', 'desktop_request_control', { reason: 'please' })
    expect(again).toMatchObject({ isError: true, text: expect.stringContaining('Do not ask again') })
    expect(cards).toHaveLength(1)
    expect(control.active()).toBe(false)
    expect(host.bars).toEqual([])
    // Another chat has its own say.
    expect((await control.call('s2', 'desktop_request_control', { reason: 'x' })).isError).toBe(false)
  })

  it('can be asked again in a chat once it is forgotten', async () => {
    answer = false
    await control.call('s1', 'desktop_request_control', { reason: 'x' })
    control.forget('s1')
    answer = true
    expect((await control.call('s1', 'desktop_request_control', { reason: 'x' })).isError).toBe(false)
  })

  it('asks for a reason, and not for an empty or very long one', async () => {
    expect((await control.call('s1', 'desktop_request_control', {})).isError).toBe(true)
    expect((await control.call('s1', 'desktop_request_control', { reason: '' })).isError).toBe(true)
    expect((await control.call('s1', 'desktop_request_control', { reason: 'x'.repeat(301) })).isError).toBe(true)
    expect(cards).toEqual([])
  })

  it('says so when this computer cannot do it', async () => {
    host.unsupportedReason = 'Desktop control works on Windows for now.'
    const r = await control.call('s1', 'desktop_request_control', { reason: 'x' })
    expect(r).toMatchObject({ isError: true, text: 'Desktop control works on Windows for now.' })
    expect(cards).toEqual([])
  })

  it('is not started with a second card while one is on screen', async () => {
    let release: (v: number | null) => void = () => undefined
    control = new DesktopControl({
      enabled: () => true,
      host,
      askConsent: async () => true,
      askDuration: () => new Promise<number | null>((resolve) => (release = resolve)),
      never: () => [],
      pendingApprovals: () => 0,
      record: (sessionId, event) => log.push({ sessionId, event })
    })
    const first = control.call('s1', 'desktop_request_control', { reason: 'x' })
    await vi.advanceTimersByTimeAsync(1)
    expect(await control.call('s2', 'desktop_request_control', { reason: 'y' })).toMatchObject({ isError: true, text: expect.stringContaining('already being asked') })
    release(20)
    expect((await first).isError).toBe(false)
  })

  it('does not start if the bar and the stop key cannot be shown', async () => {
    host.barFails = true
    const r = await control.call('s1', 'desktop_request_control', { reason: 'x' })
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining('could not start') })
    expect(control.active()).toBe(false)
    expect(events('desktop.ended')).toHaveLength(1)
    expect(await control.call('s1', 'desktop_click', { x: 1, y: 1 })).toMatchObject({ isError: true })
    expect(host.acted).toEqual([])
  })

  it('says yes again, quietly, to a chat that already has control', async () => {
    await grant()
    const r = await control.call('s1', 'desktop_request_control', { reason: 'more' })
    expect(r).toMatchObject({ isError: false, text: expect.stringContaining('already have control') })
    expect(cards).toHaveLength(1)
  })
})

describe('one chat at a time', () => {
  it('lets another chat neither use the grant nor ask while it lasts', async () => {
    await grant('s1')
    expect(await run('desktop_click', { x: 5, y: 5 }, 's2')).toMatchObject({ isError: true, text: expect.stringContaining('desktop_request_control') })
    expect(await control.call('s2', 'desktop_screenshot', {})).toMatchObject({ isError: true })
    expect(await control.call('s2', 'desktop_request_control', { reason: 'x' })).toMatchObject({ isError: true, text: expect.stringContaining('Another chat') })
    expect(host.acted).toEqual([])
    expect(cards).toHaveLength(1)
  })

  it('does not let another chat end it', async () => {
    await grant('s1')
    expect(await control.call('s2', 'desktop_release_control', {})).toMatchObject({ isError: false, text: expect.stringContaining('did not have control') })
    expect(control.active('s1')).toBe(true)
  })
})

describe('seeing and doing', () => {
  beforeEach(async () => grant())

  it('gives a screenshot with its size and the picture', async () => {
    const r = await control.call('s1', 'desktop_screenshot', {})
    expect(r.isError).toBe(false)
    expect(r.image).toEqual({ mime: 'image/jpeg', data: 'AAAA' })
    expect(r.text).toContain('1500 by 844')
  })

  it('turns each tool into the right action', async () => {
    await run('desktop_move', { x: 10, y: 20 })
    await run('desktop_click', { x: 1, y: 2 })
    await run('desktop_click', { x: 3, y: 4, button: 'right' })
    await run('desktop_double_click', { x: 5, y: 6 })
    await run('desktop_drag', { from_x: 1, from_y: 2, to_x: 3, to_y: 4 })
    await run('desktop_scroll', { x: 7, y: 8, direction: 'down' })
    await run('desktop_scroll', { x: 7, y: 8, direction: 'left', amount: 5 })
    await run('desktop_type', { text: 'hello' })
    await run('desktop_key', { keys: 'Ctrl+C' })
    expect(host.acted.map((a) => a.action)).toEqual([
      { type: 'move', at: { x: 10, y: 20 } },
      { type: 'click', at: { x: 1, y: 2 }, button: 'left', count: 1 },
      { type: 'click', at: { x: 3, y: 4 }, button: 'right', count: 1 },
      { type: 'click', at: { x: 5, y: 6 }, button: 'left', count: 2 },
      { type: 'drag', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
      { type: 'scroll', at: { x: 7, y: 8 }, dx: 0, dy: 3 },
      { type: 'scroll', at: { x: 7, y: 8 }, dx: -5, dy: 0 },
      { type: 'type', text: 'hello' },
      { type: 'key', keys: 'Ctrl+C' }
    ])
  })

  it('records each action in the conversation and on the bar, newest last, a few at a time', async () => {
    for (let i = 1; i <= 5; i++) await run('desktop_click', { x: i, y: i })
    expect(events('desktop.action').map((e) => (e.event as { text: string }).text)).toEqual(['Click at (1, 1)', 'Click at (2, 2)', 'Click at (3, 3)', 'Click at (4, 4)', 'Click at (5, 5)'])
    expect(host.bars.at(-1)?.lines).toEqual(['Click at (3, 3)', 'Click at (4, 4)', 'Click at (5, 5)'])
  })

  it('passes on a refusal from the computer with its reason, and records it as refused', async () => {
    host.refuse = 'That point is inside a Celeste window.'
    const r = await run('desktop_click', { x: 1, y: 1 })
    expect(r).toMatchObject({ isError: true, text: 'Refused: That point is inside a Celeste window.' })
    expect(events('desktop.action')[0]?.event).toMatchObject({ ok: false })
    expect(host.bars.at(-1)?.lines).toEqual(['Refused: Click at (1, 1)'])
    expect(control.active('s1')).toBe(true)
  })

  it('does not fall over when the computer does', async () => {
    host.crash = true
    const r = await run('desktop_click', { x: 1, y: 1 })
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining('the driver fell over') })
  })

  it('never sends the keys that lock the computer, or the stop key', async () => {
    for (const keys of ['win+l', 'ctrl+alt+delete', 'Ctrl+Alt+Esc']) {
      expect(await run('desktop_key', { keys })).toMatchObject({ isError: true, text: expect.stringContaining('Refused') })
    }
    expect(await run('desktop_key', { keys: 'hyper+q' })).toMatchObject({ isError: true })
    expect(host.acted).toEqual([])
  })

  it('refuses text that is too long, and arguments that are not numbers', async () => {
    expect(await run('desktop_type', { text: 'x'.repeat(DESKTOP_LIMITS.maxTextLength + 1) })).toMatchObject({ isError: true, text: expect.stringContaining('most at once') })
    expect(await run('desktop_click', { x: 'left', y: 1 })).toMatchObject({ isError: true, text: expect.stringContaining('Invalid arguments') })
    expect(await run('desktop_scroll', { x: 1, y: 1, direction: 'sideways' })).toMatchObject({ isError: true })
    expect(await run('desktop_scroll', { x: 1, y: 1, direction: 'down', amount: 99 })).toMatchObject({ isError: true })
    expect(host.acted).toEqual([])
  })

  it('lists what can be clicked, with numbers and positions in the screenshot', async () => {
    const r = await run('desktop_elements', { window: 7 })
    expect(r.isError).toBe(false)
    expect(r.text).toContain('1: button “Save” at 640,360')
    expect(r.text).toContain('1500 by 844')
    expect(host.elementCalls).toEqual([7])
    host.elementsResult = { ok: false, reason: 'Take a screenshot first.' }
    expect(await run('desktop_elements')).toMatchObject({ isError: true, text: 'Take a screenshot first.' })
  })

  it('clicks an element by its number, at the point the computer gives for it, through the same checks as any click', async () => {
    host.resolveResult = { ok: true, at: { x: 321.5, y: 99 } }
    host.inspection = { label: 'Delete' }
    const r = await run('desktop_click', { id: 4 })
    expect(host.resolved).toEqual([4])
    expect(host.inspected[0]).toEqual({ type: 'click', at: { x: 321.5, y: 99 }, button: 'left', count: 1 })
    // The name of the button decides whether it asks, whether it was aimed by number or by pixel.
    expect(cards.at(-1)?.title).toContain('Delete')
    expect(r.isError).toBe(false)
  })

  it('clicks and scrolls by number when the computer allows it, and says why when it does not', async () => {
    expect((await run('desktop_double_click', { id: 2 })).isError).toBe(false)
    expect((await run('desktop_scroll', { id: 2, direction: 'down' })).isError).toBe(false)
    expect(host.acted.map((a) => a.action)).toEqual([
      { type: 'click', at: { x: 640, y: 360 }, button: 'left', count: 2 },
      { type: 'scroll', at: { x: 640, y: 360 }, dx: 0, dy: 3 }
    ])
    host.resolveResult = { ok: false, reason: 'The list is out of date. Call desktop_elements again.' }
    expect(await run('desktop_click', { id: 2 })).toMatchObject({ isError: true, text: 'The list is out of date. Call desktop_elements again.' })
    expect(host.acted).toHaveLength(2)
  })

  it('asks for an id or both x and y', async () => {
    expect(await run('desktop_click', {})).toMatchObject({ isError: true, text: expect.stringContaining('element number') })
    expect(await run('desktop_click', { x: 4 })).toMatchObject({ isError: true })
    expect(await run('desktop_click', { id: 1.5 })).toMatchObject({ isError: true })
    expect(host.resolved).toEqual([])
    expect(host.acted).toEqual([])
  })

  it('waits, but not longer than the limit', async () => {
    const p = control.call('s1', 'desktop_wait', { seconds: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(await p).toMatchObject({ isError: false, text: 'Waited 2 seconds.' })
    const long = control.call('s1', 'desktop_wait', { seconds: 60 })
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.maxWaitSeconds * 1000)
    expect(await long).toMatchObject({ isError: false, text: `Waited ${DESKTOP_LIMITS.maxWaitSeconds} seconds.` })
  })
})

describe('limits', () => {
  beforeEach(async () => grant())

  it('slows a loop: two actions are never closer than the gap', async () => {
    const calls = [1, 2, 3].map((i) => control.call('s1', 'desktop_click', { x: i, y: i }))
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.minGapMs * 5)
    await Promise.all(calls)
    const times = host.acted.map((a) => a.at)
    expect(times).toHaveLength(3)
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(DESKTOP_LIMITS.minGapMs)
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(DESKTOP_LIMITS.minGapMs)
  })

  it('does one thing at a time, in the order asked', async () => {
    const calls = [1, 2, 3].map((i) => control.call('s1', 'desktop_click', { x: i, y: 0 }))
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.minGapMs * 5)
    await Promise.all(calls)
    expect(host.acted.map((a) => (a.action as { at: { x: number } }).at.x)).toEqual([1, 2, 3])
  })

  it('ends after the most actions in one go', async () => {
    for (let i = 0; i < DESKTOP_LIMITS.maxActions; i++) {
      // Keep the grant from running out of time or going idle on the way: this is only about the count.
      expect((await run('desktop_click', { x: 1, y: 1 })).isError).toBe(false)
      if (i % 40 === 0) control.extend()
    }
    const r = await run('desktop_click', { x: 1, y: 1 })
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining('most actions') })
    expect(control.active()).toBe(false)
    expect(events('desktop.ended').at(-1)?.event).toMatchObject({ actions: DESKTOP_LIMITS.maxActions })
  })

  it('ends when the time is up, tells the agent, and takes the bar down', async () => {
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.grantMs + 1000)
    expect(control.active()).toBe(false)
    expect(host.bars.at(-1)).toBeNull()
    expect(events('desktop.ended').at(-1)?.event).toMatchObject({ why: 'The time ran out.' })
    expect(await control.call('s1', 'desktop_click', { x: 1, y: 1 })).toMatchObject({ isError: true })
    expect(host.acted).toEqual([])
  })

  it('ends when nothing is done for a while, even with time left', async () => {
    control.extend()
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.idleMs + 1000)
    const r = await control.call('s1', 'desktop_click', { x: 1, y: 1 })
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining('nothing was done') })
    expect(control.active()).toBe(false)
  })

  it('is lengthened by the bar’s +15 minutes, and that is recorded', async () => {
    const before = host.bars.at(-1)?.until as number
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    control.extend()
    await vi.advanceTimersByTimeAsync(1)
    const after = host.bars.at(-1)?.until as number
    // It had 10 minutes left of 20: now it has 15.
    expect(after).toBeGreaterThan(before + 4 * 60_000)
    expect(events('desktop.action').at(-1)?.event).toMatchObject({ text: 'Added 15 minutes', until: after })
    // Past the original end, and still on.
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(control.active()).toBe(true)
  })

  it('ends if the switch in Settings is turned off while it runs', async () => {
    enabled = false
    const r = await run('desktop_click', { x: 1, y: 1 })
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining('switched off') })
    expect(control.active()).toBe(false)
    expect(host.acted).toEqual([])
  })
})

describe('stopping', () => {
  beforeEach(async () => grant())

  it('ends at once when the person presses Stop, whatever is going on', async () => {
    const waiting = control.call('s1', 'desktop_wait', { seconds: 9 })
    await vi.advanceTimersByTimeAsync(100)
    control.stop('You pressed Stop.')
    expect(await waiting).toMatchObject({ isError: true, text: expect.stringContaining('ended while waiting') })
    expect(control.active()).toBe(false)
    expect(host.bars.at(-1)).toBeNull()
    expect(events('desktop.ended').at(-1)?.event).toMatchObject({ why: 'You pressed Stop.' })
    expect(await control.call('s1', 'desktop_click', { x: 1, y: 1 })).toMatchObject({ isError: true })
    expect(host.acted).toEqual([])
  })

  it('drops the actions that are waiting their turn', async () => {
    const calls = [1, 2, 3].map((i) => control.call('s1', 'desktop_click', { x: i, y: i }))
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.minGapMs + 20)
    control.stop('You pressed Stop.')
    await vi.advanceTimersByTimeAsync(5000)
    const results = await Promise.all(calls)
    expect(host.acted.length).toBeLessThanOrEqual(1)
    expect(results.slice(1).every((r) => r.isError)).toBe(true)
  })

  it('ends only once, and is quiet when there is nothing to end', async () => {
    control.stop('one')
    control.stop('two')
    expect(events('desktop.ended')).toHaveLength(1)
  })

  it('ends when the agent says it is done', async () => {
    expect(await control.call('s1', 'desktop_release_control', {})).toMatchObject({ isError: false })
    expect(control.active()).toBe(false)
    expect(events('desktop.ended').at(-1)?.event).toMatchObject({ why: 'The assistant said it was done.' })
  })

  it('ends with the chat, when it is stopped or deleted', async () => {
    control.sessionGone('s2')
    expect(control.active('s1')).toBe(true)
    control.sessionGone('s1')
    expect(control.active()).toBe(false)
    expect(host.bars.at(-1)).toBeNull()
  })

  it('records how many actions were done', async () => {
    await run('desktop_click', { x: 1, y: 1 })
    host.refuse = 'no'
    await run('desktop_click', { x: 1, y: 1 })
    control.stop('done')
    expect(events('desktop.ended')[0]?.event).toMatchObject({ actions: 1 })
  })

  it('can be asked for again after it ended', async () => {
    control.stop('done')
    expect((await control.call('s1', 'desktop_request_control', { reason: 'again' })).isError).toBe(false)
    expect(cards).toHaveLength(2)
  })
})

const WINDOWS: WindowInfo[] = [
  { id: 10, title: 'notes.txt - Notepad', app: 'notepad', focused: true },
  { id: 20, title: 'Inbox - Mail', app: 'chrome', focused: false }
]

describe('scope', () => {
  beforeEach(() => {
    host.windowList = WINDOWS
  })

  it('limits control to one window found by part of its title, and says so on the card, the bar and to the agent', async () => {
    const r = await control.call('s1', 'desktop_request_control', { reason: 'Save the note', window: 'notepad' })
    expect(r.isError).toBe(false)
    expect(r.text).toContain('only the window “notes.txt - Notepad” (notepad)')
    expect(cards[0]?.title).toBe('Let the assistant use “notes.txt - Notepad”')
    expect(cards[0]?.detail).toContain('and nothing else')
    expect(cards[0]?.detail).not.toContain('see everything')
    expect(host.bars.at(-1)?.scope).toEqual({ kind: 'window', id: 10, title: 'notes.txt - Notepad', app: 'notepad' })
  })

  it('limits control to one program', async () => {
    const r = await control.call('s1', 'desktop_request_control', { reason: 'Mail', app: 'Chrome.exe' })
    expect(r.isError).toBe(false)
    expect(host.bars.at(-1)?.scope).toEqual({ kind: 'app', app: 'chrome' })
    expect(cards[0]?.title).toBe('Let the assistant use chrome')
  })

  it('without either, asks for the whole screen, warns more, and suggests one window', async () => {
    await grant()
    expect(host.bars.at(-1)?.scope).toEqual({ kind: 'screen' })
    expect(cards[0]?.detail).toContain('ask it to work in one window')
  })

  it('refuses a window or a program that is not open before any card is raised, and does not say which windows are open', async () => {
    const a = await control.call('s1', 'desktop_request_control', { reason: 'x', window: 'banking' })
    expect(a).toMatchObject({ isError: true, text: expect.stringContaining('No open window has “banking”') })
    expect(a.text).not.toContain('Inbox')
    const b = await control.call('s1', 'desktop_request_control', { reason: 'x', app: 'photoshop' })
    expect(b).toMatchObject({ isError: true, text: expect.stringContaining('No open window belongs to a program called “photoshop”') })
    expect(cards).toEqual([])
    expect(control.active()).toBe(false)
  })

  it('refuses both an app and a window at once', async () => {
    expect(await control.call('s1', 'desktop_request_control', { reason: 'x', app: 'a', window: 'b' })).toMatchObject({ isError: true })
    expect(cards).toEqual([])
  })

  it('does not offer a window that is on the never list: it asks the host without it', async () => {
    neverList = ['mail']
    await control.call('s1', 'desktop_request_control', { reason: 'x', window: 'inbox' })
    expect(host.windowCalls[0]).toEqual(['mail'])
  })

  it('says on the card which programs stay hidden, and gives the list to the host with the bar', async () => {
    neverList = ['keepass', 'my bank']
    await grant()
    expect(cards[0]?.detail).toContain('Hidden and never touched, whatever it asks: keepass, my bank.')
    expect(host.bars.at(-1)?.never).toEqual(['keepass', 'my bank'])
  })

  it('reads the never list again whenever the bar is updated, so a change in Settings counts at once', async () => {
    await grant()
    neverList = ['vault']
    await run('desktop_click', { x: 1, y: 1 })
    expect(host.bars.at(-1)?.never).toEqual(['vault'])
  })

  it('does not start when the windows cannot be read', async () => {
    host.windows = async () => {
      throw new Error('no windows today')
    }
    expect(await control.call('s1', 'desktop_request_control', { reason: 'x', app: 'notepad' })).toMatchObject({ isError: true, text: expect.stringContaining('no windows today') })
    expect(cards).toEqual([])
  })
})

describe('the windows', () => {
  beforeEach(async () => {
    host.windowList = WINDOWS
    await grant()
  })

  it('lists them with their numbers, and which is in front', async () => {
    const r = await run('desktop_list_windows')
    expect(r.isError).toBe(false)
    expect(r.text).toBe('10: “notes.txt - Notepad” (notepad) — in front\n20: “Inbox - Mail” (chrome)')
    expect(host.windowCalls.at(-1)).toEqual([])
  })

  it('says when there are none, and when they cannot be listed', async () => {
    host.windowList = []
    expect(await run('desktop_list_windows')).toMatchObject({ isError: false, text: expect.stringContaining('No window') })
    host.windows = async () => {
      throw new Error('boom')
    }
    expect(await run('desktop_list_windows')).toMatchObject({ isError: true, text: expect.stringContaining('boom') })
  })

  it('needs control, like every other tool', async () => {
    control.stop('done')
    expect(await control.call('s1', 'desktop_list_windows', {})).toMatchObject({ isError: true, text: expect.stringContaining('desktop_request_control') })
    expect(await control.call('s1', 'desktop_focus_window', { id: 10 })).toMatchObject({ isError: true })
    expect(host.focused).toEqual([])
  })

  it('brings a window to the front, and records it like any action', async () => {
    const r = await run('desktop_focus_window', { id: 20 })
    expect(r).toMatchObject({ isError: false, text: expect.stringContaining('Bring “Notes” to the front') })
    expect(host.focused).toEqual([20])
    expect(events('desktop.action').at(-1)?.event).toMatchObject({ text: 'Bring “Notes” to the front', ok: true })
  })

  it('passes on a refusal and records it as refused', async () => {
    host.focusResult = { ok: false, reason: 'That window is outside what you were given.' }
    const r = await run('desktop_focus_window', { id: 20 })
    expect(r).toMatchObject({ isError: true, text: 'Refused: That window is outside what you were given.' })
    expect(events('desktop.action').at(-1)?.event).toMatchObject({ ok: false })
  })

  it('wants a whole number', async () => {
    expect(await run('desktop_focus_window', { id: 'the mail one' })).toMatchObject({ isError: true, text: expect.stringContaining('Invalid arguments') })
    expect(host.focused).toEqual([])
  })
})

describe('passwords, and buttons that cannot be taken back', () => {
  beforeEach(async () => grant())

  it('does not type into a password field, says so, and records it as refused', async () => {
    host.inspection = { password: true, label: 'Password' }
    const r = await run('desktop_type', { text: 'hunter2' })
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining('password field') })
    expect(host.acted).toEqual([])
    expect(events('desktop.action').at(-1)?.event).toMatchObject({ ok: false })
    // What it tried to type is a secret: it is not kept, and not shown on the bar either.
    expect(JSON.stringify(log)).not.toContain('hunter2')
    expect(host.bars.at(-1)?.lines).toEqual(['Refused: Type into a password field'])
  })

  it('types as normal into any other field, and when the system cannot say what it is', async () => {
    host.inspection = { password: false, label: 'Name' }
    expect((await run('desktop_type', { text: 'Dana' })).isError).toBe(false)
    host.inspection = {}
    expect((await run('desktop_type', { text: 'Dana' })).isError).toBe(false)
    host.inspect = async () => {
      throw new Error('UI Automation is not available.')
    }
    expect((await run('desktop_type', { text: 'Dana' })).isError).toBe(false)
    expect(host.acted).toHaveLength(3)
  })

  it('asks the person before pressing a button called Delete, and presses it only on yes', async () => {
    host.inspection = { label: 'Delete all my files' }
    answer = true
    const r = await run('desktop_click', { x: 1, y: 1 })
    expect(r.isError).toBe(false)
    expect(cards.at(-1)?.title).toBe('Let the assistant press “Delete all my files”')
    expect(cards.at(-1)?.detail).toContain('cannot be taken back')
    expect(host.acted).toHaveLength(1)
  })

  it('does not press it on no, and tells the assistant not to try again', async () => {
    host.inspection = { label: 'Send' }
    answer = false
    const r = await run('desktop_click', { x: 1, y: 1 })
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining('did not allow pressing “Send”') })
    expect(host.acted).toEqual([])
    expect(events('desktop.action').at(-1)?.event).toMatchObject({ ok: false, text: expect.stringContaining('not allowed') })
    expect(control.active('s1')).toBe(true)
  })

  it('does not ask about an ordinary button, a right click, or a key that presses nothing', async () => {
    host.inspection = { label: 'Open' }
    await run('desktop_click', { x: 1, y: 1 })
    host.inspection = { label: 'Delete' }
    await run('desktop_click', { x: 1, y: 1, button: 'right' })
    await run('desktop_key', { keys: 'ctrl+c' })
    await run('desktop_move', { x: 1, y: 1 })
    expect(cards).toHaveLength(1) // only the card that started control
    expect(host.acted).toHaveLength(4)
  })

  it('asks for Enter and Space as well, since they press what has the keyboard', async () => {
    host.inspection = { label: 'Submit order' }
    answer = false
    expect((await run('desktop_key', { keys: 'enter' })).isError).toBe(true)
    expect((await run('desktop_key', { keys: 'space' })).isError).toBe(true)
    expect(cards).toHaveLength(3)
    expect(host.acted).toEqual([])
  })

  it('shows on the bar that it is waiting for an answer while the question is open, and stops waiting after it', async () => {
    host.inspection = { label: 'Buy now' }
    let release: (v: boolean) => void = () => undefined
    let asked = 0
    control = new DesktopControl({
      enabled: () => true,
      host,
      askConsent: (sessionId, request) => {
        cards.push({ sessionId, ...request })
        asked++
        return new Promise<boolean>((resolve) => (release = resolve))
      },
      askDuration: async () => 20,
      never: () => [],
      pendingApprovals: () => 0,
      record: (sessionId, event) => log.push({ sessionId, event })
    })
    await grant()
    const p = control.call('s1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.minGapMs + 10)
    expect(host.bars.at(-1)?.paused).toBe(PAUSED_APPROVAL)
    release(true)
    expect((await p).isError).toBe(false)
    expect(host.bars.at(-1)?.paused).toBeNull()
  })

  it('does not end control when the person says no', async () => {
    host.inspection = { label: 'Delete' }
    answer = false
    await run('desktop_click', { x: 1, y: 1 })
    host.inspection = {}
    expect((await run('desktop_click', { x: 2, y: 2 })).isError).toBe(false)
  })
})

describe('the person’s own hand wins', () => {
  beforeEach(async () => grant())

  it('pauses when the person moved the mouse, shows it on the bar, and carries on after Continue with the same action', async () => {
    host.moved = 1
    const p = control.call('s1', 'desktop_click', { x: 4, y: 4 })
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.minGapMs + 10)
    expect(host.bars.at(-1)?.paused).toBe(PAUSED_MOUSE)
    expect(host.acted).toEqual([])
    control.resume()
    await vi.advanceTimersByTimeAsync(500)
    expect(await p).toMatchObject({ isError: false })
    expect(host.acted.map((a) => a.action)).toEqual([{ type: 'click', at: { x: 4, y: 4 }, button: 'left', count: 1 }])
    expect(host.bars.at(-1)?.paused).toBeNull()
    expect(events('desktop.action').map((e) => (e.event as { text: string }).text)).toEqual(['You moved the mouse: paused', 'You pressed Continue', 'Click at (4, 4)'])
    expect(events('desktop.action').slice(0, 2).map((e) => (e.event as { note?: boolean }).note)).toEqual([true, true])
  })

  it('makes the next calls wait while it is paused, and gives the agent a message if the person does not come back', async () => {
    host.moved = 1
    const first = control.call('s1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.minGapMs + 10)
    const second = control.call('s1', 'desktop_type', { text: 'a' })
    await vi.advanceTimersByTimeAsync(61_000)
    expect(await first).toMatchObject({ isError: true, text: expect.stringContaining('moved the mouse and has not pressed Continue') })
    // The second waited its turn, and then waits for its own minute.
    await vi.advanceTimersByTimeAsync(61_000)
    expect(await second).toMatchObject({ isError: true, text: expect.stringContaining('has not pressed Continue') })
    expect(host.acted).toEqual([])
    // Still paused: Continue is still what the person has to press.
    expect(host.bars.at(-1)?.paused).toBe(PAUSED_MOUSE)
    control.resume()
    expect((await run('desktop_click', { x: 1, y: 1 })).isError).toBe(false)
  })

  it('ends the wait when control ends', async () => {
    host.moved = 1
    const p = control.call('s1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.minGapMs + 10)
    control.stop('You pressed Stop.')
    expect(await p).toMatchObject({ isError: true, text: 'Control has ended.' })
    expect(host.acted).toEqual([])
  })

  it('ignores Continue when it is not paused', async () => {
    control.resume()
    expect(events('desktop.action')).toEqual([])
  })

  it('waits while a question in Celeste is open, and goes on when it is answered', async () => {
    pending = 1
    const p = control.call('s1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.minGapMs + 10)
    expect(host.acted).toEqual([])
    expect(host.bars.at(-1)?.paused).toBe(PAUSED_APPROVAL)
    pending = 0
    await vi.advanceTimersByTimeAsync(1000)
    expect(await p).toMatchObject({ isError: false })
    expect(host.acted).toHaveLength(1)
    expect(host.bars.at(-1)?.paused).toBeNull()
  })

  it('gives the agent a message when the question is still open after a minute', async () => {
    pending = 1
    const p = control.call('s1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(61_000)
    expect(await p).toMatchObject({ isError: true, text: expect.stringContaining('answer a question in Celeste') })
    expect(host.acted).toEqual([])
    expect(control.active('s1')).toBe(true)
  })

  it('does not count other chats’ questions', async () => {
    const seen: string[] = []
    control = new DesktopControl({
      enabled: () => true,
      host,
      askConsent: async () => true,
      askDuration: async () => 20,
      never: () => [],
      pendingApprovals: (sessionId) => {
        seen.push(sessionId)
        return sessionId === 'other' ? 5 : 0
      },
      record: (sessionId, event) => log.push({ sessionId, event })
    })
    await grant()
    expect((await run('desktop_click', { x: 1, y: 1 })).isError).toBe(false)
    expect(new Set(seen)).toEqual(new Set(['s1']))
  })
})

describe('how long, and the list of grants', () => {
  /** The minutes the person leaves the slider at; the card's own start when not set. */
  let length: number | undefined
  let kept: unknown[]
  const makeWith = () =>
    new DesktopControl({
      enabled: () => true,
      host,
      askConsent: async (sessionId, request) => {
        cards.push({ sessionId, ...request })
        return true
      },
      askDuration: async (sessionId, request) => {
        cards.push({ sessionId, ...request })
        return length ?? request.slider.value
      },
      never: () => [],
      logGrant: (entry) => kept.push(entry),
      pendingApprovals: () => 0,
      record: (sessionId, event) => log.push({ sessionId, event }),
      clock: () => 'noon'
    })
  beforeEach(() => {
    length = undefined
    kept = []
  })

  it('lasts 20 minutes unless the slider is moved', async () => {
    control = makeWith()
    const before = Date.now()
    await grant()
    const until = host.bars.at(-1)?.until as number
    expect(until).toBeGreaterThanOrEqual(before + 20 * 60_000)
    expect(until).toBeLessThan(before + 21 * 60_000)
  })

  it('lasts as long as the person set the slider to', async () => {
    length = 60
    control = makeWith()
    const before = Date.now()
    await grant()
    expect(cards[0]?.slider).toMatchObject({ min: 5, max: 120, value: 20 })
    expect(host.bars.at(-1)?.until).toBeGreaterThanOrEqual(before + 60 * 60_000)
    await vi.advanceTimersByTimeAsync(59 * 60_000)
    // Nothing was done for five minutes, which ends it whatever the length.
    expect(await control.call('s1', 'desktop_click', { x: 1, y: 1 })).toMatchObject({ isError: true, text: expect.stringContaining('nothing was done') })
  })

  it('can be given two hours at most', async () => {
    length = 120
    control = makeWith()
    const before = Date.now()
    await grant()
    expect(host.bars.at(-1)?.until).toBeGreaterThanOrEqual(before + 120 * 60_000)
    expect(host.bars.at(-1)?.until).toBeLessThan(before + 121 * 60_000)
    control.extend()
    await vi.advanceTimersByTimeAsync(1)
    // +15 min cannot take it past two hours from now.
    expect(host.bars.at(-1)?.until).toBeLessThanOrEqual(Date.now() + 120 * 60_000)
  })

  it('stays on for “until I stop it” as long as it is used, and still ends after five minutes of nothing', async () => {
    length = 720
    control = makeWith()
    await grant()
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(4 * 60_000)
      expect((await run('desktop_click', { x: 1, y: 1 })).isError).toBe(false)
    }
    expect(control.active('s1')).toBe(true)
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(await control.call('s1', 'desktop_click', { x: 1, y: 1 })).toMatchObject({ isError: true, text: expect.stringContaining('nothing was done') })
  })

  it('does not shorten a long grant when +15 min is pressed', async () => {
    length = 60
    control = makeWith()
    await grant()
    const before = host.bars.at(-1)?.until as number
    control.extend()
    await vi.advanceTimersByTimeAsync(1)
    expect(host.bars.at(-1)?.until).toBe(before)
  })

  it('adds time when +15 min is pressed late in a short grant', async () => {
    length = 5
    control = makeWith()
    await grant()
    const before = host.bars.at(-1)?.until as number
    control.extend()
    await vi.advanceTimersByTimeAsync(1)
    expect(host.bars.at(-1)?.until).toBeGreaterThan(before)
  })

  it('asks for the whole screen on the card, with the warning and the way out, and names a window without the length', async () => {
    host.windowList = [{ id: 10, title: 'notes.txt - Notepad', app: 'notepad', focused: true }]
    control = makeWith()
    await control.call('s1', 'desktop_request_control', { reason: 'x' })
    expect(cards[0]?.title).toBe('Let the assistant control this computer')
    expect(cards[0]?.detail).toContain('ask it to work in one window')
    control.stop('done')
    await control.call('s1', 'desktop_request_control', { reason: 'x', window: 'notepad' })
    expect(cards[1]?.title).toBe('Let the assistant use “notes.txt - Notepad”')
  })

  it('keeps a record of each grant when it ends: when, why, what it could use, how long, how many actions, how it ended', async () => {
    host.windowList = [{ id: 10, title: 'notes.txt - Notepad', app: 'notepad', focused: true }]
    control = makeWith()
    const start = Date.now()
    await control.call('s1', 'desktop_request_control', { reason: 'Save the note', window: 'notepad' })
    await run('desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    control.stop('You pressed Stop.')
    control.stop('again')
    expect(kept).toEqual([{ at: start, sessionId: 's1', reason: 'Save the note', scope: 'only the window “notes.txt - Notepad” (notepad)', ms: expect.any(Number), actions: 1, why: 'You pressed Stop.' }])
    expect((kept[0] as { ms: number }).ms).toBeGreaterThanOrEqual(2 * 60_000)
  })

  it('ends normally when keeping the record fails', async () => {
    control = new DesktopControl({
      enabled: () => true,
      host,
      askConsent: async () => true,
      askDuration: async () => 20,
      never: () => [],
      logGrant: () => {
        throw new Error('disk full')
      },
      pendingApprovals: () => 0,
      record: (sessionId, event) => log.push({ sessionId, event })
    })
    await grant()
    control.stop('done')
    expect(control.active()).toBe(false)
    expect(events('desktop.ended')).toHaveLength(1)
  })
})

describe('a helper (docs/plans/SUB_AGENTS_PLAN.md, D15)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    host = new FakeHost()
    enabled = true
    answer = true
    chosen = undefined
    cards = []
    log = []
    neverList = []
    pending = 0
    control = make()
  })
  afterEach(() => vi.useRealTimers())

  it('is told to ask the assistant that started it, for every tool, and no card is shown', async () => {
    const refusal = { text: 'This is not available to a helper. Ask the assistant that started you to do it.', isError: true }
    expect(await control.call('helper-1', 'desktop_request_control', { reason: 'Change the default browser' })).toEqual(refusal)
    expect(await control.call('helper-1', 'desktop_screenshot', {})).toEqual(refusal)
    expect(await control.call('helper-1', 'desktop_release_control', {})).toEqual(refusal)
    expect(cards).toEqual([])
    expect(control.active()).toBe(false)
    // A chat of the person's still asks.
    expect((await control.call('s1', 'desktop_request_control', { reason: 'Change the default browser' })).isError).toBe(false)
    expect(cards).toHaveLength(1)
  })
})

describe('a person who controls a window themself (docs/plans/VOICE_CONTROL_PLAN.md)', () => {
  const scope = { kind: 'window', id: 7, title: 'Mail', app: 'mail' } as const
  const thing = (name: string, over: Partial<NamedThing> = {}): NamedThing => ({ id: 1, name, x: 100, y: 50, ...over })
  const screenOf = (...things: NamedThing[]) => ({ ok: true as const, things })
  let asked: string[]
  let says: boolean
  let ends: string[]
  let over: AbortController
  const person = (): Person => ({
    state: { kind: 'ready' },
    ask: async (name, question) => {
      asked.push(question ?? name)
      return says
    },
    ended: (why) => {
      ends.push(why)
      return `${why} Bye.`
    }
  })
  const begin = (minutes = 20) => control.startByPerson('voice-1', scope, minutes, person())
  async function press(t: NamedThing, seen = screenOf(t)) {
    host.seen = host.seen.length ? host.seen : [seen]
    const p = control.doFor('voice-1', { do: 'press', thing: t }, seen, over.signal)
    await vi.advanceTimersByTimeAsync(2_000)
    return p
  }
  beforeEach(() => {
    asked = []
    says = true
    ends = []
    over = new AbortController()
  })

  it('the question says which row a button is in', async () => {
    await begin()
    says = false
    await press(thing('Delete', { of: 'Offer 2' }))
    expect(asked).toEqual(['Press “Delete” for “Offer 2”?'])
    expect(host.acted).toEqual([])
  })

  describe('with a list that is a moment old', () => {
    const go = async (t: NamedThing, seen: Extract<NamesResult, { ok: true }>, deed: Partial<Extract<Deed, { do: 'press' }>> = {}) => {
      const p = control.doFor('voice-1', { do: 'press', thing: t, still: true, ...deed }, seen, over.signal)
      await vi.advanceTimersByTimeAsync(2_000)
      return p
    }

    it('one look under the mouse is enough, and the window is not read again', async () => {
      await begin()
      host.inspection = { label: 'Reply ' }
      host.seen = [screenOf()]
      expect(await go(thing('Reply'), screenOf(thing('Reply')))).toEqual({ ok: true })
      expect(host.acted.map((a) => a.action)).toEqual([expect.objectContaining({ type: 'click', at: { x: 100, y: 50 } })])
    })

    it('the first click of a request comes at once, without the pause that slows an assistant', async () => {
      await begin()
      host.inspection = { label: 'Reply' }
      await control.namesFor('voice-1', true, true)
      const p = control.doFor('voice-1', { do: 'press', thing: thing('Reply'), still: true }, screenOf(thing('Reply')), over.signal)
      await vi.advanceTimersByTimeAsync(5)
      expect(host.acted).toHaveLength(1)
      expect(await p).toEqual({ ok: true })
    })

    it('something else there, or two of one name: it is looked for, and clicked where it is now', async () => {
      await begin()
      const moved = screenOf(thing('Reply', { y: 90 }))
      host.inspection = { label: 'Archive' }
      host.seen = [moved]
      expect(await go(thing('Reply'), screenOf(thing('Reply')))).toEqual({ ok: true })
      expect(host.acted.at(-1)?.action).toMatchObject({ at: { x: 100, y: 90 } })
      const two = [thing('More'), thing('More', { id: 2, y: 80 })]
      host.inspection = { label: 'More' }
      host.seen = [screenOf(thing('More', { y: 70 }), thing('More', { id: 2, y: 100 }))]
      expect(await go(two[1] as NamedThing, screenOf(...two))).toEqual({ ok: true })
      expect(host.acted.at(-1)?.action).toMatchObject({ at: { x: 100, y: 100 } })
    })

    it('when it has gone nothing is clicked, and whoever asked is told that the list is old', async () => {
      await begin()
      host.inspection = {}
      host.seen = [screenOf(thing('Other'))]
      expect(await go(thing('Reply'), screenOf(thing('Reply')))).toMatchObject({ ok: false, why: 'stale' })
      expect(host.acted).toEqual([])
    })

    it('what is asked about first is looked for again after the answer', async () => {
      await begin()
      host.inspection = { label: 'Send' }
      host.seen = [screenOf(thing('Send', { y: 200 }))]
      expect(await go(thing('Send'), screenOf(thing('Send')))).toEqual({ ok: true })
      expect(asked).toEqual(['Send'])
      expect(host.acted.at(-1)?.action).toMatchObject({ at: { x: 100, y: 200 } })
    })
  })

  it('starts without a card, for the window they chose, and the bar is theirs', async () => {
    expect(await begin()).toBeNull()
    expect(cards).toEqual([])
    expect(host.bars).toEqual([expect.objectContaining({ sessionId: 'voice-1', scope, voice: { kind: 'ready' }, until: Date.now() + 20 * 60_000 })])
    control.showPerson('voice-1', { kind: 'working', heard: 'open mail', done: [] })
    expect(host.bars.at(-1)?.voice).toEqual({ kind: 'working', heard: 'open mail', done: [] })
    control.showPerson('voice-2', { kind: 'ready' })
    expect(host.bars).toHaveLength(2)
    expect(control.watchable()).toBe(false)
  })

  describe('writing, scrolling and keys', () => {
    const search = thing('Search', { field: true })
    const message = thing('Message Dana', { field: true })
    const tour = thing('Summer tour', { id: 3 })
    async function does(deed: Deed) {
      const seen = screenOf(search, message, tour)
      host.seen = [seen]
      const p = control.doFor('voice-1', deed, seen, over.signal)
      await vi.advanceTimersByTimeAsync(3_000)
      return p
    }
    const did = () => host.acted.map(({ action: a }) => (a.type === 'click' ? `${a.count === 2 ? 'double ' : ''}${a.button} click` : a.type === 'type' ? a.text : a.type === 'key' ? a.keys : a.type))
    beforeEach(async () => {
      await begin()
      host.inspection = { password: false, value: '' }
    })

    it('asks what belongs to the computer itself only with all of it, and says when Windows does not know', async () => {
      const battery: Deed = { do: 'device', ask: { what: 'battery' } }
      expect(await does(battery)).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.notDevice })
      expect(host.devices).toEqual([])
      control.stop('')
      await control.startByPerson('voice-1', { kind: 'screen' }, 20, person())
      expect(await does(battery)).toEqual({ ok: true, facts: { percent: 80 } })
      host.facts = null
      expect(await does({ do: 'device', ask: { what: 'volume', to: 30 } })).toMatchObject({ ok: false, why: 'missing', told: expect.stringContaining('Go the way through the programs') })
      expect(host.devices).toEqual([{ what: 'battery' }, { what: 'volume', to: 30 }])
      expect([asked, did()]).toEqual([[], []])
    })

    it('takes the words of an old search away when nothing is to be written, and leaves an empty field alone', async () => {
      host.inspection = { password: false, value: 'an old search' }
      expect(await does({ do: 'write', thing: search, text: '', enter: false, replace: true })).toEqual({ ok: true })
      expect(did()).toEqual(['left click', 'ctrl+a', 'delete'])
      expect(asked).toEqual([])
      host.acted.length = 0
      host.inspection = { password: false, value: '' }
      expect(await does({ do: 'write', thing: search, text: '', enter: false, replace: true })).toEqual({ ok: true })
      expect(did()).toEqual(['left click'])
    })

    it('searches without a question, and an old search makes room', async () => {
      host.inspection = { password: false, value: 'an old search' }
      expect(await does({ do: 'write', thing: search, text: 'Miles\nDavis', enter: true, replace: false })).toEqual({ ok: true })
      expect(did()).toEqual(['left click', 'ctrl+a', 'Miles Davis', 'enter'])
      expect(asked).toEqual([])
    })

    it('asks before Enter in any other field, and a no writes nothing', async () => {
      says = false
      expect(await does({ do: 'write', thing: message, text: 'On my way', enter: true, replace: false })).toMatchObject({ ok: false, why: 'stopped', text: 'Nothing was written in “Message Dana”.' })
      expect(asked).toEqual(['Write “On my way” in “Message Dana” and press Enter?'])
      expect(did()).toEqual([])
      says = true
      expect(await does({ do: 'write', thing: message, text: 'On my way', enter: true, replace: false })).toEqual({ ok: true })
      expect(did()).toEqual(['left click', 'On my way', 'enter'])
    })

    it('adds to words that are there, and replaces them only after a yes', async () => {
      host.inspection = { password: false, value: 'My own words' }
      await does({ do: 'write', thing: message, text: 'more', enter: false, replace: false })
      expect(did()).toEqual(['left click', 'ctrl+end', 'more'])
      host.acted = []
      says = false
      expect(await does({ do: 'write', thing: message, text: 'other', enter: false, replace: true })).toMatchObject({ ok: false })
      expect(asked).toEqual(['Replace what is in “Message Dana” with “other”?'])
      expect(did()).toEqual(['left click'])
    })

    it('never writes in a password field, whatever the list said', async () => {
      host.inspection = { password: true }
      expect(await does({ do: 'write', thing: search, text: 'hello', enter: true, replace: false })).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.password })
      expect(did()).toEqual(['left click'])
    })

    it('does not write it twice when the person opens their field in between', async () => {
      const act = host.act.bind(host)
      host.act = async (a) => (a.type === 'key' ? { ok: false, reason: 'writing', writing: true } : act(a))
      expect(await does({ do: 'write', thing: search, text: 'jazz', enter: true, replace: false })).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.noEnter })
      expect(did()).toEqual(['left click', 'jazz'])
    })

    it('asks before keys that do something, and scrolls and moves around without', async () => {
      expect(await does({ do: 'scroll', at: { x: 5, y: 6 }, down: true })).toEqual({ ok: true })
      expect(await does({ do: 'keys', keys: 'escape', name: 'Escape', asks: false })).toEqual({ ok: true })
      says = false
      expect(await does({ do: 'keys', keys: 'ctrl+s', name: 'Ctrl+S', asks: true })).toMatchObject({ ok: false, text: '“Ctrl+S” was not pressed.' })
      expect(did()).toEqual(['scroll', 'escape'])
      expect(asked).toEqual(['Ctrl+S'])
    })

    it('opens with a double click, and asks about Delete all the same', async () => {
      await does({ do: 'press', thing: tour, how: 'double' })
      host.seen = []
      const t = thing('Delete')
      await press(t)
      expect(did()).toEqual(['double left click', 'left click'])
      expect(asked).toEqual(['Delete'])
    })
  })

  it('does not start when it is switched off, does not work here, or the bar will not open', async () => {
    enabled = false
    expect(await begin()).toMatch(/switched off/)
    enabled = true
    host.unsupportedReason = 'Windows only.'
    expect(await begin()).toBe('Windows only.')
    host.unsupportedReason = null
    host.barFails = true
    expect(await begin()).toBe('the bar would not open')
    expect(control.active()).toBe(false)
  })

  it('one at a time: not while an assistant has the screen, and an assistant not while the person has it', async () => {
    await grant()
    expect(control.watchable()).toBe(true)
    expect(await begin()).toMatch(/An assistant is using/)
    control.stop('done')
    expect(await begin()).toBeNull()
    expect(await begin()).toMatch(/already/)
    expect(await control.call('s1', 'desktop_request_control', { reason: 'x' })).toMatchObject({ isError: true, text: expect.stringContaining('The user is controlling a window') })
    expect(cards).toHaveLength(1) // the card of the assistant that had it before
  })

  it('not while an assistant’s card is open, and the card does not come when the person was quicker', async () => {
    let yes: (minutes: number | null) => void = () => undefined
    const deps = { enabled: () => true, host, askConsent: async () => true, never: () => [], pendingApprovals: () => 0, record: () => undefined }
    let opened = 0
    control = new DesktopControl({ ...deps, askDuration: () => (opened++, new Promise((r) => (yes = r))) })
    const card = control.call('s1', 'desktop_request_control', { reason: 'x' })
    await vi.advanceTimersByTimeAsync(10)
    expect(await begin()).toMatch(/An assistant is asking/)
    yes(null)
    expect((await card).isError).toBe(true)
    // The person starts while the windows for the card are being read.
    let list: (w: WindowInfo[]) => void = () => undefined
    host.windows = () => new Promise((r) => (list = r))
    const late = control.call('s2', 'desktop_request_control', { reason: 'x', window: 'mail' })
    await vi.advanceTimersByTimeAsync(10)
    expect(await begin()).toBeNull()
    list([{ id: 7, title: 'Mail', app: 'mail', focused: true }])
    expect(await late).toMatchObject({ isError: true, text: expect.stringContaining('The user is controlling a window') })
    expect(opened).toBe(1)
  })

  it('gives an assistant nothing: no tool starts it, and no chat has its id', async () => {
    await begin()
    expect(control.list().map((t) => t.name).join()).not.toMatch(/voice|person/)
    expect(await run('desktop_click', { x: 1, y: 1 })).toMatchObject({ isError: true, text: expect.stringContaining('You do not have control') })
    expect(host.acted).toEqual([])
  })

  it('presses the thing where it is, without asking about an ordinary one', async () => {
    await begin()
    expect(await press(thing('Inbox'))).toEqual({ ok: true })
    expect(host.acted.map((a) => a.action)).toEqual([{ type: 'click', at: { x: 100, y: 50 }, button: 'left', count: 1 }])
    expect(asked).toEqual([])
  })

  it('waits until a sliding screen stands still, and presses it there', async () => {
    await begin()
    host.seen = [300, 200, 120, 100].map((x) => screenOf(thing('Inbox', { x })))
    expect(await press(thing('Inbox', { x: 400 }))).toEqual({ ok: true })
    expect(host.acted[0]?.action).toMatchObject({ at: { x: 100, y: 50 } })
  })

  it('does not press what has gone, or what it cannot tell apart any more', async () => {
    await begin()
    for (const now of [screenOf(thing('Other')), screenOf(thing('Inbox'), thing('Inbox', { id: 2, y: 90 }))]) {
      host.seen = [now]
      expect(await press(thing('Inbox'))).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.gone('Inbox') })
    }
    expect(host.acted).toEqual([])
  })

  it('asks before Send, by the name of the thing and by what is really under the mouse', async () => {
    await begin()
    says = false
    expect(await press(thing('Send'))).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.saidNo('Send') })
    host.inspection = { label: 'Delete all' }
    host.seen = []
    expect(await press(thing('Next'))).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.saidNo('Delete all') })
    expect(host.acted).toEqual([])
    says = true
    expect(await press(thing('Next'))).toEqual({ ok: true })
    expect(asked).toEqual(['Send', 'Delete all', 'Delete all'])
    expect(cards).toEqual([]) // never in a chat
  })

  it('asks about OK in a dialog only', async () => {
    await begin()
    await press(thing('OK'))
    expect(asked).toEqual([])
    host.seen = []
    await press(thing('OK', { dialog: true }))
    expect(asked).toEqual(['OK'])
  })

  it('stops, and does not pause, when they moved the mouse', async () => {
    await begin()
    host.moved = 1
    expect(await press(thing('Inbox'))).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.mouseMoved })
    expect(host.bars.at(-1)?.paused).toBeNull()
    expect(await press(thing('Inbox'))).toEqual({ ok: true })
  })

  it('says when something is in front, and when the field has the keyboard', async () => {
    await begin()
    host.result = { ok: false, reason: 'long words for an assistant', outside: true }
    expect(await press(thing('Inbox'))).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.covered('Inbox') })
    host.result = { ok: false, reason: 'long words for an assistant', away: true }
    expect(await press(thing('Inbox'))).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.otherWindow })
    host.result = { ok: false, reason: VOICE_TEXT.admin }
    expect(await press(thing('Inbox'))).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.admin })
    host.result = { ok: false, reason: 'x', writing: true }
    expect(await press(thing('Inbox'))).toMatchObject({ ok: false, why: 'writing' })
  })

  it('presses nothing for a command that is over, also when it ends while the question is open', async () => {
    await begin()
    over.abort()
    expect(await press(thing('Inbox'))).toMatchObject({ ok: false, why: 'ended' })
    over = new AbortController()
    const mine = person()
    control.stop('x')
    await control.startByPerson('voice-1', scope, 20, { ...mine, ask: async () => (over.abort(), true) })
    expect(await press(thing('Send'))).toMatchObject({ ok: false, why: 'ended' })
    expect(host.acted).toEqual([])
  })

  it('presses nothing after Stop, and tells the bar the last words', async () => {
    await begin()
    const t = thing('Inbox')
    host.seen = [screenOf(t)]
    const p = control.doFor('voice-1', { do: 'press', thing: t }, screenOf(t), over.signal)
    control.stop('You pressed Stop.')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await p).toMatchObject({ ok: false, why: 'ended' })
    expect(host.acted).toEqual([])
    expect(ends).toEqual(['You pressed Stop.'])
    expect(host.lasts).toEqual(['You pressed Stop. Bye.'])
    expect(await control.namesFor('voice-1', true)).toEqual({ ok: false, closed: true })
  })

  describe('from their phone', () => {
    let held: (VoiceState | null)[]
    const from = (state: VoiceState = { kind: 'working', heard: 'open mail', done: [] }): Person => ({ ...person(), state, by: 'Galaxy S24', held: (s) => void held.push(s) })
    const waiting = { kind: 'paused', heard: 'open mail', text: VOICE_TEXT.theirMouse, go: 'continue' }
    const later = () => vi.advanceTimersByTimeAsync(2_000)
    beforeEach(async () => {
      held = []
      expect(await control.startByPerson('voice-1', scope, 20, from())).toBeNull()
    })

    it('the bar says which phone it is, the list of grants too, and that phone may watch', () => {
      expect(host.bars.at(-1)).toMatchObject({ by: 'Galaxy S24', voice: { kind: 'working' } })
      expect(log[0]?.event).toMatchObject({ type: 'desktop.started', reason: 'You, from Galaxy S24' })
      expect(control.watchable()).toBe(true)
    })

    it('a moved mouse waits for Continue, and then the same thing is pressed', async () => {
      host.moved = 1
      const t = thing('Inbox')
      host.seen = [screenOf(t)]
      const p = control.doFor('voice-1', { do: 'press', thing: t }, screenOf(t), over.signal)
      await later()
      expect(host.acted).toEqual([])
      expect(host.bars.at(-1)).toMatchObject({ paused: PAUSED_MOUSE, voice: waiting })
      expect(held).toEqual([waiting])
      control.resume()
      await later()
      expect(await p).toEqual({ ok: true })
      expect(host.acted).toHaveLength(1)
      expect(held.at(-1)).toBeNull()
      expect(host.bars.at(-1)).toMatchObject({ paused: null, voice: { kind: 'working' } })
    })

    it('after Continue it asks about Send once more, because something else can be there now', async () => {
      host.moved = 1
      const t = thing('Send')
      host.seen = [screenOf(t)]
      const p = control.doFor('voice-1', { do: 'press', thing: t }, screenOf(t), over.signal)
      await later()
      expect(asked).toEqual(['Send'])
      says = false
      control.resume()
      await later()
      expect(await p).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.saidNo('Send') })
      expect(asked).toEqual(['Send', 'Send'])
      expect(host.acted).toEqual([])
    })

    it('what is written already is not written twice', async () => {
      host.inspection = { password: false, value: '' }
      const act = host.act.bind(host)
      host.act = async (a) => (a.type === 'key' ? { ok: false, reason: 'moved', moved: true } : act(a))
      const t = thing('Search', { field: true })
      host.seen = [screenOf(t)]
      const p = control.doFor('voice-1', { do: 'write', thing: t, text: 'jazz', enter: true, replace: false }, screenOf(t), over.signal)
      await later()
      expect(await p).toEqual({ ok: false, why: 'stopped', text: VOICE_TEXT.noEnter })
      expect(host.acted.filter((a) => a.action.type === 'type')).toHaveLength(1)
    })

    it('the window is not taken from somebody who is at the computer, until Continue', async () => {
      host.seen = [{ ok: false, closed: false, moved: true }, screenOf(thing('Inbox'))]
      const p = control.namesFor('voice-1', true)
      await later()
      expect(host.begun).toBe(1)
      expect(held).toEqual([waiting])
      control.resume()
      await later()
      expect(await p).toMatchObject({ ok: true })
      expect(host.begun).toBe(2)
    })

    it('waits no longer when it is stopped, or when they ask for something else', async () => {
      host.moved = 2
      const t = thing('Inbox')
      host.seen = [screenOf(t)]
      const go = (signal: AbortSignal) => control.doFor('voice-1', { do: 'press', thing: t }, screenOf(t), signal)
      const first = go(over.signal)
      await later()
      over.abort()
      await later()
      expect(await first).toMatchObject({ ok: false, why: 'ended' })
      // It is still paused, so the next one waits as well.
      const second = go(new AbortController().signal)
      await later()
      expect(host.acted).toEqual([])
      control.stop('Stopped on Galaxy S24.')
      await later()
      expect(await second).toMatchObject({ ok: false, why: 'ended' })
      expect(host.acted).toEqual([])
      expect(ends).toEqual(['Stopped on Galaxy S24.'])
    })
  })

  it('ends when the window was closed, and when the time runs out', async () => {
    await begin()
    host.seen = [{ ok: false, closed: true }]
    await control.namesFor('voice-1', false)
    expect(ends).toEqual([VOICE_TEXT.windowClosed])
    await begin(1) // shorter than the slider allows
    await vi.advanceTimersByTimeAsync(DESKTOP_SLIDER.min * 60_000 + 10)
    expect(ends).toEqual([VOICE_TEXT.windowClosed, 'The time ran out.'])
  })
})

describe('several things in one call', () => {
  /** A call of desktop_do, with enough time for all of it. */
  const all = async (steps: unknown[], more: object = {}, ms = 20_000) => {
    const p = control.call('s1', 'desktop_do', { steps, ...more })
    await vi.advanceTimersByTimeAsync(ms)
    return p
  }
  beforeEach(() => grant())

  it('does them in order, says how each went, and shows the screen once at the end', async () => {
    host.named = { 'New event': { x: 40, y: 50 } }
    const r = await all([{ do: 'click', name: 'New event' }, { do: 'type', text: 'Dentist' }, { do: 'key', keys: 'tab' }, { do: 'scroll', x: 300, y: 400, direction: 'down' }, { do: 'wait', seconds: 0.5 }])
    expect(r.isError).toBe(false)
    expect(host.acted.map((a) => a.action)).toEqual([
      { type: 'click', at: { x: 40, y: 50 }, button: 'left', count: 1 },
      { type: 'type', text: 'Dentist' },
      { type: 'key', keys: 'tab' },
      { type: 'scroll', at: { x: 300, y: 400 }, dx: 0, dy: 3 }
    ])
    expect(r.text.split('\n').slice(0, 5).map((l) => l.slice(0, 2))).toEqual(['1.', '2.', '3.', '4.', '5.'])
    expect(r.text).toContain('(“New event”)')
    expect(r.image).toEqual({ mime: 'image/jpeg', data: 'AAAA' })
    expect(host.shots).toBe(1)
  })

  it('stops at the first that does not work, and says what was not done', async () => {
    const r = await all([{ do: 'type', text: 'a' }, { do: 'click', name: 'Nowhere' }, { do: 'type', text: 'b' }, { do: 'type', text: 'c' }])
    expect(r.isError).toBe(true)
    expect(r.text).toContain('2. Nothing called “Nowhere” is there.')
    expect(r.text).toContain('The 2 steps after it were not done.')
    expect(host.acted).toHaveLength(1)
    // It still sees the screen, to find out why.
    expect(r.image).toBeDefined()
  })

  it('waits for a name that a step before it brings up', async () => {
    setTimeout(() => (host.named['Save as'] = { x: 7, y: 8 }), 1_500)
    const r = await all([{ do: 'key', keys: 'f12' }, { do: 'click', name: 'Save as' }])
    expect(r.isError).toBe(false)
    expect(host.acted.at(-1)?.action).toMatchObject({ type: 'click', at: { x: 7, y: 8 } })
    expect(host.looked.length).toBeGreaterThan(3)
  })

  it('takes the numbers of the list from before the first step, since a step can change the screen', async () => {
    await all([{ do: 'click', id: 4 }, { do: 'double_click', id: 5 }, { do: 'right_click', id: 4 }])
    expect(host.resolved).toEqual([4, 5])
    expect(host.acted.map((a) => a.action)).toMatchObject([{ button: 'left', count: 1 }, { button: 'left', count: 2 }, { button: 'right', count: 1 }])
  })

  it('holds every step to the rules of a call of its own: a second yes, no passwords, no blocked keys', async () => {
    host.inspection = { label: 'Delete everything' }
    answer = false
    const r = await all([{ do: 'click', x: 1, y: 1 }, { do: 'type', text: 'x' }])
    expect(cards.at(-1)?.title).toContain('Delete everything')
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining('the user did not allow') })
    host.inspection = { password: true }
    expect((await all([{ do: 'type', text: 'hunter2' }])).text).toContain('password field')
    host.inspection = {}
    expect((await all([{ do: 'key', keys: 'ctrl+alt+escape' }])).isError).toBe(true)
    expect(host.acted).toEqual([])
  })

  it('gives back what was asked for: the list, both, or nothing', async () => {
    const step = [{ do: 'key', keys: 'tab' }]
    const list = await all(step, { look: 'list' })
    expect(list.image).toBeUndefined()
    expect(list.text).toContain('1: button “Save” at 640,360')
    const both = await all(step, { look: 'both' })
    expect(both.image).toBeDefined()
    expect(both.text).toContain('1: button “Save”')
    const shots = host.shots
    expect((await all(step, { look: 'none' })).image).toBeUndefined()
    expect(host.shots).toBe(shots)
  })

  describe('on a computer that can tell when the screen is ready', () => {
    /** What was asked for, in order, and how long it takes to be ready. */
    let asked: string[]
    let ready: number
    beforeEach(() => {
      asked = []
      ready = 1_900
      Object.assign(host, {
        mark: async () => void asked.push('mark'),
        settle: async (most: number) => {
          asked.push(`settle ${most}`)
          const ms = Math.min(ready, most)
          await new Promise((r) => setTimeout(r, ms))
          return { ms, still: ready < most }
        }
      })
    })

    it('a wait is over when it stands still, and it was looked at before the click', async () => {
      host.named = { Orders: { x: 4, y: 5 } }
      const from = Date.now()
      let ended = 0
      const p = control.call('s1', 'desktop_do', { steps: [{ do: 'click', name: 'Orders' }, { do: 'wait', seconds: 6 }] }).then((r) => ((ended = Date.now()), r))
      await vi.advanceTimersByTimeAsync(10_000)
      const r = await p
      expect(asked).toEqual(['mark', 'settle 6000'])
      expect(r.text).toContain('Waited 1.9 seconds: the screen stands still.')
      expect(ended - from).toBeLessThan(2_600)
    })

    it('waits all of it when something goes on moving, and exactly as long as it is told for a second or less', async () => {
      ready = 60_000
      expect((await all([{ do: 'wait', seconds: 3 }])).text).toContain('Waited 3 seconds.')
      asked = []
      expect((await all([{ do: 'wait', seconds: 1 }])).text).toContain('Waited 1 seconds.')
      expect(asked).toEqual([])
    })

    it('Stop ends such a wait at once', async () => {
      ready = 60_000
      const p = control.call('s1', 'desktop_do', { steps: [{ do: 'wait', seconds: 9 }, { do: 'type', text: 'b' }] })
      await vi.advanceTimersByTimeAsync(500)
      control.stop('You pressed Stop.')
      await vi.advanceTimersByTimeAsync(50)
      expect(await p).toMatchObject({ isError: true })
      expect(host.acted).toEqual([])
    })

    it('waits as before when it cannot tell after all', async () => {
      Object.assign(host, { settle: async () => Promise.reject(new Error('no picture')) })
      expect((await all([{ do: 'wait', seconds: 2 }])).text).toContain('Waited 2 seconds.')
    })

    it('a program and a page are shown when they are ready, and it says whether they are', async () => {
      const p = control.call('s1', 'desktop_open', { address: 'https://mail.example.com/' })
      await vi.advanceTimersByTimeAsync(3_000)
      expect((await p).text).toMatch(/^mail\.example\.com is open in window 9, “Inbox” \(msedge\)\.\n/)
      expect(asked).toEqual(['mark', 'settle 6000'])
      ready = 60_000
      const q = control.call('s1', 'desktop_open', { name: 'Calculator' })
      await vi.advanceTimersByTimeAsync(8_000)
      expect((await q).text).toContain('It may still be loading.')
    })
  })

  it('does not go on for longer than one call may take', async () => {
    const r = await all(Array.from({ length: 8 }, () => ({ do: 'wait', seconds: 10 })), {}, 70_000)
    expect(r.isError).toBe(false)
    expect(r.text).toMatch(/The time for one call is up, so the last 3 steps were not done/)
  })

  it('does nothing more once the person has pressed Stop', async () => {
    const p = control.call('s1', 'desktop_do', { steps: [{ do: 'type', text: 'a' }, { do: 'wait', seconds: 5 }, { do: 'type', text: 'b' }] })
    await vi.advanceTimersByTimeAsync(1_000)
    control.stop('You pressed Stop.')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await p).toMatchObject({ isError: true, text: expect.stringContaining('Control has ended.') })
    expect(host.acted).toHaveLength(1)
  })

  it('refuses what makes no sense, and more steps than one call may have', async () => {
    expect((await all([])).isError).toBe(true)
    expect((await all([{ do: 'format' }])).isError).toBe(true)
    expect((await all(Array.from({ length: DESKTOP_LIMITS.maxSteps + 1 }, () => ({ do: 'wait' })))).isError).toBe(true)
    expect((await all([{ do: 'click' }])).text).toContain('Give a name, an id from desktop_elements, or both x and y.')
  })
})

describe('opening an address in their own browser', () => {
  const open = async (args: Record<string, unknown>) => {
    const p = control.call('s1', 'desktop_open', args)
    await vi.advanceTimersByTimeAsync(3_000)
    return p
  }

  it('shows the window that came, and the chat says only which site', async () => {
    await grant()
    const r = await open({ address: 'https://mail.example.com/#search/hotel' })
    expect(host.addresses).toEqual(['https://mail.example.com/#search/hotel'])
    expect(r).toMatchObject({ isError: false, image: { data: 'AAAA' } })
    expect(r.text).toMatch(/^mail\.example\.com is opening in window 9, “Inbox” \(msedge\)/)
    expect(events('desktop.action').map((l) => (l.event as { text: string }).text)).toEqual(['Open mail.example.com in the browser'])
  })

  it('opens nothing but full addresses of the web, without a password in them, and one thing at a time', async () => {
    await grant()
    for (const address of ['mail.example.com', 'file:///C:/x.html', 'javascript:alert(1)', 'ms-settings:display', 'https://me:secret@example.com/']) expect([address, (await open({ address })).isError]).toEqual([address, true])
    expect((await open({ address: 'https://example.com', name: 'Calculator' })).isError).toBe(true)
    expect((await open({})).isError).toBe(true)
    expect([host.addresses, host.opened]).toEqual([[], []])
  })

  it('says why it did not come', async () => {
    await grant()
    host.opens = { ok: false, reason: 'No window of a browser was seen.' }
    expect(await open({ address: 'https://example.com' })).toMatchObject({ isError: true, text: 'No window of a browser was seen.' })
  })
})

describe('opening a program', () => {
  const open = async (name = 'Calculator') => {
    const p = control.call('s1', 'desktop_open', { name })
    await vi.advanceTimersByTimeAsync(2_000)
    return p
  }

  it('starts it and shows what came', async () => {
    await grant()
    const r = await open()
    expect(host.opened).toEqual(['calc'])
    expect(r).toMatchObject({ isError: false, image: { data: 'AAAA' } })
    expect(r.text).toMatch(/^“Calculator” is open: window 5, “Calculator” \(calculatorapp\)/)
    expect(events('desktop.action').map((l) => (l.event as { text: string }).text)).toEqual(['Open “Calculator”'])
  })

  it('says when there is none, and when it did not open', async () => {
    await grant()
    host.programResult = { ok: false, reason: 'No program called “Foo” is in the Start menu.' }
    expect(await open('Foo')).toMatchObject({ isError: true, text: expect.stringContaining('No program called') })
    expect(host.opened).toEqual([])
    host.programResult = { ok: true, id: 'x', name: 'X' }
    host.openResult = { ok: false, reason: 'No window came.' }
    expect(await open('X')).toMatchObject({ isError: true, text: 'No window came.' })
  })

  it('asks before one whose name says that it changes something', async () => {
    await grant()
    answer = false
    host.programResult = { ok: true, id: 'gone', name: 'Uninstall Notes' }
    expect(await open('Uninstall Notes')).toMatchObject({ isError: true, text: expect.stringContaining('did not allow') })
    expect(host.opened).toEqual([])
  })

  it('asks before one that takes commands: those would get past every other question', async () => {
    await grant()
    answer = false
    for (const name of ['Windows PowerShell', 'Command Prompt', 'Terminal', 'Git Bash', 'Run', 'Registry Editor', 'Ubuntu 24.04 LTS']) {
      host.programResult = { ok: true, id: name, name }
      expect(await open(name), name).toMatchObject({ isError: true, text: expect.stringContaining('did not allow') })
    }
    expect(host.opened).toEqual([])
    for (const name of ['Calculator', 'Prune Photos', 'Runner', 'Cashbash']) {
      host.programResult = { ok: true, id: name, name }
      expect((await open(name)).isError, name).toBe(false)
    }
  })

  it('is refused when only a window was given, and without control', async () => {
    expect((await open()).isError).toBe(true)
    host.windowList = [{ id: 7, title: 'Mail', app: 'mail', focused: true }]
    await control.call('s1', 'desktop_request_control', { reason: 'x', app: 'mail' })
    expect(await open()).toMatchObject({ isError: true, text: expect.stringContaining('no other program can be opened') })
    expect(host.opened).toEqual([])
  })
})

describe('a big task from the voice screen', () => {
  let states: VoiceState[]
  let over: { why: string; by: EndedBy; said?: string }[]
  const job: Job = {
    wish: 'Put the totals of all invoices in one table',
    changed: (state) => void states.push(state),
    ended: (why, by, said) => (over.push({ why, by, ...(said === undefined ? {} : { said }) }), said ?? why)
  }
  const start = (minutes = 60) => control.startJob('c1', { kind: 'screen' }, minutes, job)
  const does = async (name: string, args: unknown = {}, ms = 5_000) => {
    const p = control.call('c1', name, args)
    await vi.advanceTimersByTimeAsync(ms)
    return p
  }
  const shown = () => states.at(-1)
  beforeEach(() => {
    states = []
    over = []
  })

  it('gives control without a card, for as long as was chosen, and the bar says what goes on', async () => {
    expect(await start(90)).toBeNull()
    expect(cards).toEqual([])
    expect((control.until('c1') ?? 0) - Date.now()).toBe(90 * 60_000)
    expect(host.bars[0]?.job).toEqual({ kind: 'working', heard: job.wish, done: [VOICE_TEXT.jobStarts] })
    expect(control.watchable()).toBe(true)
    await does('desktop_do', { doing: 'Invoice 3 of 20: writing the total', steps: [{ do: 'type', text: '42' }] })
    expect(shown()).toEqual({ kind: 'working', heard: job.wish, done: ['Invoice 3 of 20: writing the total'] })
  })

  it('does not start when it is switched off, when somebody has the computer, or without a bar', async () => {
    enabled = false
    expect(await start()).toMatch(/switched off/)
    enabled = true
    await grant('s1')
    expect(await start()).toMatch(/An assistant is using the computer/)
    control.stop('done')
    host.barFails = true
    expect(await start()).toBe('the bar would not open')
    expect(control.active()).toBe(false)
  })

  it('asks on a card in the chat and on the bar, and the first answer counts', async () => {
    await start()
    host.inspection = { label: 'Send' }
    const before = states.length
    const p = control.call('c1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown()).toEqual({ kind: 'asking', heard: job.wish, label: '', question: VOICE_TEXT.ask('Send'), chat: 'c1' })
    // There was no other state on the way to it.
    expect(states.slice(before).map((s) => s.kind)).toEqual(['asking'])
    expect(control.question('c1')).toMatchObject({ text: VOICE_TEXT.ask('Send') })
    expect(control.question('another chat')).toBeNull()
    expect(host.acted).toEqual([])
    control.answerJob({ yes: true }, 'another question')
    expect(control.question('c1')).not.toBeNull()
    control.answerJob({ yes: true })
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await p).isError).toBe(false)
    expect(host.acted).toHaveLength(1)
    expect(cards).toHaveLength(1)
    expect(shown()?.kind).toBe('working')
    expect(control.question('c1')).toBeNull()
    const no = control.call('c1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(1_000)
    // In the chat this time.
    card?.answer(false)
    expect(await no).toMatchObject({ isError: true, text: expect.stringContaining('did not allow pressing “Send”') })
    expect(host.acted).toHaveLength(1)
  })

  describe('the computer passes between the person and the assistant', () => {
    const ends: string[] = []
    const person: Person = { state: { kind: 'ready' }, ask: async () => true, ended: (why) => (ends.push(why), why), rests: () => true }
    beforeEach(() => void (ends.length = 0))

    it('the assistant gets the time that is left, and the bar is never away', async () => {
      await control.startByPerson('voice-1', { kind: 'screen' }, 60, person)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(await control.handOver('voice-1', 'c1', job)).toBeNull()
      expect((control.until('c1') ?? 0) - Date.now()).toBe(50 * 60_000)
      expect([host.bars.includes(null), ends, control.watchable()]).toEqual([false, [], true])
      expect(host.bars.at(-1)?.job).toMatchObject({ heard: job.wish })
      expect((await does('desktop_screenshot')).isError).toBe(false)
      expect(events('desktop.ended')).toHaveLength(1)
    })

    it('and the person has it back when the assistant is done, for what is left', async () => {
      await control.startByPerson('voice-1', { kind: 'screen' }, 60, person)
      const back: Job = { ...job, ended: (why, by) => (over.push({ why, by }), { id: 'voice-1', person: { ...person, state: { kind: 'note', text: 'All in the table.', done: [] } } }) }
      await control.handOver('voice-1', 'c1', back)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      control.stop('It is finished.', 'done')
      await vi.advanceTimersByTimeAsync(10)
      expect([host.bars.includes(null), control.active(), control.watchable(), control.until('c1')]).toEqual([false, true, false, null])
      expect(host.bars.at(-1)).toMatchObject({ sessionId: 'voice-1', voice: { kind: 'note', text: 'All in the table.' } })
      expect((await does('desktop_screenshot')).isError).toBe(true)
    })

    it('nobody can hand over what they do not have', async () => {
      expect(await control.handOver('voice-1', 'c1', job)).not.toBeNull()
      await start()
      expect(await control.handOver('c1', 'c2', job)).not.toBeNull()
      expect(control.until('c2')).toBeNull()
    })

    it('an assistant that is asked in a chat gets it while the person only waits, and not while something is pressed for them', async () => {
      await control.startByPerson('voice-1', { kind: 'screen' }, 60, { ...person, rests: () => false })
      expect((await control.call('s1', 'desktop_request_control', { reason: 'Change the default browser' })).isError).toBe(true)
      control.stop('done')
      await control.startByPerson('voice-1', { kind: 'screen' }, 60, person)
      expect((await control.call('s1', 'desktop_request_control', { reason: 'Change the default browser' })).isError).toBe(false)
      expect(control.watchable()).toBe(true)
    })
  })

  describe('a big task beside the person', () => {
    const chip = { by: 'A Model', wish: 'sort it', doing: 'Looking', since: 1 }
    let lends: boolean
    let ends: string[]
    const mine = (): Person => ({ state: { kind: 'ready' }, ask: async () => true, ended: (why) => (ends.push(why), why), rests: () => false, lends: () => lends, task: () => chip })
    const begin = async (minutes = 60) => {
      expect(await control.startByPerson('voice-1', { kind: 'screen' }, minutes, mine())).toBeNull()
      expect(control.beside('voice-1', 'c1', job)).toBeNull()
    }
    const seen = { ok: true as const, things: [{ id: 1, name: 'Play', x: 100, y: 50 }] }
    const press = async () => {
      host.seen = [seen]
      const p = control.doFor('voice-1', { do: 'press', thing: seen.things[0] as NamedThing }, seen, new AbortController().signal)
      await vi.advanceTimersByTimeAsync(1_000)
      return p
    }
    beforeEach(() => {
      lends = true
      ends = []
    })

    it('the person keeps the computer, and the bar shows both', async () => {
      await begin()
      expect(host.bars.at(-1)).toMatchObject({ sessionId: 'voice-1', voice: { kind: 'ready' }, task: chip })
      expect(host.bars.at(-1)?.turn).toBeUndefined()
      expect([control.active('voice-1'), control.active('c1'), control.watchable()]).toEqual([true, true, true])
      // Nothing was in its hands yet, so its chat says nothing of it.
      expect(events('desktop.started')).toHaveLength(1)
      expect(control.beside('voice-1', 'c2', job)).toMatch(/Another big task/)
      expect(control.beside('nobody', 'c2', job)).not.toBeNull()
    })

    it('the assistant gets it with its first step, and the person has it back with theirs', async () => {
      await begin()
      expect((await does('desktop_screenshot')).isError).toBe(false)
      expect(host.bars.at(-1)?.turn).toBe('task')
      expect(events('desktop.started')).toHaveLength(2)
      expect(await press()).toEqual({ ok: true })
      expect(host.bars.at(-1)?.turn).toBeUndefined()
      const acted = host.acted.length
      // What it saw means nothing any more: first it has to look again.
      const blind = await does('desktop_click', { x: 1, y: 1 })
      expect(blind).toMatchObject({ isError: true, text: expect.stringContaining('Take a look first') })
      expect(host.acted).toHaveLength(acted)
      expect((await does('desktop_screenshot')).isError).toBe(false)
      expect((await does('desktop_click', { x: 1, y: 1 })).isError).toBe(false)
      expect(host.acted).toHaveLength(acted + 1)
    })

    it('waits while something is done for the person, and tells the assistant to go on with something else when that takes long', async () => {
      await begin()
      lends = false
      let done = false
      const waits = control.call('c1', 'desktop_screenshot', {}).finally(() => void (done = true))
      await vi.advanceTimersByTimeAsync(3_000)
      expect([done, host.bars.at(-1)?.turn]).toEqual([false, undefined])
      lends = true
      await vi.advanceTimersByTimeAsync(1_000)
      expect((await waits).isError).toBe(false)
      await press()
      lends = false
      const never = control.call('c1', 'desktop_screenshot', {})
      await vi.advanceTimersByTimeAsync(50_000)
      expect(await never).toMatchObject({ isError: true, text: expect.stringContaining('using the computer themself') })
      expect(control.active('c1')).toBe(true)
    })

    it('the person does not wait for the rest of what the assistant is doing', async () => {
      await begin()
      await does('desktop_screenshot')
      const many = control.call('c1', 'desktop_do', { doing: 'Many', steps: Array.from({ length: 10 }, () => ({ do: 'wait', ms: 900 })) })
      await vi.advanceTimersByTimeAsync(1_200)
      const before = Date.now()
      const p = control.doFor('voice-1', { do: 'keys', keys: 'playpause', name: 'Play/Pause', asks: false }, seen, new AbortController().signal)
      await vi.advanceTimersByTimeAsync(300)
      expect(await p).toEqual({ ok: true })
      expect(Date.now() - before).toBeLessThan(400)
      const cut = await many
      expect(cut.text).toContain('needed the computer for a moment')
      expect(control.active('c1')).toBe(true)
    })

    it('when it is done, or cannot go on, the person goes on', async () => {
      await begin()
      await does('desktop_screenshot')
      await does('desktop_release_control', { said: 'All sorted.' })
      expect(over).toEqual([{ why: 'The assistant said it was done.', by: 'done', said: 'All sorted.' }])
      expect([ends, control.active('voice-1'), control.active('c1')]).toEqual([[], true, false])
      expect(host.bars.includes(null)).toBe(false)
      expect(control.beside('voice-1', 'c1', job)).toBeNull()
      await does('desktop_screenshot')
      control.sessionGone('c1')
      expect(over.at(-1)).toMatchObject({ by: 'chat' })
      expect([ends, control.active('voice-1')]).toEqual([[], true])
      expect(host.bars.at(-1)).toMatchObject({ sessionId: 'voice-1' })
      expect(host.bars.at(-1)?.turn).toBeUndefined()
    })

    it('Stop ends both, whoever has the mouse, and so does the end of the time', async () => {
      for (const taken of [false, true]) {
        await begin()
        if (taken) await does('desktop_screenshot')
        control.stop('You pressed Stop.')
        expect(over.at(-1)).toMatchObject({ by: 'person' })
        expect(ends).toHaveLength(1)
        expect(control.active()).toBe(false)
        expect((await does('desktop_screenshot')).isError).toBe(true)
        ends = []
      }
      await begin(5)
      await does('desktop_screenshot')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(over.at(-1)).toMatchObject({ by: 'over' })
      expect([ends.length, control.active()]).toEqual([1, false])
    })

    it('does not end because the assistant is busy with something else, such as pages', async () => {
      await begin()
      await vi.advanceTimersByTimeAsync(20 * 60_000)
      expect([control.active('c1'), control.active('voice-1')]).toEqual([true, true])
    })
  })

  describe('opening something for the person', () => {
    const asked: string[] = []
    const mine: Person = { state: { kind: 'ready' }, ask: async (name, question) => (asked.push(question ?? name), says), ended: (why) => why }
    let says = true
    const empty = { ok: true as const, things: [] }
    const open = async (deed: Deed) => {
      const p = control.doFor('voice-1', deed, empty, new AbortController().signal)
      await vi.advanceTimersByTimeAsync(2_000)
      return p
    }
    beforeEach(() => {
      says = true
      asked.length = 0
    })

    it('one window is made small, or not when there is none, with the whole computer only', async () => {
      await control.startByPerson('voice-1', { kind: 'screen' }, 60, mine)
      expect(await open({ do: 'window', how: 'minimize', program: 'Notes' })).toEqual({ ok: true, what: 'notes' })
      host.arrangeResult = { ok: true, app: 'notes', same: true }
      expect(await open({ do: 'window', how: 'maximize' })).toEqual({ ok: true, what: 'notes', same: true })
      expect(host.arranged).toEqual(['minimize Notes', 'maximize'])
      host.arrangeResult = { ok: false, reason: 'No window of “Paint” is open.' }
      expect(await open({ do: 'window', how: 'restore', program: 'Paint' })).toMatchObject({ ok: false, why: 'missing', told: 'No window of “Paint” is open.' })
      expect(asked).toEqual([])
      control.stop('x')
      await control.startByPerson('voice-1', { kind: 'app', app: 'notes' }, 60, mine)
      expect((await open({ do: 'window', how: 'minimize' })).ok).toBe(false)
      expect(host.arranged).toHaveLength(3)
    })

    it('a program that an address stands for is looked for as that', async () => {
      host.programResult = { ok: true, id: 'x', name: 'Adobe Lightroom' }
      await control.startByPerson('voice-1', { kind: 'screen' }, 60, mine)
      expect(await open({ do: 'open', program: 'lightroom', of: ['lightroom', 'adobe'] })).toEqual({ ok: true, what: 'Adobe Lightroom' })
      expect(host.ofSite).toEqual([['lightroom', 'adobe']])
    })

    it('a program and a site, with the whole computer only', async () => {
      host.programResult = { ok: true, id: 'spotify', name: 'Spotify' }
      await control.startByPerson('voice-1', { kind: 'screen' }, 60, mine)
      expect(await open({ do: 'open', program: 'Spotify' })).toEqual({ ok: true, what: 'Spotify' })
      expect(await open({ do: 'open', site: 'www.youtube.com/results?search_query=jazz' })).toEqual({ ok: true, what: 'youtube.com' })
      host.programResult = { ok: false, reason: 'No program of that name.' }
      expect(await open({ do: 'open', program: 'Nothing' })).toMatchObject({ ok: false, why: 'missing' })
      for (const site of ['javascript:alert(1)', 'file:///C:/x', 'nothing', 'https://me:secret@example.com/']) expect(await open({ do: 'open', site })).toMatchObject({ ok: false, why: 'missing' })
      expect(asked).toEqual([])
      control.stop('done')
      await control.startByPerson('voice-1', { kind: 'window', id: 7, title: 'Mail', app: 'mail' }, 60, mine)
      expect((await open({ do: 'open', program: 'Spotify' })).ok).toBe(false)
    })

    it('asks first when it is something in which anything can be done', async () => {
      host.programResult = { ok: true, id: 'terminal', name: 'Terminal' }
      await control.startByPerson('voice-1', { kind: 'screen' }, 60, mine)
      says = false
      expect((await open({ do: 'open', program: 'Terminal' })).ok).toBe(false)
      expect(asked).toEqual([VOICE_TEXT.askOpen('Terminal')])
      says = true
      expect((await open({ do: 'open', program: 'Terminal' })).ok).toBe(true)
    })
  })

  it('shows what the person says to it, and then again what is being done', async () => {
    await start()
    control.talking('c1', { kind: 'listening', heard: 'in blue' })
    expect(shown()).toEqual({ kind: 'listening', heard: 'in blue' })
    control.talking('another chat', { kind: 'note', text: 'no', done: [] })
    expect(shown()).toEqual({ kind: 'listening', heard: 'in blue' })
    // A question is more important than anything that is said.
    host.inspection = { label: 'Send' }
    const p = control.call('c1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown()).toMatchObject({ kind: 'asking', heard: 'in blue', says: 'now' })
    control.talking('c1', { kind: 'working', heard: 'yes', done: [] })
    expect(shown()).toMatchObject({ kind: 'asking', heard: 'yes', says: 'last' })
    control.talking('c1', null)
    expect(shown()).toMatchObject({ kind: 'asking', heard: job.wish })
    expect(shown()).not.toHaveProperty('says')
    control.answerJob({ yes: false })
    await p
    control.talking('c1', null)
    expect(shown()).toEqual({ kind: 'working', heard: job.wish, done: [VOICE_TEXT.jobStarts] })
  })

  it('a question that nobody answered is a no when it is stopped', async () => {
    await start()
    host.inspection = { label: 'Buy now' }
    const p = control.call('c1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(1_000)
    control.stop('You pressed Stop.')
    expect((await p).isError).toBe(true)
    expect(host.acted).toEqual([])
    // Its card does not wait in the chat for ever.
    expect(card).toBeNull()
    expect(over).toEqual([{ why: 'You pressed Stop.', by: 'person' }])
  })

  it('waits when the person moves the mouse, and says how to go on', async () => {
    await start()
    host.moved = 1
    const p = control.call('c1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown()).toEqual({ kind: 'paused', heard: job.wish, text: VOICE_TEXT.jobMouse, go: 'continue' })
    control.resume()
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await p).isError).toBe(false)
    expect(shown()?.kind).toBe('working')
  })

  it('from a phone the bar says which one, and it is somebody else who moved the mouse', async () => {
    await control.startJob('c1', { kind: 'screen' }, 60, { ...job, by: 'Galaxy S24' })
    host.moved = 1
    const p = control.call('c1', 'desktop_click', { x: 1, y: 1 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(shown()).toMatchObject({ kind: 'paused', text: VOICE_TEXT.theirMouse })
    expect(host.bars.at(-1)?.by).toBe('Galaxy S24')
    control.resume()
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await p).isError).toBe(false)
  })

  it('has the questions of the assistant itself on the bar, one after another', async () => {
    await start()
    pending = 1
    card = { question: { id: 'a#0', text: 'Which year?', options: ['2025', '2026'] }, answer: () => undefined }
    control.questions('c1')
    expect(shown()).toEqual({ kind: 'asking', heard: job.wish, label: '', question: 'Which year?', options: ['2025', '2026'], chat: 'c1' })
    const before = states.length
    control.questions('c1')
    expect(states).toHaveLength(before)
    card = { question: { id: 'a#1', text: 'Which client?', options: [] }, answer: () => undefined }
    control.questions('c1')
    expect(shown()).toMatchObject({ question: 'Which client?' })
    card = null
    pending = 0
    control.questions('c1')
    expect(shown()?.kind).toBe('working')
  })

  it('says that a question waits in Celeste, and goes on when it was answered', async () => {
    await start()
    pending = 1
    control.questions('c1')
    expect(shown()).toEqual({ kind: 'paused', heard: job.wish, text: VOICE_TEXT.jobQuestion, go: 'show' })
    control.questions('another chat')
    pending = 0
    control.questions('c1')
    expect(shown()?.kind).toBe('working')
  })

  it('may take many more steps and longer breaks than a chat that asked', async () => {
    await start(DESKTOP_SLIDER.until)
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.idleMs + 60_000)
    expect((await does('desktop_screenshot')).isError).toBe(false)
    await vi.advanceTimersByTimeAsync(DESKTOP_LIMITS.jobIdleMs + 1_000)
    expect(await does('desktop_screenshot')).toMatchObject({ isError: true, text: expect.stringContaining('fifteen minutes') })
    expect(over).toEqual([{ why: 'Nothing was done for a while.', by: 'limit' }])
  })

  it('ends when the time is up', async () => {
    await start(30)
    await vi.advanceTimersByTimeAsync(30 * 60_000 + 10)
    expect(control.active()).toBe(false)
    expect(over).toEqual([{ why: 'The time ran out.', by: 'over' }])
  })

  it('ends with the words of the assistant, as something finished', async () => {
    await start()
    await does('desktop_release_control', { said: 'All 20 invoices are in the table.' })
    expect(over).toEqual([{ why: 'The assistant said it was done.', by: 'done', said: 'All 20 invoices are in the table.' }])
    expect(host.lasts).toEqual(['All 20 invoices are in the table.'])
    expect(host.well).toBe(true)
  })

  it('stopping the chat is not the person’s Stop on the bar', async () => {
    await start()
    control.sessionGone('c1')
    expect(over).toEqual([{ why: 'You stopped the chat.', by: 'chat' }])
  })

  it('waits while the person writes on the bar, and does the step after that', async () => {
    await start()
    host.result = { ok: false, reason: 'writing', writing: true }
    const p = control.call('c1', 'desktop_type', { text: 'x' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(host.acted).toEqual([])
    host.result = null
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await p).isError).toBe(false)
    expect(host.acted).toHaveLength(1)
  })
})
