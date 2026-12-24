'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('highlight', {
  onShow: (callback) => ipcRenderer.on('highlight:show', (_event, target) => callback(target)),
});
