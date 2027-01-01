/*
 * Voice control of a phone (docs/plans/VOICE_CONTROL_PLAN.md, 7.2): what the computer and the phone say to each other while a person controls the phone.
 *
 * The phone asks what to do next (`phone.hands`), and the computer lets it wait until there is something. The next time it asks, it brings along how that
 * went and what is on its screen then. So everything is one trip there and back, it goes the same way at home and through the relay, and a phone that
 * does not ask any more has lost the line. What the names on the screen mean, and what the person is asked about first, is worked out at the computer
 * (src/core/voice/phone-hands.ts). The phone does what it is told within the rules of phone control, which it keeps itself (VoiceHands.java).
 */

import type { DeviceAsk, DeviceFacts } from './voice-device'
import type { AppKind } from './voice-skills'

/** Something on the phone's screen that can be tapped or written in. Never a password field. In the screen's own pixels. */
export interface PhoneThing {
  id: number
  name: string
  /** What else is in it: "Dark theme, font size" under "Display", or how a mail begins. */
  more?: string
  role: 'button' | 'field' | 'switch' | 'tab' | 'list item'
  x: number
  y: number
  w: number
  h: number
  /** Only for a switch or a tab. */
  on?: boolean
  /** There are words in it already, which are the person's own. `has`: the beginning of them. They stay on the computer, unless it is an old search. */
  filled?: boolean
  has?: string
  /** A field to search with, as the app calls it for itself: its name can be in any language. */
  looks?: boolean
}

/** Why nothing of the screen may be seen: an app that Celeste never touches, Celeste itself, or a locked phone. */
export type PhoneShut = 'never' | 'celeste' | 'locked'

export interface PhoneScreen {
  /** What the app in front is called, or '' when that is not to be told. */
  app: string
  /** Another one for every screen that is not the same as the one before. */
  gen: number
  w: number
  h: number
  things: PhoneThing[]
  /** It is a small window over the app, so its OK is the yes to something. */
  dialog?: boolean
  shut?: PhoneShut
  /** Which kind of app that is, as Android knows it. */
  kind?: AppKind
  /** Android hides this page from apps that control the phone, because its app has marked it as sensitive. */
  hidden?: true
}

/** The keys of a phone, and those for whatever plays. */
export const PHONE_KEYS = ['back', 'home', 'recents', 'notifications', 'playpause', 'nexttrack', 'previoustrack', 'volumeup', 'volumedown', 'mute'] as const
export type PhoneKey = (typeof PHONE_KEYS)[number]

/** `asked`: the person has said yes to this. A thing is meant by its number in the screen `gen`, and `name` has to be what it is called there now. */
export type PhoneDeed =
  /** What is on the screen. With `than`: wait up to `wait` milliseconds until it is another one than that. */
  | { do: 'look'; than?: number; wait?: number }
  | { do: 'tap'; gen: number; id: number; name: string; /** Where, as the thing lay on that screen. */ x: number; y: number; how?: 'long' | 'double'; asked?: true }
  | { do: 'write'; gen: number; id: number; name: string; text: string; enter: boolean; replace: boolean }
  /**
   * `looks`: only to look for something further on, so what does not scroll by itself is not pulled at. `name`: what is looked for. When the page has that
   * somewhere out of sight, it goes there at once.
   */
  | { do: 'scroll'; down: boolean; x: number; y: number; looks?: true; name?: string }
  /**
   * All that is written in the app in front, one screen after another from where it is now. `back`: so many screens back up first, because it went down
   * there before. `up`: the other way, as for the older messages of a chat. `most`: so many screens in one go, because nothing else can be done meanwhile.
   * `enough`: with so many letters it need not go on.
   */
  | { do: 'read'; x: number; y: number; back: number; most: number; enough?: number; up?: true }
  | { do: 'key'; key: PhoneKey; times: number }
  /** `list`: nothing is opened, and it answers "missing" with the names of all apps. */
  | { do: 'app'; name: string; list?: true }
  | { do: 'site'; url: string }
  /** What belongs to the phone itself, such as its battery (src/shared/voice-device.ts). An app from before 29 Dec 2026 answers "failed". */
  | { do: 'device'; what: DeviceAsk['what']; to?: number | string | boolean }

/**
 * Why nothing was done. `ask`: the phone knows a word on it that the person has to be asked about, which is `name`. `stale`: that thing is not there any
 * more. `touched`: they have touched the phone since they asked for it. `missing`: there is no such app. `noenter`: it is written, but this phone or this
 * field knows no Enter.
 */
export type PhoneNo = 'ask' | 'stale' | 'touched' | 'missing' | 'noenter' | 'password' | 'failed' | PhoneShut

/** A line that is written on the screen, also where nothing can be tapped, and how far down it begins. A row is one line: "12 May · 5.2 km · 27:31". */
export interface PhoneLine {
  t: string
  y: number
}

export interface PhoneDone {
  ok: boolean
  why?: PhoneNo
  name?: string
  /** The app was in front already. */
  same?: boolean
  /** What is on the screen after it, once that stands still. */
  screen?: PhoneScreen
  /** There is no such app: what those that are there are called. They stay on the person's computer, which finds the one that was meant. */
  apps?: string[]
  /** It scrolled, and other words are there now, even if all that can be tapped is the same. */
  moved?: boolean
  /** What was looked for by its name is on the screen now. `top`: it is not on the page, and this is the beginning of the list. */
  there?: boolean
  top?: boolean
  /**
   * What was read, one screen after another. Where a page is there as a whole, the first of them has all of it. `more`: it goes on that way. `above`: there
   * is something before the first of them. `back` and `went`: how many screens it went back first, and then on.
   */
  pages?: PhoneLine[][]
  more?: boolean
  above?: boolean
  back?: number
  went?: number
  /** What came of a `device`. */
  facts?: DeviceFacts
}

/** The phone asks what to do. `last` is the number of the last thing that it did, and `done` how that went. `over`: the person has ended it there. */
export interface PhoneHandsAsk {
  /** Which go this is about. */
  go: string
  last: number
  done?: PhoneDone
  over?: string
}

/** What to do now. `fresh`: it is the first thing of a new wish, so a touch before it does not count. Null: nothing yet, so ask again. */
export type PhoneHandsNext = { n: number; deed: PhoneDeed; fresh?: true } | { over: true; why?: string } | null
