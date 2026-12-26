// The names of what can be pressed in a real program, read with Celeste's own code (src/main/desktop/windows.ts). Reads only: nothing here clicks.
// The rules for names are those of docs/plans/VOICE_CONTROL_PLAN.md, 6.3.
const now = () => performance.now()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const MAX_NAMES = 200 // as many as Celeste lists today (MAX_ELEMENTS in src/main/desktop/service.ts)
const COUNT_UP_TO = 2000

/** What two names must share to be the same: capitals, repeated spaces, “…” and “&” do not count. No “nearly the same”. */
export const plain = (name) => String(name).replace(/…|\.\.\.|&/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()

/** The names as they are sent. Several with one name become “More #1”, “More #2”, in reading order. */
export function numbered(names) {
  const times = new Map()
  for (const n of names) times.set(plain(n), (times.get(plain(n)) ?? 0) + 1)
  const seen = new Map()
  return names.map((n) => {
    if (times.get(plain(n)) === 1) return n
    seen.set(plain(n), (seen.get(plain(n)) ?? 0) + 1)
    return `${n} #${seen.get(plain(n))}`
  })
}

/** The one name in the list that is meant, or undefined: a name that fits none, or two, is never guessed at. */
export function matchName(wanted, names) {
  const same = names.filter((n) => plain(n) === plain(wanted))
  return same.length === 1 ? same[0] : undefined
}

/**
 * Gemini sometimes writes its own thinking inside a name: “turn<ctrl94>thought … <ctrl95> on Bluetooth” (24 December, 6 of 32 requests). That part is
 * cut out. A name whose thinking has no end stays as it is, so it is found nowhere: what is left of it would be a guess.
 */
export const withoutThinking = (name) => String(name).replace(/<ctrl94>.*?<ctrl95>/gs, '')

/**
 * What Gemini asks for: a button, or a switch and what it should become (“turn on Bluetooth”). A switch is set, not pressed, so asking twice does no harm.
 * The state it was shown with, “Bluetooth (switch, off)”, is not part of the name.
 */
export function wish(text) {
  const name = String(text).replace(/\s*\(switch\b[^)]*\)\s*$/i, '').trim()
  const m = /^(?:turn|switch) (?<turn>on|off) (?<name>.+)$/i.exec(name) ?? /^(?:turn|switch) (?<name>.+) (?<turn>on|off)$/i.exec(name)
  return m ? { name: m.groups.name.trim(), turn: m.groups.turn.toLowerCase() } : { name }
}

/** Ten names to ask for, spread over the window. Buttons before rows of a list: a row is often somebody's name or the subject of a mail. */
export function pick(items, count = 10) {
  const usable = items.filter((i) => i.name.length >= 2 && i.name.length <= 40 && /\p{L}/u.test(i.name) && !/ #\d+$/.test(i.name))
  const spread = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]))
  const rows = (i) => i.role === 'list item' || i.role === 'tree item'
  const first = spread(usable.filter((i) => !rows(i)), count)
  return [...first, ...spread(usable.filter(rows), count - first.length)].map((i) => i.name)
}

/**
 * Reads one window, again until the list stops growing: a program made with web technology builds this list only when somebody first asks for it.
 * `ours`: the handle of the test's own bar. What lies under it still counts; what lies under any other window does not, as in Celeste.
 */
export async function read(api, id, ours) {
  const look = () => { const at = now(); const all = api.elementsOf(id, COUNT_UP_TO); return { all, ms: now() - at } }
  const started = now()
  const first = look()
  let last = first
  let settledMs = 0
  for (let same = 0; same < 2 && now() - started < 8000; ) {
    await sleep(400)
    const next = look()
    if (next.all.length === last.all.length) same++
    else { same = 0; settledMs = now() - started }
    last = next
  }
  const seen = last.all.filter((e) => [id, ours].includes(api.idAt({ x: Math.round(e.bounds.x + e.bounds.width / 2), y: Math.round(e.bounds.y + e.bounds.height / 2) })))
  const named = seen.filter((e) => e.name)
  const names = numbered(named.map((e) => e.name))
  const items = named.map((e, i) => ({ name: names[i], role: e.role })).slice(0, MAX_NAMES)
  const roles = {}
  for (const e of seen) {
    const r = (roles[e.role] ??= { all: 0, noName: 0 })
    r.all++
    if (!e.name && !e.password) r.noName++
  }
  return {
    items,
    facts: {
      found: seen.length,
      noName: seen.filter((e) => !e.name && !e.password).length,
      sameName: names.filter((n, i) => n !== named[i].name).length,
      long: named.filter((e) => e.name.length > 40).length,
      withShortcut: named.filter((e) => /\b(ctrl|alt|shift|win|f\d{1,2})\b\s*\+?/i.test(e.name)).length,
      notSent: Math.max(0, named.length - MAX_NAMES),
      letters: items.reduce((n, i) => n + i.name.length, 0),
      roles,
      firstCount: first.all.length,
      settledMs: Math.round(settledMs),
      readMs: Math.round(last.ms)
    }
  }
}
