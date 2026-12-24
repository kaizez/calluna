const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, routineKey } = require('../backend/store');
const { redactText } = require('../backend/redact');
const { sensitiveTarget, consequentialTarget } = require('../backend/sensitive');
const { createMemory } = require('../backend/memory');

const fingerprint = { process: 'notepad', type: 'Button', automationId: 'a', name: 'View' };

test('routine state persists, matches only the same target, and stays bounded', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calluna-'));
  const file = path.join(dir, 'hot.json');
  try {
    const store = createStore({ file });
    const key = routineKey({ capability: 'click', arguments: { target: 'View' } });
    store.recordVerified(key, { capability: 'click', fingerprint });
    store.recordVerified(key, { capability: 'click', fingerprint });
    for (let i = 0; i < 30; i += 1) store.addTurn({ source: 'typed', text: `turn ${i}`, outcome: 'completed' });
    const reloaded = createStore({ file });
    const routine = reloaded.getRoutine(key);
    assert.equal(routine.successes, 2);
    assert.equal(reloaded.matches(routine, fingerprint), true);
    assert.equal(reloaded.matches(routine, { ...fingerprint, automationId: 'b' }), false);
    assert.equal(reloaded.snapshot().turns.length, 20);
    assert.equal(routineKey({ capability: 'type_text', arguments: { text: 'x' } }), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a corrupt store is set aside instead of blocking startup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calluna-'));
  const file = path.join(dir, 'hot.json');
  try {
    fs.writeFileSync(file, '{nope');
    assert.equal(createStore({ file }).snapshot().turns.length, 0);
    assert.equal(fs.existsSync(`${file}.corrupt`), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('redaction removes credentials, addresses, paths and URL queries', () => {
  const cases = {
    'Authorization Bearer abc.def-123': 'abc.def', 'key sk-ant-abcdefgh12345678': 'abcdefgh', 'password: hunter2': 'hunter2',
    'mail me at a.person@example.com': 'a.person', 'open C:\\Users\\someone\\file.txt': 'someone', 'see /home/someone/x': 'someone',
    'https://bob:pw@example.com/a?token=zzz': 'zzz', 'card 4111 1111 1111 1111': '4111',
  };
  for (const [input, secret] of Object.entries(cases)) assert.ok(!redactText(input).includes(secret), input);
  assert.equal(redactText('Save\u202eas'), 'Save as');
});

test('sensitive and consequential controls are recognised', () => {
  assert.equal(sensitiveTarget({ type: 'Edit', name: 'Card number' }), true);
  assert.equal(sensitiveTarget({ type: 'Edit', name: 'Search' }), false);
  assert.equal(consequentialTarget({ name: 'Send' }), true);
  assert.equal(consequentialTarget({ name: '' }), true);
  assert.equal(consequentialTarget({ name: 'View' }), false);
});

test('Hindsight is optional, restricted to https or loopback, and failure tolerant', async () => {
  assert.equal(createMemory({}).enabled, false);
  assert.equal(createMemory({ url: 'http://memory.example.com', bank: 'b' }).enabled, false);
  const calls = [];
  const memory = createMemory({ url: 'http://127.0.0.1:8888', bank: 'b', fetch: async (url, init) => { calls.push([url, JSON.parse(init.body)]); return { ok: true, json: async () => ({ results: [{ text: 'token: abc' }] }) }; } });
  assert.deepEqual(await memory.recall('x'), ['token: [redacted]']);
  await memory.retain('done');
  assert.equal(calls[0][0], 'http://127.0.0.1:8888/v1/default/banks/b/memories/recall');
  assert.equal(calls[1][1].async, true);
  const down = createMemory({ url: 'https://m.example.com', bank: 'b', fetch: async () => { throw new Error('down'); } });
  assert.deepEqual(await down.recall('x'), []);
  assert.equal(await down.retain('x'), false);
});
