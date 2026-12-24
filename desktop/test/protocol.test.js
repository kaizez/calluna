const test = require('node:test');
const assert = require('node:assert/strict');
const { validateStep, createEvent, correlationId } = require('../backend/protocol');
const { normalizeRequest, createPipeline } = require('../backend/pipeline');
const { plan } = require('../backend/planner');
const { createVoiceProviders } = require('../backend/providers');

test('typed commands parse into bounded steps', () => {
  assert.deepEqual(plan('open notepad then type "hello, then goodbye"').map((s) => s.capability), ['open_app', 'type_text']);
  assert.equal(plan('open notepad then type "hello, then goodbye"')[1].arguments.text, 'hello, then goodbye');
  assert.deepEqual(plan('click Sign in')[0].arguments, { target: 'Sign in' });
  assert.deepEqual(plan('click "Save" in Notepad.')[0].arguments, { target: 'Save', app: 'Notepad' });
  assert.equal(plan('go to example.com')[0].capability, 'navigate_url');
  assert.equal(plan('type Hello there.')[0].arguments.text, 'Hello there.');
  assert.throws(() => plan('make me a sandwich'), (e) => e.code === 'unsupported_request');
  assert.throws(() => plan(Array(6).fill('open notepad').join(' then ')), (e) => e.code === 'too_many_steps');
});

test('common browser aliases and command-boundary commas are handled', () => {
  const steps = plan('open zen browser, go to telegram');
  assert.deepEqual(steps.map((s) => s.capability), ['open_app', 'navigate_url']);
  assert.equal(steps[0].arguments.app, 'zen');
  assert.equal(steps[1].arguments.url, 'https://web.telegram.org/');
  assert.equal(plan('open chrome browser')[0].arguments.app, 'chrome');
});

test('arguments are validated and unknown fields dropped', () => {
  assert.deepEqual(validateStep({ capability: 'semantic_click', arguments: { name: 'OK', evil: 1 } }), { capability: 'click', arguments: { target: 'OK' } });
  assert.equal(validateStep({ capability: 'navigate_url', arguments: { url: 'example.com/a' } }).arguments.url, 'https://example.com/a');
  for (const url of ['file:///c:/x', 'javascript:alert(1)', 'https://user:pw@example.com', 'ms-settings:']) {
    assert.throws(() => validateStep({ capability: 'navigate_url', arguments: { url } }), (e) => e.code === 'invalid_arguments', url);
  }
  assert.throws(() => validateStep({ capability: 'open_app', arguments: { app: 'C:\\evil.exe' } }));
  assert.throws(() => validateStep({ capability: 'type_text', arguments: { text: 'del *\n' } }), /single line/);
  assert.throws(() => validateStep({ capability: 'run_shell' }), (e) => e.code === 'unsupported_capability');
});

test('correlation ids and events are bounded; event data is allowlisted', () => {
  assert.throws(() => correlationId('has space'));
  assert.match(correlationId(), /^[0-9a-f-]{36}$/);
  const event = createEvent({ taskId: 't', correlationId: 'c', sequence: 1, event: 'action', message: 'x'.repeat(999), data: { text: 'raw', arguments: { a: 1 }, targetName: 'Save', awaiting: 'bogus' } });
  assert.equal(event.message.length, 280);
  assert.deepEqual(event.data, { targetName: 'Save' });
  assert.throws(() => createEvent({ taskId: 't', correlationId: 'c', sequence: 1, event: 'thought', message: '' }));
});

test('typed, API and voice sources share one pipeline', async () => {
  const seen = [];
  const pipeline = createPipeline({ submit: (request) => { seen.push(request); return {}; } });
  pipeline.submit({ text: 'open notepad' });
  pipeline.submit({ source: 'api', capability: 'open_app', arguments: { app: 'notepad' } });
  const transport = { async start(deliver) { deliver('open notepad'); }, async stop() {} };
  const [whisper, gpt] = createVoiceProviders(pipeline, { localWhisper: transport });
  await whisper.start();
  assert.deepEqual(seen.map((r) => r.source), ['typed', 'api', 'local_whisper']);
  assert.deepEqual(seen[0].steps, seen[2].steps);
  assert.equal(gpt.available, false);
  await assert.rejects(gpt.start(), /not implemented/);
  assert.throws(() => normalizeRequest({ source: 'telepathy', text: 'open x' }), (e) => e.code === 'invalid_source');
});
