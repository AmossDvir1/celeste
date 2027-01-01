/*
 * The languages of voice control (docs/plans/VOICE_CONTROL_PLAN.md, section 27): Hebrew and English, and no other one for now. Gemini knows about seventy,
 * and moves to another one by itself when it did not hear well. So it is told which ones there are, and what it is about to say is looked at before
 * anybody hears it.
 */

/** As Google wants them, for writing down what was heard. */
export const VOICE_LANGUAGES = ['he-IL', 'en-US'] as const

/** For the instructions, whoever they are for. */
export const SPEAKS =
  'The person speaks only Hebrew and English, often both in one sentence, such as the English name of an app in a Hebrew one. When something sounds like another language, it is Hebrew or English that you did not hear well: take it as that. RESPOND IN THE LANGUAGE THEY USED LAST. YOU MUST RESPOND UNMISTAKABLY IN HEBREW OR ENGLISH. Names of people, songs and places stay as they are.'

/** One of the two, for what somebody has said. */
export type Spoken = 'English' | 'Hebrew'

/** The words of a text by their letters. A word is counted whole, so a long name weighs no more than a short word. */
const wordsIn = (text: string) => {
  const words = text.match(/[\p{L}'’]+/gu) ?? []
  return { hebrew: words.filter((w) => /\p{Script=Hebrew}/u.test(w)).length, latin: words.filter((w) => /\p{Script=Latin}/u.test(w)).length }
}

/**
 * Which language they spoke. The names of apps are English in a Hebrew sentence too, so a little Hebrew is enough for that. Null when it cannot be told:
 * a single word in English letters can be only a name.
 */
export function spokenIn(text: string): Spoken | null {
  // They want another one than that, or a word in it.
  if (/\b(?:hebrew|english)\b|עברית|אנגלית/i.test(text)) return null
  const { hebrew, latin } = wordsIn(text)
  if (hebrew && hebrew * 3 >= latin) return 'Hebrew'
  return latin >= 2 && tongue(text) !== 'foreign' ? 'English' : null
}

/** For the end of what it is told: its instructions are far away by then, and all that it has read since can be in the other language. */
export const answerIn = (theirs: Spoken): string => `[They spoke ${theirs}: say everything to them in ${theirs}, also when what you have read is not.]`

/** Whether it answers in the other one of the two. What it quotes, such as names and titles, stays as it is, and does not count for much. */
export function strays(said: string, theirs: Spoken | null): boolean {
  if (!theirs) return false
  const { hebrew, latin } = wordsIn(said)
  return theirs === 'English' ? hebrew >= 2 && hebrew > latin : latin >= 3 && hebrew === 0
}
/** The same for its first words: nobody should hear them while that may be so. */
export function mayStray(soFar: string, theirs: Spoken | null): boolean {
  if (!theirs) return false
  const { hebrew, latin } = wordsIn(soFar)
  return theirs === 'English' ? hebrew > latin : latin > 0 && hebrew === 0
}

/** What it is told when it was about to answer in the other one. */
export const saysIn = (theirs: Spoken): string => `[The person has not heard your last answer. They spoke ${theirs}, and it was not in ${theirs}. Say the same once more, in ${theirs}, and do nothing else. Names stay as they are.]`

/** What it is told when it was about to answer in another language. Nobody has heard that. */
export const OTHER_LANGUAGE =
  '[The person has not heard your last answer: it was in a language that they do not speak. Say the same once more, in the language that they used, Hebrew or English. If they asked for words in another language, such as a translation, begin with a few words in theirs.]'

/** For the log: which letters somebody's words are in. */
export type Letters = 'hebrew' | 'english' | 'both' | 'foreign' | 'none'

const count = (text: string, what: RegExp) => text.match(what)?.length ?? 0
const letters = (text: string) => ({ all: count(text, /\p{L}/gu), hebrew: count(text, /\p{Script=Hebrew}/gu), latin: count(text, /\p{Script=Latin}/gu) })

/** Small words that stand in nearly every sentence, and what it often begins with. */
const ENGLISH = new Set(
  "the a an is are was were be been it its it's i i'm i've i'll you you're your we he she they them this that these those there here of to in on at by for from with and or but not no yes ok okay done sorry please what which who when where how can can't could would will do does did don't didn't have has had my me now playing opening opened closed set turned off found sent all one two three first next last today yesterday tomorrow".split(' ')
)
/** The same of the languages that are written with these letters. What is an English word too is not here. */
const FOREIGN = new Set(
  'el la los las un una unos es está están estoy son que qué dónde cuándo sé si por para con pero como cómo del al se su sus muy más hay tu tus yo puedo no sé le les des du est sont avec pour dans sur pas vous nous je ne ce cette il elle et au aux mais votre vos und der die das ist sind nicht ich sie ein eine einen mit auf für von zu im wird kann ihre ihr não é uma os as você seu sua com em mas isso di che per non sono è il lo gli della delle questo het een niet van ik je zijn voor met op ve bir bu için değil och är inte jag det som på av nie jest się na to w z że'.split(' ')
)

/**
 * What a text is in. 'known': Hebrew or English. 'foreign': certainly another one. 'unsure': too little of it to tell, such as the name of a song, and
 * that is no reason to stop anything.
 */
export function tongue(text: string): 'known' | 'foreign' | 'unsure' {
  const { all, hebrew, latin } = letters(text)
  if (!all) return 'unsure'
  // A single name in other letters is one of a song or a person.
  if (all - hebrew - latin > all / 2) return 'foreign'
  if (hebrew) return 'known'
  const words = text.toLowerCase().replace(/’/g, "'").split(/[^\p{L}']+/u).filter(Boolean)
  const other = words.filter((w) => FOREIGN.has(w) && !ENGLISH.has(w)).length
  const english = words.filter((w) => ENGLISH.has(w)).length
  if ((other >= 3 && other > english * 2) || (other >= 2 && !english && words.length >= 5)) return 'foreign'
  return english ? 'known' : 'unsure'
}

/** Its voice waits for so many words at most, until it is clear which language it speaks. */
const SURE_WORDS = 7
/** Whether its words so far may be in another language, so nobody should hear them yet. */
export const mayBeForeign = (soFar: string): boolean => {
  const is = tongue(soFar)
  return is === 'foreign' || (is === 'unsure' && /\p{L}/u.test(soFar) && soFar.trim().split(/\s+/).length < SURE_WORDS)
}

export function lettersOf(text: string): Letters {
  const { all, hebrew, latin } = letters(text)
  if (!all) return 'none'
  if (tongue(text) === 'foreign') return 'foreign'
  return hebrew && latin ? 'both' : hebrew ? 'hebrew' : 'english'
}
