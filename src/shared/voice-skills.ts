/*
 * What helps in one kind of program (docs/plans/VOICE_CONTROL_PLAN.md, section 26). Gemini is told it once in a conversation, together with the screen
 * where such a program is in front for the first time. So it costs no step of its own, and somebody who never opens their mail never pays for it: all that
 * was said is read again at every step. That is why each one is short. They are about a kind of program and never about one of them.
 */

export const APP_KINDS = ['settings', 'mail', 'music'] as const
export type AppKind = (typeof APP_KINDS)[number]

export const SKILLS: Record<AppKind, string> = {
  settings:
    'About settings: the search field at the top finds any setting faster than going through the pages: write one word of what it is called there, in the language of this screen. What is not on a page is often under its last entries, such as “Advanced” or “More”. Many rows have a switch and also open a page of their own.',
  mail:
    'About mail: the newest is at the top of the inbox. A search, a label or another folder hides the rest, so for new, today’s or yesterday’s mail go back to the inbox first. To find one, search for one or two words, such as the sender’s name. In a row the sender comes first, then the subject: a name in the subject is not the sender. A row shows only how a mail begins: open it to know what it says, or to answer it.',
  music:
    'About music: search for the title and the artist together, and play what fits from the results. “Play” or “Pause” in the bar at the bottom belongs to what is on now, and not to what you have found. When they name only an artist or a mood, open it or a playlist of it and press its “Play” or “Shuffle”. What is on now is written in that bar.'
}

/** Which kind a program on the computer is, by what it is called. A page in a browser is one by its title. Only a phone knows it from Android itself. */
const PROGRAMS: [AppKind, RegExp][] = [
  ['settings', /^(windows )?(settings|control panel|systemsettings)$|^הגדרות$/i],
  ['mail', /\b(e-?mail|mail|outlook|gmail|thunderbird|inbox)\b|דואר/i],
  ['music', /\b(music|spotify|itunes|deezer|tidal|soundcloud|foobar2000|musicbee|winamp|aimp)\b|מוזיקה/i]
]
const BROWSER = /chrome|edge$|firefox|opera|brave|vivaldi|^arc$|browser/i

export function kindOf(program: string, title = ''): AppKind | undefined {
  // The document of an editor can be called anything, so its title says nothing.
  const names = BROWSER.test(program) ? [title] : [program]
  return PROGRAMS.find(([, is]) => names.some((n) => is.test(n.trim())))?.[0]
}

export const validKind = (kind: unknown): AppKind | undefined => APP_KINDS.find((k) => k === kind)
