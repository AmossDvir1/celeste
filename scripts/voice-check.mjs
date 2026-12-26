// Quick requests in your own words (docs/plans/VOICE_CONTROL_PLAN.md, in writing), in the real built app, with the real mouse and keyboard, against a
// window of our own (scripts/lib/voice-target.cjs) and a stand-in for Google (src/core/testing/gemini-live.ts): the Voice screen and what it needs first,
// the names and switches really read from Windows, several clicks from one written sentence, a window in front, Send that waits for Yes, No that drops
// the rest, two buttons with one name, a dialog, a wish that names no button (search, wait, start a song), the letters that must never reach the window
// behind the field, a moved mouse, another window that comes to the front, a bar that goes out of the way, a written "stop", and Stop, also when Gemini
// answers only after it. Big tasks have a check of their own (voice-job-check.mjs), and talking has
// one too (voice-talk-check.mjs).
// npm run verify:voice   (Windows only; no account, no cost)
//
// It MOVES THE REAL MOUSE and types for about a minute. Leave the mouse and keyboard alone while it runs. It waits until nobody has touched them for a
// while, and it types nothing unless one of its own windows has the keyboard.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { startGemini } from '../src/core/testing/gemini-live.ts'
import { launch, saveSettings } from './lib/app.mjs'
import { bringToFront, celesteIsAway, clickAt, drag, ENTER, ESC, front, mine, nobodyIsHere, press, SetCursorPos, theBar, type } from './lib/hands.mjs'
import { claudeReady, pasteClaudeKey, startStub } from './lib/stub.mjs'

if (process.platform !== 'win32') {
  console.log('This works on Windows only for now: nothing to check on this system.')
  process.exit(0)
}

const out = join(import.meta.dirname, '.output')
mkdirSync(out, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'celeste-voice-'))
const failures = []
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === '' ? '' : `  (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`)
  if (!ok) failures.push(label)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms = 6000) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await what()
    if (v || Date.now() > end) return v
    await sleep(30)
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// --- what Gemini answers to each sentence ---
const KEY = 'a-key-for-the-check-1234'
const ANSWERS = {
  'turn off dark mode': ['Settings', 'Display', 'turn off Dark mode'],
  'go home': ['Back', 'Back'],
  'press help': ['Help'],
  'press me': ['Press me'],
  'send it': ['Mail', 'Send'],
  'send and leave': ['Send', 'Back'],
  'ask me': ['Ask me', 'OK'],
  'press more': ['More'],
  'walk around': ['Back', 'Mail', 'Back', 'Mail', 'Back'],
  'open mail': ['Mail'],
  'think first': [{ click: ['Mail'], after: 1500 }],
  'never answers': ['silent'],
  'play something by coltrane': [{ call: 'write', args: { field: 'What do you want to play?', text: 'john coltrane', enter: true } }, { click: ['double-click Giant Steps'] }, { talk: 0, say: 'Giant Steps is on.' }],
  'note that i am late': [{ call: 'write', args: { field: 'Notes', text: 'I am late', enter: true } }],
  'note that i am early': [{ call: 'write', args: { field: 'Notes', text: 'I am early', enter: true } }]
}
const asked = []
const steps = (q) => {
  const said = Object.keys(ANSWERS).find((s) => q.text?.includes(s))
  // A second question about the same sentence gets no more clicks.
  if (!said || asked.at(-1)?.said === said) return []
  asked.push({ said, text: q.text, at: Date.now() })
  return typeof ANSWERS[said][0] === 'string' && ANSWERS[said][0] !== 'silent' ? [{ click: ANSWERS[said] }] : ANSWERS[said]
}

let google
let stub
let app
let target
let other
try {
  await nobodyIsHere()
  google = await startGemini({ key: KEY, steps })
  // Gemini's own program (for chats) is not part of this: a stand-in that ends at once, or Celeste would download the real one.
  stub = await startStub()
  const program = join(profile, 'gemini.cjs')
  writeFileSync(program, 'process.exit(1)\n')
  const env = { ...stub.env, CELESTE_GEMINI_LIVE_URL: google.url, CELESTE_GEMINI_PROGRAM: program, CELESTE_GEMINI_BASE_URL: 'http://127.0.0.1:9' }
  app = await launch({ width: 1040, height: 700, theme: null, profile, env, entry: process.env.CELESTE_ENTRY || undefined, copilotKnowsNoOne: true })
  const { page } = app
  await page.getByRole('dialog', { name: 'Set up Celeste' }).waitFor({ timeout: 20_000 })
  // Here everything is written. Talking has a check of its own (voice-talk-check.mjs), so the microphone of this computer stays closed.
  await saveSettings(page, { wizardDone: true, userName: 'Dana', voiceHow: 'write' })
  await page.reload()
  await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 20_000 })
  const area = await app.app.evaluate(({ BrowserWindow, screen }) => {
    BrowserWindow.getAllWindows()[0].setPosition(0, 0)
    return screen.dipToScreenRect(null, screen.getPrimaryDisplay().bounds)
  })
  if (area.width < 1800 || area.height < 800) throw new Error(`The screen is ${area.width} by ${area.height}; this check needs at least 1800 by 800.`)

  const open = async (file, extra) => {
    const it = await electron.launch({ args: [join(import.meta.dirname, 'lib', file)], env: { ...process.env, ...extra } })
    const p = await it.firstWindow()
    await p.waitForLoadState('domcontentloaded')
    const hwnd = Number(await it.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE(0).toString()))
    return { it, p, hwnd }
  }
  const t = await open('voice-target.cjs', { TARGET_X: '1080', TARGET_Y: '250' })
  target = t.it
  // In front of the target, over its third button ("Help"), and with a button of its own.
  const helpAt = await t.p.getByRole('button', { name: 'Help' }).boundingBox()
  const spot = await target.evaluate(({ BrowserWindow }, r) => {
    const c = BrowserWindow.getAllWindows()[0].getContentBounds()
    return { x: c.x + r.x - 6, y: c.y + r.y - 160 }
  }, helpAt)
  const o = await open('desktop-target.cjs', { TARGET_X: String(Math.round(spot.x)), TARGET_Y: String(Math.round(spot.y)), TARGET_W: '420', TARGET_H: '300', TARGET_TITLE: 'Another window' })
  other = o.it
  mine.add(t.hwnd)

  const log = () => t.p.evaluate(() => window.log)
  const clear = () => t.p.evaluate(() => void (window.log = []))
  const go = (name, opens = 250) => t.p.evaluate(([n, o]) => ((window.opens = o), window.go(n)), [name, opens])
  const setUp = (id, how) => page.evaluate(([v, h]) => window.celeste.core.call('vendors.set', [v, h]), [id, how])
  const wish = page.getByRole('textbox', { name: 'What should I do?' })
  const start = page.getByRole('button', { name: 'Start', exact: true })

  console.log('\n# The Voice screen')
  await page.getByRole('button', { name: 'Voice', exact: true }).click()
  const needs = page.getByRole('status').filter({ hasText: 'your mouse, your keyboard' })
  await needs.waitFor()
  check('before Desktop control is on, it says what it needs, and nothing can be started', (await wish.count()) === 0)
  await page.getByRole('button', { name: 'Switch it on' }).click()
  check('then it asks for a vendor', await until(async () => (await page.getByRole('button', { name: 'Connect…' }).count()) === 1))
  await page.getByRole('button', { name: 'Connect…' }).click()
  await pasteClaudeKey(page)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+1')
  await claudeReady(page)
  await page.keyboard.press('Control+4')
  await wish.waitFor()
  // Another Celeste can be open on this computer, and that one is a program like any other.
  await page.evaluate(() => void (document.title = 'The Celeste of this check'))
  const words = () => page.locator('main, body').first().innerText()
  check('for the whole computer it says who gets pictures, and for how long', /Claude Agent gets pictures of your main screen/.test(await words()) && /For 1 hour/.test(await words()))
  await page.getByRole('button', { name: /^What it may use/ }).click()
  const choice = page.getByRole('menuitemradio', { name: /^Voice control target/ })
  await choice.waitFor()
  const titles = await page.getByRole('menuitemradio').allInnerTexts()
  check('the list has the open windows, and none of Celeste’s own', titles.some((x) => /Another window/.test(x)) && !titles.some((x) => /The Celeste of this check/.test(x)), titles.length)
  await choice.click()
  check('one window, without a Gemini key: the assistant sees that window and nothing else', await until(async () => /gets pictures of that window and nothing else/.test(await words())))
  await page.evaluate((k) => window.celeste.secrets.set('vendor.gemini.key', k), KEY)
  await setUp('gemini', { account: 'API key ending 1234', method: 'key' })
  await page.reload()
  await page.getByRole('button', { name: 'Voice', exact: true }).click()
  await page.getByRole('button', { name: /^What it may use/ }).click()
  await choice.click()
  check('with a key it is the quick way: names go to Google, no picture, 20 minutes, and nothing about a microphone', (await until(async () => /goes to Google/.test(await words()))) && /No picture is sent/.test(await words()) && /For 20 minutes/.test(await words()) && !/microphone|your voice/i.test(await words()), await words())
  check('nothing can be started without a wish', await start.isDisabled())
  await wish.fill('turn off dark mode')
  await page.screenshot({ path: join(out, 'voice-screen.png') })
  check('nothing went to Google yet', google.knocks === 0)
  await start.click()

  // --- the bar ---
  const star = await theBar(app.app)
  if (!star) throw new Error('The bar did not come: ' + (await words()))
  const { page: bar, info: barInfo, at: barAt, line } = star
  const minimized = () => celesteIsAway(app.app)
  const picture = async (name) => writeFileSync(join(out, `voice-bar-${name}.png`), await bar.screenshot())
  const barWindow = await barInfo()
  mine.add(barWindow.hwnd)
  check('Celeste makes room', await until(minimized))
  check('the bar is at the bottom of the screen, and names the window', barWindow.y > area.height / 2 && /Voice control target/.test(await star.scope()), barWindow)
  if (!(await star.scope())) throw new Error('The bar’s page does not work, so the rest would say nothing.')

  /** Puts the cursor in the field with the mouse, if it is not there. */
  const openField = async () => {
    if (front() === barWindow.hwnd) return
    // While something is being done, the pen is there in its place.
    await clickAt(await barAt((await bar.locator('#field').isVisible()) ? '#field' : '#pen'))
    if (!(await until(() => front() === barWindow.hwnd, 2000))) throw new Error('The field did not get the keyboard.')
    await until(() => bar.evaluate(() => document.activeElement?.id === 'field'))
  }
  const write = async (text) => {
    await openField()
    await type(text)
    press(ENTER)
  }
  const keys = () => t.p.evaluate(() => window.keys.join(''))

  console.log('\n# Several clicks from one written sentence')
  check('three clicks: the way there, and the switch', await until(async () => same(await log(), ['Settings', 'Display', 'Dark mode off'])), await log())
  check('the first of them on the names that Windows gives, with nothing that is behind another window', /Settings/.test(asked[0]?.text) && /Mail/.test(asked[0]?.text) && !/Help|Press me/.test(asked[0]?.text), asked[0]?.text)
  check('the bar says what was done', await until(async () => /^Done: Settings → Display → Dark mode \(off\)$/.test(await line())), await line())
  check('no letter reached the window', (await keys()) === '', await keys())
  check('the cursor is in the field, for the next sentence', await until(() => front() === barWindow.hwnd))
  check('Celeste knows that it is on', (await page.evaluate(() => window.celeste.core.call('voice.now', []))).on === true)
  await sleep(300)
  const withCursor = await barInfo()
  press(ESC)
  await until(() => front() === t.hwnd)
  await sleep(300)
  const without = await barInfo()
  await openField()
  await sleep(300)
  check('and the bar does not jump when the cursor comes or goes', same(without, withCursor) && same(await barInfo(), withCursor), [withCursor, without, await barInfo()])
  await picture('done')

  console.log('\n# Writing while clicks are waiting')
  await clear()
  await go('display', 900)
  await write('go home')
  check('Enter gives the keyboard back to the window', await until(() => front() === t.hwnd))
  await until(async () => (await log()).length === 1)
  await openField()
  await type('wait a moment, this is a longer text ', 45)
  check('while the field is open, nothing is clicked, and every letter is in the field', same(await log(), ['Back']) && (await bar.locator('#field').inputValue()) === 'wait a moment, this is a longer text ', await log())
  await picture('writing')
  press(ESC)
  check('Esc lets the clicks go on', await until(async () => same(await log(), ['Back', 'Back'])), await log())
  check('no letter reached the window', (await keys()) === '', await keys())
  await until(async () => /^Done/.test(await line()))
  await until(() => front() === barWindow.hwnd)
  await bar.locator('#field').fill('')
  // Otherwise "no letter" would prove nothing.
  press(ESC)
  await until(() => front() === t.hwnd)
  await type('x')
  check('(a letter that is typed into the window is seen by this check)', await until(async () => (await keys()) === 'x', 1500), await keys())
  await t.p.evaluate(() => void (window.keys = []))

  console.log('\n# Outside the window')
  await clear()
  await go('home')
  await write('press help')
  check('a button that another window covers is not clicked', await until(async () => /“Help” is not on this screen/.test(await line())), await line())
  await write('press me')
  check('nor a button of that other window', await until(async () => /“Press me” is not on this screen/.test(await line())), await line())
  check('nothing was clicked', (await log()).length === 0 && (await o.p.evaluate(() => window.clicks)) === 0)
  await other.close()
  other = undefined

  console.log('\n# Asking first')
  await write('send it')
  check('Send waits for an answer on the bar', (await until(async () => /^Press “Send”\?$/.test(await line()))) && (await sleep(700), same(await log(), ['Mail'])), await log())
  await picture('asking')
  await clickAt(await barAt('#yes'))
  check('Yes presses it', await until(async () => same(await log(), ['Mail', 'Send'])), await log())
  await clear()
  await write('send and leave')
  await until(async () => /^Press “Send”\?$/.test(await line()))
  await clickAt(await barAt('#no'))
  check('No drops it and everything after it', (await until(async () => /“Send” was not pressed/.test(await line()))) && (await sleep(700), (await log()).length === 0), await log())
  const windows = () => target.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  await write('ask me')
  check('OK in a dialog of the window is found, and asked about', await until(async () => /^Press “OK”\?$/.test(await line())), await line())
  await clickAt(await barAt('#yes'))
  check('and pressed after Yes', await until(async () => (await windows()) === 1), await windows())

  console.log('\n# A wish, with no button named')
  // Otherwise the answer about the last click brings Gemini the new screen, and the question has no need to.
  await until(async () => /^Done/.test(await line()))
  await clear()
  await go('music')
  await write('play something by coltrane')
  check('it searches, waits for what is found, and starts one', await until(async () => same(await log(), ['search john coltrane', 'open Giant Steps']), 9000), await log())
  check('without a question, and the bar shows what Gemini says about it', await until(async () => (await line()) === 'Giant Steps is on.'), await line())
  await picture('wish')
  const results = google.conversations.flatMap((c) => c.results).map((r) => r.text)
  const heard = google.conversations.flatMap((c) => c.questions).map((q) => q.text ?? '').find((q) => q.includes('play something by coltrane')) ?? ''
  check('Gemini was told that it is a text field, and then what was found', /What do you want to play\? \(text field\)[\s\S]*play something by coltrane/.test(heard) && results.some((x) => /^Wrote “john coltrane”.*\n[\s\S]*Giant Steps/.test(x)), [heard, results.slice(-2)])
  const notes = () => t.p.locator('#notes').inputValue()
  await go('home')
  await write('note that i am late')
  check('Enter in a field that is no search is asked about', await until(async () => /^Write “I am late” in “Notes” and press Enter\?$/.test(await line())), await line())
  await picture('asking-to-write')
  await clickAt(await barAt('#no'))
  check('No writes nothing', (await until(async () => /Nothing was written in “Notes”/.test(await line()))) && (await sleep(400), (await notes()) === ''), await notes())
  await write('note that i am early')
  await until(async () => /^Write “I am early”/.test(await line()))
  await clickAt(await barAt('#yes'))
  check('Yes writes it', await until(async () => (await notes()) === 'I am early'), await notes())
  await until(async () => /^Done/.test(await line()))
  await t.p.evaluate(() => void (window.keys = []))

  console.log('\n# Two with one name')
  await clear()
  await go('display')
  await write('press more')
  check('neither is clicked, and the bar says why', (await until(async () => /^Two things are called “More”/.test(await line()))) && (await log()).length === 0, await line())

  console.log('\n# The person’s own hand')
  await go('mail', 600)
  await write('walk around')
  await until(async () => (await log()).length === 1)
  SetCursorPos(1300, 800)
  check('a moved mouse ends the command', (await until(async () => /You moved the mouse/.test(await line()))) && (await sleep(900), (await log()).length <= 2), await log())
  await go('home')
  await clear()
  const mail = await target.evaluate(
    ({ BrowserWindow, screen }, r) => {
      const c = BrowserWindow.getAllWindows()[0].getContentBounds()
      return screen.dipToScreenPoint({ x: Math.round(c.x + r.x), y: Math.round(c.y + r.y) })
    },
    await t.p.getByRole('button', { name: 'Mail' }).boundingBox().then((r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }))
  )
  await drag(await barAt('#star'), mail)
  const over = await barInfo()
  check('the bar can be dragged', over.y < area.height / 2, over)
  await write('open mail')
  check('and goes out of the way of a click', (await until(async () => same(await log(), ['Mail']))) && (await barInfo()).y !== over.y, await log())

  console.log('\n# Another window comes to the front')
  await until(async () => /^Done/.test(await line()))
  await clear()
  await go('home')
  const e = await open('desktop-target.cjs', { TARGET_X: '40', TARGET_Y: '100', TARGET_W: '420', TARGET_H: '300', TARGET_TITLE: 'Elsewhere' })
  other = e.it
  await write('think first')
  await until(() => front() === t.hwnd)
  await until(() => asked.at(-1)?.said === 'think first')
  await sleep(200)
  check('(another window is in front now)', bringToFront(e.hwnd))
  check('nothing more is clicked, and the bar says why', (await until(async () => /^Another window came to the front, so I stopped\.$/.test(await line()))) && (await log()).length === 0, [await line(), await log()])
  await write('open mail')
  check('the next sentence is done again', await until(async () => same(await log(), ['Mail'])), [await line(), await log()])
  await other.close()
  other = undefined

  console.log('\n# Stop, in writing')
  await until(async () => /^Done/.test(await line()))
  await clear()
  await go('mail', 600)
  await write('walk around')
  await until(async () => (await log()).length === 1)
  const questions = asked.length
  await openField()
  const soFar = (await log()).length
  await type('stop')
  press(ENTER)
  check('“stop” ends it at once', await until(async () => /^I stopped that\. What now\?$/.test(await line()), 1000), await line())
  check('nothing more is clicked, and Gemini was not asked about it', (await sleep(1200), (await log()).length === soFar) && asked.length === questions && !google.conversations.flatMap((c) => c.questions).some((q) => /stop$/.test(q.text ?? '')), [soFar, await log()])

  console.log('\n# Stop')
  await clear()
  await go('mail', 600)
  await write('walk around')
  await until(async () => (await log()).length === 1)
  await clickAt(await barAt('#stop'))
  await sleep(100)
  const atStop = (await log()).length
  check('the bar says that it is over', await until(async () => /^You pressed Stop\./.test(await line())), await line())
  await picture('over').catch(() => undefined)
  check('no click comes after it', (await sleep(1500), (await log()).length === atStop), await log())
  check('Celeste knows that it is off, and Google’s line is closed', (await until(async () => !(await page.evaluate(() => window.celeste.core.call('voice.now', []))).on)) && google.conversations.every((c) => c.closed !== null))
  check('the bar goes away', await until(async () => !(await barInfo()), 9000))

  console.log('\n# Stop, before Gemini has answered')
  await clear()
  await go('home')
  await celesteIsAway(app.app, true)
  await wish.fill('never answers')
  await start.click()
  const second = await theBar(app.app)
  mine.add((await second.info()).hwnd)
  const talk = () => google.conversations.at(-1)
  check('it waits for an answer', await until(() => talk().closed === null && talk().questions.at(-1)?.text?.includes('never answers')))
  await sleep(200)
  await second.press('#stop')
  // From here on it answers, as often as the line lets it.
  let late = 0
  for (const end = Date.now() + 1500; Date.now() < end; await sleep(4)) {
    if (talk().closed !== null) continue
    talk().say({ toolCall: { functionCalls: [{ id: `late-${++late}`, name: 'click', args: { buttons: ['Mail'] } }] } })
  }
  check('an answer that comes after Stop clicks nothing', late > 0 && (await log()).length === 0, [late, await log()])
  check('and the line is closed', talk().closed !== null && /^You pressed Stop\./.test(await second.line()), await second.line())
  check('the key was in nothing that was shown', !(await page.evaluate(() => document.body.innerText)).includes(KEY))
} catch (err) {
  console.error(err)
  failures.push('the script itself failed')
  await app?.page.screenshot({ path: join(out, 'voice-failure.png') }).catch(() => undefined)
} finally {
  await other?.close().catch(() => undefined)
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
