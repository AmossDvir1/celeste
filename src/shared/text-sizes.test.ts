import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** The text sizes are the few in tokens.css (and the same ones in the phone's styles.css). One size typed by hand is how eleven of them came to stand on one screen. */
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|css)$/.test(f) && !/\.test\./.test(f) ? [p] : []
  })

// Code inside a sentence follows that sentence (em). A drawing and the terminal are handed a number by their library.
const BY_HAND = [/\btext-\[\d[\d.]*(px|rem)\]/, /font-size:\s*[\d.]+(px|rem)/, /style=\{\{.*\bfontSize:\s*['"]?[\d.]+/]

describe('text sizes', () => {
  it.each(['src/renderer', 'phone/src'])('%s uses the shared sizes only', (dir) => {
    const found = files(dir).flatMap((f) =>
      readFileSync(f, 'utf8')
        .split(/\r?\n/)
        .flatMap((line, i) => (BY_HAND.some((re) => re.test(line)) ? [`${f}:${i + 1}: ${line.trim().slice(0, 120)}`] : []))
    )
    expect(found).toEqual([])
  })

  it('there are seven, and the greeting’s own', () => {
    const sizes = (f: string) => [...readFileSync(f, 'utf8').matchAll(/--fs-[\w]+:\s*(\d+)px/g)].map((m) => Number(m[1]))
    expect([...new Set(sizes('src/renderer/styles/tokens.css'))]).toEqual([12, 13, 14, 16, 20, 28, 40, 54])
    for (const s of sizes('phone/src/styles.css')) expect([12, 13, 14, 16, 20, 28, 40, 54]).toContain(s)
  })
})
