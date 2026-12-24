const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setup } = require('./helpers/mock');

async function withServer(fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calluna-'));
  const context = setup({ dataDir });
  await context.backend.start();
  const base = `http://127.0.0.1:${context.backend.port}`;
  const auth = { authorization: `Bearer ${context.backend.token}` };
  const post = (url, body, headers = {}) => fetch(base + url, { method: 'POST', headers: { ...auth, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  try { await fn({ ...context, base, auth, post, dataDir }); }
  finally { await context.backend.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); }
}

test('health is open; everything else needs the per-launch token', () => withServer(async ({ base, auth, dataDir, backend }) => {
  assert.equal((await (await fetch(`${base}/v1/health`)).json()).ok, true);
  assert.equal((await fetch(`${base}/v1/capabilities`)).status, 401);
  assert.equal((await fetch(`${base}/v1/capabilities`, { headers: { authorization: 'Bearer nope' } })).status, 401);
  const capabilities = await (await fetch(`${base}/v1/capabilities`, { headers: auth })).json();
  assert.equal(capabilities.confirmation, 'overlay-only');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'backend.json'))).token, backend.token);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dataDir, 'backend.json')).mode & 0o077, 0);
}));

test('browser origins and rebound hosts are refused', () => withServer(async ({ base, auth, backend }) => {
  assert.equal((await fetch(`${base}/v1/health`, { headers: { origin: 'https://evil.example' } })).status, 403);
  const status = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: backend.port, path: '/v1/health', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }));
  assert.equal(status, 403);
}));

test('submit, stream and replay a task; input is bounded', () => withServer(async ({ base, auth, post }) => {
  const created = await post('/v1/tasks', { text: 'open notepad' });
  assert.equal(created.status, 202);
  const { taskId } = await created.json();
  const stream = await (await fetch(`${base}/v1/tasks/${taskId}/events`, { headers: auth })).text();
  assert.deepEqual([...stream.matchAll(/^event: (.+)$/gm)].map((m) => m[1]), ['accepted', 'plan', 'action', 'verification', 'completed']);
  const resumed = await (await fetch(`${base}/v1/tasks/${taskId}/events`, { headers: { ...auth, 'last-event-id': '4' } })).text();
  assert.deepEqual([...resumed.matchAll(/^id: (\d+)$/gm)].map((m) => m[1]), ['5']);
  assert.equal((await post('/v1/tasks', 'not json')).status, 400);
  assert.equal((await post('/v1/tasks', { text: 'x'.repeat(20000) }).catch(() => ({ status: 413 }))).status, 413);
  assert.equal((await post('/v1/tasks', { text: 'open x' }, { 'content-type': 'text/plain' })).status, 415);
}));

test('the API cannot approve its own confirmation', () => withServer(async ({ base, auth, post, worker }) => {
  const { taskId } = await (await post('/v1/tasks', { text: 'click Delete' })).json();
  let task;
  do { task = await (await fetch(`${base}/v1/tasks/${taskId}`, { headers: auth })).json(); } while (!task.events.some((e) => e.event === 'confirmation'));
  const { confirmationId } = task.events.at(-1).data;
  for (const url of [`/v1/tasks/${taskId}/confirm`, '/v1/confirm']) assert.equal((await post(url, { confirmationId, approve: true })).status, 404);
  assert.equal((await post('/v1/tasks', { text: 'open notepad' })).status, 409);
  assert.equal((await (await post(`/v1/tasks/${taskId}/cancel`, {})).json()).cancelled, true);
  assert.ok(!worker.desktop.calls.some((c) => c.op === 'uia.invoke'));
}));
