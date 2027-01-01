import { afterEach, describe, expect, it } from 'vitest'
import type { DesktopBarState, NamedThing, WindowInfo } from '@shared/desktop'
import type { AttachmentInfo } from '@shared/agent'
import { fromB64, toB64, type PhoneRemoteAsk, type PhoneTalk, type PhoneVoicePush } from '@shared/phone'
import { VOICE_LIMITS, VOICE_TEXT, type EarHow, type VoiceAsk, type VoiceAnswer, type VoiceHelper, type VoiceNow, type VoiceQuestion, type VoiceTalk } from '@shared/voice'
import type { DeviceAsk, DeviceFacts } from '@shared/voice-device'
import type { CreateSessionInput } from '@shared/api'
import { DesktopControl, type DesktopHost } from '../desktop/control'
import { startGemini, type StandInGemini, type StandInOptions, type Step } from '../testing/gemini-live'
import { StandInPhone } from '../testing/phone-screen'
import { VoiceService, type VoiceChats, type VoicePhones, type VoiceServiceDeps } from './service'
import type { WebLook } from '../web/look'

// Everything in Core together: the start, the real connection to a stand-in for Google, the rules, and the desktop control the presses go through.
// Only the computer itself is stood in for.

const KEY = 'a-key-of-the-test'
const until = async (what: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms
  while (!what() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
  expect(what()).toBe(true)
}

class Computer {
  list: WindowInfo[] = [{ id: 7, title: 'Mail', app: 'mail', focused: true }]
  things: NamedThing[] = [{ id: 1, name: 'Inbox', x: 5, y: 5 }, { id: 2, name: 'Send', x: 5, y: 50 }]
  pressed: string[] = []
  front = 'mail'
  installed = ['Spotify', 'Terminal']
  opened: string[] = []
  /** How often the window in front was read. */
  reads = 0
  bars: (DesktopBarState | null)[] = []
  last: string | undefined
  well: boolean | undefined
  fields = 0
  leaves = 0
  /** How the microphone was told to listen, and what it answers. */
  ears: (EarHow | null)[] = []
  deaf: string | null = null
  /** How many bytes of its voice were played. */
  played = 0
  hushed = 0
  host = {
    unsupported: async () => null,
    windows: async (never: string[]) => this.list.filter((w) => !never.includes(w.app)),
    names: async (_begins: boolean, light?: boolean) => (light || this.reads++, { ok: true as const, things: light ? [] : this.things, front: this.front }),
    inspect: async () => ({}),
    act: async (a: { type?: string; keys?: string; times?: number; at?: { y: number } }) => (this.pressed.push(a.type === 'key' ? `${a.keys}${a.times ? ` x${a.times}` : ''}` : (this.things.find((t) => t.y === a.at?.y)?.name ?? '?')), { ok: true as const }),
    program: async (name: string) => (this.installed.includes(name) ? { ok: true as const, id: name, name } : { ok: false as const, reason: `No program called “${name}” is in the Start menu.` }),
    open: async (id: string) => {
      this.opened.push(id)
      const same = this.front === id
      this.front = id
      this.things = [{ id: 1, name: `Search in ${id}`, x: 5, y: 5, field: true as const }, { id: 2, name: 'Play', x: 5, y: 50 }]
      return { ok: true as const, window: 9, title: id, app: id.toLowerCase(), ...(same ? { same: true as const } : {}) }
    },
    arrange: async (how: string, program = '') => (this.pressed.push(`${how} ${program}`), { ok: true as const, app: program }),
    device: async (ask: DeviceAsk): Promise<DeviceFacts | null> => (this.pressed.push(`device ${ask.what}${'to' in ask ? ` ${ask.to}` : ''}`), { percent: 80, charging: false, volume: 'to' in ask && typeof ask.to === 'number' ? ask.to : 50 }),
    openAddress: async (url: string) => (this.opened.push(url), (this.front = 'msedge'), { ok: true as const, window: 10, title: url, app: 'msedge' }),
    elements: async () => ({ ok: true as const, window: 'x', items: [] }),
    screenshot: async () => ({ mime: 'image/jpeg' as const, data: 'AAAA', width: 1500, height: 844 }),
    bar: async (state: DesktopBarState | null, last?: string, well?: boolean) => {
      this.bars.push(state)
      if (!state) Object.assign(this, { last, well })
    },
    field: async () => void this.fields++,
    leaveField: async () => void this.leaves++,
    listen: async (how: EarHow | null) => (this.ears.push(how), how?.muted ? null : this.deaf),
    play: (piece: Uint8Array) => void (this.played += piece.byteLength),
    hush: () => void this.hushed++
  } as unknown as DesktopHost & VoiceServiceDeps['host']
  voice = () => this.bars.at(-1)?.voice
  job = () => this.bars.at(-1)?.job
}

/** The chats, and what an assistant is told in them. */
class Chats implements VoiceChats {
  made: CreateSessionInput[] = []
  begun: { id: string; text: string; extra: string }[] = []
  said: { id: string; text: string; mode: string }[] = []
  /** What went along with each of those. */
  along: string[] = []
  /** The names of the files that came with each of these. */
  files: string[][] = []
  stopped: string[] = []
  dropped: string[] = []
  why: string | null = null
  fails = false
  steering = false
  answer = ''
  /** What was started before anybody asked for something, and what of it was not needed. */
  prepared: string[] = []
  released: string[] = []
  reserves = true
  private count = 0
  create = (input: CreateSessionInput, ready: string | null) => (this.made.push(input), ready ?? `chat-${++this.count}`)
  reserve = (input: CreateSessionInput) => {
    if (!this.reserves) throw new Error('That vendor is not connected.')
    this.reserved.push(input)
    const id = `chat-${++this.count}`
    this.prepared.push(id)
    return id
  }
  reserved: CreateSessionInput[] = []
  release = (id: string) => void this.released.push(id)
  prepare = (id: string) => void this.prepared.push(id)
  /** How often a task was to begin, also when it could not. */
  asked = 0
  begin = (id: string, text: string, extra: string, files: AttachmentInfo[]) => {
    this.asked++
    if (this.fails) throw new Error('That vendor is not connected.')
    this.files.push(files.map((f) => f.name))
    this.begun.push({ id, text, extra })
  }
  gone = false
  refuses = () => {
    if (this.gone) throw new Error('That chat does not exist.')
    return this.why
  }
  say = (id: string, text: string, extra: string, mode: string, files: AttachmentInfo[]) => void (this.along.push(extra), this.files.push(files.map((f) => f.name)), this.said.push({ id, text, mode }))
  steers = () => this.steering
  stop = (id: string) => void this.stopped.push(id)
  drop = (id: string) => void this.dropped.push(id)
  lastAnswer = () => this.answer
  answers: () => string[] = () => []
}

let google: StandInGemini | undefined
let chats: Chats
let now: VoiceNow[]
let computer: Computer
let desktop: DesktopControl
let changes: boolean[]
/** What is remembered about the person, and the list of times. */
let known: { what: string; is: string }[]
let times: object[]
let key: string | null
let talk: VoiceTalk
/** The question that waits in the chat of a big task, and what was answered. */
let question: VoiceQuestion | null
let answers: [string, VoiceAnswer][]
/** Its voice, and for which phone. */
let spoken: ({ phone: string } & PhoneVoicePush)[]
/** The switch in Settings, whether the computer is locked, and who does the big tasks of a phone. */
let allowed: boolean
let locked: boolean
/** Celeste's own hidden browser. */
let web: WebLook | undefined
let who: { helper: VoiceHelper; vendor: string } | null
/** The phones that can be controlled themselves. */
let phones: VoicePhones | undefined
const asks = (q: VoiceQuestion | null) => {
  question = q
  desktop.questions('chat-1')
}
/** `steps`: what Gemini does. The person only writes, unless a test says that they talk. */
async function setUp(steps: Step[] | Partial<StandInOptions> = [], never: string[] = [], how: Partial<VoiceTalk> = { how: 'write' }, limits: VoiceServiceDeps['limits'] = {}) {
  google = await startGemini({ key: KEY, ...(Array.isArray(steps) ? { steps: () => steps } : steps) })
  talk = { how: 'free', aloud: true, ...how }
  computer = new Computer()
  known = []
  times = []
  changes = []
  now = []
  chats = new Chats()
  key = KEY
  question = null
  answers = []
  spoken = []
  allowed = true
  locked = false
  who = { helper, vendor: 'Claude Agent' }
  desktop = new DesktopControl({
    enabled: () => allowed,
    host: computer.host,
    askConsent: async () => true,
    askDuration: async () => 20,
    never: () => never,
    pendingApprovals: () => (question ? 1 : 0),
    question: () => question,
    answer: (_id, id, answer) => {
      answers.push([id, answer])
      question = null
    },
    record: () => undefined
  })
  const changed = (n: VoiceNow) => {
    now.push(n)
    if (changes.at(-1) !== n.on) changes.push(n.on)
  }
  return new VoiceService({ web, known: () => known, keep: (list) => (known = list), times: (t) => times.push(t), desktop, host: { ...computer.host, locked: async () => locked }, helper: async () => who, chats, ...(phones ? { phones } : {}), never: () => never, key: async () => key, talk: () => talk, setTalk: (patch) => void Object.assign(talk, patch), limits, changed, speak: (phone, piece) => void spoken.push({ phone, ...piece }), clock: () => 'noon', url: google.url })
}
afterEach(async () => {
  for (let i = 0; i < 2; i++) desktop.stop('The test is over.')
  phones = undefined
  web = undefined
  await google?.stop()
})
const window = { kind: 'window', windowId: 7 } as const
const screen = { kind: 'screen' } as const
const helper: VoiceHelper = { vendor: 'claude', model: 'a-model', effort: null, approval: 'auto', label: 'A Model' }
const turn = 'turn.completed' as const
const quick = (more: Partial<VoiceAsk> = {}): VoiceAsk => ({ text: '', where: window, minutes: 20, ...more })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** They say something. */
const say = (voice: VoiceService) => {
  voice.hear({ what: 'talk' })
  voice.hear({ what: 'sound', value: new Uint8Array(1280) })
  voice.hear({ what: 'finish' })
}

describe('starting', () => {
  it('shows the windows that may be used, and starts with the one that was chosen', async () => {
    const voice = await setUp([], ['bank'])
    computer.list.push({ id: 8, title: 'Accounts', app: 'bank', focused: false })
    expect(await voice.api['voice.windows']()).toEqual([{ id: 7, title: 'Mail', app: 'mail' }])
    await expect(voice.api['voice.begin'](quick({ where: { kind: 'window', windowId: 8 } }))).rejects.toThrow(/not open any more/)
    expect(voice.api['voice.now']()).toEqual({ on: false, state: null, sessionId: null })
    await voice.api['voice.begin'](quick())
    expect(voice.api['voice.now']()).toMatchObject({ on: true, sessionId: null })
    expect(changes).toEqual([true])
    expect(computer.bars[0]).toMatchObject({ scope: { kind: 'window', id: 7, title: 'Mail', app: 'mail' }, voice: { kind: 'ready' } })
    expect(computer.ears).toEqual([{ how: 'write', muted: false, can: true }])
    await until(() => computer.fields === 1)
  })

  it('something new takes the place of what only waited', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](quick())
    await voice.api['voice.begin'](quick({ where: { kind: 'app', windowId: 7 } }))
    expect(computer.last).toBe('Something new begins.')
    expect(computer.bars.at(-1)?.scope).toEqual({ kind: 'app', app: 'mail' })
    expect(voice.api['voice.now']().on).toBe(true)
  })

  it('without a key an assistant does it, and nothing goes to Google', async () => {
    const voice = await setUp([], [], { how: 'free' })
    key = null
    await expect(voice.api['voice.begin'](quick({ text: 'open it' }))).rejects.toThrow('Choose who should do it.')
    await voice.api['voice.begin'](quick({ text: 'open it', helper }))
    expect(chats.begun).toMatchObject([{ id: 'chat-1', text: 'open it' }])
    expect(computer.ears).toEqual([{ how: 'free', muted: false, can: false }])
    expect(google?.knocks).toBe(0)
  })

  it('refuses what makes no sense', async () => {
    const voice = await setUp()
    for (const bad of [{ ...quick(), text: 3 }, quick({ text: 'x'.repeat(5_000) }), quick({ minutes: Number.NaN }), quick({ where: { kind: 'window' } as never }), undefined]) {
      await expect(voice.api['voice.begin'](bad as never)).rejects.toThrow('The request was not valid.')
    }
    expect(() => voice.api['voice.say']('hello')).toThrow(/over already/)
    await expect(voice.api['voice.talk']({ how: 'shout' as never })).rejects.toThrow('The request was not valid.')
    expect(computer.bars).toEqual([])
    expect(google?.knocks).toBe(0)
  })
})

describe('from a sentence to a press', () => {
  it('the written sentence goes out with the names, and the button that comes back is pressed', async () => {
    const voice = await setUp([{ click: ['Inbox'] }, { talk: 200 }])
    await voice.api['voice.begin'](quick())
    voice.hear({ what: 'opened' })
    voice.hear({ what: 'write', value: 'open the inbox' })
    await until(() => computer.voice()?.kind === 'done', 10_000)
    expect(computer.pressed).toEqual(['Inbox'])
    expect(JSON.stringify(computer.bars)).not.toContain(KEY)
  }, 15_000)

  it('what is said does the same, and the microphone was asked to listen', async () => {
    const voice = await setUp({ steps: () => [{ click: ['Inbox'] }, { talk: 20, say: 'Nothing new came today.', sound: 200 }], hears: () => 'Open the inbox' }, [], { how: 'free' })
    await voice.api['voice.begin'](quick())
    expect(computer.ears).toEqual([{ how: 'free', muted: false, can: true }])
    say(voice)
    await until(() => computer.voice()?.kind === 'done', 10_000)
    expect(computer.voice()).toEqual({ kind: 'done', heard: 'Open the inbox', done: ['Inbox'], said: 'Nothing new came today.' })
    expect(google?.conversations[0]?.questions[0]?.sound).toHaveLength(1280)
    expect(computer.played).toBe(9600)
    // They can just go on talking, so the cursor stays where it is.
    expect(computer.fields).toBe(0)
  }, 15_000)

  it('is silent when they do not want to hear it', async () => {
    const voice = await setUp([{ talk: 0, say: 'There are two of them.', sound: 200 }], [], { how: 'press', aloud: false })
    await voice.api['voice.begin'](quick())
    say(voice)
    await until(() => computer.voice()?.kind === 'note', 10_000)
    expect(computer.played).toBe(0)
  }, 15_000)

  it('Send waits for the answer on the bar', async () => {
    const voice = await setUp([{ click: ['Send'] }, { talk: 200 }])
    await voice.api['voice.begin'](quick({ text: 'send it' }))
    await until(() => computer.voice()?.kind === 'asking', 10_000)
    expect(computer.pressed).toEqual([])
    voice.hear({ what: 'yes' })
    await until(() => computer.pressed.length === 1)
    expect(computer.pressed).toEqual(['Send'])
  }, 15_000)

  it('Stop ends it, says what it used, and nothing is heard after it', async () => {
    const voice = await setUp([{ click: ['Send'] }])
    await voice.api['voice.begin'](quick({ text: 'send it' }))
    await until(() => computer.voice()?.kind === 'asking', 10_000)
    voice.api['voice.stop']()
    voice.hear({ what: 'yes' })
    voice.hear({ what: 'write', value: 'send it' })
    await sleep(300)
    expect(computer.pressed).toEqual([])
    expect(computer.last).toMatch(/^You stopped it\. 1 request/)
    expect(changes).toEqual([true, false])
    expect(voice.api['voice.now']().on).toBe(false)
  }, 15_000)

  it('an answer that is on its way when Stop is pressed presses nothing', async () => {
    const voice = await setUp({ steps: () => ['silent'] })
    await voice.api['voice.begin'](quick({ text: 'open the inbox' }))
    await until(() => google?.conversations[0]?.questions.length === 1, 10_000)
    google?.conversations[0]?.say({ toolCall: { functionCalls: [{ id: 'late', name: 'click', args: { buttons: ['Inbox'] } }] } })
    voice.api['voice.stop']()
    await sleep(400)
    expect(computer.pressed).toEqual([])
    expect(google?.conversations[0]?.closed).not.toBeNull()
    // The same, without a Stop, does press it: otherwise this would prove nothing.
    await voice.api['voice.begin'](quick({ text: 'open the inbox' }))
    await until(() => google?.conversations[1]?.questions.length === 1, 10_000)
    google?.conversations[1]?.say({ toolCall: { functionCalls: [{ id: 'now', name: 'click', args: { buttons: ['Inbox'] } }] } })
    await until(() => computer.pressed.length === 1)
  }, 25_000)

  it('without a connection the written sentence comes back, for the field', async () => {
    const voice = await setUp()
    await google?.stop()
    await voice.api['voice.begin'](quick({ text: 'open the inbox' }))
    await until(() => computer.voice()?.kind === 'note', 15_000)
    expect(computer.voice()).toEqual({ kind: 'note', text: VOICE_TEXT.offline, done: [], again: 'open the inbox' })
    expect(voice.api['voice.now']().on).toBe(true)
  }, 20_000)

  it('ends with a sentence when Google does not accept the key', async () => {
    const voice = await setUp()
    key = 'another-key'
    await voice.api['voice.begin'](quick())
    await until(() => computer.bars.at(-1) === null)
    expect(computer.last).toBe(VOICE_TEXT.keyRefused)
    expect(desktop.active()).toBe(false)
  })
})

const task = 'Read the invoices in Downloads and put the totals in one table'
const big = (more: Partial<VoiceAsk> = {}): VoiceAsk => ({ text: task, where: screen, minutes: 60, helper, ...more })

describe('a big task', () => {
  it('gets a chat of its own under Voice, whose assistant has the computer already and is told how to go about it', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](big({ text: `  ${task} ` }))
    expect(chats.made).toEqual([{ vendor: 'claude', model: 'a-model', effort: null, approval: 'auto', mode: 'voice', title: 'Read the invoices in Downloads and put the totals in one' }])
    expect(chats.begun).toMatchObject([{ id: 'chat-1', text: task }])
    expect(chats.begun[0]?.extra).toContain('until noon')
    expect(desktop.active('chat-1')).toBe(true)
    expect(voice.api['voice.now']()).toEqual({ on: true, state: { kind: 'working', heard: task, done: [VOICE_TEXT.jobStarts] }, sessionId: 'chat-1', task: { by: 'A Model', wish: task, doing: VOICE_TEXT.jobStarts, since: expect.any(Number) } })
    // They only write, so nothing of it goes to Google.
    expect(google?.knocks).toBe(0)
    // The bar never went away between the person and the assistant.
    expect(computer.bars).not.toContain(null)
  })

  it('can be done in a chat that is there, by its own assistant', async () => {
    const voice = await setUp()
    await voice.api['voice.begin']({ text: task, where: window, minutes: 60, sessionId: 'old' })
    expect(chats.made).toEqual([])
    expect(desktop.active('old')).toBe(true)
    voice.idle('old', turn)
    voice.api['voice.stop']()
    chats.why = 'This chat is busy.'
    await expect(voice.api['voice.begin'](big({ sessionId: 'old' }))).rejects.toThrow('This chat is busy.')
    expect(desktop.active()).toBe(false)
  })

  it('is not started beside another one, or for nobody', async () => {
    const voice = await setUp()
    await expect(voice.api['voice.begin']({ text: task, where: screen, minutes: 60 })).rejects.toThrow('Choose who should do it.')
    await voice.api['voice.begin'](big())
    await expect(voice.api['voice.begin'](big())).rejects.toThrow(/already/)
    expect(chats.made).toHaveLength(1)
  })

  it('leaves nothing behind when the assistant could not begin', async () => {
    const voice = await setUp()
    chats.fails = true
    await expect(voice.api['voice.begin'](big())).rejects.toThrow('That vendor is not connected.')
    expect(chats.dropped).toEqual(['chat-1'])
    await sleep(20)
    expect(desktop.active()).toBe(false)
    expect(voice.api['voice.now']()).toMatchObject({ on: false })
  })

  it('keeps what they told it about themself, and tells the next one, but nothing that they did not say', async () => {
    const voice = await setUp()
    chats.answers = () => ['Dana Example']
    await voice.api['voice.begin'](big())
    expect(chats.begun[0]?.extra).not.toContain('about themself before')
    const r = await desktop.call('chat-1', 'desktop_release_control', { said: 'Sent.', remember: [{ what: 'me', is: 'Dana Example' }, { what: 'my boss', is: '0505550199' }] })
    expect(r.text).toMatch(/“me” is kept for the next time\. “my boss” was not kept/)
    expect(known).toEqual([{ what: 'me', is: 'Dana Example' }])
    voice.idle('chat-1', turn)
    voice.hear({ what: 'write', value: 'send me that too' })
    await until(() => chats.begun.length === 2)
    expect(chats.begun[1]?.extra).toContain('“me” is “Dana Example”')
    expect(times).toMatchObject([{ kind: 'task', where: 'computer', by: 'done' }])
  })

  it('that is finished leaves the bar there, for the next one in the same chat', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](big())
    await desktop.call('chat-1', 'desktop_release_control', { said: 'The table has 14 totals.' })
    expect(desktop.active('chat-1')).toBe(false)
    expect(computer.voice()).toEqual({ kind: 'done', heard: task, done: [], said: 'The table has 14 totals.', chat: 'chat-1' })
    await until(() => computer.fields === 1)
    // It still writes in the chat: the next task waits for that.
    voice.hear({ what: 'write', value: 'now those of last year' })
    await sleep(30)
    expect(chats.begun).toHaveLength(1)
    expect(computer.voice()).toMatchObject({ kind: 'working', heard: 'now those of last year' })
    voice.idle('chat-1', turn)
    await until(() => chats.begun.length === 2)
    expect(chats.begun[1]).toMatchObject({ id: 'chat-1', text: 'now those of last year' })
    expect(chats.made).toHaveLength(1)
    expect(desktop.active('chat-1')).toBe(true)
    expect(computer.bars).not.toContain(null)
  })

  it('is over when its turn ends, with the end of what it wrote', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](big())
    chats.answer = 'I looked at the files.\n\n**All done:** the table is on your desktop.'
    voice.idle('another chat', turn)
    expect(desktop.active('chat-1')).toBe(true)
    voice.idle('chat-1', turn)
    expect(computer.voice()).toMatchObject({ kind: 'done', said: 'All done: the table is on your desktop.' })
    expect(chats.stopped).toEqual([])
  })

  it('says so when its turn failed, and another one can be asked for', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](big())
    voice.idle('chat-1', 'turn.failed')
    expect(computer.voice()).toEqual({ kind: 'note', text: VOICE_TEXT.jobFailed, done: [], chat: 'chat-1' })
    voice.api['voice.say']('try it again')
    await until(() => chats.begun.length === 2)
  })

  it('that never stops writing is stopped for the next one', async () => {
    const voice = await setUp([], [], { how: 'write' }, { finishMs: 30 })
    await voice.api['voice.begin'](big())
    await desktop.call('chat-1', 'desktop_release_control', {})
    chats.stop = (id) => {
      chats.stopped.push(id)
      queueMicrotask(() => voice.idle(id, 'turn.interrupted'))
    }
    voice.api['voice.say']('something else')
    await until(() => chats.begun.length === 2)
    expect(chats.stopped).toEqual(['chat-1'])
  })

  it('goes on in a new chat when the person deleted the old one', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](big())
    voice.idle('chat-1', turn)
    chats.gone = true
    voice.api['voice.say']('one more')
    await until(() => chats.begun.length === 2)
    expect(chats.begun[1]?.id).toBe('chat-2')
  })

  it.each([
    ['on the bar', (voice: VoiceService) => voice.api['voice.stop']()],
    ['in the chat', () => desktop.sessionGone('chat-1')]
  ])('Stop %s ends it all', async (where, stop) => {
    const voice = await setUp()
    await voice.api['voice.begin'](big())
    stop(voice)
    await sleep(0)
    expect(desktop.active()).toBe(false)
    expect(computer.bars.at(-1)).toBeNull()
    // So that it does not ask for the computer again.
    expect(chats.stopped).toEqual(where === 'on the bar' ? ['chat-1'] : [])
    voice.idle('chat-1', 'turn.interrupted')
    expect(voice.api['voice.now']()).toMatchObject({ on: false, state: { kind: 'note' }, sessionId: 'chat-1' })
  })

  it('what is written goes into the work, and the computer stays the assistant’s', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](big())
    let kept: boolean | undefined
    chats.say = (chat, text, _extra, mode) => {
      kept = voice.keeps(chat)
      chats.said.push({ id: chat, text, mode })
    }
    voice.hear({ what: 'write', value: ' only those of this year ' })
    chats.steering = true
    voice.api['voice.say']('and sort them by date')
    expect(chats.said).toEqual([
      { id: 'chat-1', text: 'only those of this year', mode: 'stop' },
      { id: 'chat-1', text: 'and sort them by date', mode: 'steer' }
    ])
    expect(kept).toBe(true)
    expect(voice.keeps('chat-1')).toBe(false)
    expect(voice.api['voice.now']().state).toMatchObject({ done: [VOICE_TEXT.jobTold('and sort them by date')] })
    expect(desktop.active('chat-1')).toBe(true)
  })

  it('a written “stop” stops the work at once, and nobody has to think about it', async () => {
    const voice = await setUp({ steps: () => ['silent'] }, [], { how: 'free' })
    await voice.api['voice.begin'](big())
    voice.hear({ what: 'write', value: 'stop that' })
    expect(desktop.active('chat-1')).toBe(false)
    expect(desktop.active()).toBe(true)
    expect(chats.stopped).toEqual(['chat-1'])
    expect(chats.said).toEqual([])
    expect(computer.voice()).toMatchObject({ kind: 'note', text: VOICE_TEXT.stopped })
    await sleep(50)
    expect(google?.conversations.flatMap((c) => c.questions)).toEqual([])
    // The next task goes to the same chat.
    voice.idle('chat-1', 'turn.interrupted')
    expect(voice.api['voice.now']()).toMatchObject({ on: true, sessionId: 'chat-1' })
  })

  it('Stop, or a computer that locks, ends all of it: the work, the microphone, the line and the bar', async () => {
    const voice = await setUp({}, [], { how: 'free' })
    await voice.api['voice.begin'](big())
    await until(() => google?.conversations.length === 1)
    desktop.stop('The computer was locked.')
    await until(() => chats.stopped.length === 1 && google?.conversations[0]?.closed !== null)
    expect(desktop.active()).toBe(false)
    expect(computer.bars.at(-1)).toBeNull()
    expect(computer.last).toMatch(/^The computer was locked\./)
    // The screen in Celeste still says why, for when they come back.
    expect(voice.api['voice.now']()).toMatchObject({ on: false, sessionId: 'chat-1', state: { kind: 'note', text: 'The computer was locked.' } })
    voice.hear({ what: 'write', value: 'go on' })
    await sleep(50)
    expect(chats.said).toEqual([])
    expect(chats.begun).toHaveLength(1)
  })

  it('the assistant’s answer to it is shown when it goes on, and makes room again', async () => {
    const voice = await setUp([], [], { how: 'write' }, { replyMs: 60 })
    await voice.api['voice.begin'](big())
    voice.api['voice.say']('is the big one in it')
    chats.answer = 'Yes, the one of 900 is in it.'
    desktop.doing('chat-1', 'Invoice 4 of 9')
    await until(() => computer.job()?.kind === 'note')
    expect(computer.job()).toEqual({ kind: 'note', text: 'Yes, the one of 900 is in it.', done: [] })
    await until(() => computer.job()?.kind === 'working')
    expect(computer.job()).toMatchObject({ done: ['Invoice 4 of 9'] })
  })

  it('nothing asked for in a long time ends it, but never while it works', async () => {
    const voice = await setUp([], [], { how: 'write' }, { idleMs: 80 })
    await voice.api['voice.begin'](big())
    await sleep(200)
    expect(desktop.active('chat-1')).toBe(true)
    voice.idle('chat-1', turn)
    await until(() => !desktop.active())
    expect(computer.last).toBe(VOICE_TEXT.idle)
  })

  it('makes room for an assistant that is asked in a chat', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](big())
    expect((await desktop.call('another', 'desktop_request_control', { reason: 'a test' })).isError).toBe(true)
    voice.idle('chat-1', turn)
    expect((await desktop.call('another', 'desktop_request_control', { reason: 'a test' })).isError).toBe(false)
    expect(voice.api['voice.now']().on).toBe(false)
    expect(desktop.active('another')).toBe(true)
  })
})

describe('talking while an assistant works', () => {
  const calls = (...list: Step[][]): Partial<StandInOptions> => ({ steps: (_q, n) => list[n - 1] ?? ['nothing'], hears: () => 'A sentence' })

  it('begins with nothing but a voice, and that becomes the task', async () => {
    const voice = await setUp(calls([{ call: 'start_task', args: { task: 'Tidy my desktop' } }, { talk: 0, say: 'I am on it.', sound: 100 }]), [], { how: 'free' })
    await voice.api['voice.begin'](big({ text: '' }))
    expect(computer.voice()).toEqual({ kind: 'ready' })
    expect(chats.made).toEqual([])
    say(voice)
    await until(() => chats.begun.length === 1)
    expect(chats.begun[0]).toMatchObject({ id: 'chat-1', text: 'Tidy my desktop' })
    await until(() => computer.played === 4800)
    expect(google?.conversations[0]?.questions[0]).toMatchObject({ told: ['[Nothing is being done now.]'] })
    // Not a name of anything on the screen is told.
    expect(JSON.stringify(google?.conversations[0]?.got)).not.toContain('Inbox')
    expect(computer.fields).toBe(0)
  }, 15_000)

  it('goes into the work, with how that stands told to Gemini', async () => {
    const voice = await setUp(calls([{ call: 'tell_assistant', args: { message: 'Leave out the drafts' } }, { talk: 0, say: 'I passed it on.' }]), [], { how: 'free' })
    await voice.api['voice.begin'](big())
    desktop.doing('chat-1', 'Invoice 3 of 9')
    voice.hear({ what: 'talk' })
    expect(computer.job()).toEqual({ kind: 'listening' })
    voice.hear({ what: 'finish' })
    await until(() => chats.said.length === 1)
    expect(chats.said).toEqual([{ id: 'chat-1', text: 'Leave out the drafts', mode: 'stop' }])
    expect(google?.conversations[0]?.questions[0]?.told).toEqual([`[The assistant is working on this: “${task}”. What it is doing now: “Invoice 3 of 9”]`])
    await until(() => computer.job()?.kind === 'note')
    expect(computer.job()).toMatchObject({ text: 'I passed it on.' })
    expect(desktop.active('chat-1')).toBe(true)
  }, 15_000)

  it('“stop that” stops the work and not the conversation', async () => {
    const voice = await setUp(calls([{ call: 'stop_task', args: {} }, { talk: 0, say: 'I stopped it.' }]), [], { how: 'free' })
    await voice.api['voice.begin'](big())
    say(voice)
    await until(() => chats.stopped.length === 1)
    expect(desktop.active('chat-1')).toBe(false)
    expect(desktop.active()).toBe(true)
    voice.idle('chat-1', 'turn.interrupted')
    await until(() => computer.voice()?.kind === 'note' && (computer.voice() as { text: string }).text === 'I stopped it.')
    expect(voice.api['voice.now']().on).toBe(true)
  }, 15_000)

  it('it says by itself when it is finished, but not to somebody who only writes', async () => {
    const voice = await setUp(calls([{ talk: 0, say: 'Your table is ready.', sound: 100 }]), [], { how: 'press' })
    await voice.api['voice.begin'](big())
    await desktop.call('chat-1', 'desktop_release_control', { said: 'The table has 14 totals.' })
    await until(() => computer.played > 0)
    expect(google?.conversations[0]?.questions[0]?.text).toBe(`[Tell the person: The task “${task}” is finished. The assistant says: “The table has 14 totals.”]`)
    await sleep(30)
    // The bar keeps the assistant's own words, which say more.
    expect(computer.voice()).toMatchObject({ kind: 'done', said: 'The table has 14 totals.', chat: 'chat-1' })
  }, 15_000)

  it('what is written reaches the assistant even when Google cannot be reached', async () => {
    const voice = await setUp({}, [], { how: 'free' })
    await google?.stop()
    await voice.api['voice.begin'](big())
    voice.api['voice.say']('only this year')
    await until(() => chats.said.length === 1, 15_000)
    expect(chats.said[0]?.text).toBe('only this year')
  }, 20_000)

  it('goes on with the other model when the first is used up, says so at the end, and remembers it', async () => {
    const voice = await setUp({ steps: () => [{ talk: 0, say: 'Hello.' }], refuses: (_n, model) => (model === 'gemini-live-1' ? { code: 1011, reason: 'You exceeded your current quota' } : undefined) }, [], { how: 'free' })
    await voice.api['voice.begin'](big({ text: '' }))
    say(voice)
    await until(() => (computer.voice() as { text?: string } | undefined)?.text === 'Hello.')
    expect(google?.knocks).toBe(2)
    voice.api['voice.stop']()
    await until(() => computer.bars.at(-1) === null)
    expect(computer.last).toContain(VOICE_TEXT.moved)
    // The next time nobody asks the one that is used up.
    await voice.api['voice.begin'](big({ text: '' }))
    say(voice)
    await until(() => google?.conversations.length === 2)
    expect(google?.knocks).toBe(3)
    expect(google?.conversations.map((c) => c.setup['model'])).toEqual(['models/gemini-4-live', 'models/gemini-4-live'])
  }, 15_000)

  it('a key that is refused leaves the writing', async () => {
    const voice = await setUp({}, [], { how: 'free' })
    key = 'another-key'
    await voice.api['voice.begin'](big())
    await until(() => computer.job()?.kind === 'note')
    expect(computer.job()).toMatchObject({ text: VOICE_TEXT.talkEnds(VOICE_TEXT.keyRefused) })
    expect(computer.ears.at(-1)).toMatchObject({ can: false })
    voice.api['voice.say']('only this year')
    await until(() => chats.said.length === 1)
  }, 15_000)
})

describe('a question of the assistant', () => {
  const send: VoiceQuestion = { id: 'q1', text: 'Press “Send”?' }
  const calls = (...list: Step[][]): Partial<StandInOptions> => ({ steps: (_q, n) => list[n - 1] ?? ['nothing'] })
  const answer = (text: string): Step => ({ call: 'answer_question', args: { answer: text } })
  const start = async (o: Parameters<typeof setUp>[0], how: Partial<VoiceTalk> = { how: 'free', aloud: false }) => {
    const voice = await setUp(o, [], how)
    await voice.api['voice.begin'](big())
    return voice
  }

  it('is on the bar, and a spoken yes answers it', async () => {
    const voice = await start({ ...calls([answer('yes'), { talk: 0, say: 'Okay.' }]), hears: () => 'Yes, go ahead.' })
    asks(send)
    expect(computer.job()).toEqual({ kind: 'asking', heard: task, label: '', question: send.text, chat: 'chat-1' })
    say(voice)
    expect(computer.job()).toMatchObject({ kind: 'asking', question: send.text, says: 'last' })
    await until(() => answers.length === 1)
    expect(answers).toEqual([['q1', { yes: true }]])
    expect(google?.conversations[0]?.questions[0]?.told).toEqual([expect.stringContaining(`waits for the person's answer to this question: “${send.text}”`)])
    await until(() => !!google?.conversations[0]?.results.length)
    expect(google?.conversations[0]?.results[0]?.text).toBe('Their answer was passed on.')
    // It goes on by itself, and nothing was said to the assistant.
    expect(chats.said).toEqual([])
    await until(() => computer.job()?.kind !== 'asking')
    expect(desktop.active('chat-1')).toBe(true)
  }, 15_000)

  it('a spoken no is a no, whatever Gemini makes of it', async () => {
    const voice = await start({ ...calls([answer('yes'), { talk: 0, say: 'Okay.' }]), hears: () => 'No, thank you.' })
    asks(send)
    say(voice)
    await until(() => answers.length === 1)
    expect(answers).toEqual([['q1', { yes: false }]])
  }, 15_000)

  it.each<[string, Step]>([
    ['calls it the answer', answer('yes')],
    ['only says okay', { talk: 50, say: 'Okay.' }]
  ])('a yes to one question does not answer the next, which came up meanwhile, when Gemini %s', async (_what, step) => {
    const steps = (_q: unknown, n: number): Step[] => {
      if (n > 1) return ['nothing']
      // The first was answered in the chat, while the yes was on its way.
      asks({ id: 'q2', text: 'Press “Delete”?' })
      return [step]
    }
    const voice = await start({ steps, hears: () => 'Yes.' })
    asks(send)
    say(voice)
    await until(() => question?.id === 'q2')
    await sleep(300)
    expect(answers).toEqual([])
    expect(desktop.question('chat-1')?.id).toBe('q2')
  }, 15_000)

  it.each<[string, string, string, string[] | undefined, string]>([
    ['nobody was heard', '', 'Green', ['Blue', 'Green'], 'Nobody was heard to say anything.'],
    ['it was neither yes nor no', 'What does it say?', 'What does it say?', undefined, 'That was neither a yes nor a no.']
  ])('is not answered when %s, whatever Gemini calls it', async (_what, heard, called, options, why) => {
    const voice = await start({ ...calls([answer(called), { talk: 0, say: 'Once more, please.' }]), hears: () => heard })
    asks(options ? { ...send, options } : send)
    say(voice)
    await until(() => (google?.conversations[0]?.results.length ?? 0) === 1)
    expect(google?.conversations[0]?.results[0]?.text).toContain(why)
    expect(answers).toEqual([])
    expect(desktop.question('chat-1')?.id).toBe('q1')
  }, 15_000)

  it('is said aloud, and that cannot answer it', async () => {
    await start(calls([{ talk: 0, say: 'Shall I press Send?', sound: 100 }, answer('yes')]), { how: 'press', aloud: true })
    asks(send)
    await until(() => computer.played > 0)
    expect(google?.conversations[0]?.questions[0]?.text).toContain(send.text)
    await sleep(100)
    expect(answers).toEqual([])
    // The next question is said too, and one that was asked already is not.
    desktop.questions('chat-1')
    asks({ id: 'q2', text: 'Press “Delete”?' })
    await until(() => google?.conversations[0]?.questions.length === 2)
    expect(google?.conversations[0]?.questions[1]?.text).toContain('Delete')
    await sleep(100)
    expect(answers).toEqual([])
  }, 15_000)

  it('written: yes and no answer it, and anything else is a no and goes to the assistant', async () => {
    const voice = await start([], { how: 'write' })
    asks(send)
    voice.hear({ what: 'write', value: 'Yes' })
    asks({ ...send, id: 'q2' })
    voice.api['voice.say']('no, thanks')
    expect(chats.said).toEqual([])
    asks({ ...send, id: 'q3' })
    voice.api['voice.say']('write to Dana first')
    expect(answers).toEqual([['q1', { yes: true }], ['q2', { yes: false }], ['q3', { yes: false }]])
    expect(chats.said).toMatchObject([{ text: 'write to Dana first' }])
    // "Stop" is still stop.
    asks({ ...send, id: 'q4' })
    voice.api['voice.say']('stop')
    expect(desktop.active('chat-1')).toBe(false)
    expect(answers).toHaveLength(3)
  })

  it('something else that is written while they can talk is a no at once, and goes to the assistant', async () => {
    const voice = await start(calls([{ call: 'tell_assistant', args: { message: 'write to Dana first' } }, { talk: 0, say: 'I passed it on.' }]))
    asks(send)
    voice.api['voice.say']('write to Dana first')
    expect(answers).toEqual([['q1', { yes: false }]])
    await until(() => chats.said.length === 1)
    expect(answers).toHaveLength(1)
  }, 15_000)

  it('with a choice is answered with what they chose, in writing or with the voice', async () => {
    const voice = await start({ ...calls([answer('Green'), { talk: 0, say: 'Green it is.' }]), hears: () => 'The green one, please.' })
    asks({ id: 'q1', text: 'Which colour?', options: ['Blue', 'Green'] })
    expect(computer.job()).toMatchObject({ kind: 'asking', options: ['Blue', 'Green'] })
    // There is no Yes on the bar.
    voice.hear({ what: 'write', value: 'something darker' })
    asks({ id: 'q2', text: 'Which colour?', options: ['Blue', 'Green'] })
    say(voice)
    await until(() => answers.length === 2)
    expect(answers).toEqual([['q1', { words: 'something darker' }], ['q2', { words: 'Green' }]])
    expect(google?.conversations[0]?.questions[0]?.told[0]).toContain('They can choose: “Blue”, “Green”')
  }, 15_000)

  it('the buttons answer it, and a second press does not answer the next one, which nobody has read', async () => {
    const voice = await start([], { how: 'write' })
    asks(send)
    voice.hear({ what: 'yes' })
    asks({ id: 'q2', text: 'Press “Delete”?' })
    voice.hear({ what: 'yes' })
    expect(answers).toEqual([['q1', { yes: true }]])
    await sleep(600)
    voice.hear({ what: 'no' })
    expect(answers).toEqual([['q1', { yes: true }], ['q2', { yes: false }]])
    // Nothing waits.
    voice.hear({ what: 'yes' })
    expect(answers).toHaveLength(2)
  })

  it('of a quick request is answered with the voice, all the way to the press', async () => {
    computer = new Computer()
    const voice = await setUp({ steps: (q, n) => (n === 1 ? [{ click: ['Send'] }] : q.text === null ? [answer('yes')] : [{ talk: 0, say: 'Done' }]), hears: () => 'Yes.' }, [], { how: 'free', aloud: false })
    await voice.api['voice.begin'](quick({ text: 'send it' }))
    await until(() => computer.voice()?.kind === 'asking', 10_000)
    expect(computer.pressed).toEqual([])
    say(voice)
    await until(() => computer.pressed.length === 1, 10_000)
    expect(computer.pressed).toEqual(['Send'])
    await until(() => computer.voice()?.kind === 'done', 10_000)
  }, 25_000)
})

describe('a phone as the remote', () => {
  const s24 = { id: 'p1', name: 'Galaxy S24' }
  const other = { id: 'p2', name: 'Old phone' }
  const from = async (steps: Step[] | Partial<StandInOptions> = [], where: PhoneRemoteAsk['where'] = window, limits: VoiceServiceDeps['limits'] = {}, more: { aloud?: boolean; how?: VoiceTalk } = {}) => {
    const voice = await setUp(steps, [], more.how ?? { how: 'free' }, limits)
    await voice.remote.begin(s24, { where, minutes: 20, ...(more.aloud === undefined ? {} : { aloud: more.aloud }) })
    return voice
  }
  const seen = (voice: VoiceService) => voice.remote.now('p1')

  it('begins with the window that was chosen, says who it is, and leaves the microphone and the field alone', async () => {
    const voice = await from()
    expect(computer.bars[0]).toMatchObject({ scope: { kind: 'window', id: 7 }, voice: { kind: 'ready' }, by: 'Galaxy S24' })
    expect(seen(voice)).toMatchObject({ on: true, mine: true, by: 'Galaxy S24', state: { kind: 'ready' }, question: null, whole: false, most: VOICE_LIMITS.maxWritten, sessionId: null })
    expect((seen(voice).until ?? 0) - Date.now()).toBeGreaterThan(19 * 60_000)
    expect(voice.api['voice.now']()).toMatchObject({ on: true, by: 'Galaxy S24' })
    await voice.api['voice.talk']({ how: 'press' })
    await sleep(30)
    expect([computer.ears, computer.fields]).toEqual([[], 0])
  })

  it('one written sentence presses three things, one after another', async () => {
    const voice = await from([{ click: ['Inbox'] }, { click: ['Send later'] }, { click: ['Archive'] }, { talk: 100, say: 'All three.', sound: 100 }])
    computer.things = [{ id: 1, name: 'Inbox', x: 5, y: 5 }, { id: 2, name: 'Send later', x: 5, y: 50 }, { id: 3, name: 'Archive', x: 5, y: 90 }]
    voice.remote.say('p1', 'inbox, send later, archive', null)
    await until(() => seen(voice).question !== null || seen(voice).state?.kind === 'done', 10_000)
    if (seen(voice).question) voice.remote.answer('p1', seen(voice).question?.id, { yes: true })
    await until(() => seen(voice).state?.kind === 'done', 10_000)
    expect(computer.pressed).toEqual(['Inbox', 'Send later', 'Archive'])
    // Nobody is there to hear it.
    expect(computer.played).toBe(0)
  }, 25_000)

  it('Send waits for the Yes on the phone, and an answer to another question is none', async () => {
    const voice = await from([{ click: ['Send'] }, { talk: 0, say: 'Sent.' }])
    voice.remote.say('p1', 'send it', null)
    await until(() => seen(voice).question !== null, 10_000)
    expect(seen(voice)).toMatchObject({ state: { kind: 'asking', label: 'Send' }, question: { text: VOICE_TEXT.ask('Send') } })
    expect(() => voice.remote.answer('p1', 'ask-0', { yes: true })).toThrow(VOICE_TEXT.questionGone)
    expect(() => voice.remote.answer('p1', seen(voice).question?.id, { words: 'yes' })).toThrow('The request was not valid.')
    // It was written before the question was on the phone.
    expect(() => voice.remote.say('p1', 'yes', null)).toThrow(VOICE_TEXT.questionCame)
    await sleep(50)
    expect(computer.pressed).toEqual([])
    const { id } = seen(voice).question as VoiceQuestion
    voice.remote.answer('p1', id, { yes: true })
    await until(() => computer.pressed.length === 1)
    expect(() => voice.remote.answer('p1', id, { yes: true })).toThrow(VOICE_TEXT.questionGone)
    expect(() => voice.remote.say('p1', 'yes', id)).toThrow(VOICE_TEXT.questionGone)
  }, 15_000)

  it('the person at the computer can answer it too, and do nothing else there', async () => {
    const voice = await from([{ click: ['Send'] }, { talk: 0, say: 'Sent.' }])
    voice.hear({ what: 'write', value: 'open the inbox' })
    voice.hear({ what: 'talk' })
    expect(seen(voice).state).toEqual({ kind: 'ready' })
    expect(() => voice.api['voice.say']('open the inbox')).toThrow(VOICE_TEXT.remoteBusy('Galaxy S24'))
    await expect(voice.api['voice.begin'](quick())).rejects.toThrow(VOICE_TEXT.remoteBusy('Galaxy S24'))
    await sleep(200)
    expect(google?.conversations.flatMap((c) => c.questions) ?? []).toEqual([])
    voice.remote.say('p1', 'send it', null)
    await until(() => seen(voice).question !== null, 10_000)
    voice.hear({ what: 'yes' })
    await until(() => computer.pressed.length === 1)
    expect(seen(voice).question).toBeNull()
  }, 15_000)

  it('a moved mouse waits for Continue on the phone', async () => {
    const voice = await from([{ click: ['Inbox'] }, { talk: 0, say: 'Open.' }])
    const act = computer.host.act
    let moved = true
    computer.host.act = async (a) => (moved ? { ok: false, reason: 'moved', moved: true } : act(a))
    voice.remote.say('p1', 'open the inbox', null)
    await until(() => seen(voice).state?.kind === 'paused', 10_000)
    expect(seen(voice).state).toEqual({ kind: 'paused', heard: 'open the inbox', text: VOICE_TEXT.theirMouse, go: 'continue' })
    expect(voice.api['voice.now']().state?.kind).toBe('paused')
    moved = false
    await sleep(200)
    expect(computer.pressed).toEqual([])
    expect(() => voice.remote.resume('p2')).toThrow(VOICE_TEXT.remoteBusy('Galaxy S24'))
    voice.remote.resume('p1')
    await until(() => seen(voice).state?.kind === 'done', 10_000)
    expect(computer.pressed).toEqual(['Inbox'])
  }, 15_000)

  it('another phone sees only that it is on, can do nothing with it, and can stop it', async () => {
    const voice = await from()
    voice.remote.say('p1', 'something private', null)
    expect(voice.remote.now('p2')).toEqual({ on: true, mine: false, by: 'Galaxy S24' })
    expect(await voice.remote.look(other)).toEqual({ now: { on: true, mine: false, by: 'Galaxy S24' }, why: null, windows: [], quick: true, talk: true, helper: { label: 'A Model', vendor: 'Claude Agent' }, watch: false })
    const busy = VOICE_TEXT.remoteBusy('Galaxy S24')
    expect(() => voice.remote.say('p2', 'x', null)).toThrow(busy)
    expect(() => voice.remote.answer('p2', 'x', { yes: true })).toThrow(busy)
    await expect(voice.remote.begin(other, { where: window, minutes: 20 })).rejects.toThrow(busy)
    voice.remote.stop(other)
    expect(desktop.active()).toBe(false)
    expect(computer.last).toMatch(/^Stopped on Old phone\./)
    // The one that had it is told why, and the other one is not.
    expect(seen(voice)).toEqual({ on: false, mine: false, by: null, ended: computer.last, sessionId: null })
    expect(voice.remote.now('p2')).toEqual({ on: false, mine: false, by: null })
    expect(() => voice.remote.say('p1', 'x', null)).toThrow(VOICE_TEXT.remoteOver)
  }, 15_000)

  it('does not touch what somebody does at the computer', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](quick())
    expect(voice.remote.now('p1')).toEqual({ on: true, mine: false, by: null })
    await expect(voice.remote.begin(s24, { where: window, minutes: 20 })).rejects.toThrow(VOICE_TEXT.remoteHere)
    expect(() => voice.remote.say('p1', 'x', null)).toThrow(VOICE_TEXT.remoteHere)
    voice.remote.stop(s24)
    voice.remote.gone()
    expect(desktop.active()).toBe(true)
  })

  it('is refused while the switch is off, while the computer is locked, and with nobody to do it', async () => {
    const voice = await setUp()
    const ask = { where: window, minutes: 20 }
    const refused = async (why: string) => {
      expect(await voice.remote.look(s24)).toMatchObject({ why, windows: [] })
      await expect(voice.remote.begin(s24, ask)).rejects.toThrow(why)
    }
    allowed = false
    await refused(VOICE_TEXT.remoteOff)
    allowed = true
    locked = true
    await refused(VOICE_TEXT.locked)
    locked = false
    who = null
    // With a Gemini key there is still somebody for one window.
    expect(await voice.remote.look(s24)).toMatchObject({ why: null, helper: null, quick: true, windows: [{ id: 7 }] })
    await expect(voice.remote.begin(s24, { ...ask, where: screen })).rejects.toThrow(VOICE_TEXT.remoteNobody)
    key = null
    await refused(VOICE_TEXT.remoteNobody)
    for (const bad of [undefined, {}, { where: window }, { minutes: 20 }, { where: { kind: 'window' }, minutes: 20 }]) {
      key = KEY
      await expect(voice.remote.begin(s24, bad as never)).rejects.toThrow('The request was not valid.')
    }
    expect(computer.bars).toEqual([])
    // Switched off while it is on: Settings stops it, and before that nothing more is taken.
    await voice.remote.begin(s24, ask)
    allowed = false
    expect(() => voice.remote.say('p1', 'x', null)).toThrow(VOICE_TEXT.remoteOff)
  })

  it('the never list counts from a phone too', async () => {
    const voice = await setUp([], ['bank'])
    computer.list.push({ id: 8, title: 'Accounts', app: 'bank', focused: false })
    expect((await voice.remote.look(s24)).windows).toEqual([{ id: 7, title: 'Mail', app: 'mail' }])
    await expect(voice.remote.begin(s24, { where: { kind: 'window', windowId: 8 }, minutes: 20 })).rejects.toThrow(/not open any more/)
  })

  it('ends when the phone is removed, or phones are switched off', async () => {
    const voice = await from()
    voice.remote.gone('p2')
    expect(desktop.active()).toBe(true)
    voice.remote.gone('p1')
    expect(desktop.active()).toBe(false)
    await voice.remote.begin(s24, { where: window, minutes: 20 })
    voice.remote.gone()
    expect(desktop.active()).toBe(false)
  })

  it('a big task goes to the assistant, whose questions are answered on the phone, and then it waits for the next', async () => {
    const voice = await from([], screen)
    expect(seen(voice)).toMatchObject({ whole: true, most: VOICE_LIMITS.maxTask })
    voice.remote.say('p1', task, null)
    await until(() => chats.begun.length === 1)
    expect(chats.begun[0]?.extra).toMatch(/phone/)
    expect(chats.made[0]).toMatchObject({ vendor: 'claude', model: 'a-model', mode: 'voice' })
    expect(computer.bars.at(-1)).toMatchObject({ by: 'Galaxy S24', job: { kind: 'working' } })
    expect((seen(voice).until ?? 0) > Date.now()).toBe(true)
    asks({ id: 'q1', text: 'Which year?', options: ['2025', '2026'] })
    expect(seen(voice)).toMatchObject({ sessionId: 'chat-1', question: { id: 'q1', options: ['2025', '2026'] } })
    expect(() => voice.remote.answer('p1', 'q1', { yes: true })).toThrow('The request was not valid.')
    voice.remote.answer('p1', 'q1', { words: '2026' })
    asks({ id: 'q2', text: 'Press “Send”?' })
    voice.remote.say('p1', 'no', 'q2')
    expect(answers).toEqual([['q1', { words: '2026' }], ['q2', { yes: false }]])
    // Something to change goes into the task, as at the computer.
    voice.remote.say('p1', 'only the paid ones', null)
    expect(chats.said).toMatchObject([{ id: 'chat-1', text: 'only the paid ones' }])
    chats.answer = 'The table has 14 totals.'
    voice.idle('chat-1', turn)
    expect(seen(voice)).toMatchObject({ on: true, mine: true, state: { kind: 'done', said: 'The table has 14 totals.' }, sessionId: 'chat-1' })
    await sleep(30)
    expect([computer.fields, computer.ears]).toEqual([0, []])
    expect(google?.knocks).toBe(0)
  }, 15_000)

  // --- talking there ---
  let press = 0
  /** They hold the button and say something. The pieces can arrive in any order. */
  const talks = (voice: VoiceService, asked: string | null = null, order = [0, 1, 2], phone = 'p1') => {
    const id = `press-${++press}`
    const all: PhoneTalk[] = [0, 1, 2].map((n) => ({ id, n, sound: toB64(new Uint8Array(640).fill(n + 1)), ...(n ? {} : { asked }), ...(n === 2 ? { end: 'said' as const } : {}) }))
    for (const n of order) voice.remote.talk(phone, all[n])
  }
  const heard = () => google?.conversations.flatMap((c) => c.questions).filter((q) => q.sound.length) ?? []

  it('what is said there is done here, without the microphone and the loudspeaker of the computer', async () => {
    const voice = await from({ steps: () => [{ click: ['Inbox'] }, { talk: 20, say: 'It is open.', sound: 200 }], hears: () => 'Open the inbox' })
    expect(seen(voice)).toMatchObject({ talk: true })
    expect(await voice.remote.look(s24)).toMatchObject({ talk: true })
    talks(voice, null, [1, 0, 2])
    await until(() => seen(voice).state?.kind === 'done', 10_000)
    expect(computer.pressed).toEqual(['Inbox'])
    expect(seen(voice).state).toMatchObject({ heard: 'Open the inbox', said: 'It is open.' })
    // Every piece, once and in order.
    expect([...(heard()[0]?.sound ?? [])]).toEqual([1, 2, 3].flatMap((n) => Array(640).fill(n)))
    expect([computer.ears, computer.fields, computer.played]).toEqual([[], 0, 0])
  }, 15_000)

  it('yes can be said there, to the question that was on the phone and to no other', async () => {
    const voice = await from({ steps: (q, n) => (n === 1 ? [{ click: ['Send'] }] : q.text === null ? [{ call: 'answer_question', args: { answer: 'yes' } }] : [{ talk: 0, say: 'Done' }]), hears: () => 'Yes.' })
    voice.remote.say('p1', 'send it', null)
    await until(() => seen(voice).question !== null, 10_000)
    expect(() => talks(voice, null)).toThrow(VOICE_TEXT.questionCame)
    expect(() => talks(voice, 'ask-0')).toThrow(VOICE_TEXT.questionCame)
    await sleep(100)
    expect(heard()).toEqual([])
    talks(voice, seen(voice).question?.id)
    await until(() => computer.pressed.length === 1, 10_000)
    expect(computer.pressed).toEqual(['Send'])
    expect(() => talks(voice, 'ask-0')).toThrow(VOICE_TEXT.questionGone)
  }, 25_000)

  it('only the phone that began can talk, and only with a Gemini key', async () => {
    const voice = await from()
    expect(() => talks(voice, null, [0], 'p2')).toThrow(VOICE_TEXT.remoteBusy('Galaxy S24'))
    allowed = false
    expect(() => talks(voice)).toThrow(VOICE_TEXT.remoteOff)
    allowed = true
    voice.remote.stop(s24)
    expect(() => talks(voice)).toThrow(VOICE_TEXT.remoteOver)
    key = null
    await voice.remote.begin(s24, { where: window, minutes: 20 })
    expect(seen(voice)).toMatchObject({ talk: false })
    expect(await voice.remote.look(s24)).toMatchObject({ talk: false })
    expect(() => talks(voice)).toThrow(VOICE_TEXT.notHearing)
    expect(heard()).toEqual([])
  })

  it('half a sentence is not done, and the phone hears why', async () => {
    const voice = await from({ steps: () => [{ click: ['Inbox'] }], hears: () => 'Open the' }, window, { talkLostMs: 80 })
    talks(voice, null, [0, 2])
    await until(() => seen(voice).state?.kind === 'note')
    expect(seen(voice).state).toMatchObject({ text: VOICE_TEXT.notHeard })
    await sleep(200)
    expect([heard(), computer.pressed]).toEqual([[], []])
    talks(voice)
    await until(() => computer.pressed.length === 1, 10_000)
  }, 15_000)

  it('when nobody was heard it says so, however they talk at the computer', async () => {
    for (const how of ['free', 'press'] as const) {
      const voice = await from({ steps: () => ['nothing'], hears: () => '' })
      talk.how = how
      for (let i = 0; i < VOICE_LIMITS.mostNoise; i++) {
        talks(voice)
        await until(() => heard().length === i + 1 && seen(voice).state?.kind === 'note', 10_000)
        expect(seen(voice).state).toMatchObject({ text: VOICE_TEXT.nothingFits('') })
      }
      desktop.stop('Next.')
      await google?.stop()
    }
  }, 25_000)

  // --- its voice there ---
  /** So many milliseconds were heard on the phone (one byte for each of the 24 samples). */
  const ms = (pieces = spoken) => pieces.reduce((sum, p) => sum + fromB64(p.sound).length, 0) / 24
  const things = () => [...new Set(spoken.filter((p) => p.sound).map((p) => p.at))]

  it('its voice is heard on that phone and nowhere else, whatever was chosen for the computer', async () => {
    for (const how of [{ how: 'free', aloud: true }, { how: 'write', aloud: false }] as const) {
      const voice = await from({ steps: () => [{ click: ['Inbox'] }, { talk: 20, say: 'It is open.', sound: 200 }], hears: () => 'Open the inbox' }, window, {}, { aloud: true, how })
      expect(seen(voice)).toMatchObject({ aloud: true })
      for (let i = 1; i <= 2; i++) {
        talks(voice)
        await until(() => ms() === 200 * i && seen(voice).state?.kind === 'done', 10_000)
      }
      expect(spoken.every((p) => p.type === 'remoteVoice' && p.phone === 'p1')).toBe(true)
      // The phone can tell the two answers apart, and the second one is the later one.
      expect(things()).toHaveLength(2)
      expect(things()[1]).toBeGreaterThan(things()[0] as number)
      expect([computer.played, computer.ears]).toEqual([0, []])
      desktop.stop('Next.')
      await google?.stop()
    }
  }, 30_000)

  it('it says nothing to a phone that did not ask for it, or that switched it off', async () => {
    const steps: Partial<StandInOptions> = { steps: () => [{ click: ['Inbox'] }, { talk: 20, say: 'It is open.', sound: 200 }], hears: () => 'Open the inbox' }
    const voice = await from(steps)
    expect(seen(voice)).toMatchObject({ aloud: false })
    talks(voice)
    await until(() => seen(voice).state?.kind === 'done', 10_000)
    expect(spoken).toEqual([])
    voice.remote.hear('p1', true)
    expect(seen(voice)).toMatchObject({ aloud: true })
    talks(voice)
    await until(() => ms() === 200, 10_000)
    voice.remote.hear('p1', false)
    // What it was saying is over at once.
    expect(spoken.at(-1)).toMatchObject({ phone: 'p1', sound: '' })
    expect(spoken.at(-1)?.at).toBeGreaterThanOrEqual(things()[0] as number)
    const before = spoken.length
    talks(voice)
    await until(() => computer.pressed.length === 3, 10_000)
    await sleep(300)
    expect(spoken).toHaveLength(before)
    expect(() => voice.remote.hear('p2', true)).toThrow(VOICE_TEXT.remoteBusy('Galaxy S24'))
    expect(() => voice.remote.hear('p1', 'yes')).toThrow('The request was not valid.')
    expect(seen(voice)).toMatchObject({ aloud: false })
  }, 30_000)

  it('without a Gemini key there is no voice to switch', async () => {
    const voice = await setUp()
    key = null
    await voice.remote.begin(s24, { where: window, minutes: 20, aloud: true })
    expect(seen(voice)).not.toHaveProperty('aloud')
  })

  it('it asks its questions there aloud, and an answer from anywhere ends that', async () => {
    const answered: [string, (voice: VoiceService) => void][] = [
      ['pressed on the phone', (voice) => voice.remote.answer('p1', seen(voice).question?.id, { yes: true })],
      ['written on the phone', (voice) => voice.remote.say('p1', 'yes', seen(voice).question?.id ?? null)],
      ['said on the phone', (voice) => talks(voice, seen(voice).question?.id)],
      ['pressed at the computer', (voice) => voice.hear({ what: 'yes' })]
    ]
    for (const [how, answer] of answered) {
      const voice = await from({ steps: (q) => (q.text?.startsWith('[Ask') ? [{ talk: 0, say: 'Shall I press Send?', sound: 300 }] : q.text === null ? [{ call: 'answer_question', args: { answer: 'yes' } }] : [{ click: ['Send'] }]), hears: () => 'Yes.' }, window, {}, { aloud: true, how: { how: 'write', aloud: false } })
      voice.remote.say('p1', 'send it', null)
      await until(() => ms() === 300, 10_000)
      const [asks] = things()
      expect(spoken.at(-1)?.sound, how).not.toBe('')
      await sleep(520)
      const before = spoken.length
      answer(voice)
      await until(() => computer.pressed.length === 1, 10_000)
      // What is on its way to the phone then is not played there any more, and what comes next is.
      const over = spoken.slice(before).find((p) => !p.sound)
      expect(over, how).toBeDefined()
      expect(over?.at, how).toBeGreaterThanOrEqual(asks as number)
      desktop.stop('Next.')
      await google?.stop()
    }
  }, 45_000)

  it('whoever talks into it hears the answer, and not the rest of what it was saying', async () => {
    let n = 0
    const voice = await from({ steps: () => (++n === 1 ? [{ talk: 8_000, say: 'There are three switches.', sound: 300, along: true }] : [{ talk: 0, say: 'It is the second one.', sound: 200 }]), hears: () => 'Which one' }, window, {}, { aloud: true })
    talks(voice)
    await until(() => ms() === 300, 10_000)
    talks(voice)
    await until(() => ms() === 500, 10_000)
    const over = spoken.filter((p) => !p.sound).at(-1)
    expect(over?.at).toBe(things()[0])
    expect(things()[1]).toBeGreaterThan(over?.at as number)
  }, 25_000)

  it('it tells them there that a big task is finished, once they have talked', async () => {
    const voice = await from({ steps: (q) => (q.text === null ? [{ call: 'start_task', args: { task } }, { talk: 0, say: 'I am on it.', sound: 100 }] : [{ talk: 0, say: 'It is finished, with 14 totals.', sound: 400 }]), hears: () => task }, screen, {}, { aloud: true })
    talks(voice)
    await until(() => chats.begun.length === 1 && ms() === 100, 10_000)
    chats.answer = 'The table has 14 totals.'
    voice.idle('chat-1', turn)
    await until(() => ms() === 500, 10_000)
    expect(google?.conversations.at(-1)?.questions.at(-1)?.text).toMatch(/^\[Tell the person: .*14 totals/s)
    expect(things()).toHaveLength(2)
    expect(computer.played).toBe(0)
  }, 25_000)

  it('for a big task Google is asked only when they talk, and what they write goes straight to the assistant', async () => {
    let words = task
    const voice = await from({ steps: () => [words === task ? { call: 'start_task', args: { task } } : { call: 'tell_assistant', args: { message: words } }, { talk: 0, say: 'It knows.' }], hears: () => words }, screen)
    await sleep(100)
    expect(google?.knocks).toBe(0)
    talks(voice)
    await until(() => chats.begun.length === 1, 10_000)
    expect(chats.begun[0]?.text).toBe(task)
    words = 'only the paid ones'
    await until(() => !!google?.conversations[0]?.results.length)
    await sleep(50)
    talks(voice)
    await until(() => chats.said.length === 1, 10_000)
    expect(chats.said).toMatchObject([{ id: 'chat-1', text: 'only the paid ones' }])
    await sleep(50)
    const asked = heard().length
    voice.remote.say('p1', 'and in blue', null)
    expect(chats.said.at(-1)).toMatchObject({ text: 'and in blue' })
    chats.answer = 'The table has 14 totals.'
    voice.idle('chat-1', turn)
    await sleep(150)
    // Nothing is said aloud, so nobody is asked to say it.
    expect(google?.conversations.flatMap((c) => c.questions)).toHaveLength(asked)
    expect([computer.ears, computer.played]).toEqual([[], 0])
  }, 25_000)

  it('without Google the talking is over there too, and they can still write', async () => {
    const voice = await from({ refuses: () => ({ code: 1008, reason: 'Your project has been denied access' }) }, screen)
    talks(voice)
    await until(() => seen(voice).talk === false, 10_000)
    expect(seen(voice)).toMatchObject({ on: true, state: { kind: 'note', text: expect.stringContaining('You can still write.') } })
    expect(() => talks(voice)).toThrow(VOICE_TEXT.notHearing)
    voice.remote.say('p1', task, null)
    await until(() => chats.begun.length === 1)
    expect(computer.ears).toEqual([])
  }, 15_000)

  it('ends by itself when the phone is not heard of any more', async () => {
    const voice = await setUp([], [], { how: 'write' }, { idleMs: 60 })
    await voice.remote.begin(s24, { where: screen, minutes: 20 })
    await until(() => !desktop.active())
    expect(seen(voice).ended).toBe(VOICE_TEXT.idle)
  })
})

describe('a phone that is controlled', () => {
  const s24 = { id: 'p1', name: 'Galaxy S24' }
  let phone: StandInPhone | undefined
  let withdrawn: string[]
  const there = (change: (p: StandInPhone) => void) => (p: StandInPhone) => {
    p.apps = { Home: [{ name: 'Phone' }], Music: [{ name: 'Library' }, { name: 'Send' }] }
    p.taps = { Library: () => p.show('Music', [{ name: 'Jazz' }]), Jazz: () => p.show('Music', [{ name: 'Shuffle play' }]) }
    change(p)
  }
  /** The person says yes on the phone, unless `answer` says something else. */
  const paired = (voice: () => VoiceService, change: (p: StandInPhone) => void = () => undefined, answer: () => Promise<string | null> = async () => null): VoicePhones => ({
    list: () => [s24],
    ask: async (_phone, go) => {
      const no = await answer()
      if (no) return no
      phone = new StandInPhone(go, (ask) => voice().remote.hands('p1', ask))
      there(change)(phone)
      void phone.run()
      return null
    },
    withdraw: (go) => void withdrawn.push(go)
  })
  const onPhone = { text: '', where: { kind: 'phone', phoneId: 'p1' }, minutes: 60 } as const
  const quickly = { graceMs: 0, meetMs: 300 }
  const three: Step[] = [{ calls: [{ name: 'open', args: { program: 'Music' } }, { name: 'click', args: { buttons: ['Library', 'Jazz', 'Shuffle play'] } }] }, { talk: 0 }]
  const start = async (steps: Step[], change?: (p: StandInPhone) => void, answer?: () => Promise<string | null>) => {
    let voice: VoiceService | undefined
    withdrawn = []
    phones = paired(() => voice as VoiceService, change, answer)
    voice = await setUp(steps, [], { how: 'write' }, quickly)
    return voice
  }
  afterEach(() => {
    phone?.vanish()
    phone = undefined
  })

  it('one sentence opens an app and taps three things in it, one after the other, and nothing is touched here', async () => {
    const voice = await start(three)
    expect(voice.api['voice.phones']()).toEqual([s24])
    await voice.api['voice.begin'](onPhone)
    expect(computer.bars.at(-1)?.scope).toEqual({ kind: 'phone', name: 'Galaxy S24' })
    expect(voice.api['voice.now']()).toMatchObject({ on: true })
    voice.api['voice.say']('shuffle my jazz')
    await until(() => computer.voice()?.kind === 'done')
    expect(phone?.did).toEqual(['open Music', 'tap Library', 'tap Jazz', 'tap Shuffle play'])
    expect(computer.voice()).toMatchObject({ done: ['opened Music', 'Library', 'Jazz', 'Shuffle play'] })
    expect([computer.pressed, computer.opened, chats.begun, chats.prepared]).toEqual([[], [], [], []])
    const [question] = google?.conversations[0]?.questions ?? []
    expect(question?.text).toContain('In front: Home')
    expect(google?.conversations[0]?.results[0]?.text).toContain('Opened Music.')
  }, 15_000)

  it('what is further down in a list is looked for there, and nobody asks Gemini again for that', async () => {
    const voice = await start([{ click: ['Display'] }, { talk: 0 }], (p) => {
      p.show('Settings', [{ name: 'Network' }, { name: 'Battery' }])
      p.below = [[{ name: 'Battery' }, { name: 'Sound' }], [{ name: 'Display', more: 'Dark theme' }]]
    })
    await voice.api['voice.begin'](onPhone)
    voice.api['voice.say']('open the display settings')
    await until(() => computer.voice()?.kind === 'done')
    expect(phone?.did).toEqual(['tap Display'])
    expect(google?.conversations[0]?.results.map((r) => r.text)).toHaveLength(1)
  }, 15_000)

  it('a name that is nowhere in the list: Gemini is told what else is in it, and that is found further up again', async () => {
    const voice = await start([{ click: ['Night mode'] }, { click: ['Network'] }, { talk: 0 }], (p) => {
      p.show('Settings', [{ name: 'Network' }, { name: 'Battery' }])
      p.below = [[{ name: 'Battery' }, { name: 'Sound' }], [{ name: 'About' }]]
    })
    await voice.api['voice.begin'](onPhone)
    voice.api['voice.say']('night mode')
    await until(() => phone?.did.length === 1)
    expect(google?.conversations[0]?.results[0]?.text).toContain('There is no button “Night mode” on this screen. The same list also has: Network · Battery · Sound.')
    expect(phone?.did).toEqual(['tap Network'])
  }, 15_000)

  it('Send is asked about at the computer, and a no leaves it alone', async () => {
    const voice = await start([{ click: ['Send'] }, { talk: 0 }], (p) => (p.front = 'Music'))
    await voice.api['voice.begin'](onPhone)
    voice.api['voice.say']('send it')
    await until(() => computer.voice()?.kind === 'asking')
    expect(computer.voice()).toMatchObject({ label: 'Send' })
    voice.hear({ what: 'no' })
    await until(() => computer.voice()?.kind !== 'asking')
    expect(phone?.did).toEqual([])
    voice.api['voice.say']('send it')
    await until(() => computer.voice()?.kind === 'asking')
    await sleep(600) // an answer right after another one does not count
    voice.hear({ what: 'yes' })
    await until(() => computer.voice()?.kind === 'done')
    expect(phone?.did).toEqual(['tap Send'])
  }, 15_000)

  it('a key of the phone', async () => {
    const voice = await start([{ call: 'press_keys', args: { keys: 'back', times: 2 } }, { talk: 0 }])
    await voice.api['voice.begin'](onPhone)
    voice.api['voice.say']('go back twice')
    await until(() => computer.voice()?.kind === 'done')
    expect(phone?.did).toEqual(['back x2'])
  }, 15_000)

  it('without a yes on the phone nothing begins, and it says why', async () => {
    const voice = await start([], undefined, async () => 'The person said no on the phone.')
    await expect(voice.api['voice.begin'](onPhone)).rejects.toThrow('The person said no on the phone.')
    expect(voice.api['voice.now']().on).toBe(false)
    expect(computer.bars.filter(Boolean)).toEqual([])
    phones = undefined
  })

  it('Stop while the phone still asks takes the question back there', async () => {
    let answer: (why: string | null) => void = () => undefined
    const voice = await start([], undefined, () => new Promise((resolve) => (answer = resolve)))
    const begins = voice.api['voice.begin'](onPhone)
    await until(() => (voice.api['voice.stop'](), withdrawn.length > 0))
    answer(VOICE_TEXT.stoppedAsking)
    await expect(begins).rejects.toThrow(VOICE_TEXT.stoppedAsking)
  })

  it('needs a key, a phone that is there, and the switch for this computer', async () => {
    const voice = await start([])
    await expect(voice.api['voice.begin']({ ...onPhone, where: { kind: 'phone', phoneId: 'p9' } })).rejects.toThrow(VOICE_TEXT.phoneAway)
    key = null
    await expect(voice.api['voice.begin'](onPhone)).rejects.toThrow(VOICE_TEXT.noKey)
    key = KEY
    allowed = false
    await expect(voice.api['voice.begin'](onPhone)).rejects.toThrow()
  })

  it('Stop on the phone ends it here, and Stop here ends it on the phone', async () => {
    const voice = await start(three)
    await voice.api['voice.begin'](onPhone)
    phone?.stop()
    await until(() => !voice.api['voice.now']().on)
    expect(computer.last).toContain('You stopped it on the phone.')
    await voice.api['voice.begin'](onPhone)
    voice.api['voice.stop']()
    await until(() => phone?.ended !== null)
    expect(phone?.ended).toBe('You stopped it.')
    expect(voice.api['voice.now']().on).toBe(false)
  }, 15_000)

  it('a phone that is taken off the list is let go of', async () => {
    const voice = await start(three)
    await voice.api['voice.begin'](onPhone)
    voice.remote.gone('p2')
    expect(voice.api['voice.now']().on).toBe(true)
    voice.remote.gone('p1')
    expect(voice.api['voice.now']().on).toBe(false)
  })

  it('an assistant gets neither the computer nor a view of the phone meanwhile', async () => {
    const voice = await start(three)
    await voice.api['voice.begin'](onPhone)
    expect(desktop.watchable()).toBe(false)
    expect(await desktop.namesFor('chat-1', false)).toMatchObject({ ok: false })
  })

  describe('from itself', () => {
    const begins = async (steps: Step[], change?: (p: StandInPhone) => void) => {
      const voice = await start(steps, change)
      phone = new StandInPhone('here-1', (ask) => voice.remote.hands('p1', ask))
      there(change ?? (() => undefined))(phone)
      // It asks for work from the moment of Start on, before the computer knows of it.
      void phone.run()
      return { voice, now: await voice.remote.begin(s24, { where: { kind: 'phone', go: 'here-1' }, minutes: 15, aloud: false }) }
    }

    it('is done on that phone and shown there, and nothing is seen of it at the computer, even with its switch off', async () => {
      const voice = await start([])
      allowed = false
      expect(await voice.remote.look(s24)).toMatchObject({ phone: { why: null } })
      const { voice: v, now: at } = await begins(three)
      allowed = false
      expect(at).toMatchObject({ on: true, mine: true, phone: true })
      v.remote.say('p1', 'shuffle my jazz', undefined)
      await until(() => phone?.did.length === 4)
      expect(phone?.did.at(-1)).toBe('tap Shuffle play')
      await until(() => v.remote.now('p1').state?.kind === 'done')
      expect(computer.bars.filter(Boolean)).toEqual([])
      expect(computer.ears).toEqual([])
      v.remote.stop(s24)
      await until(() => phone?.ended !== null)
      expect(v.remote.now('p1').on).toBe(false)
    }, 15_000)

    it('asks there before Send', async () => {
      const { voice } = await begins([{ click: ['Send'] }, { talk: 0 }], (p) => (p.front = 'Music'))
      voice.remote.say('p1', 'send it', undefined)
      await until(() => !!voice.remote.now('p1').question)
      const { question: q } = voice.remote.now('p1')
      expect(phone?.did).toEqual([])
      voice.remote.answer('p1', q?.id, { yes: true })
      await until(() => phone?.did.length === 1)
      expect(phone?.did).toEqual(['tap Send'])
    }, 15_000)

    it('another phone cannot do anything with it, and one that does not ask for work does not begin', async () => {
      const { voice } = await begins(three)
      expect(await voice.remote.hands('p2', { go: 'here-1', last: 0, over: 'Stop' })).toEqual({ over: true })
      expect(voice.remote.now('p1').on).toBe(true)
      expect(() => voice.remote.say('p2', 'hello', undefined)).toThrow()
      voice.remote.stop(s24)
      await expect(voice.remote.begin(s24, { where: { kind: 'phone', go: 'here-2' }, minutes: 15 })).rejects.toThrow(VOICE_TEXT.phoneAway)
      for (const bad of [undefined, {}, { go: 3, last: 0 }, { go: 'x' }]) await expect(voice.remote.hands('p1', bad)).rejects.toThrow('not valid')
    }, 15_000)
  })
})

describe('how they talk', () => {
  it('the key mutes and listens again, and the words under the microphone change the way of talking', async () => {
    const voice = await setUp({}, [], { how: 'free' })
    await voice.api['voice.begin'](big())
    voice.hear({ what: 'mute' })
    expect(computer.ears.at(-1)).toEqual({ how: 'free', muted: true, can: true })
    voice.hear({ what: 'mute' })
    expect(computer.ears.at(-1)).toEqual({ how: 'free', muted: false, can: true })
    voice.hear({ what: 'how' })
    await until(() => computer.ears.at(-1)?.how === 'press')
    expect(talk).toEqual({ how: 'press', aloud: true })
    voice.hear({ what: 'how' })
    await until(() => computer.ears.at(-1)?.how === 'write')
    // Then Google is not needed any more.
    await until(() => google?.conversations.every((c) => c.closed !== null) === true)
    voice.hear({ what: 'mute' })
    await until(() => computer.ears.at(-1)?.how === 'free')
    await voice.api['voice.talk']({ aloud: false })
    expect(talk).toEqual({ how: 'free', aloud: false })
    expect(computer.hushed).toBeGreaterThan(0)
  })

  it('without a microphone it says so, and they write', async () => {
    const voice = await setUp({}, [], { how: 'free' })
    computer.deaf = VOICE_TEXT.noMicrophone
    await voice.api['voice.begin'](big({ text: '' }))
    await until(() => computer.voice()?.kind === 'note')
    expect(computer.voice()).toMatchObject({ text: VOICE_TEXT.talkEnds(VOICE_TEXT.noMicrophone) })
    expect(computer.fields).toBeGreaterThan(0)
    expect(talk.how).toBe('free')
    // There is one now.
    computer.deaf = null
    voice.hear({ what: 'mute' })
    expect(computer.ears.at(-1)).toEqual({ how: 'free', muted: false, can: true })
  })

  it('in a loud room it suggests the key, once', async () => {
    const voice = await setUp({ steps: () => ['nothing'], hears: () => '' }, [], { how: 'free' })
    await voice.api['voice.begin'](big({ text: '' }))
    for (let i = 1; i <= VOICE_LIMITS.mostNoise; i++) {
      say(voice)
      await until(() => google?.conversations[0]?.questions.length === i)
      await sleep(30)
      expect(computer.voice()?.kind).toBe(i < VOICE_LIMITS.mostNoise ? 'ready' : 'note')
    }
    expect(computer.voice()).toMatchObject({ text: VOICE_TEXT.loud })
  })
})

describe('files that go along', () => {
  const file = (name: string): AttachmentInfo => ({ id: `f-${name}`, name, mime: 'text/plain', size: 3, url: 'x' })
  const [bill, plan] = [file('bill.pdf'), file('plan.txt')]

  it('with Start, and only with the first task', async () => {
    const voice = await setUp()
    await voice.api['voice.begin']({ ...big(), files: [bill] })
    expect(chats.files).toEqual([['bill.pdf']])
    expect(voice.api['voice.now']().files).toBeUndefined()
    voice.hear({ what: 'write', value: 'and now the other one' })
    await until(() => chats.said.length === 1)
    expect(chats.files).toEqual([['bill.pdf'], []])
  })

  it('attached while it waits or works, they go with what is asked next, also when that is said', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](big({ text: '' }))
    voice.api['voice.files']([bill, plan])
    expect(voice.api['voice.now']().files?.map((f) => f.name)).toEqual(['bill.pdf', 'plan.txt'])
    voice.api['voice.files']([plan])
    voice.hear({ what: 'write', value: task })
    await until(() => chats.begun.length === 1)
    voice.api['voice.files']([bill])
    voice.api['voice.say']('use this one too')
    await until(() => chats.said.length === 1)
    expect(chats.files).toEqual([['plan.txt'], ['bill.pdf']])
    expect(voice.api['voice.now']().files).toBeUndefined()
  })

  it('they stay when the task could not begin', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](big({ text: '' }))
    voice.api['voice.files']([bill])
    chats.fails = true
    voice.hear({ what: 'write', value: task })
    await until(() => chats.asked > 0)
    await sleep(50)
    expect(voice.api['voice.now']().files?.map((f) => f.name)).toEqual(['bill.pdf'])
    chats.fails = false
    voice.hear({ what: 'write', value: task })
    await until(() => chats.begun.length === 1)
    expect(chats.files).toEqual([['bill.pdf']])
    expect(voice.api['voice.now']().files).toBeUndefined()
  })

  it('in one window a file is for an assistant, not for the quick hands', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](quick({ text: 'fill this in', helper, files: [bill] }))
    expect(chats.files).toEqual([['bill.pdf']])
    voice.api['voice.stop']()
    const other = await setUp()
    await other.api['voice.begin'](quick({ text: '', helper }))
    other.api['voice.files']([plan])
    other.hear({ what: 'write', value: 'fill this in' })
    await until(() => computer.voice()?.kind === 'asking', 10_000)
    other.hear({ what: 'yes' })
    await until(() => chats.begun.length === 1, 10_000)
    expect(chats.files).toEqual([['plan.txt']])
  }, 25_000)

  it('from the phone that has it, and from no other', async () => {
    const voice = await setUp()
    const phone = { id: 'p1', name: 'Galaxy S24' }
    await voice.remote.begin(phone, { where: screen, minutes: 20 })
    expect(voice.remote.now('p1').files).toEqual([])
    voice.remote.files('p1', [bill, plan])
    expect(voice.remote.now('p1').files).toEqual([{ id: 'f-bill.pdf', name: 'bill.pdf', mime: 'text/plain', size: 3 }, { id: 'f-plan.txt', name: 'plan.txt', mime: 'text/plain', size: 3 }])
    voice.remote.unfile('p1', 'f-bill.pdf')
    voice.remote.unfile('p2', 'f-plan.txt')
    expect(() => voice.remote.files('p2', [bill])).toThrow()
    expect(() => voice.api['voice.files']([bill])).toThrow()
    voice.remote.say('p1', task, null)
    await until(() => chats.begun.length === 1)
    expect(chats.files).toEqual([['plan.txt']])
    expect(voice.remote.now('p1').files).toEqual([])
  })

  it('refuses what are no files, and more than ten', async () => {
    const voice = await setUp()
    expect(() => voice.api['voice.files']([bill])).toThrow()
    await voice.api['voice.begin'](big({ text: '' }))
    for (const wrong of ['x', [{}], Array.from({ length: 11 }, () => bill)]) expect(() => voice.api['voice.files'](wrong as never)).toThrow('The request was not valid.')
  })
})

describe('the assistant gets ready while they still say what they want', () => {
  const nothing = big({ text: '' })

  it('at Start for the whole computer, in a chat that nobody sees, and the first task is done in it', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](nothing)
    expect(chats.reserved).toMatchObject([{ vendor: 'claude', model: 'a-model', approval: 'auto', mode: 'voice' }])
    expect(chats.made).toEqual([])
    expect(voice.api['voice.now']()).toMatchObject({ on: true, state: { kind: 'ready' }, sessionId: null })
    voice.hear({ what: 'write', value: task })
    await until(() => chats.begun.length === 1)
    expect(chats.begun[0]).toMatchObject({ id: 'chat-1', text: task })
    expect(chats.made).toMatchObject([{ title: 'Read the invoices in Downloads and put the totals in one' }])
    expect(chats.prepared).toEqual(['chat-1'])
    voice.api['voice.stop']()
    await sleep(20)
    expect(chats.released).toEqual([])
  })

  it('and it is thrown away when nothing was asked for', async () => {
    const voice = await setUp()
    await voice.api['voice.begin'](nothing)
    voice.api['voice.stop']()
    await until(() => chats.released.length === 1)
    expect(chats.released).toEqual(['chat-1'])
    expect([chats.made, chats.begun, chats.dropped]).toEqual([[], [], []])
  })

  it('also when it is asked for from a phone', async () => {
    const voice = await setUp()
    await voice.remote.begin({ id: 'p1', name: 'Galaxy S24' }, { where: screen, minutes: 20 })
    expect(chats.prepared).toEqual(['chat-1'])
  })

  it('in the chat that was chosen, when there is one', async () => {
    const voice = await setUp()
    await voice.api['voice.begin']({ text: '', where: window, minutes: 20, sessionId: 'old' })
    expect([chats.prepared, chats.reserved]).toEqual([['old'], []])
    voice.api['voice.stop']()
    await sleep(20)
    expect(chats.released).toEqual([])
  })

  it('and one that cannot get ready does not stand in the way: the first task starts it', async () => {
    const voice = await setUp()
    chats.reserves = false
    await voice.api['voice.begin'](nothing)
    expect(voice.api['voice.now']()).toMatchObject({ on: true, state: { kind: 'ready' } })
    voice.hear({ what: 'write', value: task })
    await until(() => chats.begun.length === 1)
    expect(chats.made).toHaveLength(1)
  })

  it('not for a quick press in one window, only once they are asked whether it may help', async () => {
    const voice = await setUp({ steps: (_q, n) => (n === 1 ? [{ click: ['Inbox'] }] : [{ call: 'hand_over', args: { request: 'write a letter', why: 'has to read' } }]) })
    await voice.api['voice.begin'](quick({ text: 'open the inbox', helper }))
    await until(() => computer.pressed.length === 1, 10_000)
    expect(chats.prepared).toEqual([])
    voice.hear({ what: 'write', value: 'write a letter' })
    await until(() => computer.voice()?.kind === 'asking', 10_000)
    expect(chats.prepared).toEqual(['chat-1'])
    voice.hear({ what: 'no' })
    await sleep(50)
    voice.api['voice.stop']()
    await until(() => chats.released.length === 1)
    expect(chats.made).toEqual([])
  }, 25_000)
})

describe('when a quick request is too big', () => {
  const wish = 'look through my old letters and write one like them'
  const start = async (how: VoiceTalk['how'] = 'write') => {
    const voice = await setUp({ steps: (_q, n) => (n === 1 ? [{ call: 'hand_over', args: { request: wish, why: 'has to read' } }] : [{ click: ['Inbox'] }]) }, [], { how })
    await voice.api['voice.begin'](quick({ text: wish, helper }))
    await until(() => computer.voice()?.kind === 'asking', 10_000)
    return voice
  }

  it('the person is asked, an assistant takes over, and then the quick hands are back', async () => {
    const voice = await start()
    expect(computer.voice()).toMatchObject({ kind: 'asking', question: VOICE_TEXT.askHand('A Model') })
    expect(chats.made).toEqual([])
    voice.hear({ what: 'yes' })
    await until(() => chats.begun.length === 1)
    expect(chats.begun[0]?.text).toBe(wish)
    expect(computer.bars.at(-1)).toMatchObject({ sessionId: 'chat-1', scope: { kind: 'window', id: 7 }, job: { kind: 'working' } })
    expect(voice.api['voice.now']()).toMatchObject({ on: true, sessionId: 'chat-1' })
    await desktop.call('chat-1', 'desktop_release_control', { said: 'The letter is written.' })
    voice.idle('chat-1', turn)
    expect(computer.voice()).toMatchObject({ kind: 'done', said: 'The letter is written.' })
    voice.hear({ what: 'write', value: 'open the inbox' })
    await until(() => computer.pressed.length === 1, 10_000)
    expect(computer.pressed).toEqual(['Inbox'])
    expect(computer.bars).not.toContain(null)
    expect(chats.begun).toHaveLength(1)
  }, 25_000)

  it('they are back too when nobody can take it', async () => {
    const voice = await start('free')
    chats.fails = true
    voice.hear({ what: 'yes' })
    await until(() => computer.voice()?.kind === 'note', 10_000)
    expect(computer.voice()).toMatchObject({ text: 'That vendor is not connected.' })
    expect(chats.dropped).toEqual(['chat-1'])
    voice.hear({ what: 'write', value: 'open the inbox' })
    await until(() => computer.pressed.length === 1, 10_000)
  }, 25_000)

  it('a no leaves it, and the next request can be made', async () => {
    const voice = await start()
    voice.hear({ what: 'no' })
    await until(() => computer.voice()?.kind === 'note')
    expect(computer.voice()).toMatchObject({ text: VOICE_TEXT.notHanded })
    expect(chats.made).toEqual([])
    expect(voice.api['voice.now']().on).toBe(true)
  }, 15_000)
})

describe('quick things on the whole computer, and big ones beside them', () => {
  const both = (more: Partial<VoiceAsk> = {}): VoiceAsk => ({ text: '', where: screen, minutes: 60, helper, quick: true, ...more })
  /** What Gemini does with each thing that is asked for, by a word in it. The news it only says. */
  const does = (by: Record<string, Step[]>): Partial<StandInOptions> => ({
    steps: (q) => {
      if (q.text?.startsWith('[Tell the person')) return [{ talk: 0, say: 'It is ready.', sound: 100 }]
      // Only their own words: what the assistant is doing stands there too.
      const words = q.text?.split('\n').at(-1) ?? ''
      return Object.entries(by).find(([word]) => words.includes(word))?.[1] ?? [{ talk: 0, say: 'What?' }]
    }
  })
  const handOver: Step[] = [{ call: 'hand_over', args: { request: 'the hotel' } }, { talk: 0, say: 'It is on it.' }]
  const quickly = { graceMs: 0, taskOverMs: 200 }
  const talked = () => google?.conversations.flatMap((c) => c.questions).filter((q) => q.text?.startsWith('[Tell the person')).map((q) => q.text) ?? []

  it('a small thing is done at once: the program is opened and its button pressed, and no assistant is asked', async () => {
    const voice = await setUp(does({ jazz: [{ call: 'open', args: { program: 'Spotify' } }, { click: ['Play'] }, { talk: 0 }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('play some jazz')
    await until(() => computer.voice()?.kind === 'done')
    expect(computer.opened).toEqual(['Spotify'])
    expect(computer.pressed).toEqual(['Play'])
    expect(computer.voice()).toMatchObject({ done: ['opened Spotify', 'Play'] })
    expect(chats.begun).toEqual([])
    const [question] = google?.conversations[0]?.questions ?? []
    expect(question?.text).toContain('In front: mail')
    expect(google?.conversations[0]?.results[0]?.text).toContain('Opened Spotify.')
    // Getting ready costs nothing, and nobody sees it.
    expect(chats.prepared).toEqual(['chat-1'])
  }, 15_000)

  it('a question about the web is looked up out of sight, and the answer is only said; the switch turns that off at once', async () => {
    let on = true
    const asked: string[] = []
    web = { enabled: () => on, search: async (words) => (asked.push(words), { by: 'bing', results: [{ title: 'Museum', url: 'https://example.com', text: 'Open from 9 to 17.' }] }), read: async (url) => ({ url, title: '', text: '', links: [] }) }
    const voice = await setUp(does({ museum: [{ call: 'search_web', args: { question: 'museum hours', page: '' } }, { talk: 0, say: 'From 9 to 17.' }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('when does the museum open')
    await until(() => computer.voice()?.kind === 'done')
    expect(asked).toEqual(['museum hours'])
    expect(google?.conversations[0]?.results[0]?.text).toContain('Open from 9 to 17.')
    expect(computer.voice()).toMatchObject({ said: 'From 9 to 17.' })
    expect([computer.opened, computer.pressed, chats.begun]).toEqual([[], [], []])
    on = false
    voice.api['voice.say']('and when does the other museum open')
    await until(() => (google?.conversations.flatMap((c) => c.results).length ?? 0) === 2)
    expect(google?.conversations.flatMap((c) => c.results).at(-1)?.text).toContain('switched off in Celeste')
    expect(asked).toHaveLength(1)
  }, 15_000)

  it('the window is read while they write, so nobody waits for it, and the click needs no second look', async () => {
    const voice = await setUp(does({ mail: [{ click: ['Inbox'] }, { talk: 0 }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    await sleep(700) // what it reads to get to know the window
    voice.hear({ what: 'opened' })
    await until(() => computer.reads > 0)
    const { reads } = computer
    voice.hear({ what: 'write', value: 'open mail' })
    await until(() => (google?.conversations[0]?.questions.length ?? 0) === 1)
    expect(computer.reads).toBe(reads)
    expect(google?.conversations[0]?.questions[0]?.text).toContain('Inbox')
    await until(() => computer.pressed.length === 1)
    expect(computer.pressed).toEqual(['Inbox'])
  }, 15_000)

  it('what is written in Celeste closes the field of the bar, which would hold everything up', async () => {
    const voice = await setUp(does({ jazz: [{ talk: 0 }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    const { leaves } = computer
    voice.api['voice.say']('play some jazz')
    expect(computer.leaves).toBe(leaves + 1)
  }, 15_000)

  it('without the word that they were told, all of it goes to the assistant as before', async () => {
    const voice = await setUp(does({}), [], { how: 'write' })
    await voice.api['voice.begin'](both({ quick: false, text: 'play some jazz' }))
    expect(chats.begun).toHaveLength(1)
    expect(google?.knocks).toBe(0)
  })

  it('keys for whatever plays work with any window in front, as often as is needed', async () => {
    const voice = await setUp(does({ quieter: [{ call: 'press_keys', args: { keys: 'volumedown', times: 5 } }, { talk: 0 }], pause: [{ call: 'press_keys', args: { keys: 'playpause' } }, { talk: 0 }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    computer.things = []
    voice.api['voice.say']('quieter')
    await until(() => computer.voice()?.kind === 'done')
    voice.api['voice.say']('pause')
    await until(() => computer.pressed.length === 2 && computer.voice()?.kind === 'done')
    expect(computer.pressed).toEqual(['volumedown x5', 'playpause'])
  }, 15_000)

  it('a big one begins beside them, and small ones go on being done meanwhile', async () => {
    const voice = await setUp(does({ hotel: handOver, pause: [{ call: 'press_keys', args: { keys: 'playpause' } }, { talk: 0 }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('find a hotel with parking')
    await until(() => chats.begun.length === 1 && computer.voice()?.kind === 'note')
    // What they wrote gets there word for word, and nobody was asked whether that may be.
    expect(chats.begun[0]).toMatchObject({ id: 'chat-1', text: 'find a hotel with parking' })
    expect(chats.begun[0]?.extra).toContain('You take turns')
    expect(computer.bars.some((b) => b?.voice?.kind === 'asking')).toBe(false)
    expect(voice.api['voice.now']()).toMatchObject({ on: true, sessionId: 'chat-1', task: { by: 'A Model', wish: 'find a hotel with parking' } })
    expect(computer.bars.at(-1)?.task).toMatchObject({ by: 'A Model' })
    // The assistant looks something up. That stands over the bar, and what the person asks for is done.
    desktop.doing('chat-1', 'Reading three pages')
    expect(computer.bars.at(-1)?.task).toMatchObject({ doing: 'Reading three pages' })
    voice.api['voice.say']('pause')
    await until(() => computer.pressed.length === 1 && computer.voice()?.kind === 'done')
    expect(google?.conversations[0]?.questions.at(-1)?.text).toContain('The assistant is working on this: “find a hotel with parking”')
    expect(google?.conversations[0]?.questions.at(-1)?.text).toContain('Reading three pages')
    expect([desktop.active('chat-1'), chats.stopped, chats.said]).toEqual([true, [], []])
  }, 15_000)

  it('what it says of a finished task waits until what is asked for now is done', async () => {
    const voice = await setUp(does({ hotel: handOver, pause: [{ call: 'press_keys', args: { keys: 'playpause' } }, { talk: 1_800 }] }), [], { how: 'press' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('find a hotel with parking')
    await until(() => chats.begun.length === 1 && computer.voice()?.kind === 'note')
    voice.api['voice.say']('pause')
    await until(() => computer.pressed.length === 1)
    await desktop.call('chat-1', 'desktop_release_control', { said: 'The Mamo has free parking.' })
    voice.idle('chat-1', turn)
    expect(voice.api['voice.now']().task).toMatchObject({ over: 'done', doing: 'The Mamo has free parking.' })
    // Longer than the pause before it says something, and it is still busy with what they asked for.
    await sleep(1_100)
    expect([talked(), computer.voice()?.kind]).toEqual([[], 'working'])
    await until(() => talked().length === 1)
    expect(computer.voice()).toMatchObject({ kind: 'done', done: ['Play/Pause'] })
    expect(talked()[0]).toBe('[Tell the person: The task “find a hotel with parking” is finished. The assistant says: “The Mamo has free parking.”]')
    expect(voice.api['voice.now']().on).toBe(true)
    // It goes away by itself.
    await until(() => !voice.api['voice.now']().task)
    expect(computer.bars.at(-1)?.task).toBeUndefined()
  }, 15_000)

  it('is told once more when they began to talk over it, and not a third time', async () => {
    const voice = await setUp({ ...does({ hotel: handOver }), hears: () => '' , steps: (q) => (q.text?.startsWith('[Tell') ? [{ talk: 300, say: 'It is ready.' }] : q.text ? handOver : ['nothing']) }, [], { how: 'press' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('find a hotel with parking')
    await until(() => chats.begun.length === 1 && computer.voice()?.kind === 'note')
    await desktop.call('chat-1', 'desktop_release_control', { said: 'Yes.' })
    voice.idle('chat-1', turn)
    await until(() => talked().length === 1)
    say(voice)
    await until(() => talked().length === 2)
    say(voice)
    await sleep(1_500)
    expect(talked()).toHaveLength(2)
  }, 20_000)

  it('a second big one waits for the first, and a change goes to the one that is being done', async () => {
    const voice = await setUp(does({ hotel: handOver, folder: [{ call: 'hand_over', args: { request: 'x' } }, { talk: 0, say: 'After that.' }], cheaper: [{ call: 'tell_assistant', args: { message: 'x' } }, { talk: 0, say: 'I told it.' }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('find a hotel with parking')
    await until(() => chats.begun.length === 1 && computer.voice()?.kind === 'note')
    voice.api['voice.say']('sort my folder')
    await until(() => chats.said.length === 1)
    expect(chats.said[0]?.text).toBe(VOICE_TEXT.jobNext('sort my folder'))
    voice.api['voice.say']('a cheaper one')
    await until(() => chats.said.length === 2)
    expect(chats.said[1]?.text).toBe('a cheaper one')
    expect(chats.begun).toHaveLength(1)
  }, 15_000)

  it('the assistant is told what was talked about before, once, and what was in front of them', async () => {
    const steps: Step[] = [{ call: 'hand_over', args: { request: 'Edit offer-3 and make it shorter' } }, { talk: 0, say: 'It is on it.' }]
    const voice = await setUp(does({ newest: [{ talk: 0, say: 'That is offer-3.' }], shorter: steps, 'last year': [{ talk: 0, say: 'Offer-1.' }], price: [{ call: 'tell_assistant', args: { message: 'Take the price from offer-1' } }, { talk: 0, say: 'I told it.' }], date: [{ call: 'tell_assistant', args: { message: 'Take the date from offer-1' } }, { talk: 0, say: 'It knows.' }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('which one is the newest')
    await until(() => computer.voice()?.kind === 'note')
    voice.api['voice.say']('now edit it and make it shorter')
    await until(() => chats.begun.length === 1 && computer.voice()?.kind === 'note')
    // The chat shows their own words, and the assistant gets what they mean.
    expect(chats.begun[0]?.text).toBe('now edit it and make it shorter')
    const extra = chats.begun[0]?.extra ?? ''
    expect(extra).toContain('\nThey: which one is the newest\nCeleste’s voice: That is offer-3.\nCeleste’s voice takes what they want now for this: “Edit offer-3 and make it shorter”\nIn front of them when they asked: “mail”\n]')
    // While it works they talk about something else, and that goes along with the change. Nothing is told twice.
    voice.api['voice.say']('which one was from last year')
    await until(() => (computer.voice() as { text?: string } | undefined)?.text === 'Offer-1.')
    voice.api['voice.say']('take the price from that')
    await until(() => chats.said.length === 1)
    expect(chats.said[0]?.text).toBe('take the price from that')
    expect(chats.along[0]).toContain('\nThey: which one was from last year\nCeleste’s voice: Offer-1.\n')
    expect(chats.along[0]).not.toContain('newest')
    await until(() => (computer.voice() as { text?: string } | undefined)?.text === 'I told it.')
    voice.api['voice.say']('and the date')
    await until(() => chats.said.length === 2)
    expect(chats.along[1]).toContain('the date from offer-1')
    expect(chats.along[1]).not.toMatch(/newest|last year|the price/)
  }, 15_000)

  it('“stop” means what is being done for them, and otherwise the big task', async () => {
    const voice = await setUp(does({ hotel: handOver, pause: ['silent'] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('find a hotel with parking')
    await until(() => chats.begun.length === 1 && computer.voice()?.kind === 'note')
    voice.api['voice.say']('pause')
    await until(() => computer.voice()?.kind === 'working')
    voice.api['voice.say']('stop')
    expect(chats.stopped).toEqual([])
    expect(desktop.active('chat-1')).toBe(true)
    voice.api['voice.say']('stop')
    expect(chats.stopped).toEqual(['chat-1'])
    expect([desktop.active('chat-1'), voice.api['voice.now']().on]).toEqual([false, true])
    expect(computer.voice()).toMatchObject({ kind: 'note', text: VOICE_TEXT.stopped })
    // They know that already.
    await sleep(800)
    expect(talked()).toEqual([])
  }, 15_000)

  it('the button on the task ends only that, and Stop on the bar ends everything', async () => {
    const voice = await setUp(does({ hotel: handOver }), [], { how: 'write' }, quickly)
    for (const all of [false, true]) {
      await voice.api['voice.begin'](both())
      voice.api['voice.say']('find a hotel with parking')
      await until(() => desktop.active(chats.begun.at(-1)?.id) && computer.voice()?.kind === 'note')
      const n = chats.stopped.length
      if (all) desktop.stop('You pressed Stop.')
      else voice.hear({ what: 'stopTask' })
      await until(() => chats.stopped.length > n)
      expect(voice.api['voice.now']().on).toBe(!all)
      if (!all) desktop.stop('done')
    }
  }, 20_000)

  it('a question of the assistant can be answered while they do other things, and only by them', async () => {
    const voice = await setUp(does({ hotel: handOver }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('find a hotel with parking')
    await until(() => chats.begun.length === 1 && computer.voice()?.kind === 'note')
    const p = desktop.call('chat-1', 'desktop_screenshot', {})
    await p
    asks({ id: 'q1', text: 'Book it?' })
    await until(() => computer.voice()?.kind === 'asking')
    expect(voice.api['voice.now']().task?.doing).toBe(VOICE_TEXT.taskAsks)
    voice.api['voice.say']('yes')
    expect(answers).toEqual([['q1', { yes: true }]])
    expect(google?.conversations[0]?.questions).toHaveLength(1)
  }, 15_000)

  it('goes on with the assistant alone when all of today is used up at Google', async () => {
    const voice = await setUp({ ...does({ hotel: handOver }), refuses: (n) => (n > 1 ? { code: 1011, reason: 'You exceeded your current quota' } : undefined) }, [], { how: 'free' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('find a hotel with parking')
    await until(() => chats.begun.length === 1 && computer.voice()?.kind === 'note')
    google?.conversations[0]?.drop(1011, 'You exceeded your current quota')
    await sleep(100)
    voice.api['voice.say']('something else')
    await until(() => computer.ears.at(-1)?.can === false)
    expect(voice.api['voice.now']()).toMatchObject({ on: true, task: { wish: 'find a hotel with parking' } })
    expect([desktop.active('chat-1'), chats.stopped]).toEqual([true, []])
    voice.api['voice.say']('only by the sea')
    await until(() => chats.said.some((s) => s.text === 'only by the sea'))
    await desktop.call('chat-1', 'desktop_release_control', { said: 'The Mamo.' })
    await until(() => computer.voice()?.kind === 'done')
    expect(voice.api['voice.now']()).toMatchObject({ on: true, state: { said: 'The Mamo.' } })
  }, 15_000)

  it('it does not end after five minutes while the assistant works', async () => {
    const voice = await setUp(does({ hotel: handOver }), [], { how: 'write' }, { ...quickly, idleMs: 100 })
    await voice.api['voice.begin'](both())
    voice.api['voice.say']('find a hotel with parking')
    await until(() => chats.begun.length === 1 && computer.voice()?.kind === 'note')
    await sleep(400)
    expect(voice.api['voice.now']().on).toBe(true)
  }, 15_000)

  it('in a chat the big things go to that chat, and files with them', async () => {
    const voice = await setUp(does({ hotel: handOver }), [], { how: 'write' }, quickly)
    const file: AttachmentInfo = { id: 'f1', name: 'plan.pdf', mime: 'application/pdf', size: 10 } as AttachmentInfo
    await voice.api['voice.begin']({ text: 'sum this up', where: screen, minutes: 60, sessionId: 'mine', quick: true, files: [file] })
    await until(() => chats.begun.length === 1)
    expect(chats.begun[0]).toMatchObject({ id: 'mine', text: 'sum this up' })
    expect(chats.files).toEqual([['plan.pdf']])
    expect(google?.conversations.flatMap((c) => c.questions)).toEqual([])
  }, 15_000)

  it('what is written with a file goes straight to the assistant, and only that', async () => {
    const voice = await setUp(does({ pause: [{ call: 'press_keys', args: { keys: 'playpause' } }, { talk: 0 }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    voice.api['voice.files']([{ id: 'f1', name: 'plan.pdf', mime: 'application/pdf', size: 10 }] as AttachmentInfo[])
    voice.api['voice.say']('sum this up')
    await until(() => chats.begun.length === 1)
    expect(chats.files).toEqual([['plan.pdf']])
    expect(google?.conversations.flatMap((c) => c.questions) ?? []).toEqual([])
    voice.api['voice.say']('pause')
    await until(() => computer.pressed.length === 1)
    expect(chats.said).toEqual([])
  }, 15_000)

  it('says what went wrong when no big task can begin', async () => {
    const voice = await setUp(does({ hotel: [{ call: 'hand_over', args: { request: 'x' } }, { talk: 0, say: 'That does not work.' }] }), [], { how: 'write' }, quickly)
    await voice.api['voice.begin'](both())
    chats.fails = true
    voice.api['voice.say']('find a hotel with parking')
    await until(() => computer.voice()?.kind === 'note')
    expect(google?.conversations[0]?.results[0]?.text).toContain('It could not begin: That vendor is not connected.')
    expect([voice.api['voice.now']().on, voice.api['voice.now']().task]).toEqual([true, undefined])
  }, 15_000)

  it('the phone gets it too when it has said what goes to Google, with its own clock for the time', async () => {
    const voice = await setUp(does({ hotel: handOver }), [], { how: 'write' }, quickly)
    await voice.remote.begin({ id: 'p1', name: 'Phone' }, { where: screen, minutes: 60, quick: true })
    voice.remote.say('p1', 'find a hotel with parking', null)
    await until(() => chats.begun.length === 1 && !!voice.remote.now('p1').task)
    expect(voice.remote.now('p1')).toMatchObject({ mine: true, task: { by: 'A Model', wish: 'find a hotel with parking', ms: expect.any(Number) } })
    expect(voice.remote.now('p1').task).not.toHaveProperty('since')
    desktop.stop('done')
    // An app from before says nothing of it.
    await voice.remote.begin({ id: 'p1', name: 'Phone' }, { where: screen, minutes: 60 })
    voice.remote.say('p1', 'play some jazz', null)
    await until(() => chats.begun.length === 2)
  }, 15_000)
})
