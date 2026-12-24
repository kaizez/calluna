'use strict';

// Bounded renderer bridge: expose only typed, low-volume overlay operations.
const { contextBridge, ipcRenderer } = require('electron');
const ALLOWED_EVENTS = new Set(['overlay:state', 'task:event', 'voice:state', 'update:state', 'overlay:cursor', 'guide:target', 'guide:clear', 'quick:open']);

contextBridge.exposeInMainWorld('calluna', {
  getState: () => ipcRenderer.invoke('overlay:get-state'),
  setVisible: (visible) => ipcRenderer.invoke('overlay:set-visible', Boolean(visible)),
  // False makes the overlay click-through; only a boolean crosses.
  setInteractive: (interactive) => ipcRenderer.invoke('overlay:set-interactive', interactive === true),
  listScreens: (request) => ipcRenderer.invoke('screen:list', request && typeof request === 'object' ? request : {}),
  submit: (text) => ipcRenderer.invoke('task:submit', String(text).slice(0, 4000)),
  confirm: (taskId, confirmationId, approve) => ipcRenderer.invoke('task:confirm', { taskId: String(taskId), confirmationId: String(confirmationId), approve: approve === true }),
  cancel: (taskId) => ipcRenderer.invoke('task:cancel', String(taskId)),
  setMode: (mode) => ipcRenderer.invoke('mode:set', String(mode)),
  getBackendInfo: () => ipcRenderer.invoke('backend:get-info'),
  voice: Object.freeze({
    getState: () => ipcRenderer.invoke('voice:get-state'),
    listen: () => ipcRenderer.invoke('voice:listen'),
    cancel: () => ipcRenderer.invoke('voice:cancel'),
  }),
  update: Object.freeze({
    getState: () => ipcRenderer.invoke('update:get-state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    later: () => ipcRenderer.invoke('update:later'),
    restart: () => ipcRenderer.invoke('update:restart'),
  }),
  on: (channel, callback) => {
    if (!ALLOWED_EVENTS.has(channel) || typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
