const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createBackend } = require('../backend');
const { createSpeechTransport } = require('../worker/speech');
const builder = require('../electron-builder.config');
const { mockWorker, ops, FAST } = require('./helpers/mock');

// Stands in for the PowerShell process. These tests exercise the protocol and
// routing only; no audio is involved.
function fakeSpawn() {
  const children = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; };
    child.say = (message) => child.stdout.write(`${JSON.stringify(message)}\r\n`);
    children.push(child);
    return child;
  };
  return { spawn, children };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const heard = (text, confidence = 0.9) => ({ ev: 'result', text, confidence });

function setup(options = {}) {
  const worker = mockWorker();
  const fake = fakeSpawn();
  const transport = createSpeechTransport({ platform: 'win32', spawn: fake.spawn, script: 'speech.ps1', ...options.transport });
  const backend = createBackend({ worker, env: {}, timing: FAST, dataDir: options.dataDir || null, openExternal: async () => {}, voiceTransports: { windowsSpeech: transport } });
  const events = [];
  backend.tasks.subscribe((event) => events.push(event));
  // Starts listening, plays the recognizer messages and waits for any task.
  async function say(...messages) {
    const done = backend.voice.listen();
    const child = fake.children.at(-1);
    for (const message of messages) child.say(message);
    const state = await done;
    await tick();
    if (events.length) await backend.tasks.settled(events.at(-1).taskId);
    return state;
  }
  return { backend, worker, fake, events, say };
}

async function until(predicate) {
  for (let i = 0; i < 1000 && !predicate(); i += 1) await tick();
  assert.ok(predicate());
}

test('a spoken command runs through the same pipeline as typing', async () => {
  const { backend, worker, events, say } = setup();
  const statuses = [];
  backend.voice.subscribe((state) => statuses.push(state.status));
  await say({ ev: 'listening' }, heard('Open notepad.'));
  assert.deepEqual(statuses, ['starting', 'listening', 'idle']);
  assert.deepEqual(events.map((e) => e.event), ['accepted', 'plan', 'action', 'verification', 'completed']);
  assert.equal(backend.store.snapshot().turns.at(-1).source, 'windows_speech');
  assert.ok(ops(worker).includes('app.launch'));
});

test('voice cannot skip or answer a confirmation', async () => {
  const { backend, worker, fake, events } = setup();
  const done = backend.voice.listen();
  fake.children[0].say(heard('click Delete'));
  await done;
  await until(() => events.some((e) => e.event === 'confirmation'));
  // The microphone is not opened while a task waits, so nothing can be said to it.
  assert.match((await backend.voice.listen()).message, /still running/);
  assert.equal(fake.children.length, 1);
  await backend.tasks.settled(events[0].taskId);
  assert.equal(events.at(-1).data.code, 'confirmation_timeout');
  assert.ok(!ops(worker).includes('uia.invoke'));
});

test('a spoken goal is escalated, redacted and runs nothing', async () => {
  const { worker, events, say } = setup();
  const state = await say(heard('open my inbox, password is hunter2'));
  assert.match(state.message, /needs planning/);
  assert.match(state.message, /\[redacted\]/);
  assert.ok(!state.message.includes('hunter2'));
  assert.equal(events.length, 0);
  assert.equal(ops(worker).length, 0);
});

test('dictated text reaches no voice state, event or file', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calluna-'));
  try {
    const { backend, fake, events } = setup({ dataDir });
    const states = [];
    backend.voice.subscribe((state) => states.push(state));
    const done = backend.voice.listen();
    fake.children[0].say(heard('type zebra quartz'));
    await done;
    await until(() => events.some((e) => e.event === 'confirmation'));
    backend.tasks.confirm(events[0].taskId, events.at(-1).data.confirmationId, true);
    await backend.tasks.settled(events[0].taskId);
    assert.equal(events.at(-1).event, 'completed');
    assert.ok(!JSON.stringify([states, events]).includes('zebra'));
    assert.ok(!fs.readFileSync(path.join(dataDir, 'hot-context.json'), 'utf8').includes('zebra'));
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('doubtful audio, silence and recognizer failures run nothing', async () => {
  const { worker, events, say, fake } = setup();
  assert.match((await say(heard('open notepad', 0.1))).message, /not sure/);
  assert.match((await say({ ev: 'result', text: 'open notepad' })).message, /not sure/);
  assert.match((await say({ ev: 'error', code: 'no_speech' })).message, /did not hear/);
  assert.match((await say({ ev: 'error', code: 'no_microphone' })).message, /microphone/);
  assert.equal((await say({ ev: 'error', code: 'C:\\secret' })).message, 'Voice input failed.');
  assert.equal(events.length, 0);
  assert.equal(ops(worker).length, 0);
  assert.ok(fake.children.every((child) => child.killed));
});

test('cancel, timeout and early exit close the microphone process', async () => {
  const { backend, fake, events } = setup({ transport: { timeoutMs: 20 } });
  const cancelled = backend.voice.listen();
  await backend.voice.listen();
  assert.equal(fake.children.length, 1, 'one microphone session at a time');
  assert.equal(backend.voice.cancel(), true);
  fake.children[0].say(heard('open notepad'));
  assert.equal((await cancelled).message, 'Stopped listening.');
  assert.equal(fake.children[0].killed, true);
  assert.match((await backend.voice.listen()).message, /too long/);
  assert.equal(fake.children[1].killed, true);
  const exited = backend.voice.listen();
  fake.children[2].emit('close', 1);
  assert.equal((await exited).message, 'Voice input failed.');
  await tick();
  assert.equal(events.length, 0);
});

test('without a transport voice is reported unavailable and never listens', async () => {
  assert.equal(createSpeechTransport({ platform: 'linux' }), null);
  const backend = createBackend({ worker: mockWorker(), env: {}, openExternal: async () => {} });
  assert.equal(backend.voice.state().status, 'unavailable');
  assert.equal((await backend.voice.listen()).status, 'unavailable');
  assert.ok(backend.providers.every((provider) => !provider.available));
});

test('the Windows build ships the speech transport and script', () => {
  assert.ok(builder.files.includes('worker/speech.js'));
  assert.ok(builder.extraResources.some((r) => r.from === 'worker/speech.ps1' && r.to === 'win/speech.ps1'));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'worker', 'speech.ps1')));
});
