'use strict';

// Codex is an optional local reasoning boundary. It never receives a shell/tool
// interface: Calluna sends bounded context and accepts only a small JSON plan.
const { spawn } = require('node:child_process');
const { validateStep, MAX_STEPS, ProtocolError } = require('./protocol');
const { redactText } = require('./redact');

const MAX_PROMPT_BYTES = 48 * 1024;
const MAX_OUTPUT_BYTES = 96 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const CODEX_ENV_KEYS = ['CODEX_HOME'];

function codexBinary(env = process.env) {
  return String(env.CALLUNA_CODEX_BIN || 'codex').slice(0, 240);
}

function boundedJson(value, limit = MAX_PROMPT_BYTES) {
  const text = JSON.stringify(value);
  return Buffer.byteLength(text, 'utf8') <= limit ? text : `${text.slice(0, limit)}…`;
}

function parseCodexStructuredOutput(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_OUTPUT_BYTES) throw new ProtocolError('codex_invalid_output', 'Codex output exceeded the limit');
  const text = raw.trim();
  let value;
  try { value = JSON.parse(text); } catch (_) {
    const messages = text.split(/\r?\n/).map((line) => {
      try { return JSON.parse(line); } catch (_) { return null; }
    }).filter(Boolean).reverse();
    const finalText = messages.find((event) => event?.type === 'item.completed' && event.item?.type === 'agent_message')?.item?.text
      || messages.find((event) => typeof event?.text === 'string')?.text;
    if (!finalText) throw new ProtocolError('codex_invalid_output', 'Codex did not return JSON');
    try { value = JSON.parse(finalText.trim()); } catch (_) { throw new ProtocolError('codex_invalid_output', 'Codex did not return JSON'); }
  }
  if (!value || typeof value !== 'object' || !Array.isArray(value.actions) || value.actions.length > MAX_STEPS) throw new ProtocolError('codex_invalid_output', 'Codex returned an invalid action list');
  return { actions: value.actions.map((step) => validateStep(step)) };
}

function runCodex(args, { env = process.env, spawnImpl = spawn, timeoutMs = DEFAULT_TIMEOUT_MS, maxOutputBytes = MAX_OUTPUT_BYTES } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(codexBinary(env), args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...env } });
    } catch (error) { resolve({ status: 'unavailable', reason: 'codex_spawn_failed' }); return; }
    let stdout = '', stderr = '', settled = false;
    const finish = (result) => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => { child.kill?.(); finish({ status: 'unavailable', reason: 'codex_timeout' }); }, timeoutMs);
    const collect = (name, chunk) => {
      const text = String(chunk || '');
      if (name === 'stdout') stdout += text; else stderr += text;
      if (Buffer.byteLength(stdout, 'utf8') + Buffer.byteLength(stderr, 'utf8') > maxOutputBytes) { child.kill?.(); finish({ status: 'unavailable', reason: 'codex_output_too_large' }); }
    };
    child.stdout?.on('data', (chunk) => collect('stdout', chunk));
    child.stderr?.on('data', (chunk) => collect('stderr', chunk));
    child.once('error', () => finish({ status: 'unavailable', reason: 'codex_unavailable' }));
    child.once('close', (code) => finish(code === 0 ? { status: 'available', stdout } : { status: 'unavailable', reason: code == null ? 'codex_unavailable' : `codex_exit_${code}` }));
    if (args.includes('exec')) { try { child.stdin?.end(); } catch (_) {} }
  });
}

function createCodexProvider({ env = process.env, spawnImpl = spawn, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  async function status() {
    const result = await runCodex(['login', 'status'], { env, spawnImpl, timeoutMs: Math.min(timeoutMs, 10_000), maxOutputBytes: 16 * 1024 });
    if (result.status !== 'available') return { status: 'unavailable', reason: result.reason };
    // Deliberately do not return stdout: Codex status may contain account/token data.
    return { status: /not logged|logged out|unauthenticated/i.test(result.stdout) ? 'signed_out' : 'signed_in' };
  }
  async function signIn() {
    const result = await runCodex(['login', '--device-auth'], { env, spawnImpl, timeoutMs: Math.min(timeoutMs, 120_000), maxOutputBytes: 16 * 1024 });
    // Device-auth output is intentionally discarded. The user completes the flow in Codex.
    return result.status === 'available' ? { status: 'signed_in' } : { status: 'unavailable', reason: result.reason };
  }
  async function signOut() {
    const result = await runCodex(['logout'], { env, spawnImpl, timeoutMs: Math.min(timeoutMs, 10_000), maxOutputBytes: 16 * 1024 });
    return result.status === 'available' ? { status: 'signed_out' } : { status: 'unavailable', reason: result.reason };
  }
  async function plan({ goal, context, pack, signal } = {}) {
    const prompt = [
      'Return ONLY JSON: {"actions":[{"capability":"...","arguments":{...}}]}.',
      `At most ${MAX_STEPS} actions. Use only Calluna capabilities: open_app, focus_window, close_window, navigate_url, discover, click, type_text, drag, scroll, shortcut.`,
      'Do not execute tools, shell commands, scripts, or clicks. Do not include prose, credentials, tokens, or screenshots.',
      `Goal: ${redactText(String(goal || ''), 4000)}`,
      `Bounded redacted UIA/screen context: ${boundedJson(context || {}, 20 * 1024)}`,
      `Calluna context pack: ${boundedJson(pack || {}, 16 * 1024)}`,
    ].join('\n');
    const result = await runCodex(['exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', prompt], { env, spawnImpl, timeoutMs });
    if (signal?.aborted) return { status: 'unavailable', reason: 'codex_cancelled' };
    if (result.status !== 'available') return result;
    try { return { status: 'available', ...parseCodexStructuredOutput(result.stdout) }; }
    catch (error) { return { status: 'unavailable', reason: error.code || 'codex_invalid_output' }; }
  }
  return { id: 'codex', status, signIn, signOut, plan, available: async () => (await status()).status === 'signed_in' };
}

module.exports = { MAX_PROMPT_BYTES, MAX_OUTPUT_BYTES, codexBinary, parseCodexStructuredOutput, runCodex, createCodexProvider, CODEX_ENV_KEYS };
