'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('relay', {
  call: (name, ...args) => ipcRenderer.invoke('relay', name, args),
  on: (fn) => ipcRenderer.on('relay', (_e, kind, data) => fn(kind, data)),
});
