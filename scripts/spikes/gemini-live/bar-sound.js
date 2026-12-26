// Runs next to the microphone: hands on its sound in pieces of 32 ms.
class Pieces extends AudioWorkletProcessor {
  piece = new Int16Array(512)
  at = 0
  process([input]) {
    for (const s of input[0] ?? []) {
      this.piece[this.at++] = Math.max(-1, Math.min(1, s)) * 32767
      if (this.at === this.piece.length) {
        this.port.postMessage(this.piece)
        this.at = 0
      }
    }
    return true
  }
}
registerProcessor('pieces', Pieces)
