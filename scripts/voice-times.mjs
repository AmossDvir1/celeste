// Shows how long things took on the voice screen, from the list that Celeste keeps on this computer (src/core/voice/times.ts). There are only numbers in it.
//   node scripts/voice-times.mjs [folder with Celeste's data]
// With "words" it shows the last 20 requests in words instead: what was heard, each step, what was read and what was said. That list is only there when
// Celeste runs from its source code (src/core/voice/words.ts), and it can hold what stands in a mail.
//   node scripts/voice-times.mjs words [how many] [folder with Celeste's data]
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const words = args[0] === 'words' && args.shift()
const last = words && /^\d+$/.test(args[0] ?? '') ? Number(args.shift()) : 20
const folder = args[0] ?? join(process.env['APPDATA'] ?? '', 'celeste')
if (words) {
  let list = []
  try {
    list = readFileSync(join(folder, 'voice-words.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    console.log('Nothing is written down yet.')
  }
  for (const w of list.slice(-last)) console.log(`\n${new Date(w.at).toLocaleString('en-GB')}  ${w.where ?? ''}, ${w.by}, ${w.out}\n  heard: ${w.heard || '(nothing)'}\n${w.steps.map((x) => `  - ${x.replace(/\n/g, '\n    ')}\n`).join('')}  said: ${w.said || '(nothing)'}`)
  process.exit(0)
}
const file = join(folder, 'voice-times.jsonl')
let all
try {
  all = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
} catch {
  console.log(`Nothing is written down yet: ${file}`)
  process.exit(0)
}
const s = (ms) => (ms === null || ms === undefined ? '–' : `${(ms / 1000).toFixed(2)} s`)
const nth = (list, part) => {
  const l = list.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  return l.length ? l[Math.min(l.length - 1, Math.floor(l.length * part))] : null
}
const both = (list) => `${s(nth(list, 0.5))} (slow ones ${s(nth(list, 0.9))})`
const of = (kind) => all.filter((t) => t.kind === kind)

console.log(`${all.length} entries, ${all[0]?.at.slice(0, 10)} to ${all.at(-1)?.at.slice(0, 10)}. Middle values. What is said ends 0.7 s before the count begins.\n`)
for (const where of ['computer', 'remote', 'phone']) {
  for (const by of ['said', 'wrote']) {
    const list = of('quick').filter((t) => t.where === where && t.by === by)
    if (!list.length) continue
    const n = list.reduce((sum, t) => sum + t.presses, 0)
    console.log(`Quick, ${where}, ${by}: ${list.length} (${list.filter((t) => t.out === 'done').length} done, ${list.filter((t) => t.out === 'passed').length} passed on)`)
    console.log(`  first answer ${both(list.map((t) => t.answer))}, first press ${both(list.map((t) => t.press))}, all of it ${both(list.map((t) => t.end))}`)
    console.log(`  steps and looking ${both(list.map((t) => t.run))}, each press ${n ? s(list.reduce((sum, t) => sum + t.act, 0) / n) : '–'}, asked early ${list.filter((t) => t.early).length}, went on after that ${list.filter((t) => t.again).length}`)
    const told = list.filter((t) => t.rounds)
    if (told.length) console.log(`  answers of Gemini for each ${nth(told.map((t) => t.rounds), 0.5)} (many ${nth(told.map((t) => t.rounds), 0.9)}), the longest wait for one ${both(told.map((t) => t.slow))}`)
    const long = told.filter((t) => t.letters)
    if (long.length) console.log(`  letters read ${nth(long.map((t) => t.letters), 0.5)} (many ${nth(long.map((t) => t.letters), 0.9)}), the longest wait then ${both(long.map((t) => t.slow))}`)
    // Counted since 29 Dec 2026.
    const newer = list.filter((t) => typeof t.tokens === 'number')
    if (newer.length) {
      const heard = newer.filter((t) => t.voice !== null)
      console.log(`  its voice begins after ${both(heard.map((t) => t.voice))} and lasts ${both(heard.map((t) => t.talked))}, went on after the end ${heard.filter((t) => t.late).length}`)
      console.log(`  tokens for each ${nth(newer.map((t) => t.tokens), 0.5)} (many ${nth(newer.map((t) => t.tokens), 0.9)}), without the direct ones ${nth(newer.filter((t) => !t.device).map((t) => t.tokens), 0.5) ?? '–'}, all together ${newer.reduce((n, t) => n + t.tokens, 0)}`)
      const n = (k) => newer.filter((t) => t[k]).length
      console.log(`  asked directly ${n('device')}, looked up on the web ${n('looks')}, only promised ${n('promised')}, went on after the end ${n('more')}, nothing could be read ${n('empty')}, hidden by Android ${n('hidden')}, helped by ${['settings', 'mail', 'music'].map((k) => `${k} ${newer.filter((t) => t.skill === k).length}`).join(', ')}`)
    }
    const lost = list.map((t) => t.lost).filter(Boolean)
    const kinds = [...new Set(lost)].map((k) => `${k} ${lost.filter((l) => l === k).length}`)
    const [reads, stuck] = ['reads', 'stuck'].map((k) => list.filter((t) => t[k]).length)
    if (lost.length || reads || stuck) console.log(`  something was not there: ${kinds.join(', ') || 'never'}. Read what is written: ${reads}. Wanted to give up: ${stuck}`)
  }
}
// Counted since the evening of 29 Dec 2026.
const lost = of('heard')
if (lost.length) {
  const n = (k, v) => lost.filter((t) => t[k] === v).length
  console.log(`Became no request: ${lost.length} (taken back ${n('out', 'cancelled')}, answered in words ${n('out', 'words')}, no answer ${n('out', 'silent')}, of which nothing was heard ${lost.filter((t) => t.out === 'silent' && t.script === 'none').length})`)
}
const talks = all.filter((t) => t.spoke)
if (talks.length) {
  const n = (f) => talks.filter(f).length
  console.log(`Heard in Hebrew ${n((t) => t.script === 'hebrew')}, English ${n((t) => t.script === 'english')}, both ${n((t) => t.script === 'both')}, taken for another language ${n((t) => t.script === 'foreign')}. Asked again after silence ${n((t) => t.mute)}, answered in another language ${n((t) => t.foreign)}, wanted to answer too soon ${n((t) => t.soon)}. Loudness ${nth(talks.map((t) => t.loud), 0.5)} of 100 (quiet ones ${nth(talks.map((t) => t.loud), 0.1)}).`)
}
const waits = of('wait')
if (waits.length) {
  const sum = (k) => waits.reduce((n, t) => n + t[k], 0)
  console.log(`Waits: ${waits.length}, ${s(sum('took'))} of ${s(sum('most'))}. ${waits.filter((t) => !t.still).length} took all of their time.`)
}
const tasks = of('task')
if (tasks.length) console.log(`Big tasks: ${tasks.length}, ${tasks.filter((t) => t.by === 'done').length} done, ${both(tasks.map((t) => t.took))}`)
