// A stand-in for Gemini Live, to check the test without a key: it "thinks" for a known time, so the stopwatch must give that time back.
// It is strict on purpose: a message that Google's reference does not allow ends the connection, as the real one does.
import { createRequire } from 'node:module'
import { wish } from './names.mjs'
import { SCREENS, SWITCHES, WALKS } from './screens.mjs'

const { WebSocketServer } = createRequire(import.meta.url)('ws')
const names = Object.fromEntries(Object.values(SCREENS).flatMap((s) => s.items.map((i) => [i.id, i.name])))

/**
 * `think`: before the first answer. `next`: before each answer after it. `does`: what goes wrong in which request (from 1), as in a real run:
 *   wrong     it clicks another button
 *   stumble   it names a button that is not there, and goes on from what it is told
 *   gives-up  the same, but it talks for three seconds instead of going on, until it is asked again
 *   deaf      the same, and it answers only plain text, not a whole turn
 *   refuses   the same, and it closes the line at a whole turn
 *   early     it leaves out the last button and says it is done, until it is asked
 *   twice     it presses the last button twice
 *   thinks    it writes its own thinking inside the name of the last button, and says it is done whatever it is told
 */
export async function startStandIn({ walk = 'several', think = 300, next = 200, does = {}, log = () => {} } = {}) {
  const COMMANDS = WALKS[walk]
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise((r) => server.once('listening', r))
  let turn = 0

  server.on('connection', (ws) => {
    let setup
    let list = '' // the latest buttons it was told about
    let speaking = false
    let quietMs = 0
    let open = false // between activityStart and activityEnd
    let todo = []
    let rest = [] // what it left out, until it is asked again
    let habit
    let says = null // what it is about to hear in a real program
    let talk = [] // the messages of an answer that is still being said
    let asked
    let calls = 0
    let size = 900 // of the conversation: made up, but it grows as the real one does
    const refuse = (why) => { log(why); ws.close(1007, why) }
    // The real one sends binary messages.
    const send = (m, wait = 0) => setTimeout(() => ws.readyState === 1 && ws.send(Buffer.from(JSON.stringify(m))), wait)

    const many = () => 'buttons' in setup.tools[0].functionDeclarations[0].parameters.properties
    const real = () => list.includes('\nWindow: ')
    // The buttons it was told about: names when it clicks by name, numbers when it clicks by number.
    const shown = () => (many() ? (real() ? list.split('Buttons, one on each line:\n')[1].split('\n') : /^Buttons: (.*)$/m.exec(list)[1].split(/, (?!on\)|off\))/)) : [...list.matchAll(/^(\d+): /gm)].map((l) => Number(l[1])))
    const there = (b) => (many() ? shown().some((s) => wish(s).name === wish(b).name) : shown().includes(b))
    /** The buttons of a command as the real one is told to name them: a switch with what it should become. */
    const way = (c) => (many() ? c.clicks.map((id) => (SWITCHES.has(id) ? `turn ${c.turn} ${names[id]}` : names[id])) : [...c.clicks])
    const ask = (wait) => {
      if (todo[0] !== 'Nowhere' && !there(todo[0])) return refuse(`the list it was given has no button ${todo[0]}`)
      asked = `call-${++calls}`
      const args = many() ? { buttons: todo } : { id: todo[0] }
      if (!many()) todo = todo.slice(1)
      else if (todo.includes('Nowhere')) {
        const left = todo.slice(todo.indexOf('Nowhere') + 1)
        todo = habit === 'stumble' ? left : []
        rest = habit === 'stumble' ? [] : left
      } else todo = []
      send({ toolCall: { functionCalls: [{ id: asked, name: 'click', args }] } }, wait)
    }
    /** Says something, and is done. */
    const say = (text, lasts = 0) => {
      const end = 100 + lasts
      const chunk = () => ws.send(Buffer.from(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] } } })))
      for (let at = 100; at <= end; at += 200) talk.push(setTimeout(chunk, at))
      talk.push(send({ serverContent: { outputTranscription: { text } } }, 105))
      talk.push(send({ serverContent: { generationComplete: true } }, end + 20))
      talk.push(send({ usageMetadata: { promptTokenCount: (size += 100) } }, end + 30))
      talk.push(send({ serverContent: { turnComplete: true } }, end + 40))
      setTimeout(() => { if (now() >= talk.end - 5) talk = [] }, end + 45)
      talk.end = now() + end + 45
    }
    const now = () => performance.now()
    const hush = () => {
      if (!talk.length) return
      talk.forEach(clearTimeout)
      talk = []
      send({ serverContent: { interrupted: true } })
      send({ serverContent: { turnComplete: true } })
    }
    /** A request that takes a place in the walk: the habits are for these. */
    const request = (buttons) => {
      habit = does[++turn]
      rest = []
      todo = buttons
      if (habit === 'wrong') todo = [many() ? wish(shown().findLast((b) => wish(b).name !== wish(todo[0]).name)).name : shown().findLast((b) => b !== todo[0])]
      if (['stumble', 'gives-up', 'deaf', 'refuses'].includes(habit) && many()) todo.splice(-1, 0, 'Nowhere')
      if (habit === 'early') rest = [todo.pop()]
      if (habit === 'twice') rest = [todo.at(-1)]
      // “turn<ctrl94>…<ctrl95> on Bluetooth”, or before a name of one word: both came from the real one.
      if (habit === 'thinks' && many()) todo.push(todo.pop().replace(/^(turn\b)?/, '$1<ctrl94>thought\n*   Click “Back”, then the switch.\n<ctrl95>'))
      ask(think)
    }
    const read = (words) => {
      if (words.includes('\nButtons: ')) list = words
      if (/^(Not finished|One check)\. The person asked: “/.test(words)) {
        todo = rest
        rest = []
        return todo.length ? ask(think) : say('Done')
      }
      const wanted = /^Click “(.*)”\.$/s.exec(words)?.[1]
      if (wanted) return request([wanted])
      const c = COMMANDS.find((c) => (words === c.say || words.endsWith(`The person asks: “${c.say}”`)) && way(c).length && there(way(c)[0]))
      if (!c) return refuse(`a sentence it does not know: ${words}`)
      request(way(c))
    }
    const heard = () => {
      if (real()) {
        send({ serverContent: { inputTranscription: { text: `Click ${says}.` } } })
        return request([says])
      }
      const command = COMMANDS[turn % COMMANDS.length]
      send({ serverContent: { inputTranscription: { text: command.say } } })
      request(way(command))
    }

    ws.on('message', (data) => {
      const m = JSON.parse(data.toString())
      if (m.standIn) { says = m.standIn.says; return }
      if (!setup) {
        const s = m.setup
        if (!s?.model?.startsWith('models/') || s.generationConfig?.responseModalities?.[0] !== 'AUDIO') return refuse('the first message must be a setup')
        if (s.tools?.[0]?.functionDeclarations?.[0]?.name !== 'click') return refuse('no click tool')
        setup = s
        list = s.systemInstruction.parts[0].text
        return send({ setupComplete: {} })
      }
      const vad = setup.realtimeInputConfig.automaticActivityDetection
      if (m.toolResponse) {
        const r = m.toolResponse.functionResponses[0]
        if (r.id !== asked) return refuse('an answer to a call that was not made')
        if (!r.response.result.includes('The buttons are the same as before.')) list = r.response.result
        if (todo.length) return ask(next)
        if (habit === 'twice' && rest.length) { todo = rest; rest = []; return ask(next) }
        const lost = rest.length && r.response.result.includes('There is no button')
        return say(lost ? 'I am sorry, but I cannot find that button. What would you like me to do?' : 'Done', lost ? 3000 : 0)
      }
      if (m.clientContent) {
        const t = m.clientContent.turns?.[0]
        if (t?.role !== 'user' || !t.parts?.[0]?.text || m.clientContent.turnComplete !== true) return refuse('a turn that is not a whole turn of the user')
        if (habit === 'deaf') return
        if (habit === 'refuses') return refuse('it does not take a whole turn')
        hush()
        return read(t.parts[0].text)
      }
      const input = m.realtimeInput
      if (!input) return refuse('unknown message')
      if ((input.activityStart || input.activityEnd) && !vad.disabled) return refuse('activity signals while automatic detection is on')
      if (Object.keys(input).length !== 1) return refuse('more than one thing in one message')
      if (input.activityStart) { if (open) return refuse('a second start'); open = true }
      if (input.activityEnd) {
        if (!open) return refuse('an end without a start')
        open = false
        return heard()
      }
      if (input.text) {
        if (open) return refuse('text inside an activity: nobody tried that')
        // It does not interrupt: what is being said is said to the end first.
        setTimeout(() => read(input.text), talk.length ? Math.max(0, talk.end - now()) : 0)
      }
      if (input.audio) {
        if (input.audio.mimeType !== 'audio/pcm;rate=16000') return refuse('wrong sound format')
        if (vad.disabled) return open ? undefined : refuse('sound outside an activity')
        const b = Buffer.from(input.audio.data, 'base64')
        for (let i = 0; i + 320 <= b.length; i += 320) {
          let top = 0
          for (let j = i; j < i + 320; j += 2) top = Math.max(top, Math.abs(b.readInt16LE(j)))
          if (top > 300) { speaking = true; quietMs = 0 }
          else if (speaking && (quietMs += 10) >= vad.silenceDurationMs) { speaking = false; quietMs = 0; heard() }
        }
      }
    })
  })
  return { url: `ws://127.0.0.1:${server.address().port}/`, stop: () => server.close() }
}
