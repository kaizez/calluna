'use strict';

// Calluna desktop shell, adapted from the Nūs Companion overlay/tray lifecycle.
// Nūs Desktop source: https://github.com/potlakai/nus-desktop (MIT License).
// See NOTICE and LICENSE-NUS.

const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { createWorker } = require('./worker/probe');
const { createSpeechTransport } = require('./worker/speech');
const { createBackend } = require('./backend');
const { MODES } = require('./backend/protocol');
const { createUpdater, disabledReason } = require('./updater');

const IPC_CHANNELS = Object.freeze(['overlay:get-state', 'overlay:set-visible', 'screen:list', 'screen:capture', 'visual-context:request', 'visual-targets:request']);
const POINTER_CHANNELS = Object.freeze(['overlay:set-interactive']);
const BACKEND_CHANNELS =Object.freeze(['task:submit', 'task:confirm', 'task:cancel', 'local-agent:submit', 'local-agent:stop', 'local-agent:takeover', 'codex:status', 'codex:sign-in', 'codex:sign-out', 'provider:select', 'openai-auth:status', 'openai-auth:sign-in', 'openai-auth:sign-out', 'hermes-context:status', 'hermes-context:sync', 'mode:set', 'backend:get-info']);
const VOICE_CHANNELS = Object.freeze(['voice:get-state', 'voice:listen', 'voice:cancel']);
const UPDATE_CHANNELS =Object.freeze(['update:get-state', 'update:check', 'update:download', 'update:later', 'update:restart']);
const MAX_CAPTURE_SOURCES = 16;
const MAX_CAPTURE_DATA_URL_BYTES = 1_500_000;
const CURSOR_POLL_MS = 80;

function createOverlayState() {
  return { visible: true, alwaysOnTop: true, tray: true, sidecar: { available: false } };
}

function overlayWindowOptions(preloadPath, bounds = {}) {
  return {
    width: Number.isFinite(bounds.width) ? Math.max(320, Math.min(4096, bounds.width)) : 420,
    height: Number.isFinite(bounds.height) ? Math.max(120, Math.min(2160, bounds.height)) : 160,
    x: Number.isFinite(bounds.x) ? bounds.x : undefined,
    y: Number.isFinite(bounds.y) ? bounds.y : undefined,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    show: false,
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true },
  };
}

function normalizeCaptureRequest(value) {
  const requested = value && typeof value === 'object' ? value : {};
  const width = Number(requested.width || 640);
  const height = Number(requested.height || 360);
  return {
    width: Number.isFinite(width) ? Math.max(64, Math.min(1920, Math.floor(width))) : 640,
    height: Number.isFinite(height) ? Math.max(64, Math.min(1080, Math.floor(height))) : 360,
  };
}

async function captureScreenThumbnail(desktopCapturer, request) {
  const size = normalizeCaptureRequest(request);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const requestedDisplay = request && typeof request === 'object' ? String(request.displayId || '') : '';
  const source = sources.slice(0, MAX_CAPTURE_SOURCES).find((item) => !requestedDisplay || String(item.display_id || '') === requestedDisplay) || sources[0];
  if (!source || !source.thumbnail || typeof source.thumbnail.toDataURL !== 'function') throw new Error('screen capture unavailable');
  const dataUrl = source.thumbnail.toDataURL();
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) throw new Error('screen capture unavailable');
  if (Buffer.byteLength(dataUrl, 'utf8') > MAX_CAPTURE_DATA_URL_BYTES) throw new Error('screen capture exceeded the size limit');
  return { dataUrl, width: size.width, height: size.height, displayId: String(source.display_id || '').slice(0, 64) };
}

// IPC is only honoured from the main frame of the overlay window on our page.
function samePage(url, page) {
  try {
    const [a, b] = [path.resolve(fileURLToPath(url)), path.resolve(page)];
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch (_) { return false; }
}

function trustedSender(event, window, page) {
  if (!window || window.isDestroyed()) return false;
  const contents = window.webContents;
  return Boolean(event && event.sender === contents && event.senderFrame === contents.mainFrame && samePage(event.senderFrame.url, page));
}

function lockNavigation(window) {
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

function intersects(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function createDesktopRuntime(electron, options = {}) {
  if (!electron || !electron.app) throw new TypeError('electron runtime is required');
  const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, screen, desktopCapturer, shell, globalShortcut } = electron;
  const preload = options.preload || path.join(__dirname, 'preload.js');
  const page = options.page || path.join(__dirname, 'renderer', 'index.html');
  const state = createOverlayState();
  const worker = options.worker || createWorker({ resourcesPath: options.resourcesPath, platform: options.platform });
  let window = null;
  let highlightWindow = null;
  let tray = null;
  let backend = options.backend || null;
  let updater = options.updater || null;

  let cursorTimer = null;
  let lastCursor = '';

  function send(channel, payload) {
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
  }
  const overlayBounds = () => (window && !window.isDestroyed() && window.getBounds ? window.getBounds() : null);
  // The overlay covers the work area, so it is click-through except over its own
  // surfaces. forward keeps mouse moves reaching the renderer while it is.
  function setInteractive(interactive) {
    if (window && !window.isDestroyed()) window.setIgnoreMouseEvents?.(!interactive, { forward: true });
    return interactive;
  }
  // Windows does not forward moves reliably, so the cursor is also polled.
  function watchCursor(on) {
    clearInterval(cursorTimer);
    cursorTimer = null;
    lastCursor = '';
    if (!on || typeof screen.getCursorScreenPoint !== 'function') return;
    cursorTimer = setInterval(() => {
      const own = overlayBounds();
      if (!own) return;
      const point = screen.getCursorScreenPoint();
      const next = { x: point.x - own.x, y: point.y - own.y };
      const key = `${next.x},${next.y}`;
      if (key === lastCursor) return;
      lastCursor = key;
      send('overlay:cursor', next);
    }, CURSOR_POLL_MS);
    cursorTimer.unref?.();
  }
  function sendState() { send('overlay:state', { ...state }); }
  function createWindow() {
    const area = screen.getPrimaryDisplay().workArea;
    window = new BrowserWindow(overlayWindowOptions(preload, { x: area.x, y: area.y, width: area.width, height: area.height }));
    window.setAlwaysOnTop(true);
    // Click-through from the first frame: a renderer that fails cannot block the screen.
    setInteractive(false);
    if (window.webContents.on) lockNavigation(window);
    window.loadFile(page);
    window.on('closed', () => { window = null; });
    return window;
  }
  function setVisible(visible) {
    state.visible = Boolean(visible);
    // The microphone is never left open behind a hidden overlay.
    if (!state.visible) backend?.voice?.cancel();
    if (!window) createWindow();
    if (state.visible) window.showInactive(); else { setInteractive(false); window.hide(); }
    watchCursor(state.visible);
    sendState();
    return { visible: state.visible };
  }

  // Click-through ring drawn over the target control (Nūs-style guidance).
  function highlight(rect, label) {
    if (!rect) return;
    const dip = screen.screenToDipRect ? screen.screenToDipRect(null, { x: rect.x, y: rect.y, width: rect.w, height: rect.h }) : { x: rect.x, y: rect.y, width: rect.w, height: rect.h };
    const display = screen.getDisplayMatching(dip);
    destroyGuide();
    const guide = new BrowserWindow({
      ...display.bounds, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
      webPreferences: { preload: path.join(__dirname, 'highlight-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    highlightWindow = guide;
    guide.setIgnoreMouseEvents(true);
    guide.setAlwaysOnTop(true, 'screen-saver');
    lockNavigation(guide);
    guide.webContents.once('did-finish-load', () => {
      if (guide.isDestroyed()) return;
      guide.webContents.send('highlight:show', { x: dip.x - display.bounds.x, y: dip.y - display.bounds.y, width: dip.width, height: dip.height, label: String(label || '').slice(0, 60) });
      guide.showInactive();
    });
    guide.loadFile(path.join(__dirname, 'renderer', 'highlight.html'));
    // The Knot's thread runs to the control when it is on the overlay's display.
    const own = overlayBounds();
    if (own && intersects(own, dip)) send('guide:target', { x: dip.x - own.x, y: dip.y - own.y, w: dip.width, h: dip.height, label: String(label || '').slice(0, 80) });
    else send('guide:clear');
  }
  function destroyGuide() {
    if (highlightWindow && !highlightWindow.isDestroyed()) highlightWindow.destroy();
    highlightWindow = null;
  }
  function clearHighlight() {
    destroyGuide();
    send('guide:clear');
  }

  function trayMenu() {
    const update = updater?.snapshot();
    const items = [];
    if (update && update.phase !== 'disabled') {
      items.push({ type: 'separator' });
      if (update.canRestart) items.push({ label: `Restart to update to ${update.version}`, click: () => { setVisible(true); updater.restart(); } });
      else if (update.canDownload) items.push({ label: `Update ${update.version} available…`, click: () => { setVisible(true); updater.check(); } });
      items.push({ label: 'Check for updates', enabled: update.canCheck, click: () => { setVisible(true); updater.check(); } });
    }
    return Menu.buildFromTemplate([
      { label: 'Show Calluna overlay', click: () => setVisible(true) },
      { label: 'Hide Calluna overlay', click: () => setVisible(false) },
      { label: 'Stop current task', click: () => { backend?.voice?.cancel(); const id = backend?.tasks.activeTaskId(); if (id) backend.tasks.cancel(id); } },
      ...items,
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]);
  }

  function forwardUpdate(update) {
    if (tray) {
      tray.setContextMenu(trayMenu());
      const notice = update.canRestart ? ` - update ${update.version} ready` : update.canDownload ? ` - update ${update.version} available` : '';
      tray.setToolTip(`Calluna Companion${notice}`);
    }
    if (window && !window.isDestroyed()) window.webContents.send('update:state', update);
  }

  function createUpdates() {
    if (!updater) {
      updater = createUpdater({
        currentVersion: app.getVersion ? app.getVersion() : '0.0.0',
        disabled: options.loadAutoUpdater ? disabledReason({ app, resourcesPath: options.resourcesPath, ...options.updateEnvironment }) : 'unavailable',
        loadAutoUpdater: options.loadAutoUpdater,
        isBusy: () => Boolean(backend?.tasks.activeTaskId()),
      });
    }
    updater.subscribe(forwardUpdate);
  }

  function createTray() {
    if (tray) return tray;
    const icon = nativeImage.createFromPath ? nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')) : nativeImage.createEmpty();
    tray = new Tray(icon);
    tray.setToolTip('Calluna Companion');
    tray.setContextMenu(trayMenu());
    tray.on('click', () => setVisible(!state.visible));
    return tray;
  }
  async function listScreens(request) {
    const size = normalizeCaptureRequest(request);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    return sources.slice(0, MAX_CAPTURE_SOURCES).map((source) => ({ id: String(source.id).slice(0, 256), name: String(source.name).slice(0, 160), displayId: String(source.display_id || '').slice(0, 64) }));
  }

  function registerIpc() {
    const handle = (channel, fn) => ipcMain.handle(channel, (event, value) => {
      if (!trustedSender(event, window, page)) throw new Error('untrusted sender');
      return fn(value);
    });
    handle('overlay:get-state', () => ({ ...state }));
    handle('overlay:set-visible', (value) => setVisible(value));
    handle('overlay:set-interactive', (value) => setInteractive(value === true));
    handle('screen:list',(request) => listScreens(request));
    handle('screen:capture', (request) => captureScreenThumbnail(desktopCapturer, request));
    handle('visual-context:request', async (request) => {
      if (!backend?.visualContext) return { status: 'unavailable', reason: 'backend_unavailable' };
      try {
        const capture = await captureScreenThumbnail(desktopCapturer, request);
        return backend.visualContext.request({ image: capture.dataUrl, displayId: capture.displayId, purpose: request?.purpose });
      } catch (error) {
        return { status: 'unavailable', reason: 'capture_unavailable', message: error.message };
      }
    });
    handle('visual-targets:request', async (request) => {
      if (!backend?.visualTargets) return { status: 'vision-unavailable', candidates: [] };
      try { const capture = await captureScreenThumbnail(desktopCapturer, request); return backend.visualTargets.find({ image: capture.dataUrl, displayId: capture.displayId, purpose: request?.purpose }); }
      catch (_) { return { status: 'vision-unavailable', reason: 'capture_unavailable', candidates: [] }; }
    });
    handle('task:submit', async (text) => {
      if (!backend) return { ok: false, message: 'The backend is not running.' };
      try {
        if (backend.agentProvider?.available?.()) {
          const result = await backend.agent.run(String(text ?? '').slice(0, 4000), 'typed');
          return { ok: result?.status === 'completed', localAgent: true, result, ...(result?.status !== 'completed' ? { message: result?.reason || 'Codex is unavailable; no action was taken.' } : {}) };
        }
        const reply = await backend.pipeline.submitText({ source: 'typed', text: String(text ?? '') });
        return reply.status === 'escalated' ? { ok: false, escalated: true, message: reply.message } : { ok: true, ...reply };
      }
      catch (error) { return { ok: false, message: error.name === 'ProtocolError' ? error.message : 'That request failed.' }; }
    });
    handle('task:confirm', (value) => Boolean(backend?.tasks.confirm(String(value?.taskId), String(value?.confirmationId), value?.approve === true)));
    handle('task:cancel', (taskId) => Boolean(backend?.tasks.cancel(String(taskId))));
    handle('local-agent:submit', async (value) => backend?.agent ? backend.agent.run(String(value?.text || value || '').slice(0, 4000), String(value?.source || 'typed')) : { status: 'unavailable', reason: 'backend_unavailable' });
    handle('local-agent:stop', () => Boolean(backend?.agent?.stop('user_stop')));
    handle('local-agent:takeover', (value) => Boolean(backend?.agent?.takeover(String(value?.source || 'user'))));
    handle('codex:status', () => backend?.codexProvider?.status?.() || { status: 'unavailable', reason: 'backend_unavailable' });
    handle('codex:sign-in', () => backend?.codexProvider?.signIn?.() || { status: 'unavailable', reason: 'backend_unavailable' });
    handle('codex:sign-out', () => backend?.codexProvider?.signOut?.() || { status: 'unavailable', reason: 'backend_unavailable' });
    handle('provider:select', (value) => backend?.agentProvider?.select?.(value) || 'codex');
    handle('openai-auth:status', () => backend?.auth?.status?.() || { status: 'unavailable', reason: 'backend_unavailable' });
    handle('openai-auth:sign-in', () => backend?.auth?.signIn?.() || { status: 'unavailable', reason: 'backend_unavailable' });
    handle('openai-auth:sign-out', () => backend?.auth?.signOut?.() || { status: 'unavailable', reason: 'backend_unavailable' });
    handle('hermes-context:status', () => backend?.contextSync?.status?.() || { status: 'unavailable', reason: 'backend_unavailable' });
    handle('hermes-context:sync', () => backend?.contextSync?.sync?.() || { status: 'unavailable', reason: 'backend_unavailable' });
    // No renderer values are read. listen returns at once; progress arrives as voice:state.
    handle('voice:get-state', () => backend?.voice.state() ?? null);
    handle('voice:listen', () => { backend?.voice.listen().catch(() => {}); return backend?.voice.state() ?? null; });
    handle('voice:cancel', () => Boolean(backend?.voice.cancel()));
    handle('mode:set', (mode) => (backend && MODES.includes(mode) ? backend.store.setModeCeiling(mode) : null));
    handle('backend:get-info', () => ({ running: Boolean(backend), mode: backend?.store.modeCeiling || 'Teach' }));
    // No renderer values are read: each is a fixed action returning public state.
    handle('update:get-state', () => updater?.snapshot() ?? null);
    handle('update:check', () => updater?.check() ?? null);
    handle('update:download', () => updater?.download() ?? null);
    handle('update:later', () => updater?.later() ?? null);
    handle('update:restart', () => updater?.restart() ?? null);
  }

  function forwardEvent(event) {
    // A prompt nobody can see cannot be answered.
    if (event.event === 'confirmation' && !state.visible) setVisible(true);
    if (!window || window.isDestroyed()) return;
    const preview = event.event === 'confirmation' ? backend.tasks.preview(event.taskId, event.data.confirmationId) : '';
    window.webContents.send('task:event', preview ? { ...event, preview } : event);
  }

  async function startBackend() {
    try {
      if (!backend) {
        backend = createBackend({
          worker,
          dataDir: options.dataDir || (app.getPath ? app.getPath('userData') : null),
          openExternal: (url) => shell.openExternal(url),
          highlight, clearHighlight,
          beforeAct: () => window?.blur?.(),
          env: { ...process.env, CALLUNA_HERMES_ENABLED: process.env.CALLUNA_HERMES_ENABLED || '1', CALLUNA_HERMES_VISION_URL: process.env.CALLUNA_HERMES_VISION_URL || '' },
          capture: () => captureScreenThumbnail(desktopCapturer, { width: 640, height: 360 }),
          keyResolver: options.resolveSecret,
          annotate: (target) => highlight({ x: target.x, y: target.y, w: target.w, h: target.h }, target.label),
          voiceTransports: { windowsSpeech: createSpeechTransport({ resourcesPath: options.resourcesPath, platform: options.platform }) },
        });
      }
      backend.tasks.subscribe(forwardEvent);
      backend.agent?.subscribe((event) => { if (window && !window.isDestroyed()) window.webContents.send('agent:state', event); });
      backend.voice.subscribe((voiceState) => { if (window && !window.isDestroyed()) window.webContents.send('voice:state', voiceState); });
      await backend.start();
      backend.contextSync?.start?.();
    } catch (error) {
      console.error('[calluna-desktop] backend failed to start:', error.message);
      backend = null;
    }
  }

  async function start() {
    await app.whenReady();
    worker.on('availability', (available) => { state.sidecar = worker.status(); state.sidecar.available = available; delete state.sidecar.script; delete state.sidecar.lastError; sendState(); });
    worker.on('event', (event) => { if (['takeover', 'mouse_takeover', 'keyboard_takeover'].includes(event?.ev)) backend?.agent?.takeover(event.ev); });
    worker.start();
    state.sidecar = { available: Boolean(worker.status().available) };
    createWindow();
    // Follow the work area when the taskbar, resolution or scaling changes.
    screen.on?.('display-metrics-changed', () => { if (window && !window.isDestroyed()) window.setBounds(screen.getPrimaryDisplay().workArea); });
    createUpdates();
    createTray();
    registerIpc();
    await startBackend();
    setVisible(true);
    updater.start();
    globalShortcut?.register('CommandOrControl+Shift+Space', () => { setVisible(true); window.focus?.(); send('quick:open'); });
    globalShortcut?.register('CommandOrControl+Shift+Escape', () => { backend?.agent?.takeover('keyboard'); const id = backend?.tasks?.activeTaskId(); if (id) backend.tasks.cancel(id); send('agent:state', { event: 'takeover', reason: 'keyboard' }); });
    app.on('window-all-closed', (event) => event?.preventDefault?.());
    app.on('before-quit', () => { updater.stop(); watchCursor(false); globalShortcut?.unregisterAll(); clearHighlight(); backend?.stop(); worker.stop(); if (tray) tray.destroy(); });
    return { state: { ...state }, window, tray, backend };
  }
  return { start, setVisible, listScreens, registerIpc, highlight, clearHighlight, state, worker, get backend() { return backend; }, get updater() { return updater; }, get window() { return window; }, get tray() { return tray; } };
}

module.exports = { IPC_CHANNELS, POINTER_CHANNELS, BACKEND_CHANNELS, VOICE_CHANNELS, UPDATE_CHANNELS, MAX_CAPTURE_SOURCES, MAX_CAPTURE_DATA_URL_BYTES, createOverlayState, overlayWindowOptions, normalizeCaptureRequest, captureScreenThumbnail, trustedSender, createDesktopRuntime };
