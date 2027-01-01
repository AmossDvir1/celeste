import type { PhoneLine } from '@shared/phone-hands'

/*
 * What is written in an app, out of the screens that were read one after another while it scrolled (docs/plans/VOICE_CONTROL_PLAN.md, section 24). Two
 * screens overlap, a row at the edge is cut, and a title or a bar with tabs is on every one of them. In the end each line should be there once.
 */

/** Something that did not move while all else did is no part of the list. */
const SAME_PLACE = 4

const stays = (l: PhoneLine, others: PhoneLine[]) => others.some((o) => o.t === l.t && Math.abs(o.y - l.y) <= SAME_PLACE)
const once = (l: PhoneLine, all: PhoneLine[]) => all.filter((o) => o.t === l.t).length === 1
const upsideDown = (page: PhoneLine[]) => [...page].reverse()
/** A row at the edge of the screen can lack a part of what is in it. */
const alike = (a: string, b: string) => a === b || (a.length > 3 && b.length > 3 && (a.includes(b) || b.includes(a)))

/**
 * The lines from top to bottom. `before` and `after`: the screen of what was read already that comes before the first of these or after the last. Those are
 * only there to know where it goes on, and are not given back.
 */
export function joinPages(pages: PhoneLine[][], before: PhoneLine[] = [], after: PhoneLine[] = []): string[] {
  if (after.length) return joinPages([...pages, after].map(upsideDown).reverse().slice(1), upsideDown(after)).reverse()
  const all = before.length ? [before, ...pages] : pages
  const out: { t: string }[] = []
  let last: { line: PhoneLine; at: { t: string } }[] = []
  for (const page of all) {
    const old = last.map((l) => l.line)
    // Two rows of a list can say the same, and one of them may come to lie where the other was. So a line that is there twice counts as a title only when
    // nothing fits together otherwise: a title that is told again does no harm, and a row that is missing does.
    const stood = (l: PhoneLine) => stays(l, old) && stays(l, page)
    const fits = (fixed: (l: PhoneLine) => boolean) => {
      const moved = last.filter((l) => !fixed(l.line))
      const news = page.filter((l) => !fixed(l))
      // The longest end of the screen before with which this one begins.
      let k = Math.min(moved.length, news.length)
      while (k > 0 && !news.slice(0, k).every((l, i) => alike(l.t, (moved[moved.length - k + i] as (typeof moved)[number]).line.t))) k--
      // A tab at the bottom that is called like the title: neither of them has moved.
      if (news.slice(0, k).every(stood)) k = 0
      return { moved, news, k }
    }
    const some = fits((l) => stood(l) && once(l, old) && once(l, page))
    const all = fits(stood)
    const { moved, news, k } = some.k > all.k || !all.k ? some : all
    const at = new Map<PhoneLine, { t: string }>()
    news.forEach((l, i) => {
      const same = i < k ? (moved[moved.length - k + i] as (typeof moved)[number]).at : undefined
      if (same && l.t.length > same.t.length) same.t = l.t
      const one = same ?? { t: l.t }
      if (!same) out.push(one)
      at.set(l, one)
    })
    last = page.map((line) => ({ line, at: at.get(line) ?? last.find((l) => stays(line, [l.line]))?.at ?? { t: line.t } }))
  }
  return out.slice(before.length).map((l) => l.t)
}
