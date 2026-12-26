// The page of the bar: what to say, a few buttons, and the microphone.
const $ = (id) => document.getElementById(id)
const STATES = { ready: 'Waiting for the keys', listening: 'Listening…', thinking: 'Working…', right: 'Right' }

const button = ({ id, label }) => {
  const b = document.createElement('button')
  b.textContent = label
  b.dir = 'auto'
  b.addEventListener('click', () => window.bar.press(id))
  return b
}
window.bar.onShow((view) => {
  document.body.className = view.state ?? ''
  for (const k of ['part', 'big', 'small']) $(k).textContent = view[k] ?? ''
  $('state').textContent = STATES[view.state] ?? ''
  $('list').replaceChildren(...(view.list ?? []).map(button))
  $('buttons').replaceChildren(...(view.buttons ?? []).map(button))
})

let recording = false
window.bar.onRecord((on) => { recording = on })
window.bar.onMicrophone(async ({ rate }) => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } })
    const context = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' })
    await context.audioWorklet.addModule('bar-sound.js')
    const pieces = new AudioWorkletNode(context, 'pieces', { numberOfOutputs: 0 })
    let first
    const arrived = new Promise((resolve) => { first = resolve })
    pieces.port.onmessage = ({ data }) => {
      first()
      // While the keys are not held, the sound is thrown away here.
      if (recording) window.bar.sound(new Uint8Array(data.buffer))
      $('level').hidden = false
      $('level').firstElementChild.style.width = `${Math.min(100, Math.sqrt(Math.max(...data) / 32767) * 120)}%`
    }
    context.createMediaStreamSource(stream).connect(pieces)
    await context.resume()
    await arrived
    const [track] = stream.getAudioTracks()
    window.bar.microphone({ name: track.label, latency: track.getSettings().latency, baseLatency: context.baseLatency, rate: context.sampleRate })
  } catch (err) {
    window.bar.microphone({ error: err.name === 'NotAllowedError' ? 'Windows does not allow it' : err.name === 'NotFoundError' ? 'there is none' : `${err.name}: ${err.message}` })
  }
})
