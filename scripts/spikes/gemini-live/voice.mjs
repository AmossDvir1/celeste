// The spoken commands, made once with the voice that comes with Windows, so every run says exactly the same thing and the moment the
// last word ends is known from the sound itself.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const RATE = 16_000

/** The samples of a 16-bit mono WAV file. */
function samplesOf(file) {
  const b = readFileSync(file)
  if (b.toString('latin1', 0, 4) !== 'RIFF') throw new Error(`${file} is not a WAV file`)
  let data
  for (let at = 12; at + 8 <= b.length; ) {
    const id = b.toString('latin1', at, at + 4)
    const size = b.readUInt32LE(at + 4)
    if (id === 'fmt ') {
      const [kind, channels, rate, bits] = [b.readUInt16LE(at + 8), b.readUInt16LE(at + 10), b.readUInt32LE(at + 12), b.readUInt16LE(at + 22)]
      if (kind !== 1 || channels !== 1 || rate !== RATE || bits !== 16) throw new Error(`${file} has the wrong sound format`)
    }
    if (id === 'data') data = b.subarray(at + 8, at + 8 + size)
    at += 8 + size + (size % 2)
  }
  if (!data?.length) throw new Error(`${file} holds no sound`)
  return new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length - (data.length % 2)))
}

/** Where the voice starts and ends, in milliseconds: the first and last 10 ms that are louder than 2% of the loudest (more for a real room, which is never quiet). */
export function speechBounds(samples, share = 0.02) {
  const step = RATE / 100
  const level = []
  for (let i = 0; i < samples.length; i += step) {
    let sum = 0
    const part = samples.subarray(i, i + step)
    for (const s of part) sum += s * s
    level.push(Math.sqrt(sum / part.length))
  }
  const floor = Math.max(...level) * share
  return { startMs: level.findIndex((l) => l > floor) * 10, endMs: (level.findLastIndex((l) => l > floor) + 1) * 10 }
}

/** One entry per text: the samples, trimmed to 100 ms before the first word, and when the last word ends. */
export function speak(texts, folder) {
  mkdirSync(folder, { recursive: true })
  const files = texts.map((t) => join(folder, `${t.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')}.wav`))
  const missing = texts.flatMap((text, i) => (existsSync(files[i]) ? [] : [{ text, file: files[i] }]))
  if (missing.length) {
    // One start of PowerShell for all of them: it is slow to start.
    const list = join(folder, 'list.json')
    writeFileSync(list, JSON.stringify(missing))
    const script = [
      'Add-Type -AssemblyName System.Speech',
      '$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      'foreach ($c in (Get-Content -Raw -Encoding UTF8 $env:SPIKE_LIST | ConvertFrom-Json)) { $s.SetOutputToWaveFile($c.file, $f); $s.Speak($c.text) }',
      '$s.Dispose()'
    ].join('; ')
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, SPIKE_LIST: list }, timeout: 120_000 })
  }
  return files.map((file, i) => {
    const all = samplesOf(file)
    const { startMs, endMs } = speechBounds(all)
    const cut = Math.max(0, startMs - 100)
    return { text: texts[i], samples: all.slice((cut * RATE) / 1000, (endMs * RATE) / 1000), endMs: endMs - cut }
  })
}
