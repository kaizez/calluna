'use strict';

// A scripted stand-in for the Windows worker: a tiny fake desktop.
const { EventEmitter } = require('node:events');
const { createBackend } = require('../../backend');

function mockWorker(overrides = {}) {
  const emitter = new EventEmitter();
  const desktop = {
    available: true,
    fg: { hwnd: 1, title: 'Untitled - Notepad', process: 'Notepad' },
    windows: [{ hwnd: 1, title: 'Untitled - Notepad', process: 'Notepad' }],
    controls: [
      { name: 'View', type: 'Button', automationId: 'view', rect: { x: 10, y: 10, w: 40, h: 20 }, state: '' },
      { name: 'Delete', type: 'Button', automationId: 'del', rect: { x: 60, y: 10, w: 40, h: 20 }, state: '' },
      { name: 'Body', type: 'Document', automationId: 'body', rect: { x: 0, y: 40, w: 400, h: 300 }, state: '' },
    ],
    clickChanges: true,
    url: '',
    calls: [],
  };
  const touch = () => { if (desktop.clickChanges) desktop.fg = { ...desktop.fg, title: `${desktop.fg.title}*` }; };
  const ops = {
    fg: () => ({ ...desktop.fg }),
    'win.list': () => ({ windows: desktop.windows }),
    'win.focus': () => ({ focused: true }),
    'app.launch': ({ name }) => (name.toLowerCase() === 'notepad' ? { launched: true } : { launched: false, reason: 'not_found' }),
    'uia.list': () => ({ elements: structuredClone(desktop.controls) }),
    'uia.find': ({ name }) => {
      const hits = desktop.controls.filter((c) => c.name.toLowerCase() === name.toLowerCase());
      return { element: hits[0] ? { ...hits[0] } : null, score: hits.length ? 100 : 0, matches: hits.length };
    },
    'uia.focused': () => ({ element: desktop.controls.find((c) => c.type === 'Document') }),
    'uia.invoke': () => { touch(); return { invoked: true }; },
    'uia.setvalue': () => ({ matches: true }),
    'browser.url': () => ({ url: desktop.url }),
    'watch.start': () => ({ ok: true }),
    'watch.stop': () => ({ ok: true }),
    ...overrides,
  };
  return {
    desktop,
    start() {}, stop() {}, restart() {},
    status: () => ({ available: desktop.available }),
    on(event, listener) { emitter.on(event, listener); return () => emitter.off(event, listener); },
    async request(op, params = {}) {
      desktop.calls.push({ op, params });
      if (!ops[op]) throw new Error(`unknown op ${op}`);
      return ops[op](params, desktop);
    },
    userClicks(x, y) { touch(); emitter.emit('click', { x, y }); },
  };
}

const FAST = { confirmMs: 300, clickMs: 300, verifyMs: 40, launchMs: 40, pollMs: 5 };

function setup(options = {}) {
  const worker = options.worker || mockWorker(options.ops);
  const opened = [];
  const backend = createBackend({
    worker, env: {}, timing: { ...FAST, ...options.timing }, dataDir: options.dataDir || null,
    openExternal: async (url) => { opened.push(url); worker.desktop.url = new URL(url).host; },
  });
  const events = [];
  backend.tasks.subscribe((event) => events.push(event));
  // Runs one request, answering each confirmation with `answer(event)`.
  async function run(request, answer) {
    const off = backend.tasks.subscribe((event) => {
      if (event.event === 'confirmation' && answer) setImmediate(() => answer(event));
    });
    const { taskId } = backend.pipeline.submit(typeof request === 'string' ? { text: request } : request);
    await backend.tasks.settled(taskId);
    off();
    return backend.tasks.get(taskId);
  }
  const approve = (event) => backend.tasks.confirm(event.taskId, event.data.confirmationId, true);
  const decline = (event) => backend.tasks.confirm(event.taskId, event.data.confirmationId, false);
  return { backend, worker, events, opened, run, approve, decline };
}

const names = (task) => task.events.map((e) => e.event);
const ops = (worker) => worker.desktop.calls.map((c) => c.op);

module.exports = { mockWorker, setup, names, ops, FAST };
