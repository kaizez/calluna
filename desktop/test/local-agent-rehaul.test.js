'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSSE, createOpenAICompatibleProvider } = require('../backend/local-agent-provider');
const { providerAuthConfig, createOpenAIAuth } = require('../backend/openai-auth');
const { createHermesContextSync } = require('../backend/hermes-context-sync');
const { createContextPack } = require('../backend/context-pack');
const { validateToolCall } = require('../backend/agent-tools');

test('bounded SSE parser extracts data events and rejects oversized streams', () => {
  assert.deepEqual(parseSSE('data: {"x":1}\n\ndata: [DONE]\n\n'), ['{"x":1}', '[DONE]']);
  assert.throws(() => parseSSE('x'.repeat(20), { maxBytes: 10 }), /too_large/);
});

test('OpenAI provider and ChatGPT auth fail explicitly without configuration', async () => {
  assert.equal((await createOpenAICompatibleProvider({ env: {} }).complete({})).reason, 'provider_not_configured');
  assert.equal(providerAuthConfig({}).configured, false);
  assert.equal((await createOpenAIAuth({ env: {} }).signIn()).reason, 'openai_client_id_not_configured');
});

test('Hermes context sync remains unavailable without an explicit endpoint', async () => {
  const sync = createHermesContextSync({ contextPack: createContextPack() });
  assert.equal((await sync.sync()).status, 'unavailable');
});

test('drag, scroll and shortcut are validated and never become pixel actions', () => {
  assert.equal(validateToolCall({ name: 'drag', arguments: { target: 'Slider' } }).step.capability, 'drag');
  assert.equal(validateToolCall({ name: 'scroll', arguments: { amount: 3 } }).step.capability, 'scroll');
  assert.equal(validateToolCall({ name: 'shortcut', arguments: { keys: 'Ctrl+Shift+S' } }).step.capability, 'shortcut');
  assert.throws(() => validateToolCall({ name: 'shortcut', arguments: { keys: 'Run+Command' } }), /allowlisted/);
});
