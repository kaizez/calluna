'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { createCodexProvider, parseCodexStructuredOutput } = require('../backend/codex-provider');

function child({ stdout = '', code = 0, close = true } = {}) {
  const process = new EventEmitter();
  process.stdout = new EventEmitter(); process.stderr = new EventEmitter();
  process.kill = () => {};
  process.stdin = { end() {} };
  if (close) setImmediate(() => { if (stdout) process.stdout.emit('data', stdout); process.emit('close', code); });
  return process;
}

test('Codex reports unavailable without exposing CLI output', async () => {
  const provider = createCodexProvider({ env: {}, spawnImpl: () => { throw new Error('missing'); } });
  assert.deepEqual(await provider.status(), { status: 'unavailable', reason: 'codex_spawn_failed' });
});

test('Codex status and sign-in use explicit commands without shell mode', async () => {
  const calls = [];
  const provider = createCodexProvider({ spawnImpl: (bin, args, options) => { calls.push({ bin, args, options }); return child({ stdout: 'logged in; token=do-not-return' }); } });
  assert.deepEqual(await provider.status(), { status: 'signed_in' });
  await provider.signIn();
  assert.deepEqual(calls[0].args, ['login', 'status']);
  assert.deepEqual(calls[1].args, ['login', '--device-auth']);
  assert.equal(calls[0].options.shell, false);
});

test('Codex JSONL output extracts only the final agent message', () => {
  const raw = [
    JSON.stringify({ type: 'thread.started', thread_id: 'redacted' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"actions":[{"capability":"open_app","arguments":{"app":"Notepad"}}]}' } }),
  ].join('\n');
  assert.deepEqual(parseCodexStructuredOutput(raw).actions[0].capability, 'open_app');
});

test('Codex timeout and structured output rejection fail closed', async () => {
  const provider = createCodexProvider({ timeoutMs: 10, spawnImpl: () => child({ close: false }) });
  assert.deepEqual(await provider.plan({ goal: 'open Notepad' }), { status: 'unavailable', reason: 'codex_timeout' });
  assert.throws(() => parseCodexStructuredOutput('{"actions":[{"capability":"run_shell","arguments":{}}]}'), /unsupported capability/);
  assert.throws(() => parseCodexStructuredOutput('not json'), /did not return JSON/);
});

test('Codex plan is bounded, action-only, and never enables shell execution', async () => {
  let call;
  const provider = createCodexProvider({ spawnImpl: (bin, args, options) => { call = { bin, args, options }; return child({ stdout: '{"actions":[{"capability":"open_app","arguments":{"app":"Notepad"}}]}' }); } });
  const result = await provider.plan({ goal: 'open Notepad', context: { redacted: true }, pack: { status: 'fresh' } });
  assert.equal(result.status, 'available');
  assert.equal(result.actions[0].capability, 'open_app');
  assert.equal(call.options.shell, false);
  assert.ok(call.args.includes('--sandbox') && call.args.includes('read-only'));
  assert.ok(!call.args.slice(0, -1).some((arg) => /shell|powershell|bash/i.test(arg)));
});

test('notch stays primary and bloom is not opened by panel/feed state', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'style.css'), 'utf8');
  assert.match(css, /#orb\s*\{[\s\S]*width: 100%;[\s\S]*height: 44px/);
  assert.match(css, /#feed[\s\S]*max-height: min\(30vh, 220px\)/);
  assert.doesNotMatch(css, /#toolbar\.open\s+#knot-bloom/);
});
