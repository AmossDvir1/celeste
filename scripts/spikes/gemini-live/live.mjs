// One open connection to Gemini Live: sends sound the way a microphone does, and tells when each answer arrives.
// The messages follow https://aistudio.google.com/api-reference/live (read 23 December 2026).
import { RATE } from './voice.mjs'

export const GOOGLE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const CHUNK_MS = 40 // Google advises 20 to 40 ms
const now = () => performance.now()
const sleepUntil = (at) => new Promise((r) => setTimeout(r, Math.max(0, at - now())))

const TOOLS = {
  // One button for each answer, by the number it has in the list.
  one: {
    name: 'click',
    description: 'Clicks a button in the window. Call it as soon as you know which button the person wants. Returns the buttons that are on the screen after the click.',
    parameters: { type: 'OBJECT', properties: { id: { type: 'INTEGER', description: 'The number of the button, from the latest list' } }, required: ['id'] }
  },
  // Every button the request needs, in one answer. By name, because a screen that is not open yet has no list with numbers.
  many: {
    name: 'click',
    description: 'Clicks buttons in the window, one after another, each as soon as it is on the screen. Give every button the whole request needs, also those on screens that are not open yet. Stops at a button that is not there. Returns what was clicked and the buttons that are on the screen afterwards.',
    parameters: { type: 'OBJECT', properties: { buttons: { type: 'ARRAY', items: { type: 'STRING' }, description: 'The names of all the buttons from here to the end of the request, in order. For a switch: “turn on …” or “turn off …”' } }, required: ['buttons'] }
  }
}

/** `key`: the person holds a key while they speak, so the end of the words is told. `free`: Gemini waits for a silence. `write`: as `key`, and the words are written. */
export function setupFor({ model, mode, steps, silence, instruction }) {
  return {
    model: `models/${model}`,
    generationConfig: { responseModalities: ['AUDIO'] },
    systemInstruction: { parts: [{ text: instruction }] },
    tools: [{ functionDeclarations: [{ ...TOOLS[steps], behavior: 'BLOCKING' }] }],
    inputAudioTranscription: {},
    outputAudioTranscription: {}, // what it says, to find out why it stopped
    realtimeInputConfig: { automaticActivityDetection: mode === 'free' ? { silenceDurationMs: silence } : { disabled: true } }
  }
}

const REASONS = {
  1007: 'Gemini did not accept the key or a setting', // a wrong key comes back as 1007, although the reference says 1008
  1008: 'Gemini refused the connection: the model may not be offered to this account or country',
  1011: 'Gemini reports a limit reached or a fault on its side'
}

export class Live {
  closed = null
  #mic = null

  /** `on`: toolCall(calls, at), heard(text), speaking(at), said(text), turnDone(at), log(type). Times are `performance.now()`. */
  constructor({ url, key, setup, on }) {
    this.on = on
    this.mode = setup.realtimeInputConfig.automaticActivityDetection.disabled ? 'key' : 'free'
    const clean = (s) => String(s ?? '').replaceAll(key, '(key)')
    this.ready = new Promise((resolve, reject) => {
      const started = now()
      // The key is part of the address, so the address is never printed.
      const ws = (this.ws = new WebSocket(`${url}?key=${encodeURIComponent(key)}`))
      ws.binaryType = 'arraybuffer'
      ws.onopen = () => this.#send({ setup })
      ws.onmessage = (e) => {
        const at = now()
        const m = JSON.parse(typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data))
        if (m.setupComplete) resolve(at - started)
        this.#read(m, at)
      }
      ws.onclose = (e) => {
        this.closed = `${REASONS[e.code] ?? 'The connection ended'} (code ${e.code}${e.reason ? `: ${clean(e.reason)}` : ''})`
        reject(new Error(this.closed))
      }
      setTimeout(() => reject(new Error('Gemini did not answer in 20 seconds')), 20_000).unref?.()
    })
  }

  #send(message) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message))
  }

  #read(m, at) {
    if (m.toolCall) {
      this.on.log('toolCall', m.toolCall.functionCalls.map((c) => ({ name: c.name, args: c.args })))
      this.on.toolCall(m.toolCall.functionCalls, at)
    }
    if (m.toolCallCancellation) this.on.log('toolCallCancellation', m.toolCallCancellation.ids)
    if (m.goAway) this.on.log('goAway', m.goAway.timeLeft)
    if (m.usageMetadata) this.on.log('usage', m.usageMetadata)
    const c = m.serverContent
    if (!c) return
    if (c.inputTranscription?.text) this.on.heard(c.inputTranscription.text)
    if (c.outputTranscription?.text) this.on.said(c.outputTranscription.text)
    if (c.modelTurn?.parts?.some((p) => p.inlineData)) this.on.speaking(at)
    for (const flag of ['interrupted', 'generationComplete', 'turnComplete']) if (c[flag]) this.on.log(flag)
    if (c.turnComplete) this.on.turnDone(at)
  }

  answer(responses) {
    this.#send({ toolResponse: { functionResponses: responses } })
  }

  begin() { this.#send({ realtimeInput: { activityStart: {} } }) }
  end() { this.#send({ realtimeInput: { activityEnd: {} } }) }

  /** Sends a written sentence, and gives the moment it went. Google's pages do not say that this starts an answer when it does not listen for silences itself, but it does: three times of three on 23 December, after 0.27 to 0.29 s. */
  write(text) {
    const at = now()
    this.#send({ realtimeInput: { text } })
    return at
  }
  /** The same as a whole turn. Google's reference: this interrupts what the model is saying, and plain text does not. */
  interrupt(text) {
    const at = now()
    this.#send({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } })
    return at
  }
  /** Only for the stand-in, which does not understand sound: what it is about to hear. */
  tellStandIn(says) { this.#send({ standIn: { says } }) }

  sound(samples) {
    this.#send({ realtimeInput: { audio: { data: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64'), mimeType: `audio/pcm;rate=${RATE}` } } })
  }

  /** Hands-free: the microphone is always on, so silence is sent too. A piece is sent when it has been "recorded", never earlier. */
  listen() {
    const size = (RATE * CHUNK_MS) / 1000
    const mic = (this.#mic = { start: now(), n: 0, waiting: null })
    const tick = () => {
      if (this.#mic !== mic || this.closed) return
      while (mic.start + (mic.n + 1) * CHUNK_MS <= now()) {
        const piece = new Int16Array(size)
        const w = mic.waiting
        if (w) {
          if (w.at === 0) w.began(mic.start + mic.n * CHUNK_MS)
          piece.set(w.samples.subarray(w.at, w.at + size))
          w.at += size
          if (w.at >= w.samples.length) mic.waiting = null
        }
        this.sound(piece)
        mic.n++
      }
      setTimeout(tick, 5)
    }
    tick()
  }

  /** Says one command at the speed of real speech. Resolves with the moment its last word ended. `ear` (key only) gets the same sound at the same time. */
  async say({ samples, endMs }, ear) {
    if (this.mode === 'free') {
      const began = await new Promise((resolve) => { this.#mic.waiting = { samples, at: 0, began: resolve } })
      await sleepUntil(began + endMs)
      return began + endMs
    }
    const size = (RATE * CHUNK_MS) / 1000
    const began = now()
    this.begin()
    for (let at = 0; at < samples.length; at += size) {
      const piece = samples.slice(at, at + size)
      await sleepUntil(began + ((at + piece.length) * 1000) / RATE)
      this.sound(piece)
      ear?.sound(piece)
    }
    this.end()
    ear?.end()
    return began + endMs
  }

  close() {
    this.#mic = null
    this.ws.close(1000)
  }
}
