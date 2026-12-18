const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('keygenAPI', {
  init: () => ipcRenderer.invoke('kg:init'),
  generateKey: (opts) => ipcRenderer.invoke('kg:generate', opts),
  verifyKey: (opts) => ipcRenderer.invoke('kg:verify', opts),
  deleteRecord: (id) => ipcRenderer.invoke('kg:deleteRecord', id)
});
