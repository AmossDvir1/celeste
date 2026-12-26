import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, AgentSession, ApprovalAnswer, AskAnswers, UserInput } from '@shared/agent'
import type { CorePush, CreateSessionInput, SessionSummary, StoredEvent } from '@shared/api'
import { coalesceEvents } from '@shared/coalesce'
import { DEFAULT_SETTINGS, SIDEBAR_WIDTH } from '@shared/defaults'
import { EMPTY_QUEUE, foldQueue, MAX_QUEUED, type QueueState } from '@shared/queue'
import { MemoryFileStore, MemoryStore } from './testing/memory-store'
import { SessionService, type AdapterFactory } from './service'
import type { Snapshots } from './snapshots'
import type { CheckpointChanges, CheckpointReview } from '@shared/api'

/** A scripted agent the tests drive by hand. */
class FakeAgent implements AgentSession {
  readonly vendorSessionId = 'fake'
  readonly sent: UserInput[] = []
  readonly responses: [string, unknown][] = []
  interrupted = 0
  closed = false
  readonly stoppedCommands: string[] = []
  stopBackground = async (taskId: string): Promise<void> => {
    this.stoppedCommands.push(taskId)
  }
  private buffer: AgentEvent[] = []
  private waiting: ((r: IteratorResult<AgentEvent>) => void) | null = null

  readonly events: AsyncIterable<AgentEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        if (this.buffer.length) return Promise.resolve({ value: this.buffer.shift() as AgentEvent, done: false })
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise((resolve) => (this.waiting = resolve))
      }
    })
  }

  emit(e: AgentEvent): void {
    if (this.waiting) {
      this.waiting({ value: e, done: false })
      this.waiting = null
    } else this.buffer.push(e)
  }
  send(input: UserInput): void {
    this.sent.push(input)
  }
  prepared = 0
  prepare(): void {
    this.prepared++
  }
  /** Messages handed to the running turn (steering). */
  readonly steered: UserInput[] = []
  steer?(input: UserInput): void {
    this.steered.push(input)
  }
  respond(requestId: string, answer: ApprovalAnswer | AskAnswers): void {
    this.responses.push([requestId, answer])
  }
  async setModel(): Promise<void> {}
  async setApprovalMode(): Promise<void> {}
  async interrupt(): Promise<void> {
    this.interrupted++
  }
  async close(): Promise<void> {
    this.closed = true
    this.waiting?.({ value: undefined as never, done: true })
  }
}

const input: CreateSessionInput = { vendor: 'claude', mode: 'chat', title: 'Plan the rollout', model: 'copilot-auto', effort: null, approval: 'ask' }
const flush = () => new Promise<void>((r) => setImmediate(r))

function setup(store = new MemoryStore(), dataDir = '/data', extra: Partial<ConstructorParameters<typeof SessionService>[0]> = {}) {
  const pushes: CorePush[] = []
  const agents: FakeAgent[] = []
  const contexts: Parameters<AdapterFactory>[0][] = []
  const files = new MemoryFileStore()
  const removed: string[] = []
  const realRemove = files.remove.bind(files)
  files.remove = (f) => {
    removed.push(f)
    realRemove(f)
  }
  let clock = 1_000_000
  const adapter: AdapterFactory = (ctx) => {
    contexts.push(ctx)
    const a = new FakeAgent()
    agents.push(a)
    return a
  }
  const service = new SessionService({
    store,
    files,
    dataDir,
    adapter,
    push: (p) => pushes.push(p),
    defaults: { ...DEFAULT_SETTINGS, userName: 'Sam' },
    now: () => (clock += 10),
    undoMs: 5000,
    ...extra
  })
  service.init()
  return { service, api: service.api, store, pushes, agents, removed, contexts }
}

const pushedEvents = (pushes: CorePush[], id: string): StoredEvent[] =>
  pushes.flatMap((p) => (p.type === 'event' && p.sessionId === id ? [p.stored] : []))

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
afterEach(() => vi.useRealTimers())

describe('the folder an agent works in', () => {
  it('gives a chat with no project folder a private folder of its own, and removes it with the session', async () => {
    const data = mkdtempSync(join(tmpdir(), 'celeste-svc-'))
    try {
      const { api, contexts } = setup(new MemoryStore(), data)
      const { id } = api['sessions.create'](input)
      expect(api['sessions.get'](id)?.summary.cwd).toBeUndefined()
      api['sessions.send'](id, { text: 'Write me a file', attachments: [] })
      const cwd = contexts[0].options().cwd
      expect(cwd).toBe(join(data, 'chats', id))
      expect(existsSync(cwd as string)).toBe(true)

      api['sessions.remove'](id)
      vi.advanceTimersByTime(6000)
      expect(existsSync(cwd as string)).toBe(false)
    } finally {
      rmSync(data, { recursive: true, force: true })
    }
  })

  it('keeps a project folder when the session has one', () => {
    const { api, agents, contexts } = setup()
    const { id } = api['sessions.create']({ ...input, mode: 'develop', cwd: '/work/shop-web' })
    api['sessions.send'](id, { text: 'Go', attachments: [] })
    expect(agents).toHaveLength(1)
    expect(contexts[0].options().cwd).toBe('/work/shop-web')
  })
})

describe('sessions and their log', () => {
  it('writes every event to the log before pushing it, in order', async () => {
    const { api, agents, pushes } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Roll it out', attachments: [] })
    const agent = agents[0]
    expect(agent.sent).toEqual([{ text: 'Roll it out', attachments: [] }])

    agent.emit({ type: 'turn.started', turnId: 't1' })
    agent.emit({ type: 'message.delta', text: 'Starting ' })
    agent.emit({ type: 'message.delta', text: 'now.' })
    agent.emit({ type: 'turn.completed', turnId: 't1' })
    await flush()

    // Every entry is on record, in order. (The window is read the log with runs of tokens joined: the two here become one.)
    const told = pushedEvents(pushes, id)
    expect(told.map((e) => e.event.type)).toEqual(['user.message', 'turn.started', 'message.delta', 'message.delta', 'turn.completed'])
    expect(told.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5])
    const log = api['sessions.get'](id)?.events ?? []
    expect(log.map((e) => e.event.type)).toEqual(['user.message', 'turn.started', 'message.delta', 'turn.completed'])
    expect(log.map((e) => e.seq)).toEqual([1, 2, 4, 5])
    expect(log[2]?.event).toEqual({ type: 'message.delta', text: 'Starting now.' })
    // What the window was told, replayed, is exactly what it is read.
    expect(coalesceEvents(told)).toEqual(log)
    expect(api['sessions.get'](id)?.summary).toMatchObject({ status: 'idle', lastSeq: 5 })
  })

  it('logs a fast stream of tokens as a few entries, the first at once, and loses none of the text', async () => {
    const { api, agents, pushes } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Write a lot', attachments: [] })
    const agent = agents[0]
    agent.emit({ type: 'turn.started', turnId: 't' })
    let sent = ''
    for (let i = 0; i < 300; i++) {
      agent.emit({ type: 'message.delta', text: `w${i} ` })
      sent += `w${i} `
      if (i === 0) await flush()
    }
    await flush()
    // The first went through at once; the other 299 wait for their window to close, and are joined.
    expect(pushedEvents(pushes, id).filter((e) => e.event.type === 'message.delta')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(200)
    const deltas = pushedEvents(pushes, id).filter((e) => e.event.type === 'message.delta')
    expect(deltas).toHaveLength(2)
    expect(deltas.map((e) => (e.event as { text: string }).text).join('')).toBe(sent)
    // A different kind of entry flushes what waits first, so the order of the log is the order things happened.
    agent.emit({ type: 'message.delta', text: 'tail' })
    agent.emit({ type: 'tool.started', id: 'x', kind: 'read', title: 'Read a' })
    await flush()
    expect(pushedEvents(pushes, id).slice(-2).map((e) => e.event.type)).toEqual(['message.delta', 'tool.started'])
    const read = api['sessions.get'](id)?.events ?? []
    expect(read.filter((e) => e.event.type === 'message.delta').length).toBeLessThanOrEqual(2)
    expect(read.map((e) => (e.event.type === 'message.delta' ? e.event.text : '')).join('')).toBe(sent + 'tail')
  })

  it('keeps the summary status in step: working, waiting for you, working, idle', async () => {
    const { api, agents, pushes } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Do it', attachments: [] })
    const agent = agents[0]
    const statuses = () => pushes.flatMap((p) => (p.type === 'summary' && p.session.id === id ? [p.session.status] : []))

    agent.emit({ type: 'turn.started', turnId: 't' })
    agent.emit({ type: 'approval.requested', requestId: 'r1', kind: 'shell', title: 'npm test' })
    await flush()
    expect(api['app.bootstrap']().sessions[0].status).toBe('waiting')

    api['sessions.respondApproval'](id, 'r1', { allow: true })
    expect(api['app.bootstrap']().sessions[0].status).toBe('working')
    agent.emit({ type: 'turn.completed', turnId: 't' })
    await flush()
    // The first "idle" is the summary pushed when the session was created.
    expect(statuses()).toEqual(['idle', 'working', 'waiting', 'working', 'idle'])
    expect(api['app.bootstrap']().sessions[0].status).toBe('idle')
  })

  it('passes approvals and answers on to the running agent and records them', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Go', attachments: [] })
    const agent = agents[0]
    agent.emit({ type: 'approval.requested', requestId: 'r1', kind: 'edit', title: 'Edit files' })
    agent.emit({ type: 'ask_user.requested', requestId: 'q1', questions: [] })
    await flush()

    api['sessions.respondApproval'](id, 'r1', { allow: true, always: true })
    api['sessions.respondAsk'](id, 'q1', { Scope: 'Canary only' })
    expect(agent.responses).toEqual([
      ['r1', { allow: true, always: true }],
      ['q1', { Scope: 'Canary only' }]
    ])
    // "Always allow" switches the session to auto-approve.
    expect(api['app.bootstrap']().sessions[0].approval).toBe('auto')
    const types = (api['sessions.get'](id)?.events ?? []).map((e) => e.event.type)
    expect(types).toContain('approval.resolved')
    expect(types).toContain('ask.answered')
    // Nothing new was sent as a message: the live agent got the answers directly.
    expect(agent.sent).toHaveLength(1)
  })

  it('stops the agent on request', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Go', attachments: [] })
    api['sessions.interrupt'](id)
    expect(agents[0].interrupted).toBe(1)
  })

  it('stops one background command through the agent that started it, and leaves the chat running', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Go', attachments: [] })
    await api['sessions.stopBackground'](id, 'b1')
    expect(agents[0].stoppedCommands).toEqual(['b1'])
    expect(agents[0].interrupted).toBe(0)
    await expect(api['sessions.stopBackground'](id, '')).rejects.toThrow('Invalid command')
    await expect(api['sessions.stopBackground'](id, 'x'.repeat(101))).rejects.toThrow('Invalid command')
    await expect(api['sessions.stopBackground']('nope', 'b1')).rejects.toThrow()
  })

  it('shows the end of a background command\'s output from the file the log names, and only that', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'celeste-svc-out-'))
    try {
      const tasks = join(dir, 'tasks')
      mkdirSync(tasks)
      const file = join(tasks, 'b1.output')
      writeFileSync(file, 'compiling\nready\n')
      const { api, agents } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, { text: 'Go', attachments: [] })
      agents[0].emit({ type: 'background.started', taskId: 'b1', title: 'Build' })
      agents[0].emit({ type: 'background.output', taskId: 'b1', outputFile: file })
      await flush()
      await vi.advanceTimersByTimeAsync(100)
      expect(await api['sessions.backgroundOutput'](id, 'b1')).toEqual({ text: 'compiling\nready\n', truncated: false })
      await expect(api['sessions.backgroundOutput'](id, 'other')).rejects.toThrow('no output to show')
      await expect(api['sessions.backgroundOutput'](id, '')).rejects.toThrow('Invalid command')
      // A path that is not one of these is never read, whoever put it in the log.
      agents[0].emit({ type: 'background.output', taskId: 'evil', outputFile: join(dir, 'secret.txt') })
      await flush()
      await vi.advanceTimersByTimeAsync(100)
      await expect(api['sessions.backgroundOutput'](id, 'evil')).rejects.toThrow('not a file Celeste shows')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('says so when no agent is running to stop a command', async () => {
    const { api } = setup()
    const { id } = api['sessions.create'](input)
    await expect(api['sessions.stopBackground'](id, 'b1')).rejects.toThrow('not running any more')
  })

  it('updates the title and settings of a session and tells the windows', () => {
    const { api, pushes } = setup()
    const { id } = api['sessions.create'](input)
    const updated = api['sessions.update'](id, { title: '  Renamed  ', model: 'claude-opus', effort: 'high', approval: 'plan' })
    expect(updated).toMatchObject({ title: 'Renamed', model: 'claude-opus', effort: 'high', approval: 'plan' })
    expect(pushes.at(-1)).toEqual({ type: 'summary', session: updated })
    expect(api['sessions.update'](id, { title: '   ' }).title).toBe('Renamed')
    expect(api['sessions.update'](id, { effort: null }).effort).toBeNull()
    expect(() => api['sessions.update'](id, { approval: 'nope' as never })).toThrow(/approval/)
    expect(() => api['sessions.update']('missing', { title: 'x' })).toThrow(/no longer exists/)
  })

  it('pins a session with the time it was first pinned, keeps that time on a re-pin, and clears it on unpin', () => {
    const { api, pushes } = setup()
    const { id } = api['sessions.create'](input)
    expect(api['sessions.get'](id)?.summary.pinnedAt ?? null).toBeNull()
    const pinned = api['sessions.update'](id, { pinned: true })
    expect(typeof pinned.pinnedAt).toBe('number')
    expect(pushes.at(-1)).toEqual({ type: 'summary', session: pinned })
    expect(api['sessions.update'](id, { pinned: true, title: 'Still first' }).pinnedAt).toBe(pinned.pinnedAt)
    expect(api['sessions.update'](id, { pinned: false }).pinnedAt).toBeNull()
  })

  it('rejects malformed requests', () => {
    const { api } = setup()
    expect(() => api['sessions.create']({ ...input, mode: 'both' as never })).toThrow()
    expect(() => api['sessions.create']({ ...input, title: 5 as never })).toThrow()
    const { id } = api['sessions.create'](input)
    expect(() => api['sessions.send'](id, { text: 1 as never, attachments: [] })).toThrow()
    expect(() => api['sessions.send'](id, { text: 'x', attachments: new Array(11).fill({ id: 'a' }) as never })).toThrow()
    expect(() => api['drafts.set']('../etc', { text: 'x', attachments: [] })).toThrow()
    expect(() => api['settings.patch']({ theme: 'neon' as never })).toThrow()
    expect(() => api['settings.patch']({ sidebarWidth: '300' as never })).toThrow()
    expect(() => api['settings.patch']({ sidebarWidth: Number.NaN })).toThrow()
  })

  it('keeps the width of the session list, within the limits it can be dragged between', () => {
    const first = setup()
    expect(first.api['app.bootstrap']().settings.sidebarWidth).toBe(SIDEBAR_WIDTH.default)
    expect(first.api['settings.patch']({ sidebarWidth: 301.4 }).sidebarWidth).toBe(301)
    // Too wide or too narrow is brought back to the nearest limit, not refused: a drag can overshoot.
    expect(first.api['settings.patch']({ sidebarWidth: 5000 }).sidebarWidth).toBe(SIDEBAR_WIDTH.max)
    expect(first.api['settings.patch']({ sidebarWidth: 10 }).sidebarWidth).toBe(SIDEBAR_WIDTH.min)
    first.api['settings.patch']({ sidebarWidth: 280 })
    first.service.close()
    expect(setup(first.store).api['app.bootstrap']().settings.sidebarWidth).toBe(280)
  })

  it('keeps the settings of desktop control: off, with no program kept out of it', () => {
    const first = setup()
    const settings = first.api['app.bootstrap']().settings
    expect([settings.desktopControl, settings.desktopNeverApps]).toEqual([false, []])
    first.api['settings.patch']({ desktopNeverApps: [' KeePass ', 'my bank', 'keepass', ''] })
    expect(() => first.api['settings.patch']({ desktopNeverApps: 'keepass' as never })).toThrow()
    expect(() => first.api['settings.patch']({ desktopNeverApps: new Array(51).fill('x') })).toThrow()
    first.service.close()
    const again = setup(first.store).api['app.bootstrap']().settings
    expect(again.desktopNeverApps).toEqual(['KeePass', 'my bank', 'keepass'])
  })

  it('keeps how the person talks to it: free talk and aloud, until they say otherwise', () => {
    const first = setup()
    const before = first.api['app.bootstrap']().settings
    expect([before.voiceHow, before.voiceAloud]).toEqual(['free', true])
    first.api['settings.patch']({ voiceHow: 'press', voiceAloud: false })
    expect(() => first.api['settings.patch']({ voiceHow: 'shout' as never })).toThrow()
    first.service.close()
    const again = setup(first.store).api['app.bootstrap']().settings
    expect([again.voiceHow, again.voiceAloud]).toEqual(['press', false])
  })

  it('keeps the browser’s settings: tools on, no sites allowed; and cleans the list of sites', () => {
    const first = setup()
    const before = first.api['app.bootstrap']().settings
    expect([before.browserTools, before.browserAllowedSites]).toEqual([true, []])
    first.api['settings.patch']({ browserTools: false, browserAllowedSites: [' Shop.Example.com ', 'shop.example.com', 'localhost'] })
    expect(() => first.api['settings.patch']({ browserAllowedSites: 'example.com' as never })).toThrow()
    expect(() => first.api['settings.patch']({ browserAllowedSites: ['not a site'] })).toThrow()
    expect(() => first.api['settings.patch']({ browserAllowedSites: ['https://example.com'] })).toThrow()
    expect(() => first.api['settings.patch']({ browserAllowedSites: new Array(201).fill('a.test') })).toThrow()
    first.service.close()
    const again = setup(first.store).api['app.bootstrap']().settings
    expect([again.browserTools, again.browserAllowedSites]).toEqual([false, ['shop.example.com', 'localhost']])
  })

  it('asks a question that can be answered for this chat, for good, or no, and says which to the one waiting', async () => {
    const { service, api, pushes } = setup()
    const { id } = api['sessions.create'](input)
    const requested = (n: number) => {
      const e = pushedEvents(pushes, id).filter((s) => s.event.type === 'approval.requested')[n]?.event
      return e && e.type === 'approval.requested' ? e : undefined
    }
    const choices = { allow: 'Allow for this chat', always: 'Always allow shop.test' }
    const a = service.requestChoice(id, { kind: 'web', title: 'Let the assistant use shop.test', detail: 'Click', choices })
    const b = service.requestChoice(id, { kind: 'web', title: 'Let the assistant use shop.test', detail: 'Click', choices })
    const c = service.requestChoice(id, { kind: 'web', title: 'Let the assistant use shop.test', detail: 'Click', choices })
    await flush()
    expect(requested(0)).toMatchObject({ kind: 'web', title: 'Let the assistant use shop.test', choices })
    expect(service.pendingApprovals(id)).toBe(3)
    api['sessions.respondApproval'](id, requested(0)!.requestId, { allow: true })
    api['sessions.respondApproval'](id, requested(1)!.requestId, { allow: true, always: true })
    api['sessions.respondApproval'](id, requested(2)!.requestId, { allow: false, always: true })
    expect(await Promise.all([a, b, c])).toEqual(['once', 'always', 'deny'])
    expect(service.pendingApprovals(id)).toBe(0)
  })

  describe('the question that waits, for the bar of a big task', () => {
    const begin = () => {
      const asked: string[] = []
      const s = setup(new MemoryStore(), '/data', { onQuestion: (id) => void asked.push(id) })
      const { id } = s.api['sessions.create'](input)
      s.api['sessions.send'](id, { text: 'Go', attachments: [] })
      return { ...s, id, asked, agent: s.agents[0] as FakeAgent }
    }

    it('is the oldest one, in few words, and is answered like on its card', async () => {
      const { service, id, agent } = begin()
      expect(service.waiting(id)).toBeNull()
      agent.emit({ type: 'approval.requested', requestId: 'r1', kind: 'shell', title: 'Run the tests', detail: 'npm test\n  -- --all' })
      agent.emit({ type: 'approval.requested', requestId: 'r2', kind: 'shell', title: 'Delete the build', detail: 'x'.repeat(5_000) })
      await flush()
      expect(service.waiting(id)).toEqual({ id: 'r1', text: 'Allow “Run the tests”? npm test -- --all' })
      expect(service.waiting('another chat')).toBeNull()
      service.answerWaiting(id, 'r2', { yes: true })
      service.answerWaiting(id, 'r1', { words: 'maybe' })
      expect(agent.responses).toEqual([])
      service.answerWaiting(id, 'r1', { yes: true })
      // "Don't ask again" is never given this way.
      expect(agent.responses).toEqual([['r1', { allow: true, always: false }]])
      expect(service.waiting(id)?.id).toBe('r2')
      expect(service.waiting(id)?.text.length).toBeLessThanOrEqual(400)
      service.answerWaiting(id, 'r2', { yes: false })
      expect(agent.responses[1]).toEqual(['r2', { allow: false, always: false }])
      expect(service.waiting(id)).toBeNull()
    })

    it('that has several parts is asked one after another, and passed on with all of them', async () => {
      const { service, id, agent, asked } = begin()
      const option = (label: string) => ({ label })
      agent.emit({
        type: 'ask_user.requested',
        requestId: 'q1',
        questions: [
          { header: 'Year', question: 'Which year?', options: [option('2025'), option('2026')], multiSelect: false },
          { header: 'Who', question: 'Which clients?', options: [option('Lee'), option('Kim')], multiSelect: true },
          { header: 'Name', question: 'What name?', options: [], multiSelect: false }
        ]
      })
      await flush()
      expect(service.waiting(id)).toEqual({ id: 'q1#0', text: 'Which year?', options: ['2025', '2026'] })
      const before = asked.length
      service.answerWaiting(id, 'q1#0', { words: 'the second one' })
      expect(asked).toHaveLength(before + 1)
      expect(service.waiting(id)).toMatchObject({ id: 'q1#1', text: 'Which clients?' })
      // Pressed twice: the first of them is over.
      service.answerWaiting(id, 'q1#0', { words: '2025' })
      service.answerWaiting(id, 'q1#1', { words: 'Lee and Kim' })
      expect(agent.responses).toEqual([])
      service.answerWaiting(id, 'q1#2', { words: 'Totals' })
      expect(agent.responses).toEqual([['q1', { 'Which year?': '2026', 'Which clients?': ['Lee', 'Kim'], 'What name?': 'Totals' }]])
      expect(service.waiting(id)).toBeNull()
    })

    it('is gone when it was answered in the chat, or its turn is over', async () => {
      const { service, api, id, agent } = begin()
      agent.emit({ type: 'approval.requested', requestId: 'r1', kind: 'shell', title: 'One' })
      agent.emit({ type: 'approval.requested', requestId: 'r2', kind: 'shell', title: 'Two' })
      await flush()
      api['sessions.respondApproval'](id, 'r1', { allow: false })
      expect(service.waiting(id)?.id).toBe('r2')
      agent.emit({ type: 'turn.completed', turnId: 't' })
      await flush()
      expect(service.waiting(id)).toBeNull()
    })

    it('of Celeste itself has its own short words, and nobody waits for it once that is over', async () => {
      const { service, id, api } = begin()
      const over = new AbortController()
      const first = service.requestApproval(id, { kind: 'other', title: 'Press “Send” on your screen', detail: 'A long text', short: 'Press “Send”?' }, over.signal)
      expect(service.waiting(id)).toMatchObject({ text: 'Press “Send”?' })
      service.answerWaiting(id, service.waiting(id)?.id ?? '', { yes: true })
      expect(await first).toBe(true)
      const second = service.requestApproval(id, { kind: 'other', title: 'Press “Buy”' }, over.signal)
      over.abort()
      expect(await second).toBe(false)
      expect([service.waiting(id), service.pendingApprovals(id)]).toEqual([null, 0])
      const cards = (api['sessions.get'](id)?.events ?? []).filter((e) => e.event.type === 'approval.resolved').map((e) => e.event)
      expect(cards).toMatchObject([{ allow: true }, { allow: false }])
      // Asked too late.
      expect(await service.requestApproval(id, { kind: 'other', title: 'Press “Buy”' }, over.signal)).toBe(false)
      expect(service.pendingApprovals(id)).toBe(0)
    })

    it('a workflow that is proposed has to be looked at in the chat', async () => {
      const { service, id } = begin()
      void service.requestProposal(id, { title: 'Add a workflow', detail: 'Two steps', proposal: { kind: 'workflow' } as never })
      expect(service.pendingApprovals(id)).toBe(1)
      expect(service.waiting(id)).toBeNull()
    })
  })

  it('still asks a plain yes or no, with no choices on the card, and says no to a question when the chat is stopped', async () => {
    const { service, api, pushes } = setup()
    const { id } = api['sessions.create'](input)
    const yes = service.requestApproval(id, { kind: 'other', title: 'Use the screen' })
    await flush()
    const first = pushedEvents(pushes, id).find((s) => s.event.type === 'approval.requested')?.event
    expect(first && first.type === 'approval.requested' && first.choices).toBeFalsy()
    api['sessions.respondApproval'](id, first && first.type === 'approval.requested' ? first.requestId : '', { allow: true, always: true })
    expect(await yes).toBe(true)
    const waiting = service.requestChoice(id, { kind: 'web', title: 'Site', choices: { allow: 'Allow', always: 'Always' } })
    await flush()
    api['sessions.interrupt'](id)
    expect(await waiting).toBe('deny')
  })

  it('asks for how long on a slider: the minutes it was left at, kept within its range, or the “until I stop it” time, or no', async () => {
    const { service, api, pushes } = setup()
    const { id } = api['sessions.create'](input)
    const slider = { min: 5, max: 120, step: 5, value: 20, until: 720 }
    const asks = [0, 1, 2, 3, 4].map(() => service.requestTimed(id, { kind: 'other', title: 'Use the screen', slider }))
    await flush()
    const events = pushedEvents(pushes, id)
      .map((s) => s.event)
      .filter((e) => e.type === 'approval.requested')
    expect(events[0]).toMatchObject({ slider })
    const answer = (n: number, a: { allow: boolean; minutes?: number }) => api['sessions.respondApproval'](id, events[n]!.type === 'approval.requested' ? events[n]!.requestId : '', a)
    answer(0, { allow: true, minutes: 60 })
    answer(1, { allow: true })
    answer(2, { allow: true, minutes: 720 })
    answer(3, { allow: true, minutes: 100_000 })
    answer(4, { allow: false, minutes: 60 })
    expect(await Promise.all(asks)).toEqual([60, 20, 720, 720, null])
  })

  describe('a proposal card, for something the assistant wants to add', () => {
    const workflow = { kind: 'workflow' as const, payload: { name: 'Backup', description: 'Copies files', steps: [{ name: 'Zip', summary: 'zip the folder' }], inputs: [], notes: [] }, accept: 'Save', retry: 'Try again' }
    const plugin = { kind: 'plugin' as const, payload: { server: { name: 'Notes', type: 'stdio' as const, command: 'npx', args: ['-y', 'notes-mcp'], envNames: ['API_KEY'], headerNames: [] }, source: 'npm' }, accept: 'Install', secrets: ['API_KEY'] }

    async function raise(proposal: typeof workflow | typeof plugin, n = 1) {
      const { service, api, pushes, store } = setup()
      const { id } = api['sessions.create'](input)
      const asks = Array.from({ length: n }, () => service.requestProposal(id, { title: `Save “${proposal.kind}”`, detail: 'A plain summary', proposal }))
      await flush()
      const cards = pushedEvents(pushes, id)
        .map((s) => s.event)
        .filter((e) => e.type === 'approval.requested')
        .map((e) => (e.type === 'approval.requested' ? e : (undefined as never)))
      return { service, api, store, id, asks, cards, respond: (i: number, a: { allow: boolean; again?: string }) => api['sessions.respondApproval'](id, cards[i]!.requestId, a) }
    }

    it('is an approval card that carries the proposal and a plain summary, with no new event', async () => {
      const { cards } = await raise(workflow)
      expect(cards[0]).toMatchObject({ type: 'approval.requested', kind: 'other', detail: 'A plain summary', proposal: workflow })
    })

    it('is answered three ways: Allow, Try again with words, and Stop', async () => {
      const w = await raise(workflow, 3)
      w.respond(0, { allow: true })
      w.respond(1, { allow: false, again: '  make it shorter  ' })
      w.api['sessions.interrupt'](w.id)
      expect(await Promise.all(w.asks)).toEqual([{ answer: 'accept' }, { answer: 'again', text: 'make it shorter' }, { answer: 'deny' }])
      expect(w.service.pendingApprovals(w.id)).toBe(0)
    })

    it('writes how each ended in the log, and Try again is not a refusal there', async () => {
      const w = await raise(workflow, 2)
      w.respond(0, { allow: false, again: 'fewer steps' })
      w.respond(1, { allow: false })
      await Promise.all(w.asks)
      const resolved = w.store.events(w.id).map((e) => e.event).filter((e) => e.type === 'approval.resolved')
      expect(resolved).toEqual([expect.objectContaining({ allow: false, again: true }), { type: 'approval.resolved', requestId: w.cards[1]!.requestId, allow: false }])
    })

    it('cuts what is typed to a sane size, and takes an empty Try again as a no', async () => {
      const w = await raise(workflow, 2)
      w.respond(0, { allow: false, again: 'x'.repeat(5000) })
      w.respond(1, { allow: false, again: '   ' })
      const [a, b] = await Promise.all(w.asks)
      expect(a).toMatchObject({ answer: 'again' })
      expect((a as { text: string }).text).toHaveLength(2000)
      expect(b).toEqual({ answer: 'deny' })
    })

    it('does not take Try again on a card that does not offer it, and a no with words never allows', async () => {
      const w = await raise(plugin)
      w.respond(0, { allow: false, again: 'install something else' })
      expect(await w.asks[0]).toEqual({ answer: 'deny' })
      const x = await raise(workflow)
      x.respond(0, { allow: true, again: 'ignored' })
      expect(await x.asks[0]).toEqual({ answer: 'accept' })
    })

    it('is answered by a phone with a plain Allow or Deny, which is all the phone sends', async () => {
      const w = await raise(plugin, 2)
      w.respond(0, { allow: true })
      w.respond(1, { allow: false })
      expect(await Promise.all(w.asks)).toEqual([{ answer: 'accept' }, { answer: 'deny' }])
    })
  })

  it('tells how a chat asks before the agent acts', () => {
    const { service, api } = setup()
    const { id } = api['sessions.create']({ ...input, approval: 'edits' })
    expect(service.approvalOf(id)).toBe('edits')
    api['sessions.update'](id, { approval: 'auto' })
    expect(service.approvalOf(id)).toBe('auto')
    expect(service.approvalOf('no-such-chat')).toBe('auto')
  })

  it('lists the recent times the assistant had the screen, newest first', () => {
    const first = setup()
    expect(first.api['desktop.grants']()).toEqual([])
    first.store.setSetting('desktopGrants', [{ at: 1 }, { at: 2 }])
    expect(first.api['desktop.grants']().map((g) => g.at)).toEqual([2, 1])
  })
})

describe('delete and undo', () => {
  it('hides a deleted session at once, restores it within the window, and deletes it for good after', async () => {
    const { api, agents, pushes, store } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Remember the canary hosts', attachments: [] })
    await flush()

    api['sessions.remove'](id)
    expect(pushes.at(-1)).toEqual({ type: 'removed', id })
    expect(agents[0].interrupted).toBe(1)
    expect(agents[0].closed).toBe(true)
    expect(api['app.bootstrap']().sessions).toEqual([])
    expect(api['sessions.get'](id)).toBeNull()
    expect(api['sessions.search']('canary')).toEqual([])
    expect(store.getSession(id)).toBeDefined() // still on disk, for Undo

    vi.advanceTimersByTime(3000)
    const back = api['sessions.restore'](id)
    expect(back?.id).toBe(id)
    expect(api['sessions.get'](id)?.events).toHaveLength(1)
    expect(api['sessions.search']('canary')).toHaveLength(1)
    vi.advanceTimersByTime(60_000)
    expect(store.getSession(id)).toBeDefined() // the pending delete was cancelled

    api['sessions.remove'](id)
    vi.advanceTimersByTime(5001)
    expect(store.getSession(id)).toBeUndefined()
    expect(api['sessions.restore'](id)).toBeNull()
  })

  it('deletes the files that belonged to a session, and only those', () => {
    const { api, removed } = setup()
    const a = api['sessions.create'](input)
    const b = api['sessions.create'](input)
    const mine = api['attachments.save']({ name: 'a.png', mime: 'image/png', data: new ArrayBuffer(4) })
    const theirs = api['attachments.save']({ name: 'b.png', mime: 'image/png', data: new ArrayBuffer(4) })
    api['sessions.send'](a.id, { text: 'see', attachments: [mine] })
    api['sessions.send'](b.id, { text: 'see', attachments: [theirs] })

    api['sessions.remove'](a.id)
    vi.advanceTimersByTime(6000)
    expect(removed).toEqual([`${mine.id}.png`])
  })

  it('deletes everything at once, with no undo', () => {
    const { api, store, pushes } = setup()
    const one = api['sessions.create'](input)
    const two = api['sessions.create'](input)
    api['sessions.remove'](two.id) // mid-undo
    const ids = api['sessions.removeAll']()
    expect(ids.sort()).toEqual([one.id, two.id].sort())
    expect(store.getSession(one.id)).toBeUndefined()
    expect(store.getSession(two.id)).toBeUndefined()
    expect(api['sessions.restore'](two.id)).toBeNull()
    expect(pushes.filter((p) => p.type === 'removed')).toHaveLength(3)
  })
})

describe('restarting', () => {
  /** Closes the first service and starts another on the same data, as a restart does. */
  const restart = (first: ReturnType<typeof setup>) => {
    first.service.close()
    return setup(first.store)
  }

  it('records that a running turn was cut off, and shows it as idle', async () => {
    const first = setup()
    const { id } = first.api['sessions.create'](input)
    first.api['sessions.send'](id, { text: 'Long job', attachments: [] })
    first.agents[0].emit({ type: 'turn.started', turnId: 't' })
    first.agents[0].emit({ type: 'tool.started', id: 'x', kind: 'shell', title: 'build' })
    await flush()
    expect(first.api['app.bootstrap']().sessions[0].status).toBe('working')

    const second = restart(first)
    const log = second.api['sessions.get'](id)?.events ?? []
    expect(log.at(-1)?.event).toEqual({ type: 'turn.abandoned' })
    expect(second.api['app.bootstrap']().sessions[0].status).toBe('idle')
    // Starting again leaves the log alone.
    expect(restart(second).api['sessions.get'](id)?.events).toHaveLength(log.length)
  })

  it('keeps a question waiting across a restart, and answering it continues the session', async () => {
    const first = setup()
    const { id } = first.api['sessions.create'](input)
    first.api['sessions.send'](id, { text: 'Roll out', attachments: [] })
    first.agents[0].emit({ type: 'ask_user.requested', requestId: 'q1', questions: [{ header: 'Scope', question: 'Which hosts?', options: [], multiSelect: false }] })
    await flush()

    const second = restart(first)
    expect(second.api['app.bootstrap']().sessions[0].status).toBe('waiting')

    second.api['sessions.respondAsk'](id, 'q1', { 'Which hosts?': 'Canary only' })
    const types = (second.api['sessions.get'](id)?.events ?? []).map((e) => e.event.type)
    expect(types.slice(-2)).toEqual(['ask.answered', 'user.message'])
    // A new agent received the answer as the next message.
    expect(second.agents).toHaveLength(1)
    expect(second.agents[0].sent[0].text).toContain('Canary only')
  })

  it('lets you stop a session that was waiting when Celeste closed', async () => {
    const first = setup()
    const { id } = first.api['sessions.create'](input)
    first.api['sessions.send'](id, { text: 'Edit', attachments: [] })
    first.agents[0].emit({ type: 'approval.requested', requestId: 'r', kind: 'edit', title: 'Edit' })
    await flush()

    const second = restart(first)
    second.api['sessions.interrupt'](id)
    expect(second.api['app.bootstrap']().sessions[0].status).toBe('idle')
    expect(second.agents).toHaveLength(0)
  })

  it('finishes deleting sessions that were still in their undo window', () => {
    const first = setup()
    const { id } = first.api['sessions.create'](input)
    first.api['sessions.remove'](id)
    const second = restart(first)
    expect(second.store.getSession(id)).toBeUndefined()
  })

  it('keeps pinned models in order, once each, and refuses a list that is not text', () => {
    const first = setup()
    expect(first.api['app.bootstrap']().settings.pinnedModels).toEqual([])
    first.api['settings.patch']({ pinnedModels: ['claude-opus', 'auto', 'claude-opus'] })
    expect(() => first.api['settings.patch']({ pinnedModels: 'auto' as never })).toThrow()
    expect(() => first.api['settings.patch']({ pinnedModels: [1] as never })).toThrow()
    expect(() => first.api['settings.patch']({ pinnedModels: new Array(101).fill('m') })).toThrow()
    expect(restart(first).api['app.bootstrap']().settings.pinnedModels).toEqual(['claude-opus', 'auto'])
  })

  it('keeps settings, vendors and drafts', () => {
    const first = setup()
    first.api['settings.patch']({ theme: 'light', userName: 'Dana', defaults: { approval: 'ask' } })
    first.api['vendors.set']('openai', { account: 'API key ending 4f2a', method: 'key' })
    first.api['vendors.set']('claude', null)
    first.api['drafts.set']('home:chat', { text: 'half a thought', attachments: [] })

    const boot = restart(first).api['app.bootstrap']()
    expect(boot.settings).toMatchObject({ theme: 'light', userName: 'Dana', wizardDone: false })
    expect(boot.settings.defaults).toMatchObject({ approval: 'ask', model: 'copilot-auto' })
    expect(boot.settingsStored).toBe(true)
    expect(boot.vendors).toEqual({ openai: { account: 'API key ending 4f2a', method: 'key' } })
    expect(boot.drafts['home:chat'].text).toBe('half a thought')
  })
})

describe('first start', () => {
  it('starts with defaults and says nothing was stored yet', () => {
    const { api } = setup()
    const boot = api['app.bootstrap']()
    expect(boot.settingsStored).toBe(false)
    expect(boot.settings.userName).toBe('Sam')
    expect(boot.vendors).toEqual({})
    expect(boot.sessions).toEqual([])
    expect(boot.dataDir).toBe('/data')
  })
})

describe('drafts and attachments', () => {
  it('stores a draft, and an empty one is the same as none', () => {
    const { api } = setup()
    api['drafts.set']('home:develop', { text: 'fix the build', attachments: [] })
    expect(api['app.bootstrap']().drafts).toEqual({ 'home:develop': { text: 'fix the build', attachments: [] } })
    api['drafts.set']('home:develop', { text: '', attachments: [] })
    expect(api['app.bootstrap']().drafts).toEqual({})
    api['drafts.set']('home:develop', null)
  })

  it('stores files inert, links them on send, and discards only unsent ones', () => {
    const { api, store, removed } = setup()
    const { id } = api['sessions.create'](input)
    const exe = api['attachments.save']({ name: 'run me.exe', mime: 'application/x-msdownload', data: new ArrayBuffer(3) })
    expect(store.attachment(exe.id)?.file).toBe(`${exe.id}.bin`)
    const img = api['attachments.save']({ name: 'shot.png', mime: 'image/png', data: new ArrayBuffer(8), width: 640.4, height: 360 })
    expect(img).toMatchObject({ name: 'shot.png', size: 8, width: 640, height: 360 })
    expect(() => api['attachments.save']({ name: 'huge', mime: 'text/plain', data: new ArrayBuffer(26 * 1024 * 1024) })).toThrow(/too large/)

    api['sessions.send'](id, { text: 'look', attachments: [img] })
    expect(store.attachment(img.id)?.sessionId).toBe(id)
    api['attachments.discard'](img.id) // already sent: stays
    expect(store.attachment(img.id)).toBeDefined()
    api['attachments.discard'](exe.id)
    expect(store.attachment(exe.id)).toBeUndefined()
    expect(removed).toEqual([`${exe.id}.bin`])
  })

  it('clears leftover files at start-up, but not the ones a draft still holds', () => {
    const first = setup()
    const keep = first.api['attachments.save']({ name: 'keep.txt', mime: 'text/plain', data: new ArrayBuffer(1) })
    const lose = first.api['attachments.save']({ name: 'lose.txt', mime: 'text/plain', data: new ArrayBuffer(1) })
    first.api['drafts.set']('home:chat', { text: '', attachments: [keep] })
    first.service.close()

    const second = setup(first.store)
    expect(second.store.attachment(keep.id)).toBeDefined()
    expect(second.store.attachment(lose.id)).toBeUndefined()
    expect(second.removed).toEqual([`${lose.id}.txt`])
  })
})

describe('search', () => {
  it('finds a session by its title, what you asked, or what the assistant answered', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create']({ ...input, title: 'Quarterly numbers' })
    api['sessions.send'](id, { text: 'Summarize the revenue spreadsheet', attachments: [] })
    agents[0].emit({ type: 'turn.started', turnId: 't' })
    agents[0].emit({ type: 'message.delta', text: 'Revenue grew in the ' })
    agents[0].emit({ type: 'message.delta', text: 'northern region.' })
    agents[0].emit({ type: 'turn.completed', turnId: 't' })
    await flush()

    expect(api['sessions.search']('quarterly')[0]).toMatchObject({ sessionId: id, title: 'Quarterly numbers' })
    expect(api['sessions.search']('spreadsheet')[0].snippet).toContain('spreadsheet')
    expect(api['sessions.search']('northern region')[0].sessionId).toBe(id)
    expect(api['sessions.search']('absent')).toEqual([])

    api['sessions.update'](id, { title: 'Annual figures' })
    expect(api['sessions.search']('quarterly')[0]?.snippet).toBeUndefined()
    expect(api['sessions.search']('annual')[0].sessionId).toBe(id)
  })
})

describe('sample sessions from older builds', () => {
  const row = (id: string) => ({
    id,
    vendor: 'copilot' as const,
    mode: 'chat' as const,
    title: id,
    model: 'copilot-auto',
    effort: null,
    approval: 'auto' as const,
    status: 'idle' as const,
    createdAt: 1,
    updatedAt: 1,
    lastSeq: 0,
    deletedAt: null
  })

  it('removes them once, and keeps the conversations that are really the person’s', () => {
    const store = new MemoryStore()
    store.insertSession(row('seed-wfo'))
    store.insertSession(row('seed-kb'))
    store.insertSession(row('8f1c2d3e-real'))
    store.setSetting('samplesSeeded', true)
    store.index('seed-wfo', 'title', 'Analyze WFO logs')

    const first = setup(store)
    expect(first.api['app.bootstrap']().sessions.map((x) => x.id)).toEqual(['8f1c2d3e-real'])
    expect(first.api['sessions.search']('WFO')).toEqual([])
    expect(store.settings().samplesSeeded).toBe(false)

    // A conversation that merely starts with the same letters later is not touched: the flag is off now.
    first.service.close()
    store.insertSession(row('seed-later'))
    expect(setup(store).api['app.bootstrap']().sessions.map((x) => x.id).sort()).toEqual(['8f1c2d3e-real', 'seed-later'])
  })
})

// --- checkpoints ----------------------------------------------------------------------------------------

/** Stands in for the saved copies of the project folder, so the service's own behaviour can be tested without git. */
class FakeSnapshots implements Snapshots {
  taken: string[] = []
  restored: string[] = []
  forgotten: string[] = []
  previews: string[] = []
  failWith: string | null = null
  changesOut: CheckpointChanges = { files: [{ path: 'a.txt', status: 'modified', added: 2, removed: 1 }], more: 0 }
  private n = 0
  async take(): Promise<string> {
    if (this.failWith) throw new Error(this.failWith)
    const id = (++this.n).toString(16).padStart(40, '0')
    this.taken.push(id)
    return id
  }
  async changes(): Promise<CheckpointChanges> {
    return this.changesOut
  }
  async preview(_s: string, _c: string, to: string): Promise<CheckpointChanges> {
    this.previews.push(to)
    return this.changesOut
  }
  async restore(_s: string, _c: string, to: string) {
    this.restored.push(to)
    return { restored: 1, removed: 2, undoId: (1000 + this.restored.length).toString(16).padStart(40, '0') }
  }
  reviews: [string, string | null][] = []
  discarded: [string, string[]][] = []
  async diffs(_s: string, _c: string, from: string, to: string | null): Promise<CheckpointReview> {
    this.reviews.push([from, to])
    return { files: [{ path: 'a.txt', status: 'modified', added: 2, removed: 1, hunks: [] }], more: 0 }
  }
  async discard(_s: string, _c: string, to: string, paths: string[]) {
    this.discarded.push([to, paths])
    return { restored: paths.length, removed: 0, undoId: (2000 + this.discarded.length).toString(16).padStart(40, '0') }
  }
  forget(sessionId: string): void {
    this.forgotten.push(sessionId)
  }
}

const develop: CreateSessionInput = { ...input, mode: 'develop', cwd: '/work/shop-web' }
const typesOf = (api: ReturnType<typeof setup>['api'], id: string) => (api['sessions.get'](id)?.events ?? []).map((e) => e.event.type)

describe('checkpoints', () => {
  it('saves the folder before a Develop message reaches the agent, and logs where to go back to', async () => {
    const snapshots = new FakeSnapshots()
    const { api, agents } = setup(new MemoryStore(), '/data', { snapshots })
    const { id } = api['sessions.create'](develop)
    api['sessions.send'](id, { text: 'Fix the test', attachments: [] })
    expect(agents[0]?.sent).toEqual([])
    await flush()
    expect(agents[0]?.sent).toEqual([{ text: 'Fix the test', attachments: [] }])
    expect(typesOf(api, id)).toEqual(['user.message', 'checkpoint.created'])
    expect(api['sessions.get'](id)?.events[1]?.event).toEqual({ type: 'checkpoint.created', id: snapshots.taken[0] })
  })

  it('does not save anything for a chat, or when there is nothing to save with', async () => {
    const snapshots = new FakeSnapshots()
    const a = setup(new MemoryStore(), '/data', { snapshots })
    const chat = a.api['sessions.create'](input)
    a.api['sessions.send'](chat.id, { text: 'Hello', attachments: [] })
    // A chat is sent at once, with no queue.
    expect(a.agents[0]?.sent).toHaveLength(1)
    expect(snapshots.taken).toEqual([])

    const b = setup()
    const dev = b.api['sessions.create'](develop)
    b.api['sessions.send'](dev.id, { text: 'Hello', attachments: [] })
    expect(b.agents[0]?.sent).toHaveLength(1)
    expect(typesOf(b.api, dev.id)).toEqual(['user.message'])
  })

  it('writes what the turn changed when it ends, under the checkpoint it began at', async () => {
    const snapshots = new FakeSnapshots()
    const { api, agents } = setup(new MemoryStore(), '/data', { snapshots })
    const { id } = api['sessions.create'](develop)
    api['sessions.send'](id, { text: 'Fix the test', attachments: [] })
    await flush()
    agents[0]?.emit({ type: 'turn.started', turnId: 't1' })
    agents[0]?.emit({ type: 'turn.completed', turnId: 't1' })
    await flush()
    const events = api['sessions.get'](id)?.events.map((e) => e.event) ?? []
    expect(events.at(-1)).toEqual({ type: 'checkpoint.summary', id: snapshots.taken[0], ...snapshots.changesOut })
    // A second save, after the turn: the one before the message and the one after.
    expect(snapshots.taken).toHaveLength(2)
  })

  it('saves again for the next message, but not for one sent in the middle of an answer, and keeps the order', async () => {
    const snapshots = new FakeSnapshots()
    const { api, agents } = setup(new MemoryStore(), '/data', { snapshots })
    const { id } = api['sessions.create'](develop)
    api['sessions.send'](id, { text: 'one', attachments: [] })
    api['sessions.send'](id, { text: 'two, while one is running', attachments: [] })
    await flush()
    expect(agents[0]?.sent.map((m) => m.text)).toEqual(['one', 'two, while one is running'])
    expect(snapshots.taken).toHaveLength(1)

    agents[0]?.emit({ type: 'turn.completed', turnId: 't1' })
    await flush()
    api['sessions.send'](id, { text: 'three', attachments: [] })
    await flush()
    expect(agents[0]?.sent.map((m) => m.text)).toEqual(['one', 'two, while one is running', 'three'])
    // Before one, after the turn, and before three.
    expect(snapshots.taken).toHaveLength(3)
  })

  it('still sends the message when the folder cannot be saved, says so once, and says it again only for a new reason', async () => {
    const snapshots = new FakeSnapshots()
    snapshots.failWith = 'Git was not found on this computer, and checkpoints need it.'
    const { api, agents } = setup(new MemoryStore(), '/data', { snapshots })
    const { id } = api['sessions.create'](develop)
    api['sessions.send'](id, { text: 'one', attachments: [] })
    await flush()
    agents[0]?.emit({ type: 'turn.completed', turnId: 't1' })
    await flush()
    api['sessions.send'](id, { text: 'two', attachments: [] })
    await flush()
    expect(agents[0]?.sent.map((m) => m.text)).toEqual(['one', 'two'])
    expect(typesOf(api, id).filter((t) => t === 'checkpoint.skipped')).toHaveLength(1)

    agents[0]?.emit({ type: 'turn.completed', turnId: 't2' })
    await flush()
    snapshots.failWith = 'This folder is too large to checkpoint.'
    api['sessions.send'](id, { text: 'three', attachments: [] })
    await flush()
    expect(typesOf(api, id).filter((t) => t === 'checkpoint.skipped')).toHaveLength(2)
    expect(agents[0]?.sent).toHaveLength(3)
  })

  describe('reverting', () => {
    async function finished() {
      const snapshots = new FakeSnapshots()
      const t = setup(new MemoryStore(), '/data', { snapshots })
      const { id } = t.api['sessions.create'](develop)
      t.api['sessions.send'](id, { text: 'Fix the test', attachments: [] })
      await flush()
      t.agents[0]?.emit({ type: 'turn.completed', turnId: 't1' })
      await flush()
      return { ...t, snapshots, id, checkpoint: snapshots.taken[0] as string }
    }

    it('previews and then reverts, writing what happened to the log', async () => {
      const { api, snapshots, id, checkpoint } = await finished()
      expect(await api['sessions.revertPreview'](id, checkpoint)).toEqual(snapshots.changesOut)
      expect(snapshots.previews).toEqual([checkpoint])

      const result = await api['sessions.revert'](id, checkpoint)
      expect(result).toMatchObject({ restored: 1, removed: 2 })
      expect(snapshots.restored).toEqual([checkpoint])
      expect((api['sessions.get'](id)?.events.at(-1) as { event: unknown }).event).toEqual({ type: 'checkpoint.reverted', id: checkpoint, ...result })
    })

    it('can go back to the save made just before a revert, which is how a revert is undone', async () => {
      const { api, snapshots, id, checkpoint } = await finished()
      const first = await api['sessions.revert'](id, checkpoint)
      await api['sessions.revert'](id, first.undoId)
      expect(snapshots.restored).toEqual([checkpoint, first.undoId])
    })

    it('tells the agent about it with the next message, once, without changing what the person wrote', async () => {
      const { api, agents, id, checkpoint } = await finished()
      await api['sessions.revert'](id, checkpoint)
      api['sessions.send'](id, { text: 'Try again', attachments: [] })
      await flush()
      const sent = agents[0]?.sent.at(-1)?.text ?? ''
      expect(sent.startsWith('Try again')).toBe(true)
      expect(sent).toMatch(/reverted the project folder/)
      const logged = api['sessions.get'](id)?.events.find((e) => e.event.type === 'user.message' && e.event.text.startsWith('Try again'))?.event
      expect(logged).toMatchObject({ text: 'Try again' })

      agents[0]?.emit({ type: 'turn.completed', turnId: 't2' })
      await flush()
      api['sessions.send'](id, { text: 'And again', attachments: [] })
      await flush()
      expect(agents[0]?.sent.at(-1)?.text).toBe('And again')
    })

    it('still tells the agent after Celeste was restarted in between', async () => {
      const snapshots = new FakeSnapshots()
      const store = new MemoryStore()
      const first = setup(store, '/data', { snapshots })
      const { id } = first.api['sessions.create'](develop)
      first.api['sessions.send'](id, { text: 'Fix the test', attachments: [] })
      await flush()
      first.agents[0]?.emit({ type: 'turn.completed', turnId: 't1' })
      await flush()
      await first.api['sessions.revert'](id, snapshots.taken[0] as string)
      first.service.close()

      const second = setup(store, '/data', { snapshots })
      second.api['sessions.send'](id, { text: 'Carry on', attachments: [] })
      await flush()
      expect(second.agents[0]?.sent.at(-1)?.text).toMatch(/reverted the project folder/)
    })

    it('refuses while the agent is answering, until it is stopped', async () => {
      const { api, agents, id, checkpoint } = await finished()
      api['sessions.send'](id, { text: 'Next', attachments: [] })
      await flush()
      agents[0]?.emit({ type: 'turn.started', turnId: 't2' })
      await expect(api['sessions.revert'](id, checkpoint)).rejects.toThrow(/Wait for the answer/)
      agents[0]?.emit({ type: 'turn.interrupted', turnId: 't2' })
      await flush()
      await expect(api['sessions.revert'](id, checkpoint)).resolves.toMatchObject({ restored: 1 })
    })

    it('refuses a checkpoint that is not this session’s, not an id, a chat, or when there are no checkpoints', async () => {
      const { api, id } = await finished()
      await expect(api['sessions.revert'](id, 'f'.repeat(40))).rejects.toThrow(/does not belong to this session/)
      await expect(api['sessions.revert'](id, '../../x')).rejects.toThrow(/Invalid checkpoint/)
      await expect(api['sessions.revertPreview'](id, 'f'.repeat(40))).rejects.toThrow(/does not belong/)

      const chat = api['sessions.create'](input)
      await expect(api['sessions.revert'](chat.id, 'a'.repeat(40))).rejects.toThrow(/Only Develop sessions/)
      const plain = setup()
      const dev = plain.api['sessions.create'](develop)
      await expect(plain.api['sessions.revert'](dev.id, 'a'.repeat(40))).rejects.toThrow(/not available/)
    })

    it('says what differs now from before the first message, and nothing for a session that has no checkpoint', async () => {
      const { api, snapshots, id } = await finished()
      const before = snapshots.taken.length
      expect(await api['sessions.netChanges'](id)).toEqual(snapshots.changesOut)
      // It looked at the folder as it is now.
      expect(snapshots.taken).toHaveLength(before + 1)

      const plain = setup()
      const dev = plain.api['sessions.create'](develop)
      expect(await plain.api['sessions.netChanges'](dev.id)).toEqual({ files: [], more: 0 })
      const s = new FakeSnapshots()
      const other = setup(new MemoryStore(), '/data', { snapshots: s })
      const fresh = other.api['sessions.create'](develop)
      expect(await other.api['sessions.netChanges'](fresh.id)).toEqual({ files: [], more: 0 })
      expect(s.taken).toEqual([])
      const chat = other.api['sessions.create'](input)
      expect(await other.api['sessions.netChanges'](chat.id)).toEqual({ files: [], more: 0 })
    })

    it('reviews what changed between two of the session’s checkpoints, or from one up to now', async () => {
      const { api, snapshots, id, checkpoint } = await finished()
      api['sessions.send'](id, { text: 'Next', attachments: [] })
      await flush()
      // The place the next message was saved at: where the first turn ends.
      const later = (api['sessions.get'](id)?.events.map((e) => e.event).filter((e) => e.type === 'checkpoint.created')[1] as { id: string }).id
      expect((await api['sessions.review'](id, checkpoint, later)).files[0]?.path).toBe('a.txt')
      await api['sessions.review'](id, checkpoint, null)
      expect(snapshots.reviews).toEqual([
        [checkpoint, later],
        [checkpoint, null]
      ])
      await expect(api['sessions.review'](id, 'f'.repeat(40), null)).rejects.toThrow(/does not belong/)
      await expect(api['sessions.review'](id, checkpoint, 'f'.repeat(40))).rejects.toThrow(/does not belong/)
    })

    it('discards only the files asked for, logs it like a revert, tells the agent, and can be undone', async () => {
      const { api, agents, snapshots, id, checkpoint } = await finished()
      const result = await api['sessions.discardFiles'](id, checkpoint, ['a.txt', 'src/b.ts'])
      expect(snapshots.discarded).toEqual([[checkpoint, ['a.txt', 'src/b.ts']]])
      expect(result).toMatchObject({ restored: 2, removed: 0 })
      expect((api['sessions.get'](id)?.events.at(-1) as { event: unknown }).event).toEqual({ type: 'checkpoint.reverted', id: checkpoint, ...result })

      api['sessions.send'](id, { text: 'Go on', attachments: [] })
      await flush()
      expect(agents[0]?.sent.at(-1)?.text).toMatch(/reverted the project folder/)
      // The save made before the discard is one of the session's own, so going back to it is allowed.
      await expect(api['sessions.revert'](id, result.undoId)).rejects.toThrow(/Wait for the answer/)
    })

    it('refuses to discard while the agent is answering, nothing at all, a stranger’s checkpoint, or something that is not a list of names', async () => {
      const { api, agents, id, checkpoint } = await finished()
      await expect(api['sessions.discardFiles'](id, checkpoint, [])).rejects.toThrow(/Invalid files/)
      await expect(api['sessions.discardFiles'](id, checkpoint, [42 as unknown as string])).rejects.toThrow(/Invalid files/)
      await expect(api['sessions.discardFiles'](id, 'f'.repeat(40), ['a.txt'])).rejects.toThrow(/does not belong/)
      api['sessions.send'](id, { text: 'Next', attachments: [] })
      await flush()
      agents[0]?.emit({ type: 'turn.started', turnId: 't2' })
      await expect(api['sessions.discardFiles'](id, checkpoint, ['a.txt'])).rejects.toThrow(/Wait for the answer/)
    })

    it('forgets a session’s saved copies when the session is deleted for good', async () => {
      const { api, snapshots, id } = await finished()
      api['sessions.remove'](id)
      vi.advanceTimersByTime(6000)
      expect(snapshots.forgotten).toEqual([id])
    })
  })
})

// --- files added as context -----------------------------------------------------------------------------

describe('files from the project added to a message', () => {
  function project() {
    const dir = mkdtempSync(join(tmpdir(), 'celeste-svc-context-'))
    writeFileSync(join(dir, 'a.txt'), 'the contents of a\n')
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 2\n')
    return dir
  }

  it('tells the agent what is in them, keeps only the paths in the log, and hides the field from the adapter', async () => {
    const dir = project()
    try {
      const { api, agents } = setup()
      const { id } = api['sessions.create']({ ...input, mode: 'develop', cwd: dir })
      api['sessions.send'](id, { text: 'Explain these', attachments: [], context: [{ path: 'a.txt', kind: 'file' }, { path: 'src', kind: 'dir' }] })
      const sent = agents[0]?.sent[0] as { text: string; attachments: unknown[]; context?: unknown }
      expect(sent.text.startsWith('Explain these\n\n[Files and folders from the project')).toBe(true)
      expect(sent.text).toContain('File: a.txt\n```\nthe contents of a\n```')
      expect(sent.text).toContain('Folder: src/ (contains b.ts)')
      expect(Object.keys(sent).sort()).toEqual(['attachments', 'text'])
      // What was logged, and so what shows under the message, is the person's words and the paths.
      const logged = api['sessions.get'](id)?.events[0]?.event
      expect(logged).toEqual({
        type: 'user.message',
        text: 'Explain these',
        attachments: [],
        context: [
          { path: 'a.txt', kind: 'file' },
          { path: 'src', kind: 'dir' }
        ]
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sends files alone, and a plain message exactly as before', () => {
    const dir = project()
    try {
      const { api, agents } = setup()
      const { id } = api['sessions.create']({ ...input, mode: 'develop', cwd: dir })
      api['sessions.send'](id, { text: '', attachments: [], context: [{ path: 'a.txt', kind: 'file' }] })
      expect((agents[0]?.sent[0] as { text: string }).text.startsWith('[Files and folders from the project')).toBe(true)
      api['sessions.send'](id, { text: 'No files this time', attachments: [] })
      expect(agents[0]?.sent[1]).toEqual({ text: 'No files this time', attachments: [] })
      expect(api['sessions.get'](id)?.events.at(-1)?.event).toEqual({ type: 'user.message', text: 'No files this time', attachments: [] })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses them in a chat, and refuses anything that is not a list of paths inside the project, recording nothing', () => {
    const dir = project()
    try {
      const { api, agents } = setup()
      const chat = api['sessions.create'](input)
      expect(() => api['sessions.send'](chat.id, { text: 'x', attachments: [], context: [{ path: 'a.txt', kind: 'file' }] })).toThrow(/Only Develop sessions/)

      const { id } = api['sessions.create']({ ...input, mode: 'develop', cwd: dir })
      const bad = (context: unknown) => expect(() => api['sessions.send'](id, { text: 'x', attachments: [], context: context as never })).toThrow(/Invalid files/)
      bad('a.txt')
      bad([{ path: '../outside.txt', kind: 'file' }])
      bad([{ path: 'a/../../outside.txt', kind: 'file' }])
      bad([{ path: 'C:/Windows/win.ini', kind: 'file' }])
      bad([{ path: '', kind: 'file' }])
      bad([{ path: 'a.txt', kind: 'socket' }])
      bad([{ path: 42, kind: 'file' }])
      bad(Array.from({ length: 21 }, (_, i) => ({ path: `f${i}.txt`, kind: 'file' })))
      expect(api['sessions.get'](id)?.events).toEqual([])
      expect(agents.flatMap((a) => a.sent)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps them in an unsent draft, across a restart, and a draft with only files is not empty', () => {
    const first = setup()
    const draft = { text: '', attachments: [], context: [{ path: 'src/b.ts', kind: 'file' as const }] }
    first.api['drafts.set']('s-draft', draft)
    first.service.close()
    expect(setup(first.store).api['app.bootstrap']().drafts['s-draft']).toEqual(draft)
    expect(() => first.api['drafts.set']('s-draft', { ...draft, context: [{ path: '../x', kind: 'file' }] })).toThrow(/Invalid files/)
    first.api['drafts.set']('s-draft', { text: '', attachments: [] })
    expect(first.api['app.bootstrap']().drafts['s-draft']).toBeUndefined()
  })
})

// --- naming a new session -------------------------------------------------------------------------------

describe('naming a session after its first message', () => {
  /** A titler the test answers by hand. */
  function naming() {
    const asked: { vendor: string; text: string }[] = []
    const waiting: ((reply: string | undefined | Error) => void)[] = []
    const titler = {
      title: (vendor: string, text: string) => {
        asked.push({ vendor, text })
        return new Promise<string | undefined>((resolve, reject) => waiting.push((r) => (r instanceof Error ? reject(r) : resolve(r))))
      }
    }
    return { titler, asked, answer: (reply: string | undefined | Error, n = 0) => waiting[n]?.(reply) }
  }
  const titleOf = (api: ReturnType<typeof setup>['api'], id: string) => api['sessions.get'](id)?.summary.title

  it('lets the agent start and stream before asking for a title, then finish without waiting for it', async () => {
    const { titler, asked, answer } = naming()
    const { api, agents } = setup(new MemoryStore(), '/data', { titler, snapshots: new FakeSnapshots() })
    const { id } = api['sessions.create']({ ...develop, vendor: 'copilot' })
    const text = 'Fix the failing test'
    api['sessions.send'](id, { text, attachments: [] })
    await flush()
    expect(agents[0]?.sent).toEqual([{ text, attachments: [] }])
    agents[0]?.emit({ type: 'turn.started', turnId: 't' })
    agents[0]?.emit({ type: 'usage.updated', usage: { inputTokens: 10, outputTokens: 0 } })
    await flush()
    expect(asked).toEqual([])
    agents[0]?.emit({ type: 'thinking.delta', text: 'Checking the test' })
    await flush()
    expect(asked).toEqual([{ vendor: 'copilot', text }])
    agents[0]?.emit({ type: 'message.delta', text: 'Fixed' })
    agents[0]?.emit({ type: 'turn.completed', turnId: 't' })
    await flush()
    expect(typesOf(api, id)).toContain('turn.completed')
    expect(asked).toHaveLength(1)
    expect(titleOf(api, id)).toBe(input.title)
    answer('Fix failing test')
    await flush()
    expect(titleOf(api, id)).toBe('Fix failing test')
  })

  it('waits for the Planner but names the parent from the original message with its own vendor', async () => {
    const { titler, asked, answer } = naming()
    const { api, agents, service } = setup(new MemoryStore(), '/data', { titler })
    const chat = api['sessions.create']({ ...input, moons: { pattern: 'plan', vendor: 'copilot', model: 'auto', effort: null } })
    const childId = chat.moons!.childId
    service.personSaid(chat.id, { text: 'Plan the rollout please', attachments: [] })
    service.sendFrom(childId, 'Instructions for the Planner', 'parent')
    expect(asked).toEqual([])
    agents[0]?.emit({ type: 'tool.started', kind: 'other', id: 'tool', title: 'Look up schedule' })
    await flush()
    expect(asked).toEqual([{ vendor: 'claude', text: 'Plan the rollout please' }])
    answer('Rollout schedule')
    await flush()
    expect(titleOf(api, chat.id)).toBe('Rollout schedule')
    expect(titleOf(api, childId)).toBe('Planner')
  })

  it('puts a short title in place of the first words, tells the windows, and makes it searchable', async () => {
    const { titler, asked, answer } = naming()
    const { api, pushes, agents } = setup(new MemoryStore(), '/data', { titler })
    const { id } = api['sessions.create']({ ...input, title: 'Help me plan how we roll out the KB updates' })
    api['sessions.send'](id, { text: 'Help me plan how we roll out the KB updates to the canary hosts', attachments: [] })
    expect(asked).toEqual([])
    agents[0]?.emit({ type: 'message.delta', text: 'First, ' })
    await flush()
    expect(asked).toEqual([{ vendor: 'claude', text: 'Help me plan how we roll out the KB updates to the canary hosts' }])
    expect(titleOf(api, id)).toBe('Help me plan how we roll out the KB updates')
    answer('"Plan the KB rollout."')
    await flush()
    expect(titleOf(api, id)).toBe('Plan the KB rollout')
    expect(pushes.some((p) => p.type === 'summary' && p.session.id === id && p.session.title === 'Plan the KB rollout')).toBe(true)
    expect(api['sessions.search']('rollout').map((h) => h.sessionId)).toContain(id)
  })

  it('names a session once: not again for later messages', async () => {
    const { titler, asked, answer } = naming()
    const { api, agents } = setup(new MemoryStore(), '/data', { titler })
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'First message here', attachments: [] })
    agents[0]?.emit({ type: 'turn.completed', turnId: 'first' })
    await flush()
    answer('First title')
    await flush()
    api['sessions.send'](id, { text: 'A second message', attachments: [] })
    agents[0]?.emit({ type: 'turn.completed', turnId: 'second' })
    await flush()
    expect(asked).toHaveLength(1)
    expect(titleOf(api, id)).toBe('First title')
  })

  it('leaves a name the person chose in the meantime alone', async () => {
    const { titler, answer } = naming()
    const { api, agents } = setup(new MemoryStore(), '/data', { titler })
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Plan the rollout please', attachments: [] })
    agents[0]?.emit({ type: 'message.delta', text: 'Starting' })
    await flush()
    api['sessions.update'](id, { title: 'My own name' })
    answer('Plan the rollout')
    await flush()
    expect(titleOf(api, id)).toBe('My own name')
  })

  it('keeps the first words when the model cannot be asked, answers badly, fails, or the session is gone', async () => {
    const { titler, asked, answer } = naming()
    const { api, agents } = setup(new MemoryStore(), '/data', { titler })
    const ids = [1, 2, 3, 4].map(() => api['sessions.create'](input).id)
    for (const id of ids) api['sessions.send'](id, { text: 'Some message to name', attachments: [] })
    for (const agent of agents) agent.emit({ type: 'message.delta', text: 'Starting' })
    await flush()
    expect(asked).toHaveLength(4)
    answer(undefined, 0)
    answer('I am sorry, but I cannot help with that request because it is outside what I am able to do here.', 1)
    answer(new Error('The model is not available'), 2)
    api['sessions.remove'](ids[3] as string)
    answer('A fine title', 3)
    await flush()
    for (const id of ids.slice(0, 3)) expect(titleOf(api, id)).toBe(input.title)
    expect(titleOf(api, ids[3] as string)).toBeUndefined()
  })

  it('does not ask for short messages, or after startup failed, was stopped or the person renamed the chat', async () => {
    const { titler, asked } = naming()
    const { api, agents } = setup(new MemoryStore(), '/data', { titler })
    const quiet = api['sessions.create'](input)
    api['sessions.send'](quiet.id, { text: 'ok', attachments: [] })
    const files = api['sessions.create'](input)
    api['sessions.send'](files.id, { text: '', attachments: [] })
    const failed = api['sessions.create'](input)
    api['sessions.send'](failed.id, { text: 'First request', attachments: [] })
    agents[2]?.emit({ type: 'turn.failed', turnId: 't', error: { code: 'network', message: 'Offline', retryable: true } })
    const stopped = api['sessions.create'](input)
    api['sessions.send'](stopped.id, { text: 'Second request', attachments: [] })
    api['sessions.interrupt'](stopped.id)
    const renamed = api['sessions.create'](input)
    api['sessions.send'](renamed.id, { text: 'Third request', attachments: [] })
    api['sessions.update'](renamed.id, { title: 'Already named' })
    for (const agent of agents) agent.emit({ type: 'message.delta', text: 'Later output' })
    await flush()
    expect(asked).toEqual([])
  })

  it('works without a titler at all', () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Just a message', attachments: [] })
    expect(agents[0]?.sent).toHaveLength(1)
  })

  it('has no settings for naming chats or for programs already on the computer: both are always on', () => {
    const { api } = setup()
    const settings = api['app.bootstrap']().settings as unknown as Record<string, unknown>
    for (const gone of ['autoTitle', 'ownPrograms', 'desktopMinutes', 'desktopWholeScreen', 'browserAskSites']) expect(gone in settings, gone).toBe(false)
    expect('projectsFolder' in (settings['defaults'] as object)).toBe(false)
  })
})

describe('files a chat makes', () => {
  async function turnWith(write: (folder: string) => void, mode: 'chat' | 'develop' | 'voice' = 'chat') {
    const data = mkdtempSync(join(tmpdir(), 'celeste-files-'))
    const { api, agents, pushes } = setup(new MemoryStore(), data)
    const { id } = api['sessions.create']({ ...input, mode, ...(mode === 'develop' ? { cwd: data } : {}) })
    api['sessions.send'](id, { text: 'Make me a report', attachments: [] })
    agents[0].emit({ type: 'turn.started', turnId: 't1' })
    await flush()
    // The agent writes while it works, in the folder it was given.
    const folder = join(data, 'chats', id)
    mkdirSync(folder, { recursive: true })
    write(folder)
    agents[0].emit({ type: 'message.delta', text: 'Done.' })
    agents[0].emit({ type: 'turn.completed', turnId: 't1' })
    await flush()
    await flush()
    return { data, log: (api['sessions.get'](id)?.events ?? []).map((e) => e.event), pushes, id }
  }

  it.each(['chat', 'voice'] as const)('logs the files the agent wrote, behind the answer, so they can be offered (%s)', async (mode) => {
    const { data, log } = await turnWith((folder) => writeFileSync(join(folder, 'report.csv'), 'a,b\n'), mode)
    try {
      expect(log.map((e) => e.type)).toEqual(['user.message', 'turn.started', 'message.delta', 'turn.completed', 'files.produced'])
      expect(log.at(-1)).toEqual({ type: 'files.produced', files: [{ path: 'report.csv', size: 4, status: 'added' }], more: 0 })
    } finally {
      rmSync(data, { recursive: true, force: true })
    }
  })

  it('logs nothing when the turn wrote no file', async () => {
    const { data, log } = await turnWith(() => undefined)
    try {
      expect(log.map((e) => e.type)).not.toContain('files.produced')
    } finally {
      rmSync(data, { recursive: true, force: true })
    }
  })

  it('does not look in a Develop session, whose folder is the person’s own project', async () => {
    const { data, log } = await turnWith((folder) => writeFileSync(join(folder, 'report.csv'), 'a,b\n'), 'develop')
    try {
      expect(log.map((e) => e.type)).not.toContain('files.produced')
    } finally {
      rmSync(data, { recursive: true, force: true })
    }
  })
})

describe('workflows started from a conversation', () => {
  const started = { type: 'workflow.started' as const, runId: 'r1', workflowId: 'w1', name: 'Test the app' }
  const finished = { type: 'workflow.finished' as const, runId: 'r1', name: 'Test the app', status: 'completed' as const, output: '3 passed, 1 failed' }

  it('writes the start and the end of a run into the conversation, and pushes them like any event', async () => {
    const { service, api, pushes } = setup()
    const { id } = api['sessions.create'](input)
    service.recordWorkflow(id, started)
    service.recordWorkflow(id, finished)
    const log = (api['sessions.get'](id)?.events ?? []).map((e) => e.event)
    expect(log).toEqual([started, finished])
    expect(pushedEvents(pushes, id).map((e) => e.event.type)).toEqual(['workflow.started', 'workflow.finished'])
    // A conversation that is gone is not written to.
    service.recordWorkflow('nope', started)
  })

  it('tells the assistant how it ended with the next message, once', async () => {
    const { service, api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, { text: 'Run the tests', attachments: [] })
    service.recordWorkflow(id, started)
    service.recordWorkflow(id, finished)
    api['sessions.send'](id, { text: 'Now fix what failed', attachments: [] })
    const told = agents[0]?.sent.at(-1)?.text ?? ''
    expect(told.startsWith('Now fix what failed')).toBe(true)
    expect(told).toContain('The workflow “Test the app” that the user started from this conversation finished. Its result:')
    expect(told).toContain('3 passed, 1 failed')
    api['sessions.send'](id, { text: 'And again', attachments: [] })
    expect(agents[0]?.sent.at(-1)?.text).toBe('And again')
  })

  it('says when a run failed or was stopped, and nothing about one that is still going', async () => {
    const { service, api, agents } = setup()
    const { id } = api['sessions.create'](input)
    service.recordWorkflow(id, started)
    service.recordWorkflow(id, { ...finished, status: 'failed', output: undefined, error: '“Build” failed: Exit code 2.' })
    service.recordWorkflow(id, { ...started, runId: 'r2', name: 'Deploy' })
    service.recordWorkflow(id, { ...finished, runId: 'r2', name: 'Deploy', status: 'cancelled', output: undefined })
    service.recordWorkflow(id, { ...started, runId: 'r3', name: 'Still going' })
    api['sessions.send'](id, { text: 'What happened?', attachments: [] })
    const told = agents[0]?.sent.at(-1)?.text ?? ''
    expect(told).toContain('“Test the app” that the user started from this conversation failed: “Build” failed: Exit code 2.')
    expect(told).toContain('“Deploy” that the user started from this conversation was stopped before it finished')
    expect(told).not.toContain('Still going')
  })

  it('works in the project of a Develop session and in the private folder of a chat', () => {
    const data = mkdtempSync(join(tmpdir(), 'celeste-svc-wf-'))
    try {
      const { service, api } = setup(new MemoryStore(), data)
      const chat = api['sessions.create'](input)
      const dev = api['sessions.create']({ ...input, mode: 'develop', cwd: data })
      expect(service.workFolder(chat.id)).toBe(join(data, 'chats', chat.id))
      expect(existsSync(join(data, 'chats', chat.id))).toBe(true)
      expect(service.workFolder(dev.id)).toBe(data)
    } finally {
      rmSync(data, { recursive: true, force: true })
    }
  })
})

describe('separate copies of a project', () => {
  it('tells the window which sessions work in a copy Celeste made, and only those', () => {
    const { api } = setup(new MemoryStore(), '/data')
    const copy = api['sessions.create']({ ...input, mode: 'develop', cwd: '/data/worktrees/shop-web-1a2b3c4d', branch: 'celeste/fix-1a2b3c4d' })
    const own = api['sessions.create']({ ...input, mode: 'develop', cwd: '/work/shop-web', branch: 'main' })
    const lookalike = api['sessions.create']({ ...input, mode: 'develop', cwd: '/data/worktrees-elsewhere/x' })
    const chat = api['sessions.create'](input)
    expect(copy.worktree).toBe(true)
    expect(own.worktree).toBeUndefined()
    expect(lookalike.worktree).toBeUndefined()
    expect(chat.worktree).toBeUndefined()
    const boot = api['app.bootstrap']().sessions
    expect(boot.find((s) => s.id === copy.id)?.worktree).toBe(true)
    expect(api['sessions.get'](copy.id)?.summary.worktree).toBe(true)
    expect(boot.find((s) => s.id === own.id)?.worktree).toBeUndefined()
  })
})

describe('what an attachment is stored as', () => {
  it('keeps the extension of documents, data, media and archives, in any case, so tools and viewers can tell what they are', async () => {
    const { attachmentExtension } = await import('./service')
    const cases: [string, string, string][] = [
      ['report.DOCX', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
      ['book.xlsx', 'application/octet-stream', 'xlsx'],
      ['deck.pptx', '', 'pptx'],
      ['מיקחק.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
      ['notes.md', 'text/markdown', 'md'],
      ['a.tar.gz', 'application/gzip', 'gz'],
      ['clip.mp4', 'video/mp4', 'mp4'],
      ['analysis.ipynb', 'application/json', 'ipynb'],
      ['scan.pdf', 'application/pdf', 'pdf']
    ]
    for (const [name, mime, ext] of cases) expect(attachmentExtension(name, mime), name).toBe(ext)
  })

  it('stores anything that could run when it is opened with no extension of its own, whatever its name or type says', async () => {
    const { attachmentExtension } = await import('./service')
    for (const name of ['setup.exe', 'run.bat', 'run.cmd', 'x.ps1', 'x.vbs', 'x.js', 'x.py', 'x.sh', 'x.msi', 'x.lnk', 'x.jar', 'x.scr', 'x.hta', 'x.reg', 'x.dll', 'a.exe.txt.exe', 'noextension', '.hidden']) {
      expect(attachmentExtension(name, 'application/octet-stream'), name).toBe('bin')
    }
    // A type that is known and harmless still decides, when the name's own extension is not a kept one.
    expect(attachmentExtension('picture', 'image/png')).toBe('png')
    expect(attachmentExtension('x.exe', 'image/png')).toBe('png')
  })

  it('never gives an extension longer than the file address allows', async () => {
    const { attachmentExtension } = await import('./service')
    for (const name of ['a.markdown', 'a.abcdefgh', 'a.docx']) expect(attachmentExtension(name, '')).toMatch(/^[a-z0-9]{1,5}$/)
  })
})

describe('the prompt queue', () => {
  const msg = (text: string): UserInput => ({ text, attachments: [] })
  const done = { type: 'turn.completed', turnId: 't' } as const
  const stopped = { type: 'turn.interrupted', turnId: 't' } as const
  const queueOf = (api: ReturnType<typeof setup>['api'], id: string): QueueState =>
    (api['sessions.get'](id)?.events ?? []).reduce((q, e) => foldQueue(q, e.event), EMPTY_QUEUE)
  const heard = (a: FakeAgent | undefined) => a?.sent.map((m) => m.text)

  it('sends straight away when nothing is running, even in queue mode', () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('hello'), 'queue')
    expect(heard(agents[0])).toEqual(['hello'])
    expect(queueOf(api, id).items).toEqual([])
  })

  describe('steering', () => {
    it('goes into the running turn: logged at once, handed to the agent as a steer, not queued and not a second send', () => {
      const { api, agents } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('write the plan'))
      api['sessions.send'](id, msg('use tabs'), 'steer')
      expect(heard(agents[0])).toEqual(['write the plan'])
      expect(agents[0]?.steered.map((m) => m.text)).toEqual(['use tabs'])
      expect(queueOf(api, id).items).toEqual([])
      expect(typesOf(api, id).filter((t) => t === 'user.message')).toHaveLength(2)
      expect(typesOf(api, id)).not.toContain('queue.added')
    })

    it('a note about the task goes along to the agent, also when the turn has to be stopped for it, and the chat does not show it', async () => {
      const { api, agents, service } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('first'))
      service.tellTask(id, 'the blue one', '[They talked about bikes.]', 'steer')
      expect(agents[0]?.steered.map((m) => m.text)).toEqual(['the blue one\n\n[They talked about bikes.]'])
      service.tellTask(id, 'or the red one', '[And about cars.]', 'stop')
      agents[0]?.emit(stopped)
      await flush()
      expect(heard(agents[0])).toEqual(['first', 'or the red one\n\n[And about cars.]'])
      expect((api['sessions.get'](id)?.events ?? []).flatMap((e) => (e.event.type === 'user.message' ? [e.event.text] : []))).toEqual(['first', 'the blue one', 'or the red one'])
      // Told once.
      agents[0]?.emit(done)
      await flush()
      api['sessions.send'](id, msg('thanks'))
      expect(heard(agents[0])?.at(-1)).toBe('thanks')
    })

    it('is an ordinary send when nothing is running', () => {
      const { api, agents } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('hello'), 'steer')
      expect(heard(agents[0])).toEqual(['hello'])
      expect(agents[0]?.steered).toEqual([])
    })

    it('waits its turn where the assistant cannot take a message into a turn', async () => {
      const { api, agents } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('first'))
      ;(agents[0] as { steer?: unknown }).steer = undefined
      api['sessions.send'](id, msg('use tabs'), 'steer')
      expect(queueOf(api, id).items.map((m) => m.text)).toEqual(['use tabs'])
      agents[0]?.emit(done)
      await flush()
      expect(heard(agents[0])).toEqual(['first', 'use tabs'])
    })

    it('is not taken for the answer while a card waits for the person: the turn is stopped and the message goes at once', async () => {
      const { api, agents, service } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('first'))
      void service.requestApproval(id, { kind: 'other', title: 'Use the screen' })
      api['sessions.send'](id, msg('use tabs'), 'steer')
      expect(agents[0]?.steered).toEqual([])
      expect(agents[0]?.interrupted).toBe(1)
      agents[0]?.emit(stopped)
      await flush()
      expect(heard(agents[0])).toEqual(['first', 'use tabs'])
      expect(queueOf(api, id)).toEqual({ items: [], paused: false })
    })

    it('does not stop the turn or pause the queue, and a queued message still goes when the turn ends', async () => {
      const { api, agents } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('first'))
      api['sessions.send'](id, msg('later'), 'queue')
      api['sessions.send'](id, msg('use tabs'), 'steer')
      expect(agents[0]?.interrupted).toBe(0)
      agents[0]?.emit(done)
      await flush()
      expect(heard(agents[0])).toEqual(['first', 'later'])
      expect(queueOf(api, id)).toEqual({ items: [], paused: false })
    })

    it('still refuses a mode it does not know', () => {
      const { api } = setup()
      const { id } = api['sessions.create'](input)
      expect(() => api['sessions.send'](id, msg('x'), 'push' as never)).toThrow('Invalid send mode')
    })
  })

  it('keeps messages typed during a turn and sends them in order as the turns end', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    for (const t of ['one', 'two', 'three']) api['sessions.send'](id, msg(t), 'queue')
    expect(heard(agents[0])).toEqual(['one'])
    expect(queueOf(api, id).items.map((m) => m.text)).toEqual(['two', 'three'])

    agents[0].emit(done)
    await flush()
    expect(heard(agents[0])).toEqual(['one', 'two'])
    agents[0].emit(done)
    await flush()
    expect(heard(agents[0])).toEqual(['one', 'two', 'three'])
    expect(queueOf(api, id).items).toEqual([])
    const types = typesOf(api, id)
    expect(types.indexOf('queue.sent')).toBeLessThan(types.lastIndexOf('user.message'))
  })

  it('still sends at once, without a mode, whatever is running', () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('one'))
    api['sessions.send'](id, msg('two'))
    expect(heard(agents[0])).toEqual(['one', 'two'])
  })

  describe('a message typed while the assistant waits for an answer', () => {
    const ask: AgentEvent = { type: 'ask_user.requested', requestId: 'q1', questions: [{ header: 'Scope', question: 'Which scope?', options: [{ label: 'Staging' }], multiSelect: false }] }

    it('lets go of the question and goes at once, in the usual queue mode too, instead of waiting behind a turn that cannot finish', async () => {
      const { api, agents } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('deploy it'))
      agents[0]?.emit(ask)
      await flush()
      api['sessions.send'](id, msg('never mind, just build it'), 'queue')
      expect(agents[0]?.interrupted).toBe(1)
      agents[0]?.emit(stopped)
      await flush()
      expect(heard(agents[0])).toEqual(['deploy it', 'never mind, just build it'])
      expect(queueOf(api, id)).toEqual({ items: [], paused: false })
    })

    it('does the same for a message sent with no mode', async () => {
      const { api, agents } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('deploy it'))
      agents[0]?.emit(ask)
      await flush()
      api['sessions.send'](id, msg('build it instead'))
      expect(agents[0]?.interrupted).toBe(1)
      agents[0]?.emit(stopped)
      await flush()
      expect(heard(agents[0])).toEqual(['deploy it', 'build it instead'])
    })

    it('queues normally again afterwards: a question that was let go of is not still waiting', async () => {
      const { api, agents } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('deploy it'))
      agents[0]?.emit(ask)
      await flush()
      api['sessions.send'](id, msg('never mind'), 'queue')
      agents[0]?.emit(stopped)
      await flush()
      expect(heard(agents[0])).toEqual(['deploy it', 'never mind'])
      // The new turn is working and nothing waits for the person: a message typed now waits its turn.
      api['sessions.send'](id, msg('and then this'), 'queue')
      expect(agents[0]?.interrupted).toBe(1)
      expect(queueOf(api, id).items.map((m) => m.text)).toEqual(['and then this'])
    })

    it('still queues behind a turn that is working and waits for nobody', () => {
      const { api, agents } = setup()
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('first'))
      api['sessions.send'](id, msg('later'), 'queue')
      expect(agents[0]?.interrupted).toBe(0)
      expect(queueOf(api, id).items.map((m) => m.text)).toEqual(['later'])
    })
  })

  it('holds the queue when the turn is stopped, until it is resumed', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('one'), 'queue')
    api['sessions.send'](id, msg('two'), 'queue')
    api['sessions.interrupt'](id)
    agents[0].emit(stopped)
    await flush()
    expect(heard(agents[0])).toEqual(['one'])
    expect(queueOf(api, id)).toMatchObject({ paused: true, items: [{ text: 'two' }] })

    api['sessions.queue'](id, { type: 'resume' })
    expect(heard(agents[0])).toEqual(['one', 'two'])
    expect(queueOf(api, id)).toEqual({ items: [], paused: false })
  })

  it('holds the queue when a turn fails', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('one'), 'queue')
    api['sessions.send'](id, msg('two'), 'queue')
    agents[0].emit({ type: 'turn.failed', turnId: 't', error: { code: 'unknown', message: 'broke', retryable: false } } as AgentEvent)
    await flush()
    expect(queueOf(api, id).paused).toBe(true)
    expect(agents[0].sent).toHaveLength(1)
  })

  describe('a vendor at its limit', () => {
    const limited = { type: 'turn.failed', turnId: 't', error: { code: 'rate_limit', message: 'Too many requests', retryable: true } } as AgentEvent
    const HOUR = 3_600_000
    // The service's clock starts at 1,000,000 and moves a little at each look, so a reset "in two hours" is that far from now.
    const AT = 1_000_000
    const reset = (hours: number) => ({ resetsAt: AT + hours * HOUR, window: '5-hour session' })
    const eventsOf = (api: ReturnType<typeof setup>['api'], id: string) => (api['sessions.get'](id)?.events ?? []).map((e) => e.event)
    const limitsOf = (api: ReturnType<typeof setup>['api'], id: string) => eventsOf(api, id).filter((e) => e.type === 'limit.hit')

    async function ran(found: Awaited<ReturnType<NonNullable<ConstructorParameters<typeof SessionService>[0]['limit']>>> | 'hang' | 'throw', waiting = ['two']) {
      const limit = vi.fn(async () => {
        if (found === 'throw') throw new Error('no usage')
        if (found === 'hang') return new Promise<never>(() => undefined)
        return found
      })
      const s = setup(new MemoryStore(), '/data', { limit })
      const { id } = s.api['sessions.create'](input)
      s.api['sessions.send'](id, msg('one'), 'queue')
      for (const t of waiting) s.api['sessions.send'](id, msg(t), 'queue')
      s.agents[0]?.emit(limited)
      await flush()
      return { ...s, id, limit }
    }

    it('says so in the chat, with when it comes back and which allowance ran out', async () => {
      const { api, id, limit } = await ran(reset(2))
      expect(limit).toHaveBeenCalledWith('claude')
      expect(limitsOf(api, id)).toEqual([{ type: 'limit.hit', vendor: 'claude', resetsAt: AT + 2 * HOUR, window: '5-hour session' }])
    })

    it('holds the queue until the reset and sends it by itself then', async () => {
      const { api, agents, id } = await ran(reset(2))
      expect(queueOf(api, id)).toMatchObject({ paused: true, waitUntil: AT + 2 * HOUR, items: [{ text: 'two' }] })
      expect(heard(agents[0])).toEqual(['one'])
      await vi.advanceTimersByTimeAsync(2 * HOUR - 60_000)
      expect(heard(agents[0])).toEqual(['one'])
      await vi.advanceTimersByTimeAsync(2 * 60_000 + 5000)
      expect(heard(agents[0])).toEqual(['one', 'two'])
      expect(queueOf(api, id)).toEqual({ items: [], paused: false })
    })

    it('does not send twice when the person sends the held messages before the reset', async () => {
      const { api, agents, id } = await ran(reset(2), ['two', 'three'])
      api['sessions.queue'](id, { type: 'resume' })
      expect(heard(agents[0])).toEqual(['one', 'two'])
      await vi.advanceTimersByTimeAsync(3 * HOUR)
      expect(heard(agents[0])).toEqual(['one', 'two'])
      expect(queueOf(api, id).items.map((m) => m.text)).toEqual(['three'])
    })

    it('does not send what the person cleared, or when something else is running by then', async () => {
      const cleared = await ran(reset(2))
      cleared.api['sessions.queue'](cleared.id, { type: 'clear' })
      await vi.advanceTimersByTimeAsync(3 * HOUR)
      expect(heard(cleared.agents[0])).toEqual(['one'])
      const busy = await ran(reset(2))
      busy.api['sessions.send'](busy.id, msg('typed meanwhile'))
      await vi.advanceTimersByTimeAsync(3 * HOUR)
      expect(heard(busy.agents[0])).toEqual(['one', 'typed meanwhile'])
      expect(queueOf(busy.api, busy.id).items.map((m) => m.text)).toEqual(['two'])
    })

    it('says so but does not wait when it comes back later than six hours from now: the queue stays paused', async () => {
      const { api, agents, id } = await ran(reset(30))
      expect(limitsOf(api, id)).toHaveLength(1)
      expect(queueOf(api, id)).toMatchObject({ paused: true, items: [{ text: 'two' }] })
      expect(queueOf(api, id).waitUntil).toBeUndefined()
      await vi.advanceTimersByTimeAsync(40 * HOUR)
      expect(heard(agents[0])).toEqual(['one'])
    })

    it('says so without a time when the vendor cannot tell, and the queue stays paused', async () => {
      const { api, agents, id } = await ran(null)
      expect(limitsOf(api, id)).toEqual([{ type: 'limit.hit', vendor: 'claude' }])
      expect(queueOf(api, id).paused).toBe(true)
      await vi.advanceTimersByTimeAsync(10 * HOUR)
      expect(heard(agents[0])).toEqual(['one'])
    })

    it('says so even when the reading fails, or takes too long', async () => {
      const failed = await ran('throw')
      expect(limitsOf(failed.api, failed.id)).toEqual([{ type: 'limit.hit', vendor: 'claude' }])
      const slow = await ran('hang')
      expect(limitsOf(slow.api, slow.id)).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(8100)
      expect(limitsOf(slow.api, slow.id)).toEqual([{ type: 'limit.hit', vendor: 'claude' }])
    })

    it('says so with no queue too, and writes nothing about the queue', async () => {
      const { api, id } = await ran(reset(2), [])
      expect(limitsOf(api, id)).toHaveLength(1)
      expect(eventsOf(api, id).some((e) => e.type === 'queue.waiting')).toBe(false)
    })

    it('does not write a limit for a failure that is not one', async () => {
      const limit = vi.fn(async () => reset(2))
      const { api, agents } = setup(new MemoryStore(), '/data', { limit })
      const { id } = api['sessions.create'](input)
      api['sessions.send'](id, msg('one'), 'queue')
      agents[0]?.emit({ type: 'turn.failed', turnId: 't', error: { code: 'network', message: 'offline', retryable: true } } as AgentEvent)
      await flush()
      expect(limit).not.toHaveBeenCalled()
      expect(limitsOf(api, id)).toHaveLength(0)
    })

    it('writes one limit for a message sent into it that fails the same way a moment later', async () => {
      const { api, agents, id } = await ran(reset(2), [])
      api['sessions.send'](id, msg('try again'))
      agents[0]?.emit(limited)
      await flush()
      expect(limitsOf(api, id)).toHaveLength(1)
    })
  })

  it('stops the turn and sends the message as soon as it has stopped, with "stop"', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('one'), 'queue')
    api['sessions.send'](id, msg('urgent'), 'stop')
    expect(agents[0].interrupted).toBe(1)
    expect(heard(agents[0])).toEqual(['one'])
    agents[0].emit(stopped)
    await flush()
    expect(heard(agents[0])).toEqual(['one', 'urgent'])
    expect(queueOf(api, id)).toEqual({ items: [], paused: false })
  })

  it('"send now" on a waiting message sends that one first and leaves the rest waiting', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    for (const t of ['one', 'two', 'three']) api['sessions.send'](id, msg(t), 'queue')
    api['sessions.queue'](id, { type: 'now', queueId: queueOf(api, id).items[1].id })
    agents[0].emit(stopped)
    await flush()
    expect(heard(agents[0])).toEqual(['one', 'three'])
    expect(queueOf(api, id)).toMatchObject({ paused: false, items: [{ text: 'two' }] })
    agents[0].emit(done)
    await flush()
    expect(heard(agents[0])).toEqual(['one', 'three', 'two'])
  })

  it('"send now" on a held queue sends only that message', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    for (const t of ['one', 'two', 'three']) api['sessions.send'](id, msg(t), 'queue')
    agents[0].emit(stopped)
    await flush()
    api['sessions.queue'](id, { type: 'now', queueId: queueOf(api, id).items[1].id })
    expect(heard(agents[0])).toEqual(['one', 'three'])
    expect(queueOf(api, id).items.map((m) => m.text)).toEqual(['two'])
  })

  it('edits, removes and clears waiting messages', () => {
    const { api } = setup()
    const { id } = api['sessions.create'](input)
    for (const t of ['one', 'a', 'b', 'c']) api['sessions.send'](id, msg(t), 'queue')
    const [a, b] = queueOf(api, id).items
    api['sessions.queue'](id, { type: 'edit', queueId: a.id, text: 'a, changed' })
    api['sessions.queue'](id, { type: 'remove', queueId: b.id })
    expect(queueOf(api, id).items.map((m) => m.text)).toEqual(['a, changed', 'c'])
    expect(() => api['sessions.queue'](id, { type: 'edit', queueId: a.id, text: '  ' })).toThrow()
    api['sessions.queue'](id, { type: 'clear' })
    expect(queueOf(api, id).items).toEqual([])
  })

  it('refuses an unknown mode or action, and too many waiting messages', () => {
    const { api } = setup()
    const { id } = api['sessions.create'](input)
    expect(() => api['sessions.send'](id, msg('x'), 'later' as never)).toThrow('Invalid send mode')
    expect(() => api['sessions.queue'](id, { type: 'explode' } as never)).toThrow('Invalid queue action')
    api['sessions.send'](id, msg('running'), 'queue')
    for (let i = 0; i < MAX_QUEUED; i++) api['sessions.send'](id, msg(`m${i}`), 'queue')
    expect(() => api['sessions.send'](id, msg('one too many'), 'queue')).toThrow('Too many messages')
  })

  it('sends a queued message with the model it was typed with', async () => {
    const { api, agents } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('one'), 'queue')
    api['sessions.send'](id, msg('two'), 'queue')
    api['sessions.update'](id, { model: 'claude-opus' })
    expect(queueOf(api, id).items[0].model).toBe('copilot-auto')
    agents[0].emit(done)
    await flush()
    expect(api['sessions.get'](id)?.summary.model).toBe('copilot-auto')
  })

  it('holds the queue after a restart: nothing is sent by itself, and it can be sent after', async () => {
    const store = new MemoryStore()
    const first = setup(store)
    const { id } = first.api['sessions.create'](input)
    first.api['sessions.send'](id, msg('one'), 'queue')
    first.api['sessions.send'](id, msg('two'), 'queue')
    first.service.close()

    const second = setup(store)
    await flush()
    expect(second.agents).toHaveLength(0)
    expect(queueOf(second.api, id)).toMatchObject({ paused: true, items: [{ text: 'two' }] })
    second.api['sessions.queue'](id, { type: 'resume' })
    expect(heard(second.agents[0])).toEqual(['two'])
    expect(queueOf(second.api, id).items).toEqual([])
  })

  it('tells the windows about each change to the queue', () => {
    const { api, pushes } = setup()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('one'), 'queue')
    api['sessions.send'](id, msg('two'), 'queue')
    expect(pushedEvents(pushes, id).map((e) => e.event.type)).toContain('queue.added')
  })
})

describe('the places where a chat with two moons is asked about (docs/plans/TWO_MOONS_PLAN.md)', () => {
  const msg = (text: string): UserInput => ({ text, attachments: [] })
  const done = { type: 'turn.completed', turnId: 't' } as const
  const heard = (a: FakeAgent | undefined) => a?.sent.map((m) => m.text)
  const withMoons = (over: Partial<{ takes: (id: string, input: UserInput) => boolean; lineFor: (id: string) => string; penDone: (id: string) => boolean }> = {}, stopped?: (id: string) => void) => {
    const hooks = { takes: vi.fn(over.takes ?? ((_id: string, _input: UserInput) => false)), lineFor: vi.fn(over.lineFor ?? ((_id: string) => '')), penDone: vi.fn(over.penDone ?? ((_id: string) => false)), notSent: vi.fn((_id: string) => undefined) }
    const world = setup(new MemoryStore(), '/data', { moons: hooks, onSessionStopped: (id) => stopped?.(id) })
    return { ...world, hooks }
  }
  const two = { ...input, moons: { pattern: 'build' as const, vendor: 'claude' as const, model: 'claude-sonnet', effort: null } }

  it('asks the engine before a message goes to the agent, and hands it over as it is when the engine does not take it', () => {
    const { api, agents, hooks } = withMoons()
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('hello'))
    expect(hooks.takes).toHaveBeenCalledWith(id, { text: 'hello', attachments: [] })
    expect(heard(agents[0])).toEqual(['hello'])
  })

  it('does not hand the message to the agent when the engine took it, and does not log it either (the engine does)', () => {
    const { api, agents, hooks } = withMoons({ takes: () => true })
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('hello'))
    expect(hooks.takes).toHaveBeenCalledTimes(1)
    expect(agents).toHaveLength(0)
    expect(typesOf(api, id)).not.toContain('user.message')
  })

  it('adds what the engine says the pen is to be told, to what the agent hears and not to what the chat shows', () => {
    const { api, agents } = withMoons({ lineFor: () => '[Celeste: you are the Builder.]' })
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('hello'))
    expect(heard(agents[0])).toEqual(['hello\n\n[Celeste: you are the Builder.]'])
    expect((api['sessions.get'](id)?.events ?? []).find((e) => e.event.type === 'user.message')?.event).toMatchObject({ text: 'hello' })
  })

  it('asks the engine about a waiting message too, when it is sent from the queue', async () => {
    const taken: string[] = []
    const { api, agents } = withMoons({ takes: (_id, i) => (taken.push(i.text), i.text === 'second') })
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('first'))
    api['sessions.send'](id, msg('second'), 'queue')
    agents[0]?.emit(done)
    await flush()
    expect(taken).toEqual(['first', 'second'])
    expect(heard(agents[0])).toEqual(['first'])
    expect(typesOf(api, id)).toContain('queue.sent')
  })

  it('does not send what waits when the engine says the run goes on after the pen’s turn, and sends it when it does not', async () => {
    const goOn = { value: true }
    const { api, agents, hooks } = withMoons({ penDone: () => goOn.value })
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('first'))
    api['sessions.send'](id, msg('second'), 'queue')
    agents[0]?.emit(done)
    await flush()
    expect(hooks.penDone).toHaveBeenCalledWith(id)
    expect(heard(agents[0])).toEqual(['first'])
    // A turn that was stopped is not asked about, and the queue is held as ever.
    api['sessions.send'](id, msg('third'))
    agents[0]?.emit({ type: 'turn.started', turnId: 't2' })
    agents[0]?.emit({ type: 'turn.interrupted', turnId: 't2' })
    await flush()
    expect(hooks.penDone).toHaveBeenCalledTimes(1)
    goOn.value = false
    api['sessions.queue'](id, { type: 'resume' })
    expect(heard(agents[0])).toEqual(['first', 'third', 'second'])
  })

  it('lets the engine tell the pen something as a message from Celeste, and refuses while the pen runs a turn', () => {
    const { api, agents, service } = withMoons()
    const { id } = api['sessions.create'](input)
    service.tellPen(id, 'The Reviewer found two things.')
    expect(heard(agents[0])).toEqual(['The Reviewer found two things.'])
    expect((api['sessions.get'](id)?.events ?? []).find((e) => e.event.type === 'user.message')?.event).toMatchObject({ from: 'moon', text: 'The Reviewer found two things.' })
    expect(() => service.tellPen(id, 'Again')).toThrow('The pen is still working.')
  })

  it('logs the person’s words for the engine with no agent, and keeps the files that came with them', () => {
    const { api, agents, service, store } = withMoons()
    const { id } = api['sessions.create'](input)
    const file = api['attachments.save']({ name: 'a.txt', mime: 'text/plain', data: new TextEncoder().encode('hi').buffer as ArrayBuffer })
    service.personSaid(id, { text: 'Look at this', attachments: [file] })
    expect(agents).toHaveLength(0)
    expect((api['sessions.get'](id)?.events ?? []).find((e) => e.event.type === 'user.message')?.event).toMatchObject({ text: 'Look at this', attachments: [{ id: file.id }] })
    expect(store.attachment(file.id)?.sessionId).toBe(id)
    expect(typesOf(api, id)).not.toContain('turn.started')
  })

  it('writes the engine’s events, and its first and last decide whether the chat is at work', () => {
    const { api, service } = withMoons()
    const { id } = api['sessions.create'](input)
    service.recordMoons(id, { type: 'moons.turn', seat: 1, step: 'review' })
    expect(api['sessions.get'](id)?.summary.status).toBe('working')
    service.recordMoons(id, { type: 'moons.ended', why: 'agreed' })
    expect(api['sessions.get'](id)?.summary.status).toBe('idle')
    service.recordMoons('s-gone', { type: 'moons.ended', why: 'agreed' })
    expect(typesOf(api, id)).toEqual(['moons.turn', 'moons.ended'])
  })

  it('counts a chat with two moons as busy while it is at work, and any other chat only while its agent runs', () => {
    const { api, service } = withMoons()
    const plain = api['sessions.create'](input)
    const pair = api['sessions.create'](two)
    expect(service.isBusy(pair.id)).toBe(false)
    service.recordMoons(plain.id, { type: 'moons.turn', seat: 1, step: 'review' })
    service.recordMoons(pair.id, { type: 'moons.turn', seat: 1, step: 'review' })
    expect(api['sessions.get'](plain.id)?.summary.status).toBe('working')
    expect(service.isBusy(plain.id)).toBe(false)
    expect(service.isBusy(pair.id)).toBe(true)
    service.recordMoons(pair.id, { type: 'moons.ended', why: 'agreed' })
    expect(service.isBusy(pair.id)).toBe(false)
  })

  it('makes steering wait its turn while the other moon works and the pen’s own agent does not, and still steers a turn that runs', async () => {
    const { api, agents, service } = withMoons()
    const pair = api['sessions.create'](two)
    api['sessions.send'](pair.id, msg('go'))
    api['sessions.send'](pair.id, msg('use tabs'), 'steer')
    expect(agents[0]?.steered.map((m) => m.text)).toEqual(['use tabs'])
    agents[0]?.emit(done)
    await flush()
    service.recordMoons(pair.id, { type: 'moons.turn', seat: 1, step: 'review' })
    api['sessions.send'](pair.id, msg('and spaces'), 'steer')
    expect(agents[0]?.steered).toHaveLength(1)
    expect(typesOf(api, pair.id)).toContain('queue.added')
  })

  it('stops the run and sends a message now, when the other moon works and the pen’s agent does not', async () => {
    const stops: string[] = []
    const { api, agents, service } = withMoons({}, (id) => stops.push(id))
    const pair = api['sessions.create'](two)
    api['sessions.send'](pair.id, msg('go'))
    agents[0]?.emit(done)
    await flush()
    service.recordMoons(pair.id, { type: 'moons.turn', seat: 1, step: 'review' })
    api['sessions.send'](pair.id, msg('never mind'), 'stop')
    expect(stops).toEqual([pair.id])
    expect(heard(agents[0])).toEqual(['go', 'never mind'])
  })

  it('sends it at once even when the pen has never run at all', () => {
    const stops: string[] = []
    const { api, agents, service } = withMoons({}, (id) => stops.push(id))
    const pair = api['sessions.create'](two)
    service.recordMoons(pair.id, { type: 'moons.turn', seat: 0, step: 'plan' })
    api['sessions.send'](pair.id, msg('never mind'), 'stop')
    expect(stops).toEqual([pair.id])
    expect(heard(agents[0])).toEqual(['never mind'])
  })

  it('stops and sends a plain chat’s message as it always did', async () => {
    const stops: string[] = []
    const { api, agents } = withMoons({}, (id) => stops.push(id))
    const { id } = api['sessions.create'](input)
    api['sessions.send'](id, msg('first'))
    api['sessions.send'](id, msg('second'), 'stop')
    expect(agents[0]?.interrupted).toBe(1)
    expect(heard(agents[0])).toEqual(['first'])
    agents[0]?.emit({ type: 'turn.interrupted', turnId: 't' })
    await flush()
    expect(heard(agents[0])).toEqual(['first', 'second'])
  })

  it('goes on with the queue when the engine asks, holds it when told to, and does nothing when it is held already or empty', async () => {
    const { api, agents, service } = withMoons()
    const { id } = api['sessions.create'](input)
    service.continueQueue(id)
    api['sessions.send'](id, msg('first'))
    api['sessions.send'](id, msg('second'), 'queue')
    service.continueQueue(id, true)
    expect(typesOf(api, id).filter((t) => t === 'queue.paused')).toHaveLength(1)
    service.continueQueue(id, true)
    service.continueQueue(id)
    expect(typesOf(api, id).filter((t) => t === 'queue.paused')).toHaveLength(1)
    expect(heard(agents[0])).toEqual(['first'])
    agents[0]?.emit(done)
    await flush()
    api['sessions.queue'](id, { type: 'resume' })
    expect(heard(agents[0])).toEqual(['first', 'second'])
  })

  it('writes a turn.abandoned for a chat with two moons that was waiting for a plan, and not for any other chat that waited', () => {
    const store = new MemoryStore()
    const first = setup(store)
    const plain = first.api['sessions.create'](input)
    const pair = first.api['sessions.create'](two)
    first.api['sessions.send'](plain.id, msg('go'))
    void first.service.requestApproval(plain.id, { kind: 'other', title: 'Use the screen' })
    void first.service.requestApproval(pair.id, { kind: 'other', title: 'Build it this way' })
    expect(first.api['sessions.get'](plain.id)?.summary.status).toBe('waiting')
    expect(first.api['sessions.get'](pair.id)?.summary.status).toBe('waiting')
    first.service.close()
    const second = setup(store)
    expect(second.api['sessions.get'](pair.id)?.summary.status).toBe('idle')
    expect(second.api['sessions.get'](plain.id)?.summary.status).toBe('waiting')
  })

  it('refuses a pattern that is not one of the four, and stores nothing', () => {
    const { api, store } = withMoons()
    expect(() => api['sessions.create']({ ...input, moons: { pattern: 'nope' as 'build', vendor: 'claude', model: 'm', effort: null } })).toThrow('Invalid pattern')
    expect(store.listSessions()).toEqual([])
  })
})

describe('a big task from the voice screen', () => {
  it('is a session of its own kind, that is found and opened like any other, and has no project', async () => {
    const { api, agents, contexts } = setup()
    const s = api['sessions.create']({ ...input, mode: 'voice', title: 'Tidy my downloads' })
    expect(s.mode).toBe('voice')
    api['sessions.send'](s.id, { text: 'Tidy my downloads', attachments: [] })
    await flush()
    expect(agents).toHaveLength(1)
    expect(contexts[0]?.mode).toBe('voice')
    expect(api['app.bootstrap']().sessions.map((x) => x.mode)).toEqual(['voice'])
    expect(api['sessions.search']('downloads')).toEqual([expect.objectContaining({ sessionId: s.id, mode: 'voice' })])
    expect(() => api['sessions.create']({ ...input, mode: 'other' as never })).toThrow()
  })

  it('its assistant gets ready in a chat that is nowhere to be seen, until something is asked for', async () => {
    const { api, agents, service, pushes, store } = setup()
    const before = pushes.length
    const id = service.reserve({ ...input, mode: 'voice', title: 'Voice' })
    await flush()
    expect(agents.map((a) => [a.prepared, a.sent.length])).toEqual([[1, 0]])
    expect([api['app.bootstrap']().sessions, api['sessions.get'](id), api['sessions.search']('Voice'), pushes.slice(before)]).toEqual([[], null, [], []])
    expect(service.show(id, 'Tidy my downloads')).toBe(true)
    expect(api['app.bootstrap']().sessions).toMatchObject([{ id, title: 'Tidy my downloads', mode: 'voice' }])
    expect(api['sessions.search']('downloads')).toHaveLength(1)
    expect(pushes.slice(before)).toMatchObject([{ type: 'summary', session: { id } }])
    service.beginTask(id, 'Tidy my downloads', '[How]')
    await flush()
    // The assistant that got ready is the one that does it.
    expect(agents).toHaveLength(1)
    expect(agents[0]?.sent).toHaveLength(1)
    // It is a chat like any other now, so it is not thrown away with what was not needed.
    service.release(id)
    vi.advanceTimersByTime(10_000)
    expect(store.getSession(id)?.deletedAt).toBeNull()
    expect(agents[0]?.closed).toBe(false)
  })

  it('and it goes without a trace when nothing was asked for: at the end, with everything else, or at the next start', async () => {
    const { api, agents, service, pushes, store } = setup()
    const before = pushes.length
    const one = service.reserve({ ...input, mode: 'voice' })
    service.release(one)
    expect(agents[0]?.closed).toBe(true)
    vi.advanceTimersByTime(10_000)
    expect(store.getSession(one)).toBeUndefined()
    expect(pushes.slice(before)).toEqual([])
    const two = service.reserve({ ...input, mode: 'voice' })
    api['sessions.removeAll']()
    expect(agents[1]?.closed).toBe(true)
    expect(service.show(two, 'Tidy')).toBe(false)
    const three = service.reserve({ ...input, mode: 'voice' })
    service.close()
    setup(store)
    expect(store.getSession(three)).toBeUndefined()
  })

  it('the assistant of a chat that is there gets ready too, but not while it works', async () => {
    const { api, agents, service } = setup()
    const s = api['sessions.create'](input)
    service.prepare(s.id)
    expect(agents[0]?.prepared).toBe(1)
    service.beginTask(s.id, 'Tidy my downloads', '')
    await flush()
    service.prepare(s.id)
    expect(agents).toHaveLength(1)
    expect(agents[0]?.prepared).toBe(1)
  })

  it('goes to the chat’s assistant with what it is told besides, and the chat shows only the person’s words', async () => {
    const { api, agents, service } = setup()
    const s = api['sessions.create'](input)
    expect(service.refusesTask(s.id)).toBeNull()
    service.beginTask(s.id, 'Tidy my downloads', '[How to go about it]')
    await flush()
    const sent = JSON.stringify(agents[0]?.sent)
    expect(sent).toContain('Tidy my downloads')
    expect(sent).toContain('[How to go about it]')
    const log = JSON.stringify(api['sessions.get'](s.id)?.events)
    expect(log).toContain('Tidy my downloads')
    expect(log).not.toContain('How to go about it')
    expect(service.refusesTask(s.id)).toMatch(/still answering/)
  })

  it('is not told again as something that was said earlier', async () => {
    const { api, agents, contexts, service } = setup()
    const s = api['sessions.create'](input)
    service.beginTask(s.id, 'Tidy my downloads', '[How to go about it]')
    await flush()
    expect(contexts[0]?.transcript()).toBe('')
    agents[0]?.emit({ type: 'message.delta', text: 'They are tidy.' })
    agents[0]?.emit({ type: 'turn.completed' } as AgentEvent)
    await flush()
    await flush()
    service.beginTask(s.id, 'And my desktop', '[How to go about it]')
    await flush()
    expect(contexts[0]?.transcript()).toBe('User: Tidy my downloads\n\nAssistant: They are tidy.')
    expect(service.transcriptOf(s.id)).toMatch(/User: And my desktop$/)
  })

  it('is refused by a chat that only plans', () => {
    const { api, service } = setup()
    const s = api['sessions.create']({ ...input, approval: 'plan' })
    expect(service.refusesTask(s.id)).toMatch(/only makes plans/)
  })

  it('tells when a question came up in a chat, and when it was answered', async () => {
    const asked: string[] = []
    const { api, agents, service } = setup(undefined, undefined, { onQuestion: (id) => void asked.push(id) })
    const s = api['sessions.create'](input)
    service.beginTask(s.id, 'Tidy my downloads', '')
    await flush()
    agents[0]?.emit({ type: 'approval.requested', requestId: 'r1', kind: 'shell', title: 'Run it', detail: 'dir' } as AgentEvent)
    await flush()
    await flush()
    expect(asked).toEqual([s.id])
    api['sessions.respondApproval'](s.id, 'r1', { allow: true })
    await flush()
    expect(asked).toHaveLength(2)
  })
})
