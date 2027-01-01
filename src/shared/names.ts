/*
 * Which app or program somebody means whose name was only heard (docs/plans/VOICE_CONTROL_PLAN.md, section 24). Names like "GoStrich", "Moovit" or "Wolt"
 * are made up: what is heard is "go stretch", "move it" and "volt". So when no name is the same, they are compared by how they sound.
 */

/** A name by its sounds: letters that sound alike become one, and double letters, spaces and accents do not count. Any alphabet will do. */
function soundOf(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .replace(/tch|sch|ch|sh/g, 'x')
    .replace(/ph/g, 'f')
    .replace(/ck|q|c/g, 'k')
    .replace(/z/g, 's')
    .replace(/w/g, 'v')
    .replace(/y/g, 'i')
    .replace(/(.)\1+/gu, '$1')
}

/** How many letters have to be put in, taken out or changed to make one of the other. */
function apart(a: string[], b: string[]): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  a.forEach((x, i) => {
    const next = [i + 1]
    b.forEach((y, k) => next.push(Math.min((row[k + 1] as number) + 1, (next[k] as number) + 1, (row[k] as number) + (x === y ? 0 : 1))))
    row = next
  })
  return row[b.length] as number
}

/** 1 for two names that sound the same, and 0 for two that have nothing in common. */
export function soundsLike(a: string, b: string): number {
  const [x, y] = [[...soundOf(a)], [...soundOf(b)]]
  return x.length && y.length ? 1 - apart(x, y) / Math.max(x.length, y.length) : 0
}

/** From here on it is the one that was meant, when no other comes near it. "Bolt" is not "Wolt" (0.75), and "go stretch" is "GoStrich" (0.86). */
const SURE = 0.8
const AHEAD = 0.15
/** From here on it is worth asking about. */
const NEAR = 0.45
const MOST_NEAR = 3

/**
 * The names that sound like the one that was heard, the nearest first. `sure`: the first of them is the one. It is only for names that are not there as
 * they were heard, so one that is called just that has to be looked for before.
 */
export function nearest(heard: string, names: string[]): { sure: boolean; near: string[] } {
  const all = [...new Set(names)].map((name) => ({ name, like: soundsLike(heard, name) })).filter((x) => x.like >= NEAR).sort((a, b) => b.like - a.like)
  const [first, second] = all
  return { sure: !!first && first.like >= SURE && first.like - (second?.like ?? 0) >= AHEAD, near: all.slice(0, MOST_NEAR).map((x) => x.name) }
}

/** Parts of an address that say what kind of thing it is, and not which one: "mail" is no reason to open whatever program is called Mail. */
const GENERIC = new Set(['mail', 'email', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'maps', 'photos', 'music', 'play', 'store', 'shop', 'news', 'web', 'app', 'apps', 'my', 'www', 'm', 'en', 'he', 'home', 'login', 'account', 'accounts', 'support', 'help', 'cloud', 'online', 'portal', 'co', 'com', 'org', 'net', 'gov', 'ac'])
/** What the name of a program can have beside that. */
const BESIDE = new Set(['app', 'desktop', 'classic', 'for', 'windows', 'pc', 'cc', 'beta', 'the'])

/**
 * The parts of an address that a program of the same name could be called, or none when it leads to a certain page: "lightroom.adobe.com" is what they
 * may call Lightroom, and "example.com/menu" is a page.
 */
export function namesOfSite(site: string): string[] {
  const url = /^https?:\/\//i.test(site) ? site : `https://${site}`
  if (!URL.canParse(url)) return []
  const { hostname, pathname, search } = new URL(url)
  if (pathname.length > 1 || search) return []
  const parts = hostname.toLowerCase().replace(/^www\./, '').split('.').slice(0, -1).filter((p) => /^[\p{L}\d-]{2,}$/u.test(p))
  return parts.some((p) => !GENERIC.has(p)) ? parts : []
}

/** Whether a program is the one that such an address stands for: "Adobe Lightroom Classic", but not "Google Chrome" for google.com. */
export function isOfSite(program: string, parts: string[]): boolean {
  const words = program.toLowerCase().replace(/[®™©]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const mine = (w: string) => parts.includes(w)
  if (parts.some((p) => !GENERIC.has(p) && p === words.join(''))) return true
  return words.some((w) => mine(w) && !GENERIC.has(w)) && words.every((w) => mine(w) || BESIDE.has(w) || /^\d+$/.test(w))
}
