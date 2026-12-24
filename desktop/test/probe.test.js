const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createWorker, boundParams, scriptPath, OPS } = require('../worker/probe');

function fakeSpawn() {
  const calls = [], children = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.written = [];
    child.stdin = { destroyed: false, write(value) { child.written.push(JSON.parse(value)); }, end() {}, };
    child.kill = () => child.emit('exit', 0, null);
    child.reply = (value) => child.stdout.write(JSON.stringify(value) + '\n');
    child.answer = (extra = {}) => { const last = child.written.at(-1); child.reply({ id: last.id, ...extra }); };
    calls.push({ cmd, args, opts }); children.push(child); return child;
  };
  return { spawn, calls, children };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('request framing validates and bounds UIA operations', () => {
  assert.equal(OPS.has('uia.list'), true);
  assert.deepEqual(boundParams('uia.frompoint', { x: 12.8, y: -3.4, ignorePid: 7 }), { x: 12, y: -3, ignorePid: 7 });
  assert.equal(boundParams('uia.list', { max: 900 }).max, 400);
  assert.throws(() => boundParams('uia.frompoint', { x: 100001, y: 0 }), /out of bounds/);
});

test('worker stays unavailable on Linux and script lookup is deterministic', () => {
  const fake = fakeSpawn(); const worker = createWorker({ platform: 'linux', spawn: fake.spawn, script: 'probe.ps1' });
  worker.start(); assert.equal(fake.calls.length, 0); assert.equal(worker.status().available, false); worker.stop();
  assert.equal(scriptPath('/missing'), path.join(__dirname, '..', 'worker', 'probe.ps1'));
});

test('hidden worker pings, round-trips UIA requests, emits click observation, and stops', async () => {
  const fake = fakeSpawn(); const worker = createWorker({ platform: 'win32', spawn: fake.spawn, script: 'C:\\probe.ps1' });
  const events = []; worker.on('click', (event) => events.push(event)); worker.start();
  assert.equal(fake.calls[0].cmd, 'powershell.exe'); assert.equal(fake.calls[0].opts.windowsHide, true);
  const child = fake.children[0]; child.reply({ ev: 'ready', pid: 99 }); child.answer({ ok: true, pid: 99 }); await tick(); await tick();
  assert.equal(worker.status().available, true);
  const pending = worker.request('uia.list', { hwnd: 42, max: 12 }); const framed = child.written.at(-1); assert.equal(framed.op, 'uia.list'); assert.equal(framed.max, 12); child.reply({ id: framed.id, elements: [] }); assert.deepEqual((await pending).elements, []);
  child.reply({ ev: 'click', x: 10, y: 20 }); await tick(); assert.deepEqual(events, [{ ev: 'click', x: 10, y: 20 }]);
  worker.stop(); assert.equal(worker.status().available, false);
});
