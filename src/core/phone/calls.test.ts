import { describe, expect, it } from 'vitest'
import type { Bootstrap, CreateSessionInput, SessionPatch, SessionSummary, VendorRecords } from '@shared/api'
import type { AttachmentInfo, ModelInfo, UserInput, VendorId } from '@shared/agent'
import { DEFAULT_SETTINGS } from '@shared/defaults'
import type { PhoneModels } from '@shared/phone'
import { phoneCalls, remoteHelper, titleFromText, type RemoteControl } from './calls'

const summary = (over: Partial<SessionSummary>): SessionSummary => ({
  id: 's', vendor: 'copilot', mode: 'chat', title: 't', model: 'copilot-auto', effort: null, approval: 'auto', status: 'idle', createdAt: 1, updatedAt: 1, lastSeq: 0, ...over
})

function fakeApi(sessions: SessionSummary[]) {
  const created: CreateSessionInput[] = []
  const sent: { id: string; input: UserInput }[] = []
  const saved: { name: string; mime: string; data: ArrayBuffer }[] = []
  const discarded: string[] = []
  const api = {
    'app.bootstrap': (): Bootstrap => ({ settings: { ...DEFAULT_SETTINGS, userName: 'Dana', defaults: { ...DEFAULT_SETTINGS.defaults, model: 'claude-sonnet', approval: 'ask' } }, settingsStored: true, vendors: {}, sessions, drafts: {}, dataDir: '/d', version: '1.2.0' }),
    'sessions.create': (input: CreateSessionInput) => {
      created.push(input)
      return summary({ id: 'new', ...input, moons: undefined })
    },
    'sessions.send': (id: string, input: UserInput) => void sent.push({ id, input }),
    'attachments.save': (f: { name: string; mime: string; data: ArrayBuffer }): AttachmentInfo => {
      saved.push(f)
      return { id: `att${saved.length}`, name: f.name, mime: f.mime, size: f.data.byteLength }
    },
    'attachments.discard': (id: string) => void discarded.push(id),
    'sessions.interrupt': (id: string) => void sent.push({ id, input: { text: 'STOP', attachments: [] } }),
    'sessions.backgroundOutput': (id: string, taskId: string) => Promise.resolve({ text: `output of ${id}/${taskId}`, truncated: false }),
    'sessions.stopBackground': (id: string, taskId: string) => Promise.resolve(void sent.push({ id, input: { text: `STOP ${taskId}`, attachments: [] } }))
  }
  return { api, created, sent, saved, discarded }
}

describe('phone calls', () => {
  it('sends a chat log with each tool output cut to its end, so the reply fits the relay', async () => {
    const big = 'x'.repeat(2_000_000) + 'THE END'
    const { api } = fakeApi([summary({ id: 'a' })])
    const withLog = {
      ...api,
      'sessions.get': () => ({
        summary: summary({ id: 'a' }),
        events: [
          { seq: 1, at: 1, event: { type: 'tool.output', id: 't', text: big } },
          { seq: 2, at: 2, event: { type: 'tool.completed', id: 't', ok: true, result: big } },
          { seq: 3, at: 3, event: { type: 'message.delta', text: 'hello' } }
        ]
      })
    }
    const r = (await phoneCalls(() => withLog as never, () => 'PC')('sessions.get', ['a'])) as { events: { event: { text?: string; result?: string } }[] }
    expect(JSON.stringify(r).length).toBeLessThan(100_000)
    expect(r.events[0]?.event.text?.endsWith('THE END')).toBe(true)
    expect(r.events[1]?.event.result?.endsWith('THE END')).toBe(true)
    expect(r.events[2]?.event.text).toBe('hello')
  })

  it('passes the remote on, always with the phone that asks, and says in hello that there is one', async () => {
    const { api } = fakeApi([])
    const got: unknown[][] = []
    const now = { on: false, mine: false, by: null }
    const remote = new Proxy({} as RemoteControl, { get: (_t, what) => (...args: unknown[]) => (got.push([what, ...args]), now) })
    const call = phoneCalls(() => api, () => 'PC', () => remote)
    const phone = { id: 'p1', name: 'Galaxy S24', watch: true }
    const ask = { where: { kind: 'window', windowId: 7 }, minutes: 20 }
    await call('phone.remote', [], phone)
    await call('phone.remoteBegin', [ask], phone)
    await call('phone.remoteSay', ['open it', 'ask-1'], phone)
    await call('phone.remoteTalk', [{ id: 'a', n: 0, sound: '' }], phone)
    await call('phone.remoteHear', [false], phone)
    await call('phone.remoteFiles', [[]], phone)
    await call('phone.remoteAnswer', ['ask-1', { yes: true }], phone)
    await call('phone.remoteResume', [], phone)
    await call('phone.remoteStop', [], phone)
    expect(got).toEqual([
      ['look', { id: 'p1', watch: true }],
      ['begin', { id: 'p1', name: 'Galaxy S24' }, ask],
      ['say', 'p1', 'open it', 'ask-1'],
      ['talk', 'p1', { id: 'a', n: 0, sound: '' }],
      ['hear', 'p1', false],
      ['files', 'p1', []],
      ['answer', 'p1', 'ask-1', { yes: true }],
      ['resume', 'p1'],
      ['stop', { id: 'p1', name: 'Galaxy S24' }]
    ])
    expect(await call('phone.hello', [], phone)).toMatchObject({ remote: now })
    await expect(phoneCalls(() => api, () => 'PC')('phone.remote', [], phone)).rejects.toThrow('Not available from a phone.')
    expect(await phoneCalls(() => api, () => 'PC')('phone.hello', [], phone)).not.toHaveProperty('remote')
  })

  it('a big task from the phone goes to the model of the newest voice session, else of the newest chat, else the usual one', async () => {
    const model = (vendor: VendorId, id: string, over: Partial<ModelInfo> = {}) => ({ id, vendor, label: id.toUpperCase(), efforts: ['low', 'high'], defaultEffort: 'high', ...over }) as ModelInfo
    const models: Partial<Record<VendorId, ModelInfo[]>> = { claude: [model('claude', 'claude-sonnet'), model('claude', 'claude-haiku')], copilot: [model('copilot', 'copilot-auto', { label: 'Auto' }), model('copilot', 'blind', { images: false })] }
    const pick = (sessions: SessionSummary[], vendors: object = { claude: { method: 'key' }, copilot: { method: 'key' } }) => {
      const { api } = fakeApi(sessions)
      const boot = api['app.bootstrap']()
      return remoteHelper({ ...api, 'app.bootstrap': () => ({ ...boot, vendors: vendors as VendorRecords }), 'vendor.models': async (v: VendorId) => models[v] ?? [] } as never)
    }
    const chat = summary({ id: 'c', vendor: 'claude', model: 'claude-haiku', effort: 'low', updatedAt: 9 })
    expect(await pick([chat, summary({ id: 'v', mode: 'voice', model: 'copilot-auto', approval: 'plan', updatedAt: 2 })])).toEqual({ helper: { vendor: 'copilot', model: 'copilot-auto', effort: null, approval: 'ask', label: 'GitHub Copilot' }, vendor: 'GitHub Copilot' })
    expect(await pick([chat])).toMatchObject({ helper: { model: 'claude-haiku', effort: 'low', approval: 'auto', label: 'CLAUDE-HAIKU' }, vendor: 'Claude Agent' })
    const usual = { helper: { vendor: 'claude', model: 'claude-sonnet', effort: 'high', approval: 'ask' } }
    expect(await pick([])).toMatchObject(usual)
    // One that cannot see, and one of a vendor that is not connected any more.
    expect(await pick([summary({ model: 'blind' })])).toMatchObject(usual)
    expect(await pick([summary({ model: 'copilot-auto' })], { claude: { method: 'key' } })).toMatchObject(usual)
    expect(await pick([], {})).toBeNull()
    // A vendor that was connected just now, while the usual model is of another one.
    models.claude = [model('claude', 'claude-new')]
    models.copilot?.reverse()
    expect(await pick([], { copilot: { method: 'key' } })).toMatchObject({ helper: { vendor: 'copilot', model: 'copilot-auto' } })
    models.copilot = [model('copilot', 'blind', { images: false })]
    expect(await pick([], { copilot: { method: 'key' } })).toBeNull()
  })

  it('hello gives the chat list and the person’s name', async () => {
    const { api } = fakeApi([summary({ id: 'a' })])
    const r = (await phoneCalls(() => api, () => 'DANA-PC')('phone.hello', [])) as { computer: string; userName: string; sessions: SessionSummary[] }
    expect(r.computer).toBe('DANA-PC')
    expect(r.userName).toBe('Dana')
    expect(r.sessions.map((s) => s.id)).toEqual(['a'])
  })

  it('a new chat carries on with the newest chat’s assistant and model, and sends the message', async () => {
    const { api, created, sent } = fakeApi([
      summary({ id: 'old', vendor: 'copilot', model: 'copilot-auto', updatedAt: 1 }),
      summary({ id: 'dev', vendor: 'claude', mode: 'develop', model: 'claude-opus', updatedAt: 9 }),
      summary({ id: 'new-ish', vendor: 'claude', model: 'claude-haiku', approval: 'edits', updatedAt: 5 })
    ])
    await phoneCalls(() => api, () => 'PC')('phone.newChat', ['What is on my calendar today?'])
    expect(created[0]).toMatchObject({ vendor: 'claude', model: 'claude-haiku', mode: 'chat', approval: 'edits', title: 'What is on my calendar today?' })
    expect(sent).toEqual([{ id: 'new', input: { text: 'What is on my calendar today?', attachments: [] } }])
  })

  it('with no chats yet, a new chat uses the defaults', async () => {
    const { api, created } = fakeApi([])
    await phoneCalls(() => api, () => 'PC')('phone.newChat', ['hi'])
    expect(created[0]).toMatchObject({ vendor: 'claude', model: 'claude-sonnet', approval: 'ask' })
  })

  it('a message from the phone carries only files the phone sent itself, and project files for the computer to check', async () => {
    const { api, sent, saved, discarded } = fakeApi([])
    const call = phoneCalls(() => api, () => 'PC')
    const phone = { id: 'p1' }
    const data = Buffer.from('hello world')
    const part = (upload: string, n: number, bytes: Buffer, last: boolean) => ({ upload, name: 'C:\\x\\notes.txt', mime: 'text/plain', part: n, data: bytes.toString('base64'), last })
    expect(await call('phone.upload', [part('up-12345678', 0, data.subarray(0, 5), false)], phone)).toEqual({ part: 1 })
    const up = (await call('phone.upload', [part('up-12345678', 1, data.subarray(5), true)], phone)) as { id: string; name: string; size: number }
    expect(up).toMatchObject({ name: 'notes.txt', size: 11 })
    expect(Buffer.from(saved[0]?.data as ArrayBuffer).toString()).toBe('hello world')

    await call('sessions.send', ['s1', { text: 'hello', attachments: [up.id], context: [{ path: 'src/a.ts', kind: 'file' }] }], phone)
    expect(sent[0]).toMatchObject({ id: 's1', input: { text: 'hello', context: [{ path: 'src/a.ts', kind: 'file' }] } })
    expect(sent[0]?.input.attachments.map((x) => x.id)).toEqual([up.id])
    // Used once.
    await expect(call('sessions.send', ['s1', { text: 'again', attachments: [up.id] }], phone)).rejects.toThrow('no longer on the computer')

    // A file only the phone that sent it can use; nothing else on the computer can be named.
    const other = (await call('phone.upload', [part('up-87654321', 0, data, true)], phone)) as { id: string }
    await expect(call('sessions.send', ['s1', { text: 'x', attachments: [other.id] }], { id: 'p2' })).rejects.toThrow('no longer on the computer')
    await expect(call('sessions.send', ['s1', { text: 'x', attachments: ['C:/secret.txt'] }], phone)).rejects.toThrow('no longer on the computer')

    await call('phone.discard', [other.id], phone)
    expect(discarded).toEqual([other.id])
    await call('sessions.send', ['s1', { text: '', context: [{ path: 'a', kind: 'dir' }] }], phone)
    expect(sent).toHaveLength(2)
    await expect(call('sessions.send', ['s1', { text: '  ' }], phone)).rejects.toThrow('Write something first.')
  })

  it('takes the middle parts of a file together and again, and the last one only when all are there', async () => {
    const { api, saved } = fakeApi([])
    const call = phoneCalls(() => api, () => 'PC')
    const phone = { id: 'p1' }
    const id = 'up-parallel1'
    const part = (n: number, text: string, last = false) => ({ upload: id, name: 'a.txt', mime: 'text/plain', part: n, data: Buffer.from(text).toString('base64'), last })
    await call('phone.upload', [part(0, 'aa')], phone)
    await call('phone.upload', [part(2, 'cc')], phone)
    await call('phone.upload', [part(1, 'bb')], phone)
    // An answer was lost, so part 1 comes again: it is not counted twice.
    expect(await call('phone.upload', [part(1, 'bb')], phone)).toEqual({ part: 3 })
    const done = (await call('phone.upload', [part(3, 'dd', true)], phone)) as { id: string; size: number }
    expect(done.size).toBe(8)
    expect(Buffer.from(saved[0]?.data as ArrayBuffer).toString()).toBe('aabbccdd')
    // The last part again, after its answer was lost: the same file, not a second one.
    expect(await call('phone.upload', [part(3, 'dd', true)], phone)).toEqual(done)
    expect(saved).toHaveLength(1)

    await call('phone.upload', [{ ...part(0, 'x'), upload: 'up-missing01' }], phone)
    await expect(call('phone.upload', [{ ...part(2, 'z', true), upload: 'up-missing01' }], phone)).rejects.toThrow('could not be sent')
  })

  it('refuses a file that arrives out of order, is not base64, or is too big', async () => {
    const { api } = fakeApi([])
    const call = phoneCalls(() => api, () => 'PC')
    const base = { name: 'a.bin', mime: 'application/octet-stream', last: false }
    await expect(call('phone.upload', [{ ...base, upload: 'up-aaaaaaaa', part: 1, data: 'AAAA' }], { id: 'p' })).rejects.toThrow('could not be sent')
    await expect(call('phone.upload', [{ ...base, upload: 'up-bbbbbbbb', part: 0, data: '!!not base64' }], { id: 'p' })).rejects.toThrow('could not be sent')
    await expect(call('phone.upload', [{ ...base, upload: '../x', part: 0, data: 'AAAA' }], { id: 'p' })).rejects.toThrow('could not be sent')
    const chunk = Buffer.alloc(1_048_576).toString('base64')
    for (let i = 0; i < 25; i++) await call('phone.upload', [{ ...base, upload: 'up-cccccccc', part: i, data: chunk }], { id: 'p' })
    await expect(call('phone.upload', [{ ...base, upload: 'up-cccccccc', part: 25, data: 'AAAA' }], { id: 'p' })).rejects.toThrow('over 25 MB')
  })

  it('a new chat can start with a file alone, titled by its name', async () => {
    const { api, created, sent } = fakeApi([])
    const call = phoneCalls(() => api, () => 'PC')
    const up = (await call('phone.upload', [{ upload: 'up-dddddddd', name: 'plan.pdf', mime: 'application/pdf', part: 0, data: 'AAAA', last: true }], { id: 'p' })) as { id: string }
    await call('phone.newChat', ['', { mode: 'chat' }, [up.id]], { id: 'p' })
    expect(created[0]?.title).toBe('plan.pdf')
    expect(sent[0]?.input.attachments).toHaveLength(1)
    await expect(call('phone.newChat', ['', { mode: 'chat' }, []], { id: 'p' })).rejects.toThrow('Write something first.')
  })

  it('passes the other allowed methods through', async () => {
    const { api, sent } = fakeApi([])
    await phoneCalls(() => api, () => 'PC')('sessions.interrupt', ['s9'])
    expect(sent[0]?.id).toBe('s9')
    await expect(phoneCalls(() => api, () => 'PC')('runs.list', [])).rejects.toThrow('Not available from a phone.')
  })

  it('lets a phone read the output of a background command', async () => {
    const { api } = fakeApi([])
    expect(await phoneCalls(() => api, () => 'PC')('sessions.backgroundOutput', ['s9', 'b1'])).toEqual({ text: 'output of s9/b1', truncated: false })
  })

  it('lets a phone stop one background command, and nothing else about it', async () => {
    const { api, sent } = fakeApi([])
    await phoneCalls(() => api, () => 'PC')('sessions.stopBackground', ['s9', 'b1'])
    expect(sent[0]).toEqual({ id: 's9', input: { text: 'STOP b1', attachments: [] } })
  })

  it('deletes a chat for the phone, and brings it back when the phone asks within the undo window', async () => {
    const removed: string[] = []
    const api = {
      ...fakeApi([]).api,
      'sessions.remove': (id: string) => void removed.push(id),
      'sessions.restore': (id: string) => (id === 's7' ? summary({ id: 's7' }) : null),
    }
    const call = phoneCalls(() => api, () => 'PC')
    await call('sessions.remove', ['s7'])
    expect(removed).toEqual(['s7'])
    expect(await call('sessions.restore', ['s7'])).toMatchObject({ id: 's7' })
  })

  it('renames and pins a chat for the phone, through the one narrow update and nothing else', async () => {
    const patches: { id: string; patch: SessionPatch }[] = []
    const api = {
      ...fakeApi([]).api,
      'sessions.update': (id: string, patch: SessionPatch) => {
        patches.push({ id, patch })
        return summary({ id })
      }
    }
    const call = phoneCalls(() => api, () => 'PC')
    await call('sessions.rename', ['s1', '  Plan the trip  '])
    await call('sessions.pin', ['s1', true])
    await call('sessions.pin', ['s1', false])
    await expect(call('sessions.rename', ['s1', '   '])).rejects.toThrow('Give it a name first.')
    expect(patches).toEqual([
      { id: 's1', patch: { title: 'Plan the trip' } },
      { id: 's1', patch: { pinned: true } },
      { id: 's1', patch: { pinned: false } }
    ])
  })

  it('lists the projects used for Develop, a separate copy counting for its project, newest first', async () => {
    const { api } = fakeApi([
      summary({ id: 'a', mode: 'develop', cwd: 'D:/code/site', updatedAt: 5 }),
      summary({ id: 'b', mode: 'develop', cwd: 'C:/data/worktrees/site-x', worktree: true, updatedAt: 9 }),
      summary({ id: 'c', mode: 'develop', cwd: 'D:/code/api', updatedAt: 7 }),
      summary({ id: 'd', mode: 'develop', cwd: 'D:/code/gone', updatedAt: 8 }),
      summary({ id: 'e', mode: 'chat', updatedAt: 99 })
    ])
    const more = {
      ...api,
      'project.worktrees': async () => [{ path: 'C:/data/worktrees/site-x', name: 'site-x', branch: 'x', repo: 'D:/code/site', changed: 0, ahead: 0 }],
      'project.inspect': async (p: string) => ({ exists: p !== 'D:/code/gone', branch: p.endsWith('site') ? 'main' : null })
    }
    const list = (await phoneCalls(() => more, () => 'PC')('phone.projects', [])) as { path: string; branch: string | null; lastUsed: number }[]
    expect(list.map((p) => [p.path, p.branch, p.lastUsed])).toEqual([
      ['D:/code/site', 'main', 9],
      ['D:/code/api', null, 7]
    ])
  })

  it('starts Develop only in one of those projects, in a separate copy when asked', async () => {
    const { api, created, sent } = fakeApi([summary({ id: 'a', mode: 'develop', cwd: 'D:/code/site', vendor: 'claude', model: 'claude-opus', updatedAt: 5 })])
    const copies: string[] = []
    const more = {
      ...api,
      'project.inspect': async () => ({ exists: true, branch: 'main' }),
      'project.createWorktree': async (repo: string, hint: string) => {
        copies.push(`${repo}|${hint}`)
        return { path: 'C:/data/worktrees/site-fix', branch: 'celeste/fix' }
      }
    }
    const call = phoneCalls(() => more, () => 'PC')
    await call('phone.newChat', ['Fix the footer', { mode: 'develop', project: 'D:/code/site' }])
    expect(created[0]).toMatchObject({ mode: 'develop', cwd: 'D:/code/site', branch: 'main', vendor: 'claude', model: 'claude-opus' })
    await call('phone.newChat', ['Try a new layout', { mode: 'develop', project: 'D:/code/site', copy: true }])
    expect(created[1]).toMatchObject({ mode: 'develop', cwd: 'C:/data/worktrees/site-fix', branch: 'celeste/fix' })
    expect(copies).toEqual(['D:/code/site|Try a new layout'])
    await expect(call('phone.newChat', ['Delete everything', { mode: 'develop', project: 'C:/Windows' }])).rejects.toThrow(/Choose one of your projects/)
    expect(created).toHaveLength(2)
    expect(sent.map((s) => s.input.text)).toEqual(['Fix the footer', 'Try a new layout'])
  })

  describe('models', () => {
    const claudeModels: ModelInfo[] = [
      { id: 'claude:opus', vendor: 'claude', label: 'Opus', efforts: ['low', 'high'], defaultEffort: 'high', images: true },
      { id: 'claude:haiku', vendor: 'claude', label: 'Haiku', efforts: [], images: true }
    ]
    const copilotModels: ModelInfo[] = [{ id: 'auto', vendor: 'copilot', label: 'Auto', efforts: [], images: true }]
    function withModels(sessions: SessionSummary[], vendors: VendorRecords) {
      const f = fakeApi(sessions)
      const asked: string[] = []
      const updates: [string, SessionPatch][] = []
      const api = {
        ...f.api,
        'app.bootstrap': () => ({ ...f.api['app.bootstrap'](), vendors, settings: { ...f.api['app.bootstrap']().settings, pinnedModels: ['claude:haiku'] } }),
        'vendor.models': async (v: VendorId) => {
          asked.push(v)
          return v === 'claude' ? claudeModels : v === 'copilot' ? copilotModels : []
        },
        'sessions.update': (id: string, patch: SessionPatch) => {
          updates.push([id, patch])
          return summary({ id, ...patch })
        }
      }
      return { ...f, api, asked, updates }
    }

    it('lists only the connected assistants’ models, and the pinned ones', async () => {
      const { api, asked } = withModels([], { claude: { account: 'API key', method: 'key' } })
      const r = (await phoneCalls(() => api, () => 'PC')('phone.models', [])) as PhoneModels
      expect(r.models.map((m) => m.id)).toEqual(['claude:opus', 'claude:haiku'])
      expect(r.pinned).toEqual(['claude:haiku'])
      expect(asked).toEqual(['claude'])
    })

    it('a new chat uses the model the phone picked, with an effort that model takes', async () => {
      const { api, created } = withModels([summary({ id: 'a', vendor: 'copilot', model: 'auto' })], { claude: { account: 'k', method: 'key' }, copilot: { account: 'me', method: 'browser' } })
      const call = phoneCalls(() => api, () => 'PC')
      await call('phone.newChat', ['hi', { mode: 'chat', model: 'claude:opus', effort: 'low' }])
      expect(created[0]).toMatchObject({ vendor: 'claude', model: 'claude:opus', effort: 'low' })
      await call('phone.newChat', ['hi', { mode: 'chat', model: 'claude:opus', effort: 'max' }])
      expect(created[1]).toMatchObject({ effort: 'high' })
      await call('phone.newChat', ['hi', { mode: 'chat', model: 'claude:haiku', effort: 'high' }])
      expect(created[2]).toMatchObject({ effort: null })
    })

    it('starts a chat with two moons: the same model for both, or one of its own for the other', async () => {
      const { api, created } = withModels([summary({ id: 'a', vendor: 'claude', model: 'claude:opus', effort: 'high' })], { claude: { account: 'k', method: 'key' }, copilot: { account: 'me', method: 'browser' } })
      const call = phoneCalls(() => api, () => 'PC')
      await call('phone.newChat', ['Build it', { mode: 'chat', moons: { pattern: 'build' } }])
      expect(created[0]).toMatchObject({ vendor: 'claude', model: 'claude:opus', moons: { pattern: 'build', vendor: 'claude', model: 'claude:opus', effort: 'high' } })
      await call('phone.newChat', ['Build it', { mode: 'chat', model: 'claude:opus', effort: 'low', moons: { pattern: 'bug', model: 'auto' } }])
      expect(created[1]).toMatchObject({ vendor: 'claude', model: 'claude:opus', effort: 'low', moons: { pattern: 'bug', vendor: 'copilot', model: 'auto', effort: null } })
      await call('phone.newChat', ['hi', { mode: 'chat' }])
      expect(created[2]).not.toHaveProperty('moons')
    })

    it('a new chat is like the newest one the person started: never like a second moon or a helper, and never in plan mode', async () => {
      const mine = summary({ id: 'mine', vendor: 'claude', model: 'claude:opus', effort: 'high', approval: 'auto', updatedAt: 10 })
      const reviewer = summary({ id: 'kid', vendor: 'copilot', model: 'auto', effort: null, approval: 'plan', updatedAt: 20, parentId: 'mine' })
      const reviews = summary({ id: 'two', vendor: 'copilot', model: 'auto', effort: null, approval: 'plan', updatedAt: 30, moons: { pattern: 'reviews', childId: 'x' } })
      const on = { claude: { account: 'k', method: 'key' as const }, copilot: { account: 'me', method: 'browser' as const } }
      const first = withModels([mine, reviewer, reviews], on)
      await phoneCalls(() => first.api, () => 'PC')('phone.newChat', ['Build it', { mode: 'chat', moons: { pattern: 'build' } }])
      expect(first.created[0]).toMatchObject({ vendor: 'claude', model: 'claude:opus', approval: 'auto', moons: { pattern: 'build', model: 'claude:opus' } })
      // A chat the person put in plan mode gives its model, and the person's default for how it asks.
      const second = withModels([summary({ ...mine, approval: 'plan' })], on)
      await phoneCalls(() => second.api, () => 'PC')('phone.newChat', ['Build it', { mode: 'chat' }])
      expect(second.created[0]).toMatchObject({ model: 'claude:opus', approval: 'ask' })
    })

    it('tells a phone that it can start two moons', async () => {
      const { api } = withModels([], {})
      expect(await phoneCalls(() => api, () => 'PC')('phone.hello', [])).toMatchObject({ moons: true })
    })

    it('refuses two moons it does not know, or a model the computer does not offer, before making anything', async () => {
      const { api, created } = withModels([], { claude: { account: 'k', method: 'key' } })
      const call = phoneCalls(() => api, () => 'PC')
      await expect(call('phone.newChat', ['x', { mode: 'chat', moons: { pattern: 'takeover' } }])).rejects.toThrow(/does not know/)
      await expect(call('phone.newChat', ['x', { mode: 'chat', moons: { pattern: 'build', model: 'auto' } }])).rejects.toThrow(/not available/)
      expect(created).toHaveLength(0)
    })

    it('refuses a model that is not offered, before making anything', async () => {
      const { api, created, sent } = withModels([], { claude: { account: 'k', method: 'key' } })
      await expect(phoneCalls(() => api, () => 'PC')('phone.newChat', ['hi', { mode: 'chat', model: 'auto' }])).rejects.toThrow(/not available/)
      expect(created).toHaveLength(0)
      expect(sent).toHaveLength(0)
    })

    it('changes a chat’s model within its own assistant only', async () => {
      const { api, updates } = withModels([summary({ id: 'c1', vendor: 'claude', model: 'claude:haiku' })], { claude: { account: 'k', method: 'key' }, copilot: { account: 'me', method: 'browser' } })
      const call = phoneCalls(() => api, () => 'PC')
      await call('phone.setModel', ['c1', { model: 'claude:opus' }])
      expect(updates).toEqual([['c1', { model: 'claude:opus', effort: 'high' }]])
      await expect(call('phone.setModel', ['c1', { model: 'auto' }])).rejects.toThrow(/cannot use that model/)
      await expect(call('phone.setModel', ['gone', { model: 'claude:opus' }])).rejects.toThrow(/no longer on the computer/)
      expect(updates).toHaveLength(1)
    })
  })

  it('lists workflows with what Start asks for, and starts one with checked inputs in its own folder', async () => {
    const { api } = fakeApi([])
    const started: unknown[][] = []
    const wf = {
      id: 'w1', name: 'Tidy downloads', description: 'Old files out', version: 1, allowAssistant: false, createdAt: 1, updatedAt: 1,
      definition: { nodes: [{ id: 'start', type: 'start', name: 'Start', inputs: [{ name: 'days', type: 'number', required: true }], position: { x: 0, y: 0 } }], edges: [] }
    }
    const more = {
      ...api,
      'workflows.list': () => [wf],
      'workflows.get': (id: string) => (id === 'w1' ? wf : null),
      'workflows.run': async (...args: unknown[]) => (started.push(args), { id: 'r1' })
    } as never
    const call = phoneCalls(() => more, () => 'PC')
    expect(await call('phone.workflows', [])).toEqual([{ id: 'w1', name: 'Tidy downloads', description: 'Old files out', inputs: [{ name: 'days', type: 'number', required: true }] }])
    await expect(call('phone.runWorkflow', ['w1', {}])).rejects.toThrow(/needed/)
    await expect(call('phone.runWorkflow', ['w1', { days: 'many' }])).rejects.toThrow(/number/)
    await call('phone.runWorkflow', ['w1', { days: '30', folder: 'C:/Windows' }])
    expect(started).toEqual([['w1', { days: 30 }, { folder: '', startedBy: 'you' }]])
    await expect(call('phone.runWorkflow', ['gone', {}])).rejects.toThrow(/no longer/)
  })

  it('makes short titles', () => {
    expect(titleFromText('  hello   there ')).toBe('hello there')
    expect(titleFromText('')).toBe('New chat')
    expect(titleFromText('x'.repeat(80))).toHaveLength(60)
  })
})

describe('phone queue calls', () => {
  it('passes a valid send mode on and ignores any other', async () => {
    const modes: unknown[] = []
    const { api } = fakeApi([])
    const spy = { ...api, 'sessions.send': (_id: string, _input: UserInput, mode?: unknown) => void modes.push(mode) }
    const call = phoneCalls(() => spy, () => 'PC')
    const phone = { id: 'p1' }
    await call('sessions.send', ['s1', { text: 'a' }, 'queue'], phone)
    await call('sessions.send', ['s1', { text: 'b' }, 'stop'], phone)
    await call('sessions.send', ['s1', { text: 'c' }, 'rm -rf'], phone)
    await call('sessions.send', ['s1', { text: 'd' }], phone)
    expect(modes).toEqual(['queue', 'stop', undefined, undefined])
  })

  it('forwards queue actions to Core', async () => {
    const seen: unknown[][] = []
    const { api } = fakeApi([])
    const spy = { ...api, 'sessions.queue': (...a: unknown[]) => void seen.push(a) }
    await phoneCalls(() => spy, () => 'PC')('sessions.queue', ['s1', { type: 'resume' }], { id: 'p1' })
    expect(seen).toEqual([['s1', { type: 'resume' }]])
  })
})

describe('schedules from a phone', () => {
  const row = (id: string, pausedReason?: 'edited' | 'failures' | 'all') => ({ id, enabled: !pausedReason, ...(pausedReason ? { pausedReason } : {}) })
  const fake = (rows: ReturnType<typeof row>[]) => {
    const calls: unknown[][] = []
    const { api } = fakeApi([])
    return { calls, api: { ...api, 'schedules.list': () => rows, 'schedules.setEnabled': (...a: unknown[]) => (calls.push(a), { id: a[0] }) } as never }
  }

  it('switches one off, and on when it was only switched off by hand or paused for all', async () => {
    const { api, calls } = fake([row('a'), row('b', 'all')])
    const call = phoneCalls(() => api, () => 'PC')
    await call('schedules.setEnabled', ['a', false], { id: 'p1' })
    await call('schedules.setEnabled', ['a', true], { id: 'p1' })
    await call('schedules.setEnabled', ['b', true], { id: 'p1' })
    expect(calls).toEqual([['a', false], ['a', true], ['b', true]])
  })

  it('does not switch on one that changed or kept failing: that needs the person at the computer', async () => {
    const { api, calls } = fake([row('edited', 'edited'), row('failed', 'failures')])
    const call = phoneCalls(() => api, () => 'PC')
    await expect(call('schedules.setEnabled', ['edited', true], { id: 'p1' })).rejects.toThrow('Open Celeste on the computer')
    await expect(call('schedules.setEnabled', ['failed', true], { id: 'p1' })).rejects.toThrow('Open Celeste on the computer')
    // It can still be switched off.
    await call('schedules.setEnabled', ['failed', false], { id: 'p1' })
    expect(calls).toEqual([['failed', false]])
  })

  it('may list them, and may not make, change or remove one', async () => {
    const { isPhoneMethod } = await import('@shared/phone')
    expect(isPhoneMethod('schedules.list')).toBe(true)
    expect(isPhoneMethod('schedules.setEnabled')).toBe(true)
    for (const m of ['schedules.save', 'schedules.remove', 'schedules.preview', 'schedules.log', 'schedules.pauseAll', 'schedules.paused']) expect(isPhoneMethod(m)).toBe(false)
  })
})
