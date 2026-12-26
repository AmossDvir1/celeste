const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('bar', {
  onShow: (f) => ipcRenderer.on('show', (_e, view) => f(view)),
  onMicrophone: (f) => ipcRenderer.on('microphone', (_e, o) => f(o)),
  onRecord: (f) => ipcRenderer.on('record', (_e, on) => f(on)),
  press: (id) => ipcRenderer.send('bar-press', id),
  microphone: (result) => ipcRenderer.send('bar-microphone', result),
  sound: (piece) => ipcRenderer.send('bar-sound', piece)
})
