'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { safePack, createContextPack } = require('../backend/context-pack');
const { providerConfig, createOpenAICompatibleProvider } = require('../backend/local-agent-provider');
const { validateToolCall, toolSchemas } = require('../backend/agent-tools');
const { createLocalAgent } = require('../backend/local-agent');

test('context pack redacts secrets, bounds data and marks stale state', () => {
  const pack = safePack({ status: 'available', token: 'do-not-store', preferences: { apiKey: 'nope', mode: 'Teach' }, memory: { summary: 'x'.repeat(1000) } });
  assert.equal(pack.status, 'available'); assert.equal(pack.preferences.apiKey, undefined); assert.ok(pack.memory.summary.length <= 600);
  const store = createContextPack(); store.sync({ status: 'available', tools: [] }); assert.equal(store.read().status, 'available');
});

test('provider is explicit unavailable when endpoint/model are absent', async () => {
  assert.equal(providerConfig({}).configured, false);
  assert.deepEqual(await createOpenAICompatibleProvider({ env: {} }).complete({ messages: [] }), { status: 'unavailable', reason: 'provider_not_configured' });
});

test('tool contract rejects blind coordinates and exposes bounded schemas', () => {
  assert.equal(toolSchemas().length, 11);
  assert.equal(validateToolCall({ function: { name: 'click_coordinate_candidate', arguments: '{"x":1,"y":2}' } }).advisory, true);
  assert.throws(() => validateToolCall({ function: { name: 'click_coordinate_candidate', arguments: '{"x":-1,"y":2}' } }));
  assert.throws(() => validateToolCall({ function: { name: 'drag', arguments: '{}' } }));
});

test('local loop uses provider and local pipeline, not Hermes', async () => {
  const calls = []; let n = 0;
  const agent = createLocalAgent({
    provider: { complete: async ({ messages, tools }) => { calls.push({ messages, tools }); n += 1; return n === 1 ? { status: 'available', message: { role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 'focus_window', arguments: '{"app":"Notepad"}' } }] } } : { status: 'available', message: { role: 'assistant', content: 'done', tool_calls: [] } }; } },
    visualContext: { currentPacket: async () => ({ foreground: { title: 'x' } }), evidence: () => ({}) }, contextPack: { read: () => ({ status: 'stale', tools: [], infra: {}, memory: {}, preferences: {} }) },
    pipeline: { submit: (request) => { assert.equal(request.source, 'local_agent'); return { taskId: 't1', status: 'running' }; } }, tasks: { settled: async () => {}, get: () => ({ status: 'completed' }) }, capture: async () => 'data:image/png;base64,x',
  });
  const result = await agent.run('focus Notepad'); assert.equal(result.status, 'completed'); assert.equal(calls.length, 2); assert.match(calls[0].messages[0].content, /stale/);
});

test('stop and takeover abort active loop', async () => {
  let resolve; const pending = new Promise((r) => { resolve = r; });
  const agent = createLocalAgent({ provider: { complete: async () => { await pending; return { status: 'available', message: { tool_calls: [] } }; } }, visualContext: { currentPacket: async () => ({}) }, contextPack: { read: () => ({ status: 'unavailable' }) } });
  const run = agent.run('wait'); await new Promise((r) => setImmediate(r)); assert.equal(agent.takeover('mouse'), true); resolve(); const result = await run; assert.equal(result.status, 'stopped');
});
