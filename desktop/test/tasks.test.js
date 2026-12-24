const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setup, names, ops } = require('./helpers/mock');

test('events are ordered, correlated and end exactly once', async () => {
  const { run, approve } = setup();
  const task = await run({ text: 'open notepad then type "hello"', correlationId: 'corr-1' }, approve);
  assert.deepEqual(names(task), ['accepted', 'plan', 'action', 'verification', 'plan', 'confirmation', 'action', 'verification', 'completed']);
  assert.deepEqual(task.events.map((e) => e.sequence), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(task.events.every((e) => e.correlationId === 'corr-1' && e.taskId === task.taskId));
});

test('a repeated correlation id does not execute twice, and one task runs at a time', async () => {
  const { backend, worker, run } = setup();
  const first = await run({ text: 'open notepad', correlationId: 'once' });
  const again = backend.pipeline.submit({ text: 'open notepad', correlationId: 'once' });
  assert.equal(again.duplicate, true);
  assert.equal(again.taskId, first.taskId);
  assert.equal(ops(worker).filter((o) => o === 'app.launch').length, 1);
  backend.pipeline.submit({ text: 'click Delete' });
  assert.throws(() => backend.pipeline.submit({ text: 'open notepad' }), (e) => e.code === 'busy');
  backend.tasks.cancel(backend.tasks.activeTaskId());
});

for (const [label, request] of [['click', 'click Delete'], ['typing', 'type "hi"']]) {
  test(`${label} does nothing when declined, unanswered or cancelled`, async () => {
    const { backend, worker, run, decline } = setup();
    const declined = await run(request, decline);
    assert.equal(declined.events.at(-1).data.code, 'declined');
    const ignored = await run(request);
    assert.equal(ignored.events.at(-1).data.code, 'confirmation_timeout');
    const cancelled = await run(request, (e) => backend.tasks.cancel(e.taskId));
    assert.equal(cancelled.events.at(-1).data.code, 'cancelled');
    assert.equal(ops(worker).filter((o) => o === 'uia.invoke' || o === 'uia.setvalue').length, 0);
  });
}

test('approval is single use and bound to the prompt', async () => {
  const { backend, run } = setup();
  let ids;
  await run('click Delete', (event) => {
    ids = [event.taskId, event.data.confirmationId];
    assert.equal(backend.tasks.confirm(event.taskId, 'wrong', true), false);
    assert.equal(backend.tasks.confirm(...ids, true), true);
    assert.equal(backend.tasks.confirm(...ids, true), false);
  });
  assert.equal(backend.tasks.confirm(...ids, true), false);
});

test('Teach accepts the user doing the click and verifies it', async () => {
  const { worker, run } = setup();
  const task = await run('click View', () => worker.userClicks(20, 15));
  assert.equal(task.status, 'completed');
  assert.equal(task.events.find((e) => e.event === 'confirmation').data.awaiting, 'click_or_approval');
  assert.ok(!ops(worker).includes('uia.invoke'));
});

test('a click elsewhere does not satisfy the step', async () => {
  const { worker, run } = setup();
  const task = await run('click View', () => worker.userClicks(900, 900));
  assert.equal(task.events.at(-1).data.code, 'confirmation_timeout');
});

test('no visible change means blocked, never completed', async () => {
  const { worker, run, approve } = setup();
  worker.desktop.clickChanges = false;
  const task = await run('click View', approve);
  assert.equal(task.status, 'blocked');
  assert.equal(task.events.at(-1).data.code, 'unverified');
  assert.equal(task.events.find((e) => e.event === 'verification').data.verified, false);
});

test('routines progress Teach, Hint, Auto; replay is silent only for a verified safe target', async () => {
  const { worker, run, approve } = setup();
  const modes = [];
  for (let i = 0; i < 5; i += 1) {
    const task = await run('click View', approve);
    assert.equal(task.status, 'completed');
    modes.push([task.events.at(-1).mode, names(task).includes('confirmation')]);
  }
  assert.deepEqual(modes, [['Teach', true], ['Teach', true], ['Hint', true], ['Hint', true], ['Auto', false]]);
  assert.equal(ops(worker).filter((o) => o === 'uia.invoke').length, 5);

  worker.desktop.controls[0].automationId = 'view-v2';
  const changed = await run('click View', approve);
  assert.ok(changed.events.some((e) => e.data.code === 'target_changed'));
  assert.ok(names(changed).includes('confirmation'));
  assert.equal(changed.events.at(-1).mode, 'Teach');
});

test('consequential controls are confirmed even with a verified routine', async () => {
  const { run, approve } = setup();
  for (let i = 0; i < 7; i += 1) assert.ok(names(await run('click Delete', approve)).includes('confirmation'));
});

test('the mode ceiling stops automatic replay', async () => {
  const { backend, run, approve } = setup();
  backend.store.setModeCeiling('Hint');
  for (let i = 0; i < 6; i += 1) assert.ok(names(await run('click View', approve)).includes('confirmation'));
});

test('a verification failure downgrades the routine', async () => {
  const { worker, run, approve } = setup();
  for (let i = 0; i < 4; i += 1) await run('click View', approve);
  worker.desktop.clickChanges = false;
  assert.equal((await run('click View')).status, 'blocked');
  worker.desktop.clickChanges = true;
  assert.ok(names(await run('click View', approve)).includes('confirmation'));
});

test('password fields are refused and typed text reaches no event or file', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calluna-'));
  try {
    const { worker, run, approve } = setup({ dataDir });
    const task = await run('type "zebra-quartz-7731" into "Body"', approve);
    assert.equal(task.status, 'completed');
    assert.ok(!JSON.stringify(task.events).includes('zebra'));
    assert.ok(!fs.readFileSync(path.join(dataDir, 'hot-context.json'), 'utf8').includes('zebra'));
    worker.desktop.controls.push({ name: 'Password', type: 'Edit', automationId: 'pw', isPassword: true, rect: { x: 0, y: 0, w: 9, h: 9 } });
    const refused = await run('type "hunter2" into "Password"', approve);
    assert.equal(refused.events.at(-1).data.code, 'sensitive_field');
    assert.equal(ops(worker).filter((o) => o === 'uia.setvalue').length, 1);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('open, focus and navigate are verified', async () => {
  const { worker, opened, run } = setup();
  assert.equal((await run('open notepad')).status, 'completed');
  assert.equal((await run('focus notepad')).status, 'completed');
  assert.equal((await run('go to example.com')).status, 'completed');
  assert.deepEqual(opened, ['https://example.com/']);
  assert.equal((await run('open doesnotexist')).events.at(-1).data.code, 'app_not_found');
  // Already open in the background: the launch cannot be credited with it.
  worker.desktop.fg = { hwnd: 9, title: 'Other', process: 'other' };
  assert.equal((await run('open notepad')).events.at(-1).data.code, 'unverified');
});

test('worker problems block safely without leaking error text', async () => {
  const { worker, run } = setup({ ops: { 'win.list': () => { throw new Error('C:\\Users\\someone\\secret'); } } });
  const failed = await run('focus notepad');
  assert.equal(failed.events.at(-1).data.code, 'worker_error');
  assert.ok(!JSON.stringify(failed.events).includes('someone'));
  worker.desktop.available = false;
  assert.equal((await run('click View')).events.at(-1).data.code, 'worker_unavailable');
});

test('a control with no semantic pattern falls back to the user clicking it', async () => {
  const { worker, run, approve } = setup({ ops: { 'uia.invoke': () => ({ invoked: false, reason: 'no_pattern' }) } });
  const task = await run('click View', (event) => {
    if (event.data.awaiting === 'click') worker.userClicks(20, 15);
    else approve(event);
  });
  assert.equal(task.status, 'completed');
});
