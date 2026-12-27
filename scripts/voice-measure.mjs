// How long from the words to the click, with the real Gemini, in the real built app, when a request goes through several programs (step 8 of
// docs/plans/VOICE_CONTROL_PLAN.md). The clicks go to two windows of our own (scripts/lib/voice-target.cjs), and the profile is thrown away afterwards.
// npm run measure:voice                      It asks for a Gemini key (only stars, not saved anywhere but in that profile).
//   node scripts/voice-measure.mjs --rounds=3     how often each request is made: three times take about a minute and a half
//   node scripts/voice-measure.mjs --stand-in     no key and no internet: a Gemini that answers at once, to see what Celeste itself needs
// The requests are written and not spoken, so what is measured is the thinking and the clicking. What goes to Google: these requests, and the names of
// the buttons in the two windows. No assistant is asked: a stand-in would get what Gemini wants to give away, and that counts as wrong here.
//
// It MOVES THE REAL MOUSE. Leave the mouse and keyboard alone while it runs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { startGemini } from '../src/core/testing/gemini-live.ts'
import { launch, saveSettings } from './lib/app.mjs'
import { askKey } from './lib/ask-key.mjs'
import { clickAt, front, frontName, mine, nobodyIsHere, theBar } from './lib/hands.mjs'
import { claudeReady, pasteClaudeKey, startStub } from './lib/stub.mjs'

if (process.platform !== 'win32') {
  console.log('This works on Windows only for now.')
  process.exit(0)
}
const { values: v } = parseArgs({ options: { rounds: { type: 'string', default: '3' }, 'stand-in': { type: 'boolean', default: false } } })
const rounds = Math.min(Math.max(Math.round(Number(v.rounds) || 3), 1), 10)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms) => {
  for (const end = Date.now() + ms; ; await sleep(20)) {
    const x = await what()
    if (x || Date.now() > end) return x
  }
}

/** What is asked for with the first window in front, what has to be clicked for it, and what the stand-in does. */
const A = 'Voice control target'
const B = 'Music room'
const REQUESTS = [
  { label: 'one button, in front', words: 'open the mail', wants: [[A, 'Mail']], stand: [{ click: ['Mail'] }] },
  { label: 'two buttons, in front', words: 'go to the settings, and there to the display', wants: [[A, 'Settings'], [A, 'Display']], stand: [{ click: ['Settings', 'Display'] }] },
  { label: 'another program, and a button in it', words: 'switch to the music room and open the library', wants: [[B, 'Library']], stand: [{ call: 'open', args: { program: B } }, { click: ['Library'] }] },
  {
    label: 'two programs in one request',
    words: 'open the mail here, and then the library in the music room',
    wants: [[A, 'Mail'], [B, 'Library']],
    stand: [{ click: ['Mail'] }, { call: 'open', args: { program: B } }, { click: ['Library'] }]
  },
  {
    label: 'there and back again',
    words: 'open the library in the music room, then come back to the voice control target and open the mail',
    wants: [[B, 'Library'], [A, 'Mail']],
    stand: [{ call: 'open', args: { program: B } }, { click: ['Library'] }, { call: 'open', args: { program: A } }, { click: ['Mail'] }]
  }
]

const STAND_IN_KEY = 'a-key-for-the-check-1234'
const key = v['stand-in'] ? STAND_IN_KEY : (process.env.GEMINI_API_KEY ?? (await askKey('Paste your Gemini key and press Enter (only stars are shown, and it is not saved): ')))
if (!key) {
  console.log('No key arrived.')
  process.exit(1)
}

const profile = mkdtempSync(join(tmpdir(), 'celeste-voice-measure-'))
const out = join(import.meta.dirname, '.output')
mkdirSync(out, { recursive: true })
const rows = []
let wrong = 0
let app, google, stub
const windows = []
try {
  let given = 0
  stub = await startStub((r) => {
    if (r.body.tools?.length) given++
    return [{ type: 'text', text: 'This is not measured.' }]
  })
  if (v['stand-in'])
    google = await startGemini({
      key: STAND_IN_KEY,
      steps: (q) => [...REQUESTS].sort((a, b) => b.words.length - a.words.length).find((r) => (q.text ?? '').split('\n').at(-1).includes(r.words))?.stand ?? []
    })
  const program = join(profile, 'gemini.cjs')
  writeFileSync(program, 'process.exit(1)\n')
  const env = { ...stub.env, CELESTE_GEMINI_PROGRAM: program, CELESTE_GEMINI_BASE_URL: 'http://127.0.0.1:9', ...(google ? { CELESTE_GEMINI_LIVE_URL: google.url } : {}) }
  app = await launch({ width: 1040, height: 700, theme: null, profile, env, chromiumArgs: ['--use-fake-device-for-media-stream', '--mute-audio'], copilotKnowsNoOne: true })
  const { page } = app
  const call = (name, ...args) => page.evaluate(([n, a]) => window.celeste.core.call(n, a), [name, args])
  await page.getByRole('dialog', { name: 'Set up Celeste' }).waitFor({ timeout: 20_000 })
  await saveSettings(page, { wizardDone: true, userName: 'Dana', desktopControl: true })
  await page.reload()
  await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI vendors' }).click()
  await pasteClaudeKey(page)
  await page.keyboard.press('Escape')
  await claudeReady(page)
  await page.evaluate((k) => window.celeste.secrets.set('vendor.gemini.key', k), key)
  await call('vendors.set', 'gemini', { account: 'API key', method: 'key' })
  await page.reload()
  await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(0, 0))
  for (const [title, x, y] of [[A, 1080, 200], [B, 980, 330]]) {
    const t = await electron.launch({ args: [join(import.meta.dirname, 'lib', 'voice-target.cjs')], env: { ...process.env, TARGET_TITLE: title, TARGET_X: String(x), TARGET_Y: String(y) } })
    const p = await t.firstWindow()
    await p.waitForLoadState('domcontentloaded')
    // When each thing was clicked, by this computer's clock.
    await p.evaluate(() => {
      const push = window.log.push.bind(window.log)
      window.when = []
      window.log.push = (what) => (window.when.push({ what, at: Date.now() }), push(what))
    })
    const hwnd = Number(await t.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE(0).toString()))
    mine.add(hwnd)
    windows.push({ title, app: t, page: p, hwnd })
  }

  await nobodyIsHere()
  await page.getByRole('button', { name: 'Voice', exact: true }).click()
  await page.getByRole('button', { name: /^Model:/ }).click()
  await page.getByRole('menu').locator('div', { hasText: /^Claude/ }).getByRole('menuitemradio').first().click()
  await call('voice.talk', { how: 'press' })
  const start = page.getByRole('button', { name: /^Start/ })
  await until(() => start.isEnabled(), 8000)
  await start.click()
  const star = await theBar(app.app)
  if (!star) throw new Error('The bar did not come.')
  mine.add((await star.info()).hwnd)
  await sleep(1500)

  for (let round = 1; round <= rounds; round++) {
    for (const r of REQUESTS) {
      for (const w of windows) await w.page.evaluate((to) => ((window.when = []), window.go(to)), w.title === A ? 'home' : 'music')
      // With a click on its title, as a person does. Windows lets no program take the front from another for long.
      if (front() !== windows[0].hwnd) await clickAt(await windows[0].app.evaluate(({ BrowserWindow, screen }) => {
        const b = BrowserWindow.getAllWindows()[0].getBounds()
        return screen.dipToScreenPoint({ x: Math.round(b.x + b.width / 3), y: b.y + 12 })
      }))
      const there = await until(() => front() === windows[0].hwnd, 3000)
      if (!there) throw new Error(`The first window did not come to the front: ${frontName()}`)
      await sleep(400)
      const [handed, began] = [given, Date.now()]
      await call('voice.say', r.words)
      const clicks = async () => (await Promise.all(windows.map(async (w) => (await w.page.evaluate(() => window.when)).map((c) => ({ ...c, title: w.title }))))).flat().sort((a, b) => a.at - b.at)
      const calm = async () => ['done', 'note', 'problem'].includes((await call('voice.now')).state?.kind)
      await until(async () => (await clicks()).length >= r.wants.length || given > handed, 20_000)
      await until(calm, 12_000)
      const all = await clicks()
      const right = given === handed && JSON.stringify(all.map((c) => [c.title, c.what])) === JSON.stringify(r.wants)
      if (!right) wrong++
      rows.push({ round, label: r.label, right, first: all[0] ? all[0].at - began : null, last: all.at(-1) ? all.at(-1).at - began : null, clicks: all.map((c) => c.what) })
      const now = (await call('voice.now')).state
      console.log(`${right ? 'right' : 'WRONG'}  ${String(rows.at(-1).first ?? '—').padStart(6)} ms  ${String(rows.at(-1).last ?? '—').padStart(6)} ms  ${r.label}${right ? '' : `  (${given > handed ? 'given to the assistant; ' : ''}clicked: ${all.map((c) => c.what).join(', ') || 'nothing'}; it said: ${now && 'text' in now ? now.text : now && 'said' in now ? now.said : ''})`}`)
      if (!(await call('voice.now')).on) throw new Error(`It ended: ${await star.line().catch(() => '')}`)
    }
  }
  await call('voice.stop')
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  wrong++
} finally {
  const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]
  console.log('\nIn the middle, from the words to the first click and to the last one:')
  for (const { label } of REQUESTS) {
    const good = rows.filter((r) => r.label === label && r.right)
    if (good.length) console.log(`  ${String(middle(good.map((r) => r.first))).padStart(6)} ms  ${String(middle(good.map((r) => r.last))).padStart(6)} ms  ${label}  (${good.length} of ${rows.filter((r) => r.label === label).length} right)`)
    else console.log(`       —          —     ${label}  (none right)`)
  }
  writeFileSync(join(out, 'voice-measure.json'), JSON.stringify({ at: new Date().toISOString(), standIn: v['stand-in'], rows }, null, 2))
  await Promise.all([...windows.map((w) => w.app.close().catch(() => undefined)), app?.close().catch(() => undefined)])
  await google?.stop().catch(() => undefined)
  await stub?.stop().catch(() => undefined)
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(profile, { recursive: true, force: true })
      break
    } catch {
      if (i === 19) console.warn(`Could not remove ${profile}. It holds the key, encrypted for this Windows account: delete that folder.`)
      await sleep(500)
    }
  }
}
process.exit(wrong ? 1 : 0)
