// Quick things on the whole computer, with a big task beside them (docs/plans/VOICE_CONTROL_PLAN.md, section 20), in the real built app, with the real
// mouse, against two windows of our own (scripts/lib/voice-target.cjs). Google and Anthropic are stand-ins that answer at once, so the times that it
// prints are what Celeste itself needs: reading the names, moving the mouse, clicking.
// npm run verify:voice-both   (Windows only; no account, no cost)
// With the word "tabs" after it only the part with a browser is done: three tabs in an Edge of its own, with a profile that is thrown away.
//
// It MOVES THE REAL MOUSE for about a minute. Leave the mouse and keyboard alone while it runs.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { startGemini } from '../src/core/testing/gemini-live.ts'
import { launch, saveSettings } from './lib/app.mjs'
import { bringToFront, browserWindow, celesteIsAway, closeWindow, clickAt, front, frontName, mine, nobodyIsHere, theBar } from './lib/hands.mjs'
import { claudeReady, pasteClaudeKey, startStub } from './lib/stub.mjs'

if (process.platform !== 'win32') {
  console.log('This works on Windows only for now: nothing to check on this system.')
  process.exit(0)
}

const ONLY = process.argv[2]
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((f) => existsSync(f))
const PORT = 9371
const out = join(import.meta.dirname, '.output')
mkdirSync(out, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'celeste-voice-both-'))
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
    await sleep(25)
  }
}
const began = Date.now()
const phase = (name) => console.log(`\n# ${name}  (${Math.round((Date.now() - began) / 1000)} s)`)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// --- what Gemini does with what is asked for ---
const KEY = 'a-key-for-the-check-1234'
const ANSWERS = {
  'the mail, please': [{ click: ['Mail'] }],
  'and back': [{ click: ['Back'] }],
  'my music': [{ call: 'open', args: { program: 'Music room' } }, { click: ['Library'] }],
  'no sound, and sound again': [{ call: 'press_keys', args: { keys: 'mute', times: 2 } }],
  'the first window': [{ call: 'open', args: { program: 'Voice control target' } }],
  'a program that nobody has': [{ call: 'open', args: { program: 'Qwertzuiop' } }, { talk: 0, say: 'I cannot find that one.' }],
  'music out of the way': [{ call: 'press_keys', args: { keys: 'win+d' } }, { call: 'window', args: { how: 'minimize', program: 'Music room' } }],
  'as large as it goes': [{ call: 'window', args: { how: 'maximize' } }],
  'as it was before': [{ call: 'window', args: { how: 'restore', program: '' } }],
  // Gemini knows an address, and there is a program of that name.
  'Bring Musicroom to the front': [{ call: 'open', args: { site: 'musicroom.example.com' } }],
  'when does the museum open': [{ call: 'search_web', args: { question: 'city museum hours', page: '' } }, { talk: 0, say: 'From nine to five.' }],
  'which ones are the newest': [{ talk: 0, say: 'Those of May.' }],
  // Only the name on the button, as the owner's request went wrong: it is told the whole names, and then it says which.
  'close the tab Cherries': [{ click: ['Close tab'] }, { click: ['Close tab (of “Cherries”)'] }],
  'close the tab Berries': [{ call: 'press_keys', args: { keys: 'ctrl+w' } }, { click: ['Close tab (of “Berries”)'] }],
  'read all my notes': [{ call: 'hand_over', args: { request: 'read them' } }, { talk: 0, say: 'It is on it.' }],
  'read them again': [{ call: 'hand_over', args: { request: 'read them' } }, { talk: 0, say: 'It is on it.' }],
  'home': [{ click: ['Home'] }],
  'slowly now': [{ click: ['Library'], after: 2500 }]
}
const steps = (q) => {
  const text = q.text ?? ''
  if (text.startsWith('[Tell the person')) return [{ talk: 0, say: 'Your notes are read.', sound: 300 }]
  const words = text.split('\n').at(-1)
  const wish = Object.keys(ANSWERS).find((k) => words.includes(k))
  // Asked whether that was all of it, it says "Done".
  return wish ? ANSWERS[wish] : []
}

// --- what the stand-in assistant does ---
const tool = (name, input) => ({ type: 'tool_use', name: `mcp__celeste-devices__${name}`, input })
const seen = []
/** What it does next. Nothing there: it waits, as one that reads something. */
let does = []
let finish = false
const script = (r) => {
  if (!r.body.tools?.length) return [{ type: 'text', text: 'Working.' }]
  seen.push(JSON.stringify(r.body.messages))
  const next = does.shift()
  if (next) return next
  if (finish) return ((finish = false), [{ type: 'text', text: 'All three notes are read.' }])
  return [tool('desktop_wait', { seconds: 1 })]
}
const results = () => JSON.parse(seen.at(-1) ?? '[]').flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'tool_result').map((c) => JSON.stringify(c.content).slice(0, 700))

// A search page of our own, for what is looked up out of sight.
const web = { url: '', asked: [], server: null }
const startWeb = () =>
  new Promise((ready) => {
    web.server = createServer((req, res) => {
      web.asked.push(req.url)
      res.writeHead(200, { 'content-type': 'text/html' }).end('<main><article data-testid="result"><a data-testid="result-title-a" href="https://museum.example/hours">Opening hours</a><div data-result="snippet">Open from nine to five.</div></article></main>')
    }).listen(0, '127.0.0.1', () => ((web.url = `http://127.0.0.1:${web.server.address().port}`), ready()))
  })

const times = []
let google
let stub
let app
let first
let second
let edge
try {
  stub = await startStub(script)
  google = await startGemini({ key: KEY, steps })
  await startWeb()
  const program = join(profile, 'gemini.cjs')
  writeFileSync(program, 'process.exit(1)\n')
  const env = { ...stub.env, CELESTE_WEB_STAND_IN: web.url, CELESTE_GEMINI_LIVE_URL: google.url, CELESTE_GEMINI_PROGRAM: program, CELESTE_GEMINI_BASE_URL: 'http://127.0.0.1:9' }
  const targetAt = (title, x, y) => electron.launch({ args: [join(import.meta.dirname, 'lib', 'voice-target.cjs')], env: { ...process.env, TARGET_TITLE: title, TARGET_X: String(x), TARGET_Y: String(y) } })
  app = await launch({ width: 1040, height: 700, theme: null, profile, env, chromiumArgs: ['--use-fake-device-for-media-stream', '--mute-audio'], entry: process.env.CELESTE_ENTRY || undefined, copilotKnowsNoOne: true })
  const { page } = app
  await page.getByRole('dialog', { name: 'Set up Celeste' }).waitFor({ timeout: 20_000 })
  await saveSettings(page, { wizardDone: true, userName: 'Dana', desktopControl: true })
  const call = (name, ...args) => page.evaluate(([n, a]) => window.celeste.core.call(n, a), [name, args])
  await page.reload()
  await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI vendors' }).click()
  await pasteClaudeKey(page)
  await page.keyboard.press('Escape')
  await claudeReady(page)
  // Only now: three programs that start at once are slow on a busy computer.
  if (ONLY !== 'tabs') [first, second] = await Promise.all([targetAt('Voice control target', 1080, 200), targetAt('Music room', 980, 330)])
  await page.evaluate((k) => window.celeste.secrets.set('vendor.gemini.key', k), KEY)
  await call('vendors.set', 'gemini', { account: 'API key ending 1234', method: 'key' })
  await page.reload()
  await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(0, 0))
  const handle = async (t) => {
    const p = await t.firstWindow()
    await p.waitForLoadState('domcontentloaded')
    // When each thing was clicked, and not only that it was.
    await p.evaluate(() => {
      window.when = []
      const push = window.log.push.bind(window.log)
      window.log.push = (x) => (window.when.push(Date.now()), push(x))
    })
    const hwnd = Number(await t.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE(0).toString()))
    mine.add(hwnd)
    return { page: p, hwnd, log: () => p.evaluate(() => [...window.log]), when: () => p.evaluate(() => window.when.at(-1)) }
  }
  const [target, music] = ONLY === 'tabs' ? [] : [await handle(first), await handle(second)]
  await music?.page.evaluate(() => window.go('music'))
  const body = () => page.locator('body').innerText()

  await nobodyIsHere()
  phase('The start card')
  await page.getByRole('button', { name: 'Voice', exact: true }).click()
  await page.getByRole('button', { name: /^Model:/ }).click()
  await page.getByRole('menu').locator('div', { hasText: /^Claude/ }).getByRole('menuitemradio').first().click()
  const start = page.getByRole('button', { name: /^Start/ })
  await until(() => start.isEnabled())
  check('it says that Google gets the names in the window in front, and the assistant pictures for a big task', /everything that can be clicked in the window in front/.test(await body()) && /For a big task Claude Agent gets pictures of your main screen/.test(await body()), await body())
  await call('voice.talk', { how: 'press' })
  await sleep(200)
  await page.screenshot({ path: join(out, 'voice-both-start.png') })
  await start.click()
  const star = await theBar(app.app)
  if (!star) throw new Error('The bar did not come: ' + (await body()))
  mine.add((await star.info()).hwnd)
  const says = (re, ms) => until(async () => re.test(await star.line()), ms)
  /** The chip over the bar. It is there only while a big task is. */
  const theChip = async () => {
    for (const w of app.app.windows()) if ((await w.title().catch(() => '')) === 'Celeste task') return w
    return undefined
  }
  const chipShown = () => app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents?.getTitle() === 'Celeste task' && w.isVisible()))
  /** Says it, and gives how long it took until it was clicked. */
  const ask = async (label, words, where, wants) => {
    const began = Date.now()
    void call('voice.say', words)
    const ok = await until(async () => same((await where.log()).slice(-1), [wants]), 12_000)
    const ms = ok ? (await where.when()) - began : null
    times.push([label, ms])
    return ok
  }
  check('Celeste makes room', await until(() => celesteIsAway(app.app)))
  await sleep(900)

  if (EDGE && ONLY !== 'quick') {
    phase('A browser with three tabs')
    const pages = ['Apples', 'Berries', 'Cherries'].map((name) => {
      const file = join(profile, `${name}.html`)
      writeFileSync(file, `<title>${name}</title><h1>${name}</h1>`)
      return `file:///${file.replaceAll('\\', '/')}`
    })
    edge = spawn(EDGE, [`--user-data-dir=${join(profile, 'edge')}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--hide-crash-restore-bubble', `--remote-debugging-port=${PORT}`, '--window-position=300,150', '--window-size=1100,700', ...pages], { stdio: 'ignore' })
    const open = async () => (await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json(), () => [])).filter((p) => p.type === 'page' && p.url.startsWith('file:')).map((p) => p.title).sort()
    const all = ['Apples', 'Berries', 'Cherries']
    await until(async () => same(await open(), all), 25_000)
    const hwnd = await until(() => browserWindow(edge.pid), 5000)
    mine.add(hwnd)
    bringToFront(hwnd)
    await sleep(1500)
    const questions = () => google.conversations.flatMap((x) => x.questions).map((q) => q.text ?? '')
    const answers = () => google.conversations.flatMap((x) => x.results).map((r) => r.text ?? '')
    let began = Date.now()
    await call('voice.say', 'close the tab Cherries')
    check('of three tabs the one that was named is closed, and not the one that is open', (await until(async () => (await open()).length < 3, 12_000)) && same(await open(), ['Apples', 'Berries']), [await open(), await star.line(), frontName(), answers().slice(-2)])
    times.push(['a tab, with one question back', Date.now() - began])
    check('Gemini was told which tab is open, and whose each button is', /Apples \(tab, open now\)/.test(questions().join('\n')) && /Close tab \(of “Cherries”\)/.test(questions().join('\n')), questions().at(-1)?.slice(0, 900))
    check('and, when it named none, all of them', answers().some((a) => /Give the whole name of the one that is meant: .*Close tab \(of “Apples”\).*Cherries/.test(a)), answers().slice(-3))
    check('the bar says which tab', await says(/Cherries/), await star.line())
    await says(/^Done/)
    writeFileSync(join(out, 'voice-both-tabs.png'), await star.page.screenshot())
    began = Date.now()
    await call('voice.say', 'close the tab Berries')
    check('the keys that would close the open tab are not pressed, and the right one is closed', (await until(async () => (await open()).length < 2, 12_000)) && same(await open(), ['Apples']), [await open(), await star.line(), answers().slice(-2)])
    check('Gemini was told why', answers().some((a) => /Not pressed, because Ctrl\+W closes the tab that is open now, “Apples”/.test(a)), answers().slice(-3))
    times.push(['another tab, after keys that were refused', Date.now() - began])
    await says(/^Done/)
    closeWindow(hwnd)
    await until(async () => edge.exitCode !== null, 5000)
  }

  if (ONLY !== 'tabs') {
    phase('Quick things, whatever is in front')
    await until(() => bringToFront(target.hwnd), 3000)
    await sleep(200)
    check('a button in the window in front is clicked', await ask('a button', 'the mail, please', target, 'Mail'), [await target.log(), await star.line(), frontName()])
    await says(/^Done/)
    check('no assistant was asked', seen.length === 0 && google.conversations[0]?.questions[0]?.text?.includes('In front: '), [seen.length, google.conversations[0]?.questions[0]?.text.slice(0, 200)])
    check('and the next one', await ask('the next button', 'and back', target, 'Back'), [await target.log(), await star.line()])
    await says(/^Done/)
    check('a program that is open comes to the front, and its button is clicked', await ask('another program, and a button in it', 'my music', music, 'Library'), [await music.log(), await star.line(), frontName()])
    check('it is in front', front() === music.hwnd, frontName())
    await until(async () => /^Done/.test(await star.line()))
    check('the bar says both', /Music room → Library/i.test(await star.line()), await star.line())
    writeFileSync(join(out, 'voice-both-done.png'), await star.page.screenshot())
    // Twice, so that this computer is as loud as before.
    await call('voice.say', 'no sound, and sound again')
    await until(async () => (await music.page.evaluate(() => window.keys.filter((k) => k === 'AudioVolumeMute').length)) === 2, 5000)
    check('the key for the sound is pressed as often as was asked', (await says(/^Done: Mute/i)) !== false && (await music.page.evaluate(() => window.keys.filter((k) => k === 'AudioVolumeMute').length)) === 2, [await star.line(), await music.page.evaluate(() => window.keys)])
    await call('voice.say', 'a program that nobody has')
    check('one that is not there is said, and nothing ends', (await says(/^(I cannot find that one\.|“Qwertzuiop” could not be opened\.)$/)) && (await call('voice.now')).on, await star.line())

    phase('One window')
    const is = (t) => t.evaluate(({ BrowserWindow }) => ((w) => (w.isMinimized() ? 'small' : w.isMaximized() ? 'large' : 'normal'))(BrowserWindow.getAllWindows()[0]))
    const how = async () => [await is(first), await is(second)]
    const gotBack = () => google.conversations.flatMap((x) => x.results).map((r) => r.text ?? '')
    /** Says it, and gives how long it took until the windows were like that. */
    const arrange = async (label, words, wants) => {
      const from = Date.now()
      void call('voice.say', words)
      const ok = await until(async () => same(await how(), wants), 10_000)
      times.push([label, ok ? Date.now() - from : null])
      return ok && (await says(/^Done/))
    }
    check('one window is made small and the other stays, also when Gemini wants the keys that hide everything', (await arrange('one window made small, after keys that were refused', 'music out of the way', ['normal', 'small'])) && gotBack().some((r) => /hides every window/.test(r)), [await how(), await star.line(), gotBack().slice(-3)])
    check('the bar says so', /minimized Music room/i.test(await star.line()), await star.line())
    check('a program comes to the front when Gemini gives the address of that name, and no browser opens', (await arrange('a program that Gemini took for a site', 'Bring Musicroom to the front', ['normal', 'normal'])) && (await until(() => front() === music.hwnd, 3000)), [await how(), frontName(), await star.line(), gotBack().slice(-2)])
    check('the one in front is made large', await arrange('the window in front made large', 'as large as it goes', ['normal', 'large']), [await how(), await star.line()])
    check('and as it was', await arrange('as it was', 'as it was before', ['normal', 'normal']), [await how(), await star.line()])

    phase('A question about the web')
    const from = Date.now()
    const [was, looked] = [front(), web.asked.length]
    await call('voice.say', 'when does the museum open')
    check('is looked up out of sight, and answered', (await says(/^From nine to five\.$/, 15_000)) && web.asked.length > looked && gotBack().some((r) => /Opening hours\s+https:\/\/museum\.example\/hours/.test(r)), [await star.line(), web.asked, gotBack().slice(-1)])
    times.push(['an answer from the web', Date.now() - from])
    check('and nothing else came to the front', front() === was, frontName())

    phase('A big task beside them')
    does = [[tool('desktop_do', { doing: 'Reading your notes', steps: [{ do: 'click', name: 'Library' }] })]]
    await call('voice.say', 'which ones are the newest')
    await says(/^Those of May\.$/)
    const asked = Date.now()
    await call('voice.say', 'read all my notes')
    check('the assistant begins, and the bar can be used', await says(/^It is on it\.$/, 15_000), await star.line())
    console.log(`      the assistant had it after ${Date.now() - asked} ms`)
    check('it was told what they had talked about before, and what is in front of them', await until(() => /They: which ones are the newest\\nCeleste’s voice: Those of May\.\\n/.test(seen[0] ?? '') && /In front of them when they asked: the window “Music room” of /.test(seen[0] ?? '')), (seen[0] ?? '').slice(-1500))
    const c = await until(theChip)
    check('over the bar stands who does it, what it does, and for how long', !!c && (await until(async () => /Reading your notes/.test(await c.locator('#doing').textContent()), 15_000)) && /\d:\d\d/.test(await c.locator('#time').textContent()), c && (await c.locator('body').innerText()))
    console.log(`      it reads: ${(await c.locator('#chip').innerText()).replace(/\s+/g, ' ')}`)
    writeFileSync(join(out, 'voice-both-chip.png'), await c.screenshot())
    writeFileSync(join(out, 'voice-both-bar.png'), await star.page.screenshot())
    const [bar, over] = [await star.info(), await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents?.getTitle() === 'Celeste task').getBounds())]
    check('it stands over the bar and does not cover it', over.y + over.height <= bar.y + 1 && Math.abs(over.x + over.width / 2 - (bar.x + bar.width / 2)) <= 2, [over, bar])
    await until(async () => (await music.log()).filter((x) => x === 'Library').length >= 2, 8000)
    check('the assistant clicked too', (await music.log()).filter((x) => x === 'Library').length >= 2, [await music.log(), results()])
    await sleep(1500)
    check('a quick thing is done while it works', await ask('a button, beside a big task', 'home', music, 'Home'), [await music.log(), await star.line()])
    does = [[tool('desktop_click', { x: 5, y: 5 })]]
    check('after that the assistant has to look again before it clicks', await until(() => results().some((r) => /Take a look first/.test(r)), 12_000), results().slice(-3))
    check('and it goes on', (await call('voice.now')).task?.over === undefined && (await call('voice.now')).on)
    await celesteIsAway(app.app, true)
    const task = page.getByRole('status', { name: 'A big task' })
    check('Celeste shows it on the Voice screen too', await task.waitFor({ timeout: 5000 }).then(() => true, () => false))
    await page.screenshot({ path: join(out, 'voice-both-screen.png') })
    await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isMinimizable() && w.webContents.getTitle() !== 'Celeste task' && w.getBounds().width > 900)?.minimize())
    await sleep(500)

    phase('It is finished while something else is being done')
    await until(() => bringToFront(music.hwnd), 3000)
    await sleep(300)
    const before = google.conversations.flatMap((x) => x.questions).length
    void call('voice.say', 'slowly now')
    await sleep(600)
    finish = true
    check('the bar says that it is ready, with its own words', await until(async () => (await c.locator('#chip').getAttribute('class'))?.includes('done') && /All three notes are read\./.test(await c.locator('#doing').textContent()), 8000), await c.locator('body').innerText())
    writeFileSync(join(out, 'voice-both-ready.png'), await c.screenshot())
    const questions = () => google.conversations.flatMap((x) => x.questions).slice(before).map((q) => q.text ?? '')
    check('what was asked for is done to its end', await until(async () => (await music.log()).at(-1) === 'Library' && /^Done/.test(await star.line()), 12_000), [await music.log(), await star.line(), frontName()])
    const told = await until(() => questions().findIndex((q) => q.startsWith('[Tell the person')) + 1, 12_000)
    check('only then it is told aloud, as something that was asked for before', told > 1 && /The task “read all my notes” is finished\. The assistant says: “All three notes are read\.”/.test(questions()[told - 1]), questions().map((q) => q.slice(-160)))
    check('and it goes away by itself', await until(async () => !(await chipShown()), 25_000))

    phase('Stopping')
    await call('voice.say', 'read them again')
    await until(async () => (await chipShown()) && (await call('voice.now')).task && !(await call('voice.now')).task.over, 15_000)
    await says(/^It is on it\.$/, 15_000)
    await sleep(600)
    const c2 = await theChip()
    const cross = await c2.locator('#end').boundingBox()
    const at = await app.app.evaluate(({ BrowserWindow, screen }, p) => {
      const b = BrowserWindow.getAllWindows().find((w) => w.webContents.getTitle() === 'Celeste task').getBounds()
      return screen.dipToScreenPoint({ x: Math.round(b.x + p.x), y: Math.round(b.y + p.y) })
    }, { x: cross.x + cross.width / 2, y: cross.y + cross.height / 2 })
    await clickAt(at)
    check('its cross stops only the big task', (await until(async () => ['stopped', undefined].includes((await call('voice.now')).task?.over ?? ((await call('voice.now')).task ? 'going' : undefined)), 5000)) && (await call('voice.now')).on, await call('voice.now'))
    await until(() => bringToFront(music.hwnd), 3000)
    await sleep(300)
    check('and what is asked for is still done', await ask('a button, after a stopped task', 'home', music, 'Home'), [await music.log(), await star.line()])
    await star.press('#stop')
    check('Stop on the bar ends all of it', await until(async () => !(await call('voice.now')).on), await call('voice.now'))
    const { sessions } = await call('app.bootstrap')
    check('one session, stored under Voice', same([...new Set(sessions.map((s) => s.mode))], ['voice']), sessions.map((s) => [s.mode, s.title]))
  }
} catch (err) {
  console.error(err)
  failures.push('the script itself failed')
  console.log('What the assistant got:', results().join('\n'))
  await app?.page.screenshot({ path: join(out, 'voice-both-failure.png'), timeout: 3000 }).catch(() => undefined)
} finally {
  console.log('\nFrom the words to the click:\n' + times.map(([l, ms]) => `  ${String(ms ?? '—').padStart(5)} ms  ${l}`).join('\n'))
  await Promise.all([first?.close().catch(() => undefined), second?.close().catch(() => undefined), app?.close().catch(() => undefined)])
  if (edge && edge.exitCode === null) edge.kill()
  await google?.stop().catch(() => undefined)
  web.server?.close()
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
