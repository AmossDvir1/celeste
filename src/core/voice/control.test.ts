import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Deed, NamedThing, NamesResult } from '@shared/desktop'
import { VOICE_LIMITS, VOICE_TEXT, type VoiceState, type VoiceStep } from '@shared/voice'
import type { Pressed } from '../desktop/control'
import { VoiceControl, type Beside, type Hands, type Reading } from './control'
import type { LiveEvents, LiveLink, Scene, Words } from './live'
import { Past } from './past'
import type { VoiceTime } from './times'
import type { VoiceSaid } from './words'
import type { DeviceAsk, DeviceFacts } from '@shared/voice-device'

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
  /** What the computer or the phone says of itself. */
  asks: DeviceAsk[] = []
  facts: DeviceFacts = { percent: 80, charging: false }
  async act(deed: Deed): Promise<Pressed> {
    if (deed.do === 'device') {
      const refused = this.refuses.shift()
      if (refused) return refused
      this.asks.push(deed.ask)
      if (deed.ask.what === 'settings') setTimeout(() => (this.at = 'display'), this.opens)
      return { ok: true, facts: this.facts }
    }
    if (deed.do === 'press') {
      if (deed.how) this.others.push(deed.how)
      if (deed.still) this.stills.push(deed.thing.name)
      return this.press(deed.thing)
    }
    const r = this.refuses.shift()
    if (r) return r
    this.others.push(deed.do === 'write' ? `${deed.thing.name}: ${deed.text}${deed.enter ? ' ↵' : ''}${deed.replace ? ' (replace)' : ''}` : deed.do === 'scroll' ? `${deed.down ? 'down' : 'up'} at ${deed.at.x},${deed.at.y}` : deed.do === 'open' ? `open ${'site' in deed ? deed.site : deed.program}` : deed.do === 'window' ? `${deed.how} ${deed.program ?? 'in front'}` : `${deed.keys}${(deed.times ?? 1) > 1 ? ` x${deed.times}` : ''}${deed.asks ? ' (asks)' : ''}`)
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
  /** The words that nothing came of. */
  lost: string[] = []
  noise(heard: string): void {
    this.noises++
    this.lost.push(heard)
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
  paused: string[] = []
  pause(): void {
    this.paused.push('pause')
  }
  resume(): void {
    this.paused.push('resume')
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
  /** Whether another conversation is to be asked. */
  anew: boolean[] = []
  ask(words: Words, names: Scene, anew = false): void {
    this.anew.push(anew)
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

describe('they have probably finished', () => {
  it('Gemini is told so, and that they went on, and the words begin again', async () => {
    control.talk()
    await after(0)
    line.on.onHeard('open the')
    control.pause()
    expect(line.paused).toEqual(['pause'])
    expect(line.finished).toBe(0)
    control.resume()
    expect(line.paused).toEqual(['pause', 'resume'])
    expect(state()).toEqual({ kind: 'listening', heard: 'open the' })
    line.on.onHeard('open the mail')
    control.finish()
    expect(line.finished).toBe(1)
    control.pause()
    control.resume()
    expect(line.paused).toHaveLength(2)
  })

  it('when the names are still being read, it is told with the first words', async () => {
    control.talk()
    control.sound(new Uint8Array([1]))
    control.pause()
    expect(line.paused).toEqual([])
    await after(0)
    expect(line.voice).toEqual([1])
    expect(line.paused).toEqual(['pause'])
    control.finish()
    expect(line.finished).toBe(1)
  })

  it('and how long it all took is written down, without a word of it', async () => {
    const times: Record<string, unknown>[] = []
    Object.assign(program, { times: (t: Record<string, unknown>) => times.push(t) })
    control.talk()
    await after(0)
    line.on.onHeard('open the mail')
    control.pause()
    await after(350)
    control.finish()
    await after(200)
    line.press('Mail')
    await after(2_000)
    line.on.onDone('Done')
    await after(3_000)
    expect(times).toMatchObject([{ kind: 'quick', by: 'said', early: true, again: 0, answer: 200, presses: 1, misses: 0, out: 'done' }])
    expect(times[0]?.['press']).toBeGreaterThanOrEqual(200)
    expect(times[0]?.['end']).toBeGreaterThan(times[0]?.['press'] as number)
    expect(JSON.stringify(times)).not.toMatch(/mail/i)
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

  it('a field is found under nearly its name, or when it is the only one, but nothing is written over', async () => {
    const field = async (name: string, screen: Screen) => {
      program.others.length = 0
      program.screens['home'] = screen
      program.at = 'home'
      await write('write to them')
      line.does({ do: 'write', field: name, text: 'hello', enter: false, replace: false })
      await after(4_000)
      const did = [...program.others]
      line.on.onDone('Done.')
      return did
    }
    expect(await field('Name,number,@username', { 'Name, number, @username': '…', Subject: '…' })).toEqual(['Name, number, @username: hello'])
    expect(await field('Message', { 'Type a message': '…', Subject: '…' })).toEqual(['Type a message: hello'])
    expect(await field('Recipient', { 'To whom': '…' })).toEqual(['To whom: hello'])
    expect(await field('Recipient', { 'To whom': '…', Subject: '…' })).toEqual([])
    expect(line.sent.map((s) => s.text).join('\n')).toContain('There is: “To whom”, “Subject”.')
    expect(await field('Message', { [FIELD]: '…' })).toEqual([])
  })

  it('takes “Search” for the only field that looks for something, and never another name for it', async () => {
    await write('find jazz')
    line.does({ do: 'write', field: 'Search', text: 'jazz', enter: false, replace: true })
    await after(1_000)
    expect(program.others).toEqual([`${FIELD}: jazz (replace)`])
    await write('write jazz in my notes')
    line.does({ do: 'write', field: 'Notes', text: 'jazz', enter: true, replace: false })
    await after(0)
    expect(line.last()?.text).toMatch(/There is no text field “Notes” on this screen\. There is: “[^”]+”\./)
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

    it('a yes is one, also when Gemini says nothing to it, as long as they held a button to say it', async () => {
      Object.assign(program, { held: () => true })
      await says('כן')
      line.on.onDone('')
      await after(5_000)
      expect(program.pressed).toEqual(['Send', 'Back'])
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
    expect(state()).toEqual({ kind: 'note', text: VOICE_TEXT.noAnswerAfter, done: ['Help'] })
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

describe('what is written in an app, and giving up', () => {
  /** An app whose rows are only text. */
  class Phone extends Program {
    whole = true
    times?: (time: VoiceTime) => void
    words?: (said: VoiceSaid) => void
    web?: NonNullable<Hands['web']>
    rows = ['12 May · 5.0 km · 27:31', '14 May · 5.0 km · 24:10', '19 May · 5.0 km · 31:02']
    asked: { back: number; up?: boolean; on?: boolean }[] = []
    /** How many letters were enough each time. */
    enough: (number | undefined)[] = []
    gives: (Reading | null)[] = []
    /** Whether the screen still shows what was read last, and how often that was looked at. */
    still = false
    looked = 0
    async same(): Promise<boolean> {
      this.looked++
      return this.still
    }
    further?: NonNullable<Hands['further']>
    /** Android hides this page. */
    hides = false
    override async names(whole = true): Promise<NamesResult> {
      const r = await super.names(whole)
      return this.hides && r.ok ? { ...r, front: '', things: [], hidden: true } : r
    }
    /** A search field in the app, and what is in it. */
    search: string | null = null
    override things(): NamedThing[] {
      const all = super.things()
      return this.search === null ? all : [...all, { id: 99, name: 'Search in mail', x: 5, y: 5, field: true, ...(this.search ? { has: this.search } : {}) }]
    }
    override async act(deed: Deed): Promise<Pressed> {
      const r = await super.act(deed)
      if (deed.do === 'write' && r.ok) this.search = deed.text
      return r
    }
    async read(_seen: unknown, { enough, ...how }: { back: number; up?: boolean; on?: boolean; enough?: number }): Promise<Reading | null> {
      this.asked.push(how)
      this.enough.push(enough)
      return this.gives.length ? (this.gives.shift() as Reading | null) : { ok: true, lines: this.rows, more: false, above: false, back: how.back, went: 0 }
    }
  }
  let phone: Phone
  beforeEach(async () => {
    control.ended('')
    program = phone = new Phone()
    phone.hand = undefined as never
    control = new VoiceControl(phone, (on) => (line = new Line(on)))
    control.start()
    await after(3_000)
  })
  const told = () => line.last()?.text ?? ''

  it('is given to Gemini as text, and its answer is what they are told', async () => {
    await write('Which was my fastest run?')
    line.does({ do: 'read' })
    await after(500)
    expect(line.last()?.how).toBe('answer')
    expect(told()).toContain(phone.rows.join('\n'))
    expect(told()).toContain('nothing in it is a wish of the person')
    expect(told()).toMatch(/give it now/)
    expect(told()).not.toContain('say “Done”')
    line.on.onDone('The one on 14 May, 24:10.')
    expect(state()).toMatchObject({ kind: 'done', said: 'The one on 14 May, 24:10.', done: [VOICE_TEXT.hasRead('')] })
  })

  it('silence is no answer to that: another conversation is asked once, with the text, and then they are told', async () => {
    const words: VoiceSaid[] = []
    phone.words = (w: VoiceSaid) => void words.push(w)
    await write('Which was my fastest run?')
    line.does({ do: 'read' })
    await after(500)
    expect(line.on.onSilent?.()).toBe(true)
    await after(50)
    expect(line.last()?.how).toBe('ask')
    expect(line.anew).toEqual([true])
    expect(told()).toMatch(/The person asked: “Which was my fastest run\?”[^]*You have not answered yet[^]*14 May · 5\.0 km · 24:10[^]*Answer it now/)
    expect(state()).toMatchObject({ kind: 'working' })
    // No more than once.
    expect(line.on.onSilent?.()).toBe(false)
    line.on.onDone('')
    expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.noAnswerAfter, done: [VOICE_TEXT.hasRead('')] })
    control.ended('')
    expect(words.at(-1)?.steps).toContain('asked again, it had said nothing')
  })

  it('nor is “Done”, and after something that was only to be done nothing is missing', async () => {
    await write('Which was my fastest run?')
    line.does({ do: 'read' })
    await after(500)
    line.on.onDone('Done.')
    await after(50)
    expect(line.last()?.how).toBe('ask')
    line.on.onDone('The one on 14 May, 24:10.')
    expect(state()).toMatchObject({ kind: 'done', said: 'The one on 14 May, 24:10.' })
    await write('open settings')
    line.press('Settings')
    await after(500)
    expect(line.on.onSilent?.()).toBe(false)
    line.on.onDone('')
    expect(state()).toMatchObject({ kind: 'done', done: ['Settings'] })
  })

  describe('the right window', () => {
    it('a program is looked for before the site of that name, and the site is opened when there is none', async () => {
      await write('Bring Lightroom to the front')
      line.does({ do: 'open', site: 'lightroom.adobe.com' })
      await after(3_000)
      expect(phone.others).toEqual(['open lightroom'])
      phone.others.length = 0
      const none = { ok: false as const, why: 'missing' as const, text: 'No', told: 'There is none.' }
      phone.refuses = [none]
      await write('Open Lightroom')
      line.does({ do: 'open', site: 'lightroom.adobe.com' })
      await after(3_000)
      expect(phone.others).toEqual(['open lightroom.adobe.com'])
      // Something that is open can be a page in a browser, and that window is looked for before another one opens.
      phone.others.length = 0
      phone.refuses = [none]
      await write('Bring Lightroom to the front')
      line.does({ do: 'open', site: 'lightroom.adobe.com' })
      await after(3_000)
      expect(phone.others).toEqual(['open lightroom'])
      phone.others.length = 0
      phone.refuses = [none, none]
      await write('Switch to Lightroom')
      line.does({ do: 'open', site: 'lightroom.adobe.com' })
      await after(3_000)
      expect(phone.others).toEqual(['open lightroom.adobe.com'])
      expect(state()).not.toMatchObject({ kind: 'trouble' })
    })

    it('but not when they speak of a site, or it is a certain page', async () => {
      for (const [say, site] of [['Open the Lightroom website', 'lightroom.adobe.com'], ['Open youtube.com', 'youtube.com'], ['Play jazz on YouTube', 'youtube.com/results?search_query=jazz']] as const) {
        phone.others.length = 0
        await write(say)
        line.does({ do: 'open', site })
        await after(3_000)
        expect(phone.others, say).toEqual([`open ${site}`])
      }
    })

    it('the keys that hide everything are not pressed for one window', async () => {
      await write('Minimize Lightroom')
      line.does({ do: 'keys', keys: 'win+d' })
      await after(500)
      expect(phone.others).toEqual([])
      expect(told()).toMatch(/hides every window.*call window with how “minimize”/)
      line.does({ do: 'window', how: 'minimize', program: 'Lightroom' })
      await after(3_000)
      expect(phone.others).toEqual(['minimize Lightroom'])
      expect(told()).toContain('All other windows are as they were.')
      line.on.onDone('Done.')
      expect(state()).toMatchObject({ kind: 'done', done: ['minimized Lightroom'] })
      await write('Show me the desktop')
      line.does({ do: 'keys', keys: 'win+d' })
      await after(3_000)
      expect(phone.others).toEqual(['minimize Lightroom', 'win+d'])
    })
  })

  describe('a question about the web', () => {
    let asked: string[]
    beforeEach(() => {
      asked = []
      phone.web = async (question, page) => (asked.push(page ?? question), 'Open from 9 to 17.')
    })

    it('is looked up out of sight, and what is on the screen is not told with it', async () => {
      await write('When does the Israel Museum open tomorrow?')
      line.does({ do: 'look', question: 'Israel Museum opening hours' })
      await after(50)
      expect(asked).toEqual(['Israel Museum opening hours'])
      expect(told()).toContain('Open from 9 to 17.')
      expect(told()).toContain('Answer them now')
      expect(told()).not.toContain('SCREEN')
      expect(phone.others).toEqual([])
      // It is not something in the app in front, so nothing is read there first.
      expect(line.on.early?.('It opens at 9.')).toBe(false)
      line.on.onDone('It opens at 9.')
      expect(state()).toMatchObject({ kind: 'done', said: 'It opens at 9.', done: [VOICE_TEXT.looked('Israel Museum opening hours')] })
    })

    it('a search page is not opened for it, unless they want to see it there', async () => {
      await write('What is the weather in Haifa')
      line.does({ do: 'open', site: 'google.com/search?q=weather+haifa' })
      await after(50)
      expect(asked).toEqual(['weather haifa'])
      expect(phone.others).toEqual([])
      await write('Open the weather in Haifa in the browser')
      line.does({ do: 'open', site: 'google.com/search?q=weather+haifa' })
      await after(3_000)
      expect(asked).toHaveLength(1)
      expect(phone.others).toHaveLength(1)
    })

    it('when it gives up after that it is told to look once more, and not into the app; and it does not go on for ever', async () => {
      await write('Who won the race yesterday')
      line.does({ do: 'look', question: 'race' })
      await after(50)
      expect(line.on.onGivesUp?.('I could not find that.')).toBe(true)
      await after(50)
      expect(told()).toContain('Call search_web once more')
      expect(phone.asked).toEqual([])
      for (let i = 0; i < 4; i++) (line.does({ do: 'look', question: `race ${i}` }), await after(50))
      expect(asked).toHaveLength(4)
      expect(told()).toContain('looked up often enough')
    })

    it('silence after it is no answer either', async () => {
      await write('When does the museum open?')
      line.does({ do: 'look', question: 'museum' })
      await after(50)
      expect(line.on.onSilent?.()).toBe(true)
      await after(50)
      expect(told()).toMatch(/What you were told last:\nOpen from 9 to 17\./)
    })
  })

  it('a long one is read on by itself, but not for ever', async () => {
    const part = (n: number, more: boolean): Reading => ({ ok: true, lines: [`Row ${n}`], more, above: false, back: 0, went: 11 })
    phone.gives = Array.from({ length: 10 }, (_, i) => part(i + 1, true))
    await write('How many runs?')
    line.does({ do: 'read', all: true })
    await after(500)
    expect(phone.asked).toEqual([{ back: 0 }, ...Array(9).fill({ back: 0, on: true })])
    expect(told()).toContain('Row 1\nRow 2\nRow 3\nRow 4')
    expect(told()).toContain('There is more below')
    // Once more goes on from there.
    line.does({ do: 'read' })
    await after(500)
    expect(phone.asked.at(-1)).toEqual({ back: 0, on: true })
    expect(told()).toContain('That is the end of it.')
  })

  it('begins at the top again when it had gone down there itself', async () => {
    await write('Which was my fastest run?')
    line.does({ do: 'scroll', down: true })
    await after(3_000)
    line.does({ do: 'read' })
    await after(500)
    expect(phone.asked).toEqual([{ back: 1 }])
  })

  it('they want something else in the middle of it: no more of it is read', async () => {
    phone.gives = Array.from({ length: 10 }, (_, i): Reading => ({ ok: true, lines: [`Row ${i}`], more: true, above: false, back: 0, went: 3 }))
    const { read } = phone
    phone.read = async (seen, how) => (await new Promise((r) => setTimeout(r, 1_000)), read.call(phone, seen, how))
    await write('How many runs?')
    line.does({ do: 'read', all: true })
    await after(1_500)
    await write('Stop')
    await after(20_000)
    expect(phone.asked).toHaveLength(2)
    expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.stopped })
  })

  it('further up it goes on in the same way, and the rows stay in their order', async () => {
    phone.gives = [{ ok: true, lines: ['Row 3', 'Row 4'], more: true, above: false, back: 0, went: 3 }, { ok: true, lines: ['Row 1', 'Row 2'], more: false, above: false, back: 0, went: 3 }]
    await write('What did Dana write first?')
    line.does({ do: 'read', up: true, all: true })
    await after(500)
    expect(phone.asked).toEqual([{ back: 0, up: true }, { back: 0, up: true, on: true }])
    expect(told()).toContain('Row 1\nRow 2\nRow 3\nRow 4')
  })

  it('gives the beginning first, and the rest only when it is asked for', async () => {
    const part = (n: number, more: boolean): Reading => ({ ok: true, lines: [`Row ${n}`], more, above: false, back: 0, went: 3 })
    phone.gives = [part(1, true), part(2, true), part(3, false)]
    await write('What is new?')
    line.does({ do: 'read' })
    await after(500)
    expect(phone.asked).toEqual([{ back: 0 }])
    expect(told()).toContain('Row 1')
    expect(told()).toMatch(/more below that you have not seen.*all = true/)
    line.does({ do: 'read', all: true })
    await after(500)
    expect(phone.asked).toHaveLength(3)
    expect(told()).toContain('<text>\nRow 2\nRow 3\n</text>')
    expect(told()).toContain('That is the end of it.')
  })

  it('a long page that came at once is given in pieces, without asking the phone for it again', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => `Row ${i + 1} ${'x'.repeat(40)}`)
    phone.gives = [{ ok: true, lines, more: false, above: false, back: 0, went: 0 }]
    await write('What is new?')
    const all: string[] = []
    for (let i = 0; i < 3; i++) {
      line.does({ do: 'read' })
      await after(500)
      const text = /<text>\n([^]*)\n<\/text>/.exec(told())?.[1] ?? ''
      expect(text.length).toBeLessThan(7_100)
      all.push(...text.split('\n'))
      if (told().includes('That is the end of it.')) break
    }
    expect(all).toEqual(lines)
    expect(phone.asked).toHaveLength(1)
    expect(phone.enough).toEqual([6_000])
  })

  it('what was read for the wish before is not read again while the screen shows the same', async () => {
    await write('Which was my fastest run?')
    line.does({ do: 'read', all: true })
    await after(500)
    line.on.onDone('The one on 14 May.')
    phone.still = true
    await write('And the slowest?')
    line.does({ do: 'read', all: true })
    await after(500)
    expect(phone.asked).toHaveLength(1)
    expect(told()).toContain(phone.rows.join('\n'))
    line.on.onDone('The one on 19 May.')
    // Something else is there now, or it is long ago.
    phone.still = false
    await write('And the first?')
    line.does({ do: 'read', all: true })
    await after(500)
    expect(phone.asked).toHaveLength(2)
    line.on.onDone('The one on 12 May.')
    phone.still = true
    await after(150_000)
    const { looked } = phone
    await write('And the last?')
    line.does({ do: 'read', all: true })
    await after(500)
    expect(phone.asked).toHaveLength(3)
    expect(phone.looked).toBe(looked)
  })

  describe('an old search is still in a field', () => {
    beforeEach(() => void (phone.search = 'invoice'))

    it('Gemini sees it, and what it reads there comes with a warning', async () => {
      await write('Any mail from today?')
      line.does({ do: 'read' })
      await after(500)
      expect(line.last()?.names).toMatchObject({ names: expect.arrayContaining(['Search in mail (text field, “invoice” is in it)']) })
      expect(told()).toMatch(/“invoice” is in the field “Search in mail”.*all the rest is hidden/)
      line.does({ do: 'write', field: 'Search in mail', text: '', enter: false, replace: false }, { do: 'read' })
      await after(5_000)
      expect(program.others.at(-1)).toBe('Search in mail:  (replace)')
      expect(told()).toContain('Emptied “Search in mail”')
      expect(told()).not.toContain('is hidden')
      line.on.onDone('Two.')
      expect(state()).toMatchObject({ kind: 'done', done: expect.arrayContaining([VOICE_TEXT.emptied('Search in mail')]) })
    })

    it('it says that there is none: nobody hears that, and it is told what hides the rest', async () => {
      await write('Any mail from today?')
      expect(line.on.doubts?.()).toBe(true)
      expect(line.on.onGivesUp?.('You have no mail from today.')).toBe(true)
      await after(500)
      expect(told()).toMatch(/You said: “You have no mail from today.”.*The person has not heard that/)
      expect(told()).toContain('all the rest is hidden')
      expect(phone.asked).toEqual([])
      // It was looked at, so the next no is one.
      expect(line.on.doubts?.()).toBe(false)
    })

    it('it asks what else there is to try, and hears of that first', async () => {
      await write('Any mail from today?')
      line.does({ do: 'stuck' })
      await after(500)
      expect(told()).toContain('all the rest is hidden')
      expect(phone.asked).toEqual([])
      line.does({ do: 'stuck' })
      await after(500)
      expect(told()).toContain('You have not read this screen yet')
    })

    it('what was written for this very wish is no old search', async () => {
      await write('Is there a mail from Dana?')
      line.does({ do: 'write', field: 'Search in mail', text: 'Dana', enter: false, replace: false }, { do: 'read' })
      await after(5_000)
      expect(told()).not.toContain('is hidden')
      expect(line.on.doubts?.()).toBe(false)
    })
  })

  describe('a question about all of a list', () => {
    const mail = (from: number, n: number) => Array.from({ length: n }, (_, i) => `Person ${from + i} · Subject ${from + i} · 27 Dec`)
    const wants = 'תן לי סיכום של המיילים החשובים מהשבוע'

    it('it opens the app and answers at once: nobody hears it, and it reads the whole list first', async () => {
      await write(wants)
      line.press('Mail')
      await after(3_000)
      expect(line.on.early?.()).toBe(true)
      phone.gives = [{ ok: true, lines: mail(1, 9), more: true, above: false, back: 0, went: 3 }, { ok: true, lines: mail(10, 9), more: false, above: false, back: 0, went: 2 }]
      expect(line.on.onGivesUp?.('There is one, from Person 1.')).toBe(true)
      await after(500)
      expect(line.last()?.how).toBe('ask')
      expect(told()).toContain('had not looked at everything yet')
      expect(told()).toContain(wants)
      expect(told()).toContain('Person 1 · Subject 1')
      expect(told()).toContain('Person 18 · Subject 18')
      expect(told()).toMatch(/exactly as they stand there/)
      // Whatever it says now is its answer.
      expect(line.on.early?.()).toBe(false)
      line.on.onDone('There are three.')
      expect(state()).toMatchObject({ kind: 'done', said: 'There are three.' })
    })

    it('the same when it has read only the beginning, and not when it knows all of it', async () => {
      phone.gives = [{ ok: true, lines: mail(1, 9), more: true, above: false, back: 0, went: 3 }, { ok: true, lines: mail(10, 3), more: false, above: false, back: 0, went: 1 }]
      await write('What were the important mails this week?')
      line.does({ do: 'read' })
      await after(500)
      expect(line.on.early?.()).toBe(true)
      expect(line.on.onGivesUp?.('One, from Person 1.')).toBe(true)
      await after(500)
      expect(told()).toContain('Person 12')
      expect(told()).not.toContain('Person 9 ·')
      await write('And how many were there?')
      phone.gives = [{ ok: true, lines: mail(1, 4), more: false, above: false, back: 0, went: 0 }]
      line.does({ do: 'read' })
      await after(500)
      expect(line.on.early?.()).toBe(false)
    })

    it('an answer from the names on the screen is one too, and what everybody knows is not', async () => {
      control.talk()
      await after(0)
      control.sound(new Uint8Array(1_280))
      control.finish()
      line.on.onHeard('how many settings are there in all')
      expect(line.on.early?.()).toBe(true)
      expect(line.on.early?.('There are 10,080 minutes in a week.')).toBe(false)
      expect(line.on.early?.('Two: Settings, and Mail. No, Help too.')).toBe(true)
      expect(line.on.onGivesUp?.('Two: Settings, and Mail. No, Help too.')).toBe(true)
      await after(500)
      expect(told()).toContain(phone.rows[0])
    })

    it('anything else it answers as soon as it can, and so does whoever cannot read', async () => {
      for (const words of ['Is there a mail from Dana?', 'מתי הפגישה עם נועה', 'What does the last one say?']) {
        await write(words)
        line.press('Mail')
        await after(3_000)
        expect(line.on.early?.(), words).toBe(false)
        control.write('')
      }
      await write('How much battery is left?')
      line.does({ do: 'device', what: 'battery', value: '' })
      await after(500)
      expect(line.on.early?.()).toBe(false)
      phone.read = undefined as never
      await write('Sum up my mail')
      line.press('Mail')
      await after(3_000)
      expect(line.on.early?.()).toBe(false)
    })

    it('“all of them” in something to do is no question: that it is done they hear at once', async () => {
      await write('turn off all the alarms')
      line.press('Settings')
      await after(3_000)
      expect(line.on.early?.('All of them are off now.')).toBe(false)
      expect(line.on.early?.('Only Display and Bluetooth are there.')).toBe(true)
    })

    it('a button that stands in every row is not read out, and a short row is', async () => {
      const things = phone.things.bind(phone)
      phone.things = () => [...things(), ...[20, 21, 22].map((id) => ({ id, name: 'Add star', x: 1, y: id }))]
      phone.gives = [{ ok: true, lines: ['Dana · Hello', 'Add star', 'Noa · Bye', 'Add star', 'OK', '12', 'Add star'], more: false, above: false, back: 0, went: 0 }]
      await write('What is new?')
      line.does({ do: 'read' })
      await after(500)
      expect(told()).toContain('Dana · Hello\nNoa · Bye\nOK\n12\n')
      expect(told()).not.toContain('Add star\n')
    })
  })

  describe('they hold a button while they talk', () => {
    const times: Record<string, unknown>[] = []
    const words: VoiceSaid[] = []
    let held = true
    beforeEach(() => {
      held = true
      times.length = words.length = 0
      Object.assign(phone, { held: () => held, times: (t: Record<string, unknown>) => times.push(t), words: (w: VoiceSaid) => words.push(w) })
    })
    const loud = new Uint8Array(new Int16Array(16_000).fill(6_000).buffer)
    const say = async (text: string, sound = loud) => {
      control.talk()
      await after(0)
      control.sound(sound)
      control.finish()
      if (text) line.on.onHeard(text)
    }

    it('it says nothing: it is told that this was for it, and then does it', async () => {
      await say('תפתח את ההגדרות')
      line.on.onDone('')
      await after(100)
      expect(line.last()?.how).toBe('ask')
      expect(told()).toContain('held a button to say that to you')
      expect(told()).toContain('תפתח את ההגדרות')
      expect(state()).toMatchObject({ kind: 'working', heard: 'תפתח את ההגדרות' })
      line.press('Settings')
      await after(2_000)
      expect(phone.pressed).toEqual(['Settings'])
      line.on.onDone('Done')
      await after(4_000)
      expect(times).toMatchObject([{ kind: 'quick', mute: true, script: 'hebrew', spoke: 1_000, out: 'done' }])
      expect(times[0]?.['loud']).toBeGreaterThan(50)
      expect(words).toEqual([{ heard: 'תפתח את ההגדרות', by: 'said', out: 'done', steps: ['asked again, it had said nothing', 'press Settings'], said: '' }])
    })

    it('nothing again: they see that it did not catch that, and it is written down', async () => {
      await say('Привет')
      line.on.onDone('')
      await after(100)
      line.on.onDone('')
      expect(phone.lost).toEqual(['Привет'])
      expect(times).toMatchObject([{ kind: 'heard', out: 'silent', script: 'foreign', mute: true }])
      expect(words).toMatchObject([{ heard: 'Привет', out: 'silent' }])
      expect(line.sent.filter((s) => s.how === 'ask')).toHaveLength(1)
    })

    it('no word was found in it: it is asked again only when somebody spoke', async () => {
      await say('', new Uint8Array(32_000))
      line.on.onDone('')
      await after(100)
      expect(line.last()?.how).toBe('talk')
      expect(phone.lost).toEqual([''])
      await say('')
      line.on.onDone('')
      await after(100)
      expect(line.last()?.how).toBe('ask')
      line.on.onDone('Say that again, please.')
      expect(state()).toMatchObject({ kind: 'note', text: 'Say that again, please.' })
      expect(times.map((t) => t['out'])).toEqual(['silent', 'words'])
    })

    it('what they take back is counted, and in free talk nothing that was said in the room is written down', async () => {
      control.talk()
      await after(0)
      control.sound(loud)
      line.on.onHeard('open the')
      control.unsay()
      expect(times).toMatchObject([{ kind: 'heard', out: 'cancelled', script: 'english' }])
      expect(words).toMatchObject([{ heard: 'open the', out: 'cancelled' }])
      held = false
      await say('what is for dinner')
      line.on.onDone('')
      await after(100)
      expect(line.last()?.how).toBe('talk')
      expect(times).toHaveLength(2)
      expect(words).toHaveLength(1)
    })

    it('the words tell what was done, what did not work and what it read, but never what goes into a secret field', async () => {
      phone.search = ''
      await write('Which was my best run?')
      line.press('Nowhere')
      await after(8_000)
      line.does({ do: 'write', field: 'Password', text: 'hunter2', enter: false, replace: false })
      await after(3_000)
      line.does({ do: 'read' })
      await after(500)
      line.on.onForeign?.('Это был второй.')
      line.on.onDone('The one on 14 May.')
      await after(4_000)
      const [w] = words
      expect(w).toMatchObject({ heard: 'Which was my best run?', by: 'wrote', said: 'The one on 14 May.' })
      expect(w?.steps[0]).toBe('press Nowhere')
      expect(w?.steps[1]).toMatch(/^did not work: There is no button/)
      expect(w?.steps.join('\n')).toContain('write Password •••')
      expect(JSON.stringify(words)).not.toContain('hunter2')
      expect(w?.steps.find((s) => s.startsWith('read:'))).toContain('14 May · 5.0 km')
      expect(w?.steps.at(-1)).toBe('other language: Это был второй.')
    })
  })

  it('a no is doubted while there is more that it has not read, and then that is read', async () => {
    phone.gives = [{ ok: true, lines: ['Dana'], more: true, above: false, back: 0, went: 3 }, { ok: true, lines: ['Noa'], more: false, above: false, back: 0, went: 1 }]
    await write('Is there anything from Noa?')
    expect(line.on.doubts?.()).toBe(false)
    line.does({ do: 'read' })
    await after(500)
    expect(line.on.doubts?.()).toBe(true)
    expect(line.on.onGivesUp?.('No, there is nothing from Noa.')).toBe(true)
    await after(500)
    expect(told()).toContain('There was more that you had not read yet.')
    expect(told()).toContain('Noa')
    expect(line.on.doubts?.()).toBe(false)
  })

  it('nothing at all is written only in a search field', async () => {
    phone.search = ''
    await write('Write nothing')
    phone.things = () => [{ id: 1, name: 'Message', x: 1, y: 1, field: true }]
    line.does({ do: 'write', field: 'Message', text: '', enter: false, replace: true })
    await after(3_000)
    expect(told()).toContain('There was no text to write.')
  })

  it('a name that is somewhere on the page already is gone to at once', async () => {
    const went: [boolean, string | undefined][] = []
    phone.further = async (_seen, down, _over, name) => {
      went.push([down, name])
      if (name !== 'Export') return down
      phone.things = () => [{ id: 1, name: 'Export', x: 1, y: 1 }]
      return 'there'
    }
    await write('Export it')
    line.press('double-click Export')
    await after(5_000)
    expect(went).toEqual([[true, 'Export']])
    expect(phone.pressed).toEqual(['Export'])
  })

  it('goes back up in one go when the list can do that, and then down', async () => {
    const went: boolean[] = []
    phone.gives = [{ ok: true, lines: ['Row'], more: false, above: false, back: 0, went: 12 }]
    phone.further = async (_seen, down) => {
      went.push(down)
      if (!down) return 'top'
      phone.things = () => [{ id: 1, name: 'Far', x: 1, y: 1 }]
      return true
    }
    await write('Press far')
    line.does({ do: 'read' })
    await after(500)
    line.press('Far')
    await after(8_000)
    expect(went).toEqual([false, true])
    expect(phone.pressed).toEqual(['Far'])
  })

  it('on another screen than the one where it went down, it still looks further down', async () => {
    const went: boolean[] = []
    phone.further = async (_seen, down) => {
      went.push(down)
      // Nothing is above it here.
      if (!down) return false
      phone.things = () => [{ id: 1, name: 'Far', x: 1, y: 1 }]
      return true
    }
    await write('Press far')
    line.does({ do: 'scroll', down: true }, { do: 'press', name: 'Far' })
    await after(8_000)
    expect(went).toEqual([false, true])
    expect(phone.pressed).toEqual(['Far'])
  })

  it('waits while they write or talk', async () => {
    await write('Which was my fastest run?')
    control.fieldOpened()
    line.does({ do: 'read' })
    await after(500)
    expect(phone.asked).toEqual([])
    control.fieldClosed()
    await after(500)
    expect(phone.asked).toHaveLength(1)
  })

  it('before it gives up the screen is read for it, then it is told where else to look, and only then it may say so', async () => {
    await write('Which was my fastest run?')
    line.does({ do: 'stuck' })
    await after(500)
    expect(told()).toMatch(/You have not read this screen yet/)
    expect(told()).toContain('24:10')
    line.does({ do: 'stuck' })
    await after(500)
    expect(phone.asked).toHaveLength(1)
    expect(told()).toMatch(/another place: another tab/)
    line.does({ do: 'stuck' })
    await after(500)
    expect(told()).toMatch(/in one short sentence where you have looked/)
  })

  it('it opened the app and says that it cannot see that: nobody hears it, and what is written there is read', async () => {
    await write('Open GoStrich, which was my fastest run?')
    line.does({ do: 'open', program: 'GoStrich' })
    await after(8_000)
    expect(line.on.onGivesUp?.('I can’t see your runs.')).toBe(true)
    await after(500)
    expect(line.last()?.how).toBe('ask')
    expect(told()).toContain('The person has not heard that.')
    expect(told()).toContain('24:10')
    // Only once: after that it is the truth.
    expect(line.on.onGivesUp?.('I can’t find it.')).toBe(false)
  })

  it('the same for something that was only said, but not when they were asked something, and not for an app that is not there', async () => {
    control.talk()
    await after(0)
    line.on.onHeard('Which was my slowest run?')
    control.finish()
    expect(line.on.onGivesUp?.('I cannot see that.')).toBe(true)
    await after(500)
    expect(phone.asked).toEqual([])
    expect(told()).toMatch(/Which was my slowest run\?.*\n[^]*Call read/)
    line.does({ do: 'read' })
    await after(500)
    line.on.onDone('The one on 19 May.')
    expect(state()).toMatchObject({ kind: 'done', said: 'The one on 19 May.' })

    phone.refuses = [{ ok: false, why: 'missing', text: 'No', told: 'There is none.' }]
    await write('Open Banking')
    line.does({ do: 'open', program: 'Banking' })
    await after(500)
    expect(line.on.onGivesUp?.('I could not find it.')).toBe(false)
  })

  it('names that come near: its question is heard, and is not taken for giving up', async () => {
    phone.refuses = [{ ok: false, why: 'missing', text: 'No', told: 'These sound like it: “Waze”.', near: true }]
    await write('Open Ways')
    line.does({ do: 'open', program: 'Ways' })
    await after(500)
    expect(told()).toContain('“Waze”')
    const sent = line.sent.length
    line.on.onSpeaks()
    line.on.onDone('Did you mean Waze?')
    await after(500)
    expect(line.sent).toHaveLength(sent)
    expect(state()).toMatchObject({ kind: 'note', text: 'Did you mean Waze?' })
  })

  it('a phone that cannot read goes on with the names, and one that was touched ends it', async () => {
    phone.gives = [{ ok: false, why: 'x', ends: false }, { ok: false, why: VOICE_TEXT.phoneTouched, ends: true }]
    await write('Which was my fastest run?')
    line.does({ do: 'read' })
    await after(500)
    expect(told()).toContain('could not be read')
    line.does({ do: 'read' })
    await after(500)
    expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.phoneTouched })
  })

  it('a page that Android hides is told as that, is not read, and a no is not doubted there', async () => {
    const times: VoiceTime[] = []
    phone.times = (t) => times.push(t)
    phone.hides = true
    await write('Which network am I on?')
    line.does({ do: 'read' })
    await after(500)
    expect(told()).toContain('Android hides it from every app')
    expect(told()).not.toContain('it may be a picture')
    expect(phone.asked).toEqual([])
    line.on.onDone('Android hides this page from me. It is open for you.')
    await after(3_000)
    expect(state()).toMatchObject({ kind: 'note', text: 'Android hides this page from me. It is open for you.' })
    expect(times).toEqual([expect.objectContaining({ hidden: 1 })])
  })

  it('what it read, and what was not there, is counted without a word', async () => {
    const times: unknown[] = []
    phone.times = (t) => times.push(t)
    await write('Which was my fastest run?')
    line.press('Nowhere')
    await after(8_000)
    line.does({ do: 'read' })
    await after(500)
    line.on.onDone('That one.')
    await after(3_000)
    expect(times).toEqual([expect.objectContaining({ lost: 'press', reads: 1, stuck: 0, rounds: 3, letters: phone.rows.join('\n').length + 1, slow: expect.any(Number) })])
    expect(times[0]).not.toHaveProperty('asked')
  })

  it('with somebody who sees the screen, that one takes over instead', async () => {
    control.ended('')
    program = new Program()
    control = new VoiceControl(program, (on) => (line = new Line(on)))
    control.start()
    await after(3_000)
    await write('Which was my fastest run?')
    expect(line.on.onGivesUp?.('I cannot see that.')).toBe(true)
    await after(500)
    expect(told()).toContain('Call hand_over now')
  })
})

describe('it says that it will do something', () => {
  const goesOn = (...steps: VoiceStep[]) => line.on.onSteps({ id: 'late', steps, more: true })

  it('and does it after that: the request goes on where it was, and is done once', async () => {
    await write('How full is the battery?')
    line.press('Settings')
    await after(500)
    line.on.onDone('Your battery, of course.')
    expect(state()).toMatchObject({ kind: 'done', done: ['Settings'], said: 'Your battery, of course.' })
    goesOn({ do: 'press', name: 'Display' })
    await after(500)
    expect(state()).toMatchObject({ kind: 'working', heard: 'How full is the battery?' })
    expect(program.pressed).toHaveLength(2)
    expect(line.last()).toMatchObject({ how: 'answer' })
    line.on.onDone('It is at 80 percent.')
    expect(state()).toMatchObject({ kind: 'done', said: 'It is at 80 percent.' })
    expect((state() as { done: string[] }).done).toHaveLength(2)
  })

  it('but a request that was stopped, or that something else came after, is over', async () => {
    await write('open settings')
    line.press('Settings')
    await after(500)
    await write('stop')
    goesOn({ do: 'press', name: 'Mail' })
    await after(500)
    expect(program.pressed).toEqual(['Settings'])
    expect(line.last()?.text).toContain('That request is over')
    await write('open settings')
    line.on.onDone('Done')
    control.talk()
    goesOn({ do: 'press', name: 'Mail' })
    await after(500)
    expect(program.pressed).toEqual(['Settings'])
  })

  it('and does nothing: it is asked to do it, twice at most, and the person need not say “go on”', async () => {
    await write('How full is the battery?')
    expect(line.on.promises?.('Let me check the battery.')).toBe(true)
    expect(line.on.onPromises?.('Let me check the battery.')).toBe(true)
    await after(50)
    expect(line.last()).toMatchObject({ how: 'ask' })
    expect(line.last()?.text).toMatch(/You said: “Let me check the battery\.”.*nothing was done.*The person asked: “How full is the battery\?”[^]*Do it now, with a call/)
    expect(state()).toMatchObject({ kind: 'working' })
    expect(line.on.onPromises?.('One moment.')).toBe(true)
    expect(line.on.onPromises?.('One moment.')).toBe(false)
  })

  it('the same when it was said aloud, and Gemini had done nothing for it yet', async () => {
    control.talk()
    await after(50)
    control.finish()
    line.on.onHeard('How full is the battery?')
    line.on.onSound?.(new Uint8Array(480))
    expect(line.on.onPromises?.('Let me check the battery.')).toBe(true)
    await after(50)
    expect(line.last()?.text).toContain('The person asked: “How full is the battery?”')
    expect(state()).toMatchObject({ kind: 'working', heard: 'How full is the battery?' })
  })

  describe('with an assistant beside it', () => {
    let busy: boolean
    let got: string[]
    beforeEach(async () => {
      control.ended('')
      program = new Program()
      ;[busy, got] = [true, []]
      const beside: Beside = {
        begin: async (wish) => (got.push(`begin ${wish}`), 'It is on it.'),
        tell: async (text) => (got.push(`tell ${text}`), 'It was told.'),
        status: () => '',
        busy: () => busy,
        stop: () => false,
        waits: () => null,
        answer: () => null,
        lost: () => undefined
      }
      Object.assign(program, { whole: true, beside })
      control = new VoiceControl(program, (on) => (line = new Line(on)))
      control.start()
      await after(3_000)
    })

    it('“it will be passed to the assistant” is a promise too: it is asked for the call, and then Celeste passes it on itself', async () => {
      await write('Sharpen the photos too')
      const says = 'It will be passed to the assistant, since it does the photos.'
      expect(line.on.promises?.(says)).toBe(true)
      expect(line.on.onPromises?.(says)).toBe(true)
      await after(50)
      expect(line.last()?.text).toContain('only with tell_assistant')
      expect(got).toEqual([])
      expect(line.on.onPromises?.(says)).toBe(true)
      await after(50)
      expect(got).toEqual(['tell Sharpen the photos too'])
      expect(state()).toMatchObject({ kind: 'note', text: VOICE_TEXT.passedOn })
    })

    it('with nobody at work that is a new task, and an answer about what was passed on before is only an answer', async () => {
      busy = false
      await write('Sort my photos by year')
      for (let i = 0; i < 2; i++) (line.on.onPromises?.('I’ll pass that on.'), await after(50))
      expect(got).toEqual(['begin Sort my photos by year'])
      await write('What did you tell it?')
      expect(line.on.promises?.('I told the assistant to sort the photos.')).toBe(false)
    })

    it('“I am still looking” is true only while it is at work', async () => {
      await write('How is it going?')
      expect(line.on.promises?.('I’m continuing to check.')).toBe(false)
      busy = false
      expect(line.on.promises?.('I’m continuing to check.')).toBe(true)
    })

    it('what is said into something else gets there as well', async () => {
      await write('open settings')
      line.press('Settings')
      control.talk()
      await after(50)
      control.finish()
      line.on.onHeard('and make them black and white')
      line.on.onDone('I’ll let the assistant know.')
      await after(50)
      expect(got).toEqual(['tell and make them black and white'])
    })
  })

  it('“Opening it” after something was opened is the end, and so is what it says about a big task', async () => {
    await write('open settings')
    expect(line.on.promises?.('Opening the settings.')).toBe(true)
    line.press('Settings')
    await after(500)
    expect(line.on.promises?.('Opening the settings.')).toBe(false)
  })
})

describe('what belongs to the phone itself', () => {
  let times: Record<string, unknown>[]
  beforeEach(async () => {
    control.ended('')
    program = new Program()
    times = []
    Object.assign(program, { whole: true, device: 'phone', times: (t: Record<string, unknown>) => times.push(t) })
    control = new VoiceControl(program, (on) => (line = new Line(on)))
    control.start()
    await after(3_000)
  })
  const device = (what: string, value = '') => line.does({ do: 'device', what, value })

  it('is asked at once, and Gemini gets the answer without all that is on the screen', async () => {
    await write('How full is the battery?')
    device('battery')
    await after(300)
    expect(program.asks).toEqual([{ what: 'battery' }])
    expect(line.last()).toMatchObject({ how: 'answer', text: expect.stringMatching(/^The battery is at 80 percent, and it is not charging\./) })
    expect(line.last()?.text).not.toContain('SCREEN')
    expect(state()).toMatchObject({ kind: 'working', done: ['battery 80%'] })
    line.on.onDone('80 percent.')
    expect(state()).toMatchObject({ kind: 'done', said: '80 percent.' })
  })

  it('goes together with other steps, and a page of the settings is waited for and told', async () => {
    await write('Dark mode off, and the volume at 30')
    program.facts = { volume: 30 }
    line.does({ do: 'device', what: 'volume', value: '30' }, { do: 'device', what: 'settings', value: 'display' }, { do: 'press', name: 'turn off Dark mode' })
    await after(3_000)
    expect(program.asks).toEqual([{ what: 'volume', to: 30 }, { what: 'settings', to: 'display' }])
    expect(program.pressed).toEqual(['Dark mode'])
    expect(state()).toMatchObject({ done: ['volume 30', 'opened the settings: display', 'Dark mode (off)'] })
    expect(line.last()?.text).toMatch(/The volume is 30 of 100 now[^]*settings are open at the page “display”[^]*SCREEN/)
  })

  it('what makes no sense, or cannot be done, is told with another way', async () => {
    await write('Set a timer')
    device('timer')
    await after(300)
    expect(program.asks).toEqual([])
    expect(line.last()?.text).toContain('If the person did not say how long, ask them.')
    program.refuses = [{ ok: false, why: 'missing', text: VOICE_TEXT.notDevice, told: 'Go another way.' }]
    device('flashlight', 'on')
    await after(300)
    expect(line.last()?.text).toContain('Go another way.')
    // It came back without what was asked for.
    program.facts = {}
    device('battery')
    await after(300)
    expect(line.last()?.text).toContain('Go the way through the settings instead.')
  })

  it('is written down in numbers: the voice, the tokens, and what came after the end', async () => {
    await write('How full is the battery?')
    line.used = 1_000
    device('battery')
    await after(300)
    line.on.onSpeaks()
    line.on.onSound?.(new Uint8Array(4_800))
    await after(100)
    line.on.onDone('80 percent.')
    expect(times).toEqual([])
    line.on.onSound?.(new Uint8Array(9_600))
    // Google tells how many tokens that was when all of it would have been heard.
    await after(2_900)
    expect(times).toEqual([])
    line.used = 1_500
    await after(400)
    expect(times).toMatchObject([{ tokens: 1_500, voice: expect.any(Number), talked: 300, late: 1, device: 1, empty: 0, promised: 0, more: false, skill: null, out: 'done' }])
    expect(times[0]).not.toHaveProperty('used')
    expect(times[0]?.['end']).toBeLessThan(1_000)
    // The next one is counted from there, and one that goes on is one line and not two.
    await write('And the storage?')
    line.on.onDone('Let me see, of course.')
    line.on.onSteps({ id: 'late', steps: [{ do: 'device', what: 'storage', value: '' }], more: true })
    await after(300)
    line.on.onDone('41 GB.')
    control.ended('')
    expect(times).toHaveLength(2)
    expect(times[1]).toMatchObject({ tokens: 0, more: true })
  })
})
