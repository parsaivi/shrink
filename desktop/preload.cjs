const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  call: (id, method, args) => ipcRenderer.invoke('call', id, method, args),
  cancel: id => ipcRenderer.send('cancel', id),
  onProgress: f => { ipcRenderer.on('progress', (_, id, p) => f(id, p)); },
  pathOf: file => webUtils.getPathForFile(file),
});
