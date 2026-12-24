const test = require('node:test');
const assert = require('node:assert/strict');
const { classify } = require('../backend/planner');
const { setup, ops } = require('./helpers/mock');

const GOALS = [
  'open a new tab and find flights to Tokyo',
  'open my latest invoice',
  'open notepad and write down the shopping list',
  'start a project plan for the audit',
  'focus on finishing the report',
  'visit grandma',
  'write an email to Sam about the meeting',
  'book me a table for two on Friday',
  'open notepad then send it to Sam',
];
const COMMANDS = [
  'open notepad',
  'open Visual Studio Code',
  'open Microsoft To Do',
  'open "Dungeons and Dragons"',
  'focus Snipping Tool',
  'go to example.de',
  'go to localhost',
  'click Save and close',
  'write "a report on the plan"',
  'type a quick hello',
];

test('goal-level requests escalate instead of becoming app names', () => {
  for (const text of GOALS) {
    const result = classify(text);
    assert.equal(result.kind, 'escalation', text);
    assert.equal(result.code, 'unsupported_request');
    assert.equal(result.steps, undefined);
  }
});

test('deterministic commands stay on the fast path', () => {
  for (const text of COMMANDS) assert.equal(classify(text).kind, 'commands', text);
});

test('an escalated request creates no task and runs no part of itself', () => {
  const { backend, worker, events } = setup();
  const reply = backend.pipeline.submit({ text: 'open notepad then plan my week', correlationId: 'goal-1' });
  assert.deepEqual([reply.status, reply.correlationId, reply.taskId], ['escalated', 'goal-1', undefined]);
  assert.ok(!JSON.stringify(reply).includes('my week'));
  assert.equal(backend.tasks.activeTaskId(), null);
  assert.equal(events.length, 0);
  assert.equal(ops(worker).length, 0);
});

test('the API reports escalation explicitly', async () => {
  const { backend } = setup();
  await backend.start();
  try {
    const response = await fetch(`http://127.0.0.1:${backend.port}/v1/tasks`, {
      method: 'POST', headers: { authorization: `Bearer ${backend.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'plan my week' }),
    });
    const body = await response.json();
    assert.deepEqual([response.status, body.status, body.error.code], [400, 'escalated', 'unsupported_request']);
  } finally { await backend.stop(); }
});
