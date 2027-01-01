// Talking to the star (docs/plans/VOICE_CONTROL_PLAN.md, 6.1 and section 17), in the real built app, with the real mouse and keyboard, against a window of
// our own (scripts/lib/voice-target.cjs). The microphone is a sound file with a voice that Windows makes, so nobody has to say anything and the real
// microphone stays closed; what the app plays is not heard. Google and Anthropic are stand-ins. Two parts: free talk and press to talk with the quick way,
// and a big task that is talked with and written to while it is being done.
// npm run verify:voice-talk   (Windows only; no account, no cost). One of the two alone: node scripts/voice-talk-check.mjs quick|big
//
// It MOVES THE REAL MOUSE and types for about a minute. Leave the mouse and keyboard alone while it runs.
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { startGemini } from '../src/core/testing/gemini-live.ts'
import { launch, saveSettings } from './lib/app.mjs'
import { celesteIsAway, clickAt, EAR, ENTER, front, hold, mine, nobodyIsHere, press, talkKeys, theBar, type } from './lib/hands.mjs'
import { claudeReady, pasteClaudeKey, startStub } from './lib/stub.mjs'

if (process.platform !== 'win32') {
  console.log('This works on Windows only for now: nothing to check on this system.')
  process.exit(0)
}

const out = join(import.meta.dirname, '.output')
mkdirSync(out, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'celeste-voice-talk-'))
const failures = []
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === '' ? '' : `  (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`)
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
const only = process.argv[2]
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// --- the microphone: each time it is opened, somebody says one thing after 3 seconds and another after 14 ---
const RATE = 16_000
const AT = [3, 14]
const PEOPLE_SAY = ['Would you do this for me now?', 'And then the next thing, please.']
async function track() {
  const made = PEOPLE_SAY.map((_, i) => join(profile, `said-${i}.wav`))
  const lines = PEOPLE_SAY.map((s, i) => `$v.SetOutputToWaveFile('${made[i]}', $f); $v.Speak('${s}')`).join('; ')
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -AssemblyName System.Speech; $v = New-Object System.Speech.Synthesis.SpeechSynthesizer; $f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(${RATE}, 'Sixteen', 'Mono'); ${lines}; $v.Dispose()`])
  const sound = Buffer.alloc((AT.at(-1) + 8) * RATE * 2)
  for (let i = 0; i < sound.length; i += 2) sound.writeInt16LE(Math.round((Math.random() - 0.5) * 40), i)
  made.forEach((file, i) => {
    const wav = readFileSync(file)
    wav.copy(sound, AT[i] * RATE * 2, wav.indexOf('data') + 8)
  })
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + sound.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(RATE, 24)
  head.writeUInt32LE(RATE * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(sound.length, 40)
  const file = join(profile, 'microphone.wav')
  writeFileSync(file, Buffer.concat([head, sound]))
  return file
}

// --- what Google understands, and what Gemini does about it ---
const KEY = 'a-key-for-the-check-1234'
/** What the next voices are understood as, in turn. When they go on after a pause it hears the same from the beginning, and that is still the same sentence. */
let words = []
let half = { sound: Buffer.alloc(0), word: '' }
const hears = (sound) => {
  const goesOn = half.sound.length > 0 && sound.length > half.sound.length && sound.subarray(0, half.sound.length).equals(half.sound)
  half = { sound, word: goesOn ? half.word : (words.shift() ?? '') }
  return half.word
}
const BIG = 'look through my notes and write one like them'
const ANSWERS = {
  'turn off dark mode': [{ click: ['Settings', 'Display', 'turn off Dark mode'] }, { talk: 0, say: 'Dark mode is off now.', sound: 1500 }],
  'go home': [{ click: ['Back', 'Back'] }],
  'open mail': [{ click: ['Mail'] }],
  'and go back': [{ click: ['Back'] }],
  [BIG]: [{ call: 'hand_over', args: { why: 'it has to read' } }],
  'in short sentences': [{ call: 'tell_assistant', args: { message: 'in short sentences' } }],
  'and in blue': [{ call: 'tell_assistant', args: { message: 'and in blue' } }],
  'may only go on when': [{ talk: 0, say: 'Shall I press Send?', sound: 900 }],
  'go ahead': [{ call: 'answer_question', args: { answer: 'yes' } }, { talk: 0, say: 'Okay.' }],
  'the second one': [{ call: 'answer_question', args: { answer: 'Sales' } }],
  'how far are you': [{ talk: 0, say: 'It is still reading your notes.', sound: 900 }]
}
const steps = (q) => {
  const said = (q.heard ?? q.text ?? '').toLowerCase()
  // Asked whether that was all of it, it says "Done".
  if (/^(one check|not finished)\./.test(said)) return []
  // The last one: before it can stand what is being done.
  const at = (k) => said.lastIndexOf(k)
  const last = Object.keys(ANSWERS).reduce((a, b) => (at(b) > at(a) ? b : a))
  return at(last) < 0 ? ['nothing'] : ANSWERS[last]
}

// --- what the stand-in assistant does ---
const tool = (name, input) => ({ type: 'tool_use', name: `mcp__celeste-devices__${name}`, input })
let turn = 0
const seen = []
let mayFinish = false
/** What it asks next: before it presses Send, and which team. */
let asks = []
let hwnd = 0
const TEAM = { questions: [{ question: 'Which team should hear about it?', header: 'Team', multiSelect: false, options: [{ label: 'Design', description: 'Four people' }, { label: 'Sales', description: 'Two people' }] }] }
const wait = (seconds) => ({ do: 'wait', seconds })
const script = (r) => {
  if (!r.body.tools?.length) return [{ type: 'text', text: 'Working.' }]
  seen.push(JSON.stringify(r.body.messages))
  turn++
  if (turn === 1) return [tool('desktop_do', { doing: 'Reading your notes', steps: [{ do: 'click', name: 'Notes' }, { do: 'type', text: 'Milk, bread' }] })]
  const next = asks.shift()
  // Celeste was brought back, and is in front of it.
  if (next === 'focus') return [tool('desktop_focus_window', { id: hwnd })]
  if (next === 'send') return [tool('desktop_do', { doing: 'Telling the team', steps: [{ do: 'click', name: 'Mail' }, wait(0.6), { do: 'click', name: 'Send' }] })]
  if (next === 'team') return [{ type: 'tool_use', name: 'AskUserQuestion', input: TEAM }]
  if (!mayFinish && turn < 60) return [tool('desktop_wait', { seconds: 1 })]
  return [{ type: 'text', text: 'The new note is written.' }]
}
const told = (text) => seen.some((s) => s.includes(text))
/** Google's limit for the first model: from then on it takes no conversation with it. */
const QUOTA = { code: 1011, reason: 'You exceeded your current quota' }
let usedUp = false
const models = () => google.conversations.map((c) => c.setup.model)

let google
let stub
let app
let target
let letGo = () => undefined
try {
  await nobodyIsHere()
  stub = await startStub(script)
  google = await startGemini({ key: KEY, steps, hears, refuses: (_n, model) => (usedUp && model === 'gemini-live-1' ? QUOTA : undefined) })
  const program = join(profile, 'gemini.cjs')
  writeFileSync(program, 'process.exit(1)\n')
  const microphone = await track()
  const env = { ...stub.env, CELESTE_GEMINI_LIVE_URL: google.url, CELESTE_GEMINI_PROGRAM: program, CELESTE_GEMINI_BASE_URL: 'http://127.0.0.1:9' }
  const chromiumArgs = ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${microphone}%noloop`, '--mute-audio']
  app = await launch({ width: 1040, height: 700, theme: null, profile, env, chromiumArgs, entry: process.env.CELESTE_ENTRY || undefined, copilotKnowsNoOne: true })
  const { page } = app
  await page.getByRole('dialog', { name: 'Set up Celeste' }).waitFor({ timeout: 20_000 })
  await saveSettings(page, { wizardDone: true, userName: 'Dana', desktopControl: true })
  await page.reload()
  await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI vendors' }).click()
  await pasteClaudeKey(page)
  await page.keyboard.press('Escape')
  await claudeReady(page)
  await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(0, 0))

  target = await electron.launch({ args: [join(import.meta.dirname, 'lib', 'voice-target.cjs')], env: { ...process.env, TARGET_X: '1080', TARGET_Y: '250' } })
  const tp = await target.firstWindow()
  await tp.waitForLoadState('domcontentloaded')
  hwnd = Number(await target.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE(0).toString()))
  mine.add(hwnd)
  const log = () => tp.evaluate(() => window.log)
  const home = () => tp.evaluate(() => ((window.log = []), (window.keys = []), (document.getElementById('notes').value = ''), window.go('home')))
  const call = (name, ...args) => page.evaluate(([n, a]) => window.celeste.core.call(n, a), [name, args])
  const body = () => page.locator('body').innerText()
  /** Something in the window with the microphone. Undefined when there is no such window. */
  const ear = (what) => app.app.evaluate(({ BrowserWindow }, [t, w]) => {
    const win = BrowserWindow.getAllWindows().find((x) => x.webContents.getTitle() === t)
    // It can close while it is asked: then there is none.
    return win && win.webContents.executeJavaScript(w).catch((err) => (/disposed|destroyed/i.test(String(err)) ? undefined : Promise.reject(err)))
  }, [EAR, what])
  const voices = () => google.conversations.flatMap((c) => c.questions).filter((q) => q.text === null)
  const sent = () => google.conversations.reduce((n, c) => n + c.got.filter((m) => m.startsWith('{"realtimeInput":')).length, 0)

  console.log('\n# The Voice screen')
  await page.getByRole('button', { name: 'Voice', exact: true }).click()
  const talking = page.getByRole('button', { name: /^How you talk to it/ })
  check('without a Gemini key nobody can hear, so it is written to', /Only writing/.test(await talking.innerText()))
  await talking.click()
  check('and it says what talking needs', (await page.getByRole('menuitem', { name: /^Connect Gemini to talk/ }).count()) === 1 && (await page.getByRole('menuitemradio', { name: /^Free talk/ }).getAttribute('aria-disabled')) === 'true')
  await page.keyboard.press('Escape')
  await page.evaluate((k) => window.celeste.secrets.set('vendor.gemini.key', k), KEY)
  await call('vendors.set', 'gemini', { account: 'API key ending 1234', method: 'key' })
  await page.reload()
  await page.getByRole('button', { name: 'Voice', exact: true }).click()
  await page.getByRole('button', { name: /^Model:/ }).click()
  await page.getByRole('menu').locator('div', { hasText: /^Claude/ }).getByRole('menuitemradio').first().click()
  const chooseWindow = async () => {
    await page.getByRole('button', { name: /^What it may use/ }).click()
    await page.getByRole('menuitemradio', { name: /^Voice control target/ }).click()
  }
  await chooseWindow()
  const start = page.getByRole('button', { name: 'Start and talk' })
  check('with a key it is free talk, and it can start with nothing written', /Free talk/.test(await talking.innerText()) && (await until(() => start.isEnabled())))
  check('it says what goes to Google, and when', /Whenever somebody speaks near the microphone, that goes to Google/.test(await body()), await body())
  await talking.click()
  await sleep(250)
  await page.screenshot({ path: join(out, 'voice-talk-ways.png') })
  check('there are three ways, and a switch for its voice', (await page.getByRole('menuitemradio').count()) === 3 && (await page.getByRole('menuitemcheckbox', { name: 'It answers aloud' }).getAttribute('aria-checked')) === 'true')
  await page.keyboard.press('Escape')
  check('until Start there is no microphone', (await ear('1')) === undefined && google.knocks === 0)

  let star
  const picture = async (name) => writeFileSync(join(out, `voice-talk-${name}.png`), await star.page.screenshot())
  const says = (re, ms) => until(async () => re.test(await star.line()), ms)
  const how = () => star.page.locator('#how').textContent()
  const mic = () => star.page.locator('#mic').getAttribute('class')
  const begin = async (...heard) => {
    words = heard
    await start.click()
    star = await theBar(app.app)
    if (!star) throw new Error('The bar did not come: ' + (await body()))
    mine.add((await star.info()).hwnd)
    await until(async () => (await mic()).includes('hears'), 12_000)
  }

  if (!only || only === 'quick') {
    console.log('\n# Free talk')
    await begin('Please turn off dark mode.', 'Now go home.')
    check('the bar listens, and says so', (await how()) === 'Free talk' && (await mic()).includes('hears') && (await star.page.locator('#field').getAttribute('placeholder')) === 'Just say it, or write it here', [await how(), await mic(), await star.line()])
    await picture('free')
    await sleep(700)
    check('while nobody talks, no sound leaves the computer', sent() === 0, sent())
    check('somebody talks, and it is done', await until(async () => same(await log(), ['Settings', 'Display', 'Dark mode off']), 15_000), [await log(), await star.line(), voices().length])
    const long = (voices()[0]?.sound.length ?? 0) / (RATE * 2)
    check('only the voice was sent, and all of it', long > 1.2 && long < 4.5, long)
    check('it answers, on the bar and aloud', (await says(/^Dark mode is off now\.$/)) && (await until(() => ear('saying.size > 0'), 4000)), await star.line())
    // What the loudspeaker gets, and not only that it gets something: the stand-in's voice is a tone of 330 Hz, with a peak of 5000 out of 32768.
    const tone = await ear(`new Promise((done) => { const a = mouth.createAnalyser(); a.fftSize = 4096; volume.connect(a); setTimeout(() => { const x = new Float32Array(4096); a.getFloatTimeDomainData(x); let up = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) up++; done({ hz: up / (x.length / mouth.sampleRate), peak: Math.max(...x) }) }, 400) })`)
    check('and its voice sounds as it came from Google', Math.abs(tone.hz - 330) < 12 && Math.abs(tone.peak - 0.153) < 0.02, tone)
    await picture('says')
    check('the next thing is said without pressing anything', await until(async () => same((await log()).slice(3), ['Back', 'Back']), 15_000), [await log(), await star.line()])
    check('it says what it did', await says(/^Done: Back → Back$/), await star.line())
    check('and the keyboard stayed with the window', front() === hwnd)

    console.log('\n# The headset is pulled out')
    await home()
    // Chromium says it to the page in this way. The next microphone is the same one here, and the recording begins again.
    words = ['Open mail.']
    check('(the microphone is open)', await ear('window.old = stream; stream.getAudioTracks()[0].dispatchEvent(new Event("ended")); true'))
    check('it takes the next microphone', await until(() => ear('!!stream && stream !== window.old')))
    check('and goes on listening', await until(async () => same(await log(), ['Mail']), 15_000), [await log(), await star.line(), voices().length])
    await until(async () => /^Done/.test(await star.line()))
    await home()

    console.log('\n# Muted')
    await star.press('#mic')
    check('a press on the microphone closes it', (await until(async () => (await how()) === 'Muted')) && (await until(() => ear('stream === null'))))
    await picture('muted')

    console.log('\n# Press to talk, after the first model was used up')
    check('until now it was one conversation with the first model', same(models(), ['models/gemini-live-1']), models())
    usedUp = true
    google.conversations.at(-1).drop(QUOTA.code, QUOTA.reason)
    await tp.evaluate(() => void (window.log = []))
    words = ['Open mail.', 'This must never be sent.']
    await star.press('#how')
    check('a press on the words under it changes the way of talking', (await until(async () => (await how()) === 'Press to talk')) && (await until(() => ear('!!stream'))))
    check('and that is remembered', (await call('app.bootstrap')).settings.voiceHow === 'press')
    await picture('press')
    await sleep(1200)
    const before = sent()
    const keys = talkKeys((await star.page.locator('#field').getAttribute('placeholder')) ?? '')
    letGo = hold(...keys)
    check('while the keys are held it listens', await until(async () => (await mic()).includes('held'), 2000))
    await sleep(5200)
    check('and presses nothing', (await log()).length === 0)
    letGo()
    letGo = () => undefined
    check('when they are let go, it is done', await until(async () => same(await log(), ['Mail'])), [await log(), await star.line(), voices().length])
    check('and the other model did it, without a word about it', same(models().slice(1), ['models/gemini-4-live']) && !/limit|Google/.test(await star.line()), [models(), await star.line()])
    const after = sent()
    check('what was said was sent', after > before)
    // The other voice comes 14 seconds after the microphone was opened, for about two seconds.
    await sleep(8800)
    check('what is said without the keys is not', sent() === after && !voices().some((q) => q.heard === 'This must never be sent.'), [after, sent()])
    press(...keys)
    check('a short press opens the field', await until(async () => front() === (await star.info()).hwnd))
    await until(() => star.page.evaluate(() => document.activeElement?.id === 'field'))
    await type('and go back')
    press(ENTER)
    check('and writing works as well', await until(async () => same(await log(), ['Mail', 'Back'])), await log())
    const got = await tp.evaluate(() => window.keys.join(' '))
    check('no letter reached the window, and no space', /^(?:(?:Control|Shift|Alt|Unidentified) ?)*$/.test(got), got)
    await star.press('#stop')
    check('after Stop there is no microphone, and Google’s line is closed', (await until(async () => (await ear('1')) === undefined)) && (await until(() => google.conversations.every((c) => c.closed !== null))))
    // The list of times: only numbers, and nothing of what was said, pressed or read.
    const kept = readFileSync(join(profile, 'voice-times.jsonl'), 'utf8')
    const times = kept.trim().split('\n').map((l) => JSON.parse(l))
    const spoken = times.filter((t) => t.kind === 'quick' && t.by === 'said')
    console.log(`      ${times.map((t) => `${t.by} ${t.early ? 'early ' : ''}answer ${t.answer} press ${t.press} end ${t.end}`).join(' | ')}`)
    check('Gemini was asked before it was sure that they had finished', spoken.filter((t) => t.early || t.again).length === 3, spoken)
    check('and once more when they went on after a comma, with all of it', spoken.some((t) => t.again === 1) && voices().some((q) => /They had not finished yet/.test(q.told.join())), spoken)
    check('how long it took is written down, without a word of it', spoken.length >= 4 && !/mail|dark|back|home|settings/i.test(kept), kept)
    await call('voice.talk', { how: 'free' })
    await celesteIsAway(app.app, true)
    await sleep(6500)
  }

  if (!only || only === 'big') {
    console.log('\n# A big task, talked with while it is being done')
    await home()
    await begin(`Please ${BIG}.`, 'Tell it: in short sentences.')
    check('a wish that was said and is too big is asked about', await says(/^This is a big one\. Let Claude Agent do it\?/, 15_000), await star.line())
    await star.press('#yes')
    const doing = await until(async () => (await tp.locator('#notes').inputValue()) === 'Milk, bread', 25_000)
    check('after Yes an assistant does it', doing, [await star.line(), seen.length])
    check('what is said meanwhile reaches the assistant', await until(() => told('in short sentences'), 15_000), [await star.line(), voices().map((q) => q.heard)])
    await picture('working')
    check('the bar says that it was heard', (await star.line()) !== '')
    await celesteIsAway(app.app, true)
    const more = page.getByRole('textbox', { name: 'Say something to it' })
    await more.waitFor()
    await page.screenshot({ path: join(out, 'voice-talk-screen.png') })
    await more.fill('and in blue')
    await more.press('Enter')
    check('and what is written in Celeste too', await until(() => told('and in blue')), await body())
    await more.fill('how far are you?')
    await more.press('Enter')
    check('a question is answered while it works', await says(/^It is still reading your notes\.$/), await star.line())
    check('and the work goes on', (await call('voice.now')).on === true && seen.length > 0)

    console.log('\n# Its questions, answered with the voice')
    words = []
    const talkedBefore = voices().length
    asks = ['focus', 'send', 'team']
    check('before it presses Send it asks, on the bar and aloud', (await says(/^Press “Send”\?$/, 15_000)) && (await until(() => ear('saying.size > 0'), 6000)), await star.line())
    const inChat = () => call('app.bootstrap').then((b) => b.sessions[0]?.status)
    check('and in the chat', (await inChat()) === 'waiting', await inChat())
    check('the bar says that it can be answered by saying it', await until(async () => (await star.heard()) === 'Say yes or no'), await star.heard())
    // The microphone is opened again, so the recording begins again.
    words = ['Yes, go ahead.', 'The second one.']
    await star.press('#mic')
    await until(() => ear('stream === null'))
    check('muted, it does not say that', await until(async () => (await star.heard()) !== 'Say yes or no'), await star.heard())
    await star.press('#mic')
    await sleep(400)
    await picture('asking')
    check('nothing is pressed before the answer', !(await log()).includes('Send'), await log())
    check('a spoken yes presses it', await until(async () => (await log()).at(-1) === 'Send', 12_000), [await log(), await star.line(), voices().slice(talkedBefore).map((q) => q.heard)])
    check('and the card in the chat is answered', await until(async () => (await inChat()) === 'working' || /team/.test(await star.line())))
    check('a question with a choice is on the bar', await says(/^Which team should hear about it\? Design · Sales$/, 15_000), await star.line())
    await picture('choice')
    check('and what they say is what they chose', await until(() => seen.some((s) => /Which team should hear about it\?\\*"=\\*"Sales/.test(s)), 15_000), [await star.line(), voices().slice(talkedBefore).map((q) => q.heard)])
    mayFinish = true
    check('the bar ends with the assistant’s words', await says(/^The new note is written\.$/, 20_000), await star.line())
    check('and it goes on listening', (await call('voice.now')).on === true && (await until(async () => (await mic()).includes('hears'))), await mic())
    const { sessions } = await call('app.bootstrap')
    check('one session, stored under Voice', same(sessions.map((s) => s.mode), ['voice']), sessions)
    // What Windows says when the person locks it. Really locking it would end this check.
    await app.app.evaluate(({ powerMonitor }) => void powerMonitor.emit('lock-screen'))
    check('a computer that locks ends all of it', (await until(async () => !(await call('voice.now')).on)) && (await until(async () => (await ear('1')) === undefined)) && google.conversations.every((c) => c.closed !== null))
    check('and the bar says why', await says(/^The computer was locked\./), await star.line())
  }
} catch (err) {
  console.error(err)
  failures.push('the script itself failed')
  console.log('What the assistant got:', JSON.parse(seen.at(-1) ?? '[]').flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'tool_result').map((c) => JSON.stringify(c.content).slice(0, 500)).filter((c) => !/Waited 1 seconds/.test(c)).join('\n'))
  await app?.page.screenshot({ path: join(out, 'voice-talk-failure.png'), timeout: 3000 }).catch(() => undefined)
} finally {
  letGo()
  await target?.close().catch(() => undefined)
  await app?.close().catch(() => undefined)
  await google?.stop().catch(() => undefined)
  await stub?.stop().catch(() => undefined)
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

console.log(failures.length ? `\n${failures.length} failed: ${failures.join('; ')}` : '\nAll checks passed.')
process.exit(failures.length ? 1 : 0)
