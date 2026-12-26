// SPIKE (23 December 2026), not a check: how long from the last word of a spoken command to the click, when a voice model (Gemini Live)
// holds the mouse itself over one open connection, and is told what is on the screen as a list of buttons instead of a picture?
// Celeste is not used or changed. The clicks go to a make-believe window of this test, and the real mouse pointer does not move.
//
// Run: node scripts/spikes/gemini-live/run.mjs        It asks for a Gemini key (only stars, never saved); or set GEMINI_API_KEY.
//   --step0              what is left of step 0 of docs/plans/VOICE_CONTROL_PLAN.md: 32 requests in writing, by itself, and five real programs, in
//                        which nothing is clicked: ten buttons in writing, ten others in your own voice. About ten minutes. Or only a part:
//   --mic                your own voice instead of the voice of Windows: a small bar tells what to say, and you hold the keys while you say it
//   --write              the requests are written instead of spoken, by the test itself
//   --window             real programs instead of the make-believe one: you choose them, their names are read, and nothing in them is clicked.
//                        In writing; with --mic also in your own voice
//   --programs=5         how many real programs
//   --key=Control+Alt+T  the keys to hold. Without it Ctrl+Alt+Space, or Ctrl+Shift+Space when another program has that one
//   --walk=several       several: 16 requests that take two to four clicks each. first: the nine commands of the first test, mostly one click
//   --rounds=1           how many times to do that, in each way of talking, each time in a new conversation (one round of both: about three minutes)
//   --mode=both          key (the person holds a key while speaking), free (hands-free, waits for a silence) or both
//   --silence=500        hands-free: how long a silence ends the command. Google advises 500 to 800; its own default is about 800
//   --one-at-a-time      Gemini asks for one click in each answer, as in the first test. Without it: all the clicks of a request in one answer
//                        Its lists have a number and a position for each button; without it, only the names
//   --ear                Windows' own speech recogniser listens at the same time (only while holding a key, English only), and a request that is
//                        just one button on the screen is clicked without waiting for Gemini. Tried on two computer voices only, not on people
//   --model=gemini-live-1
//   --stand-in           no key and no internet: a stand-in that thinks for exactly 300 ms (200 ms between clicks), to check the stopwatch
//   --stand-in-does=gives-up:5,early:7   the same, and it goes wrong in these requests, in the ways that stand-in.mjs lists
// It opens as few conversations as it can: with a free key Google seems to allow 20 a day, and they start again at midnight in California.
// This runs on Windows only. What goes to Google: the voice (that of Windows, or with --mic yours while you hold the keys) and the names of the
// test's buttons; with --window also the names in the programs you choose, after you said yes to each. The details file keeps on this PC what was
// asked for and what came back, and counts of the rest: no titles of windows and no list of names.
// Not measured: how long the microphone itself takes to hand on the sound, and Celeste's own checks before a click (at least 250 ms between two actions).
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve as path } from 'node:path'
import { parseArgs } from 'node:util'
import { WALKS } from './screens.mjs'
import { startStandIn } from './stand-in.mjs'

const { values: v } = parseArgs({
  options: {
    step0: { type: 'boolean', default: false },
    mic: { type: 'boolean', default: false },
    write: { type: 'boolean', default: false },
    window: { type: 'boolean', default: false },
    programs: { type: 'string', default: '5' },
    key: { type: 'string' },
    'pretend-window': { type: 'string' }, // for checking the test: the title of the window to choose, with --stand-in
    rounds: { type: 'string', default: '1' },
    walk: { type: 'string', default: 'several' },
    mode: { type: 'string', default: 'both' },
    silence: { type: 'string', default: '500' },
    model: { type: 'string', default: 'gemini-live-1' },
    'one-at-a-time': { type: 'boolean', default: false },
    ear: { type: 'boolean', default: false },
    'stand-in': { type: 'boolean', default: false },
    'stand-in-does': { type: 'string' }
  }
})
const whole = (name, min, max) => {
  const n = Number(v[name])
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} must be a whole number from ${min} to ${max}`)
  return n
}
const modes = { both: ['key', 'free'], key: ['key'], free: ['free'] }[v.mode]
if (!modes) throw new Error('--mode must be key, free or both')

if (!Object.hasOwn(WALKS, v.walk)) throw new Error(`--walk must be ${Object.keys(WALKS).join(' or ')}`)

/** Asks for the key. A star for each character that arrives, so a paste that did not work, or came twice, can be seen. */
function askKey(question) {
  if (!process.stdin.isTTY) throw new Error('Set GEMINI_API_KEY, or run this in a terminal so it can ask for the key.')
  process.stdout.write(question)
  return new Promise((resolve) => {
    let text = ''
    process.stdin.setRawMode(true)
    process.stdin.setEncoding('utf8')
    process.stdin.resume() // it was paused after the last question
    process.stdin.on('data', function read(part) {
      // Some terminals put marks around a paste; they are not part of the key.
      for (const c of part.replace(/\u001b\[[0-9;]*[A-Za-z~]/g, '')) {
        if (c === '\u0003') process.exit(130)
        if (c === '\r' || c === '\n') {
          process.stdin.off('data', read)
          process.stdin.setRawMode(false)
          process.stdin.pause()
          process.stdout.write('\n')
          return resolve(text.trim())
        }
        if (c === '\b' || c === '\u007f') {
          if (text) process.stdout.write('\b \b')
          text = text.slice(0, -1)
        } else if (c > ' ') {
          process.stdout.write('*')
          text += c
        }
      }
    })
  })
}

/** False when Google says it does not know this key. Asked before anything opens. With any other answer, or none, the test goes on and tells what it meets. */
async function known(key) {
  if (/[^!-~]/.test(key)) return false
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(10_000) })
    return r.ok || !/API_KEY_INVALID|API key not valid/i.test(await r.text())
  } catch {
    return true
  }
}

async function getKey() {
  const set = process.env.GEMINI_API_KEY
  if (set) {
    if (await known(set)) return set
    throw new Error('Google does not know the key in GEMINI_API_KEY.')
  }
  let question = 'Paste your Gemini key and press Enter (only stars are shown, and it is not saved): '
  for (let tries = 0; tries < 3; tries++) {
    const key = await askKey(question)
    if (key && (await known(key))) return key
    question = `${key ? `Google does not know this key. ${key.length} characters arrived: compare that with the key in Google AI Studio.` : 'Nothing arrived.'}\nPaste it again and press Enter: `
  }
  console.log('Google did not know the key three times, so the test stopped. Copy it again, or make a new one, at https://aistudio.google.com/apikey')
  process.exit(1)
}

/** Celeste's own code that reads the names in a window, as one file that Electron can load. */
async function bundle() {
  const { build } = await import('vite')
  const root = path(import.meta.dirname, '..', '..', '..')
  const outDir = join(root, 'scripts', '.output', 'gemini-live', 'celeste')
  await build({
    configFile: false,
    root,
    logLevel: 'error',
    resolve: { alias: { '@shared': join(root, 'src', 'shared') } },
    build: { ssr: true, outDir, emptyOutDir: false, minify: false, rollupOptions: { input: join(root, 'src', 'main', 'desktop', 'windows.ts'), external: ['koffi'], output: { format: 'cjs', entryFileNames: 'windows.cjs' } } }
  })
  return join(outDir, 'windows.cjs')
}

const steps = v['one-at-a-time'] ? 'one' : 'many'
const rounds = whole('rounds', 1, 10)
const programs = { programs: true, count: whole('programs', 1, 20) }
const parts = v.step0
  ? [{ ways: ['write'], rounds: 2 }, { ...programs, ways: ['write', 'person'] }]
  : v.window
    ? [{ ...programs, ways: v.mic ? ['write', 'person'] : ['write'] }]
    : [{ ways: v.mic || v.write ? [...(v.mic ? ['person'] : []), ...(v.write ? ['write'] : [])] : ['computer'], rounds }]
if (steps === 'one' && parts.some((p) => !p.ways.includes('computer'))) throw new Error('--one-at-a-time goes only with the voice of Windows')
const options = { parts, keys: v.key ? [v.key] : ['Control+Alt+Space', 'Control+Shift+Space'], modes, walk: v.walk, steps, ear: steps === 'many' && v.ear && modes.includes('key'), silence: whole('silence', 100, 3000), model: v.model }
const does = Object.fromEntries((v['stand-in-does'] ?? '').split(',').filter(Boolean).map((d) => d.split(':').reverse()))
const pretend = v['stand-in'] || !!v['stand-in-does']
const standIn = pretend ? await startStandIn({ walk: v.walk, log: (why) => console.log(`(the stand-in closed the line: ${why})`), does }) : null
const key = standIn ? 'stand-in' : await getKey()

// With a stand-in nobody is there to talk: Chromium's make-believe microphone, and the test presses a key that no keyboard here has.
if (pretend) Object.assign(options, { pretend: { window: v['pretend-window'] ?? '' }, keys: v.key ? [v.key] : ['F24'] })
if (parts.some((p) => p.programs)) options.windowsApi = await bundle()

// Its own empty folder: nothing of Celeste's, or of any other Electron app, is opened.
const profile = mkdtempSync(join(tmpdir(), 'gemini-live-spike-'))
const electron = createRequire(import.meta.url)('electron')
const env = { ...process.env, GEMINI_API_KEY: key, SPIKE_OPTIONS: JSON.stringify({ ...options, profile, url: standIn?.url }) }
delete env.ELECTRON_RUN_AS_NODE
const fake = pretend ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] : []
const child = spawn(electron, [...fake, join(import.meta.dirname, 'main.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
child.stdout.pipe(process.stdout)
child.stderr.on('data', (d) => { if (!/DevTools|cache|gpu/i.test(String(d))) process.stderr.write(d) })
child.on('close', (code) => {
  standIn?.stop()
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* Windows may still hold a file; it is only a cache */ }
  process.exit(code ?? 1)
})
