const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('test', {
  onShow: (f) => ipcRenderer.on('show', (_e, s) => f(s)),
  onSay: (f) => ipcRenderer.on('say', (_e, text) => f(text)),
  shown: (rects) => ipcRenderer.send('shown', rects),
  clicked: (id) => ipcRenderer.send('clicked', id)
})
