/*
 * Voice control of a phone (docs/plans/VOICE_CONTROL_PLAN.md, 7.2): what the computer and the phone say to each other while a person controls the phone.
 *
 * The phone asks what to do next (`phone.hands`), and the computer lets it wait until there is something. The next time it asks, it brings along how that
 * went and what is on its screen then. So everything is one trip there and back, it goes the same way at home and through the relay, and a phone that
 * does not ask any more has lost the line. What the names on the screen mean, and what the person is asked about first, is worked out at the computer
 * (src/core/voice/phone-hands.ts). The phone does what it is told within the rules of phone control, which it keeps itself (VoiceHands.java).
 */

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
  /** There are words in it already, which are the person's own. */
  filled?: boolean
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
  /** `looks`: only to look for something further on, so what does not scroll by itself is not pulled at. */
  | { do: 'scroll'; down: boolean; x: number; y: number; looks?: true }
  | { do: 'key'; key: PhoneKey; times: number }
  | { do: 'app'; name: string }
  | { do: 'site'; url: string }

/**
 * Why nothing was done. `ask`: the phone knows a word on it that the person has to be asked about, which is `name`. `stale`: that thing is not there any
 * more. `touched`: they have touched the phone since they asked for it. `missing`: there is no such app. `noenter`: it is written, but this phone or this
 * field knows no Enter.
 */
export type PhoneNo = 'ask' | 'stale' | 'touched' | 'missing' | 'noenter' | 'password' | 'failed' | PhoneShut

export type PhoneDone = { ok: boolean; why?: PhoneNo; name?: string; /** The app was in front already. */ same?: boolean; /** What is on the screen after it, once that stands still. */ screen?: PhoneScreen }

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
