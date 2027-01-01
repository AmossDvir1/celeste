// A phone as the remote for the computer (docs/plans/VOICE_CONTROL_PLAN.md, 7.1), in the real built app: the real phone app (phone/dist) in two
// phone-sized windows, the real mouse and keyboard, a window of our own (scripts/lib/voice-target.cjs), and stand-ins for Google and Anthropic.
// quick: refused while Desktop control is off, three clicks from one sentence written on the phone, Send that waits for the phone's Yes, a moved mouse that
// waits for Continue on the phone, a lost line after which nothing new begins, a second phone that stops it, and the live picture. The same with the voice:
// Hold to talk, a spoken yes, half a sentence that counts as not said, and its own voice, which is heard on the phone until somebody talks or switches it
// off. The phones hear Chromium's own stand-in for a microphone, which beeps.
// job: a big task for the whole computer, asked for with the voice, with a question that has choices, Send, and the session opened on the phone.
//   npm run verify:phone-remote   (Windows only; no account, no cost). One of the two alone: node scripts/phone-remote-check.mjs quick|job
//
// It MOVES THE REAL MOUSE for about a minute. Leave the mouse and keyboard alone while it runs.
import { createServer } from 'node:http'
import { connect as dial, createServer as listen } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { startGemini } from '../src/core/testing/gemini-live.ts'
import { launch, root, saveSettings } from './lib/app.mjs'
import { mine, nobodyIsHere, SetCursorPos, theBar } from './lib/hands.mjs'
import { claudeReady, pasteClaudeKey, startStub } from './lib/stub.mjs'

if (process.platform !== 'win32') {
  console.log('This works on Windows only for now: nothing to check on this system.')
  process.exit(0)
}
const dist = resolve(root, 'phone', 'dist')
if (!existsSync(join(dist, 'index.html'))) {
  console.error('Build the phone app first: npm --prefix phone run build')
  process.exit(1)
}
const only = process.argv[2]
const out = join(root, 'scripts', '.output')
mkdirSync(out, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'celeste-phone-remote-'))
const failures = []
const began = Date.now()
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === '' ? '' : `  (${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 700)})`}`)
  if (!ok) failures.push(label)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms = 8000) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await what()
    if (v || Date.now() > end) return v
    await sleep(40)
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// The phone app's files, served the way the WebView would load them.
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const site = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path))
  if (!file.startsWith(dist) || !existsSync(file)) return void res.writeHead(404).end()
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file))
})
await new Promise((r) => site.listen(0, '127.0.0.1', r))
const phoneUrl = `http://127.0.0.1:${site.address().port}/`

/** The way from a phone to the computer, which can be cut in the middle as a lost Wi-Fi does. */
const wire = async (port) => {
  const open = new Set()
  let cut = false
  const server = listen((a) => {
    if (cut) return void a.destroy()
    const b = dial(port, '127.0.0.1')
    for (const [from, to] of [[a, b], [b, a]]) {
      open.add(from)
      from.on('error', () => undefined)
      from.on('close', () => (open.delete(from), to.destroy()))
      from.pipe(to)
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { port: server.address().port, cut: (off) => ((cut = off), off && open.forEach((s) => s.destroy())), close: () => (server.close(), open.forEach((s) => s.destroy())) }
}

// --- what the stand-ins answer ---
const KEY = 'a-key-for-the-check-1234'
const ANSWERS = {
  'turn off dark mode': ['Settings', 'Display', 'turn off Dark mode'],
  'turn on dark mode': ['Settings', 'Display', 'turn on Dark mode'],
  'send it': ['Mail', 'Send'],
  'send and leave': ['Send', 'Back'],
  'send once more': ['Send'],
  'walk around': ['Back', 'Mail', 'Back', 'Mail', 'Back'],
  'open settings': ['Settings']
}
const TASK = 'Tell the right team that dark mode is off'
/** What Gemini calls when it is said, besides clicking. */
const CALLS = { 'yes, do it': ['answer_question', { answer: 'yes' }], [TASK]: ['hand_over', { request: TASK }] }
/** What the next voices are understood as, in turn. */
const speech = []
const asked = []
/** Something long, so there is time to stop it. */
const STORY = 'There are three switches, and all of them are on.'
const steps = (q) => {
  // Only what they ask now: a new conversation begins with what was said before.
  const now = q.text ? q.text.slice(Math.max(0, q.text.lastIndexOf('The person ask'))) : q.heard
  if (now?.includes('what is there')) return [{ talk: 0, say: STORY, sound: 6000 }]
  if (q.text === null && CALLS[q.heard]) return [{ call: CALLS[q.heard][0], args: CALLS[q.heard][1] }, { talk: 0, say: 'Okay.' }]
  const said = Object.keys(ANSWERS).find((s) => now?.includes(s))
  if (!said || (q.text !== null && asked.at(-1) === said)) return []
  asked.push(said)
  return [{ click: ANSWERS[said] }]
}
/** Everything that Google was told with a voice. */
const voices = () => google.conversations.flatMap((c) => c.questions).filter((q) => q.text === null)
const seen = { target: 0 }
const tool = (name, input) => ({ type: 'tool_use', name: `mcp__celeste-devices__${name}`, input })
const rounds = [
  () => [tool('desktop_focus_window', { id: seen.target })],
  () => [{ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: 'Which team should hear about it?', header: 'Team', multiSelect: false, options: [{ label: 'Design', description: 'Four people' }, { label: 'Sales', description: 'Two people' }] }] } }],
  () => [tool('desktop_do', { doing: 'Telling the team', steps: [{ do: 'click', name: 'Mail' }, { do: 'wait', seconds: 0.6 }, { do: 'click', name: 'Send' }] })],
  () => [{ type: 'text', text: 'Design knows that dark mode is off.' }]
]
let step = -1
const answers = []
const script = (r) => {
  if (!r.body.tools?.length) return [{ type: 'text', text: 'Working.' }]
  if (r.last.kind === 'text' && r.last.text.includes(TASK)) step = 0
  else if (step < 0) return [{ type: 'text', text: 'Hello.' }]
  answers.push(r.last.text)
  return rounds[step++]?.() ?? [{ type: 'text', text: 'Nothing more to do.' }]
}

let app
let google
let stub
let target
let line1
const phones = {}
try {
  await nobodyIsHere()
  google = await startGemini({ key: KEY, steps, hears: () => speech.shift() ?? '' })
  stub = await startStub(script)
  // Gemini's own program (for chats) is not part of this: a stand-in that ends at once, or Celeste would download the real one.
  const program = join(profile, 'gemini.cjs')
  writeFileSync(program, 'process.exit(1)\n')
  const env = { ...stub.env, CELESTE_GEMINI_LIVE_URL: google.url, CELESTE_GEMINI_PROGRAM: program, CELESTE_GEMINI_BASE_URL: 'http://127.0.0.1:9' }
  app = await launch({ width: 1040, height: 700, theme: null, profile, env, chromiumArgs: ['--use-fake-device-for-media-stream', '--mute-audio'], copilotKnowsNoOne: true })
  const { page } = app
  const call = (method, ...params) => page.evaluate(([m, p]) => window.celeste.core.call(m, p), [method, params])
  await page.getByRole('dialog', { name: 'Set up Celeste' }).waitFor({ timeout: 20_000 })
  await saveSettings(page, { wizardDone: true, userName: 'Dana', voiceHow: 'write' })
  await page.reload()
  await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 20_000 })
  await page.evaluate(() => void (document.title = 'The Celeste of this check'))
  await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(0, 0))
  const { port } = await call('phone.setEnabled', true)
  line1 = await wire(port)

  target = await electron.launch({ args: [join(import.meta.dirname, 'lib', 'voice-target.cjs')], env: { ...process.env, TARGET_X: '1080', TARGET_Y: '250' } })
  const tp = await target.firstWindow()
  await tp.waitForLoadState('domcontentloaded')
  seen.target = Number(await target.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE(0).toString()))
  mine.add(seen.target)
  const log = () => tp.evaluate(() => window.log)
  const clear = () => tp.evaluate(() => void (window.log = []))
  const go = (name, opens = 250) => tp.evaluate(([n, o]) => ((window.opens = o), window.go(n)), [name, opens])

  /** A phone: a window of its own that Celeste does not put away when it makes room. */
  const connect = async (name, x) => {
    const partition = `phone-remote-${name}`
    const url = `${phoneUrl}?${name}`
    await app.app.evaluate(
      ({ BrowserWindow }, [u, p, left]) => {
        const w = new BrowserWindow({ x: left, y: 0, width: 360, height: 760, title: 'Phone', useContentSize: true, minimizable: false, webPreferences: { partition: p, backgroundThrottling: false } })
        void w.loadURL(u)
      },
      [url, partition, x]
    )
    const p = await until(() => app.app.windows().find((w) => w.url() === url))
    phones[name] = p
    await p.waitForLoadState('domcontentloaded')
    p.on('pageerror', (e) => check(`no error on the phone (${name})`, false, e.message))
    await p.getByPlaceholder('192.168.1.5:41234').fill(`127.0.0.1:${line1.port}`)
    await p.getByRole('button', { name: 'Connect', exact: true }).click()
    await p.locator('.emoji span').first().waitFor({ timeout: 15_000 })
    const pending = await until(async () => (await call('phone.status')).pending)
    await call('phone.answer', pending.pairId, true)
    await p.getByRole('button', { name: 'Go to chats' }).click({ timeout: 15_000 })
    const id = (await call('phone.status')).phones.map((x) => x.id).find((i) => !Object.values(ids).includes(i))
    ids[name] = id
    return p
  }
  const ids = {}
  const shot = async (p, name) => {
    const was = await p.evaluate(() => document.documentElement.dataset.theme)
    for (const theme of ['dark', 'light']) {
      await p.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
      await sleep(250)
      await p.screenshot({ path: join(out, `phone-remote-${name}-${theme}.png`) })
    }
    await p.evaluate((t) => (document.documentElement.dataset.theme = t), was)
    const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    if (wide > 0) check(`nothing is off the screen (${name})`, false, `${wide} too wide`)
  }

  const phone = await connect('one', 0)
  const entry = (p) => p.getByRole('button', { name: /^Control / })
  const field = phone.getByRole('textbox', { name: 'What should it do?' })
  const start = phone.getByRole('button', { name: 'Start', exact: true })
  const send = phone.getByRole('button', { name: 'Send', exact: true })
  const card = phone.getByRole('group', { name: 'It asks you' })
  const line = async (p = phone) => (await p.locator('.rm-line').textContent({ timeout: 500 }).catch(() => '')) ?? ''
  const says = (re, ms) => until(async () => re.test(await line()), ms)
  const text = (p) => p.evaluate(() => document.body.innerText)
  const write = async (words) => {
    await field.fill(words)
    await send.click()
  }
  const button = phone.getByRole('button', { name: /^Hold/ })
  const held = async () => (await button.getAttribute('aria-pressed')) === 'true'
  /** The button is held for as long as somebody would say that. `during`: what is looked at meanwhile. Gives when it was let go. */
  const say = async (words, ms = 700, during = async () => undefined) => {
    speech.push(words)
    const b = await button.boundingBox()
    await phone.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await phone.mouse.down()
    if (!(await until(held, 5_000))) throw new Error('The microphone did not open.')
    await sleep(ms)
    await during()
    await phone.mouse.up()
    return Date.now()
  }
  /** From then until something is in the log of the window. */
  const firstClick = async (since) => ((await until(async () => (await log()).length > 0)) ? Date.now() - since : -1)
  /** What the phone's loudspeaker gets now: the pitch and the loudness. The stand-in's voice is a tone of 330 Hz, with a peak of 5000 out of 32768. */
  const hears = () =>
    phone.evaluate(
      () =>
        new Promise((done) => {
          const v = window.volumes?.at(-1)
          if (!v) return done({ hz: 0, peak: 0 })
          const a = v.context.createAnalyser()
          a.fftSize = 4096
          v.connect(a)
          setTimeout(() => {
            const x = new Float32Array(4096)
            a.getFloatTimeDomainData(x)
            v.disconnect(a)
            let turns = 0
            for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) turns++
            done({ hz: (turns * v.context.sampleRate) / x.length, peak: Math.max(...x) })
          }, 250)
        })
    )
  const loudly = async () => (await hears()).peak > 0.05
  const silently = async () => (await hears()).peak < 0.005
  const speaker = phone.getByRole('button', { name: 'Its voice' })
  const mics = () => phone.evaluate(() => window.mics.map((s) => s.getTracks().every((t) => t.readyState === 'ended')))
  const what = phone.getByRole('button', { name: /^What it may use/ })
  const choose = async (name) => {
    await what.click({ timeout: 10_000 })
    await phone.getByRole('radio', { name }).click({ timeout: 10_000 })
    await phone.getByRole('dialog').waitFor({ state: 'detached' })
  }
  const on = async () => (await call('voice.now')).on

  if (!only || only === 'quick') {
    await page.evaluate((k) => window.celeste.secrets.set('vendor.gemini.key', k), KEY)
    await call('vendors.set', 'gemini', { account: 'API key ending 1234', method: 'key' })

    // The large picture was once called "live" like them, and then they covered the screen.
    const places = await phone.evaluate(() => ['dot live', 'think-t live'].map((c) => { const e = document.body.appendChild(Object.assign(document.createElement('div'), { className: c })); const { position } = getComputedStyle(e); e.remove(); return position }))
    check('the large picture leaves the other things that are “live” alone', !places.includes('fixed'), places)

    console.log('\n# While Desktop control is off')
    await entry(phone).click()
    check('the phone says that it can only be switched on at the computer', await until(async () => /Desktop control is switched off on the computer/.test(await text(phone))), await text(phone))
    check('and there is no Start', (await start.count()) === 0)
    await shot(phone, 'off')
    await saveSettings(page, { desktopControl: true })
    await phone.getByRole('button', { name: 'Try again' }).click()
    await what.waitFor({ timeout: 10_000 })
    check('no window is chosen for them', /Choose a window/.test(await what.innerText()) && (await start.isDisabled()), await what.innerText())
    await what.click()
    await phone.getByRole('radio').first().waitFor({ timeout: 10_000 })
    await sleep(300)
    await shot(phone, 'windows')
    const titles = await phone.getByRole('radio').allInnerTexts()
    check('after that: the open windows, none of Celeste’s own, and without a vendor no whole computer', !titles.some((x) => /The Celeste of this check|^Phone|Whole computer/.test(x)), titles)
    await phone.getByRole('radio', { name: /^Voice control target/ }).click()
    await phone.getByRole('dialog').waitFor({ state: 'detached' })
    check('it says what goes to Google, and that no picture does', /What you write, and what you say while you hold the button, goes to Google/.test(await text(phone)) && /No picture is sent there/.test(await text(phone)))
    await shot(phone, 'start')
    await saveSettings(page, { desktopControl: false })
    await start.click()
    check('switched off in the meantime: the computer refuses', await until(async () => /Desktop control is switched off/.test(await text(phone))), await text(phone))
    check('nothing has begun', !(await on()) && google.knocks === 0)
    await phone.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 5_000 })
    await saveSettings(page, { desktopControl: true })
    await phone.getByRole('button', { name: 'Try again' }).click()
    await choose(/^Voice control target/)

    console.log('\n# In writing, from the phone')
    await start.click()
    await field.waitFor({ timeout: 10_000 })
    check('it is on, and says that there is no picture and where to switch it on', await until(async () => /No picture now\.[\s\S]*Settings, Phone/.test(await text(phone))), await text(phone))
    const star = await theBar(app.app)
    if (!star) throw new Error('The bar did not come.')
    const bar = () => star.page.evaluate(() => document.body.innerText)
    check('the bar at the computer says which phone it is', await until(async () => /is controlling this computer/.test(await bar())), await bar())
    writeFileSync(join(out, 'phone-remote-bar.png'), await star.page.screenshot())
    await write('turn off dark mode')
    check('three clicks from one sentence', await until(async () => same(await log(), ['Settings', 'Display', 'Dark mode off'])), await log())
    check('the phone says what was done', await says(/^Done: Settings → Display → Dark mode \(off\)$/), await line())
    await shot(phone, 'done')

    console.log('\n# Asking first')
    await clear()
    await go('home')
    await write('send it')
    check('Send waits for the phone', (await until(async () => /Press “Send”\?/.test(await card.innerText({ timeout: 500 }).catch(() => '')))) && (await sleep(700), same(await log(), ['Mail'])), await log())
    check('which says that they cannot see the screen', /You cannot see the screen now\./.test(await card.innerText()))
    await shot(phone, 'asking')
    await card.getByRole('button', { name: 'Yes' }).click()
    check('Yes on the phone presses it', await until(async () => same(await log(), ['Mail', 'Send'])), await log())
    await card.waitFor({ state: 'detached', timeout: 5_000 })
    await clear()
    await says(/^Done/)
    await write('send and leave')
    await card.getByRole('button', { name: 'No', exact: true }).click()
    check('No drops it and what comes after it', (await says(/“Send” was not pressed/)) && (await sleep(500), (await log()).length === 0), [await line(), await log()])
    await write('send once more')
    await card.waitFor({ timeout: 8_000 })
    await write('yes')
    check('a written “yes” counts too', await until(async () => same(await log(), ['Send'])), await log())

    console.log('\n# Hold to talk')
    await says(/^Done/)
    await clear()
    await go('home')
    await phone.evaluate(() => {
      window.volumes = []
      const { createGain } = BaseAudioContext.prototype
      BaseAudioContext.prototype.createGain = function () {
        const v = createGain.call(this)
        window.volumes.push(v)
        return v
      }
      window.mics = []
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async (o) => ((s) => (window.mics.push(s), s))(await open(o))
    })
    await button.click()
    check('a tap says how it is done, and Google hears nothing', (await until(async () => /Hold the button while you talk\./.test(await text(phone)))) && voices().length === 0, await text(phone))
    await shot(phone, 'tip')
    const since = await say('turn on dark mode', 900, async () => {
      check('while it is held the phone says that it listens', /Listening/.test(await line()) && /Let go when you are done/.test(await button.innerText()), [await line(), await button.innerText()])
      await shot(phone, 'talking')
    })
    const spoken = await firstClick(since)
    console.log(`      ${spoken} ms from letting go to the first click, of which Gemini's stand-in takes about 10`)
    check('three clicks from one spoken sentence', await until(async () => same(await log(), ['Settings', 'Display', 'Dark mode on'])), await log())
    check('the phone shows what was heard and done', (await says(/^Done: Settings/)) && /turn on dark mode/.test(await text(phone)), await text(phone))
    const sound = voices().at(-1).sound
    let loud = 0
    for (let i = 0; i + 1 < sound.length; i += 2) loud = Math.max(loud, Math.abs(sound.readInt16LE(i)))
    check('Google got all of it, and it is a sound', sound.length > 0.9 * 32_000 && sound.length < 8 * 32_000 && loud > 2_000, [sound.length / 32_000, loud])
    check('the microphone is open only while it is held', same(await mics(), [true, true]), await mics())

    // Their finger slides off the button before they let go, up or down.
    for (const [name, way] of [['up', -80], ['down', 80]]) {
      const n = voices().length
      const b = await button.boundingBox()
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
      await phone.mouse.move(x, y)
      await phone.mouse.down()
      await until(held, 5_000)
      await sleep(500)
      if (way < 0) await shot(phone, 'slide-on')
      await phone.mouse.move(x, y + way / 2, { steps: 4 })
      const near = await button.innerText()
      await phone.mouse.move(x, y + way, { steps: 4 })
      check(`slid ${name}, it says that letting go cancels`, /Slide up or down to cancel/.test(near) && /Let go to cancel/.test(await button.innerText()), [near, await button.innerText()])
      if (way < 0) await sleep(250), await shot(phone, 'slide-away')
      await phone.mouse.up()
      check('and then nothing was asked', (await until(async () => /Cancelled\. Nothing was done with it\./.test(await text(phone)))) && (await sleep(500), voices().length === n), [voices().length, n])
    }
    await clear()

    console.log('\n# Its voice, on the phone')
    await say('what is there')
    await until(loudly)
    const tone = await hears()
    check('its voice is heard on the phone, as it came from Google', Math.abs(tone.hz - 330) < 14 && Math.abs(tone.peak - 0.153) < 0.02, tone)
    check('the phone shows the words too', await says(/There are three switches/), await line())
    await shot(phone, 'its-voice')
    await say('hm', 500, async () => check('whoever holds the button is not talked over', await silently(), await hears()))
    await until(async () => voices().at(-1).heard === 'hm')
    check('and what it was saying does not go on afterwards', (await sleep(400), await silently()), await hears())
    await say('what is there')
    await until(loudly)
    await button.click()
    check('a tap on it is enough, which the computer does not hear of', (await until(silently, 1_500)) && (await sleep(300), await silently()), await hears())
    await say('what is there')
    await until(loudly)
    const where = async () => ((b) => [b.x, b.y].map(Math.round))(await button.boundingBox())
    const restsAt = await where()
    await speaker.click()
    check('the button at the top switches it off at once', (await until(silently, 1_500)) && (await speaker.getAttribute('aria-pressed')) === 'false', await hears())
    check('and nothing on the screen moves for that', same(await where(), restsAt), [restsAt, await where()])
    await shot(phone, 'its-voice-off')
    await say('what is there')
    await says(/There are three switches/)
    check('then it answers only in writing', (await sleep(500), await silently()), await hears())
    await speaker.click()
    check('and on again', await until(async () => (await speaker.getAttribute('aria-pressed')) === 'true'))
    await say('what is there')
    check('it is heard again', await until(loudly), await hears())
    await write('what is there now')
    check('a written sentence ends it too, and is answered with the voice', (await until(() => google.conversations.some((c) => c.questions.some((q) => q.text?.includes('what is there now'))))) && (await until(loudly)), await hears())
    await speaker.click()
    await until(silently)
    await speaker.click()
    // Framed as phone/src/FileViewer.tsx does it.
    const theirs = await phone.evaluate(
      () =>
        new Promise((done) => {
          const f = document.createElement('iframe')
          f.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals')
          f.src = URL.createObjectURL(new Blob(['<script>const say = (x) => parent.postMessage("mic " + x, "*"); try { navigator.mediaDevices.getUserMedia({ audio: true }).then(() => say("yes"), (e) => say(e.name)) } catch (e) { say(e.name) }</' + 'script>'], { type: 'text/html' }))
          addEventListener('message', (e) => String(e.data).startsWith('mic ') && (f.remove(), done(e.data)))
          setTimeout(() => done('nothing'), 4000)
          document.body.append(f)
        })
    )
    check('a page that an assistant made does not get it', /^mic (NotAllowedError|SecurityError|TypeError)$/.test(theirs), theirs)
    await clear()
    await go('home')
    await say('send it')
    await card.waitFor({ timeout: 8_000 })
    check('Send waits, and the button says that it can be answered', (await button.getAttribute('aria-label')) === 'Hold and say yes or no' && same(await log(), ['Mail']), await log())
    await shot(phone, 'asking-talk')
    await say('yes, do it')
    check('a spoken yes presses it', await until(async () => same(await log(), ['Mail', 'Send'])), await log())

    console.log('\n# A hand at the computer')
    await says(/^Done|^Okay/)
    await clear()
    await go('mail', 600)
    await write('walk around')
    await until(async () => (await log()).length === 1)
    SetCursorPos(1300, 800)
    const goOn = phone.getByRole('button', { name: 'Continue' })
    check('a moved mouse pauses it, and the phone says so', await until(async () => (await goOn.count()) === 1 && /The mouse was moved at the computer/.test(await line())), await line())
    const stood = (await log()).length
    await sleep(1200)
    check('nothing more is clicked', (await log()).length === stood && stood < 5, await log())
    await shot(phone, 'paused')
    await goOn.click()
    check('until Continue on the phone', await until(async () => same(await log(), ['Back', 'Mail', 'Back', 'Mail', 'Back']), 12_000), await log())

    console.log('\n# The line is lost')
    await says(/^Done/)
    await clear()
    await go('mail', 700)
    await write('open settings')
    await says(/“Settings” is not on this screen/)
    await write('walk around')
    await until(async () => (await log()).length === 1)
    await field.fill('open settings')
    line1.cut(true)
    check('the phone says that there is no line', await until(async () => /No connection to the computer\./.test(await text(phone)), 15_000), await text(phone))
    check('nothing can be written or sent', (await field.isDisabled()) && (await send.isDisabled()))
    await shot(phone, 'offline')
    check('what was going on is finished at the computer', await until(async () => (await log()).length === 5, 12_000), await log())
    const questions = asked.length
    line1.cut(false)
    check('the line comes back, and it is still theirs', await until(async () => !(await field.isDisabled()), 40_000), await text(phone))
    check('and nothing new has begun', (await sleep(800), (await log()).length === 5) && asked.length === questions, [await log(), asked])
    check('what was written there is still in the field', (await field.inputValue()) === 'open settings', await field.inputValue())

    await field.fill('')
    await clear()
    const before = voices().length
    speech.length = 0
    await say('open settings', 700, async () => {
      line1.cut(true)
      check('cut in the middle of a sentence: the phone says so, and stops listening', (await until(async () => (await phone.getByRole('alert').count()) === 1 && !(await held()), 8_000)) && (await mics()).every(Boolean), await text(phone))
      line1.cut(false)
    })
    check('half a sentence is not done', (await until(async () => !(await field.isDisabled()), 40_000)) && (await sleep(5_200), voices().length === before) && (await log()).length === 0, [voices().length - before, await log()])
    speech.length = 0

    console.log('\n# A second phone')
    const second = await connect('two', 370)
    await entry(second).click()
    check('it says that another phone has it, and not what is being done', (await until(async () => /is controlling .*\. You can stop it from here\./.test(await text(second)))) && !/target|walk around/i.test(await text(second)), await text(second))
    check('and it cannot write there', (await second.getByRole('textbox').count()) === 0)
    await shot(second, 'other')
    await go('mail', 600)
    await clear()
    await write('walk around')
    await until(async () => (await log()).length >= 1)
    await second.getByRole('button', { name: 'Stop', exact: true }).click()
    await until(async () => !(await on()))
    const atStop = (await log()).length
    check('Stop there ends it, and no click comes after it', !(await on()) && (await sleep(1300), (await log()).length === atStop) && atStop < 5, await log())
    check('the first phone says who stopped it', await until(async () => /Stopped on /.test(await text(phone))), await text(phone))

    console.log('\n# With the picture')
    await call('phone.setWatch', ids.one, true)
    await clear()
    await go('home')
    await choose(/^Voice control target/)
    await phone.evaluate(() => {
      window.lay = { upright: 0, sizes: [], shapes: [] }
      // The box takes the shape of the picture.
      const look = () => ((b) => b?.style.aspectRatio && window.lay.shapes.push(Number(b.style.aspectRatio.split('/')[0])))(document.querySelector('.rm-pic .watchbox'))
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] })
      for (const e of ['loadedmetadata', 'resize']) document.addEventListener(e, ({ target: v }) => window.lay.sizes.push(`${v.videoWidth}x${v.videoHeight}`), true)
    })
    await start.click()
    const size = () => phone.evaluate(() => document.querySelector('.rm-pic video.on')?.videoWidth ?? 0)
    check('the computer’s screen comes, live', await until(async () => (await size()) > 100, 20_000), [await size(), await text(phone)])
    const shape = () => phone.evaluate(() => ((v) => (v ? v.videoWidth / v.videoHeight : 0))(document.querySelector('.watchvid.on')))
    const real = await target.evaluate(({ BrowserWindow }) => ((b) => b.width / b.height)(BrowserWindow.getAllWindows()[0].getBounds()))
    check('only the window is sent, not a black screen around it', await until(async () => Math.abs((await shape()) - real) < 0.06), [await shape(), real])
    check('the empty square that the line begins with is not taken for its shape', (await phone.evaluate(() => window.lay.shapes)).every((x) => x > 1.2), await phone.evaluate(() => window.lay))
    check('it goes from edge to edge', same(await phone.evaluate(() => ((r) => [r.left, r.right])(document.querySelector('.rm-pic .watchbox').getBoundingClientRect())), [0, 360]))
    await shot(phone, 'picture')
    const whole = phone.getByRole('dialog', { name: 'The computer’s screen' })
    const open = phone.getByRole('button', { name: 'Show it on the whole screen' })
    await write('send it')
    await card.waitFor({ timeout: 8_000 })
    check('with it, the question does not say that they cannot see the screen', !/You cannot see/.test(await card.innerText()), await card.innerText())
    await phone.evaluate(() => {
      window.lay.upright = 0
      new MutationObserver(() => (window.lay.upright += document.querySelectorAll('.live-stage:not(.turned)').length)).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
    })
    await open.click()
    await whole.waitFor()
    await sleep(400)
    const covers = await phone.evaluate(() => ((r) => [r.left, r.top, r.right, r.bottom].map(Math.round))(document.querySelector('.live-touch .watchvid.on').getBoundingClientRect()))
    check('a tap shows it on the phone’s whole screen, turned', same(covers, [0, 0, 360, 760]) && (await phone.locator('.live-stage.turned').count()) === 1, covers)
    const lay = await phone.evaluate(() => window.lay)
    check('and it does not stand upright first', lay.upright === 0, lay)
    check('with a picture in it', (await until(() => phone.evaluate(() => document.querySelector('.live-touch video')?.videoWidth ?? 0))) > 100)
    await sleep(300)
    await shot(phone, 'whole-asking')
    check('it can be talked to there, and all of it is on the screen', await phone.evaluate(() => [...document.querySelectorAll('.live-bottom .talkbtn, .live-bottom .rm-ask, .live-top .btn')].every((x) => ((r) => r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.width > 20 && r.height > 20)(x.getBoundingClientRect()))))
    // Its middle: it shrinks a little while it is pressed.
    const place = async () => ((b) => [b.x + b.width / 2, b.y + b.height / 2].map(Math.round))(await button.boundingBox())
    const at = await place()
    await say('hm', 500, async () => {
      check('it listens there', await held())
      check('and the button stays under the finger', same(await place(), at), [at, await place()])
      await shot(phone, 'whole-talking')
    })
    await until(async () => voices().at(-1).heard === 'hm')
    await card.getByRole('button', { name: 'Yes' }).click()
    check('Yes can be pressed there', await until(async () => same(await log(), ['Mail', 'Send'])), await log())
    const zoom = () => phone.evaluate(() => Number(/scale\(([\d.]+)\)/.exec(document.querySelector('.live-touch video').style.transform)?.[1]))
    await phone.mouse.dblclick(180, 300)
    check('two taps make it larger still', await until(async () => (await zoom()) === 2.5), await zoom())
    await sleep(500)
    await shot(phone, 'whole-zoomed')
    await phone.mouse.dblclick(180, 300)
    check('and two more bring it back', await until(async () => (await zoom()) === 1), await zoom())
    await sleep(500)
    await phone.mouse.click(180, 300)
    check('one tap leaves only the picture', await until(async () => (await phone.locator('.live-over').count()) === 0))
    await sleep(400)
    await phone.mouse.click(180, 300)
    await phone.getByRole('button', { name: 'Write' }).click()
    check('Write goes back to the field, with the cursor in it', (await until(async () => (await whole.count()) === 0)) && (await phone.evaluate(() => document.activeElement?.getAttribute('aria-label'))) === 'What should it do?')
    await open.click()
    await whole.getByRole('button', { name: 'Stop', exact: true }).click()
    check('Stop on the whole screen ends it, and the start card is back', await until(async () => !(await on()) && (await start.count()) === 1 && (await whole.count()) === 0), await text(phone))
    check('the key was in nothing that went to the phone', !(await text(phone)).includes(KEY))
  }

  if (!only || only === 'job') {
    console.log('\n# A big task, from the phone')
    await saveSettings(page, { desktopControl: true })
    await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isMinimized())?.restore())
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI vendors' }).click()
    await pasteClaudeKey(page)
    await page.keyboard.press('Escape')
    await claudeReady(page)
    await call('phone.setWatch', ids.one, true)
    await clear()
    await go('home')
    await page.evaluate((k) => window.celeste.secrets.set('vendor.gemini.key', k), KEY)
    if (await entry(phone).count()) await entry(phone).click()
    await choose(/^Whole computer/)
    check('the whole computer can be chosen now, and it says who gets pictures', /For a big task Claude Agent gets pictures of the main screen/.test(await text(phone)), await text(phone))
    check('and that Google gets what they write and say, the names, and what the assistant says and asks', /What you write, and what you say while you hold the button, goes to Google, with the names of everything that can be clicked in the window in front .* and what the assistant says and asks\./.test(await text(phone)), await text(phone))
    await shot(phone, 'start-whole')
    const pressed = Date.now()
    await start.click()
    // A computer that is held back takes its time here. How long is said, so that it is noticed.
    await field.waitFor({ timeout: 30_000 })
    console.log(`      Start took ${((Date.now() - pressed) / 1000).toFixed(1)} s`)
    const inBrain = (words) => JSON.stringify(stub.requests.map((r) => r.body)).includes(words)
    const chips = () => phone.locator('.achip:not(.busy) .nm').allInnerTexts()
    const attach = (name, words) => phone.locator('input[type=file][multiple]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(words) })
    await attach('teams.txt', 'Design sits on the third floor.')
    check('a file from the phone goes to the computer, which keeps it for what they say next', (await until(async () => same(await chips(), ['teams.txt']))) && (await until(async () => (await call('voice.now')).files?.[0]?.name === 'teams.txt')), await chips())
    await shot(phone, 'file')
    await say(TASK)
    check('and what is said takes it along', (await until(() => inBrain('teams.txt') || inBrain('third floor'), 30_000)) && (await until(async () => !(await chips()).length)), await chips())
    check('the assistant’s question comes to the phone, with what can be chosen', await until(async () => /Which team should hear about it\?[\s\S]*Design[\s\S]*Sales/.test(await card.innerText({ timeout: 500 }).catch(() => '')), 40_000), await text(phone))
    await shot(phone, 'choices')
    const shape = () => phone.evaluate(() => ((v) => (v ? v.videoWidth / v.videoHeight : 0))(document.querySelector('.watchvid.on')))
    const screenShape = await app.app.evaluate(({ screen }) => ((s) => s.width / s.height)(screen.getPrimaryDisplay().size))
    check('the whole screen of the computer is on the phone, live', await until(async () => Math.abs((await shape()) - screenShape) < 0.02, 20_000), [await shape(), screenShape])
    const views = () => app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.getTitle() === 'Celeste live view').map((w) => w.id))
    const [view] = await views()
    let given = ''
    const cut = Date.now()
    await app.app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).destroy(), view)
    const back = await until(async () => {
      given ||= await phone.locator('.watchnote').innerText({ timeout: 50 }).catch(() => '')
      const now = await views()
      return now.length === 1 && now[0] !== view && Math.abs((await shape()) - screenShape) < 0.02
    }, 45_000)
    check(`a picture whose line is cut comes back by itself (${Math.round((Date.now() - cut) / 1000)} s), and nobody is told that it is lost`, !!view && back && !given, [view, await views(), await shape(), given])
    await phone.getByRole('button', { name: 'Show it on the whole screen' }).click()
    await sleep(700)
    await shot(phone, 'whole-choices')
    await phone.getByRole('button', { name: 'Leave the whole screen' }).click()
    await card.getByRole('button', { name: 'Design' }).click()
    check('Send waits for the phone', await until(async () => /Press “Send”\?/.test(await card.innerText({ timeout: 500 }).catch(() => '')), 30_000), [await text(phone), 'the assistant was told', answers])
    check('the assistant got the answer', answers.some((a) => /Design/.test(a)) && !(await log()).includes('Send'), answers)
    await say('yes, do it')
    check('a spoken yes presses it', await until(async () => same(await log(), ['Mail', 'Send'])), await log())
    check('the phone has the assistant’s last words', await says(/^Design knows that dark mode is off\.$/, 20_000), await line())
    await shot(phone, 'job-done')
    const told = () => google.conversations.flatMap((c) => c.questions).map((q) => [q.text ?? '', ...(q.told ?? [])].join(' '))
    check('and Gemini is asked to tell them that, on the phone', await until(async () => told().some((t) => /^\[Tell the person: .*Design knows that dark mode is off/s.test(t))), told())
    await attach('more.txt', 'Sales sits on the first floor.')
    await until(async () => (await call('voice.now')).files?.length === 1)
    await write('And once more')
    check('and what is written does too', (await until(() => inBrain('more.txt') || inBrain('first floor'), 20_000)) && (await until(async () => !(await chips()).length)), await chips())
    check('what is written goes to the same assistant, and not to Google', (await says(/^Nothing more to do\.$/, 20_000)) && !told().some((t) => t.includes('And once more')), [await line(), told()])
    await phone.getByRole('button', { name: 'Open the session' }).click()
    check('and the session opens on the phone', await until(async () => (await text(phone)).includes(TASK) && /Design knows/.test(await text(phone)), 10_000), await text(phone))
    await phone.getByRole('button', { name: 'Back' }).click()
    check('the list says that it is still on', await until(async () => /On now/.test(await entry(phone).innerText({ timeout: 500 }).catch(() => ''))), await text(phone))
    await shot(phone, 'home')
    // A network that lets nothing straight through, and no server that carries it.
    await phone.evaluate(() => {
      const Real = window.RTCPeerConnection
      window.RTCPeerConnection = class extends Real {
        constructor() {
          super({ iceServers: [], iceTransportPolicy: 'relay' })
        }
      }
    })
    await entry(phone).click()
    const why = () => phone.locator('.watchnote').innerText({ timeout: 300 }).catch(() => '')
    check('where nothing gets straight through, the phone says so, and what helps', await until(async () => /The picture could not get through|cannot reach each other directly/.test(await why()), 40_000), await why())
    await shot(phone, 'no-way')
    check('and all else goes on', (await on()) && (await field.isEnabled()))
    await phone.getByRole('button', { name: 'Stop', exact: true }).click()
    check('Stop ends it', await until(async () => !(await on())))
  }
} catch (err) {
  console.error(err instanceof Error ? err.stack.split('\n').slice(0, 8).join('\n') : err)
  failures.push('the script itself failed')
  for (const [name, p] of Object.entries(phones)) console.log(`Phone ${name} showed:\n${(await p.evaluate(() => document.body.innerText).catch(() => '?')).slice(0, 900)}`)
  await phones.one?.screenshot({ path: join(out, 'phone-remote-failure.png') }).catch(() => undefined)
} finally {
  await target?.close().catch(() => undefined)
  await app?.close().catch(() => undefined)
  await google?.stop().catch(() => undefined)
  await stub?.stop().catch(() => undefined)
  line1?.close()
  site.close()
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(profile, { recursive: true, force: true })
      break
    } catch {
      if (i === 19) console.warn(`Could not remove ${profile}`)
      await sleep(500)
    }
  }
}

console.log(`\n${Math.round((Date.now() - began) / 1000)} seconds`)
console.log(failures.length ? `\n${failures.length} failed: ${failures.join('; ')}` : '\nAll checks passed.')
process.exit(failures.length ? 1 : 0)
