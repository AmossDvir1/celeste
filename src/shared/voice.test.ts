import { describe, expect, it } from 'vitest'
import { fullNames, onTabs, withOwners, chosen, decided, saysYes, describeVoice, findAgain, inCountingOrder, sameScreen, withoutDoubles, asksFirst, matchName, meansStop, namesForModel, talkKeysName, VOICE_LIMITS, VOICE_TEXT, withoutThinking, type VoiceThing, asksByName, freePoint, looksForSomething, voiceKeys, wordsToShow, worthHearing } from './voice'

const things = (...names: (string | [name: string, on: boolean])[]): VoiceThing[] => names.map((n, i) => (typeof n === 'string' ? { id: i + 1, name: n } : { id: i + 1, name: n[0], on: n[1] }))
/** The id that is meant, or why there is none. */
const meant = (wanted: string, list: VoiceThing[]) => { const m = matchName(wanted, list); return m.ok ? m.id : m.reason }

/** The buttons of Celeste's own window, as Windows named them in the test with the owner's voice (24 Dec 2026). The chat's name is made up. */
const CELESTE = things(
  'Minimize', 'Maximize', 'Close', 'Develop', 'Workflows', 'Compact view (Ctrl+Shift+M)', 'Hide sidebar (Ctrl+B)', 'Search (Ctrl+K)', 'New session', 'Fixing the login page Dec 16', 'Show more',
  'Choose a project folder', 'Message', 'Add to the message', 'Approval: Auto-approve', 'Thinking effort and tools', 'Send message', 'Explain how this project is organized', 'Find and fix the failing tests'
)

describe('an answer to a question', () => {
  it.each(['Yes.', 'yes please', 'Yeah, go ahead!', 'OK', 'okay do it', 'Sure, press it.', 'I allow it', 'accept', 'Approve that.', 'uh, yes', 'כן', 'כן, בבקשה.', 'מאשר', 'בטח, קדימה'])('“%s” is a yes', (said) => expect(saysYes(said)).toBe(true))
  it.each(['No.', 'no thanks', 'Nope', "Don't", 'Don’t do it!', 'do not do that', 'not now, please', 'cancel that', 'deny', 'I don’t allow it', 'reject it', 'absolutely not', 'לא', 'לא, תודה', 'אל תעשה את זה', 'אני לא מאשר'])('“%s” is a no', (said) => expect(saysYes(said)).toBe(false))
  it.each(['', 'yes but only the first one', 'is that yes or no', 'okay now open the settings', 'send it to Dana', 'no idea what that is', 'should I press Send? Yes or no', 'yesterday', 'please', 'כן אבל רק הראשון'])('“%s” is neither', (said) => expect(saysYes(said)).toBeNull())

  it('is what the person was heard to say, and Gemini only helps where that is not plain', () => {
    expect(decided('Yes.', 'yes')).toBe(true)
    expect(decided('No.', 'yes')).toBe(false)
    expect(decided('Yes.', 'no')).toBe(false)
    expect(decided('Yes.')).toBe(true)
    expect(decided('Da, konechno', 'yes')).toBe(true)
    expect(decided('What does it say?')).toBeNull()
    expect(decided('What does it say?', 'I am not sure')).toBeNull()
    // Nobody was heard.
    expect(decided('', 'yes')).toBeNull()
  })

  it('can be the name of the button', () => {
    expect(decided('Send it, please.', undefined, 'Send')).toBe(true)
    expect(decided('Send', undefined, 'Send')).toBe(true)
    expect(decided('Do not send it', undefined, 'Send')).toBeNull()
    expect(decided('Open help', undefined, 'Send')).toBeNull()
    expect(decided('that', undefined, '')).toBeNull()
  })

  it('is one of the options by its name, its place, or their own words', () => {
    const options = ['Canary only', 'All hosts', 'Hosts in Europe']
    expect(chosen('all hosts.', options)).toBe('All hosts')
    expect(chosen('I would say canary only', options)).toBe('Canary only')
    expect(chosen('the second one', options)).toBe('All hosts')
    expect(chosen('number 3', options)).toBe('Hosts in Europe')
    expect(chosen('the last one please', options)).toBe('Hosts in Europe')
    expect(chosen('number 9', options)).toBe('number 9')
    expect(chosen(' Only the test machine ', options)).toBe('Only the test machine')
    expect(chosen('canary only and hosts in Europe', options, true)).toEqual(['Canary only', 'Hosts in Europe'])
    // Two at once, where only one can be chosen, is for the assistant to read.
    expect(chosen('canary only and hosts in Europe', options)).toBe('canary only and hosts in Europe')
    expect(chosen('none of them', options, true)).toEqual(['none of them'])
  })
})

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
    expect(VOICE_TEXT.say('press', 'Control+Shift+Space')).toBe('Hold Ctrl+Shift+Space and talk, or write')
    expect(VOICE_TEXT.say('press', null)).toBe('Press the microphone and talk, or write')
    expect(VOICE_TEXT.say('free', null)).toBe('Just say it, or write it here')
  })
  it('says before Start what goes to Google, and does not speak of a microphone when they only write', () => {
    for (const how of ['free', 'press', 'write'] as const) {
      const [quick, job] = [VOICE_TEXT.quickConsent(null, how), VOICE_TEXT.jobConsent('Anthropic', true, how)]
      expect(quick).toContain('names of everything that can be clicked')
      expect(quick).toContain('No picture is sent')
      expect(job).toContain('Anthropic gets pictures of your main screen')
      for (const text of [quick, job]) {
        expect(text.includes('Whenever somebody speaks near the microphone')).toBe(how === 'free')
        expect(text.includes('What you say while you hold the key goes to Google')).toBe(how === 'press')
        expect(text).toContain('Ctrl+Alt+Esc stops it at once.')
      }
      expect(job.includes('Google')).toBe(how !== 'write')
    }
  })
  it('its voice is worth hearing only when it says more than “Done”', () => {
    expect(['', 'Do', 'Done', 'All do', 'All done.', 'Fin', 'OK'].filter(worthHearing)).toEqual([])
    expect(['Done, the second one', 'All three are', 'It is on.', 'Finished with nine of them'].filter(worthHearing)).toHaveLength(4)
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

describe('“stop”', () => {
  it('is known in the ways that people say it, in English and in Hebrew', () => {
    for (const words of ['stop', 'Stop!', 'STOP IT', 'please stop', 'Okay, stop.', 'stop, stop, stop', 'stop that right now', 'never mind', 'Nevermind…', 'That’s enough', 'עצור', 'תפסיק עם זה!', 'לא, עצרי', 'די די'])
      expect(meansStop(words), words).toBe(true)
  })
  it('is not taken out of a sentence that asks for something, nor the name of a button', () => {
    for (const words of ['', 'stop the music', 'don’t stop', 'cancel', 'go to the bus stop', 'stop at the third one', 'find the word stop', 'unstoppable', 'תפסיק את השיר', 'דיסק'])
      expect(meansStop(words), words).toBe(false)
  })
})

describe('a list that is read again', () => {
  const list = (...names: string[]) => names.map((name, i) => ({ id: i + 1, name }))
  it('finds the same thing by its name, and by its place among those with that name', () => {
    const before = list('Back', 'More', 'Help', 'More')
    expect(findAgain(before[3] as (typeof before)[0], before, list('New', 'Back', 'More', 'more'))?.id).toBe(4)
    expect(findAgain(before[0] as (typeof before)[0], before, list('Help', 'Back'))?.id).toBe(2)
  })
  it('does not guess when there are fewer or more of them now', () => {
    const before = list('More', 'More')
    expect(findAgain(before[1] as (typeof before)[0], before, list('More'))).toBeUndefined()
    expect(findAgain(before[1] as (typeof before)[0], before, list('More', 'More', 'More'))).toBeUndefined()
    expect(findAgain(before[1] as (typeof before)[0], before, [])).toBeUndefined()
  })
  it('is the same screen only with the same names in the same order, and every switch as it was', () => {
    expect(sameScreen(list('A', 'B'), list('A', 'B'))).toBe(true)
    expect(sameScreen(list('A', 'B'), list('B', 'A'))).toBe(false)
    expect(sameScreen(list('A'), list('A', 'B'))).toBe(false)
    expect(sameScreen([{ id: 1, name: 'Wi-Fi', on: true }], [{ id: 1, name: 'Wi-Fi', on: false }])).toBe(false)
  })
})

describe('things that share a name', () => {
  const box = (name: string, x: number, y: number, width: number, height: number) => ({ name, bounds: { x, y, width, height } })
  it('are one thing when one is inside the other: the inner one stays', () => {
    const inner = box('Report', 20, 10, 50, 10)
    expect(withoutDoubles([box('Report', 0, 0, 200, 30), inner, box('Report', 0, 40, 200, 30)])).toEqual([inner, box('Report', 0, 40, 200, 30)])
    expect(withoutDoubles([box('Row', 0, 0, 200, 30), box('Open', 20, 10, 50, 10)])).toHaveLength(2)
    const same = [box('Tab', 0, 0, 9, 9), box('Tab', 0, 0, 9, 9)]
    expect(withoutDoubles(same)).toEqual([same[1]])
  })
  it('are counted from top to bottom, then from left to right, and nothing else changes its place', () => {
    const at = (name: string, x: number, y: number) => ({ name, x, y })
    expect(inCountingOrder([at('More', 9, 9), at('Help', 0, 99), at('more', 5, 1), at('More', 1, 9)])).toEqual([at('more', 5, 1), at('Help', 0, 99), at('More', 1, 9), at('More', 9, 9)])
  })
})

describe('reaching something without naming a button', () => {
  it('a row is clicked beside the buttons that are in it', () => {
    const row = { x: 0, y: 0, width: 600, height: 40 }
    expect(freePoint(row, [row])).toEqual({ x: 300, y: 20 })
    expect(freePoint(row, [row, { x: 270, y: 5, width: 60, height: 30 }])).toEqual({ x: 240, y: 20 })
    expect(freePoint(row, [row, { x: 100, y: 0, width: 400, height: 40 }])).toEqual({ x: 60, y: 20 })
    // Full of buttons: the middle is as good as any.
    expect(freePoint(row, [row, { x: 0, y: 0, width: 590, height: 40 }, { x: 560, y: 0, width: 40, height: 40 }])).toEqual({ x: 300, y: 20 })
    // Something large behind it, or a row above, is not in it.
    expect(freePoint(row, [row, { x: -50, y: -50, width: 900, height: 900 }, { x: 0, y: -40, width: 600, height: 40 }])).toEqual({ x: 300, y: 20 })
  })
  const list: VoiceThing[] = [{ id: 1, name: 'Search', field: true }, { id: 2, name: 'Summer tour' }, { id: 3, name: 'Double-click speed' }]
  it('a text field is named as one, and found with or without that', () => {
    expect(namesForModel(list)).toEqual(['Search (text field)', 'Summer tour', 'Double-click speed'])
    expect(matchName('search (text field)', list)).toMatchObject({ ok: true, id: 1 })
    expect(matchName('Search', list)).toMatchObject({ ok: true, id: 1 })
  })
  it('a name can say how it is clicked, unless a thing is really called that', () => {
    expect(matchName('double-click Summer tour', list)).toEqual({ ok: true, id: 2, name: 'Summer tour', press: true, how: 'double' })
    expect(matchName('Right click on summer tour', list)).toMatchObject({ id: 2, how: 'right' })
    expect(matchName('Double-click speed', list)).toEqual({ ok: true, id: 3, name: 'Double-click speed', press: true })
    expect(matchName('double-click Winter tour', list)).toEqual({ ok: false, reason: 'missing' })
    expect(matchName('double-click More', [{ id: 1, name: 'More' }, { id: 2, name: 'More' }])).toEqual({ ok: false, reason: 'several', count: 2 })
  })
  it('knows when the person asked for a thing by its name', () => {
    for (const asked of ['More', 'press more', 'open display and click on More, please', 'tap the more']) expect(asksByName(asked, 'More')).toBe(true)
    expect(asksByName('', 'Play')).toBe(true)
    // Where each belongs to something, a word more may say which one.
    for (const asked of ['Close tab', 'click on the Close tab button, please']) expect(asksByName(asked, 'Close tab', true)).toBe(true)
    for (const asked of ['click Close tab of Cherries', 'close tab Cherries', 'click the Close tab for mail', 'shut the last one']) expect(asksByName(asked, 'Close tab', true)).toBe(false)
    for (const asked of ['play a song by miles davis', 'show me more sessions']) expect(asksByName(asked, asked.startsWith('play') ? 'Play' : 'More')).toBe(false)
  })
  it('shows what the model says, but not a plain “Done”, nor its thinking', () => {
    for (const said of ['', ' Done. ', 'done', 'Okay.', '<ctrl94>so now<ctrl95> Done.']) expect(wordsToShow(said)).toBeUndefined()
    expect(wordsToShow('Done, “Blue Train”\n is on.')).toBe('Done, “Blue Train” is on.')
    expect(wordsToShow('x'.repeat(400))).toHaveLength(221)
  })
  it('Enter in a search field needs no question, and in any other field it does', () => {
    for (const f of ['Search', 'What do you want to play?', 'Address and search bar', 'Find in page']) expect(looksForSomething(f)).toBe(true)
    for (const f of ['Message Dana', 'Text field', 'Name', 'Search or send a message', 'Comment']) expect(looksForSomething(f)).toBe(false)
  })
  it('keys that only move around need no question, and keys that leave the window are not there', () => {
    expect(voiceKeys('Esc')).toEqual({ ok: true, keys: 'escape', name: 'Escape', asks: false })
    expect(voiceKeys('ctrl+S')).toEqual({ ok: true, keys: 'ctrl+s', name: 'Ctrl+S', asks: true })
    for (const keys of ['enter', 'delete', 'space', 'alt+f4', 'ctrl+enter']) expect(voiceKeys(keys)).toMatchObject({ ok: true, asks: true })
    for (const keys of ['win+r', 'alt+tab', 'ctrl+escape', 'alt+space', 'nonsense', '']) expect(voiceKeys(keys)).toEqual({ ok: false })
  })
})

it('describes every state of the bar in words', () => {
  expect(describeVoice({ kind: 'ready' })).toEqual({ heard: '', line: '' })
  expect(describeVoice({ kind: 'working', heard: 'x', done: [] })).toEqual({ heard: 'x', line: 'Working…' })
  expect(describeVoice({ kind: 'working', heard: 'x', done: ['A', 'B'] }).line).toBe('A → B …')
  expect(describeVoice({ kind: 'done', heard: 'x', done: ['A', 'B'] })).toEqual({ heard: 'x', line: 'Done: A → B' })
  expect(describeVoice({ kind: 'asking', heard: 'x', label: 'Send' })).toEqual({ heard: 'x', line: 'Press “Send”?' })
  expect(describeVoice({ kind: 'note', text: 'No.', done: ['A'] })).toEqual({ heard: 'So far: A', line: 'No.' })
  expect(describeVoice({ kind: 'done', heard: 'x', done: ['A'], said: 'It is on.' })).toEqual({ heard: 'A', line: 'It is on.' })
  expect(describeVoice({ kind: 'asking', heard: 'x', label: 'Message', question: 'Write it?' })).toEqual({ heard: 'x', line: 'Write it?' })
  expect(describeVoice({ kind: 'problem', text: 'No.' })).toEqual({ heard: '', line: 'No.' })
})

describe('what a button belongs to', () => {
  const at = (x: number, y: number, width = 16, height = 16) => ({ x, y, width, height })
  /** Three tabs with a button on each, as Edge gives them, and the page below. */
  const parts = [
    ...['Apples', 'Berries', 'Cherries'].flatMap((name, i) => [
      { role: 'tab', name, bounds: at(240 + i * 239, 0, 256, 41), tab: i === 0 },
      { role: 'button', name: 'Close tab', bounds: at(464 + i * 239, 12) }
    ]),
    { role: 'button', name: 'New Tab', bounds: at(980, 8) },
    { role: 'list item', name: 'Offer 1', bounds: at(0, 100, 900, 40) },
    { role: 'button', name: 'Delete', bounds: at(800, 110) },
    { role: 'button', name: 'Rename', bounds: at(700, 110) },
    { role: 'list item', name: 'Offer 2', bounds: at(0, 140, 900, 40) },
    { role: 'button', name: 'Delete', bounds: at(800, 150) }
  ]
  const list = withOwners(parts, parts).map((t, i) => ({ ...t, id: i + 1 }))
  const id = (name: string, nth = 0) => list.filter((t) => t.name === name)[nth]?.id

  it('is said of everything on a tab, and in rows only where names are not enough', () => {
    expect(namesForModel(list)).toEqual([
      'Apples (tab, open now)', 'Close tab (of “Apples”)', 'Berries (tab)', 'Close tab (of “Berries”)', 'Cherries (tab)', 'Close tab (of “Cherries”)',
      'New Tab', 'Offer 1', 'Delete (of “Offer 1”)', 'Rename', 'Offer 2', 'Delete (of “Offer 2”)'
    ])
    // Nothing to say, so nothing is touched.
    expect(withOwners(parts.slice(6, 7), parts.slice(6, 7))[0]).toBe(parts[6])
  })

  it('finds the right one, however the marks are written, and never picks one itself', () => {
    for (const said of ['Close tab (of “Cherries”)', 'close tab (of "Cherries")', 'Close tab of Cherries', 'Close tab #3']) expect(meant(said, list)).toBe(id('Close tab', 2))
    expect(meant('Close tab', list)).toBe('several')
    expect(meant('Close tab (of “Plums”)', list)).toBe('missing')
    expect(meant('Cherries (tab)', list)).toBe(id('Cherries'))
    expect(meant('Apples (tab, open now)', list)).toBe(id('Apples'))
    expect(fullNames('Close tab', list)).toBe('“Close tab (of “Apples”)”, “Close tab (of “Berries”)”, “Close tab (of “Cherries”)”')
  })

  it('two tabs with one name have numbers too', () => {
    const two = [{ id: 1, name: 'Close tab', of: 'New tab' }, { id: 2, name: 'Close tab', of: 'New tab' }, { id: 3, name: 'Close tab', of: 'Mail' }]
    expect(namesForModel(two)).toEqual(['Close tab #1 (of “New tab”)', 'Close tab #2 (of “New tab”)', 'Close tab (of “Mail”)'])
    expect(meant('Close tab #2 (of “New tab”)', two)).toBe(2)
  })

  it('is the same one later, also when a tab before it was closed, and never its neighbour', () => {
    const cherries = list.find((t) => t.of === 'Cherries') as (typeof list)[number]
    const without = (gone: string) => list.filter((t) => t.name !== gone && t.of !== gone)
    expect(findAgain(cherries, list, without('Apples'))).toMatchObject({ of: 'Cherries' })
    expect(findAgain(cherries, list, without('Cherries'))).toBeUndefined()
  })

  it('knows the buttons on the tabs, and that another tab is open now', () => {
    expect(onTabs(list).map((t) => t.of)).toEqual(['Apples', 'Berries', 'Cherries'])
    expect(onTabs(list.filter((t) => t.tab !== false))).toEqual([])
    expect(sameScreen(list, list.map((t) => (t.tab === undefined ? t : { ...t, tab: !t.tab })))).toBe(false)
  })
})

describe('a row of a phone, which says more than its name', () => {
  const rows: VoiceThing[] = [
    { id: 1, name: 'Display', more: 'Dark theme, font size' },
    { id: 2, name: 'Bluetooth', more: 'Not connected', on: false },
    { id: 3, name: 'Dana', more: 'See you at eight' },
    { id: 4, name: 'Dana', more: 'Can you send me the list?' }
  ]
  it('comes with the rest in brackets', () => {
    expect(namesForModel(rows)).toEqual(['Display (Dark theme, font size)', 'Bluetooth (switch, off; Not connected)', 'Dana #1 (See you at eight)', 'Dana #2 (Can you send me the list?)'])
  })
  it('is found by its name, with or without that, and never by the rest alone', () => {
    expect(['Display', 'Display (Dark theme, font size)', 'display (dark theme)', 'turn on Bluetooth', 'Dana #2', 'Dana #2 (Can you send me the list?)', 'Dark theme', 'Dana'].map((w) => meant(w, rows))).toEqual([1, 1, 1, 2, 4, 4, 'missing', 'several'])
  })
})
