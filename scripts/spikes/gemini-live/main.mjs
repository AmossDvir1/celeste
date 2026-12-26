// The test itself, inside Electron: the window, the walk through the commands, and the stopwatch. Started by run.mjs.
import { app, BrowserWindow, ipcMain } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { Ear } from './ear.mjs'
import { GOOGLE, Live, setupFor } from './live.mjs'
import { matchName, pick, plain, read, wish, withoutThinking } from './names.mjs'
import { Bar, Person, Stopped, TalkKey } from './person.mjs'
import { after, already, describe, nameButtons, SCREENS, SWITCHES, WALKS } from './screens.mjs'
import { speak } from './voice.mjs'

const o = JSON.parse(process.env.SPIKE_OPTIONS)
const key = process.env.GEMINI_API_KEY
const here = import.meta.dirname
const now = () => performance.now()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ms = (n) => (n === undefined ? '-' : `${Math.round(n)}`)
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : undefined }

const GIVE_UP_MS = 10_000 // answerWithinMs in the plan
const MOST_ASKS = 3 // how often one request is asked about again
const TOKENS_A_MINUTE = 45_000 // Google says 65,000 for a free key, and does not say how it counts them
const INSTRUCTIONS = {
  one: [
    'You operate a window for a person who speaks to you. You cannot see the window: you are given its buttons as text, each with a number.',
    'When the person asks for something, call click with the number of the right button straight away. Do not speak first.',
    'Each click returns the buttons that are on the screen afterwards. If the request needs more clicks, keep clicking, one button at a time, until it is done.',
    'Use only numbers from the latest list. When the request is done, say only “Done”.'
  ].join(' '),
  many: [
    'You operate a window for a person who speaks to you. You cannot see the window: you are told the names of the buttons on the screen.',
    'When the person has asked for something, first work out the whole way to the end of it. Then call click once, with every button on that way, in order. Do not speak first.',
    'Only the first button has to be on the screen now. Name the later ones before you have seen them, as the person calls them: each is clicked as soon as it appears, and a name that is not on the screen is never clicked. Do not click one button to see what comes next: every extra call makes the person wait.',
    'For example, “open the library, pick jazz and play it” is one call: click with buttons ["Library", "Jazz", "Play"].',
    'A screen is left with its “Back” button, once for each screen that has to be left.',
    'A switch is shown with its state, such as “Shuffle (switch, off)”. Give it with what it should become: “turn on Shuffle” or “turn off Shuffle”. It is clicked only when it is not so already.',
    'If a button was not there, the clicking stops and you are told what is on the screen: go on from there with one call for all that is left.',
    'A request is done only when all of it is done. Click nothing that was not asked for. When it is done, say only “Done”.'
  ].join(' ')
}
/** What is on the screen, as the model is told. */
const shown = () => (o.steps === 'many' ? nameButtons(screen, on) : describe(screen, rects))
const REMINDER = o.steps === 'many' ? '\nIf part of the request is left, call click now with all the buttons that are left. If not, say “Done”.' : ''
const COMMANDS = WALKS[o.walk]

app.setPath('userData', o.profile)

// --- the window --------------------------------------------------------------------------------------

let win
let screen = 'home'
let on = []
let rects = {}
const once = (channel, limit) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ipcMain.off(channel, got); reject(new Error(`The test window did not answer (${channel})`)) }, limit)
    const got = (_e, value) => { clearTimeout(timer); resolve(value) }
    ipcMain.once(channel, got)
  })

async function show(next, lit = on) {
  screen = next
  on = lit
  const shown = once('shown', 5000)
  win.webContents.send('show', { screen: SCREENS[screen], on })
  rects = await shown
}

/** A real mouse click, given to this window only: the pointer on the screen does not move. The two waits are those of Celeste's own click (act() in src/main/desktop/service.ts). `turn`: a switch that is so already is left alone. */
async function click(id, turn) {
  const next = after(screen, id)
  if (!next) return { ok: false }
  if (turn && already({ turn }, id, on)) return { ok: true, already: true }
  const { x, y } = rects[id]
  const landed = once('clicked', 2000).then((hit) => ({ hit, at: now() }))
  win.webContents.sendInputEvent({ type: 'mouseMove', x, y })
  await sleep(40)
  win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
  await sleep(25)
  win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  const { hit, at } = await landed
  if (hit !== id) throw new Error(`Aimed at button ${id}, hit ${hit}`)
  await show(next, next !== screen ? on : on.includes(id) ? on.filter((i) => i !== id) : [...on, id])
  return { ok: true, at }
}

/** The one button on the screen with this name, or undefined: a name that fits none, or two, is never guessed at. */
function named(name) {
  const same = SCREENS[screen].items.filter((i) => i.name.toLowerCase() === String(name).trim().toLowerCase())
  return same.length === 1 ? same[0].id : undefined
}

/** What the model works on: the make-believe window, which is really clicked, or a real program, in which nothing is clicked at all. */
const testWindow = {
  shown,
  again: shown,
  find: (w) => {
    if (o.steps !== 'many') return { id: w }
    const { name, turn } = wish(w)
    const whole = named(w) // a button that is really called “Turn on …” comes first
    const id = whole ?? named(name)
    return id && { id, turn: whole ? undefined : turn }
  },
  click,
  goesBack: true,
  /** Whether the window is where the next request begins, with the switches as they should be. */
  at: (from, should) => screen === from && [...SWITCHES].every((id) => on.includes(id) === should.includes(id)),
  start: show
}
const realProgram = (app, names) => ({
  shown: () => `Window: ${app}\nButtons, one on each line:\n${names.join('\n')}`,
  again: () => 'The buttons are the same as before.',
  find: (w) => { const id = matchName(w, names) ?? matchName(wish(w).name, names); return id && { id } },
  click: async () => ({ ok: true, at: now() }), // only the name is checked
  goesBack: false, // it never went anywhere
  at: () => true,
  start: async () => {}
})

// --- one conversation --------------------------------------------------------------------------------

const events = []
const used = [] // tokens, as Google counts them, and when
let conversations = 0
let askHow = 'turn' // plain, once Google has refused a turn
let ear = null
let bar = null
let person = null

/** What the person asked, as far as it is known: the test's own sentence, or what Gemini heard. */
const quote = (run) => { const w = (run.text ?? run.heard).trim(); return w ? `The person asked: “${w}”. ` : '' }

/** Clicks the buttons of one answer in turn. The clicks go into `run`; the text is what the model is told. `run.left`: why the request may not be done yet. */
async function press(place, run, args, askedAt) {
  if (!run) return 'That request is over. Nothing was clicked.'
  run.left = undefined
  const done = []
  const wanted = o.steps === 'many' ? (args?.buttons ?? []).map(withoutThinking) : [Number(args?.id)]
  if (o.steps === 'many' && wanted.some((w, i) => w !== String(args.buttons[i]))) run.thinking++
  // The ear on this PC was first with this button: it is not clicked twice.
  if (run.by === 'ear' && !run.agreed) {
    if (wish(wanted[0]).name.toLowerCase() !== run.ear.name.toLowerCase()) {
      run.disagreed = wanted
      return `“${run.ear.name}” was clicked already.\n${place.again()}${REMINDER}`
    }
    run.agreed = true
    done.push(wanted.shift())
  }
  for (const w of wanted) {
    const it = place.find(w)
    const r = it ? await place.click(it.id, it.turn) : { ok: false }
    if (!r.ok) {
      run.missing.push(w)
      if (o.steps === 'many') run.left = 'missing'
      return `${done.length ? `Clicked: ${done.join(', ')}. ` : ''}There is no button ${o.steps === 'many' ? `“${w}”` : w} on this screen.\n${place.again()}\n${o.steps === 'many' ? quote(run) : ''}${REMINDER.trim()}`
    }
    if (r.already) run.already.push(it.id)
    else run.clicks.push({ id: it.id, askedAt, at: r.at })
    done.push(o.steps !== 'many' || !SWITCHES.has(it.id) ? w : r.already ? `not “${wish(w).name}”, which is ${it.turn} already` : `${wish(w).name} (now ${on.includes(it.id) ? 'on' : 'off'})`)
  }
  // It cannot see where it ends up, and sometimes stops one screen too early.
  if (o.steps === 'many' && place.goesBack && wanted.length && plain(wish(wanted.at(-1)).name) === 'back') run.left = 'back'
  return `Clicked${o.steps === 'many' ? `: ${done.join(', ')}` : ''}.\n${place.again()}${REMINDER}`
}

/** Asks about the same request once more, with all that is needed to go on: the words, and what is on the screen now. Not a memory of old screens. */
function askAgain(live, place, run, why, how) {
  const last = run.asks.at(-1)
  // An answer that is still being said ends too, and that end is not the answer to this.
  const old = last && !last.over && last.answerMs === undefined ? last.old : run.doneAt ? 0 : 1
  const text = why === 'missing'
    ? `Not finished. ${quote(run)}A button you named was not there.\n${place.again()}\nCall click now with all the buttons that are left. Only if nothing is left, say “Done”.`
    : `One check. ${quote(run)}\n${place.again()}\nIs this the screen the person wanted to end on? If yes, say only “Done”. If not, call click now with all the buttons that are left.`
  run.asks.push({ why, how, old, at: how === 'plain' ? live.write(text) : live.interrupt(text) })
  run.left = run.spokeAt = run.doneAt = undefined
}

const setup = (mode, place) => setupFor({ model: o.model, mode, steps: o.steps, silence: o.silence, instruction: `${INSTRUCTIONS[o.steps]}\n\nOn the screen now:\n${place.shown()}` })

/** Opens a conversation that starts on the screen shown now. `run` is the command being timed; the listeners write into it. */
async function open(mode, holder, place) {
  let work = Promise.resolve()
  holder.failed = null
  // One thing at a time in the window, whoever asked for it.
  holder.queue = (job) => {
    holder.busy++
    work = work.then(job).catch((err) => { holder.failed = err }).finally(() => { holder.busy-- })
  }
  const live = new Live({
    url: o.url ?? GOOGLE,
    key,
    setup: setup(mode, place),
    on: {
      log: (type, detail) => {
        events.push({ at: Math.round(now()), mode: holder.mode, say: holder.run?.say, type, detail })
        if (type !== 'usage') return
        used.push({ at: now(), tokens: detail.promptTokenCount })
        if (holder.run) holder.run.prompt = detail.promptTokenCount
      },
      heard: (text) => { if (holder.run) holder.run.heard += text },
      speaking: (at) => { if (holder.run) holder.run.spokeAt ??= at },
      said: (text) => { if (holder.run) holder.run.said += text },
      turnDone: (at) => {
        const run = holder.run
        const ask = run?.asks.at(-1)
        if (ask?.old) ask.old = 0
        else if (run) {
          run.doneAt = at
          if (ask) ask.over = true
        }
      },
      toolCall: (calls, at) => {
        const run = holder.run
        if (run) {
          run.doneAt = undefined
          run.geminiAt ??= at
          run.answers++
          const ask = run.asks.at(-1)
          if (ask) {
            ask.old = 0
            ask.answerMs ??= Math.round(at - ask.at)
          }
        }
        holder.queue(async () => {
          const responses = []
          for (const c of calls) responses.push({ id: c.id, name: c.name, response: { result: await press(place, run, c.args, at) } })
          if (run) run.spokeAt = undefined // what it says from now on is said with the answer in hand
          live.answer(responses)
        })
      }
    }
  })
  const setupMs = await live.ready
  conversations++
  if (mode === 'free') live.listen()
  return { live, setupMs }
}

/** The three ways to give a command. Each tells when it ended: the last word, the keys let go, or Enter. Null when the person skipped it. */
const GIVE = {
  async computer({ live, holder, run, voice }) {
    const listening = live.mode === 'key' ? ear : null
    // Both listen at once. The ear takes a request that is one button by its name; Gemini takes the rest, and nothing waits for the ear.
    listening?.start().then((h) => {
      run.ear = h
      if (h.take) holder.queue(async () => {
        const id = run.geminiAt ? undefined : named(h.name)
        if (id === undefined) return
        const r = await click(id)
        run.by = 'ear'
        run.clicks.push({ id, askedAt: h.at, at: r.at })
      })
    })
    return { ended: await live.say(voice, listening) }
  },
  person: ({ live, view }) => person.say(live, view),
  // After a miss the window is put where the next request begins. Then the new names go along with the words, as Celeste would send them.
  write: async ({ live, run, place, moved }) => ({ ended: live.write(moved ? `The window was changed by hand. On the screen now:\n${place.shown()}\n\nThe person asks: “${run.text}”` : run.text) })
}

/** Gives one command and waits until the model has finished with it. */
async function time({ live, holder, place, command, wanted, moved, way, voice, view }) {
  const run = (holder.run = { say: command.say, text: way === 'write' ? (command.write ?? command.say) : undefined, heard: '', said: '', clicks: [], already: [], missing: [], asks: [], answers: 0, thinking: 0, by: 'gemini', left: undefined, spokeAt: undefined, doneAt: undefined })
  win.webContents.send('say', `“${command.say}”`)
  const given = await GIVE[way]({ live, holder, run, place, moved, voice, view })
  if (!given || given.lost) {
    holder.run = undefined
    return { say: command.say, skipped: !given, lost: !!given?.lost }
  }
  const wordsEnded = given.ended
  const enough = () => run.clicks.length >= wanted.length
  for (;;) {
    await sleep(20)
    if (bar?.stopped) throw new Stopped()
    if (holder.failed) throw holder.failed
    const ask = run.asks.at(-1)
    if (live.closed) {
      // Nobody has tried yet whether this model takes a whole turn. If it does not, that costs this one request and not the whole test.
      if (ask?.how !== 'turn' || ask.answerMs !== undefined || !live.closed.includes('code 1007')) throw new Error(live.closed)
      console.log(`  (Google refused the question, so the next ones go as plain text. ${live.closed})`)
      askHow = 'plain'
      break
    }
    if (now() > (ask?.at ?? wordsEnded) + GIVE_UP_MS) break
    if (holder.busy) continue
    if (run.asks.length < MOST_ASKS) {
      // A name was not there and it talks instead of going on: that is giving up, and nobody waits for the end of the speech.
      if (run.left && (run.doneAt || (run.left === 'missing' && run.spokeAt))) { askAgain(live, place, run, run.left, askHow); continue }
      // No answer at all to that way of asking: once more as plain text.
      if (ask?.how === 'turn' && ask.answerMs === undefined && !ask.over && now() - ask.at > 2500) { askAgain(live, place, run, ask.why, 'plain'); continue }
    }
    // The model said it is finished: a moment more in case another click comes, longer when clicks are missing.
    if (run.doneAt && now() - run.doneAt > (enough() ? 300 : 3000)) break
    if (enough() && !run.doneAt && now() - Math.max(run.clicks.at(-1).at, ask?.at ?? 0) > 6000) break
  }
  holder.run = undefined
  const [first, ...rest] = run.clicks
  return {
    say: command.say,
    heard: run.heard.trim(),
    said: run.said.trim(),
    right: run.clicks.length === wanted.length && run.clicks.every((c, i) => c.id === wanted[i]),
    clicked: run.clicks.map((c) => c.id),
    wanted,
    kind: command.already ? 'already' : /\bhome\b/i.test(command.say) ? 'home' : command.turn === 'off' ? 'off' : 'rest',
    wasSo: run.already, // switches that were left alone, because they were as asked already
    notThere: run.missing,
    asks: run.asks.map((a) => ({ why: a.why, how: a.how, answerMs: a.answerMs, after: Math.round(a.at - wordsEnded) })),
    moved,
    thinking: run.thinking, // in how many answers its own thinking was cut out of a name; the answer as it came is in `events`
    answers: run.answers,
    // As Gemini counts it. A request that took several answers is counted once for each of them.
    prompt: run.prompt,
    by: first && run.by,
    ear: run.ear && { ms: run.ear.at - wordsEnded, sure: run.ear.sure, whole: run.ear.whole, text: run.ear.text, words: run.ear.words, take: run.ear.take },
    // The ear clicked something Gemini did not ask for, or Gemini asked for nothing: the two no longer know the same screen.
    apart: run.by === 'ear' && !run.agreed,
    geminiMs: run.geminiAt && run.geminiAt - wordsEnded,
    clickMs: first?.at && first.at - wordsEnded,
    nextMs: rest.map((c, i) => c.at - run.clicks[i].at),
    allMs: first && run.clicks.at(-1).at - wordsEnded,
    // Of a person: how long they held the keys, how long after their last word they let go, whether they let go in the middle of it.
    ...(way === 'person' && { spokenMs: given.spokenMs, lateMs: given.lateMs, cut: given.cut, loudest: given.loudest, disturbed: given.disturbed })
  }
}

/** One walk through the commands, in as few conversations as it takes. What is known goes into `done` at once, so nothing is lost when it stops. */
const newHolder = () => ({ busy: 0, run: undefined, failed: null, live: undefined, mode: undefined })
async function walk(done, { place, commands, way, voices, view, holder = newHolder(), keep = false }) {
  const { mode, results } = done
  let should = [] // the switches that would be on if all had gone right
  let again = false
  holder.mode = mode
  try {
    for (let i = 0; i < commands.length; i++) {
      const command = commands[i]
      if (bar?.stopped) throw new Stopped()
      // A wrong click can leave the window somewhere else. Then it is put where this request begins, and Gemini is told: in writing with the
      // words, so the conversation goes on (Google seems to count conversations); by voice in a new one.
      let moved = false
      if (!holder.live || holder.live.closed || results.at(-1)?.apart || !place.at(command.from, should)) {
        await place.start(command.from, should)
        moved = way === 'write' && !!holder.live && !holder.live.closed
        if (!moved) {
          holder.live?.close()
          const opened = await open(mode, holder, place)
          holder.live = opened.live
          done.setupMs ??= opened.setupMs
        }
      }
      const live = holder.live
      const wanted = command.clicks.filter((id) => !already(command, id, should))
      if (mode === 'key' && way === 'computer') ear?.names(SCREENS[screen].items.map((b) => b.name))
      if (way !== 'person') { await sleep(700); await pace() } // a breath between two commands
      else if (o.pretend) live.tellStandIn(command.say)
      const v = way === 'person' ? view(command, i) : undefined
      const r = await time({ live, holder, place, command, wanted, moved, way, voice: voices?.[i], view: again ? { ...v, small: 'The connection had ended while you waited. Please say it once more.' } : v })
      again = r.lost
      if (again) { i--; continue }
      for (const id of command.clicks.filter((id) => SWITCHES.has(id))) should = command.turn === 'on' ? [...new Set([...should, id])] : should.filter((s) => s !== id)
      if (r.skipped) { results.push(r); console.log(`  --   skipped  ${r.say}`); continue }
      console.log(`  ${r.right ? 'ok  ' : 'MISS'} ${ms(r.clickMs).padStart(5)} ms  ${r.by === 'ear' ? '(on this PC) ' : ''}${r.say}${r.nextMs.length ? `   all ${r.clicked.length} clicks: ${ms(r.allMs)} ms, ` : '   '}${r.answers} answer${r.answers === 1 ? '' : 's'}, prompt ${r.prompt ?? '-'}${r.asks.map((a) => (a.why === 'missing' ? ', asked again' : ', checked')).join('')}${r.wasSo.length ? ', was so already' : ''}${r.thinking ? ', its thinking cut out of a name' : ''}${r.right ? '' : `   clicked ${JSON.stringify(r.clicked)}, wanted ${JSON.stringify(r.wanted)}${r.notThere.length ? `, not there ${JSON.stringify(r.notThere)}` : ''}${way === 'write' ? '' : `, heard “${r.heard}”`}, it said “${r.said}”`}`)
      results.push(r)
      if (way !== 'person') continue
      if (r.right) { bar.state('right'); await sleep(500); continue }
      const what = await ask({ ...v, state: '', big: 'That did not go right', small: `Gemini heard: “${r.heard || 'nothing'}”. It chose: ${[...r.clicked.map((c) => (typeof c === 'number' ? NAMES_OF[c] : c)), ...r.notThere].join(', ') || 'nothing'}. Wanted: ${r.wanted.map((c) => (typeof c === 'number' ? NAMES_OF[c] : c)).join(', ')}.`, buttons: [{ id: 'go', label: 'Go on' }, { id: 'mine', label: 'I said it wrong, do not count it' }, STOP] }, 'go')
      if (what === 'mine') r.mine = true
    }
  } finally {
    if (!keep) holder.live?.close()
  }
}
/** Waits until the last minute has room for another request: a run that Google stops half way is a lost run. */
async function pace() {
  const lately = () => used.filter((u) => now() - u.at < 60_000).reduce((n, u) => n + u.tokens, 0)
  while (lately() + (used.at(-1)?.tokens ?? 0) > TOKENS_A_MINUTE) {
    if (bar?.stopped) throw new Stopped()
    await sleep(250)
  }
}
const NAMES_OF = Object.fromEntries(Object.values(SCREENS).flatMap((s) => s.items.map((i) => [i.id, i.name])))
const STOP = { id: 'stop', label: 'Stop the test' }
/** Asks the person in the bar. When a person is only pretended, `auto` is the answer. */
const ask = async (view, auto) => {
  if (!o.pretend) return bar.ask(view)
  bar.show(view)
  await sleep(150)
  return auto
}

// --- real programs ------------------------------------------------------------------------------------

const programs = []

async function realPrograms({ count, ways }, key, api) {
  const small = 'Choose one with nothing private in it: the names of its buttons, and of the rows in its lists, go to Google. Nothing in it will be clicked.'
  while (programs.length < count) {
    const part = `Real programs · ${programs.length + 1} of ${count}`
    const open = api.list().filter((w) => w.pid !== process.pid && !(w.app === 'explorer' && w.title === 'Program Manager'))
    const chosen = await ask({ part, big: 'Which program next?', small, list: open.map((w) => ({ id: `w${w.id}`, label: `${w.app}: ${w.title}` })), buttons: [{ id: 'again', label: 'Look again' }, { id: 'enough', label: 'That is enough' }, STOP] }, `w${open.find((w) => o.pretend && w.title.includes(o.pretend.window))?.id}`)
    if (chosen === 'enough') break
    const w = open.find((x) => `w${x.id}` === chosen)
    if (!w) { if (o.pretend) throw new Error('The window to pretend with is not open'); continue }
    bar.show({ part, big: `Reading the names in ${w.app}…`, small: '', buttons: [STOP] })
    if (!o.pretend) api.focus(w.id)
    const { items, facts } = await read(api, w.id, bar.handle)
    const names = items.map((i) => i.name)
    const p = { app: w.app, ...facts, sent: 0, walks: [] }
    console.log(`\n${w.app}: ${facts.found} buttons and the like, ${facts.noName} without a name, ${facts.sameName} with a name that another has too, read in ${facts.readMs} ms${facts.settledMs ? ` (${facts.firstCount} at first, all of them after ${facts.settledMs} ms)` : ''}`)
    // Ten for each way, and never the same ones: the second time Gemini would know what is asked for.
    const chosenNames = pick(items, 10 * ways.length)
    if (!chosenNames.length) {
      programs.push(p)
      await ask({ part, big: `No names to ask for in ${w.app}`, small: `It has ${facts.found} buttons and the like, ${facts.noName} without a name. That is a result too.`, buttons: [{ id: 'go', label: 'Go on' }, STOP] }, 'go')
      continue
    }
    const yes = await ask({ part, big: `Send ${names.length} names to Google?`, small: `Such as: ${names.slice(0, 12).join(' · ')}`.slice(0, 260), buttons: [{ id: 'send', label: 'Yes, send them' }, { id: 'other', label: 'No, another program' }, STOP] }, 'send')
    if (yes !== 'send') continue
    programs.push(p)
    p.sent = names.length
    if (ways.includes('person')) p.tap = await person.tap({ part })
    const holder = newHolder() // one conversation for the whole program
    for (const [n, way] of ways.entries()) {
      const commands = chosenNames.filter((_, i) => i % ways.length === n).map((name) => ({ say: name, write: `Click “${name}”.`, clicks: [name] }))
      if (!commands.length) continue
      const done = { program: w.app, mode: way === 'write' ? 'write' : 'key', way, results: [] }
      p.walks.push(done)
      console.log(way === 'write' ? ' In writing' : way === 'person' ? ' Your voice' : ' The voice of Windows')
      if (way !== 'person') bar.show({ part, big: 'Nothing to do for a moment', small: `The test asks for ${commands.length} of the buttons by itself.`, buttons: [STOP] })
      await walk(done, {
        place: realProgram(w.app, names),
        commands,
        way,
        holder,
        keep: n < ways.length - 1,
        voices: way === 'computer' ? speak(commands.map((c) => `Click ${c.say}`), join(o.profile, 'voice')) : undefined,
        view: (c, i) => ({ part: `${part} · ${i + 1} of ${commands.length}`, big: `Ask for: ${c.say}`, small: `Hold ${key.label} and say it your own way, such as “click …”. Then let go. Nothing is really clicked.` })
      })
    }
  }
}

// --- all of it ---------------------------------------------------------------------------------------

const NAMES = { key: 'Holding a key', free: `Hands-free (${o.silence} ms of silence)`, write: 'In writing', person: 'Your own voice' }
const nameOf = (w) => (w.way === 'person' ? 'person' : w.mode)
const KINDS = { home: 'going home', off: 'turning something off', already: 'asking for what is already so', rest: 'the others' }
/** What counts: not what was skipped, nor what the person says they said wrong. */
const counted = (list) => list.filter((r) => !r.skipped && !r.mine)

function summary(walks) {
  const lines = ['', `${''.padEnd(34)}${'median'.padStart(9)}${'fastest'.padStart(9)}${'slowest'.padStart(9)}`]
  const row = (name, list) => lines.push(`${name.padEnd(34)}${[median(list), Math.min(...list), Math.max(...list)].map((n) => `${ms(n)} ms`.padStart(9)).join('')}`)
  for (const mode of [...new Set(walks.map(nameOf))]) {
    // Only right clicks are timed: a fast wrong click is not fast.
    const given = walks.filter((w) => nameOf(w) === mode).flatMap((w) => w.results)
    const all = counted(given)
    const right = all.filter((r) => r.right)
    lines.push(`${NAMES[mode]}: ${right.length} of ${all.length} commands right. Counted from ${{ person: 'letting go of the keys', write: 'Enter' }[mode] ?? 'the last word'}${given.length > all.length ? `. Left out: ${given.length - all.length} (skipped, or said wrong)` : ''}`)
    if (['person', 'write'].includes(mode) && all.length) lines.push(`  That is ${Math.round((right.length / all.length) * 100)}%. The plan goes on from 90%`)
    for (const [kind, name] of Object.entries(KINDS)) {
      const same = all.filter((r) => r.kind === kind)
      if (same.length) lines.push(`    ${name.padEnd(44)}${same.filter((r) => r.right).length} of ${same.length}`)
    }
    const again = (why, name) => {
      const some = all.filter((r) => r.asks.some((a) => a.why === why))
      const on = some.filter((r) => r.asks.some((a) => a.why === why && a.answerMs !== undefined))
      if (some.length) lines.push(`  ${name}: ${some.length} requests. It clicked more after ${on.length} of them, and ${on.filter((r) => r.right).length} of those ended right`)
    }
    again('missing', 'Asked again, because a button was not there')
    again('back', 'Checked, because it ended with going back')
    const thought = all.filter((r) => r.thinking)
    if (thought.length) lines.push(`  Its own thinking cut out of a name: ${thought.length} requests, and ${thought.filter((r) => r.right).length} of those ended right`)
    if (mode === 'person' && all.length) {
      row('  keys let go after the last word', all.map((r) => r.lateMs))
      const cut = all.filter((r) => r.cut)
      if (cut.length) lines.push(`  Keys let go before the word was over: ${cut.length} times (${cut.filter((r) => r.right).length} of them right anyway)`)
    }
    if (!right.length) continue
    row('  to the first click', right.map((r) => r.clickMs))
    const here = right.filter((r) => r.by === 'ear')
    const there = right.filter((r) => r.by === 'gemini')
    if (here.length) {
      row(`    ${here.length} heard on this PC`, here.map((r) => r.clickMs))
      if (there.length) row(`    ${there.length} left to Gemini`, there.map((r) => r.clickMs))
    }
    const asked = right.filter((r) => r.geminiMs)
    if (asked.length) row('  Gemini and network alone', asked.map((r) => r.geminiMs))
    const next = right.flatMap((r) => r.nextMs)
    if (next.length) row('  from one click to the next', next)
    for (const n of [2, 3, 4]) {
      const same = right.filter((r) => r.wanted.length === n)
      if (same.length) row(`  all clicks, when it takes ${n}`, same.map((r) => r.allMs))
    }
    const several = all.filter((r) => r.wanted.length > 1)
    lines.push(`  Requests of several clicks done in one answer: ${several.filter((r) => r.right && r.answers === 1).length} of ${several.length}`)
    // Only requests of one answer: the count of the others holds the same conversation more than once.
    const sizes = all.filter((r) => r.answers === 1 && r.prompt)
    if (sizes.length > 1) lines.push(`  Prompt: ${sizes[0].prompt} tokens at first, ${sizes.at(-1).prompt} at the end (Gemini took ${ms(sizes[0].geminiMs)} and ${ms(sizes.at(-1).geminiMs)} ms)`)
  }
  return lines.join('\n')
}

const WORDS = { window: 'another window came in front', menu: 'a menu opened', keyboard: 'the keyboard moved', language: 'the language of the keyboard changed' }

function programSummary() {
  const lines = ['', 'Real programs (nothing was clicked)']
  for (const p of programs) {
    const share = p.found ? Math.round((p.noName / p.found) * 100) : 0
    const first = p.walks.flatMap((w) => w.results).find((r) => r.answers === 1 && r.prompt)
    lines.push(`${p.app}: ${p.found} buttons and the like, ${p.noName} without a name (${share}%)${first ? `, ${p.sent} names sent, ${first.prompt} tokens` : ''}`)
    for (const w of p.walks) {
      const all = counted(w.results)
      const right = all.filter((r) => r.right)
      const second = right.filter((r) => r.asks.length).length
      if (all.length) lines.push(`  ${NAMES[nameOf(w)].padEnd(16)}${right.length} of ${all.length} right${second ? ` (${second} only after asking again)` : ''}${right.length ? `, first answer after ${ms(median(right.map((r) => r.geminiMs)))} ms` : ''}`)
    }
    const held = p.walks.flatMap((w) => w.results).filter((r) => r.disturbed)
    if (p.tap) lines.push(`  A tap of the keys: ${p.tap.disturbed.map((k) => WORDS[k]).join(', ') || 'nothing happened in the program'}`)
    if (held.length) lines.push(`  Holding them ${held.length} times: ${Object.keys(WORDS).map((k) => [k, held.filter((r) => r.disturbed.includes(k)).length]).filter(([, n]) => n).map(([k, n]) => `${WORDS[k]} (${n})`).join(', ') || 'nothing happened in the program'}`)
  }
  return lines.join('\n')
}

/** Presses the talk key for real (F24, which no keyboard here has), so the check runs through the same path as a person. */
function pretendToPress(key, what) {
  const [vk] = key.vks
  setTimeout(() => {
    key.press(vk, 0, 0, 0)
    setTimeout(() => key.press(vk, 0, 2, 0), what === 'tap' ? 120 : 1500)
  }, 150)
}

async function main() {
  const out = join(here, '..', '..', '.output', 'gemini-live')
  mkdirSync(out, { recursive: true })
  const needs = (way) => o.parts.some((p) => p.ways.includes(way))
  const voices = needs('computer') ? speak(COMMANDS.map((c) => c.say), join(out, 'voice')) : undefined
  if (o.ear) {
    ear = new Ear(join(out, 'ear'))
    await ear.ready
  }

  win = new BrowserWindow({ width: 640, height: 480, show: false, autoHideMenuBar: true, webPreferences: { preload: join(here, 'preload.cjs'), sandbox: true, backgroundThrottling: false } })
  win.on('closed', () => { console.log('The test window was closed, so the test stopped.'); app.exit(1) })
  await win.loadFile(join(here, 'window.html'))
  win.showInactive() // does not take the keyboard away from what the person is doing

  const walks = []
  let problem = null
  let talk = null
  try {
    let api = null
    if (needs('person') || o.parts.some((p) => p.programs)) {
      bar = new Bar()
      await bar.open({ microphone: needs('person') })
      if (needs('person')) console.log(`Microphone: ${bar.microphone.name}`)
      talk = new TalkKey(o.keys, { pretend: !!o.pretend })
      if (talk.taken.length) console.log(`${talk.taken.join(' and ').replaceAll('Control', 'Ctrl')} is already used by another program, so the keys are ${talk.label}.`)
      if (o.parts.some((p) => p.programs)) api = createRequire(import.meta.url)(o.windowsApi).createWindowsApi()
      person = new Person({ bar, key: talk, pretend: o.pretend && pretendToPress })
    }
    for (const [n, part] of o.parts.entries()) {
      const title = o.parts.length > 1 ? `Part ${n + 1} of ${o.parts.length} · ` : ''
      if (part.programs) {
        win.hide()
        person.api = api
        await realPrograms(part, talk, api)
        continue
      }
      for (let round = 1; round <= part.rounds; round++) {
        for (const way of part.ways) {
          if (way === 'write') bar?.show({ part: `${title}Writing`, big: 'Nothing to do for a few minutes', small: 'The test writes the same requests by itself. You can go on with your work, but leave the test window open.', buttons: [STOP] })
          for (const mode of way === 'computer' ? o.modes.filter((m) => m !== 'write') : [way === 'write' ? 'write' : 'key']) {
            const done = { mode, way, results: [] }
            walks.push(done)
            console.log(`\n${NAMES[nameOf(done)]}, round ${round} of ${part.rounds}`)
            await walk(done, {
              place: testWindow,
              commands: COMMANDS,
              way,
              voices,
              view: (c, i) => ({ part: `${title}Your voice · ${(round - 1) * COMMANDS.length + i + 1} of ${part.rounds * COMMANDS.length}`, big: `“${c.say}”`, small: `Hold ${talk.label}, say it, and let go. Your own words are fine.` })
            })
          }
        }
      }
    }
  } catch (err) {
    problem = err instanceof Stopped ? 'you pressed Stop' : err instanceof Error ? err.message : String(err)
  }
  if (walks.some((w) => w.results.length)) console.log(summary(walks))
  if (programs.length) console.log(programSummary())
  console.log(`\nConversations opened: ${conversations} (a free key seems to allow 20 a day)`)
  const file = join(out, `result${o.url ? '-stand-in' : ''}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`)
  writeFileSync(file, JSON.stringify({ model: o.model, walk: o.walk, steps: o.steps, ear: o.ear, silence: o.silence, standIn: !!o.url, problem, keys: talk && { used: talk.keys, taken: talk.taken }, microphone: bar?.microphone, conversations, walks, programs, events }, null, 2))
  console.log(`\nDetails: ${file}`)
  if (problem) console.log(`\nStopped early: ${problem}`)
  ear?.close()
  talk?.close()
  bar?.close()
  win.removeAllListeners('closed')
  app.exit(problem ? 1 : 0)
}

app.whenReady().then(main).catch((err) => { console.error(err); app.exit(1) })
