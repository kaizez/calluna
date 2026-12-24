'use strict';

// Local Windows interaction worker adapted from Nūs Desktop's probe.js (MIT).
// Nūs Desktop: https://github.com/potlakai/nus-desktop. The worker is optional,
// hidden, restartable, and fail-closed on non-Windows hosts.
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const cp = require('node:child_process');

const OPS = new Set(['fg', 'uia.list', 'uia.find', 'uia.frompoint', 'uia.focused', 'uia.invoke', 'uia.setvalue', 'win.list', 'win.focus', 'win.close', 'app.launch', 'browser.url', 'watch.start', 'watch.stop']);
const DEFAULT_TIMEOUT_MS = 3000;
const MAX_TIMEOUT_MS = 15000;
const MAX_NAME = 160;
const MAX_COORD = 100000;
const MAX_TEXT = 2000;
const MAX_BUFFER = 1024 * 1024;

function scriptPath(resourcesPath) {
  const candidates = [];
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'win', 'probe.ps1'));
  candidates.push(path.join(__dirname, 'probe.ps1'));
  return candidates.find((candidate) => { try { return fs.existsSync(candidate); } catch (_) { return false; } }) || null;
}
function boundParams(op, params) {
  const input = params && typeof params === 'object' ? params : {};
  const out = {};
  if (op === 'fg' || op === 'win.list') { if (input.ignorePid != null) out.ignorePid = Math.max(0, Math.min(0xffffffff, Number(input.ignorePid) || 0)); return out; }
  if (input.hwnd != null) out.hwnd = String(input.hwnd).slice(0, 32);
  if (op === 'uia.find') { out.name = String(input.name || '').slice(0, MAX_NAME); out.type = String(input.type || '').slice(0, MAX_NAME); }
  if (op === 'uia.invoke' || op === 'uia.setvalue') { for (const key of ['name', 'type', 'automationId']) out[key] = String(input[key] || '').slice(0, MAX_NAME); }
  if (op === 'uia.setvalue') {
    if (typeof input.text !== 'string' || input.text.length > MAX_TEXT) throw new RangeError('text out of bounds');
    out.text = input.text;
  }
  if (op === 'app.launch') out.name = String(input.name || '').slice(0, MAX_NAME);
  if (op === 'watch.start') out.click = Boolean(input.click);
  if (op === 'uia.frompoint') {
    const x = Number(input.x), y = Number(input.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) throw new RangeError('point out of bounds');
    out.x = Math.trunc(x); out.y = Math.trunc(y);
    if (input.ignorePid != null) out.ignorePid = Math.max(0, Math.min(0xffffffff, Number(input.ignorePid) || 0));
  }
  if (op === 'uia.list') { out.max = Math.max(1, Math.min(400, Math.trunc(Number(input.max) || 150))); out.budgetMs = Math.max(50, Math.min(5000, Math.trunc(Number(input.budgetMs) || 1200))); }
  return out;
}
function createWorker(opts = {}) {
  const emitter = new EventEmitter();
  const spawn = opts.spawn || cp.spawn;
  const platform = opts.platform || process.platform;
  const script = opts.script || scriptPath(opts.resourcesPath);
  const state = { available: false, ready: false, pid: 0, restarts: 0, lastError: '' };
  let child = null, stopped = true, nextId = 1, buffer = '', restartTimer = null;
  const pending = new Map();
  function failPending(message) { for (const [id, item] of pending) { clearTimeout(item.timer); item.reject(new Error(message)); pending.delete(id); } }
  function handleLine(line) {
    let message; try { message = JSON.parse(line); } catch (_) { return; }
    if (message && message.ev) { if (message.ev === 'ready') { state.ready = true; state.pid = Number(message.pid) || 0; } emitter.emit('event', message); emitter.emit(message.ev, message); return; }
    if (message && pending.has(message.id)) { const item = pending.get(message.id); pending.delete(message.id); clearTimeout(item.timer); message.error ? item.reject(new Error(String(message.error))) : item.resolve(message); }
  }
  function onExit(code, exited = child) {
    if (exited !== child) return;
    child = null; state.available = false; state.ready = false; failPending('sidecar exited'); emitter.emit('availability', false);
    if (!stopped) { state.restarts += 1; restartTimer = setTimeout(() => { restartTimer = null; launch(); }, Math.min(30000, 500 * 2 ** Math.min(state.restarts, 5))); restartTimer.unref?.(); }
  }
  function launch() {
    if (child || stopped || platform !== 'win32' || !script) { if (platform !== 'win32') state.lastError = 'not windows'; else if (!script) state.lastError = 'probe.ps1 missing'; return; }
    try { child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (error) { state.lastError = 'spawn failed'; onExit(-1); return; }
    buffer = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', (chunk) => { buffer += chunk; if (buffer.length > MAX_BUFFER) { buffer = ''; state.lastError = 'oversized reply'; spawned.kill(); return; } let at; while ((at = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, at).replace(/\r$/, ''); buffer = buffer.slice(at + 1); if (line.trim()) handleLine(line); } }); child.stderr?.on('data', (data) => { state.lastError = String(data).trim().slice(0, 300); }); const spawned = child;
    child.stdin.on?.('error', () => {});
    // A failed spawn emits 'error' without 'exit'.
    child.on('error', () => { state.lastError = 'spawn failed'; onExit(-1, spawned); }); child.on('exit', (code) => onExit(code, spawned));
    request('ping', {}, 15000).then((reply) => { state.available = true; state.ready = true; state.restarts = 0; state.pid = Number(reply.pid) || state.pid; emitter.emit('availability', true); }).catch(() => { if (child !== spawned) return; state.lastError = 'ping failed'; spawned.kill(); });
  }
  function request(op, params = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (!OPS.has(op) && op !== 'ping') return Promise.reject(new Error('unsupported operation'));
    if (!child?.stdin || child.stdin.destroyed) return Promise.reject(new Error('sidecar not running'));
    const id = nextId++; const timeout = Math.max(50, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${op} timed out`)); }, timeout); pending.set(id, { resolve, reject, timer }); try { child.stdin.write(JSON.stringify({ id, op, ...boundParams(op, params) }) + '\n'); } catch (error) { clearTimeout(timer); pending.delete(id); reject(error); } });
  }
  return {
    start() { if (!stopped) return; stopped = false; launch(); },
    stop() { stopped = true; if (restartTimer) clearTimeout(restartTimer); restartTimer = null; const current = child; child = null; state.available = false; failPending('sidecar stopped'); try { current?.stdin?.end(); current?.kill(); } catch (_) {} },
    request,
    watch(options = {}) { return request('watch.start', options); },
    // Kill a stuck sidecar; the exit handler relaunches it.
    restart() { child?.kill(); },
    on(event, listener) { emitter.on(event, listener); return () => emitter.off(event, listener); },
    status() { return { ...state, script }; },
    _handleLine: handleLine,
  };
}
module.exports = { OPS, scriptPath, boundParams, createWorker };
