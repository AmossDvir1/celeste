import { describe, expect, it } from 'vitest'
import { asksFirst, matchName, namesForModel, talkKeysName, VOICE_LIMITS, VOICE_TEXT, withoutThinking, type VoiceThing } from './voice'

const things = (...names: (string | [name: string, on: boolean])[]): VoiceThing[] => names.map((n, i) => (typeof n === 'string' ? { id: i + 1, name: n } : { id: i + 1, name: n[0], on: n[1] }))
/** The id that is meant, or why there is none. */
const meant = (wanted: string, list: VoiceThing[]) => { const m = matchName(wanted, list); return m.ok ? m.id : m.reason }

/** The buttons of Celeste's own window, as Windows named them in the test with the owner's voice (24 Dec 2026). The chat's name is made up. */
const CELESTE = things(
  'Minimize', 'Maximize', 'Close', 'Develop', 'Workflows', 'Compact view (Ctrl+Shift+M)', 'Hide sidebar (Ctrl+B)', 'Search (Ctrl+K)', 'New session', 'Fixing the login page Dec 16', 'Show more',
  'Choose a project folder', 'Message', 'Add to the message', 'Approval: Auto-approve', 'Thinking effort and tools', 'Send message', 'Explain how this project is organized', 'Find and fix the failing tests'
)

describe('the names Gemini is told', () => {
  it('are the names on the screen, in their order', () => {
    expect(namesForModel(CELESTE)).toEqual(CELESTE.map((t) => t.name))
  })
  it('leave out what has no name, such as a password field', () => {
    expect(namesForModel(things('Open', '', '  ', '\u200e', 'Save'))).toEqual(['Open', 'Save'])
  })
  it('number the ones that share a name, also when it is written a little differently', () => {
    expect(namesForModel(things('More', 'Open', 'more…', 'More'))).toEqual(['More #1', 'Open', 'more… #2', 'More #3'])
  })
  it('never give a number that is part of another button’s real name', () => {
    const list = things('More', 'More #1', 'More')
    expect(namesForModel(list)).toEqual(['More #2', 'More #1', 'More #3'])
    expect(['More #1', 'More #2', 'More #3'].map((n) => meant(n, list))).toEqual([2, 1, 3])
  })
  it('say whether a switch is on, but only when that is known', () => {
    expect(namesForModel(things(['Bluetooth', false], ['Mute', true], 'Louder'))).toEqual(['Bluetooth (switch, off)', 'Mute (switch, on)', 'Louder'])
  })
  it('stay on one line each, so a name cannot pass for two buttons', () => {
    expect(namesForModel(things('Open\nPay now', 'A \t  B'))).toEqual(['Open Pay now', 'A B'])
  })
})

describe('which thing a name means', () => {
  it('finds every name of a real window again, and nothing else', () => {
    for (const [i, name] of namesForModel(CELESTE).entries()) expect(matchName(name, CELESTE)).toEqual({ ok: true, id: i + 1, name: CELESTE[i]?.name, press: true })
    for (const n of ['Send', 'Search', 'Session', 'Minimise', 'Home', '', '  ', '…']) expect(meant(n, CELESTE), n).toBe('missing')
  })
  it('does not mind capitals, repeated spaces, “…”, “&” and marks nobody can see', () => {
    const list = things('Save  &As…', '\u200fהגדרות\u200f', 'Cafe\u0301')
    expect(meant('save as', list)).toBe(1)
    expect(meant('SAVE AS...', list)).toBe(1)
    expect(meant('הגדרות', list)).toBe(2)
    expect(meant('Café', list)).toBe(3)
  })
  it('finds a button that is called only “…”, and does not take an empty name for it', () => {
    const list = things('…', 'Open')
    expect([meant('...', list), meant('', list)]).toEqual([1, 'missing'])
  })
  it('refuses the bare name of several, and says how many there are', () => {
    const list = things('More', 'Open', 'More', ['Wi-Fi', true], ['Wi-Fi', false])
    expect(matchName('More', list)).toEqual({ ok: false, reason: 'several', count: 2 })
    expect(matchName('turn off Wi-Fi', list)).toEqual({ ok: false, reason: 'several', count: 2 })
    expect(meant('more #2', list)).toBe(3)
    expect(matchName('turn off Wi-Fi #1', list)).toMatchObject({ id: 4, press: true })
  })
  it('gives the name on the screen, not the words of Gemini', () => {
    expect(matchName('delete everything', things('Delete  everything…'))).toMatchObject({ name: 'Delete everything…' })
  })
})

describe('a switch', () => {
  const list = things(['Bluetooth', true], ['Dark mode', false], 'Louder', 'Turn on notifications')
  it.each([
    ['turn off Bluetooth', 1, true],
    ['turn on Bluetooth', 1, false],
    ['Turn On Dark Mode', 2, true],
    ['switch dark mode off', 2, false],
    ['turn off Dark mode (switch, off)', 2, false]
  ])('is set, not pressed: “%s”', (wanted, id, press) => {
    expect(matchName(wanted, list)).toMatchObject({ ok: true, id, press })
  })
  it('is pressed when only its name is given, with or without the state it was shown with', () => {
    expect(matchName('Bluetooth', list)).toMatchObject({ id: 1, press: true })
    expect(matchName('Bluetooth (switch, on)', list)).toMatchObject({ id: 1, press: true })
  })
  it('is pressed when nobody knows whether it is on', () => {
    expect(matchName('turn on Louder', list)).toMatchObject({ id: 3, press: true })
  })
  it('is not mixed up with a button that is really called “Turn on …”', () => {
    expect(matchName('Turn on notifications', list)).toMatchObject({ id: 4, press: true })
  })
})

describe('Gemini’s own thinking inside a name', () => {
  const list = things('Settings', ['Bluetooth', false])
  it('is cut out, in the two ways it came on 24 Dec 2026', () => {
    expect(matchName('turn<ctrl94>thought\n*   Click “Back”, then “Settings”.\n<ctrl95> on Bluetooth', list)).toMatchObject({ id: 2, press: true })
    expect(meant('<ctrl94>thought\n    *   Open network.<ctrl95>Settings', list)).toBe(1)
  })
  it('is cut out more than once', () => {
    expect(withoutThinking('turn<ctrl94>a\nb<ctrl95> on<ctrl94>c<ctrl95> Mute')).toBe('turn on Mute')
  })
  it('makes the name fit nothing when it has no end', () => {
    expect(meant('Settings<ctrl94>thought, and then', list)).toBe('missing')
  })
})

describe('what is asked about first', () => {
  it.each(['Send message', 'Buy now', 'Delete #2', 'Approval: Auto-approve', 'Call mum', 'Subscribe', 'Factory settings', '\u200eSend\u200e'])('asks before “%s”', (name) => {
    expect(asksFirst(name, false)).toBe(true)
  })
  it.each(['New session', 'Search (Ctrl+K)', 'Message', 'Close', 'Callout', 'Recall'])('does not ask before “%s”', (name) => {
    expect(asksFirst(name, false)).toBe(false)
    expect(asksFirst(name, true)).toBe(false)
  })
  it.each(['OK', 'Yes', 'Yes to all', 'Continue'])('asks before “%s” in a dialog only', (name) => {
    expect([asksFirst(name, false), asksFirst(name, true)]).toEqual([false, true])
  })
  it('asks when a very long name begins with such a word', () => {
    expect(asksFirst(`Delete ${'x'.repeat(300)}`, false)).toBe(true)
  })
  it('knows English words only: a gap that the plan names', () => {
    expect(asksFirst('Löschen', false)).toBe(false)
    expect(asksFirst('מחק', false)).toBe(false)
  })
})

describe('what the person reads', () => {
  it('names the keys that are used', () => {
    expect(talkKeysName('Control+Shift+Space')).toBe('Ctrl+Shift+Space')
    expect(VOICE_TEXT.ready('Control+Shift+Space')).toBe('Hold Ctrl+Shift+Space and talk')
    expect(VOICE_TEXT.ready(null)).toBe('Use Talk, or write.')
  })
  it('says before Start what goes to Google, and does not speak of a voice when the microphone is off', () => {
    const talking = VOICE_TEXT.consent('Control+Alt+Space', true)
    expect(talking).toContain('While you hold Ctrl+Alt+Space, your voice goes to Google.')
    for (const text of [talking, VOICE_TEXT.consent(null, true), VOICE_TEXT.consent(null, false)]) {
      expect(text).toContain('names of everything that can be clicked')
      expect(text).toContain('No picture is sent')
      expect(text).toContain('do not use it for anything private')
    }
    expect(VOICE_TEXT.consent('Control+Alt+Space', false)).not.toMatch(/voice/)
  })
  it('says what was not done', () => {
    expect(VOICE_TEXT.missing('Printers')).toBe('“Printers” is not on this screen.')
    expect(VOICE_TEXT.several('More', 2)).toBe('Two things are called “More”. Say “the first More”.')
    expect(VOICE_TEXT.several('More', 5)).toMatch(/^5 things/)
    expect(VOICE_TEXT.nothingFits('make me tea')).toBe('Nothing to press for “make me tea”.')
    expect(VOICE_TEXT.nothingFits(' ')).toBe('I did not hear anything.')
    expect(VOICE_TEXT.tooMany).toContain(String(VOICE_LIMITS.maxClicks))
  })
  it('cuts a long name, and keeps it on one line', () => {
    expect(VOICE_TEXT.ask(`Send\n${'x'.repeat(80)}`)).toBe(`Press “Send ${'x'.repeat(35)}…”?`)
  })
})
