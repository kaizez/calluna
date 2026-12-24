const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createDesktopRuntime, IPC_CHANNELS, BACKEND_CHANNELS, VOICE_CHANNELS, UPDATE_CHANNELS } = require('../main');
const { mockWorker } = require('./helpers/mock');

const page = path.join(__dirname, '..', 'renderer', 'index.html');

function fakeElectron() {
  const handlers = new Map(), windows = [], sent = [];
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super(); this.options = options; windows.push(this);
      const mainFrame = { url: pathToFileURL(page).href };
      this.webContents = Object.assign(new EventEmitter(), { mainFrame, send: (channel, payload) => sent.push([channel, payload]), setWindowOpenHandler: (fn) => { this.openHandler = fn; } });
    }
    setAlwaysOnTop() {} loadFile() {} showInactive() {} hide() {} isDestroyed() { return false; }
  }
  const app = Object.assign(new EventEmitter(), { whenReady: async () => {}, quit() {} });
  return {
    handlers, windows, sent, BrowserWindow, app,
    Tray: class { setToolTip() {} setContextMenu() {} on() {} destroy() {} },
    Menu: { buildFromTemplate: (t) => t },
    nativeImage: { createEmpty: () => ({}) },
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
    desktopCapturer: { getSources: async () => [] },
    shell: { openExternal: async () => {} },
  };
}

test('every IPC handler rejects anything but the overlay main frame', async () => {
  const electron = fakeElectron();
  const runtime = createDesktopRuntime(electron, { worker: mockWorker(), page });
  await runtime.start();
  try {
    assert.deepEqual([...electron.handlers.keys()].sort(), [...IPC_CHANNELS, ...BACKEND_CHANNELS, ...VOICE_CHANNELS, ...UPDATE_CHANNELS].sort());
    const contents = runtime.window.webContents;
    const forged = [
      { sender: {}, senderFrame: contents.mainFrame },
      { sender: contents, senderFrame: { url: contents.mainFrame.url } },
      {},
    ];
    for (const [channel, handler] of electron.handlers) {
      for (const event of forged) await assert.rejects(async () => handler(event, 'x'), /untrusted/, channel);
    }
    const good = { sender: contents, senderFrame: contents.mainFrame };
    assert.equal((await electron.handlers.get('task:submit')(good, 'make tea')).ok, false);
    assert.equal(await electron.handlers.get('mode:set')(good, 'Root'), null);
    contents.mainFrame.url = 'https://evil.example/';
    await assert.rejects(async () => electron.handlers.get('task:submit')(good, 'open x'), /untrusted/);
  } finally { await runtime.backend.stop(); }
});

test('windows are sandboxed, cannot navigate, and the CSP forbids remote content', async () => {
  const electron = fakeElectron();
  const runtime = createDesktopRuntime(electron, { worker: mockWorker(), page });
  await runtime.start();
  try {
    const [overlay] = electron.windows;
    assert.deepEqual([overlay.options.webPreferences.sandbox, overlay.options.webPreferences.contextIsolation, overlay.options.webPreferences.nodeIntegration], [true, true, false]);
    assert.deepEqual(overlay.openHandler(), { action: 'deny' });
    for (const name of ['index.html', 'highlight.html']) assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', name), 'utf8'), /default-src 'none'/);
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8'), /innerHTML|insertAdjacentHTML|eval\(/);
  } finally { await runtime.backend.stop(); }
});
