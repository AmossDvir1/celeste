// A stand-in for Gemini Live, for tests: no key, no cost. It says what the real one said in the runs of 23 and 24 Dec 2026, in the same order,
// and it is strict on purpose: a message that Google's reference does not allow ends the connection, as the real one does.

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

/** What it does next. After a click it waits for the result, and then does the step after it. After the last step it says "Done". */
export type Step =
  /** `after`: it thinks about it for so many milliseconds. */
  | { click: unknown; name?: string; after?: number }
  /** Any other function. */
  | { call: string; args: Record<string, unknown> }
  /** Several calls in one answer. */
  | { calls: { name: string; args: Record<string, unknown> }[] }
  /** The same, but it leaves only when the next question has come in: the two cross on the way. */
  | { crossing: string[] }
  /**
   * Talks for this long, and these are the words. `sound`: so many milliseconds of a real tone, in pieces, instead of three bytes that nobody can hear.
   * `along`: the words come with the sound, as Google mostly sends them, and not when it has finished.
   */
  | { talk: number; say?: string; sound?: number; along?: boolean; /** Google closes the answer only so much later, when it would have been heard. */ holds?: number; /** It says that all was said, and so much later it does its next step in the same turn. `mid`: it does that while it still speaks. */ goes?: number; mid?: boolean; /** So many more pieces of its voice come only after that. */ rest?: number }
  /** Ends its turn without a word, as it does when somebody was not talking to it. */
  | 'nothing'
  /** Never answers. */
  | 'silent'

export interface Question {
  /** The written words, or null when it was spoken. */
  text: string | null
  /** The words it heard, when it was spoken. */
  heard?: string
  /** The voice, exactly as it came in. */
  sound: Buffer
  /** What it was told without being asked anything, since the last question. */
  told: string[]
}

export interface StandInConversation {
  setup: Record<string, unknown>
  /** Every message it was sent, as text. */
  got: string[]
  questions: Question[]
  /** What it was told about its clicks. */
  results: { id: string; text: string }[]
  /** The code it was closed with, or null while it is open. */
  closed: number | null
  /** Closes it as Google does. Without a code the line is cut with no goodbye. */
  drop(code?: number, reason?: string): void
  /** Sends anything. */
  say(message: unknown): void
}

export interface StandInGemini {
  url: string
  /** In the order they were opened. One that was refused is not here. */
  conversations: StandInConversation[]
  /** How many connections came in, the refused ones too. */
  knocks: number
  stop(): Promise<void>
}

export interface StandInOptions {
  /** The key it takes. */
  key: string
  /** What it does with a question. `n` counts over all conversations, from 1. */
  steps?: (q: Question, n: number) => Step[]
  /** The words it understands in a voice. `n` counts the spoken questions, from 1. */
  hears?: (voice: Buffer, n: number) => string
  /** Before it says that it is ready. `n` is the conversation, from 1. */
  opensAfter?: (n: number) => number
  /** Refuses this conversation, as Google does when a limit is reached: it closes it instead of being ready. Without `model` it is still at the door. */
  refuses?: (n: number, model?: string) => { code: number; reason: string } | { status: number } | undefined
  /** Google closes a line with 1008 when nothing came in for 120 seconds. */
  idleMs?: number
  /** How large a conversation is at first, and how much a question adds. */
  size?: number
  grows?: number
}

/** A tone of 24 kHz, as its voice comes. */
function tone(ms: number): string[] {
  const pieces: string[] = []
  for (let at = 0; at < ms; at += 100) {
    const b = Buffer.alloc(4800)
    for (let i = 0; i < 2400; i++) b.writeInt16LE(Math.round(5000 * Math.sin((2 * Math.PI * 330 * (at * 24 + i)) / 24000)), i * 2)
    pieces.push(b.toString('base64'))
  }
  return pieces
}

export async function startGemini(o: StandInOptions): Promise<StandInGemini> {
  const http = createServer()
  const wss = new WebSocketServer({ noServer: true })
  const conversations: StandInConversation[] = []
  let asked = 0
  let spoken = 0

  const serve = (ws: WebSocket, key: string | null) => {
    if (key !== o.key) {
      // It takes the setup first, and names the key in its answer: the worst case for whoever passes the reason on.
      ws.once('message', () => ws.close(1007, `API key not valid: ${key}`.slice(0, 120)))
      return
    }
    const n = gemini.knocks
    // The real one sends binary messages.
    const say = (m: unknown) => ws.readyState === ws.OPEN && ws.send(Buffer.from(typeof m === 'string' ? m : JSON.stringify(m)))
    const c: StandInConversation = { setup: {}, got: [], questions: [], results: [], closed: null, say, drop: (code, reason) => (code ? ws.close(code, reason) : ws.terminate()) }
    const refuse = (why: string) => ws.close(1007, why)

    let size = o.size ?? 600
    let reads = 1 // how often it read the conversation in this turn: that is how it counts tokens
    let steps: Step[] | null = null // null: it is nobody's turn
    let waiting: { id: string; name: string }[] = [] // the calls whose results it waits for
    let crossing: string[] | null = null
    let timers: ReturnType<typeof setTimeout>[] = []
    let calls = 0
    let told: string[] = []
    let sound: Buffer[] | null = null // not null: the person is talking
    let idle: ReturnType<typeof setTimeout> | undefined

    /** The two minutes begin when it is ready, and again with every message. */
    const quiet = () => {
      clearTimeout(idle)
      if (o.idleMs) idle = setTimeout(() => ws.close(1008, 'The client was idle for too long'), o.idleMs)
    }
    const later = (ms: number, then: () => void) => void timers.push(setTimeout(then, ms))
    const usage = () => say({ usageMetadata: { promptTokenCount: size * reads, responseTokenCount: 20, totalTokenCount: size * reads + 20 } })
    const ends = () => {
      usage()
      say({ serverContent: { turnComplete: true } })
      steps = null
      waiting = []
      reads = 1
    }
    const call = (...list: { name: string; args: Record<string, unknown> }[]) => {
      waiting = list.map(({ name }) => ({ id: `call-${n}-${++calls}`, name }))
      reads++
      say({ toolCall: { functionCalls: list.map((c, i) => ({ id: waiting[i]?.id, ...c })) } })
    }
    const next = () => {
      const step = steps?.shift() ?? { talk: 0 }
      if (step === 'silent') return
      if (step === 'nothing') return later(10, ends)
      if ('click' in step) return later(step.after ?? 10, () => call({ name: step.name ?? 'click', args: { buttons: step.click } }))
      if ('call' in step) return later(10, () => call({ name: step.call, args: step.args }))
      if ('calls' in step) return later(10, () => call(...step.calls))
      if ('crossing' in step) return void (crossing = step.crossing)
      later(10, () => {
        for (const data of step.sound ? tone(step.sound) : ['AAAA']) say({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data } }] } } })
        const words = () => {
          for (const piece of (step.say ?? 'Done').match(/.{1,12}/gs) ?? []) say({ serverContent: { outputTranscription: { text: piece } } })
        }
        if (step.along) words()
        later(step.talk, () => {
          if (!step.along) words()
          const rest = () => {
            for (let i = 0; i < (step.rest ?? 0); i++) say({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] } } })
          }
          if (step.goes !== undefined) {
            if (!step.mid) say({ serverContent: { generationComplete: true } })
            return later(step.goes, () => (next(), later(15, rest)))
          }
          say({ serverContent: { generationComplete: true } })
          rest()
          if (step.holds) later(step.holds, ends)
          else ends()
        })
      })
    }
    /** What the reference says of a message that comes while it is busy: it takes back its open call, says that it was interrupted, and ends the turn. */
    const interrupt = () => {
      if (!steps) return
      timers.forEach(clearTimeout)
      timers = []
      if (crossing) call({ name: 'click', args: { buttons: crossing } })
      crossing = null
      if (waiting.length) say({ toolCallCancellation: { ids: waiting.map((w) => w.id) } })
      say({ serverContent: { interrupted: true } })
      ends()
    }
    const question = (text: string | null, voice: Buffer, heard?: string) => {
      const q: Question = { text, sound: voice, told, ...(heard === undefined ? {} : { heard }) }
      told = []
      c.questions.push(q)
      size += o.grows ?? 100
      steps = [...(o.steps?.(q, ++asked) ?? [])]
      next()
    }

    ws.on('close', (code) => {
      c.closed = code
      clearTimeout(idle)
      timers.forEach(clearTimeout)
    })
    ws.on('message', (data) => {
      const text = data.toString()
      const m = JSON.parse(text) as Record<string, any>
      c.got.push(text)
      if (c.got.length > 1) quiet()
      if (c.got.length === 1) {
        const s = m['setup']
        if (!s?.model?.startsWith('models/') || s.generationConfig?.responseModalities?.[0] !== 'AUDIO') return refuse('the first message must be a setup')
        const refused = o.refuses?.(n, s.model.slice('models/'.length))
        if (refused && 'code' in refused) return ws.close(refused.code, refused.reason)
        c.setup = s
        conversations.push(c)
        return void setTimeout(() => (say({ setupComplete: {} }), quiet()), o.opensAfter?.(n) ?? 0)
      }
      if (Object.keys(m).length !== 1) return refuse('more than one thing in one message')
      if (m['toolResponse']) {
        const r = m['toolResponse'].functionResponses?.[0]
        const of = waiting.find((w) => w.id === r?.id)
        if (!of || of.name !== r.name || typeof r?.response?.result !== 'string') return refuse('an answer to a call that was not made, or was taken back')
        c.results.push({ id: r.id, text: r.response.result })
        waiting = waiting.filter((w) => w !== of)
        return waiting.length ? undefined : next()
      }
      if (m['clientContent']) {
        const t = m['clientContent'].turns?.[0]
        if (sound) return refuse('a turn inside an activity: nobody tried that')
        if (t?.role !== 'user' || !t.parts?.[0]?.text) return refuse('a turn that is not one of the user')
        interrupt()
        if (m['clientContent'].turnComplete === true) return question(t.parts[0].text, Buffer.alloc(0))
        return void told.push(t.parts[0].text)
      }
      const input = m['realtimeInput']
      if (!input || Object.keys(input).length !== 1) return refuse('unknown message')
      if (input.activityStart) {
        if (sound) return refuse('a second start')
        interrupt()
        sound = []
      } else if (input.activityEnd) {
        if (!sound) return refuse('an end without a start')
        const voice = Buffer.concat(sound)
        sound = null
        // In pieces, as it really comes.
        const heard = o.hears?.(voice, ++spoken) ?? 'Open the settings.'
        for (const piece of heard.match(/.{1,9}/gs) ?? []) say({ serverContent: { inputTranscription: { text: piece } } })
        question(null, voice, heard)
      } else if (input.audio) {
        if (!sound) return refuse('sound outside an activity')
        if (input.audio.mimeType !== 'audio/pcm;rate=16000') return refuse('wrong sound format')
        sound.push(Buffer.from(input.audio.data, 'base64'))
      } else refuse('unknown input')
    })
  }

  http.on('upgrade', (req, socket, head) => {
    gemini.knocks++
    const refused = o.refuses?.(gemini.knocks)
    if (refused && 'status' in refused) return void socket.end(`HTTP/1.1 ${refused.status} Refused\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`)
    wss.handleUpgrade(req, socket, head, (ws) => serve(ws, new URL(req.url ?? '/', 'http://x').searchParams.get('key')))
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  const gemini: StandInGemini = {
    url: `ws://127.0.0.1:${(http.address() as AddressInfo).port}/live`,
    conversations,
    knocks: 0,
    stop: () => {
      for (const ws of wss.clients) ws.terminate()
      return new Promise((r) => http.close(() => r()))
    }
  }
  return gemini
}
