import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Deed, NamedThing, NamesResult } from '@shared/desktop'
import { VOICE_LIMITS, VOICE_TEXT, type VoiceState, type VoiceStep } from '@shared/voice'
import type { Pressed } from '../desktop/control'
import { VoiceControl, type Hands } from './control'
import type { LiveEvents, LiveLink, Scene, Words } from './live'
import { Past } from './past'

// The real rules, with a program of a few screens and Gemini both stood in for. A test says what Gemini answers, and looks at what was pressed.

/** A screen: its buttons, and the screen each one opens. A switch is `true` or `false`. */
type Screen = Record<string, string | boolean | null>
const SCREENS: Record<string, Screen> = {
  home: { Settings: 'settings', Mail: 'mail', Help: null },
  settings: { Back: 'home', Display: 'display', Bluetooth: false },
  display: { Back: 'settings', 'Dark mode': true, More: null, 'More ': null },
  mail: { Back: 'home', Send: null },
  // Not reached from the others. A field is '…'.
  music: { Home: null, 'What do you want to hear?': '…', Library: null },
  found: { 'What do you want to hear?': '…', 'Blue Train': 'playing', Play: 'playing', 'Kind of Blue': null, 'Play ': null },
  playing: { 'What do you want to hear?': '…', Pause: null }
}

class Program implements Hands {
  screens = structuredClone(SCREENS)
  at = 'home'
  /** How long a screen takes to open. */
  opens = 100
  pressed: string[] = []
  states: VoiceState[] = []
  calls: string[] = []
  ends: string[] = []
  unreadable = false
  admin = false
  /** What the next presses give back instead of pressing. */
  refuses: Pressed[] = []
  onPress: ((name: string) => Promise<Pressed | void>) | null = null
  /** Everything that is not a press. */
  others: string[] = []

  things(): NamedThing[] {
    return Object.entries(this.screens[this.at] as Screen).map(([name, to], i) => ({ id: i + 1, name: name.trim(), x: 10, y: 20 * i, ...(typeof to === 'boolean' ? { on: to } : {}), ...(to === '…' ? { field: true as const } : {}) }))
  }
  /** How often the window was read, and which presses came with a list that was a moment old. */
  reads = 0
  stills: string[] = []
  async names(begins: boolean, light = false): Promise<NamesResult> {
    if (begins) this.calls.push('front')
    if (light) return { ok: true, things: [] }
    this.reads++
    if (this.admin) return { ok: false, closed: false, admin: true }
    return this.unreadable ? { ok: false, closed: false } : { ok: true, things: this.things(), middle: { x: 300, y: 200 } }
  }
  async act(deed: Deed): Promise<Pressed> {
    if (deed.do === 'press') {
      if (deed.how) this.others.push(deed.how)
      if (deed.still) this.stills.push(deed.thing.name)
      return this.press(deed.thing)
    }
    const r = this.refuses.shift()
    if (r) return r
    this.others.push(deed.do === 'write' ? `${deed.thing.name}: ${deed.text}${deed.enter ? ' ↵' : ''}${deed.replace ? ' (replace)' : ''}` : deed.do === 'scroll' ? `${deed.down ? 'down' : 'up'} at ${deed.at.x},${deed.at.y}` : deed.do === 'open' ? `open ${'site' in deed ? deed.site : deed.program}` : `${deed.keys}${(deed.times ?? 1) > 1 ? ` x${deed.times}` : ''}${deed.asks ? ' (asks)' : ''}`)
    if (deed.do === 'write' && deed.enter) setTimeout(() => (this.at = 'found'), this.opens)
    return { ok: true }
  }
  async press(thing: NamedThing): Promise<Pressed> {
    const r = this.refuses.shift() ?? (await this.onPress?.(thing.name))
    if (r) return r
    this.pressed.push(thing.name)
    const screen = this.screens[this.at] as Screen
    const to = screen[thing.name]
    if (typeof to === 'boolean') screen[thing.name] = !to
    else if (to) setTimeout(() => (this.at = to), this.opens)
    return { ok: true }
  }
  show(state: VoiceState): void {
    this.states.push(state)
  }
  field(back: boolean): void {
    this.calls.push(back ? 'field again' : 'field')
  }
  end(why: string): void {
    this.ends.push(why)
  }
  /** There is a microphone, and it listens. */
  hears = false
  talks(): boolean {
    return this.hears
  }
  speaks = false
  aloud(): boolean {
    return this.speaks
  }
  leaves = 0
  leaveField(): void {
    this.leaves++
  }
  noises = 0
  noise(): void {
    this.noises++
  }
  heard = 0
  sound(): void {
    this.heard++
  }
  /** What was passed on, and whether somebody took it. */
  handed: string[] = []
  takes = true
  async hand(text: string): Promise<boolean> {
    this.handed.push(text)
    return this.takes
  }
}

class Line implements LiveLink {
  used = 0
  moved = false
  sent: { how: 'write' | 'answer' | 'ask' | 'talk'; text: string; names: Scene }[] = []
  /** How many pieces of the voice came, and whether it was told that the person has finished. */
  voice: number[] = []
  finished = 0
  forgets = 0
  closed = false
  opened = 0
  constructor(readonly on: LiveEvents) {}
  open(): void {
    this.opened++
  }
  talk(names: Scene, note = ''): void {
    this.sent.push({ how: 'talk', text: note, names })
  }
  sound(piece: Uint8Array): void {
    this.voice.push(piece[0] ?? 0)
  }
  finish(): void {
    this.finished++
  }
  /** What it was asked to say aloud. */
  told: string[] = []
  tell(words: string): void {
    this.told.push(words)
  }
  write(text: string, names: Scene): void {
    this.sent.push({ how: 'write', text, names })
  }
  answer(_id: string, words: Words, names: Scene): void {
    this.sent.push({ how: 'answer', text: words('SCREEN'), names })
  }
  ask(words: Words, names: Scene): void {
    this.sent.push({ how: 'ask', text: words('SCREEN'), names })
  }
  forget(): void {
    this.forgets++
  }
  close(): void {
    this.closed = true
  }
  /** Gemini names buttons. */
  press(...buttons: string[]): void {
    this.does(...buttons.map((name) => ({ do: 'press' as const, name })))
  }
  does(...steps: VoiceStep[]): void {
    this.on.onSteps({ id: `c${this.sent.length}`, steps })
  }
  last = () => this.sent.at(-1)
}

let program: Program
let line: Line
let control: VoiceControl

const after = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const state = () => program.states.at(-1)
/** The person writes, and Gemini has been given it. */
async function write(text: string) {
  control.write(text)
  await after(0)
}

beforeEach(async () => {
  vi.useFakeTimers()
  program = new Program()
  control = new VoiceControl(program, (on) => (line = new Line(on)))
  control.start()
  await after(3_000)
})
afterEach(() => {
  control.ended('')
  vi.useRealTimers()
})

describe('starting', () => {
  it('leaves the field alone when there is a wish already, until that is done', async () => {
    program = new Program()
    control = new VoiceControl(program, (on) => (line = new Line(on)))
    control.start()
    control.write('open mail')
    await after(3_000)
    expect(program.calls).toEqual(['front', 'front'])
    line.press('Mail')
    await after(1_000)
    expect(program.pressed).toEqual(['Mail'])
    line.on.onDone('')
    expect(program.calls.at(-1)).toBe('field again')
  })

  it('opens the line, brings the window to the front, and only then puts the cursor in the field', () => {
    expect(line.opened).toBe(1)
    expect(program.calls).toEqual(['front', 'field'])
    expect(line.sent).toEqual([]) // nothing of the screen goes out before something is asked for
  })

  it('waits until the list of names has stopped growing before the first request goes out', async () => {
    const slow = new Program()
    const all = slow.screens['home'] as Screen
    slow.screens['home'] = {}
    const other = new VoiceControl(slow, (on) => (line = new Line(on)))
    other.start()
    other.write('open help')
    setTimeout(() => (slow.screens['home'] = all), 1_200)
    await after(1_000)
    expect(line.sent).toEqual([])
    await after(3_000)
    expect(line.sent).toEqual([{ how: 'write', text: 'open help', names: ['Settings', 'Mail', 'Help'] }])
    other.ended('')
  })
})

describe('one sentence', () => {
  it('presses every button on the way, each as soon as it is there, and says so', async () => {
    await write('  turn off   dark mode ')
    expect(line.last()).toEqual({ how: 'write', text: 'turn off dark mode', names: ['Settings', 'Mail', 'Help'] })
    line.press('Settings', 'Display', 'turn off Dark mode')
    await after(2_000)
    expect(program.pressed).toEqual(['Settings', 'Display', 'Dark mode'])
    expect(state()).toEqual({ kind: 'working', heard: 'turn off dark mode', done: ['Settings', 'Display', 'Dark mode (off)'] })
    expect(line.last()?.text).toBe('Clicked: Settings, Display, Dark mode (now off).\nSCREEN\nIf part of the request is left, go on now with all the steps that are left. If not, say “Done”.')
    line.on.onDone('Done.')
    expect(state()).toEqual({ kind: 'done', heard: 'turn off dark mode', done: ['Settings', 'Display', 'Dark mode (off)'] })
  })

  it('the first press takes the list that Gemini was asked with, and does not read the window again', async () => {
    await write('open help')
    const { reads } = program
    line.press('Help')
    await after(1)
    expect([program.pressed, program.stills, program.reads - reads]).toEqual([['Help'], ['Help'], 1]) // the one is what came of it
    // Two in one go: the second is only known after the first.
    await write('open mail')
    line.press('Settings', 'Display')
    await after(1_000)
    expect([program.pressed.slice(1), program.stills]).toEqual([['Settings', 'Display'], ['Help', 'Settings']])
  })

  it('looks again when the thing is not where it was, and nothing is said about that', async () => {
    await write('open help')
    program.refuses = [{ ok: false, why: 'stale', text: 'gone' }]
    line.press('Help')
    await after(1_000)
    expect([program.pressed, program.stills]).toEqual([['Help'], ['Help']])
    expect(state()).toMatchObject({ kind: 'working', done: ['Help'] })
  })

  it('a switch is looked at again: they may have turned it themself meanwhile', async () => {
    program.at = 'display'
    await write('turn off dark mode')
    program.screens.display = { ...program.screens.display, 'Dark mode': false }
    line.press('turn off Dark mode')
    await after(1_000)
    expect(program.pressed).toEqual([])
    expect(state()).toMatchObject({ done: ['Dark mode (off already)'] })
  })

  it('brings the window to the front for each new sentence', async () => {
    await write('open help')
    await write('open mail')
    expect(program.calls).toEqual(['front', 'field', 'front', 'front'])
  })

  it('puts the cursor back in the field when it is over, so the next sentence does not land in the program', async () => {
    await write('open help')
    line.press('Help')
    await after(2_000)
    expect(program.calls).toEqual(['front', 'field', 'front'])
    line.on.onDone('')
    expect(program.calls).toEqual(['front', 'field', 'front', 'field again'])
  })

  it('leaves a switch alone that is so already', async () => {
    program.at = 'display'
    await write('turn on dark mode')
    line.press('turn on Dark mode')
    await after(0)
    expect(program.pressed).toEqual([])
    expect(line.last()?.text).toContain('not “Dark mode”, which is on already')
    line.on.onDone('')
    expect(state()).toMatchObject({ kind: 'done', done: ['Dark mode (on already)'] })
  })

  it('presses Back twice on two screens, not twice on the first', async () => {
    program.at = 'display'
    program.opens = 700 // slower than the wait after an ordinary press
    await write('go back twice')
    line.press('Back', 'Back')
    await after(4_000)
    expect(program.pressed).toEqual(['Back', 'Back'])
    expect(program.at).toBe('home')
  })

  it('cuts Gemini’s thinking out of a name', async () => {
    await write('open help')
    line.press('He<ctrl94>thought\nthe help button<ctrl95>lp')
    await after(0)
    expect(program.pressed).toEqual(['Help'])
  })

  it('says it when there is nothing to press', async () => {
    await write('make me tea')
    line.on.onSpeaks()
    line.on.onDone('')
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.nothingFits('make me tea'), done: [] })
  })

  it('does nothing for an empty sentence, and cuts one that is too long', async () => {
    await write('   ')
    expect(line.sent).toEqual([])
    await write('x'.repeat(900))
    expect(line.last()?.text).toHaveLength(VOICE_LIMITS.maxWritten)
  })

  it('waits for a window that shows nothing yet, and says it when it stays empty', async () => {
    program.screens['home'] = {}
    await write('open help')
    expect(line.sent).toEqual([])
    await after(VOICE_LIMITS.appearMs + 100)
    expect(line.sent).toEqual([])
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.unreadable, done: [] })
  })
})

describe('a name that is not there', () => {
  it('is looked for for two seconds after a press, then Gemini is told, with the names that are there now', async () => {
    await write('open the printers')
    line.press('Settings', 'Printers')
    await after(1_900)
    expect(line.sent).toHaveLength(1)
    await after(400)
    expect(program.pressed).toEqual(['Settings'])
    expect(line.last()).toMatchObject({ how: 'answer', names: ['Back', 'Display', 'Bluetooth (switch, off)'] })
    expect(line.last()?.text).toMatch(/^Clicked: Settings\. There is no button “Printers” on this screen\.\nSCREEN\nThe person asked: “open the printers”\. If part/)
  })

  it('is not waited for when nothing was pressed', async () => {
    await write('open the printers')
    line.press('Printers')
    await after(0)
    expect(line.sent).toHaveLength(2)
  })

  it('makes it ask again: the first time as soon as Gemini gives up, later when it has finished talking', async () => {
    await write('open the display settings')
    line.press('Display')
    await after(0)
    line.on.onSpeaks()
    await after(0)
    expect(line.last()).toMatchObject({ how: 'ask', names: ['Settings', 'Mail', 'Help'] })
    expect(line.last()?.text).toMatch(/^Not finished\. The person asked: “open the display settings”\. The last step did not work\.\nSCREEN\nGo on now/)
    line.press('Displays')
    await after(0)
    const before = line.sent.length
    line.on.onSpeaks()
    await after(0)
    expect(line.sent).toHaveLength(before)
    line.on.onDone('')
    await after(0)
    expect(line.last()?.how).toBe('ask')
    line.press('Settings', 'Display')
    await after(2_000)
    line.on.onDone('')
    expect(state()).toMatchObject({ kind: 'done', done: ['Settings', 'Display'] })
  })

  it('is given up after two times, and the person reads which name it was', async () => {
    await write('open the printers')
    for (let i = 0; i < 3; i++) {
      line.press('Printers')
      await after(0)
      line.on.onDone('')
      await after(0)
    }
    expect(line.sent.filter((s) => s.how === 'ask')).toHaveLength(2)
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.missing('Printers'), done: [] })
    expect(program.pressed).toEqual([])
  })

  it('is never guessed at when two things have it', async () => {
    program.at = 'display'
    await write('press more')
    line.press('More')
    await after(0)
    expect(program.pressed).toEqual([])
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.several('More', 2), done: [] })
    expect(line.forgets).toBe(1)
  })
})

it('checks once whether it went back far enough', async () => {
  program.at = 'display'
  await write('go all the way back')
  line.press('Back')
  await after(1_000)
  line.on.onDone('')
  await after(0)
  expect(line.last()).toMatchObject({ how: 'ask', names: ['Back', 'Display', 'Bluetooth (switch, off)'] })
  expect(line.last()?.text).toMatch(/^One check\. The person asked: “go all the way back”\. \nSCREEN\nIs this the screen/)
  line.on.onDone('')
  expect(state()).toMatchObject({ kind: 'done', done: ['Back'] })
})

it('stops after twenty steps for one sentence, over all of Gemini’s answers', async () => {
  await write('press help many times')
  line.press(...Array<string>(12).fill('Help'))
  await after(20_000)
  line.press(...Array<string>(12).fill('Help'))
  await after(20_000)
  expect(program.pressed).toHaveLength(VOICE_LIMITS.maxClicks)
  expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.tooMany })
})

describe('something the person wants, and names no button for', () => {
  const FIELD = 'What do you want to hear?'
  beforeEach(() => {
    program.at = 'music'
  })

  it('is searched for, opened and started, and Gemini sees every new screen', async () => {
    await write('play something by john coltrane')
    expect(line.last()?.names).toEqual(['Home', `${FIELD} (text field)`, 'Library'])
    line.does({ do: 'write', field: `${FIELD} (text field)`, text: 'John  Coltrane', enter: true, replace: false })
    await after(3_000)
    expect(program.others).toEqual([`${FIELD}: John Coltrane ↵`])
    expect(line.last()?.text).toMatch(new RegExp(`^Wrote “John Coltrane” in “${FIELD.replace('?', '\\?')}” and pressed Enter\\.\\nSCREEN\\n`))
    expect(line.last()?.names).toEqual([`${FIELD} (text field)`, 'Blue Train', 'Play #1', 'Kind of Blue', 'Play #2'])
    line.does({ do: 'press', name: 'double-click Blue Train' })
    await after(3_000)
    expect(program.others.at(-1)).toBe('double')
    expect(line.last()?.names).toEqual([`${FIELD} (text field)`, 'Pause'])
    line.on.onDone('Blue Train is on.')
    expect(state()).toEqual({ kind: 'done', heard: 'play something by john coltrane', done: ['wrote “John Coltrane”', 'Blue Train'], said: 'Blue Train is on.' })
  })

  it('may choose between two with one name, since the person did not ask for one of them', async () => {
    program.at = 'found'
    await write('play something by john coltrane')
    line.press('Play')
    await after(0)
    expect(program.pressed).toEqual([])
    expect(line.last()?.text).toContain('2 things are called “Play”. Give the whole name of the one that is meant: “Play #1”, “Play #2”.')
    line.press('Play #1')
    await after(1_000)
    expect(program.pressed).toEqual(['Play'])
    // Asked for by its name, it is theirs to say which.
    program.at = 'found'
    await write('click play')
    line.press('Play')
    await after(0)
    expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.several('Play', 2) })
  })

  it('waits for what was searched for until it stands still', async () => {
    program.opens = 1_500
    await write('find blue train')
    line.does({ do: 'write', field: FIELD, text: 'blue train', enter: true, replace: false })
    await after(1_000)
    expect(line.last()?.how).toBe('write')
    // The last row comes a little later than the rest.
    const found = program.screens['found'] as Screen
    program.screens['found'] = { [FIELD]: '…' }
    await after(650)
    program.screens['found'] = found
    await after(1_000)
    expect(line.last()?.how).toBe('answer')
    expect(line.last()?.names).toHaveLength(5)
  })

  it('takes “Search” for the only field that looks for something, and never another name for it', async () => {
    await write('find jazz')
    line.does({ do: 'write', field: 'Search', text: 'jazz', enter: false, replace: true })
    await after(1_000)
    expect(program.others).toEqual([`${FIELD}: jazz (replace)`])
    await write('write jazz in my notes')
    line.does({ do: 'write', field: 'Notes', text: 'jazz', enter: true, replace: false })
    await after(0)
    expect(line.last()?.text).toContain('There is no text field “Notes” on this screen.')
    program.at = 'home'
    await write('find jazz')
    line.does({ do: 'write', field: 'Search', text: 'jazz', enter: true, replace: false })
    await after(0)
    expect(line.last()?.text).toContain('There is no text field “Search” on this screen.')
    expect(program.others).toHaveLength(1)
  })

  it('scrolls in the middle, or over what is named, and hears when nothing new came up', async () => {
    await write('show me more')
    line.does({ do: 'scroll', down: true })
    await after(1_000)
    line.does({ do: 'scroll', down: false, over: 'Library' })
    await after(1_000)
    expect(program.others).toEqual(['down at 300,200', 'up at 10,40'])
    expect(line.last()?.text).toMatch(/^Scrolled up, and nothing new came up\./)
  })

  it('presses keys, and not those that leave the window', async () => {
    await write('close the search')
    line.does({ do: 'keys', keys: 'Esc' })
    await after(1_000)
    line.does({ do: 'keys', keys: 'ctrl+s' })
    await after(1_000)
    line.does({ do: 'keys', keys: 'alt+tab' })
    await after(0)
    expect(program.others).toEqual(['escape', 'ctrl+s (asks)'])
    expect(line.last()?.text).toContain('“alt+tab” cannot be pressed here.')
  })

  it('does the calls of one answer one after another, and leaves the rest when one does not work', async () => {
    await write('find jazz in the library')
    line.press('Library')
    line.does({ do: 'write', field: FIELD, text: 'jazz', enter: false, replace: false })
    line.press('Nowhere')
    line.press('Home')
    await after(5_000)
    expect(program.pressed).toEqual(['Library'])
    expect(program.others).toEqual([`${FIELD}: jazz`])
    expect(line.sent.slice(-2).map((s) => s.text.split('\n')[0])).toEqual(['There is no button “Nowhere” on this screen.', 'Not done, because the step before it did not work.'])
  })

  it('shows what Gemini says when it did nothing, and gives up when it names nothing right', async () => {
    await write('play the new one')
    line.on.onDone('Which playlist do you mean?')
    expect(state()).toEqual({ kind: 'note', text: 'Which playlist do you mean?', done: [] })
    await write('play the new one')
    for (let i = 0; i < 7; i++) {
      line.press(`Nowhere ${i}`)
      await after(0)
    }
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.missing('Nowhere 6'), done: [] })
  })
})

describe('a new sentence', () => {
  it('drops the presses that were left, also the one that was about to come', async () => {
    program.opens = 1_000
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(200)
    await write('open help')
    await after(5_000)
    expect(program.pressed).toEqual(['Settings'])
    expect(line.forgets).toBe(1)
    expect(state()).toEqual({ kind: 'working', heard: 'open help', done: [] })
  })

  it('is a no to a question that is open', async () => {
    await write('send it')
    const answered = control.ask('Send')
    expect(state()).toEqual({ kind: 'asking', heard: 'send it', label: 'Send' })
    await write('open help')
    expect(await answered).toBe(false)
    expect(state()).toMatchObject({ kind: 'working', heard: 'open help' })
  })
})

describe('while the person writes', () => {
  it('nothing is pressed; Esc lets the rest go on', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(50)
    control.fieldOpened()
    await after(20_000)
    expect(program.pressed).toEqual(['Settings'])
    control.fieldClosed()
    await after(1_000)
    expect(program.pressed).toEqual(['Settings', 'Display'])
  })

  it('Enter drops the rest', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(50)
    control.fieldOpened()
    await after(5_000)
    await write('go back')
    await after(5_000)
    expect(program.pressed).toEqual(['Settings'])
  })

  it('going to another window drops the rest, and says so', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(50)
    control.fieldOpened()
    control.fieldClosed(true)
    await after(5_000)
    expect(program.pressed).toEqual(['Settings'])
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.wentAway, done: ['Settings'] })
  })

  it('a press that the computer held back for the field is tried again', async () => {
    program.refuses = [{ ok: false, why: 'writing', text: '' }, { ok: false, why: 'writing', text: '' }]
    await write('open help')
    line.press('Help')
    await after(1_000)
    expect(program.pressed).toEqual(['Help'])
  })
})

describe('asking', () => {
  beforeEach(async () => {
    program.at = 'mail'
    program.onPress = async (name) => (name !== 'Send' || (await control.ask(name)) ? undefined : { ok: false, why: 'stopped', text: VOICE_TEXT.saidNo(name) })
    await write('send it and go back')
    line.press('Send', 'Back')
    await after(0)
  })

  it('waits for Yes, then goes on', async () => {
    await after(10_000)
    expect(program.pressed).toEqual([])
    expect(state()).toEqual({ kind: 'asking', heard: 'send it and go back', label: 'Send' })
    control.answer(true)
    await after(2_000)
    expect(program.pressed).toEqual(['Send', 'Back'])
  })

  it('No drops the rest', async () => {
    control.answer(false)
    await after(2_000)
    expect(program.pressed).toEqual([])
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.saidNo('Send'), done: [] })
  })

  it('no answer in half a minute is a no', async () => {
    await after(VOICE_LIMITS.askMs + 10)
    expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.saidNo('Send') })
    control.answer(true) // too late
    await after(2_000)
    expect(program.pressed).toEqual([])
  })

  it('“yes” is written too, and “no”', async () => {
    await write('Yes, please')
    await after(2_000)
    expect(program.pressed).toEqual(['Send', 'Back'])
  })
  it('a written “no” drops the rest, and the name of the button is a yes', async () => {
    await write('no')
    await after(2_000)
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.saidNo('Send'), done: [] })
    await write('send it and go back')
    line.press('Send')
    await after(0)
    await write('send it')
    await after(2_000)
    expect(program.pressed).toEqual(['Send'])
  })

  describe('with the voice', () => {
    /** They say it, and Gemini has heard that. */
    const says = async (words: string) => {
      control.talk()
      await after(0)
      control.sound(new Uint8Array(4))
      line.on.onHeard(words)
      control.finish()
      await after(0)
    }
    const calls = (...steps: VoiceStep[]) => line.on.onSteps({ id: 'v1', steps })

    it('yes lets it go on, and Gemini is told how the rest went', async () => {
      control.talk()
      await after(0)
      expect(state()).toEqual({ kind: 'asking', heard: '', label: 'Send', says: 'now' })
      expect(line.sent.at(-1)).toMatchObject({ how: 'talk', text: expect.stringContaining(VOICE_TEXT.ask('Send')) })
      line.on.onHeard('Yes, do it.')
      control.finish()
      expect(program.pressed).toEqual([])
      calls({ do: 'answer', text: 'yes' })
      await after(5_000)
      expect(program.pressed).toEqual(['Send', 'Back'])
      expect(line.sent.at(-1)).toMatchObject({ how: 'ask', text: expect.stringContaining('send it and go back') })
      expect(line.forgets).toBe(0)
      // After “Back” it is asked whether that was far enough.
      line.on.onDone('Done')
      await after(0)
      line.on.onDone('Done')
      expect(state()).toMatchObject({ kind: 'done', done: ['Send', 'Back'] })
    })

    it('no drops the rest', async () => {
      await says('No.')
      calls({ do: 'answer', text: 'no' })
      await after(2_000)
      expect(program.pressed).toEqual([])
      expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.saidNo('Send') })
    })

    it('what they said counts, and not what Gemini makes of it', async () => {
      await says('No!')
      calls({ do: 'answer', text: 'yes' })
      await after(2_000)
      expect(program.pressed).toEqual([])
    })

    it('“send it” is a yes to “Send”, whatever Gemini calls', async () => {
      await says('Send it.')
      calls({ do: 'press', name: 'Send' })
      await after(5_000)
      expect(program.pressed).toEqual(['Send', 'Back'])
    })

    it('Gemini may only say something: then a plain yes counts', async () => {
      await says('Yes.')
      line.on.onDone('Okay.')
      await after(5_000)
      expect(program.pressed).toEqual(['Send', 'Back'])
    })

    it('a yes that was not said to Celeste does nothing, and the question waits on', async () => {
      await says('Yes.')
      line.on.onDone('')
      await after(5_000)
      expect(program.pressed).toEqual([])
      expect(state()).toMatchObject({ kind: 'asking', label: 'Send' })
      await after(VOICE_LIMITS.askMs)
      expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.saidNo('Send') })
    })

    it('nobody was heard: Gemini cannot say yes for them', async () => {
      await says('')
      calls({ do: 'answer', text: 'yes' })
      await after(5_000)
      expect(program.pressed).toEqual([])
      expect(line.sent.at(-1)).toMatchObject({ how: 'answer', text: expect.stringMatching(/neither/) })
      line.on.onDone('Yes or no?')
      expect(state()).toMatchObject({ kind: 'asking' })
      expect(state()).not.toHaveProperty('says')
    })

    it('something else is a no, and is done instead', async () => {
      await says('Go back')
      calls({ do: 'press', name: 'Back' })
      await after(5_000)
      expect(program.pressed).toEqual(['Back'])
    })

    it('the half minute does not run while they talk', async () => {
      await after(VOICE_LIMITS.askMs - 1_000)
      control.talk()
      await after(5_000)
      expect(state()).toMatchObject({ kind: 'asking' })
      line.on.onHeard('yes')
      control.finish()
      calls({ do: 'answer', text: 'yes' })
      await after(5_000)
      expect(program.pressed).toEqual(['Send', 'Back'])
    })

    it('words that began before the question are no answer to it', async () => {
      control.answer(false)
      await after(0)
      program.at = 'mail'
      await write('send it')
      let ask: () => void = () => undefined
      program.onPress = async (name) => (await new Promise<void>((r) => (ask = r)), (await control.ask(name)) ? undefined : { ok: false, why: 'stopped', text: VOICE_TEXT.saidNo(name) })
      line.press('Send')
      await after(0)
      control.talk()
      await after(0)
      line.on.onHeard('yes')
      ask()
      await after(0)
      expect(state()).toMatchObject({ kind: 'asking', label: 'Send' })
      control.finish()
      calls({ do: 'answer', text: 'yes' })
      await after(2_000)
      expect(program.pressed).toEqual([])
      expect(line.sent.at(-1)).toMatchObject({ how: 'answer', text: expect.stringMatching(/No question/) })
      line.on.onDone('Nothing to answer.')
      await after(VOICE_LIMITS.askMs + 10)
      expect(program.pressed).toEqual([])
    })

    it('what did not all arrive is no answer, and the question waits on', async () => {
      control.talk()
      await after(0)
      line.on.onHeard('yes')
      control.unsay()
      // A late word about it is about nothing.
      calls({ do: 'answer', text: 'yes' })
      control.finish()
      expect(line.finished).toBe(0)
      await after(VOICE_LIMITS.askMs - 10)
      expect(program.pressed).toEqual([])
      expect(state()).toMatchObject({ kind: 'asking', label: 'Send' })
      await after(20)
      expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.saidNo('Send') })
    })

    it('a line that is lost leaves the question on the bar', async () => {
      await says('Yes')
      line.on.onTrouble({ text: VOICE_TEXT.offline, ends: false })
      expect(state()).toMatchObject({ kind: 'asking', label: 'Send' })
      control.answer(true)
      await after(5_000)
      expect(program.pressed).toEqual(['Send', 'Back'])
    })
  })

  it('it is asked aloud, and what Gemini does while it says that is nothing', async () => {
    control.answer(false)
    await after(0)
    program.speaks = true
    program.at = 'mail'
    await write('send it and go back')
    line.press('Send', 'Back')
    await after(0)
    expect(line.told).toEqual([expect.stringContaining(VOICE_TEXT.ask('Send'))])
    line.on.onSound?.(new Uint8Array(4))
    expect(program.heard).toBe(1)
    line.on.onSteps({ id: 'x', steps: [{ do: 'answer', text: 'yes' }, { do: 'press', name: 'Send' }] })
    line.on.onSpeaks()
    line.on.onDone('Shall I send it?')
    await after(1_000)
    expect(program.pressed).toEqual([])
    expect(state()).toMatchObject({ kind: 'asking' })
    control.answer(true)
    await after(5_000)
    expect(program.pressed).toEqual(['Send', 'Back'])
    expect(line.sent.at(-1)?.how).toBe('ask')
  })

  it('its voice stops when they have pressed Yes', async () => {
    control.answer(false)
    await after(0)
    program.speaks = true
    program.at = 'mail'
    await write('send it')
    line.press('Send')
    await after(0)
    control.answer(true)
    line.on.onSound?.(new Uint8Array(4))
    expect(program.heard).toBe(0)
  })

  it('nothing is asked when there is no command', async () => {
    control.answer(false)
    await after(0)
    expect(await control.ask('Send')).toBe(false)
  })
})

describe('stopping', () => {
  it('what the hands say ends the command: the mouse was moved', async () => {
    program.refuses = [{ ok: false, why: 'stopped', text: VOICE_TEXT.mouseMoved }]
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(5_000)
    expect(program.pressed).toEqual([])
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.mouseMoved, done: [] })
  })

  it('a written “stop” is not passed on: what is being done is over, and the next request can be made', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(10)
    const sent = line.sent.length
    await write('Stop!')
    await after(5_000)
    expect(program.pressed).toEqual(['Settings'])
    expect(line.sent).toHaveLength(sent)
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.stopped, done: [] })
    expect(program.ends).toEqual([])
    // With nothing to stop it can be the name of a button.
    await write('stop')
    expect(line.last()).toMatchObject({ how: 'write', text: 'stop' })
  })

  it('an answer that comes when the command is over presses nothing', async () => {
    await write('open help')
    line.on.onDone('')
    line.press('Help')
    await after(1_000)
    expect(program.pressed).toEqual([])
  })

  it('after the end no press comes, and the last words say what it used', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(10)
    line.used = 1_234
    const shown = program.states.length
    expect(control.ended('You pressed Stop.')).toBe('You pressed Stop. 1 request, about 1,000 tokens.')
    line.moved = true
    expect(control.ended('You pressed Stop.')).toBe(`You pressed Stop. 1 request, about 1,000 tokens. ${VOICE_TEXT.moved}`)
    control.write('open help')
    line.press('Help')
    await after(10 * 60_000)
    expect(program.pressed).toEqual(['Settings'])
    expect(program.states).toHaveLength(shown)
    expect(program.ends).toEqual([])
    expect(line.closed).toBe(true)
  })

  it('five minutes without a request end it, and writing counts as one', async () => {
    await after(4 * 60_000)
    control.fieldOpened()
    await after(4 * 60_000)
    expect(program.ends).toEqual([])
    await after(61_000)
    expect(program.ends).toEqual([VOICE_TEXT.idle])
  })
})

describe('trouble on the line', () => {
  it('gives the sentence back when nothing was pressed for it', async () => {
    await write('open help')
    line.on.onTrouble({ text: VOICE_TEXT.noAnswer, ends: false })
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.noAnswer, done: [], again: 'open help' })
  })

  it('says it when the program runs as an administrator: at once, and to every request', async () => {
    program = new Program()
    program.admin = true
    control = new VoiceControl(program, (on) => (line = new Line(on)))
    control.start()
    await after(0)
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.admin, done: [] })
    await after(3_000)
    await write('open help')
    await after(VOICE_LIMITS.appearMs + 100)
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.admin, done: [] })
    expect(line.sent).toEqual([])
  })

  it('does not when something was, or it would be pressed twice', async () => {
    await write('open help')
    line.press('Help')
    await after(1_000)
    line.on.onTrouble({ text: VOICE_TEXT.noAnswer, ends: false })
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.noAnswer, done: ['Help'] })
  })

  it('ends when it cannot go on', () => {
    line.on.onTrouble({ text: VOICE_TEXT.keyRefused, ends: true })
    expect(program.ends).toEqual([VOICE_TEXT.keyRefused])
  })
})

describe('a request that is too big', () => {
  it('is passed on in the person’s own words, and nothing is pressed for it', async () => {
    await write('make this letter sound like my others')
    line.does({ do: 'press', name: 'Help' }, { do: 'hand' })
    await after(1_000)
    expect(program.handed).toEqual(['make this letter sound like my others'])
    expect(program.pressed).toEqual([])
    expect(line.sent).toHaveLength(1)
  })

  it('is left when the person does not want that', async () => {
    program.takes = false
    await write('make this letter sound like my others')
    line.does({ do: 'hand' })
    await after(1_000)
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.notHanded, done: [] })
  })
})

describe('talking', () => {
  /** They say something, and it is understood. */
  async function say(text: string) {
    control.talk()
    await after(0)
    control.sound(new Uint8Array([1]))
    control.finish()
    line.on.onHeard(text)
  }

  it('is a command like a written one, and the names go out before the voice', async () => {
    control.talk()
    // The names are still being read: what was said meanwhile is kept.
    control.sound(new Uint8Array([1]))
    expect(line.sent).toEqual([])
    await after(0)
    control.sound(new Uint8Array([2]))
    expect(line.last()).toEqual({ how: 'talk', text: '', names: ['Settings', 'Mail', 'Help'] })
    expect(state()).toEqual({ kind: 'listening' })
    line.on.onHeard('open')
    expect(state()).toEqual({ kind: 'listening', heard: 'open' })
    control.finish()
    control.sound(new Uint8Array([3]))
    expect(line.voice).toEqual([1, 2])
    expect(line.finished).toBe(1)
    line.on.onHeard('open help')
    expect(state()).toEqual({ kind: 'working', heard: 'open help', done: [] })
    const fronts = () => program.calls.filter((c) => c === 'front').length
    const before = fronts()
    line.press('Help')
    await after(1_000)
    expect(fronts()).toBe(before + 1)
    expect(program.pressed).toEqual(['Help'])
    line.on.onDone('Done.')
    expect(state()).toEqual({ kind: 'done', heard: 'open help', done: ['Help'] })
  })

  it('holds up what is being done, and a new wish takes its place', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(10)
    expect(program.pressed).toEqual(['Settings'])
    await say('open mail instead')
    await after(3_000)
    expect(program.pressed).toEqual(['Settings'])
    expect(line.last()?.text).toBe('You were busy with this: The person asked: “open the display settings”. Done so far: Settings. ')
    line.press('Back', 'Mail')
    await after(3_000)
    expect(program.pressed).toEqual(['Settings', 'Back', 'Mail'])
    line.on.onDone('')
    expect(state()).toMatchObject({ kind: 'done', heard: 'open mail instead' })
  })

  it('that was not for Celeste changes nothing: the rest is done, and Gemini is told about it anew', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(10)
    await say('did you feed the cat')
    await after(1_000)
    expect(program.pressed).toEqual(['Settings'])
    line.on.onDone('')
    await after(2_000)
    expect(program.pressed).toEqual(['Settings', 'Display'])
    expect(line.last()).toMatchObject({ how: 'ask', text: expect.stringMatching(/^The person asked: “open the display settings”\. Clicked: Settings, Display\./) })
    line.on.onDone('Done')
    expect(state()).toMatchObject({ kind: 'done', heard: 'open the display settings' })
    expect(program.noises).toBe(0)
  })

  it('asks Gemini to go on when nothing was left to press just then', async () => {
    await write('open the display settings')
    await say('hm')
    line.on.onDone('')
    await after(0)
    expect(line.last()).toMatchObject({ how: 'ask', text: expect.stringContaining('Go on with this: The person asked: “open the display settings”. Nothing of it is done yet.') })
  })

  it('“stop” leaves everything, and presses nothing more', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(10)
    await say('stop')
    line.does({ do: 'halt' })
    await after(5_000)
    expect(program.pressed).toEqual(['Settings'])
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.stopped, done: [] })
    expect(program.ends).toEqual([])
  })

  it('“stop” is stop, also when Gemini only says that it stops', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(10)
    await say('Stop it.')
    line.on.onDone('Okay.')
    await after(5_000)
    expect(program.pressed).toEqual(['Settings'])
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.stopped, done: [] })
  })

  it('“stop it” to somebody else in the room stops nothing: Gemini says nothing to that', async () => {
    await write('open the display settings')
    line.press('Settings', 'Display')
    await after(10)
    await say('Stop it.')
    line.on.onDone('')
    await after(2_000)
    expect(program.pressed).toEqual(['Settings', 'Display'])
  })

  it('an answer in words is shown and heard, and a sound without words is only counted', async () => {
    await say('what can you do')
    line.on.onSound?.(new Uint8Array(2))
    line.on.onDone('I can press what you see here.')
    expect(state()).toEqual({ kind: 'note', text: 'I can press what you see here.', done: [] })
    expect(program.heard).toBe(1)
    control.talk()
    await after(0)
    control.finish()
    line.on.onDone('')
    expect(program.noises).toBe(1)
    expect(state()).toEqual({ kind: 'note', text: 'I can press what you see here.', done: [] })
  })

  it('leaves the cursor where it is, and closes a field that is open and empty', async () => {
    program = new Program()
    program.hears = true
    control = new VoiceControl(program, (on) => (line = new Line(on)))
    control.start()
    await after(3_000)
    expect(program.calls).toEqual(['front'])
    control.fieldOpened()
    await say('open help')
    line.press('Help')
    expect(program.leaves).toBe(1)
    await after(1_000)
    expect(program.pressed).toEqual([])
    control.fieldClosed()
    await after(1_000)
    expect(program.pressed).toEqual(['Help'])
    line.on.onDone('')
    expect(program.calls).not.toContain('field again')
  })

  it('that is too big is passed on in the words that Gemini understood', async () => {
    await say('and make it like the others')
    line.does({ do: 'hand', text: 'Make this letter like the others' })
    await after(100)
    expect(program.handed).toEqual(['Make this letter like the others'])
  })

  it('trouble on the line is said, and what was being done is over', async () => {
    await say('open help')
    line.on.onTrouble({ text: VOICE_TEXT.noAnswer, ends: false })
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.noAnswer, done: [] })
  })

  it('and what was said is not put in the field: only what they wrote themselves goes back there', async () => {
    await say('open help')
    line.does({ do: 'press', name: 'Nothing like it' })
    await after(0)
    line.on.onTrouble({ text: VOICE_TEXT.offline, ends: false })
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.offline, done: [] })
  })
})

describe('a browser with several tabs', () => {
  const tabs = (open: string, ...names: string[]): NamedThing[] =>
    names.flatMap((name, i) => [
      { id: i * 2 + 1, name, x: 100 * i, y: 5, tab: name === open },
      { id: i * 2 + 2, name: 'Close tab', x: 100 * i + 80, y: 5, of: name }
    ])
  const closed: (string | undefined)[] = []
  beforeEach(() => {
    let there = ['Apples', 'Berries', 'Cherries']
    closed.length = 0
    program.things = () => tabs('Apples', ...there)
    program.press = async (thing) => {
      closed.push(thing.of)
      there = there.filter((name) => name !== thing.of)
      return { ok: true }
    }
  })

  it('closes the tab that was named, and not the one that is open', async () => {
    await write('close the tab Cherries')
    expect(line.last()?.names).toContain('Close tab (of “Cherries”)')
    line.press('Close tab (of “Cherries”)')
    await after(1_500)
    expect(closed).toEqual(['Cherries'])
    // The bar says which one it was.
    line.on.onDone('Done')
    expect(state()).toMatchObject({ done: ['Close tab (Cherries)'] })
  })

  it('also when they say the very name of the button', async () => {
    await write('click Close tab of Berries')
    line.press('Close tab')
    await after(0)
    expect(line.last()?.text).toContain('Give the whole name of the one that is meant')
    line.press('Close tab (of “Berries”)')
    await after(1_500)
    expect(closed).toEqual(['Berries'])
  })

  it('two of them, although the others move when one is closed', async () => {
    await write('close Apples and Cherries')
    line.press('Close tab (of “Apples”)', 'Close tab (of “Cherries”)')
    await after(3_000)
    expect(closed).toEqual(['Apples', 'Cherries'])
  })

  it('asks Gemini which one when it did not say, with the tab in every name', async () => {
    await write('close the tab Cherries')
    line.press('Close tab')
    await after(0)
    expect(closed).toEqual([])
    expect(line.last()?.text).toContain('3 things are called “Close tab”. Give the whole name of the one that is meant: “Close tab (of “Apples”)”, “Close tab (of “Berries”)”, “Close tab (of “Cherries”)”.')
  })

  it('never presses the keys that close whichever tab is open, unless they name those keys', async () => {
    await write('close the tab Cherries')
    line.does({ do: 'keys', keys: 'ctrl+w' })
    await after(0)
    expect(program.others).toEqual([])
    expect(line.last()?.text).toContain('Not pressed, because Ctrl+W closes the tab that is open now, “Apples”. Click the button of the tab that is meant: “Close tab (of “Apples”)”')
    line.press('Close tab (of “Cherries”)')
    await after(1_500)
    expect(closed).toEqual(['Cherries'])
    await write('press ctrl W')
    line.does({ do: 'keys', keys: 'ctrl+w' })
    await after(0)
    expect(program.others).toEqual(['ctrl+w (asks)'])
  })
})

describe('what is kept of what was said', () => {
  const past = () => (control as unknown as { past: Past }).past
  it('what they asked, what was done, and what they were told', async () => {
    await write('open the settings')
    line.press('Settings')
    await after(1_500)
    line.on.onDone('They are open.')
    expect(past().untold()).toEqual(['They: open the settings', 'Done for them: Settings', 'Celeste’s voice: They are open.'])
  })

  it('also of a request that was dropped for another one, as far as it came', async () => {
    await write('open the settings')
    line.press('Settings')
    await after(300)
    await write('no, my mail')
    expect(past().untold()).toEqual(['They: open the settings', 'Done for them: Settings'])
  })

  it('an answer in words, and nothing of what was not meant for Celeste', async () => {
    control.talk()
    await after(0)
    control.finish()
    line.on.onHeard('did you call your mother')
    line.on.onDone('')
    expect(past().untold()).toEqual([])
    control.talk()
    await after(0)
    control.finish()
    line.on.onHeard('who wrote this one')
    line.on.onDone('Jane Austen.')
    expect(past().untold()).toEqual(['They: who wrote this one', 'Celeste’s voice: Jane Austen.'])
  })
})
