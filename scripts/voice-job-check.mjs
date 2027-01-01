// Big tasks from the Voice screen (docs/plans/VOICE_CONTROL_PLAN.md, section 16), in the real built app, with the real mouse and keyboard, against a
// window of our own (scripts/lib/voice-target.cjs). Claude is real (the real SDK and program); what it says is chosen by a stand-in for Anthropic's API.
// Three tasks: one on the whole computer that uses two programs, writes, asks a question, waits for Yes before Send and takes a word from the person on
// the way, and then the next one in the same session; one in a chat that knows what was said there, kept to one window, and stopped; and a quick request that turns out to be too big.
// Before them a question that is looked up on the web, out of sight, with a file along: the web is a stand-in too, and this part moves no mouse.
// npm run verify:voice-job   (Windows only; no account, no cost). One of them alone: node scripts/voice-job-check.mjs look|whole|chat|big
//
// It MOVES THE REAL MOUSE and types for about a minute. Leave the mouse and keyboard alone while it runs. It opens Windows' Calculator and closes it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { startGemini } from '../src/core/testing/gemini-live.ts'
import { launch, saveSettings } from './lib/app.mjs'
import { celesteIsAway, closeWindow, ENTER, front, frontName, mine, nobodyIsHere, press, theBar, type } from './lib/hands.mjs'
import { claudeReady, echo, pasteClaudeKey, say, startStub } from './lib/stub.mjs'

if (process.platform !== 'win32') {
  console.log('This works on Windows only for now: nothing to check on this system.')
  process.exit(0)
}

const out = join(import.meta.dirname, '.output')
mkdirSync(out, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'celeste-voice-job-'))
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

// --- what the stand-in assistant does ---
const TASKS = {
  look: 'How late is the museum open tonight, and does that fit this plan?',
  more: 'and is it far from this place',
  next: 'and now go back to the start',
  whole: 'Turn off dark mode, write that down, open the calculator, and tell the team',
  chat: 'Go on with that in my window',
  big: 'look through my notes and write one like them'
}
const tool = (name, input) => ({ type: 'tool_use', name: `mcp__celeste-devices__${name}`, input })
const all = (doing, steps, more = {}) => [tool('desktop_do', { doing, steps, ...more })]
const click = (name) => ({ do: 'click', name })
/** It has the computer for so many seconds. One long wait would be over as soon as the screen stands still. */
const hold = (seconds) => tool('desktop_do', { steps: Array.from({ length: seconds }, () => ({ do: 'wait', seconds: 1 })), look: 'none' })
const question = { questions: [{ question: 'Which team should hear about it?', header: 'Team', multiSelect: false, options: [{ label: 'Design', description: 'Four people' }, { label: 'Sales', description: 'Two people' }] }] }
const rounds = {
  look: [
    () => [tool('web_search', { query: 'city museum opening hours' })],
    () => [tool('web_read', { url: `${web.url}/guessed` })],
    () => [tool('web_read', { url: `${web.url}/hours` })],
    () => [tool('web_read', { url: 'http://192.168.1.1/' })],
    () => [tool('web_search', { query: 'city museum tickets' })],
    () => [hold(5)],
    () => [tool('desktop_release_control', { said: 'It is open until ten tonight, so your plan fits.' })],
    () => [{ type: 'text', text: 'Open until ten, so the plan fits.' }]
  ],
  whole: [
    () => [tool('desktop_screenshot', {})],
    // What is in front now is somebody else's window, so it goes to the right one first.
    () => [tool('desktop_focus_window', { id: seen.target })],
    () => all('Step 1 of 3: turning off dark mode', [click('Settings'), click('Display'), click('Dark mode'), { do: 'wait', seconds: 6 }]),
    () => all('Step 2 of 3: writing it down', [click('Notes'), { do: 'type', text: 'Dark mode is off' }]),
    () => [tool('desktop_open', { name: 'Calculator' })],
    () => [{ type: 'tool_use', name: 'AskUserQuestion', input: question }],
    () => [tool('desktop_focus_window', { id: seen.target })],
    () => all('Step 3 of 3: telling the team', [click('Back'), { do: 'wait', seconds: 0.6 }, click('Back'), { do: 'wait', seconds: 0.6 }, click('Mail'), click('Send')]),
    () => [hold(9)],
    () => [tool('desktop_release_control', { said: 'Dark mode is off, it is written down, and Design knows.' })],
    () => [{ type: 'text', text: 'I switched dark mode off, wrote it down and told Design.' }]
  ],
  next: [() => all('Going back', [click('Back')]), () => [{ type: 'text', text: 'There you go.' }]],
  chat: [
    () => [tool('desktop_open', { name: 'Calculator' })],
    () => all('Having a look around', [click('Settings')], { look: 'both' }),
    () => [hold(10)],
    () => [{ type: 'text', text: 'This must never be said.' }]
  ],
  big: [
    () => all('Reading your notes', [click('Notes'), { do: 'type', text: 'one like them' }]),
    () => [{ type: 'text', text: 'I read them all.\n\n**Done:** the new note is written.' }]
  ]
}
const seen = { target: 0, results: [], images: 0 }
let round = ''
let step = 0
const script = (r) => {
  // Claude Code asks for small things of its own on the side, without tools.
  if (!r.body.tools?.length) return [{ type: 'text', text: 'Working.' }]
  const text = r.last.text
  const begins = r.last.kind === 'text' && Object.keys(TASKS).find((k) => text.includes(TASKS[k]))
  if (begins) {
    round = begins
    step = 0
  } else if (r.last.kind === 'text' && !round) return echo(r)
  seen.results.push({ round, step, text, isError: r.last.isError === true, picture: r.resultImageBytes > 0 })
  const next = rounds[round]?.[step++]?.()
  if (!next) return [{ type: 'text', text: 'Nothing more to do.' }]
  return next
}
/** What came back for the nth thing the assistant did, counted from 1. */
const result = (name, n) => seen.results.find((r) => r.round === name && r.step === n)
const asked = () => JSON.stringify(stub.requests.map((r) => r.body))

/** The web: a search page as DuckDuckGo builds it, and a page that is empty until its script has run. It writes down what it was asked, and with which cookies. */
const web = { url: '', asked: [], server: null }
const startWeb = () =>
  new Promise((ready) => {
    web.server = createServer((req, res) => {
      web.asked.push({ path: req.url, cookie: req.headers.cookie ?? '' })
      const page = (body, status = 200) => (res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'who=somebody; Max-Age=9999' }), res.end(`<!doctype html><title>City Museum</title><body>${body}</body>`))
      const { pathname } = new URL(req.url, 'http://x')
      if (pathname === '/DuckDuckGo')
        return page(`<main></main><script>setTimeout(() => (document.querySelector('main').innerHTML = '<article data-testid="ad"><a data-testid="result-title-a" href="https://ads.example/">Buy tickets here</a></article><article data-testid="result"><h2><a data-testid="result-title-a" href="${web.url}/hours">City Museum: opening hours</a></h2><div data-result="snippet">When you can come.</div></article>'), 300)</script>`)
      if (pathname === '/hours') return page(`<nav>Menu</nav><main></main><img src="/picture.png"><a href="/tickets">Tickets</a><script>setTimeout(() => (document.querySelector('main').textContent = 'Tonight the museum is open until ten. ' + 'It has rooms on three floors. '.repeat(20)), 500)</script>`)
      return page('Not here', 404)
    }).listen(0, '127.0.0.1', () => ((web.url = `http://127.0.0.1:${web.server.address().port}`), ready()))
  })

let stub
let google
let app
let target
let calculator = 0
try {
  await nobodyIsHere()
  await startWeb()
  stub = await startStub(script)
  const KEY = 'a-key-for-the-check-1234'
  google = await startGemini({ key: KEY, steps: (q) => (q.text?.includes(TASKS.big) ? [{ call: 'hand_over', args: { why: 'it has to read' } }] : []) })
  // Gemini's own program (for chats) is not part of this: a stand-in that ends at once, or Celeste would download the real one.
  const program = join(profile, 'gemini.cjs')
  writeFileSync(program, 'process.exit(1)\n')
  const env = { ...stub.env, CELESTE_WEB_STAND_IN: web.url, CELESTE_GEMINI_LIVE_URL: google.url, CELESTE_GEMINI_PROGRAM: program, CELESTE_GEMINI_BASE_URL: 'http://127.0.0.1:9' }
  app = await launch({ width: 1040, height: 700, theme: null, profile, env, entry: process.env.CELESTE_ENTRY || undefined, copilotKnowsNoOne: true })
  const { page } = app
  await page.getByRole('dialog', { name: 'Set up Celeste' }).waitFor({ timeout: 20_000 })
  await saveSettings(page, { wizardDone: true, userName: 'Dana', desktopControl: true, voiceHow: 'write' })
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
  seen.target = Number(await target.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE(0).toString()))
  const log = () => tp.evaluate(() => window.log)
  const home = () => tp.evaluate(() => ((window.log = []), (document.getElementById('notes').value = ''), window.go('home')))
  const notes = () => tp.locator('#notes').inputValue()

  const wish = page.getByRole('textbox', { name: 'What should I do?' })
  const start = page.getByRole('button', { name: 'Start', exact: true })
  const now = () => page.evaluate(() => window.celeste.core.call('voice.now', []))
  const celeste = (what) => celesteIsAway(app.app, what === 'restore')
  const sessions = () => page.evaluate(() => window.celeste.core.call('app.bootstrap', [])).then((b) => b.sessions)
  const open = () => page.evaluate(() => window.celeste.core.call('voice.windows', [])).then((l) => l.map((w) => w.id))
  let star
  const picture = async (name) => writeFileSync(join(out, `voice-job-${name}.png`), await star.page.screenshot())
  const says = (re, ms) => until(async () => re.test(await star.line()), ms)

  if (!only || only === 'look') {
    console.log('\n# Something to find out, with a file')
    const plan = join(profile, 'plan.txt')
    const place = join(profile, 'place.txt')
    writeFileSync(plan, 'We come at nine in the evening.')
    writeFileSync(place, 'We sleep near the old harbour.')
    const chip = (name) => page.getByRole('button', { name: `Open ${name}`, exact: false })
    await page.getByRole('button', { name: 'Voice', exact: true }).click()
    await page.getByLabel('Files to attach').setInputFiles([plan])
    check('a file can be attached on the Voice screen, and is shown', await until(() => chip('plan.txt').isVisible()))
    await wish.fill(TASKS.look)
    await page.screenshot({ path: join(out, 'voice-job-files.png') })
    const before = (await open()).sort()
    await start.click()
    star = await theBar(app.app)
    check('the bar says what is being looked up', await says(/Looking up “city museum opening hours”/, 15_000), await star.line())
    check('the file goes to the assistant with the task, and is gone from the field', (await until(() => /plan\.txt|nine in the evening/.test(asked()))) && !(await chip('plan.txt').isVisible().catch(() => false)))
    check('the search gives the title, the address and what it says, and no advertisement', await until(() => /City Museum: opening hours\n.*\/hours\nWhen you can come/.test(result('look', 1)?.text ?? '')) && !/Buy tickets/.test(result('look', 1).text), result('look', 1)?.text)
    check('a guessed address is told to be none', await until(() => /answers 404.*Do not guess/.test(result('look', 2)?.text ?? ''), 15_000), result('look', 2)?.text)
    check('a page is read after its script has filled it, with its links', await until(() => /open until ten/.test(result('look', 3)?.text ?? ''), 15_000) && /Tickets: http/.test(result('look', 3).text), result('look', 3)?.text)
    check('the home network is out of reach', await until(() => /Only public pages/.test(result('look', 4)?.text ?? '')), result('look', 4)?.text)
    check('no window opened for it, and no picture of the screen was taken', await until(() => !!result('look', 5), 15_000) && same((await open()).sort(), before) && !seen.results.some((r) => r.round === 'look' && r.picture))
    check('it loaded no pictures, and kept no cookies from one time to the next', !web.asked.some((a) => a.path === '/picture.png') && web.asked.filter((a) => a.path.startsWith('/DuckDuckGo')).every((a) => a.cookie === ''), web.asked)
    await page.getByLabel('Files to attach').setInputFiles([place])
    check('while it works, another file can be attached', await until(() => chip('place.txt').isVisible()))
    await page.screenshot({ path: join(out, 'voice-job-files-more.png') })
    await page.getByRole('textbox', { name: 'Say something to it' }).fill(TASKS.more)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    check('and goes with what they say next', (await until(() => /place\.txt|old harbour/.test(asked()), 15_000)) && (await until(async () => !(await now()).files)))
    check('the answer itself is on the bar', await says(/open until ten tonight, so your plan fits/, 15_000), await star.line())
    await star.press('#stop')
    await until(async () => !(await now()).on)
    await star.press('#away').catch(() => undefined)
  }

  if (!only || only === 'whole') {
    console.log('\n# On the whole computer, from the Voice screen')
    await page.getByRole('button', { name: 'Voice', exact: true }).click()
    await wish.fill(TASKS.whole)
    const before = await open()
    await start.click()
    star = await theBar(app.app)
    if (!star) throw new Error('The bar did not come: ' + (await page.locator('body').innerText()))
    mine.add((await star.info()).hwnd)
    check('Celeste makes room, and the star’s bar says what was asked for', (await until(() => celeste())) && (await until(async () => (await star.heard()) === TASKS.whole)), await star.heard())
    check('the bar says what is being done, in the assistant’s words', await says(/^Step 1 of 3: turning off dark mode …$/), await star.line())
    await picture('working')
    check('several clicks from one call, each on a screen that the one before opened', await until(async () => same((await log()).slice(0, 3), ['Settings', 'Display', 'Dark mode off'])), await log())
    check('it had a picture of the screen before that, and one after', result('whole', 1)?.picture === true && (await until(() => result('whole', 3)))?.picture === true)
    check('it writes in a field', await until(async () => (await notes()) === 'Dark mode is off'), await notes())
    const waited = /Waited ([\d.]+) seconds: the screen stands still/.exec(result('whole', 3)?.text ?? '')
    check('a wait of 6 seconds is over as soon as the screen stands still', !!waited && Number(waited[1]) < 4.6, result('whole', 3)?.text)
    if (waited) console.log(`      it took ${waited[1]} s`)
    const opened = await until(() => result('whole', 5), 30_000)
    console.log(`      ${opened?.text.split('\n')[0]}`)
    calculator = Number(/window (\d+)/.exec(opened?.text ?? '')?.[1] ?? 0)
    if (before.includes(calculator)) calculator = 0
    check('it opens a program that is installed, and sees its window', opened?.isError === false && opened.picture && /^“Calculator” is open/.test(opened.text), opened?.text)
    check('the assistant asks something: the bar has the question, and what can be chosen', await says(/^Which team should hear about it\? Design · Sales$/), await star.line())
    await picture('question')
    await star.press('#show')
    check('Show brings Celeste, with the chat and the question', (await until(async () => !(await celeste()))) && (await until(async () => (await page.getByText('Which team should hear about it?').count()) > 0)))
    await page.screenshot({ path: join(out, 'voice-job-chat.png') })
    await page.getByText('Design', { exact: true }).first().click()
    const answer = page.getByRole('button', { name: /^(Send|Submit|Answer|Continue|Done)/ }).last()
    if (await answer.isEnabled().catch(() => false)) await answer.click().catch(() => undefined)
    check('after the answer Celeste goes away again', await until(() => celeste()))
    check('Send waits for a yes on the bar', await says(/^Press “Send”\?$/, 20_000), [await star.line(), result('whole', 8)?.text])
    check('and is not pressed before it', !(await log()).includes('Send'))
    const card = page.getByRole('button', { name: 'Allow', exact: true })
    check('the same question stands in the chat', await until(async () => (await card.count()) === 1))
    await picture('asking')
    await star.press('#yes')
    check('Yes presses it', await until(async () => (await log()).at(-1) === 'Send'), await log())
    check('and then nothing waits in the chat', await until(async () => (await card.count()) === 0))
    await until(() => result('whole', 8))
    check('it goes back to the first window, at the first try', result('whole', 7)?.isError === false, result('whole', 7)?.text)
    check('the assistant is told the request once', result('whole', 0)?.text.split(TASKS.whole).length === 2)
    await star.press('#pen')
    if (!(await until(() => front() === [...mine][0], 3000))) throw new Error('The field did not get the keyboard.')
    await until(() => star.page.evaluate(() => document.activeElement?.id === 'field'))
    await type('and nobody else')
    press(ENTER)
    check('what is written on the bar is heard', await says(/^Got it: “and nobody else”/), await star.line())
    check('it ends with the assistant’s own words', await says(/^Dark mode is off, it is written down, and Design knows\.$/, 20_000), await star.line())
    await picture('done')
    check('the assistant was told while it worked', await until(() => /and nobody else/.test(asked())))
    const first = await until(async () => ((await now()).state?.kind === 'done' ? await now() : null))
    check('and it waits for the next wish, with the cursor in the field', first?.on === true && (await until(() => front() === [...mine][0], 4000)), [first, frontName(), `the target is ${seen.target}, the calculator ${calculator}`])
    // What was looked up before this, when all parts run in one go, has a session of its own.
    const others = only ? 0 : 1
    check('the session is stored under Voice', same((await sessions()).map((s) => s.mode), Array(others + 1).fill('voice')), await sessions())
    await type(TASKS.next)
    press(ENTER)
    check('the next one goes to the same session', (await says(/^There you go\.$/, 20_000)) && (await sessions()).length === others + 1 && result('next', 0)?.text.includes(TASKS.next), [await star.line(), (await sessions()).length])
    await star.press('#show')
    check('Show opens the chat, with what was done there', (await until(async () => !(await celeste()))) && (await until(async () => (await page.getByText('I switched dark mode off, wrote it down and told Design.').count()) > 0)))
    const chatText = await page.locator('body').innerText()
    check('the chat has the person’s words, and not what else the assistant was told', chatText.includes(TASKS.whole) && !/How to go about it/.test(chatText) && /How to go about it/.test(asked()))
    check('no card asked for the computer', !/Let the assistant (control|use)/.test(chatText))
    check('the session is open in Voice, and in its list', (await page.getByRole('button', { name: 'Voice', exact: true }).getAttribute('aria-current')) === 'page' && (await page.locator('[data-session-row]').count()) === others + 1)
    await page.screenshot({ path: join(out, 'voice-job-list.png') })
    await page.getByRole('button', { name: 'Chat', exact: true }).click()
    check('and not among the chats', (await page.locator('[data-session-row]').count()) === 0)
    await page.getByRole('button', { name: 'Voice', exact: true }).click()
    await page.getByRole('button', { name: 'New voice session' }).click()
    await sleep(500)
    check('the Voice screen says how it ended, and has a field for the next thing', /There you go\./.test(await page.getByRole('heading', { level: 1 }).innerText()) && (await page.getByRole('textbox', { name: 'Say something to it' }).count()) === 1)
    await page.screenshot({ path: join(out, 'voice-job-screen.png') })
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    check('Stop there ends it', await until(async () => !(await now()).on), await now())
    if (calculator) closeWindow(calculator)
  }

  if (!only || only === 'chat') {
    console.log('\n# In a chat, kept to one window, and stopped')
    round = ''
    await home()
    await page.getByRole('button', { name: 'Chat', exact: true }).click()
    await page.getByRole('button', { name: 'New chat' }).click()
    await say(page, 'My window is the one with the notes')
    await page.getByRole('textbox', { name: 'Message' }).fill(TASKS.chat)
    await page.getByRole('button', { name: 'Do it on this computer' }).click()
    const dialog = page.getByRole('dialog')
    check('the star in the message box takes what was written along', (await dialog.getByRole('textbox', { name: 'What should I do?' }).inputValue()) === TASKS.chat)
    await dialog.getByRole('button', { name: /^What it may use/ }).click()
    await page.getByRole('menuitemradio', { name: /^Voice control target/ }).click()
    const count = () => page.evaluate(() => window.celeste.core.call('app.bootstrap', [])).then((b) => b.sessions.length)
    const chats = await count()
    await dialog.getByRole('button', { name: 'Start', exact: true }).click()
    const second = await until(() => result('chat', 0))
    const body = stub.requests.findLast((r) => r.last.text.includes(TASKS.chat))?.body
    check('the same assistant does it, and knows what was said before', !!second && JSON.stringify(body?.messages).includes('My window is the one with the notes'))
    check('in the same chat', (await count()) === chats)
    const refused = await until(() => result('chat', 1))
    check('it cannot open another program', refused?.isError === true && /no other program can be opened/.test(refused.text), refused?.text)
    const look = await until(() => result('chat', 2))
    check('it gets a picture and the names of that window', look?.picture === true && /“Settings”|“Display”/.test(look.text) && same(await log(), ['Settings']), look?.text?.slice(0, 200))
    star = await theBar(app.app)
    await sleep(800)
    await star.press('#stop')
    check('Stop on the bar ends it at once', await says(/^You pressed Stop\.$/), await star.line())
    check('and stops the assistant in the chat too', (await until(async () => !(await now()).on)) && (await sleep(1200), !seen.results.some((r) => r.round === 'chat' && r.step > 3) && !/This must never be said/.test(asked())), seen.results.filter((r) => r.round === 'chat').map((r) => r.step))
    await celeste('restore')
  }

  if (!only || only === 'big') {
    console.log('\n# A quick request that is too big')
    round = ''
    await home()
    await page.evaluate((k) => window.celeste.secrets.set('vendor.gemini.key', k), KEY)
    await page.evaluate(() => window.celeste.core.call('vendors.set', ['gemini', { account: 'API key ending 1234', method: 'key' }]))
    await page.reload()
    await page.getByRole('button', { name: 'Voice', exact: true }).click()
    await page.getByRole('button', { name: /^What it may use/ }).click()
    await page.getByRole('menuitemradio', { name: /^Voice control target/ }).click()
    await page.getByText(/goes to Google/).waitFor()
    // Gemini is connected too now, and could be chosen: here Claude takes over.
    await page.getByRole('button', { name: /^Model:/ }).click()
    await page.getByRole('menu').locator('div', { hasText: /^Claude/ }).getByRole('menuitemradio').first().click()
    await until(async () => /Claude/.test((await page.getByRole('button', { name: /^Model:/ }).getAttribute('aria-label')) ?? ''))
    await wish.fill(TASKS.big)
    const calls = stub.requests.length
    await start.click()
    star = await theBar(app.app)
    check('the person is asked before an assistant gets to see the window', (await says(/^This is a big one\. Let Claude Agent do it\? It sees pictures of this window\.$/, 12_000)) && stub.requests.length === calls, await star.line())
    await picture('hand-over')
    const was = await star.info()
    await star.press('#yes')
    check('after Yes the assistant does it', await until(async () => (await notes()) === 'one like them', 20_000), [await notes(), await star.line(), await now()])
    check('the bar stays where it is, and is the same one', same(await star.info(), was), [await star.info(), was])
    check('and the bar ends with the end of its answer', await says(/^Done: the new note is written\.$/), await star.line())
    check('then the quick way has the window again', (await now()).on === true && (await until(() => front() === was.hwnd, 4000)))
    await star.press('#stop')
    check('Stop ends all of it', await until(async () => !(await now()).on))
    await star.press('#away')
    check('the cross closes the bar', await until(async () => !(await star.info())))
  }
} catch (err) {
  console.error(err)
  failures.push('the script itself failed')
  console.log('What the assistant got:', JSON.stringify(seen.results.map((r) => [r.round, r.step, r.isError, /window|Window/.test(r.text) && r.round === 'whole' ? r.text.slice(0, 60) : r.text.slice(0, 160)])))
  await app?.page.screenshot({ path: join(out, 'voice-job-failure.png'), timeout: 3000 }).catch(() => undefined)
} finally {
  if (calculator) closeWindow(calculator)
  await target?.close().catch(() => undefined)
  await app?.close().catch(() => undefined)
  await google?.stop().catch(() => undefined)
  await stub?.stop().catch(() => undefined)
  web.server?.close()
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
