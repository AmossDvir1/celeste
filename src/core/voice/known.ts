/*
 * What the person has told an assistant about themself and that stays true, such as which contact they mean by "me" (docs/plans/VOICE_CONTROL_PLAN.md,
 * section 23). It is kept on this computer, told only to the assistant that does their big tasks, and shown on the Voice screen, where it can be removed.
 */

export interface Known {
  what: string
  is: string
}

export const MOST_KNOWN = 12
const LONGEST = { what: 30, is: 120 }
/** What is never kept, whatever they said. */
const SECRET = /pass ?(word|code|phrase)|\bpins?\b|\bcvv\b|\bcvc\b|secret|token|\bkeys?\b|\b(card|account|id) number|credit|סיסמ|קוד|סוד/i

const tidy = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '')
/** Only letters and digits, so “050-123 45 67” is what they said, however it was written down. */
const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** A saved list, or one from the window: whatever is not right in it is left out. */
export function knownList(raw: unknown): Known[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((k: { what?: unknown; is?: unknown } | null) => ({ what: tidy(k?.what), is: tidy(k?.is) }))
    .filter((k) => k.what && k.is && k.what.length <= LONGEST.what && k.is.length <= LONGEST.is)
    .slice(-MOST_KNOWN)
}

/**
 * Whether an assistant may keep this. It has to stand in the person's own words (`said`): what a page, a file or a program says about them is never kept,
 * because the next message would go to whoever wrote it there. Gives why not, or null.
 */
export function whyNotKept(k: Known, said: string[]): string | null {
  const [what, is] = [tidy(k.what), tidy(k.is)]
  if (!what || !is || what.length > LONGEST.what || is.length > LONGEST.is) return 'It is too long, or empty.'
  if (SECRET.test(what) || SECRET.test(is) || is.replace(/\D/g, '').length > 12) return 'Secrets and long numbers are never kept.'
  const value = bare(is)
  return value.length > 1 && said.some((s) => bare(s).includes(value)) ? null : 'They did not say it in those words themselves.'
}

/** The list with this one in it, in place of what it said before. */
export const withKnown = (list: Known[], k: Known): Known[] => [...list.filter((x) => !same(x.what, tidy(k.what))), { what: tidy(k.what), is: tidy(k.is) }].slice(-MOST_KNOWN)

/** For an assistant, or ''. */
export const knownLine = (list: Known[]): string =>
  list.length ? `They told you this about themself before, so do not ask for it again: ${list.map((k) => `“${k.what}” is “${k.is}”`).join('; ')}.` : ''
