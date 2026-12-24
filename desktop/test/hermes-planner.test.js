const test = require('node:test');
const assert = require('node:assert/strict');
const { createHermesPlanner, parsePlan } = require('../backend/hermes-planner');
const { setup, ops } = require('./helpers/mock');
const { planCommonGoal, classify } = require('../backend/planner');

test('Hermes planner parses only the bounded JSON plan shape', () => {
  assert.deepEqual(parsePlan('{"steps":[{"capability":"open_app","arguments":{"app":"zen"}}]}'), [
    { capability: 'open_app', arguments: { app: 'zen' } },
  ]);
  assert.throws(() => parsePlan('not json'), /invalid plan/);
  assert.throws(() => parsePlan('{"steps":[]}'), /no executable/);
});

test('common messaging goals become bounded UI steps without bypassing validation', () => {
  const steps = planCommonGoal('open whatsapp and text myself hi');
  assert.deepEqual(steps.map((step) => step.capability), ['open_app', 'discover', 'click', 'type_text', 'click']);
  assert.equal(steps[2].arguments.target, 'You');
  assert.equal(steps[3].arguments.text, 'hi');
  assert.equal(steps[4].arguments.target, 'Send');
});

test('close app is a first-class safe window capability', () => {
  assert.deepEqual(classify('close whatsapp').steps, [{ capability: 'close_window', arguments: { app: 'whatsapp' } }]);
});
test('goal planning feeds validated steps into the normal task engine', async () => {
  const { backend, worker } = setup();
  const planner = createHermesPlanner({
    env: { CALLUNA_HERMES_ENABLED: '1', CALLUNA_HERMES_URL: 'https://planner.test' },
    fetchImpl: async (url) => {
      if (url.endsWith('/delegate')) return new Response(JSON.stringify({ task_id: 'p1', status: 'completed', result: '{"steps":[{"capability":"open_app","arguments":{"app":"notepad"}}]}' }), { status: 200 });
      throw new Error('unexpected poll');
    },
  });
  const pipeline = require('../backend/pipeline').createPipeline(backend.tasks, { planner, context: () => ({}) });
  const reply = await pipeline.submitText({ source: 'typed', text: 'open my notes and prepare them' });
  assert.equal(reply.status, 'running');
  await backend.tasks.settled(reply.taskId);
  assert.ok(ops(worker).includes('app.launch'));
});
