import { contextBridge, ipcRenderer } from 'electron'

// The hidden window with the microphone (src/main/voice/ear.ts): sound goes out, and what it should play comes in. The main process checks each word.
contextBridge.exposeInMainWorld('celesteEar', {
  send: (what: string, value?: unknown) => ipcRenderer.send('voice-ear', what, value),
  on: (hear: (what: string, value: unknown) => void) => ipcRenderer.on('voice-ear', (_event, what: string, value: unknown) => hear(what, value))
})
