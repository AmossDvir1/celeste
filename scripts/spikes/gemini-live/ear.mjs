// Starts the ear on this PC (ear.cs) and asks it what was said. It is right for "open the settings", and must keep quiet about the rest.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { speechBounds } from './voice.mjs'

const SURE = 0.6 // below this it says nothing and Gemini decides
const WHOLE = 0.8 // the part of the speech that the button's words must cover, so a piece of a longer request is not taken for all of it
/** The words that matter: capitals and small words are heard differently each time. */
const plain = (text) => text.toLowerCase().split(/\s+/).filter((w) => w && !['the', 'my', 'a'].includes(w)).join(' ')

function program(folder) {
  mkdirSync(folder, { recursive: true })
  const source = join(import.meta.dirname, 'ear.cs')
  const exe = join(folder, 'ear.exe')
  if (!existsSync(exe) || statSync(exe).mtimeMs < statSync(source).mtimeMs) {
    const net = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')
    execFileSync(join(net, 'csc.exe'), ['/nologo', '/optimize+', `/out:${exe}`, `/reference:${join(net, 'WPF', 'System.Speech.dll')}`, source], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
  }
  return exe
}

export class Ear {
  #answer = null
  #heard = {}
  #pieces = []

  constructor(folder) {
    this.child = spawn(program(folder), { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    this.ready = new Promise((resolve, reject) => {
      this.child.once('error', reject)
      this.child.once('exit', (code) => reject(new Error(`The ear on this PC stopped (code ${code})`)))
      createInterface({ input: this.child.stdout }).on('line', (line) => {
        if (line === 'ready') return resolve()
        const [sure, lasted, name, text] = line.slice(2).split('|')
        this.#heard[line[0]] = { sure: Number(sure), lasted: Number(lasted), name, text }
        const { B: button, W: words } = this.#heard
        if (!button || !words) return
        const whole = button.lasted / this.#spokeMs()
        // The one that knows only buttons turns "don't mute it" into "mute". So it counts only when the other one, which knows any words, heard the same.
        const same = plain(words.text) === plain(button.text)
        this.#answer?.({ at: performance.now(), sure: button.sure, whole, name: button.name, text: button.text, words: words.text, take: !!button.name && button.sure >= SURE && whole >= WHOLE && same })
      })
    })
  }

  #tell(line) { this.child.stdin.write(`${line}\n`) }
  /** How long the voice itself was, without the quiet before and after it. */
  #spokeMs() {
    const all = new Int16Array(this.#pieces.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of this.#pieces) { all.set(p, at); at += p.length }
    const { startMs, endMs } = speechBounds(all)
    return endMs - startMs
  }
  /** The buttons on the screen now. Two with one name cannot be told apart, so neither is listened for. */
  names(all) { this.#tell(`N ${all.filter((n) => all.indexOf(n) === all.lastIndexOf(n)).join('|')}`) }
  /** A command starts. Resolves, some time after `end()`, with what was heard. */
  start() {
    const heard = new Promise((resolve) => { this.#answer = resolve })
    this.#heard = {}
    this.#pieces = []
    this.#tell('S')
    return heard
  }
  sound(piece) {
    this.#pieces.push(piece)
    this.#tell(`A ${Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength).toString('base64')}`)
  }
  end() { this.#tell('E') }
  close() { this.child.removeAllListeners('exit'); this.child.stdin.end() }
}
