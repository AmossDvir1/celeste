/*
 * Voice control (docs/plans/VOICE_CONTROL_PLAN.md): the person says or writes what they want, Gemini works out the way there, and it is done step
 * by step: press, write in a field, scroll, press keys. After every step it is told what is on the screen now, until it says that it is finished.
 * This file is one go, from Start to Stop. It decides what is done and when, and what the bar says. It does not touch the computer by itself:
 * `Hands` does, and asks the person before something like Send, whatever is decided here.
 *
 * - A new command drops what is left of the one before. While somebody talks, what is being done waits: it is dropped when they want something else, and
 *   goes on when that was not for Celeste, or was no voice at all.
 * - Nothing is pressed while the person writes in the bar's field: a press would take the keyboard away in the middle of a word.
 * - A name that is not on the screen is never guessed at. When several things have the name that the person said, they say which.
 * - A question on the bar can be answered there, with the voice, or in writing. Only words that were said after it came up are an answer to it, and only
 *   when somebody was heard to say them. Whatever else they want is a no.
 * - With an assistant that works beside it (`Beside`), what is big goes to that one, and this goes on being there for quick things. What there is to tell
 *   about the big task is told when nobody talks and nothing is being done.
 */

import { MEDIA_KEYS, type Deed, type NamedThing, type NamesResult } from '@shared/desktop'
import { asksByName, CLOSES_OPEN, decided, fullNames, looksForSomething, matchName, meansStop, namesForModel, onTabs, sameName, sameScreen, saysYes, shownName, turns, VOICE_LIMITS, VOICE_TEXT, voiceKeys, withoutThinking, wordsToShow, type VoiceKeys, type VoiceMatch, type VoiceQuestion, type VoiceState } from '@shared/voice'
import type { Pressed } from '../desktop/control'
import type { LiveCall, LiveEvents, LiveLink, Scene, Words } from './live'
import { NewsQueue } from './news'
import { Past } from './past'
import { bothWays } from './talker'

type Seen = Extract<NamesResult, { ok: true }>

/** An assistant that does the big things, while the quick ones go on (section 20 of the plan). The answers are for Gemini. */
export interface Beside {
  /** Gives it a big task. `now`: more about this wish, in lines for the assistant. What was said before goes along by itself (`Past`). */
  begin(wish: string, now?: string[]): Promise<string>
  /** Something about the task that it is doing. */
  tell(text: string, now?: string[]): Promise<string>
  /** How it stands, in lines for Gemini, or ''. */
  status(): string
  /** Whether it is at work now. */
  busy(): boolean
  /** They want it to stop. False when there was nothing to stop. */
  stop(): boolean
  /** Its question that waits for the person, and their answer to that. Gives why that was none, or null. */
  waits(): VoiceQuestion | null
  answer(id: string, heard: string, called?: string): string | null
  /** Gemini cannot be reached any more: the assistant is still there, and what they write goes to it. */
  lost(why: string): void
}

/** What voice control works with: this computer's mouse and keyboard, or a phone's screen (phone-hands.ts). */
export interface Hands {
  /** It has the whole computer, and not one window: whatever is in front is what can be pressed. */
  whole?: boolean
  beside?: Beside
  /** What can be pressed now. `begins`: a new command, so the window comes to the front first. */
  /** `light`: with the whole computer only the beginning, and nothing is read. */
  names(begins: boolean, light?: boolean): Promise<NamesResult>
  /** Its keys, when they are not those of a keyboard. */
  keys?(keys: string): VoiceKeys
  /** Does one thing with something out of the list it was found in, after asking the person when that is needed. Nothing is done once `over` is aborted. */
  act(deed: Deed, seen: Seen, over: AbortSignal): Promise<Pressed>
  /** On a phone most of a list lies below what is shown: goes on in it, to look for a name there. False: that was the end of it. */
  further?(seen: Seen, down: boolean, over: AbortSignal): Promise<boolean>
  show(state: VoiceState): void
  /** Puts the cursor in the field. `back`: after a command, and only if the person is still at their window. */
  field(back: boolean): void
  /** Ends it all. `ended` is called from there. */
  end(why: string): void
  /** Passes the whole command on to an assistant that sees the window, after asking the person. True: it is over here. Not there when nobody can take it. */
  hand?(text: string, now?: string[]): Promise<boolean>
  /** What was said since Start. */
  past?: Past
  /** What Gemini is told about files that wait for the next command, or ''. It cannot use them itself. */
  files?(): string
  /** Whether it can be talked to now. Then the cursor does not go to the field by itself: nothing is pressed while that is open. */
  talks?(): boolean
  /** Closes the field, unless something is written in it. */
  leaveField?(): void
  /** Whether it speaks. Then it asks its questions aloud too. */
  aloud?(): boolean
  /** Its voice. */
  sound?(piece: Uint8Array): void
  /** Somebody spoke, and there was not one word in it. */
  noise?(): void
}

type Limits = { [K in 'maxWritten' | 'maxClicks' | 'appearMs' | 'askMs' | 'changeMs' | 'changeAgainMs' | 'resultsMs' | 'stillMs' | 'idleMs' | 'graceMs']: number }

/** How often one command is asked about again when it gives up. */
const MOST_ASKS = 2
/** How often one command may name something that is not there. */
const MOST_MISSES = 6
/** What has to be told waits so long after all is quiet: often they go on talking. */
const QUIET_MS = 600
/** With the whole computer: how long a window in front may take to show anything, before Gemini is asked without its names. */
const SOON_MS = 500
/** How long a name may take to come by itself, before it is looked for further down, and how many times it goes on. */
const FURTHER = { afterMs: 250, times: 6 }
/** How long the switch of a row may come after the row. */
const SWITCH_MS = 300
/** Between two looks at the screen. */
const LOOK_MS = 60
/** How old the list may be that Gemini was asked with, for the first press. Whether the thing is still in its place is asked before the click. */
const KNOWN_MS = 15_000
/** A program made with web technology lists its buttons only when somebody asks, and then takes up to a second and a half for it. */
const GROW = { everyMs: 400, sameTimes: 4, atMostMs: 8_000 }

const REMINDER = 'If part of the request is left, go on now with all the steps that are left. If not, say “Done”.'
const theyAsked = (c: Command) => (c.text ? `The person asked: “${c.text}”. ` : '')
const soFar = (c: Command) => (c.done.length ? `Done so far: ${c.done.join(', ')}. ` : 'Nothing of it is done yet. ')

/** The longest text for a field. */
const MOST_WRITTEN = 1_000
const clean = (s: string) => withoutThinking(s).replace(/\s+/g, ' ').trim()
/** The question as the bar shows it. */
const asks = (q: Question) => q.text ?? VOICE_TEXT.ask(q.name)
/** Why nothing can be found in the window. */
const blind = (seen: NamesResult) => (seen.ok ? VOICE_TEXT.unreadable : (seen.why ?? (seen.admin ? VOICE_TEXT.admin : VOICE_TEXT.unreadable)))

interface Command {
  /** What the person wrote or said. */
  text: string
  /** What was done, for the bar. */
  done: string[]
  presses: number
  pressedAt: number
  asks: number
  misses: number
  /** One answer can hold several calls. They are done one after another, and when one does not work, the ones after it are left. */
  turn: Promise<void>
  calls: number
  failed: boolean
  /** Why it may not be finished although Gemini has stopped: a name was not there, or it went back and cannot see where it ended up. */
  left: 'missing' | 'back' | null
  /** Why the last name was not pressed, for the person. */
  why: string
  /** What Gemini was asked with last: nothing was done since, so it need not be read again. */
  known: { seen: NamesResult; at: number } | null
  /** Aborted when it is over. */
  over: AbortController
  /** It was said, and not written. */
  spoke: boolean
  /** It was said, and nothing was done for it yet: the window may not be in front. */
  begins: boolean
  /** Somebody has talked since Gemini was asked, and it knows nothing of this command any more. */
  cut: boolean
  /** What it has to be told when they have finished talking. */
  later: (() => void) | null
  /** It went to the assistant, or was the answer to its question. */
  passed: boolean
  /** The assistant's question that waited when they began with this. */
  asked: string | null
}

/** Somebody is talking, or has just finished and it is not known yet what they want. */
interface Spoken {
  text: string
  /** What was said while the names were still being read. Then null. */
  pieces: Uint8Array[] | null
  finished: boolean
  /** The names that Gemini has with it. */
  known?: { seen: NamesResult; at: number }
  /** The question that waited when they began: only that one is answered with this. */
  question: Question | null
  /** The same for one of the assistant's. */
  asked: string | null
}

interface Question {
  id: string
  name: string
  text?: string | undefined
  answer(yes: boolean): void
  /** The time to answer it does not run while they talk. */
  hold(): void
  arm(): void
}

/** Counts on over all of them, so an answer never fits a question of the time before. */
let questions = 0

export class VoiceControl {
  private readonly limits: Limits
  private readonly link: LiveLink
  private state: VoiceState = { kind: 'ready' }
  private command: Command | null = null
  private spoken: Spoken | null = null
  /** The field has the keyboard, and what waits until it has not. */
  private writing = false
  /** The names, read when they began to write. */
  private ahead: Promise<{ seen: NamesResult; at: number } | null> | null = null
  private readonly waiting = new Set<() => void>()
  private question: Question | null = null
  /** What Gemini was asked to say aloud, for as long as it does: a question, or something about a big task. */
  private telling: Question | 'news' | null = null
  private readonly queue = new NewsQueue()
  private readonly past: Past
  private still: () => boolean = () => true
  private quiet: ReturnType<typeof setTimeout> | undefined
  /** When something was last pressed for a command that is over. */
  private last = 0
  /** How many times it went on in the list that is on the screen. On another screen that is too many, and then the first step back up already finds the end. */
  private deep = 0
  private requests = 0
  private idle: ReturnType<typeof setTimeout> | undefined
  private grown: Promise<void> = Promise.resolve()
  private ending = false

  constructor(
    private readonly hands: Hands,
    link: (on: LiveEvents, recap: () => string) => LiveLink,
    limits: Partial<Limits> = {}
  ) {
    this.past = hands.past ?? new Past()
    this.limits = { ...VOICE_LIMITS, ...limits }
    this.link = link({
      onSteps: (call) => {
        // It was only to say something, or it crossed what they are saying now.
        if (this.telling || this.spoken?.pieces) return
        if (this.spoken && (this.answers(this.spoken, call) || !this.wants(this.spoken, call))) return
        const c = this.command
        if (!c) return
        if (!c.calls++) c.failed = false
        c.turn = c.turn.then(() => this.run(c, call)).finally(() => void c.calls--)
      },
      onSound: (piece) => {
        if (this.telling === 'news' ? !this.spoken && this.still() : this.telling ? this.telling === this.question : this.spoken || !this.command?.left) this.hands.sound?.(piece)
      },
      onHeard: (text) => {
        if (this.spoken) {
          // Those are the words before.
          if (this.spoken.pieces) return
          this.spoken.text = text
          return this.show()
        }
        if (!this.command) return
        this.command.text = text
        this.working(this.command)
      },
      onSpeaks: () => {
        const c = this.spoken || this.telling ? null : this.command
        // It gives up although a button was not there. Once it is asked right away, and later only when it has finished talking.
        if (c?.left === 'missing' && !c.asks) void this.askAgain(c)
      },
      onDone: (words) => {
        if (this.telling) {
          // The assistant knows what it said itself.
          if (this.telling === 'news') this.past.add('voice', wordsToShow(words) ?? '', true)
          this.telling = null
          return this.next()
        }
        if (this.spoken?.pieces) return
        if (this.spoken) return this.onlyWords(this.spoken, words)
        const c = this.command
        if (!c) return
        if (c.left) return void this.askAgain(c, words)
        const { text: heard, done, why } = c
        const said = wordsToShow(words)
        if (c.passed && !why) return this.endOf(c, { kind: 'note', text: said ?? VOICE_TEXT.passedOn, done })
        if (why || !done.length) return this.endOf(c, { kind: 'note', text: said ?? (why || VOICE_TEXT.nothingFits(heard)), done })
        this.endOf(c, { kind: 'done', heard, done, ...(said ? { said } : {}) })
      },
      onTrouble: ({ text, ends }) => {
        if (ends) return this.hands.beside ? this.hands.beside.lost(text) : this.hands.end(text)
        // The question is on the bar all the same.
        if (this.telling) return void (this.telling = null)
        const c = this.command
        const spoke = !!this.spoken
        this.spoken = null
        // Nobody knows what they said to it, so it waits on.
        if (this.question) return (this.question.arm(), this.show())
        if (!c && spoke) {
          this.show({ kind: 'note', text, done: [] })
          return this.next()
        }
        if (c) this.endOf(c, { kind: 'note', text, done: c.done, ...(c.done.length || c.spoke ? {} : { again: c.text }) })
      }
    }, () => this.past.recap())
  }

  /** Begins: the line is opened, the window comes to the front, and the cursor goes to the field. */
  start(): void {
    this.link.open()
    this.touch()
    const growing = this.grow()
    // With the whole computer any window can be in front in a moment, so there is no use in waiting for this one.
    if (!this.hands.whole) this.grown = growing
  }

  /** Reads the names until there are no more of them, so the first command does not find half a window. */
  private async grow(): Promise<void> {
    const count = (r: NamesResult) => (r.ok ? r.things.length : 0)
    const until = Date.now() + GROW.atMostMs
    const first = await this.hands.names(true)
    let before = count(first)
    if (this.ending) return
    // Better now than after they have thought of something to ask for.
    if (!first.ok && first.admin) this.note(VOICE_TEXT.admin)
    // With a wish that was written on the voice screen already, there is something to do first: nothing is pressed while the field is open.
    if (!this.command && !this.hands.talks?.()) this.hands.field(false)
    for (let same = 0; same < GROW.sameTimes && Date.now() < until && !this.ending; ) {
      await this.sleep(GROW.everyMs)
      if (this.ending) return
      const now = count(await this.hands.names(false))
      same = now === before ? same + 1 : 0
      before = now
    }
  }

  // --- what the person does ---------------------------------------------------------------------------

  /** A written sentence. What is left of the command before is dropped. */
  write(text: string): void {
    if (this.ending) return
    const said = text.replace(/\s+/g, ' ').trim().slice(0, this.limits.maxWritten)
    if (!said) return this.fieldClosed()
    this.queue.cut()
    if (meansStop(said) && this.stops()) return this.fieldClosed()
    const yes = this.question && decided(said, undefined, this.question.name)
    if (typeof yes === 'boolean') {
      this.fieldClosed()
      return this.answer(yes)
    }
    this.spoken = null
    this.drop()
    const c = this.newCommand(said)
    this.fieldClosed()
    this.working(c)
    void this.give(c)
  }

  /** They want it to stop, and that is what is being done for them now or, when that is nothing, the task of the assistant. */
  private stops(): boolean {
    const c = this.command
    if (c && !this.gave(c)) return (this.halt(c), true)
    if (!this.hands.beside?.stop()) return c ? (this.halt(c), true) : false
    this.drop()
    this.spoken = null
    this.touch()
    this.show({ kind: 'note', text: VOICE_TEXT.stopped, done: [] })
    return true
  }

  /** It was only passed on, and Gemini is just saying so: whoever says "stop" now means the task. */
  private gave(c: Command): boolean {
    return c.passed && !c.done.length
  }

  private newCommand(text: string, spoke = false, asked = this.hands.beside?.waits()?.id ?? null): Command {
    this.touch()
    this.requests++
    return (this.command = { text, done: [], presses: 0, pressedAt: 0, asks: 0, misses: 0, turn: Promise.resolve(), calls: 0, failed: false, left: null, why: '', known: null, over: new AbortController(), spoke, begins: spoke || !!this.hands.whole, cut: false, later: null, passed: false, asked })
  }

  /** Somebody begins to talk. Nothing is pressed from here on, until it is known what they want. */
  talk(): void {
    if (this.ending) return
    this.question?.hold()
    this.queue.cut()
    const s: Spoken = (this.spoken = { text: '', pieces: [], finished: false, question: this.question, asked: this.hands.beside?.waits()?.id ?? null })
    if (this.command) this.command.cut = true
    this.show()
    void this.listen(s)
  }

  private async listen(s: Spoken): Promise<void> {
    await this.grown
    let seen = await this.hands.names(false)
    // One that is minimized shows nothing until it is brought up.
    if (this.spoken === s && !this.hands.whole && seen.ok && !seen.things.length) seen = await this.hands.names(true)
    if (this.spoken !== s || this.ending) return
    const c = this.command
    const waits = s.question && s.question === this.question ? `[A question waits for their yes or no: “${asks(s.question)}” Nothing is done before that.]` : ''
    s.known = { seen, at: Date.now() }
    this.telling = null
    this.link.talk(this.scene(seen), [c ? `You were busy with this: ${theyAsked(c)}${soFar(c)}` : '', waits, this.about()].filter(Boolean).join('\n'))
    for (const piece of s.pieces ?? []) this.link.sound(piece)
    s.pieces = null
    if (s.finished) this.link.finish()
  }

  /** The names for Gemini, and with the whole computer also which window they are in. */
  private scene(seen: NamesResult): Scene {
    const names = namesForModel(seen.ok ? seen.things : [])
    return this.hands.whole ? { front: (seen.ok && seen.front) || '', names } : names
  }

  /** What else Gemini has to know with something new: what the assistant is doing, and the files that wait. */
  private about(): string {
    return [this.hands.beside?.status(), this.hands.files?.()].filter(Boolean).join('\n')
  }

  /** The next piece of the voice: 16 kHz, one channel, 16 bits. */
  sound(piece: Uint8Array): void {
    const s = this.spoken
    if (!s || s.finished) return
    if (s.pieces) s.pieces.push(piece)
    else this.link.sound(piece)
  }

  /** They have finished. */
  finish(): void {
    const s = this.spoken
    if (!s || s.finished) return
    s.finished = true
    if (!s.pieces) this.link.finish()
  }

  /** Not all of what they said arrived, or they dropped it: it counts as not said. */
  unsay(): void {
    const s = this.spoken
    if (!s || s.finished) return
    this.spoken = null
    // It has half a sentence.
    if (!s.pieces) this.link.forget()
    this.question?.arm()
    this.goesOn()
  }

  /** Whether that was their answer to the question that waits, or to one that is over. */
  private answers(s: Spoken, call: LiveCall): boolean {
    const step = call.steps.find((x) => x.do === 'answer')
    const q = s.question === this.question ? s.question : null
    const yes = q && !call.steps.some((x) => x.do === 'halt') ? decided(s.text, step?.text, q.name) : null
    if (q && yes !== null) {
      this.answered(q, yes)
      return true
    }
    if (!q && this.replies(s, call)) return true
    if (!step) return false
    // Its next words are about this, and `onlyWords` hears them.
    this.link.answer(call.id, () => (q ? 'That was neither a yes nor a no. Ask them once more, in a few words.' : 'No question waits for that. Tell them so, in a few words.'), [])
    return true
  }

  /** The same for a question of the assistant's. What is being done for the person goes on. */
  private replies(s: Spoken, call: LiveCall): boolean {
    const { beside } = this.hands
    const q = beside?.waits()
    if (!beside || !q || q.id !== s.asked || call.steps.some((x) => x.do === 'halt')) return false
    const step = call.steps.find((x) => x.do === 'answer') ?? call.steps.find((x) => x.do === 'tell')
    // Told as something about the task, or taken for something new, although it is nothing but the answer.
    if (step?.do !== 'answer' && (q.options ? !step : saysYes(s.text) === null)) return false
    const why = beside.answer(q.id, s.text, step && (step.do === 'answer' || q.options) ? step.text : undefined)
    if (why) this.link.answer(call.id, () => why, [])
    else this.replied()
    return true
  }

  private replied(): void {
    this.spoken = null
    this.touch()
    if (!this.command) this.link.forget()
    this.goesOn()
  }

  /** They have said yes or no. The command goes on by itself, and Gemini is told of it when it knows how that went. */
  private answered(q: Question, yes: boolean): void {
    this.spoken = null
    this.touch()
    q.answer(yes)
    this.release()
  }

  /** What they said is a command. Gives false when that was to stop, and nothing has to be done. */
  private wants(s: Spoken, call: LiveCall): boolean {
    this.spoken = null
    const halts = call.steps.some((step) => step.do === 'halt')
    if (halts && (!this.command || this.gave(this.command))) this.hands.beside?.stop()
    // The conversation is about the new one already.
    if (this.command) this.keep(this.command)
    this.command?.over.abort()
    this.command = null
    if (halts) {
      this.link.forget()
      this.touch()
      this.show({ kind: 'note', text: VOICE_TEXT.stopped, done: [] })
      return false
    }
    const c = this.newCommand(s.text, true, s.asked)
    c.known = s.known ?? null
    if (this.writing) this.hands.leaveField?.()
    this.release()
    this.working(c)
    return true
  }

  /** They want what is being done to stop, and said nothing else. */
  private halt(c: Command): void {
    this.spoken = null
    this.endOf(c, { kind: 'note', text: VOICE_TEXT.stopped, done: [] })
  }

  /** It answers with words, or with nothing: then it was not for Celeste. What was being done goes on. */
  private onlyWords(s: Spoken, words: string): void {
    // It says that it stops, and has forgotten to do it.
    if (words.trim() && meansStop(s.text) && this.stops()) return
    const waits = s.question === this.question ? s.question : null
    const yes = waits && decided(s.text, undefined, waits.name)
    // The same for an answer. When it says nothing at all, it took that for something that was not said to it: then only a no counts.
    if (waits && (yes === false || (yes && words.trim()))) return this.answered(waits, yes)
    const theirs = !waits && s.asked && this.hands.beside?.waits()
    const says = theirs && theirs.id === s.asked && !theirs.options ? saysYes(s.text) : null
    if (theirs && (says === false || (says && words.trim())) && this.hands.beside?.answer(theirs.id, s.text) === null) return this.replied()
    this.spoken = null
    this.question?.arm()
    const said = wordsToShow(words)
    if (said) {
      this.touch()
      this.past.add('person', s.text)
      this.past.add('voice', said)
    } else if (!s.text) this.hands.noise?.()
    if (said && !this.command) this.state = { kind: 'note', text: said, done: [] }
    this.goesOn()
  }

  /** What they said changes nothing about what is being done, if there is something. */
  private goesOn(): void {
    this.show()
    const c = this.command
    if (!c) return this.next()
    const later = c.later
    c.later = null
    this.release()
    if (later) later()
    // While steps of it are left, those are done first.
    else if (!c.calls) void this.goOn(c)
  }

  /** Lets everything go on that was waiting. */
  private release(): void {
    for (const go of [...this.waiting]) go()
  }

  /** Gemini has to be told all about it again. */
  private async goOn(c: Command): Promise<void> {
    c.cut = false
    const seen = await this.hands.names(false)
    if (c.over.signal.aborted || c.cut) return
    this.telling = null
    this.link.ask((screen) => `Go on with this: ${theyAsked(c)}${soFar(c)}\n${screen}\n${REMINDER}`, this.scene(seen))
  }

  /** How the steps of a call went. */
  private report(c: Command, call: LiveCall, words: Words, names: Scene): void {
    if (!c.cut) return this.link.answer(call.id, words, names)
    if (this.spoken) return void (c.later = () => this.report(c, call, words, names))
    c.cut = false
    this.telling = null
    this.link.ask((screen) => `${theyAsked(c)}${words(screen)}`, names)
  }

  private async give(c: Command): Promise<void> {
    await this.grown
    if (c.over.signal.aborted) return
    const { whole, beside } = this.hands
    const ahead = whole ? await this.ahead : null
    this.ahead = null
    let seen = ahead?.seen.ok && ahead.seen.things.length && Date.now() - ahead.at < KNOWN_MS ? ahead.seen : await this.hands.names(!whole)
    // A window that was minimized needs a moment before it shows anything. With the whole computer there may be none.
    const until = Date.now() + (!whole ? this.limits.appearMs : seen.ok && seen.front ? SOON_MS : 0)
    while (seen.ok && !seen.things.length && Date.now() < until && !c.over.signal.aborted) {
      await this.sleep(LOOK_MS, c.over.signal)
      seen = await this.hands.names(false)
    }
    if (c.over.signal.aborted) return
    if (!whole && (!seen.ok || !seen.things.length)) return this.endOf(c, { kind: 'note', text: blind(seen), done: [] })
    this.telling = null
    if (beside && this.hands.files?.()) {
      const how = await beside.begin(c.text)
      if (!c.over.signal.aborted) this.endOf(c, { kind: 'note', text: beside.busy() ? VOICE_TEXT.passedOn : how, done: [] })
      return
    }
    // Names and clicks are no use for a file, so nobody has to think about it: this is for an assistant.
    if (this.hands.files?.() && this.hands.hand) {
      if (!(await this.hands.hand(c.text)) && !c.over.signal.aborted) this.endOf(c, { kind: 'note', text: VOICE_TEXT.notHanded, done: [] })
      return
    }
    c.known = { seen, at: Date.now() }
    this.link.write(c.text, this.scene(seen), this.about())
  }

  /** The field has the keyboard: nothing is pressed until it is given back. */
  fieldOpened(): void {
    this.writing = true
    // Read while they write, as it is while they talk: then nobody waits for it.
    if (this.hands.whole && !this.ending) this.ahead = this.hands.names(false).then((seen) => ({ seen, at: Date.now() }), () => null)
    this.touch()
  }

  /** The field gave the keyboard back. `went`: the person went to another window, so what was left is not for them any more. */
  fieldClosed(went = false): void {
    this.writing = false
    if (went && this.command) this.endOf(this.command, { kind: 'note', text: VOICE_TEXT.wentAway, done: this.command.done })
    this.release()
  }

  /** Something that they should read, unless a command is being done. */
  note(text: string): void {
    if (!this.command && !this.spoken) this.show({ kind: 'note', text, done: [] })
  }

  /** Whether the assistant beside it may have the mouse now. */
  get rests(): boolean {
    return !this.command && !this.spoken && Date.now() - this.last >= this.limits.graceMs
  }

  /** A big task is over. It is shown when nothing is being done for them: over the bar it stands anyway. */
  finished(state: VoiceState): void {
    this.touch()
    if (!this.command && !this.spoken) this.show(state)
  }

  /** Something that Celeste says by itself, as soon as nobody talks and nothing is being done. `still`: whether it is not old by then. */
  news(words: string, still: () => boolean = () => true): void {
    if (this.ending) return
    this.queue.add(words, still)
    this.next()
  }

  private next(): void {
    clearTimeout(this.quiet)
    this.quiet = setTimeout(() => {
      if (this.ending || this.command || this.spoken || this.question || this.telling) return
      const now = this.queue.take()
      if (!now) return
      this.telling = 'news'
      this.still = now.still
      this.link.tell(`[Tell the person: ${now.words}]`)
    }, QUIET_MS)
  }

  /** The question on the bar. */
  get waits(): VoiceQuestion | null {
    return this.question && { id: this.question.id, text: asks(this.question) }
  }

  /** The person's answer to the question on the bar. */
  answer(yes: boolean): void {
    if (this.question) this.touch()
    this.question?.answer(yes)
  }

  /** Asks on the bar whether `name` may be pressed, or something else when there is a `text`. Anything but a yes is a no: no answer in time, a new command, the end. */
  ask(name: string, text?: string): Promise<boolean> {
    const c = this.command
    if (!c || this.question || c.over.signal.aborted) return Promise.resolve(false)
    return new Promise((resolve) => {
      const answer = (yes: boolean) => {
        clearTimeout(timer)
        c.over.signal.removeEventListener('abort', no)
        this.question = null
        this.show()
        resolve(yes)
      }
      const no = () => answer(false)
      let timer: ReturnType<typeof setTimeout> | undefined
      const hold = () => clearTimeout(timer)
      const arm = () => {
        hold()
        timer = setTimeout(no, this.limits.askMs)
      }
      c.over.signal.addEventListener('abort', no)
      const question: Question = (this.question = { id: `ask-${++questions}`, name, text, answer, hold, arm })
      this.show()
      // They are saying something, which began before the question.
      if (this.spoken) return
      arm()
      if (!this.hands.aloud?.()) return
      // From here on Gemini talks about this, so it has to be told all about the command again afterwards.
      c.cut = true
      this.telling = question
      this.link.tell(`[Ask the person this aloud, in their own language and in one short sentence, and call nothing: “${asks(question)}”]`)
    })
  }

  /** It is over, whoever ended it. Gives the last words for the bar. */
  ended(why: string): string {
    this.ending = true
    clearTimeout(this.idle)
    clearTimeout(this.quiet)
    this.drop()
    this.link.close()
    if (!this.requests) return why
    const about = Math.round(this.link.used / 1000) * 1000
    return `${why} ${this.requests === 1 ? '1 request' : `${this.requests} requests`}${about ? `, about ${about.toLocaleString('en-US')} tokens` : ''}.${this.link.moved ? ` ${VOICE_TEXT.moved}` : ''}`
  }

  // --- one command ------------------------------------------------------------------------------------

  /** Does the steps of one call in turn, and tells Gemini how it went. Stops at the first that does not work. */
  private async run(c: Command, call: LiveCall): Promise<void> {
    const over = c.over.signal
    if (over.aborted) return
    const { whole, beside } = this.hands
    const does = call.steps.some((s) => s.do !== 'hand' && s.do !== 'halt' && s.do !== 'task' && s.do !== 'tell' && s.do !== 'answer')
    // One window is brought to the front first, and what is in it can be something else then.
    let known = !!c.known && Date.now() - c.known.at < KNOWN_MS && !(c.begins && does && !whole)
    let seen = known && c.known ? c.known.seen : await this.hands.names(c.begins && does)
    if (known && c.begins && does) {
      const begun = await this.hands.names(true, true)
      if (!begun.ok) seen = begun
    }
    if (does) c.begins = false
    if (over.aborted) return
    const again = async () => {
      known = false
      seen = await this.hands.names(false)
    }
    const stop = (text: string) => this.endOf(c, { kind: 'note', text, done: c.done })
    const names = () => {
      c.known = { seen, at: Date.now() }
      return this.scene(seen)
    }
    if (c.failed) return this.report(c, call, (screen) => `Not done, because the step before it did not work.\n${screen}`, names())
    c.left = null
    c.why = ''
    const clicked: string[] = []
    let other = ''
    const did = () => `${clicked.length ? `Clicked: ${clicked.join(', ')}. ` : ''}${other}`
    /** It did not work: Gemini is told why, and what is on the screen, and can go another way. */
    const missed = (why: string, told: string) => {
      c.left = 'missing'
      c.why = why
      c.failed = true
      if (++c.misses > MOST_MISSES) return stop(why)
      this.report(c, call, (screen) => `${did()}${told}\n${screen}\n${theyAsked(c)}${REMINDER}`, names())
    }

    // They wrote it, and it works out itself that this means to stop.
    if (call.steps.some((s) => s.do === 'halt')) {
      if (!c.done.length) beside?.stop()
      return stop(VOICE_TEXT.stopped)
    }
    const passed = beside ? await this.passes(c, call, beside, seen) : null
    if (over.aborted) return
    if (passed) return this.report(c, call, () => passed, names())
    const hand = call.steps.find((s) => s.do === 'hand')
    if (hand) {
      if (await this.hands.hand?.(c.spoke ? (hand.text ?? c.text) : c.text, this.now(c, hand.text ?? '', seen))) return
      return over.aborted ? undefined : stop(VOICE_TEXT.notHanded)
    }

    for (let i = 0; i < call.steps.length; i++) {
      const step = call.steps[i] as LiveCall['steps'][number]
      if (step.do === 'hand' || step.do === 'halt' || step.do === 'task' || step.do === 'tell' || step.do === 'answer') continue
      const next = call.steps[i + 1]
      let deed: Deed
      let pressed: NamedThing | null = null
      if (step.do === 'press' || step.do === 'write') {
        const name = clean(step.do === 'press' ? step.name : step.field)
        // Good enough to find a button by its name. Not to know whether a switch is on by now, or which of three it is.
        if (known) {
          const things = seen.ok ? seen.things : []
          const is = this.find(step.do, name, things)
          const thing = is.ok ? things.find((t) => t.id === is.id) : undefined
          if (!thing || thing.on !== undefined || things.filter((t) => sameName(t.name, thing.name)).length > 1) await again()
        }
        // A program needs time to open a screen. Before anything was done there is nothing to wait for.
        const waits = async (ms: number) => {
          while (!over.aborted && seen.ok && !this.find(step.do, name, seen.things).ok && Date.now() < c.pressedAt + ms) {
            await this.sleep(LOOK_MS, over)
            seen = await this.hands.names(false)
          }
        }
        // What was passed on the way: Gemini may have meant one of these.
        const past = new Set<string>()
        if (this.hands.further) {
          await waits(FURTHER.afterMs)
          // Back up to where the list begins when it went down there before, and then down.
          const { deep } = this
          let end = false
          for (const down of [...Array<boolean>(deep).fill(false), ...Array<boolean>(deep + FURTHER.times).fill(true)]) {
            if (over.aborted || !seen.ok) break
            const is = this.find(step.do, name, seen.things)
            if (is.ok || is.reason !== 'missing') break
            if (down ? end : this.deep <= 0) continue
            const names = namesForModel(seen.things)
            const went = await this.hands.further(seen, down, over)
            if (over.aborted) break
            if (went) names.forEach((n) => past.add(n))
            else end = true
            this.deep = went ? this.deep + (down ? 1 : -1) : down ? this.deep : 0
            seen = await this.hands.names(false)
          }
          if (seen.ok) namesForModel(seen.things).forEach((n) => past.delete(n))
        }
        if (!past.size) await waits(this.limits.appearMs)
        // The row is there, and its switch comes a moment later.
        if (this.hands.further && !over.aborted && seen.ok && turns(name)) {
          const is = this.find(step.do, name, seen.things)
          if (is.ok && seen.things.find((t) => t.id === is.id)?.on === undefined) {
            await this.sleep(SWITCH_MS, over)
            seen = await this.hands.names(false)
          }
        }
        if (over.aborted) return
        if (!seen.ok) return whole ? missed(blind(seen), 'Nothing in the window in front can be clicked by name.') : stop(blind(seen))
        const found = this.find(step.do, name, seen.things)
        if (!found.ok) {
          if (found.reason === 'missing') return missed(VOICE_TEXT.missing(name), step.do === 'write' ? `There is no text field “${name}” on this screen.` : `There is no button “${name}” on this screen.${past.size ? ` The same list also has: ${[...past].slice(0, 60).join(' · ')}.` : ''}`)
          // The person said this very name, so only they know which one they mean. Gemini would pick one, and that is a guess.
          if (asksByName(c.text, name, seen.things.some((t) => t.of && sameName(t.name, name)))) return stop(VOICE_TEXT.several(name, found.count))
          return missed(VOICE_TEXT.several(name, found.count), `${found.count} things are called “${name}”. Give the whole name of the one that is meant: ${fullNames(name, seen.things)}.`)
        }
        const thing = seen.things.find((t) => t.id === found.id) as NamedThing
        if (step.do === 'press' && !found.press) {
          const is = thing.on ? 'on' : 'off'
          clicked.push(`not “${thing.name}”, which is ${is} already`)
          c.done.push(`${shownName(thing)} (${is} already)`)
          this.working(c)
          continue
        }
        if (step.do === 'write') {
          const text = clean(step.text).slice(0, MOST_WRITTEN)
          if (!text) return missed(VOICE_TEXT.notWritten(name), 'There was no text to write.')
          deed = { do: 'write', thing, text, enter: step.enter, replace: step.replace, ...(known ? { still: true as const } : {}) }
        } else {
          pressed = thing
          deed = { do: 'press', thing, ...(found.how ? { how: found.how } : {}), ...(known ? { still: true as const } : {}) }
        }
      } else if (step.do === 'open') {
        const [program, site] = [clean(step.program ?? ''), clean(step.site ?? '')]
        if (!whole || (!program && !site)) return missed(VOICE_TEXT.notOpened(program || site), 'Nothing can be opened here.')
        deed = site ? { do: 'open', site } : { do: 'open', program, ...(step.other ? { other: true as const } : {}) }
      } else if (!seen.ok && (!whole || step.do !== 'keys')) return stop(blind(seen))
      else if (step.do === 'scroll') {
        if (known) await again()
        if (over.aborted) return
        if (!seen.ok) return stop(blind(seen))
        const list = step.over ? matchName(clean(step.over), seen.things) : null
        const at = (list?.ok ? seen.things.find((t) => t.id === list.id) : undefined) ?? seen.middle
        if (!at) return stop(VOICE_TEXT.unreadable)
        deed = { do: 'scroll', at: { x: at.x, y: at.y }, down: step.down }
      } else {
        const keys = this.hands.keys?.(clean(step.keys)) ?? voiceKeys(step.keys, whole)
        if (!keys.ok) return missed(VOICE_TEXT.missing(clean(step.keys)), `“${clean(step.keys)}” cannot be pressed here.`)
        // They close whichever tab is open, and that is seldom the one that was named. Its own button closes the right one.
        const onEach = CLOSES_OPEN.has(keys.keys) && seen.ok && !/\b(?:ctrl|control)\b/i.test(c.text) ? onTabs(seen.things) : []
        if (seen.ok && onEach.length) {
          const open = seen.things.find((t) => t.tab)
          const names = [...new Set(onEach.map((t) => t.name))]
          const close = names.find((n) => /close/i.test(n)) ?? (names[0] as string)
          return missed(VOICE_TEXT.closesOpen, `Not pressed, because ${keys.name} closes the tab that is open now${open ? `, “${open.name}”` : ''}. Click the button of the tab that is meant: ${fullNames(close, seen.things)}.`)
        }
        const times = Math.max(step.times ?? 1, 1)
        deed = { do: 'keys', keys: keys.keys, name: VOICE_TEXT.times(keys.name, times), asks: keys.asks, ...(times > 1 ? { times } : {}) }
      }
      const before: Seen = seen.ok ? seen : { ok: true, things: [] }

      if (c.presses >= this.limits.maxClicks) return stop(VOICE_TEXT.tooMany)
      const r = await this.act(deed, before, over)
      if (over.aborted) return
      // The screen has changed since Gemini was asked. Nothing was done, so it is looked for again.
      if (!r.ok && r.why === 'stale') {
        await again()
        if (over.aborted) return
        i--
        continue
      }
      known = false
      if (!r.ok && r.why === 'missing') return missed(r.text, r.told)
      if (!r.ok) return r.why === 'ended' ? undefined : stop(r.text)
      c.presses++
      if (deed.do === 'scroll') this.deep = Math.max(0, this.deep + (deed.down ? 1 : -1))
      c.pressedAt = Date.now()
      // Shown at once: whatever happens next, this one was done.
      c.done.push(deed.do === 'press' ? shownName(deed.thing) : deed.do === 'write' ? VOICE_TEXT.wrote(deed.text) : deed.do === 'scroll' ? VOICE_TEXT.scrolled(deed.down) : deed.do === 'open' ? VOICE_TEXT.opened(r.what ?? '') : deed.name)
      this.working(c)

      // Nothing on the screen shows that the music has stopped, and what was in front already is still there.
      if ((deed.do === 'keys' && (MEDIA_KEYS as readonly string[]).includes(deed.keys)) || r.same) seen = await this.hands.names(false)
      // A window that was open before has all that is in it. One that starts now shows itself piece by piece.
      else if (deed.do === 'open') seen = r.there ? await this.change(before, this.limits.changeMs, over) : await this.settled(before, this.limits.resultsMs, over)
      else if (next) seen = await this.change(before, next.do === 'press' && pressed && step.do === 'press' && sameName(next.name, step.name) ? this.limits.changeAgainMs : this.limits.changeMs, over)
      // The last step: Gemini decides by what it sees now, so the screen gets the time to finish.
      else seen = await this.settled(before, deed.do === 'write' && deed.enter ? this.limits.resultsMs : this.limits.changeMs, over)
      if (over.aborted) return
      if (pressed && step.do === 'press') {
        const is = pressed.on === undefined ? undefined : this.stateOf(pressed, before, seen)
        clicked.push(is ? `${pressed.name} (now ${is})` : clean(step.name))
        if (is) c.done[c.done.length - 1] = `${shownName(pressed)} (${is})`
        this.working(c)
      } else if (deed.do === 'write') other = `Wrote “${deed.text}” in “${deed.thing.name}”${deed.enter ? ' and pressed Enter' : ''}. `
      else if (deed.do === 'scroll') other = seen.ok && sameScreen(seen.things, before.things) ? `Scrolled ${deed.down ? 'down' : 'up'}, and nothing new came up. ` : `Scrolled ${deed.down ? 'down' : 'up'}. `
      else if (deed.do === 'keys') other = `Pressed ${deed.name}. `
      else if (deed.do === 'open') other = r.same ? `${r.what} was in front already. ` : `Opened ${r.what}. `
    }
    // It cannot see where it ends up, and sometimes stopped one screen too early in the test.
    const last = call.steps.at(-1)
    if (last?.do === 'press' && sameName(clean(last.name), 'Back')) c.left = 'back'
    this.report(c, call, (screen) => `${did().trim() || 'Nothing was asked for.'}\n${screen}\n${REMINDER}`, names())
  }

  /** What is for the assistant: a big task, something about the one it is doing, or the answer to its question. Gives what Gemini is told, or null. */
  private async passes(c: Command, call: LiveCall, beside: Beside, seen: NamesResult): Promise<string | null> {
    const step = call.steps.find((s) => s.do === 'hand' || s.do === 'tell' || s.do === 'answer')
    if (!step) return null
    if (step.do === 'answer') {
      const q = beside.waits()
      const why = !q || q.id !== c.asked ? 'No question waits for that. Tell them so, in a few words.' : beside.answer(q.id, c.text, step.text)
      c.passed = !why
      return why ?? 'Their answer was passed on.'
    }
    // What they wrote gets there word for word.
    const words = (c.spoke && 'text' in step && step.text) || c.text
    const now = this.now(c, ('text' in step && step.text) || '', seen)
    const told = await (step.do === 'hand' ? beside.begin(words, now) : beside.tell(words, now))
    c.passed = true
    return told
  }

  /** What an assistant should know about this very wish besides its words. */
  private now(c: Command, understood: string, seen: NamesResult): string[] {
    const { front = '', title = '' } = seen.ok ? seen : {}
    return [
      ...bothWays(c.text, understood, c.spoke),
      ...(c.done.length ? [`Done for it already: ${c.done.join(', ')}`] : []),
      ...(front || title ? [`In front of them when they asked: ${title && front && title !== front ? `the window “${title}” of ${front}` : `“${title || front}”`}`] : [])
    ]
  }

  /** The thing that is meant. "Search" is any name for the only field on the screen when that looks for something, whatever it is called there. */
  private find(what: 'press' | 'write', name: string, things: NamedThing[]): VoiceMatch {
    if (what === 'press') return matchName(name, things)
    const fields = things.filter((t) => t.field)
    const found = matchName(name, fields)
    const only = fields.length === 1 ? fields[0] : undefined
    return !found.ok && only && looksForSomething(name) && looksForSomething(only.name) ? { ok: true, id: only.id, name: only.name, press: true } : found
  }

  /** The screen once it has changed and then stood still, or once it has had its time. */
  private async settled(before: Seen, ms: number, over: AbortSignal): Promise<NamesResult> {
    let seen = await this.change(before, ms, over)
    const until = Date.now() + this.limits.appearMs
    if (!seen.ok || sameScreen(seen.things, before.things)) return seen
    for (let since = Date.now(); !over.aborted && Date.now() - since < this.limits.stillMs && Date.now() < until; ) {
      await this.sleep(LOOK_MS, over)
      const now = await this.hands.names(false)
      if (!now.ok) return now
      if (!sameScreen(now.things, seen.things)) since = Date.now()
      seen = now
    }
    return seen
  }

  /** Waits until the person does not write or talk, and does it. */
  private async act(deed: Deed, seen: Seen, over: AbortSignal): Promise<Pressed> {
    for (;;) {
      while (!over.aborted && (this.writing || this.spoken)) await new Promise<void>((resolve) => {
        const go = () => {
          this.waiting.delete(go)
          over.removeEventListener('abort', go)
          resolve()
        }
        this.waiting.add(go)
        over.addEventListener('abort', go)
      })
      if (over.aborted) return { ok: false, why: 'ended', text: '' }
      const r = await this.hands.act(deed, seen, over)
      if (r.ok || r.why !== 'writing') return r
      await this.sleep(LOOK_MS, over)
    }
  }

  /** The screen after a press: read again until something has changed, or until it has had its time. */
  private async change(before: Seen, ms: number, over: AbortSignal): Promise<NamesResult> {
    const until = Date.now() + ms
    for (;;) {
      const seen = await this.hands.names(false)
      if (over.aborted || !seen.ok || !sameScreen(seen.things, before.things) || Date.now() >= until) return seen
      await this.sleep(LOOK_MS, over)
    }
  }

  private stateOf(thing: NamedThing, before: Seen, seen: NamesResult): 'on' | 'off' | undefined {
    const at = before.things.filter((t) => sameName(t.name, thing.name)).indexOf(thing)
    const on = seen.ok ? seen.things.filter((t) => sameName(t.name, thing.name))[at]?.on : undefined
    return on === undefined ? undefined : on ? 'on' : 'off'
  }

  /** Asks about the same command once more, with all that is needed to go on: the words, and what is on the screen now. No memory of old screens. */
  private async askAgain(c: Command, words = ''): Promise<void> {
    const why = c.left
    c.left = null
    if (c.asks++ >= MOST_ASKS) return this.endOf(c, { kind: 'note', text: wordsToShow(words) ?? (c.why || VOICE_TEXT.notFinished), done: c.done })
    const seen = await this.hands.names(false)
    if (c.over.signal.aborted) return
    this.link.ask(
      (screen) =>
        why === 'missing'
          ? `Not finished. ${theyAsked(c)}The last step did not work.\n${screen}\nGo on now with all the steps that are left, another way if you have to. Only if nothing is left, say “Done”. If there is no way at all, say why in one short sentence.`
          : `One check. ${theyAsked(c)}\n${screen}\nIs this the screen the person wanted to end on? If yes, say only “Done”. If not, go on now with all the steps that are left.`,
      this.scene(seen)
    )
  }

  private working(c: Command): void {
    this.show({ kind: 'working', heard: c.text, done: [...c.done] })
  }

  private endOf(c: Command, state: VoiceState): void {
    if (this.command !== c) return
    this.drop(state.kind === 'note' ? state.text : state.kind === 'done' ? state.said : '')
    if (c.presses) this.last = Date.now()
    this.touch()
    this.show(state)
    this.next()
    // The next sentence can be written at once. Otherwise it would land in the program, because the bar looks as if it were ready.
    if (!this.ending && !this.hands.talks?.()) this.hands.field(true)
  }

  /** The command is over, with whatever is left of it. `words`: what the person was told in the end. */
  private drop(words = ''): void {
    const c = this.command
    if (!c) return
    this.keep(c, words)
    this.command = null
    this.telling = null
    c.over.abort()
    // While somebody talks, the conversation is about that.
    if (!this.spoken) this.link.forget()
  }

  /** What an assistant or a new conversation should know of it later. */
  private keep(c: Command, words = ''): void {
    const passed = c.passed && !!this.hands.beside?.busy()
    this.past.add('person', c.text, passed)
    if (c.done.length) this.past.add('done', c.done.join(', '))
    this.past.add('voice', words, passed)
  }

  private show(state = this.state): void {
    this.state = state
    if (this.ending) return
    const { question, spoken } = this
    if (question) this.hands.show({ kind: 'asking', heard: (spoken ? spoken.text : this.command?.text) ?? '', label: question.name, ...(question.text ? { question: question.text } : {}), ...(spoken ? { says: spoken.finished ? 'last' : 'now' } : {}) })
    else if (this.spoken) this.hands.show(this.spoken.finished ? { kind: 'working', heard: this.spoken.text, done: [] } : { kind: 'listening', ...(this.spoken.text ? { heard: this.spoken.text } : {}) })
    else this.hands.show(state)
  }

  /** Something was asked for: the five minutes begin again. */
  private touch(): void {
    clearTimeout(this.idle)
    if (!this.ending) this.idle = setTimeout(() => (this.hands.beside?.busy() ? this.touch() : this.hands.end(VOICE_TEXT.idle)), this.limits.idleMs)
  }

  private sleep(ms: number, over?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (over?.aborted) return resolve()
      const done = () => {
        clearTimeout(timer)
        over?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      over?.addEventListener('abort', done)
    })
  }
}
