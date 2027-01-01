/*
 * Waiting until the screen is ready, instead of for a fixed time (docs/plans/VOICE_CONTROL_PLAN.md, section 23). An assistant asks for five or six
 * seconds after a click that opens something, because it cannot know how long that takes. So the time it asks for is the most, and the wait is over as
 * soon as the screen has changed and stands still.
 *
 * It is told by small grey pictures, 160 by 90. Nothing on them can be read, they stay in this process, and only two of them are ever compared.
 *
 * The times were tried on how 16 public pages came up (27 Dec 2026): on average 3.9 seconds of 6 were waited, and 2 of the 16 were left too early, both
 * of them sites that had shown nothing for 4 seconds. With 0.7 seconds of standing still a page counted as ready while it was only an outline of itself.
 */

export const GLANCE = { width: 160, height: 90 } as const
const CELLS = GLANCE.width * GLANCE.height
const EVERY_MS = 120
/** It counts as ready when nothing has changed for this long. */
const STILL_MS = 1_000
/** After a click that has not changed much yet: a site can take its time before it shows anything. */
const NOTHING_MS = 4_000
/** Nothing was clicked just before, and nothing moves: then there is nothing to wait for. */
const IDLE_MS = 2_000
/** Fewer cells than this are a cursor that blinks, or a clock. */
const LITTLE = 4
/** From here on it is another screen, and not a button that lights up. */
const MUCH = CELLS * 0.04

/** How many cells look different. */
export function changed(a: Uint8Array, b: Uint8Array): number {
  let n = 0
  for (let i = 0; i < a.length; i++) if (Math.abs((a[i] as number) - (b[i] as number)) > 8) n++
  return n
}

/** Nearly all of it has one colour: a page that has nothing on it yet looks like that. */
export function empty(glance: Uint8Array): boolean {
  const shades = new Uint32Array(32)
  for (const v of glance) shades[v >> 3] = (shades[v >> 3] as number) + 1
  return Math.max(...shades) >= glance.length * 0.8
}

export interface Eyes {
  /** What the screen looks like now, or null when it cannot be seen. */
  look(): Uint8Array | null
  now(): number
  sleep(ms: number): Promise<void>
  /** Nobody waits any more. */
  over(): boolean
}

/**
 * Waits until the screen stands still, and no longer than `mostMs`. `before`: what it looked like before the last click, if there was one.
 * `another`: another window has come to the front since then, so it has changed already.
 */
export async function settle(eyes: Eyes, mostMs: number, before: Uint8Array | null = null, another = false): Promise<{ ms: number; still: boolean }> {
  const began = eyes.now()
  const end = (still: boolean) => ({ ms: Math.round(eyes.now() - began), still })
  const left = () => mostMs - (eyes.now() - began)
  let last = eyes.look()
  const first = before ?? last
  let much = another || (!!first && !!last && changed(first, last) >= MUCH)
  let since = began
  while (left() > 0 && !eyes.over()) {
    await eyes.sleep(Math.min(EVERY_MS, left()))
    const now = eyes.look()
    if (!now || !last || !first) {
      // It cannot tell, so the whole time is waited.
      last ??= now
      continue
    }
    if (changed(last, now) >= LITTLE) {
      since = eyes.now()
      last = now
    }
    much ||= changed(first, now) >= MUCH
    const needs = much && !empty(now) ? STILL_MS : before || another || much ? NOTHING_MS : IDLE_MS
    if (eyes.now() - since >= needs) return end(true)
  }
  return end(false)
}
