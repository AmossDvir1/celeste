// Two Moons on the phone (phone/src/Moons.tsx): the real phone app (phone/dist) against the real built Celeste, with Claude's real program talking
// to a stand-in for Anthropic's API (no account, no quota). A build-and-review chat is started on the phone, approved from the sky, followed to its
// end, asked with "@", and looked at in the list; then two reviews. Pictures of each step are in scripts/.output (phone-moons-*.png).
//   npm run verify:phone-moons
// On a real phone: PHONE_ADB=<address of the phone in `adb devices`> and PHONE_PKG=<a copy of the app with an ID of its own, so nothing of the
// person's is touched>, with PHONE_HOST=<this computer's address on the Wi-Fi>. Then the phone app is the one in that phone's own WebView.
import { execFile, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { FakeAnthropic } from '../src/core/adapters/claude/fake-anthropic.ts'
import { launch, root, saveSettings } from './lib/app.mjs'
import { openKeyField } from './lib/stub.mjs'

const failures = []
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || !detail ? '' : `  (${String(detail).slice(0, 700)})`}`)
  if (!ok) failures.push(label)
}

const dist = resolve(root, 'phone', 'dist')
if (!existsSync(join(dist, 'index.html'))) {
  console.error('Build the phone app first: npm --prefix phone run build')
  process.exit(1)
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const site = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path))
  if (!file.startsWith(dist) || !existsSync(file)) return void res.writeHead(404).end()
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file))
})
await new Promise((r) => site.listen(0, '127.0.0.1', r))
const phoneUrl = `http://127.0.0.1:${site.address().port}/`

// ---- what the assistant answers ----

const project = mkdtempSync(join(tmpdir(), 'celeste-phone-moons-'))
writeFileSync(join(project, 'price.js'), 'function total(price, tax) {\n  return price - tax\n}\n\nmodule.exports = { total }\n')
const GREETER = ['function greet(name) {', "  return 'Hello ' + name.trim()", '}', '', 'function area(w, h) {', '  return w * h', '}', '', 'module.exports = { greet, area }', ''].join('\n')
const FENCE = '```'
const withBlock = (words, json) => `${words}\n${FENCE}moons\n${JSON.stringify(json)}\n${FENCE}`
const slow = (text, chunk = 6, delayMs = 250) => ({ type: 'text', text, chunk, delayMs })
const tool = (name, input) => ({ type: 'tool_use', name, input })
const all = (r) => JSON.stringify(r.body.messages ?? [])
const prompt = (r) => {
  for (const m of [...(r.body.messages ?? [])].reverse()) {
    if (m.role !== 'user') continue
    const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content) }]
    const texts = blocks.filter((b) => b.type === 'text' && !String(b.text).trimStart().startsWith('<system-reminder>')).map((b) => String(b.text))
    if (texts.length) return texts.join('\n')
  }
  return ''
}
const api = new FakeAnthropic((r) => {
  if (!Array.isArray(r.body.tools) || r.body.tools.length === 0) return [{ type: 'text', text: 'Short answer' }]
  const a = all(r)
  const p = prompt(r)
  if (/The person is writing to you, not to the/.test(a)) return [slow('I would keep it as it is: it reads well.', 10, 150)]
  if (/You are the Reviewer in a chat with another assistant/.test(a)) {
    if (/answered your notes/.test(p)) return [slow(withBlock('I looked again.', { say: 'Both of my notes are dealt with.', findings: [] }), 12, 350)]
    return [
      slow(
        withBlock('I read greet.js and found two problems.', {
          say: 'Two things to look at.',
          findings: [
            { text: 'greet crashes when the name is missing.', file: 'greet.js', line: 2, code: "return 'Hello ' + name.trim()" },
            { text: 'area should round its result to two decimals.', file: 'greet.js', line: 6, code: 'return w * h' }
          ]
        }),
        24,
        300
      )
    ]
  }
  if (/You are Reviewer [12]/.test(a)) {
    const two = /You are Reviewer 2 in a chat/.test(a)
    const shared = { text: 'The total is the price without the tax.', file: 'price.js', line: 2, code: 'return price - tax' }
    const own = two ? { text: 'There is no test for it.', file: 'package.json', line: 1 } : { text: 'A missing tax gives NaN.', file: 'price.js', line: 1 }
    return [slow(withBlock('I read price.js.', { say: 'Two things from me.', findings: [shared, own] }), 12, 350)]
  }
  if (/\[From the Reviewer/.test(p)) {
    if (r.last.kind === 'tool_result')
      return [
        slow(
          withBlock('Fixed the first one.', {
            say: 'I fixed the first note and left the second as it is.',
            answers: [
              { n: 1, fixed: true, say: 'name is turned into a string before trim.' },
              { n: 2, fixed: false, say: 'area gets exact numbers, and rounding would hide mistakes.' }
            ]
          }),
          24,
          300
        )
      ]
    // Silent for longer than the talk before it, so the talk is over while the Builder still works.
    return [slow('Fixing the first note.', 12, 8000), tool('Edit', { file_path: join(project, 'greet.js'), old_string: 'name.trim()', new_string: 'String(name ?? "").trim()' })]
  }
  // A page made in a chat's own folder, opened on the phone (FileViewer.tsx): on a real phone, what Android lets a page in a frame reach.
  if (/MAKE A PAGE/.test(p)) {
    if (r.last.kind === 'tool_result') return [{ type: 'text', text: 'The page is made.' }]
    const page = '<!doctype html><html><head><title>Demo</title></head><body><h1>Phone page</h1><p id="s">no script</p><a id="tel" href="tel:123">Call</a><script>document.getElementById("s").textContent = "script ran"</script></body></html>'
    return [tool('Bash', { command: `node -e "require('fs').writeFileSync('demo.html', ${JSON.stringify(JSON.stringify(page)).slice(1, -1)})"`, description: 'Make the page' })]
  }
  if (/TAG-PHONE/.test(p)) {
    if (r.last.kind === 'tool_result') return [slow('Wrote greet.js with greet and area.', 6, 200)]
    return [slow('I will write the greeter now.', 6, 200), tool('Write', { file_path: join(project, 'greet.js'), content: GREETER })]
  }
  return [{ type: 'text', text: `Echo: ${r.last.text}` }]
})
await api.start()

// ---- the run ----

const onDevice = process.env.PHONE_ADB
const pkg = process.env.PHONE_PKG
if (onDevice && !/\.moonstest$/.test(pkg ?? '')) {
  console.error('PHONE_PKG must be a copy of the app made for this (its ID ends in .moonstest): the real one is the person’s.')
  process.exit(1)
}
const adbPath = process.env.ADB ?? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk', 'platform-tools', 'adb.exe')
const adb = (...args) => execFileSync(adbPath, ['-s', onDevice, ...args], { encoding: 'utf8', maxBuffer: 1e8 })
let awake

const profile = mkdtempSync(join(tmpdir(), 'celeste-phone-moons-profile-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let app
let phone
const said = []
/** A picture. On a phone it is of its real screen (a WebView's own capture stretches what moves and leaves canvases out), and only while the test's app is in front. */
const capture = async (file) => {
  const path = join(root, 'scripts', '.output', file)
  if (!onDevice) return void (await phone.screenshot({ path }))
  if (!adb('shell', 'dumpsys', 'window').match(/mCurrentFocus=.*/)?.[0].includes(`${pkg}/`)) return void console.log(`      no picture of ${file}: the test's app is not in front`)
  writeFileSync(path, execFileSync(adbPath, ['-s', onDevice, 'exec-out', 'screencap', '-p'], { maxBuffer: 1e8 }))
}
const shot = async (name) => {
  for (const theme of ['dark', 'light']) {
    await phone.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
    await sleep(400)
    await capture(`${onDevice ? 'device' : 'phone'}-moons-${name}-${theme}.png`)
  }
  await phone.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
}
const until = async (what, fn, ms = 60_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(100)
  }
  throw new Error(`Timed out waiting for ${what}`)
}
/** Whether the characters are drawn, not only their glow: the whites of open eyes on the sky's canvas, in the dark theme. */
const eyes = () =>
  phone.evaluate(() => {
    const cv = document.querySelector('.moons-canvas')
    if (!cv || !cv.width) return -1
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data
    let n = 0
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 250 && d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) n++
    return n
  })
const skyHeight = () => phone.evaluate(() => Math.round(document.querySelector('.moons-sky')?.getBoundingClientRect().height ?? 0))
/** What of the sky, its card and its words is outside the screen, or wider than it. */
const spill = () =>
  phone.evaluate(() => {
    const W = innerWidth
    const bad = []
    for (const el of document.querySelectorAll('.moons-sky, .moons-cap, .mo-talk, .mo-card, .mo-bb, .mo-hand, .modelbar, .sheet')) {
      const r = el.getBoundingClientRect()
      if (r.width && (r.left < -1 || r.right > W + 1)) bad.push(`${el.className}: ${Math.round(r.left)} to ${Math.round(r.right)}`)
    }
    if (document.documentElement.scrollWidth > W) bad.push(`the page is ${document.documentElement.scrollWidth} wide`)
    return bad
  })

try {
  app = await launch({ width: 1280, height: 860, theme: null, profile, copilotKnowsNoOne: true, env: { ANTHROPIC_BASE_URL: api.url } })
  const { page } = app
  const call = (method, ...params) => page.evaluate(([m, p]) => window.celeste.core.call(m, p), [method, params])
  await page.getByRole('dialog', { name: 'Set up Celeste' }).waitFor({ timeout: 20_000 })
  await saveSettings(page, { wizardDone: true, userName: 'Dana', defaults: { approval: 'ask' } })
  await page.reload()
  await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 20_000 })
  const settingsNav = (name) => page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await settingsNav('AI vendors').click()
  const card = page.getByRole('heading', { name: 'Claude Agent', exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]')
  await openKeyField(card)
  await card.getByLabel(/API key/).fill('sk-ant-api03-a-key-for-the-test-1234')
  await card.getByRole('button', { name: 'Save key' }).click()
  await card.getByText(/Connected · API key ending 1234/).waitFor({ timeout: 60_000 })
  await settingsNav('Phone').click()
  await page.getByRole('switch', { name: 'Let my phone connect' }).click()
  await page.getByAltText("QR code to scan with the phone's camera").waitFor({ timeout: 15_000 })
  const status = await call('phone.status')
  await page.keyboard.press('Escape')
  await call('sessions.create', { vendor: 'claude', mode: 'develop', title: 'Earlier work', model: 'claude:haiku', effort: null, approval: 'ask', cwd: project })

  if (onDevice) {
    adb('shell', 'pm', 'clear', pkg)
    adb('shell', 'pm', 'grant', pkg, 'android.permission.POST_NOTIFICATIONS')
    adb('shell', 'am', 'start', '-n', `${pkg}/io.github.amossdvir1.celeste.MainActivity`)
    awake = setInterval(() => execFile(adbPath, ['-s', onDevice, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'], () => undefined), 6000)
    const { _android } = await import('playwright-core')
    const device = (await _android.devices()).find((d) => d.serial() === onDevice)
    if (!device) throw new Error(`No phone at ${onDevice}`)
    phone = await (await device.webView({ pkg }, { timeout: 30_000 })).page()
    console.log(`On ${device.model()}: ${await phone.evaluate(() => innerWidth + ' by ' + innerHeight + ', ' + (navigator.userAgent.match(/Chrome\/[\d]+/) ?? [''])[0])}`)
  } else {
    await app.app.evaluate(({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ width: 390, height: 844, title: 'Phone', useContentSize: true, webPreferences: { partition: 'phone-moons-check' } })
      void w.loadURL(url)
    }, phoneUrl)
    phone = await until('the phone window', async () => app.app.windows().find((w) => w.url().startsWith(phoneUrl)))
  }
  phone.on('console', (m) => m.type() === 'error' && said.push(m.text().slice(0, 300)))
  phone.on('pageerror', (e) => said.push(`pageerror: ${e.message.slice(0, 300)}`))
  await phone.waitForLoadState('domcontentloaded')
  await phone.getByPlaceholder('192.168.1.5:41234').fill(`${process.env.PHONE_HOST ?? '127.0.0.1'}:${status.port}`)
  await phone.getByRole('button', { name: 'Connect', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: /wants to connect/ })
  await dialog.waitFor({ timeout: 15_000 })
  await dialog.getByRole('button', { name: 'Allow', exact: true }).click()
  await phone.getByText('connected.').waitFor({ timeout: 15_000 })
  await phone.getByRole('button', { name: 'Go to chats' }).click()

  /** The keyboard, on a phone: a real tap on the box, and Back. */
  const keyboard = async (up) => {
    if (!onDevice) return size(up ? 470 : 844)
    if (!up) return void adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    const at = await phone.locator('.composer textarea').evaluate((el) => {
      const b = el.getBoundingClientRect()
      return { x: Math.round((b.left + b.width / 2) * devicePixelRatio), y: Math.round((b.top + b.height / 2) * devicePixelRatio) }
    })
    adb('shell', 'input', 'tap', String(at.x), String(at.y))
  }
  const size = (height) => app.app.evaluate(({ BrowserWindow }, [h, url]) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(url))?.setContentSize(390, h), [height, phoneUrl])
  const newDevelop = async () => {
    await phone.getByRole('button', { name: /New chat/ }).click()
    await phone.getByRole('button', { name: 'Develop', exact: true }).click()
    await phone.getByRole('button', { name: new RegExp(project.split(/[\\/]/).pop()) }).waitFor({ timeout: 15_000 })
  }
  const box = (name = /Message/) => phone.getByPlaceholder(name)

  console.log('\n# Starting one on the phone')
  await newDevelop()
  await phone.getByRole('button', { name: 'Add a second moon' }).click()
  const sheet = phone.getByRole('dialog', { name: 'Two Moons' })
  await sheet.waitFor({ timeout: 10_000 })
  check('the sheet offers the four things two moons do, each with a sentence', (await sheet.getByRole('radio').count()) === 4 && (await sheet.getByRole('radio', { name: 'Build and review' }).getAttribute('aria-checked')) === 'true' && /checks, and the Builder fixes/.test(await sheet.innerText()), await sheet.innerText())
  check('and a model for each of the two', (await sheet.getByRole('button', { name: /^Model:/ }).count()) === 2, await sheet.innerText())
  await sleep(1200)
  await shot('start')
  check('nothing of the sheet is off the screen', (await spill()).length === 0, (await spill()).join('; '))
  await sheet.getByRole('radio', { name: 'Two reviews' }).click()
  check('another choice names its own two', /Reviewer 1[\s\S]*Reviewer 2/.test(await sheet.innerText()))
  await sheet.getByRole('button', { name: 'Remove' }).click()
  await phone.getByRole('button', { name: 'Add a second moon' }).waitFor({ timeout: 5_000 })
  check('Remove makes it an ordinary chat again', (await phone.getByRole('button', { name: /^Two Moons/ }).count()) === 0)
  await phone.getByRole('button', { name: 'Add a second moon' }).click()
  // The other moon gets a model of its own.
  await sheet.getByRole('button', { name: /^Model:/ }).nth(1).click()
  const models = phone.getByRole('dialog', { name: 'Choose a model' })
  await models.getByRole('button', { name: /Opus|Sonnet/ }).first().waitFor({ timeout: 30_000 })
  const chosen = (await models.getByRole('button', { name: /Opus|Sonnet/ }).first().innerText()).trim()
  await models.getByRole('button', { name: /Opus|Sonnet/ }).first().click()
  await models.getByRole('button', { name: 'Done' }).click()
  await models.waitFor({ state: 'detached' })
  await sheet.getByRole('button', { name: 'Done' }).click()
  await sheet.waitFor({ state: 'detached' })
  check('the message box says what the two will do', (await phone.getByRole('button', { name: 'Two Moons: Build and review' }).count()) === 1)

  await box().fill('TAG-PHONE write a greeter')
  await phone.getByRole('button', { name: 'Send', exact: true }).click()
  await phone.getByRole('button', { name: 'Builder and Reviewer. Models' }).waitFor({ timeout: 30_000 })
  const made = (await call('app.bootstrap')).sessions.find((s) => s.title.startsWith('TAG-PHONE'))
  const child = (await call('app.bootstrap')).sessions.find((s) => s.id === made?.moons?.childId)
  check('the computer made the chat with its second moon, each with its own model', made?.mode === 'develop' && made?.moons?.pattern === 'build' && child?.title === 'Reviewer' && child?.model !== made?.model, JSON.stringify({ made: made?.model, child: child?.model, chosen }))

  console.log('\n# The sky, and answering from it')
  const allow = phone.getByRole('group', { name: 'Waiting for you' }).getByRole('button', { name: 'Allow' })
  await allow.waitFor({ timeout: 60_000 })
  await sleep(900)
  check('the Builder waits for the person in the sky, with the question and its buttons', /Builder wants to/.test(await phone.getByRole('group', { name: 'Waiting for you' }).innerText()) && (await skyHeight()) > 150, await phone.getByRole('group', { name: 'Waiting for you' }).innerText())
  await until('the characters', async () => (await eyes()) > 60, 20_000).catch(() => undefined)
  check('the characters are drawn on the phone', (await eyes()) > 60, await eyes())
  await shot('waits')
  check('nothing of the sky is off the screen', (await spill()).length === 0, (await spill()).join('; '))
  await allow.click()
  await until('greet.js', async () => existsSync(join(project, 'greet.js')), 30_000)
  check('Allow in the sky wrote the file on the computer', true)
  await phone.getByText(/Reviewer is checking/).first().waitFor({ timeout: 60_000 })
  await sleep(500)
  await shot('checks')
  check('the sky shows the change the Reviewer is looking at', /greet\.js/.test(await phone.locator('.moons-sky').innerText()) && /function greet/.test(await phone.locator('.moons-sky').innerText()), await phone.locator('.moons-sky').innerText())

  console.log('\n# The keyboard up, and the list')
  await keyboard(true)
  await phone.locator('.moons-line').waitFor({ timeout: 5_000 })
  check('with the keyboard up the sky is one line that still says who works', (await skyHeight()) === 0 && /Reviewer|Builder/.test(await phone.locator('.moons-line').innerText()), await phone.locator('.moons-line').innerText())
  await capture(`${onDevice ? 'device' : 'phone'}-moons-keyboard-dark.png`)
  await keyboard(false)
  await phone.locator('.moons-line').waitFor({ state: 'detached' })

  console.log('\n# They talk, and the run ends')
  await phone.getByText(/Builder and Reviewer are talking/).first().waitFor({ timeout: 60_000 })
  // With the keyboard up nothing is drawn, and the talk must come to its end all the same.
  await keyboard(true)
  const line = phone.locator('.moons-line')
  await line.waitFor({ timeout: 10_000 })
  const toldTalk = /are talking/.test(await line.innerText())
  const after = await until('the line to go on from the talk', async () => {
    const text = (await line.innerText().catch(() => '')) || ''
    return text && !/are talking/.test(text) ? text : null
  }, 25_000).catch(() => null)
  check('with the keyboard up the line tells the talk, and goes on when it is over', toldTalk && /Builder is/.test(after ?? '') && !/waiting/.test(after ?? ''), `${toldTalk} ${after ?? (await line.allInnerTexts()).join('|')}`)
  await keyboard(false)
  // The Builder's fix asks too: answered in the sky as well (the talk gives way to a question).
  await allow.waitFor({ timeout: 60_000 })
  await phone.getByRole('button', { name: 'Back' }).click()
  const row = phone.getByRole('button', { name: /TAG-PHONE/ })
  await row.waitFor({ timeout: 10_000 })
  check('the list shows the two moons, and that the chat needs the person', /Needs you/.test(await row.innerText()) && (await row.getByRole('img', { name: 'Two Moons' }).count()) === 1, await row.innerText())
  check('it is counted once', /1 chat needs you/.test(await phone.locator('.needs').innerText()), await phone.locator('.needs').innerText())
  await sleep(700)
  await shot('list')
  await row.click()
  await allow.waitFor({ timeout: 15_000 })
  await allow.click()
  await phone.getByText(/Builder and Reviewer are talking/).first().waitFor({ timeout: 60_000 })
  await until('three bubbles', async () => (await phone.locator('.moons-bb').count()) >= 3, 30_000)
  await shot('talk')
  check('their conversation is in the sky, inside the screen', (await spill()).length === 0, (await spill()).join('; '))
  const talk = phone.getByRole('group', { name: 'Builder and Reviewer talking' })
  check('while it goes on it is not in the thread as well', (await talk.count()) === 0)
  await phone.getByText(/Both agree it is done/).first().waitFor({ timeout: 60_000 })
  await sleep(900)
  await shot('done')
  await until('the sky folding away', async () => (await skyHeight()) === 0, 20_000)
  check('a few seconds after the end the sky folds away', true)
  check('the talk is one block in the thread, folded, with a count', (await talk.count()) === 1 && (await talk.getByRole('button').first().getAttribute('aria-expanded')) === 'false' && /7/.test(await talk.innerText()), await talk.allInnerTexts())
  check('each answer says whose it is, and the block that only Celeste reads is nowhere', (await phone.locator('.mo-who').count()) >= 2 && !/```moons|"findings"|"answers"/.test(await phone.evaluate(() => document.body.innerText)))
  check('the hand-overs are lines in the thread', /Builder hands 1 file to Reviewer/.test(await phone.locator('.msgs').innerText()), await phone.locator('.msgs').innerText())
  await talk.getByRole('button').first().click()
  await talk.scrollIntoViewIfNeeded()
  const words = await talk.innerText()
  check('opened, it has the notes with their file and code, what was fixed and why one was not', /greet\.js:2/.test(words) && /name\.trim\(\)/.test(words) && /Fixed/.test(words) && /rounding would hide/.test(words), words)
  await sleep(300)
  await shot('thread')
  check('nothing in the thread is off the screen', (await spill()).length === 0, (await spill()).join('; '))

  console.log('\n# The header, and "@"')
  await phone.getByRole('button', { name: 'Builder and Reviewer. Models' }).click()
  const head = phone.getByRole('dialog', { name: 'Builder and Reviewer' })
  await head.waitFor({ timeout: 5_000 })
  check('the header’s faces open both models, and a way to the second moon’s own chat', (await head.getByRole('button', { name: /^Model:/ }).count()) === 2 && (await head.getByRole('button', { name: 'Its own chat' }).count()) === 1, await head.innerText())
  await sleep(500)
  await shot('header')
  await head.getByRole('button', { name: 'Its own chat' }).click()
  await phone.getByText(/The Reviewer of TAG-PHONE/).waitFor({ timeout: 15_000 })
  check('its own chat says whose second moon it is', true)
  await phone.getByRole('button', { name: 'Go there' }).click()
  await phone.getByRole('button', { name: 'Builder and Reviewer. Models' }).waitFor({ timeout: 15_000 })

  // The keyboard comes up as the box is used, right after the chat opened: the thread stays at its end, and no line is left of a run that ended.
  if (!onDevice) await keyboard(true)
  await box().fill('@')
  const at = phone.getByRole('listbox', { name: 'Message one of them' })
  await at.waitFor({ timeout: 5_000 })
  check('"@" offers the two, with their faces', (await at.getByRole('option').count()) === 2)
  await sleep(1200)
  await shot('at')
  const below = await phone.evaluate(() => {
    const el = document.querySelector('.mo-thread')
    return Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)
  })
  check('with the keyboard up the thread is still at its end', below < 8, `${below} px below`)
  check('and no line is left of the run that ended', (await phone.locator('.moons-line').count()) === 0, await phone.locator('.moons-line').allInnerTexts().then((t) => t.join('|')))
  if (!onDevice) await keyboard(false)
  await at.getByRole('option', { name: 'Reviewer' }).click()
  check('choosing one writes it', (await box().inputValue()) === '@Reviewer ', await box().inputValue())
  await box().fill('@Reviewer would you keep it?')
  await phone.getByRole('button', { name: 'Send', exact: true }).click()
  const answer = phone.locator('.mo-bb', { hasText: 'I would keep it as it is' })
  await answer.waitFor({ timeout: 60_000 })
  await until('the end of the answer', async () => (await phone.getByRole('button', { name: 'Stop', exact: true }).count()) === 0, 30_000)
  check('its answer to the person is open in the thread', await answer.isVisible())

  console.log('\n# Two reviews')
  await phone.getByRole('button', { name: 'Back' }).click()
  await newDevelop()
  await phone.getByRole('button', { name: 'Add a second moon' }).click()
  await sheet.getByRole('radio', { name: 'Two reviews' }).click()
  await sheet.getByRole('button', { name: 'Done' }).click()
  await sheet.waitFor({ state: 'detached' })
  await box().fill('Look at price.js please')
  await phone.getByRole('button', { name: 'Send', exact: true }).click()
  await phone.getByText(/Both are reviewing/).first().waitFor({ timeout: 60_000 })
  const frames = await phone.evaluate(async () => {
    const at = []
    const end = performance.now() + 2500
    while (performance.now() < end) at.push(await new Promise(requestAnimationFrame))
    const gaps = at.slice(1).map((t, i) => t - at[i])
    return { perSecond: Math.round((gaps.length * 1000) / (at.at(-1) - at[0])), worst: Math.round(Math.max(...gaps)) }
  })
  console.log(`      the screen while two moons work: ${frames.perSecond} frames a second, the longest wait ${frames.worst} ms`)
  check('the sky leaves the screen smooth (at least 30 frames a second)', frames.perSecond >= 30, JSON.stringify(frames))
  await sleep(1400)
  await shot('reviews')
  check('both work in the sky at once, each with its card', (await phone.locator('.moons-scene').evaluateAll((els) => els.filter((e) => getComputedStyle(e).opacity === '1' && e.getBoundingClientRect().right <= innerWidth && e.getBoundingClientRect().width > 120).length)) === 2)
  const compare = phone.getByRole('group', { name: 'What the two reviews found' })
  await compare.waitFor({ timeout: 90_000 })
  await sleep(1500)
  await shot('compared')
  const found = await compare.innerText()
  check('what both found comes first, then what only each found', /Found by both[\s\S]*without the tax[\s\S]*Only Reviewer 1[\s\S]*NaN[\s\S]*Only Reviewer 2[\s\S]*no test/i.test(found), found)
  const reviews = (await call('app.bootstrap')).sessions.find((s) => s.title.startsWith('Look at price'))
  check('the computer keeps two reviews in plan mode', reviews?.approval === 'plan', reviews?.approval)

  // Right after second moons that only look, which are in plan mode and the newest of all: a new one must not take that over.
  console.log('\n# In Chat, after two reviews')
  await phone.getByRole('button', { name: 'Back' }).click()
  await phone.getByRole('button', { name: /New chat/ }).click()
  await phone.getByRole('button', { name: 'Add a second moon' }).click()
  await sheet.getByRole('button', { name: 'Done' }).click()
  await sheet.waitFor({ state: 'detached' })
  await box().fill('Make a small page')
  await phone.getByRole('button', { name: 'Send', exact: true }).click()
  await phone.getByRole('button', { name: 'Builder and Reviewer. Models' }).waitFor({ timeout: 15_000 })
  const inChat = (await call('app.bootstrap')).sessions.find((s) => s.mode === 'chat' && !s.parentId)
  check('Build and review starts in Chat too, and the Builder may build', inChat?.moons?.pattern === 'build' && inChat.approval === 'ask', JSON.stringify({ approval: inChat?.approval, moons: inChat?.moons }))

  console.log('\n# A page the assistant made')
  await phone.getByRole('button', { name: 'Back' }).click()
  await phone.getByRole('button', { name: /New chat/ }).click()
  await box().fill('MAKE A PAGE now')
  await phone.getByRole('button', { name: 'Send', exact: true }).click()
  await phone.getByRole('button', { name: 'Approve' }).click({ timeout: 90_000 })
  await phone.getByRole('button', { name: /demo\.html/ }).click({ timeout: 90_000 })
  const pageView = phone.getByRole('dialog', { name: 'demo.html' })
  const frame = pageView.frameLocator('iframe.viewer-page')
  await frame.getByRole('heading', { name: 'Phone page' }).waitFor({ timeout: 30_000 })
  check('the page is shown, and its script runs', (await frame.locator('#s').innerText()) === 'script ran')
  const inFrame = await frame.locator('body').evaluate(() => ({ bridge: typeof window.androidBridge, capacitor: typeof window.Capacitor, app: (() => { try { return parent.document.title } catch { return 'no' } })() }))
  check('nothing of the app is in its reach: not the app, not its line to the phone', inFrame.bridge === 'undefined' && inFrame.capacitor === 'undefined' && inFrame.app === 'no', JSON.stringify(inFrame))
  await sleep(600)
  await shot('page')
  if (onDevice) {
    await frame.locator('#tel').click()
    await sleep(1500)
    const front = adb('shell', 'dumpsys', 'window').match(/mCurrentFocus=.*/)?.[0] ?? ''
    check('a link in it cannot start an app of the phone (the dialer here)', front.includes(`${pkg}/`), front)
    await pageView.getByRole('button', { name: 'Open with another app' }).click()
    await sleep(2500)
    const chooser = adb('shell', 'dumpsys', 'window').match(/mCurrentFocus=.*/)?.[0] ?? ''
    check('Open with hands the file to Android, which offers the apps that open it', /Chooser|Resolver|intentresolver/i.test(chooser), chooser)
    await capture('device-moons-openwith.png')
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await sleep(800)
  }
  await pageView.getByRole('button', { name: 'Close' }).click()

  console.log('\n# The console')
  check('the phone app had no errors', said.length === 0, said.join(' | '))
} catch (err) {
  console.log(`FAIL  ${err instanceof Error ? err.message.split('\n').slice(0, 3).join(' ') : String(err)}`)
  failures.push('crashed')
  if (phone) {
    console.log('The phone showed:\n' + (await phone.evaluate(() => document.body.innerText).catch(() => '?')).slice(0, 1500))
    await phone.screenshot({ path: join(root, 'scripts', '.output', 'phone-moons-crashed.png') }).catch(() => undefined)
    if (said.length) console.log('Console: ' + said.join(' | '))
  }
} finally {
  clearInterval(awake)
  await app?.close().catch(() => undefined)
  await api.stop()
  site.close()
  for (const f of [profile, project]) {
    try {
      rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
    } catch {
      console.log(`(could not remove ${f})`)
    }
  }
}

console.log(failures.length ? `\n${failures.length} failed` : '\nAll passed')
process.exit(failures.length ? 1 : 0)
