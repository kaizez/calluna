'use strict';

// Task lifecycle: one task at a time, ordered events per task, confirmation
// gates, verification before success, and routine replay.
const crypto = require('node:crypto');
const { ProtocolError, TERMINAL_EVENTS, createEvent } = require('./protocol');
const { redactText } = require('./redact');
const { sensitiveTarget, consequentialTarget } = require('./sensitive');
const { routineKey, fingerprintOf } = require('./store');
const { describeStep } = require('./planner');

const MAX_TASKS = 50;
const EDITABLE = new Set(['Edit', 'Document', 'ComboBox']);
const DEFAULT_TIMING = { confirmMs: 60000, clickMs: 90000, verifyMs: 3000, launchMs: 10000, pollMs: 250 };

class Blocked extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hostOf = (url) => { try { return new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).host.replace(/^www\./, '').toLowerCase(); } catch (_) { return ''; } };

function createTaskEngine({ store, executor, memory = null, visualContext = null, timing = {}, now = Date.now }) {
  const limits = { ...DEFAULT_TIMING, ...timing };
  const tasks = new Map();
  const listeners = new Set();
  let active = null;

  function emit(task, event, message, data = {}, mode = 'Teach') {
    if (task.done) return;
    const record = createEvent({ taskId: task.id, correlationId: task.correlationId, sequence: task.events.length + 1, event, message, mode, data: { step: task.step, steps: task.steps.length, ...data }, now: now() });
    task.events.push(record);
    if (TERMINAL_EVENTS.has(event)) { task.done = true; task.status = event; }
    for (const listener of listeners) { try { listener(record); } catch (_) {} }
  }

  function alive(task) { if (task.abort.signal.aborted) throw new Blocked('cancelled', 'Cancelled.'); }

  async function poll(task, ms, probe) {
    const until = now() + ms;
    for (;;) {
      alive(task);
      const value = await probe();
      if (value || now() >= until) return value;
      await sleep(limits.pollMs);
    }
  }

  // Waits for an approval, an observed click on the target, or both.
  async function gate(task, { awaiting, message, rect, preview, data, mode }) {
    alive(task);
    const clicks = new AbortController();
    const confirmationId = crypto.randomUUID();
    const ms = awaiting === 'approval' ? limits.confirmMs : limits.clickMs;
    let timer, onAbort;
    const waits = [new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Blocked('confirmation_timeout', 'No response in time, so nothing was done.')), ms);
      onAbort = () => reject(new Blocked('cancelled', 'Cancelled.'));
      task.abort.signal.addEventListener('abort', onAbort);
    })];
    if (awaiting !== 'click') {
      waits.push(new Promise((resolve, reject) => {
        task.pending = { confirmationId, preview, resolve: (ok) => (ok ? resolve('approved') : reject(new Blocked('declined', 'You declined, so nothing was done.'))) };
      }));
    }
    if (awaiting !== 'approval') waits.push(executor.waitForClick(rect, clicks.signal).then((clicked) => (clicked ? 'clicked' : new Promise(() => {}))));
    emit(task, 'confirmation', message, { ...data, awaiting, confirmationId, expiresAt: now() + ms }, mode);
    try { return await Promise.race(waits); }
    finally {
      clearTimeout(timer); task.abort.signal.removeEventListener('abort', onAbort);
      task.pending = null; clicks.abort();
    }
  }

  async function targetWindow(task, app) {
    const win = await executor.resolveWindow(app);
    alive(task);
    if (!win) throw new Blocked('window_not_found', app ? `I could not find a window for ${app}.` : 'There is no window to work in.');
    store.setActiveApp(win);
    return win;
  }

  async function findTarget(task, win, name) {
    const found = await executor.find(win.hwnd, name);
    alive(task);
    if (!found.element || found.score < 60) {
      const recalled = memory?.enabled ? await memory.recall(`${win.process} ${name}`) : [];
      if (recalled.length) emit(task, 'finding', `Related memory: ${recalled[0]}`, { code: 'memory' });
      throw new Blocked('target_not_found', `I could not find "${name}" in this window.`);
    }
    if (found.matches > 1) throw new Blocked('ambiguous_target', `Several controls match "${name}". Use a more exact name.`);
    return found;
  }

  async function snapshot(hwnd) {
    const [fg, controls] = await Promise.all([executor.foreground(), executor.controls(hwnd).catch(() => null)]);
    return {
      window: `${fg.hwnd}|${fg.title}`,
      controls: controls === null ? 'gone' : JSON.stringify(controls.map((c) => [c.name, c.type, c.state, c.rect?.x, c.rect?.y])),
      names: (controls || []).map((c) => String(c.name || '').toLowerCase()),
    };
  }

  async function verifyClick(task, hwnd, before, expect) {
    return poll(task, limits.verifyMs, async () => {
      const after = await snapshot(hwnd);
      if (expect) return after.names.some((n) => n.includes(expect.toLowerCase())) ? 'expected_present' : null;
      if (after.window !== before.window) return 'window_changed';
      return after.controls !== before.controls ? 'controls_changed' : null;
    });
  }

  function succeed(task, ctx, message, data) {
    store.recordVerified(ctx.key, { capability: ctx.capability, fingerprint: ctx.fingerprint });
    if (ctx.fingerprint) store.rememberFingerprint(ctx.fingerprint);
    emit(task, 'verification', message, { ...data, verified: true, capability: ctx.capability }, ctx.mode);
  }

  function fail(task, ctx, message) {
    emit(task, 'verification', message, { verified: false, capability: ctx.capability }, ctx.mode);
    throw new Blocked('unverified', message);
  }

  const handlers = {
    // These capabilities are protocol-gated, but this worker build does not
    // expose safe semantic implementations yet. Fail explicitly; never fall
    // back to blind mouse or keyboard injection.
    async drag() { throw new Blocked('capability_unavailable', 'Drag is unavailable in this worker build.'); },
    async scroll() { throw new Blocked('capability_unavailable', 'Scroll is unavailable in this worker build.'); },
    async shortcut() { throw new Blocked('capability_unavailable', 'Shortcuts are unavailable in this worker build.'); },
    async open_app(task, ctx, { app }) {
      emit(task, 'action', `Opening ${app}.`, { capability: 'open_app', app }, ctx.mode);
      // A window that was already open in the background proves nothing.
      const already = new Set((await executor.windows()).filter((w) => executor.matches(w, app)).map((w) => String(w.hwnd)));
      const reply = await executor.launch(app);
      if (!reply.launched) throw new Blocked(reply.reason === 'ambiguous' ? 'ambiguous_app' : 'app_not_found', reply.reason === 'ambiguous' ? `Several apps match "${app}".` : `I could not find an app called "${app}".`);
      const found = await poll(task, limits.launchMs, async () => {
        const fresh = (await executor.windows()).find((w) => executor.matches(w, app) && !already.has(String(w.hwnd)));
        if (fresh) return { win: fresh, evidence: 'new_window' };
        const front = await executor.foreground();
        return executor.matches(front, app) ? { win: front, evidence: 'foreground' } : null;
      });
      if (!found) fail(task, ctx, `I asked Windows to open ${app}, but no new or foreground window for it appeared.`);
      store.setActiveApp(found.win);
      succeed(task, ctx, `${app} is open.`, { evidence: found.evidence, app });
    },

    async focus_window(task, ctx, { app }) {
      const win = await targetWindow(task, app);
      emit(task, 'action', `Focusing ${app}.`, { capability: 'focus_window', app }, ctx.mode);
      executor.beforeAct();
      await executor.focus(win.hwnd);
      const front = await poll(task, limits.verifyMs, async () => String((await executor.foreground()).hwnd) === String(win.hwnd));
      if (!front) fail(task, ctx, `Windows did not bring ${app} to the front.`);
      succeed(task, ctx, `${app} is in front.`, { evidence: 'foreground', app });
    },

    async close_window(task, ctx, { app }) {
      const win = await targetWindow(task, app);
      emit(task, 'action', `Closing ${app}.`, { capability: 'close_window', app }, ctx.mode);
      executor.beforeAct();
      const reply = await executor.close(win.hwnd);
      if (!reply.closed) throw new Blocked('close_failed', `I could not close ${app}.`);
      const gone = await poll(task, limits.verifyMs, async () => !(await executor.windows()).some((candidate) => String(candidate.hwnd) === String(win.hwnd)));
      if (!gone) fail(task, ctx, `${app} did not close, so I will not call it done.`);
      succeed(task, ctx, `${app} is closed.`, { evidence: 'window_gone', app });
    },

    async navigate_url(task, ctx, { url }) {
      const host = new URL(url).host;
      emit(task, 'action', `Opening ${host} in your browser.`, { capability: 'navigate_url', host }, ctx.mode);
      executor.beforeAct();
      await executor.openUrl(url);
      if (!executor.available()) fail(task, ctx, `I sent ${host} to the browser, but cannot check it without the Windows worker.`);
      const seen = await poll(task, limits.launchMs, async () => {
        const fg = await executor.foreground();
        const observed = await executor.browserUrl(fg.hwnd);
        const candidates = [observed?.url, ...(Array.isArray(observed?.candidates) ? observed.candidates : [])].filter(Boolean);
        return candidates.some((candidate) => hostOf(candidate) === hostOf(url));
      });
      if (!seen) fail(task, ctx, `I sent ${host} to the browser, but could not confirm the address.`);
      succeed(task, ctx, `The browser is on ${host}.`, { evidence: 'address_bar', host });
    },

    async discover(task, ctx, { app }) {
      const win = await targetWindow(task, app);
      const controls = await executor.controls(win.hwnd);
      alive(task);
      const named = controls.filter((c) => c.name);
      emit(task, 'finding', `Found ${named.length} named controls.`, { count: named.length, controls: named }, ctx.mode);
    },

    async click(task, ctx, { target, app, expect }) {
      const win = await targetWindow(task, app);
      const { element, score } = await findTarget(task, win, target);
      ctx.fingerprint = fingerprintOf(element, win.process);
      const routine = store.getRoutine(ctx.key);
      const matched = store.matches(routine, ctx.fingerprint);
      if (routine?.successes > 0 && !matched) {
        store.downgrade(ctx.key);
        emit(task, 'finding', 'This control has changed since last time, so I am back in Teach mode.', { code: 'target_changed' });
      }
      ctx.mode = store.modeFor(routine, matched);
      const data = { capability: 'click', targetName: element.name, targetType: element.type, app: win.process };
      const label = `"${element.name || element.type}" in ${win.process || 'this window'}`;
      executor.highlight(element.rect, element.name);
      const automatic = ctx.mode === 'Auto' && matched && score === 100 && !consequentialTarget(element);
      let before = await snapshot(win.hwnd);
      let outcome = 'approved';
      if (!automatic) {
        const teach = ctx.mode === 'Teach';
        outcome = await gate(task, {
          awaiting: teach ? 'click_or_approval' : 'approval', rect: element.rect, data, mode: ctx.mode,
          message: teach ? `Click ${label}, or approve and I will do it.` : `Approve clicking ${label}?`,
        });
      } else {
        emit(task, 'finding', 'Verified routine matches this control.', { ...data, replay: true }, ctx.mode);
      }
      alive(task);
      if (outcome === 'approved') {
        executor.beforeAct();
        await executor.focus(win.hwnd);
        before = await snapshot(win.hwnd);
        alive(task);
        emit(task, 'action', `Clicking ${label}.`, data, ctx.mode);
        const reply = await executor.invoke(win.hwnd, element);
        if (!reply.invoked) {
          if (reply.reason !== 'no_pattern') throw new Blocked('target_changed', 'The control changed before I could use it.');
          await gate(task, { awaiting: 'click', rect: element.rect, data, mode: ctx.mode, message: `I cannot operate ${label} directly. Please click it.` });
        }
      } else {
        emit(task, 'action', `You clicked ${label}.`, data, ctx.mode);
      }
      executor.clearHighlight();
      const evidence = await verifyClick(task, win.hwnd, before, expect);
      if (!evidence) fail(task, ctx, `Nothing visibly changed after clicking ${label}, so I will not call it done.`);
      succeed(task, ctx, 'The window responded to the click.', { ...data, evidence });
    },

    async type_text(task, ctx, { text, target, app }) {
      const win = await targetWindow(task, app);
      const element = target ? (await findTarget(task, win, target)).element : await executor.focused(win.hwnd);
      alive(task);
      if (!element) throw new Blocked('target_not_found', 'No text field is focused. Name the field to type into.');
      if (sensitiveTarget(element)) throw new Blocked('sensitive_field', 'That looks like a password or ID field. Please type it yourself.');
      if (!EDITABLE.has(element.type)) throw new Blocked('not_editable', 'That control does not accept text.');
      const data = { capability: 'type_text', targetName: element.name, targetType: element.type, app: win.process };
      const label = `"${element.name || element.type}" in ${win.process || 'this window'}`;
      executor.highlight(element.rect, element.name);
      await gate(task, { awaiting: 'approval', data, mode: ctx.mode, preview: redactText(text, 80), message: `Approve replacing the text in ${label} with ${text.length} characters?` });
      alive(task);
      executor.beforeAct();
      await executor.focus(win.hwnd);
      emit(task, 'action', `Typing into ${label}.`, data, ctx.mode);
      const reply = await executor.setValue(win.hwnd, element, text);
      executor.clearHighlight();
      if (reply.reason === 'sensitive') throw new Blocked('sensitive_field', 'That is a password field. Please type it yourself.');
      if (!reply.matches) fail(task, ctx, 'I could not read the text back, so I will not call it done.');
      succeed(task, ctx, 'The field contains the requested text.', { ...data, evidence: 'value_readback' });
    },
  };

  async function run(task) {
    let ctx = null;
    let outcome = 'completed';
    const startedAt = now();
    try {
      await visualContext?.captureBefore?.();
      emit(task, 'accepted', 'Got it.', { capability: task.steps[0].capability });
      for (let i = 0; i < task.steps.length; i += 1) {
        const step = task.steps[i];
        task.step = i + 1;
        const key = routineKey(step);
        const routine = store.getRoutine(key);
        const replay = Boolean(routine?.successes);
        // Click modes depend on the live control, so they are settled later.
        const mode = step.capability === 'click' || step.capability === 'type_text' ? 'Teach' : store.modeFor(routine, replay && routine.fingerprint === null);
        ctx = { key, capability: step.capability, fingerprint: null, mode };
        alive(task);
        emit(task, 'plan', `Step ${i + 1} of ${task.steps.length}: ${describeStep(step)}.`, { capability: step.capability, replay }, mode);
        if (step.capability !== 'navigate_url' && !executor.available()) throw new Blocked('worker_unavailable', 'The Windows worker is not available.');
        await handlers[step.capability](task, ctx, step.arguments);
      }
      alive(task);
      emit(task, 'completed', 'Done.', {}, ctx.mode);
    } catch (error) {
      outcome = 'blocked';
      const code = error instanceof Blocked ? error.code : 'worker_error';
      // Declines and cancels say nothing about whether a routine still works.
      if (ctx && !['declined', 'cancelled', 'confirmation_timeout', 'worker_unavailable'].includes(code)) store.downgrade(ctx.key);
      // Raw worker errors can carry paths or window text, so they are not shown.
      emit(task, 'blocked', error instanceof Blocked ? error.message : 'The Windows worker could not finish that.', { code });
    } finally {
      executor.clearHighlight();
      await visualContext?.captureAfter?.();
      const summary = task.steps.map(describeStep).join(', then ');
      try { store.recordWalkthrough({ intent: summary, app: store.snapshot().activeApp?.process, steps: task.steps.map(describeStep), result: outcome, mode: ctx?.mode || 'Teach', latency: now() - startedAt, replayCandidates: [] }); } catch (_) {}
      try { store.addTurn({ source: task.source, text: summary, outcome }); } catch (_) {}
      if (memory?.enabled && outcome === 'completed') memory.retain(`Calluna completed: ${summary}`);
      if (active === task) active = null;
    }
  }

  const summaryOf = (task) => ({ taskId: task.id, correlationId: task.correlationId, status: task.status });

  return {
    // Takes a request already passed through pipeline.normalizeRequest.
    submit(request) {
      for (const task of tasks.values()) if (task.correlationId === request.correlationId) return { ...summaryOf(task), duplicate: true };
      if (active) throw new ProtocolError('busy', 'Another task is still running.');
      const task = { id: crypto.randomUUID(), correlationId: request.correlationId, source: request.source, steps: request.steps, step: 1, status: 'running', events: [], done: false, pending: null, abort: new AbortController() };
      tasks.set(task.id, task);
      while (tasks.size > MAX_TASKS) tasks.delete(tasks.keys().next().value);
      active = task;
      // Deferred so the caller has the task ID before the first event.
      task.finished = new Promise((resolve) => setImmediate(() => run(task).finally(resolve)));
      return summaryOf(task);
    },
    // Approval is single use and bound to this task and this prompt.
    confirm(taskId, confirmationId, approve) {
      const pending = tasks.get(taskId)?.pending;
      if (!pending || pending.confirmationId !== confirmationId) return false;
      tasks.get(taskId).pending = null;
      pending.resolve(approve === true);
      return true;
    },
    preview(taskId, confirmationId) {
      const pending = tasks.get(taskId)?.pending;
      return pending?.confirmationId === confirmationId ? pending.preview || '' : '';
    },
    cancel(taskId) {
      const task = tasks.get(taskId);
      if (!task || task.done) return false;
      task.abort.abort();
      return true;
    },
    get(taskId) { const task = tasks.get(taskId); return task ? { ...summaryOf(task), events: task.events.slice() } : null; },
    settled(taskId) { return tasks.get(taskId)?.finished || Promise.resolve(); },
    activeTaskId: () => active?.id || null,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

module.exports = { createTaskEngine };
