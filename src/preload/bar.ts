import { contextBridge, ipcRenderer } from 'electron'

// The bar of voice control (src/main/desktop/voice-bar.ts) can say what the person did on it, and hears how loud they talk. The main process checks each word.
contextBridge.exposeInMainWorld('celesteBar', {
  send: (what: string, value?: string | number) => ipcRenderer.send('voice-bar', what, value),
  onLevel: (hear: (level: number) => void) => ipcRenderer.on('voice-level', (_event, level: number) => hear(level))
})
