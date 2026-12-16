/*
 * Where everything of the sky is, worked out from its width and the window's height: the canvas (sky-draw.ts) and the cards (MoonsSky.tsx) take it from
 * here, so they always agree. The sky may be wider than the message box under it: the moons then have the room beside it, and the card's edge and the
 * words stay in line with the box.
 */

/** The width of the message box (ConversationView.tsx). */
const COLUMN = 820

export interface SkyLayout {
  /** The moons are above the cards, not beside them. */
  phone: boolean
  H: number
  /** From the edges to the caption, the track and the card's outer edge. */
  pad: number
  /** `left`: the left edge of the one card. `side`: the outer edges of two. */
  card: { top: number; height: number; left: number; side: number }
  /** The moons: the middle of their orbit, how wide it is, and how big they are. */
  cx: number
  cy: number
  rx: number
  /** How far the orbit goes up and down. */
  ry: number
  r: number
  /** When they talk: how far each is from its edge, their height, and the box of the conversation between them. */
  talk: { x: number; y: number; left: number; right: number; top: number; bottom: number }
}

export function skyLayout(W: number, windowHeight: number): SkyLayout {
  if (W < 640) {
    return {
      phone: true,
      H: 336,
      pad: 14,
      card: { top: 152, height: 138, left: 14, side: 14 },
      cx: W / 2,
      cy: 84,
      rx: 86,
      ry: 15,
      r: 27,
      talk: { x: 56, y: 336 - 78, left: 12, right: 12, top: 8, bottom: 124 }
    }
  }
  // A low window keeps the smaller sky, so the thread above it keeps its room.
  const low = windowHeight < 740
  const wide = W >= 900
  const pad = Math.max(20, Math.round((W - COLUMN) / 2))
  const cx = wide ? Math.max(142, 88 + pad) : 140
  const x = wide ? Math.round(72 + pad / 2) : 92
  return {
    phone: false,
    H: low ? 250 : 300,
    pad,
    card: { top: 28, height: low ? 152 : 198, left: wide ? cx + 158 : 300, side: wide ? Math.max(20, pad - 40) : 20 },
    cx,
    cy: low ? 112 : 136,
    rx: wide ? 92 : 86,
    ry: 30,
    r: low ? 35 : wide ? 41 : 37,
    talk: { x, y: low ? 146 : 180, left: x + 78, right: x + 78, top: 8, bottom: 44 }
  }
}

/**
 * The sky on a phone's screen, which is as narrow as it is short of room: its height goes with what it shows. One moon works: both are small, beside the
 * card. Two work: above their cards. They talk: the conversation has the width, and they stand under it.
 */
export function touchSky(W: number, stage: 'one' | 'two' | 'both' | 'talk'): SkyLayout {
  const above = stage === 'two'
  const H = stage === 'talk' ? 304 : above ? 268 : 204
  return {
    phone: above,
    H,
    pad: 14,
    card: above ? { top: 116, height: 112, left: 12, side: 12 } : { top: 12, height: 148, left: 156, side: 12 },
    cx: above ? W / 2 : 78,
    cy: above ? 66 : 94,
    rx: 38,
    ry: 18,
    r: above || stage === 'talk' ? 24 : 26,
    talk: { x: 46, y: H - 62, left: 10, right: 10, top: 4, bottom: 98 }
  }
}

/** How many words the thinking map can hold in a card this wide without cutting most of them. */
export const mapRoom = (cardWidth: number): number => (cardWidth >= 440 ? 6 : cardWidth >= 330 ? 5 : 4)
