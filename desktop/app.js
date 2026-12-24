'use strict';

// Electron entry point. main.js only defines the runtime, so tests can load it
// without starting anything (Electron does not set require.main to the entry).
const electron = require('electron');
const { createDesktopRuntime } = require('./main');

const { app } = electron;

// Starts the real app, checks overlay, tray, bridge and backend, then exits.
async function smoke(runtime) {
  const { window, tray, backend } = await runtime.start();
  if (window.webContents.isLoading()) await new Promise((resolve, reject) => { window.webContents.once('did-finish-load', resolve); window.webContents.once('did-fail-load', reject); });
  const health = await fetch(`http://127.0.0.1:${backend.port}/v1/health`).then((r) => r.json());
  const bridge = await window.webContents.executeJavaScript('window.calluna.getBackendInfo()');
  if (!tray || !health.ok || !bridge.running) throw new Error('smoke checks failed');
  console.log('[calluna-desktop] smoke ok: overlay, tray, preload bridge, backend health');
  app.quit();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId('com.calluna.desktop');
  const runtime = createDesktopRuntime(electron, {
    resourcesPath: process.resourcesPath,
    // Loaded only when updates are enabled for this install.
    loadAutoUpdater: () => require('electron-updater').autoUpdater,
  });
  app.on('second-instance', () => runtime.setVisible(true));
  const launch = process.argv.includes('--smoke') ? smoke(runtime) : runtime.start();
  launch.catch((error) => { console.error('[calluna-desktop] startup failed:', error.message); app.exit(1); });
}
