const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createDesktopRuntime, IPC_CHANNELS, POINTER_CHANNELS, BACKEND_CHANNELS, VOICE_CHANNELS, UPDATE_CHANNELS } = require('../main');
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
    assert.deepEqual([...electron.handlers.keys()].sort(), [...IPC_CHANNELS, ...POINTER_CHANNELS, ...BACKEND_CHANNELS, ...VOICE_CHANNELS, ...UPDATE_CHANNELS].sort());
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
    for (const name of ['renderer.js', 'knot3d.js', 'strand.js']) {
      assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'renderer', name), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/, name);
    }
    // The CSP has no unsafe-inline, so markup must not rely on inline code or style.
    assert.doesNotMatch(fs.readFileSync(page, 'utf8'), /\sstyle=|\son[a-z]+=|<style|unsafe-/);
  } finally { await runtime.backend.stop(); }
});

test('the overlay starts click-through, and target rects are relative to it', async () => {
  const electron = fakeElectron();
  const ignored = [];
  electron.BrowserWindow.prototype.setIgnoreMouseEvents = (...args) => { ignored.push(args); };
  electron.BrowserWindow.prototype.getBounds = () => ({ x: 100, y: 40, width: 1820, height: 1000 });
  electron.BrowserWindow.prototype.destroy = () => {};
  electron.screen.getDisplayMatching = () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } });
  const runtime = createDesktopRuntime(electron, { worker: mockWorker(), page });
  await runtime.start();
  try {
    assert.deepEqual(ignored[0], [true, { forward: true }]);
    const contents = runtime.window.webContents;
    const good = { sender: contents, senderFrame: contents.mainFrame };
    for (const [value, ignore] of [[true, false], ['yes', true], [{}, true]]) {
      await electron.handlers.get('overlay:set-interactive')(good, value);
      assert.equal(ignored.at(-1)[0], ignore);
    }
    runtime.highlight({ x: 300, y: 240, w: 80, h: 30 }, 'Save');
    assert.deepEqual(electron.sent.at(-1), ['guide:target', { x: 200, y: 200, w: 80, h: 30, label: 'Save' }]);
    runtime.clearHighlight();
    assert.equal(electron.sent.at(-1)[0], 'guide:clear');
    runtime.highlight({ x: 4000, y: 240, w: 80, h: 30 }, 'Other display');
    assert.equal(electron.sent.at(-1)[0], 'guide:clear');
  } finally { await runtime.backend.stop(); }
});

test('preload adds only a boolean pointer channel and a fixed event allowlist', () => {
  const invoked = [], subscribed = [];
  let api;
  const ipcRenderer = { invoke: (...args) => { invoked.push(args); }, on: (channel) => subscribed.push(channel), removeListener() {} };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8'), {
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } } }),
  });
  api.setInteractive(true); api.setInteractive('true');
  assert.deepEqual(invoked.map((args) => args.join()), ['overlay:set-interactive,true', 'overlay:set-interactive,false']);
  const allowed = ['overlay:state', 'task:event', 'voice:state', 'update:state', 'overlay:cursor', 'guide:target', 'guide:clear', 'quick:open'];
  for (const channel of [...allowed, 'task:confirm', 'highlight:show']) api.on(channel, () => {});
  assert.deepEqual(subscribed, allowed);
});
