'use strict';

// Main-process updater. Policy: check once after startup and on request;
// download only when the user asks; install only on "Restart to update".
// Only the snapshot() fields leave this module: never errors, URLs or paths.

const fs = require('node:fs');
const path = require('node:path');

const STARTUP_DELAY_MS = 10000;
const VERSION = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;

const DISABLED_MESSAGES = Object.freeze({
  development: 'Updates are off in development runs.',
  switched_off: 'Updates are switched off on this computer.',
  platform: 'Updates are only available on Windows.',
  portable: 'The portable build does not update itself. Download new versions manually.',
  not_installed: 'Only the installed app updates itself. Download new versions manually.',
  no_feed: 'No update feed is configured in this build.',
  unavailable: 'The updater could not start.',
});

const ERROR_MESSAGES = Object.freeze({
  offline: 'Could not reach the update server. Check your connection and try again.',
  feed: 'No usable release was found. Try again later.',
  verify: 'The download did not pass verification and was not installed.',
  check: 'Could not check for updates. Try again later.',
  download: 'The download failed. Try again.',
  install: 'The update could not be started. Try again.',
  busy: 'Finish or stop the current task before restarting.',
});

// Stable releases only (x.y.z). Anything else returns null and is ignored.
function compareVersions(a, b) {
  const [x, y] = [VERSION.exec(String(a)), VERSION.exec(String(b))];
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i += 1) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) > Number(y[i]) ? 1 : -1;
  return 0;
}

// Maps any thrown value to a fixed code. The original text is never kept.
function classifyError(error, stage) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK|ERR_CONNECTION|ERR_PROXY/i.test(text)) return 'offline';
  if (/checksum|sha512|signature|ERR_UPDATER_INVALID_SIGNATURE/i.test(text)) return 'verify';
  if (/ERR_UPDATER_(CHANNEL_FILE_NOT_FOUND|LATEST_VERSION_NOT_FOUND|NO_PUBLISHED_VERSIONS|INVALID_UPDATE_INFO|INVALID_RELEASE_FEED)|\b404\b/.test(text)) return 'feed';
  return stage;
}

// Why updates are off for this process, or null when they can run.
function disabledReason({ app, platform = process.platform, env = process.env, argv = process.argv, resourcesPath = process.resourcesPath, execPath = process.execPath, exists = fs.existsSync, readFile = fs.readFileSync }) {
  if (!app?.isPackaged) return 'development';
  if (env.CALLUNA_DISABLE_UPDATES === '1' || argv.includes('--smoke')) return 'switched_off';
  if (platform !== 'win32') return 'platform';
  if (env.PORTABLE_EXECUTABLE_FILE || env.PORTABLE_EXECUTABLE_DIR) return 'portable';
  // electron-builder writes app-update.yml only when a publish feed is set.
  try {
    const config = String(readFile(path.join(resourcesPath, 'app-update.yml'), 'utf8'));
    if (!/^provider:\s*github\s*$/m.test(config) || /REPLACE_WITH/i.test(config)) return 'no_feed';
  } catch (_) { return 'no_feed'; }
  // The ZIP build has no uninstaller; updating it would install a second copy.
  if (!exists(path.join(path.dirname(execPath), 'Uninstall Calluna.exe'))) return 'not_installed';
  return null;
}

function createUpdater(options) {
  const { currentVersion, loadAutoUpdater, isBusy = () => false, startupDelayMs = STARTUP_DELAY_MS, log = (line) => console.warn(line) } = options;
  const listeners = new Set();
  let reason = options.disabled || null;
  let auto = null;
  let timer = null;
  let manual = false;
  let state = { phase: reason ? 'disabled' : 'idle', version: null, percent: 0, error: null, dismissed: false };

  function snapshot() {
    const { phase, version, percent, error, dismissed } = state;
    return {
      phase, version, percent, dismissed, manual,
      currentVersion,
      message: phase === 'disabled' ? DISABLED_MESSAGES[reason] : (error ? ERROR_MESSAGES[error] : ''),
      canCheck: ['idle', 'up-to-date', 'available', 'error'].includes(phase),
      canDownload: phase === 'available' || (phase === 'error' && Boolean(version)),
      canRestart: phase === 'downloaded',
    };
  }
  function update(patch) {
    state = { ...state, ...patch };
    const view = snapshot();
    for (const listener of listeners) { try { listener(view); } catch (_) {} }
    return view;
  }

  // electron-updater both emits 'error' and rejects; the second call is a no-op.
  function fail(error) {
    const stage = { checking: 'check', downloading: 'download', installing: 'install' }[state.phase];
    if (!stage) return;
    const code = classifyError(error, stage);
    log(`[calluna-desktop] update ${stage} failed (${code})`);
    // A failed install keeps the downloaded file, so it can be retried.
    update({ phase: stage === 'install' ? 'downloaded' : 'error', error: code, percent: 0, dismissed: false });
  }

  function connect() {
    auto = loadAutoUpdater();
    Object.assign(auto, { autoDownload: false, autoInstallOnAppQuit: false, allowDowngrade: false, allowPrerelease: false });
    // The default logger prints raw errors, request URLs and local paths.
    auto.logger = null;
    auto.on('error', fail);
    auto.on('update-available', (info) => {
      if (state.phase !== 'checking') return;
      if (compareVersions(info?.version, currentVersion) !== 1) { update({ phase: 'up-to-date', version: null }); return; }
      update({ phase: 'available', version: info.version, dismissed: false });
    });
    auto.on('update-not-available', () => { if (state.phase === 'checking') update({ phase: 'up-to-date', version: null }); });
    auto.on('download-progress', (progress) => {
      if (state.phase !== 'downloading') return;
      const percent = Math.max(0, Math.min(100, Math.floor(Number(progress?.percent) || 0)));
      if (percent !== state.percent) update({ percent });
    });
    auto.on('update-downloaded', () => { if (state.phase === 'downloading') update({ phase: 'downloaded', percent: 100, dismissed: false }); });
  }

  if (!reason) {
    try { connect(); } catch (_) { auto = null; reason = 'unavailable'; state.phase = 'disabled'; log('[calluna-desktop] updater unavailable'); }
  }

  async function check({ byUser = true } = {}) {
    if (byUser) { manual = true; update({ dismissed: false }); }
    // Never discard a running or finished download.
    if (!snapshot().canCheck) return snapshot();
    if (!byUser) manual = false;
    update({ phase: 'checking', error: null, version: null, percent: 0 });
    try {
      await auto.checkForUpdates();
      if (state.phase === 'checking') update({ phase: 'idle' });
    } catch (error) { fail(error); }
    return snapshot();
  }

  // Resolves as soon as the download starts; progress arrives as state events.
  function download() {
    if (!snapshot().canDownload) return snapshot();
    const view = update({ phase: 'downloading', error: null, percent: 0, dismissed: false });
    Promise.resolve().then(() => auto.downloadUpdate()).catch(fail);
    return view;
  }

  function later() { return update({ dismissed: true }); }

  function restart() {
    if (!snapshot().canRestart) return snapshot();
    if (isBusy()) return update({ error: 'busy', dismissed: false });
    update({ phase: 'installing', error: null });
    // Visible installer, then relaunch.
    try { auto.quitAndInstall(false, true); } catch (error) { fail(error); }
    return snapshot();
  }

  function start() {
    if (reason || timer) return;
    timer = setTimeout(() => { check({ byUser: false }); }, startupDelayMs);
    timer.unref?.();
  }
  function stop() { clearTimeout(timer); }

  return { check, download, later, restart, start, stop, snapshot, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
}

module.exports = { createUpdater, disabledReason, compareVersions, classifyError, DISABLED_MESSAGES, ERROR_MESSAGES, STARTUP_DELAY_MS };
