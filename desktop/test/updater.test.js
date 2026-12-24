'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createUpdater, disabledReason, compareVersions, classifyError } = require('../updater');
const { resolveFeed, publishConfig } = require('../updater/feed');
const { verifyRelease } = require('../scripts/verify-release');
const { createDesktopRuntime, UPDATE_CHANNELS } = require('../main');
const { mockWorker } = require('./helpers/mock');

const SECRET = 'ghp_SECRET123 https://api.github.com/x C:\\Users\\someone';
const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeAutoUpdater({ latest = '0.2.0' } = {}) {
  const auto = Object.assign(new EventEmitter(), {
    calls: [],
    async checkForUpdates() { auto.calls.push('check'); auto.emit(latest ? 'update-available' : 'update-not-available', { version: latest, releaseNotes: SECRET }); },
    async downloadUpdate() { auto.calls.push('download'); },
    quitAndInstall(...args) { auto.calls.push(['install', ...args]); },
  });
  return auto;
}

function make(auto = fakeAutoUpdater(), extra = {}) {
  const logs = [];
  const updater = createUpdater({ currentVersion: '0.1.0', loadAutoUpdater: () => auto, log: (line) => logs.push(line), ...extra });
  return { auto, updater, logs };
}

test('versions compare numerically and only stable x.y.z is accepted', () => {
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
  assert.equal(compareVersions('0.2.0-beta.1', '0.1.0'), null);
  assert.equal(compareVersions(SECRET, '0.1.0'), null);
});

test('check, download and restart each need their own action', async () => {
  const { auto, updater } = make();
  assert.deepEqual([auto.autoDownload, auto.autoInstallOnAppQuit, auto.allowDowngrade, auto.allowPrerelease, auto.logger], [false, false, false, false, null]);
  updater.download(); updater.restart();
  assert.deepEqual(auto.calls, []);

  assert.equal((await updater.check()).phase, 'available');
  assert.deepEqual(auto.calls, ['check'], 'finding an update must not download it');
  updater.restart();
  assert.equal(updater.download().phase, 'downloading');
  updater.download();
  await tick();
  auto.emit('download-progress', { percent: 41.9 });
  assert.equal(updater.snapshot().percent, 41);
  auto.emit('update-downloaded', { version: '0.2.0', downloadedFile: SECRET });
  assert.equal(updater.snapshot().phase, 'downloaded');
  assert.deepEqual(auto.calls, ['check', 'download']);

  assert.equal(updater.later().dismissed, true);
  const rechecked = await updater.check();
  assert.deepEqual([rechecked.phase, rechecked.dismissed], ['downloaded', false], 'a check keeps the download');
  assert.equal(updater.restart().phase, 'installing');
  updater.restart();
  assert.deepEqual(auto.calls, ['check', 'download', ['install', false, true]]);
});

test('no update, an older version or a prerelease is never offered', async () => {
  for (const latest of [null, '0.1.0', '0.0.9', '0.2.0-beta.1']) {
    const { updater } = make(fakeAutoUpdater({ latest }));
    const state = await updater.check();
    assert.deepEqual([state.phase, state.version, state.canDownload], ['up-to-date', null, false], String(latest));
  }
});

test('restart is refused while a task is running', async () => {
  let busy = true;
  const { auto, updater } = make(fakeAutoUpdater(), { isBusy: () => busy });
  await updater.check(); updater.download(); await tick(); auto.emit('update-downloaded', {});
  const refused = updater.restart();
  assert.deepEqual([refused.phase, refused.canRestart], ['downloaded', true]);
  assert.match(refused.message, /current task/);
  assert.equal(auto.calls.length, 2);
  busy = false;
  assert.equal(updater.restart().phase, 'installing');
});

test('failures are reported with fixed text only, and can be retried', async () => {
  const auto = fakeAutoUpdater();
  const { updater, logs } = make(auto);
  const seen = [];
  updater.subscribe((state) => seen.push(state));

  const working = auto.checkForUpdates;
  auto.checkForUpdates = async () => { const error = new Error(SECRET); auto.emit('error', error, error.stack); throw error; };
  assert.equal((await updater.check()).phase, 'error');
  auto.checkForUpdates = working;
  await updater.check();

  auto.downloadUpdate = async () => { throw new Error(`sha512 checksum mismatch ${SECRET}`); };
  updater.download(); await tick();
  assert.deepEqual([updater.snapshot().phase, updater.snapshot().canDownload], ['error', true]);
  auto.downloadUpdate = async () => { auto.emit('update-downloaded', {}); };
  updater.download(); await tick();

  auto.quitAndInstall = () => { auto.emit('error', new Error(SECRET)); };
  const failed = updater.restart();
  assert.deepEqual([failed.phase, failed.canRestart], ['downloaded', true]);
  auto.emit('error', new Error(SECRET)); // a late error changes nothing
  assert.equal(updater.snapshot().phase, 'downloaded');

  assert.equal(logs.length, 3);
  assert.doesNotMatch(JSON.stringify([seen, logs]), /ghp_|github\.com|Users|releaseNotes/);
  assert.equal(classifyError(new Error('net::ERR_INTERNET_DISCONNECTED'), 'check'), 'offline');
  assert.equal(classifyError({ code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }, 'check'), 'feed');
  assert.equal(classifyError(SECRET, 'download'), 'download');
});

test('the startup check runs once, later, and stays quiet', async () => {
  const { auto, updater } = make(fakeAutoUpdater({ latest: null }), { startupDelayMs: 5 });
  updater.start(); updater.start();
  assert.deepEqual(auto.calls, []);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual([auto.calls, updater.snapshot().manual], [['check'], false]);
});

const installed = {
  app: { isPackaged: true }, platform: 'win32', env: {}, argv: [], resourcesPath: '/r', execPath: '/i/Calluna.exe',
  exists: () => true, readFile: () => 'provider: github\nowner: a\nrepo: b\n',
};

test('updates are enabled only for an NSIS install with a feed', () => {
  assert.equal(disabledReason(installed), null);
  const cases = {
    development: { app: { isPackaged: false } },
    switched_off: { argv: ['--smoke'] },
    platform: { platform: 'linux' },
    portable: { env: { PORTABLE_EXECUTABLE_FILE: 'x.exe' } },
    no_feed: { readFile: () => { throw new Error('ENOENT'); } },
    not_installed: { exists: () => false },
  };
  for (const [reason, change] of Object.entries(cases)) assert.equal(disabledReason({ ...installed, ...change }), reason);
});

test('a disabled updater never loads electron-updater', async () => {
  let loads = 0;
  const updater = createUpdater({ currentVersion: '0.1.0', disabled: 'development', loadAutoUpdater: () => { loads += 1; }, startupDelayMs: 0 });
  updater.start(); await updater.check(); updater.download(); updater.restart();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([loads, updater.snapshot().phase], [0, 'disabled']);
});

function fakeElectron(isPackaged) {
  const handlers = new Map(), sent = [], menus = [];
  const page = path.join(__dirname, '..', 'renderer', 'index.html');
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: pathToFileURL(page).href }, send: (channel, payload) => sent.push([channel, payload]), setWindowOpenHandler() {} });
    }
    setAlwaysOnTop() {} loadFile() {} showInactive() {} hide() {} isDestroyed() { return false; }
  }
  const app = Object.assign(new EventEmitter(), { isPackaged, getVersion: () => '0.1.0', whenReady: async () => {}, quit() {} });
  return {
    handlers, sent, menus, page, app, BrowserWindow,
    Tray: class { setToolTip() {} setContextMenu(menu) { menus.push(menu.map((item) => item.label).filter(Boolean)); } on() {} destroy() {} },
    Menu: { buildFromTemplate: (t) => t },
    nativeImage: { createEmpty: () => ({}) },
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
    desktopCapturer: { getSources: async () => [] },
    shell: { openExternal: async () => {} },
  };
}

test('a development run has no updater in the tray and never loads it', async () => {
  const electron = fakeElectron(false);
  let loads = 0;
  const runtime = createDesktopRuntime(electron, { worker: mockWorker(), page: electron.page, loadAutoUpdater: () => { loads += 1; } });
  await runtime.start();
  try {
    assert.equal(runtime.updater.snapshot().phase, 'disabled');
    assert.equal(loads, 0);
    assert.ok(!electron.menus.flat().some((label) => /update/i.test(label)));
  } finally { await runtime.backend.stop(); runtime.updater.stop(); }
});

test('update IPC is allowlisted, ignores arguments and drives tray and overlay', async () => {
  const electron = fakeElectron(true);
  const auto = fakeAutoUpdater();
  const runtime = createDesktopRuntime(electron, { worker: mockWorker(), page: electron.page, loadAutoUpdater: () => auto, updateEnvironment: installed });
  await runtime.start();
  try {
    assert.deepEqual([...electron.handlers.keys()].filter((c) => c.startsWith('update:')), [...UPDATE_CHANNELS]);
    const contents = runtime.window.webContents;
    const good = { sender: contents, senderFrame: contents.mainFrame };
    for (const channel of UPDATE_CHANNELS) await assert.rejects(async () => electron.handlers.get(channel)({ sender: {} }), /untrusted/);
    assert.deepEqual(auto.calls, []);

    await electron.handlers.get('update:check')(good, { url: 'https://evil.example' });
    assert.ok(electron.menus.at(-1).includes('Update 0.2.0 available…'));
    await electron.handlers.get('update:download')(good); await tick();
    auto.emit('update-downloaded', {});
    assert.ok(electron.menus.at(-1).includes('Restart to update to 0.2.0'));
    assert.ok(electron.menus.at(-1).includes('Quit'));
    const [channel, payload] = electron.sent.at(-1);
    assert.equal(channel, 'update:state');
    assert.deepEqual(Object.keys(payload).sort(), ['canCheck', 'canDownload', 'canRestart', 'currentVersion', 'dismissed', 'manual', 'message', 'percent', 'phase', 'version']);
    assert.equal((await electron.handlers.get('update:later')(good)).dismissed, true);
    assert.equal((await electron.handlers.get('update:restart')(good)).phase, 'installing');
  } finally { await runtime.backend.stop(); runtime.updater.stop(); }
});

test('preload exposes exactly the update channels', () => {
  const invoked = [];
  let api;
  const ipcRenderer = { invoke: (...args) => { invoked.push(args); }, on() {}, removeListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8'), {
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } } }),
  });
  for (const action of Object.values(api.update)) action('https://evil.example');
  assert.deepEqual(invoked.map((args) => args.join()), [...UPDATE_CHANNELS]);
});

test('the feed comes from repository metadata, and placeholders mean no feed', () => {
  for (const url of ['https://github.com/acme/calluna.git', 'git+https://github.com/acme/calluna', 'git@github.com:acme/calluna.git', 'github:acme/calluna', 'acme/calluna']) {
    assert.deepEqual(resolveFeed({ repository: { url } }), { owner: 'acme', repo: 'calluna' }, url);
  }
  assert.equal(resolveFeed({ repository: 'https://gitlab.com/acme/calluna' }), null);
  assert.equal(resolveFeed({ callunaRelease: { owner: 'REPLACE_WITH_GITHUB_OWNER', repo: 'REPLACE_WITH_GITHUB_REPO' } }), null);
  assert.equal(publishConfig({}), null);
  assert.equal(publishConfig({ callunaRelease: { owner: 'acme', repo: 'calluna' } })[0].private, false);
});

test('release verification catches missing and mismatched feed files', () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'calluna-release-'));
  const pkg = { version: '0.2.0', repository: 'acme/calluna' };
  try {
    assert.ok(verifyRelease(dist, pkg).problems.includes('Missing latest.yml'));
    for (const name of verifyRelease(dist, pkg).required) fs.writeFileSync(path.join(dist, name), 'installer');
    const sha512 = crypto.createHash('sha512').update('installer').digest('base64');
    const write = (hash) => fs.writeFileSync(path.join(dist, 'latest.yml'), `version: 0.2.0\nfiles:\n  - url: Calluna-Setup-0.2.0.exe\npath: Calluna-Setup-0.2.0.exe\nsha512: ${hash}\n`);
    write(sha512);
    assert.deepEqual(verifyRelease(dist, pkg).problems, []);
    write('AAAA');
    assert.match(verifyRelease(dist, pkg).problems[0], /sha512/);
  } finally { fs.rmSync(dist, { recursive: true, force: true }); }
});
