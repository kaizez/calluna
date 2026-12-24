const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createWorker, boundParams, OPS } = require('../worker/probe');

function start() {
  const children = [];
  const worker = createWorker({
    platform: 'win32', script: 'probe.ps1',
    spawn: () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.written = []; child.killed = false;
      child.stdin = Object.assign(new EventEmitter(), { write: (v) => child.written.push(JSON.parse(v)), end() {} });
      child.kill = () => { child.killed = true; child.emit('exit', 1); };
      children.push(child);
      return child;
    },
  });
  worker.start();
  return { worker, child: children[0] };
}

test('replies split across chunks and out of order reach the right request', async () => {
  const { worker, child } = start();
  const a = worker.request('win.list'), b = worker.request('fg');
  const [, first, second] = child.written;
  const wire = `not json\n${JSON.stringify({ id: second.id, title: 'é' })}\r\n${JSON.stringify({ id: first.id, windows: [] })}\n`;
  for (let i = 0; i < wire.length; i += 7) child.stdout.write(wire.slice(i, i + 7));
  assert.equal((await b).title, 'é');
  assert.deepEqual((await a).windows, []);
  worker.stop();
});

test('oversized output kills the sidecar and fails pending requests', async () => {
  const { worker, child } = start();
  const pending = worker.request('fg');
  child.stdout.write('x'.repeat(1024 * 1024 + 1));
  await assert.rejects(pending, /exited/);
  assert.equal(child.killed, true);
  worker.stop();
});

test('a spawn error fails pending requests instead of hanging', async () => {
  const { worker, child } = start();
  const pending = worker.request('fg');
  child.emit('error', new Error('ENOENT'));
  await assert.rejects(pending, /exited/);
  worker.stop();
});

test('params are bounded per operation and unknown ones are refused', async () => {
  assert.deepEqual(boundParams('uia.invoke', { hwnd: 5, name: 'n'.repeat(500), type: 'Button', automationId: 'a', extra: 1 }), { hwnd: '5', name: 'n'.repeat(160), type: 'Button', automationId: 'a' });
  assert.deepEqual(boundParams('watch.start', { click: 1, keys: [1] }), { click: true });
  assert.throws(() => boundParams('uia.setvalue', { text: 'x'.repeat(2001) }), /out of bounds/);
  const { worker } = start();
  await assert.rejects(worker.request('shell.exec', {}), /unsupported/);
  worker.stop();
});

test('the PowerShell sidecar handles every operation and never synthesises mouse input', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'worker', 'probe.ps1'), 'utf8');
  for (const op of OPS) assert.ok(script.includes(`'${op}'`), op);
  // Windows PowerShell 5.1 reads a BOM-less script as ANSI.
  assert.doesNotMatch(script, /[^\x00-\x7f]/);
  assert.doesNotMatch(script, /mouse_event|SetCursorPos|Invoke-Expression|\biex\b/i);
});
