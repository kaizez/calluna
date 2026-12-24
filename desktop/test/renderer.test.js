'use strict';

// Drives the real renderer script against a minimal DOM and a recording
// window.calluna, to pin how each control maps onto the preload bridge.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');
const html = read('renderer', 'index.html');
const tick = () => new Promise((resolve) => setImmediate(resolve));

class Element {
  constructor(attrs = {}) {
    Object.assign(this, { attrs: { ...attrs }, listeners: {}, children: [], dataset: {}, style: {}, textContent: '', value: '', title: '', className: '' });
    this.hidden = 'hidden' in attrs;
    this.disabled = 'disabled' in attrs;
    for (const [key, value] of Object.entries(attrs)) if (key.startsWith('data-')) this.dataset[key.slice(5)] = value;
    const classes = new Set((attrs.class || '').split(' ').filter(Boolean));
    this.classList = {
      add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on = !classes.has(c)) => { if (on) classes.add(c); else classes.delete(c); return on; },
    };
    this.offsetWidth = 290;
    this.offsetHeight = 120;
    this.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  emit(type, extra = {}) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, ...extra }); }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getBoundingClientRect() { return this.rect; }
  append(...nodes) { this.children.push(...nodes); }
  get firstChild() { return this.children[0]; }
  remove() {}
  focus() {}
  blur() {}
  scrollIntoView() {}
  closest() { return this; }
}

function load() {
  const byId = new Map();
  const groups = { '#mode button': [], '#corner-pick button': [] };
  for (const [, tag, raw] of html.matchAll(/<([a-z]+)((?:\s+[a-z-]+(?:=(?:"[^"]*"|'[^']*'))?)*)\s*>/g)) {
    const attrs = {};
    for (const [, key, a, b] of raw.matchAll(/([a-z-]+)(?:=(?:"([^"]*)"|'([^']*)'))?/g)) attrs[key] = a ?? b ?? '';
    const el = new Element(attrs);
    if (attrs.id) byId.set(attrs.id, el);
    if (tag === 'button' && attrs['data-mode']) groups['#mode button'].push(el);
    if (tag === 'button' && attrs['data-corner']) groups['#corner-pick button'].push(el);
  }
  const calls = [];
  const subscribers = {};
  const record = (name, result) => (...args) => { calls.push([name, ...args]); return Promise.resolve(result); };
  const calluna = {
    getState: record('getState', { sidecar: { available: true } }), setVisible: record('setVisible'),
    setInteractive: record('setInteractive'), submit: record('submit', { ok: true }), confirm: record('confirm', true),
    cancel: record('cancel', true), setMode: record('setMode', 'Hint'), getBackendInfo: record('getBackendInfo', { mode: 'Teach' }),
    voice: { getState: record('voice.getState', null), listen: record('voice.listen'), cancel: record('voice.cancel') },
    update: Object.fromEntries(['getState', 'check', 'download', 'later', 'restart'].map((n) => [n, record(`update.${n}`, null)])),
    on: (channel, fn) => { subscribers[channel] = fn; return () => {}; },
  };
  let hovered = null;
  const document = Object.assign(new Element(), {
    getElementById: (id) => byId.get(id), querySelectorAll: (q) => groups[q], elementFromPoint: () => hovered,
    createElement: () => new Element(), createTextNode: (text) => ({ textContent: text }),
  });
  const window = { calluna, innerWidth: 1600, innerHeight: 900, addEventListener() {}, localStorage: { getItem: () => null, setItem() {} } };
  vm.runInNewContext(read('renderer', 'renderer.js'), { window, document, setInterval: () => 1, clearInterval() {} });
  return {
    $: (id) => byId.get(id), groups, document,
    send: (channel, payload) => subscribers[channel](payload),
    hover(el) { hovered = el; subscribers['overlay:cursor']({ x: 1, y: 1 }); },
    of: (name) => calls.filter(([n]) => n === name).map(([, ...args]) => args),
  };
}

const confirmation = (awaiting) => ({ taskId: 't1', event: 'confirmation', mode: 'Teach', message: 'Approve clicking "Save"?', data: { awaiting, confirmationId: 'c1' } });

test('quick ask and composer submit typed text through window.calluna', async () => {
  const ui = load();
  ui.$('orb').emit('click', { timeStamp: 1000 });
  assert.equal(ui.$('quick-ask').hidden, false);
  ui.$('orb').emit('click', { timeStamp: 1100 });
  assert.equal(ui.$('quick-ask').hidden, false, 'the second click of a double-click is ignored');
  ui.$('quick-input').value = '  open notepad ';
  ui.$('quick-ask').emit('submit');
  await tick();
  ui.$('text').value = 'click Save';
  ui.$('ask').emit('submit');
  await tick();
  assert.deepEqual(ui.of('submit'), [['open notepad'], ['click Save']]);
});

test('the confirmation gate answers only from its own buttons', () => {
  const ui = load();
  ui.send('task:event', confirmation('click_or_approval'));
  assert.equal(ui.$('prompt').hidden, false);
  assert.equal(ui.$('approve').textContent, 'Do it for me');
  ui.document.emit('keydown', { key: 'Escape' });
  ui.document.emit('keydown', { key: 'Enter' });
  ui.$('orb').emit('click', { timeStamp: 1000 });
  assert.equal(ui.$('prompt').hidden, false);
  assert.deepEqual(ui.of('confirm'), []);
  ui.$('approve').emit('click');
  ui.$('approve').emit('click');
  assert.deepEqual(ui.of('confirm'), [['t1', 'c1', true]]);
  assert.equal(ui.$('prompt').hidden, true);

  ui.send('task:event', confirmation('approval'));
  ui.$('decline').emit('click');
  assert.deepEqual(ui.of('confirm').at(-1), ['t1', 'c1', false]);

  ui.send('task:event', confirmation('click'));
  assert.equal(ui.$('approve').hidden, true);
  ui.$('decline').emit('click');
  assert.deepEqual(ui.of('cancel'), [['t1']]);
});

test('mic, assistance level, updater and hide map onto the bridge', async () => {
  const ui = load();
  ui.send('voice:state', { available: true, status: 'idle', message: '' });
  ui.$('mic').emit('click');
  ui.send('voice:state', { available: true, status: 'listening', message: 'Listening…' });
  assert.equal(ui.$('capture-chip').hidden, false);
  ui.$('mic').emit('click');
  assert.equal(ui.of('voice.listen').length, 1);
  assert.equal(ui.of('voice.cancel').length, 1);

  ui.groups['#mode button'][2].emit('click');
  await tick();
  assert.deepEqual(ui.of('setMode'), [['Auto']]);
  assert.equal(ui.groups['#mode button'][1].attrs['aria-pressed'], 'true', 'shows the level main accepted');

  for (const id of ['updates', 'update-check', 'update-download', 'update-restart', 'update-later']) ui.$(id).emit('click');
  assert.deepEqual(['check', 'download', 'restart', 'later'].map((n) => ui.of(`update.${n}`).length), [2, 1, 1, 1]);
  ui.$('hide').emit('click');
  assert.deepEqual(ui.of('setVisible'), [[false]]);
});

test('the overlay takes the mouse only over its own surfaces', () => {
  const ui = load();
  ui.hover(ui.$('orb'));
  ui.hover(null);
  assert.deepEqual(ui.of('setInteractive'), [[true], [false]]);
});

test('the activation mark is hidden inline SVG inside the labelled orb, animated per state', () => {
  const orb = html.match(/<button id="orb"[^]*?<\/button>/)[0];
  assert.match(orb, /aria-label="Ask Calluna"/);
  assert.match(orb, /<svg class="calluna-mark"[^>]*aria-hidden="true"/);
  assert.match(orb, /class="mark-notch"/);
  const css = read('renderer', 'style.css');
  for (const state of ['listening', 'thinking']) assert.match(css, new RegExp(`data-state="${state}"\\] \\.mark-[a-z]+ \\{[^}]*animation:`), state);
  assert.match(css, /prefers-reduced-motion: reduce[^]*animation: none !important/);
});

test('the strand leaves from the notch, which rests on a diagonal facing the screen', () => {
  const window = {};
  vm.runInNewContext(read('renderer', 'knot3d.js'), { window });
  const notch = new Element();
  const orb = Object.assign(new Element(), { querySelector: () => notch });
  orb.rect = { left: 100, top: 200, width: 72, height: 72 };
  const mark = window.NusKnot3D.mount(orb);
  // Toward the centre from each corner, deliberately off the exact diagonal.
  for (const [want, deg] of [[-2.6, -135], [-0.5, -45], [0.5, 45], [2.6, 135]]) {
    mark.setRotate(want);
    assert.equal(notch.attrs.transform, `rotate(${deg} 36 36)`);
    const seam = mark.getTailAnchor(0), open = mark.getTailAnchor(1);
    assert.ok(Math.abs(Math.atan2(open.y - seam.y, open.x - seam.x) - (deg * Math.PI) / 180) < 1e-9);
    assert.ok(Math.abs(Math.hypot(open.x - 136, open.y - 236) - 24) < 1e-9);
  }
  mark.setUnravel(1);
  assert.equal(orb.classList.contains('unravelled'), true);
  assert.equal(mark.getTailAnchor().x, mark.getTailAnchor(1).x);
  mark.setUnravel(0);
  assert.equal(orb.classList.contains('unravelled'), false);
  assert.equal(window.NusKnot3D.mount(Object.assign(new Element(), { querySelector: () => null })), null);
});

test('screen annotation follows a guided target and clears cleanly', () => {
  const ui = load();
  ui.send('guide:target', { x: 120, y: 240, w: 180, h: 44, label: 'Send' });
  assert.equal(ui.$('annotation').hidden, false);
  assert.equal(ui.$('annotation').style.left, '120px');
  assert.equal(ui.$('annotation').style.top, '240px');
  assert.equal(ui.$('annotation').style.width, '180px');
  assert.equal(ui.$('annotation').style.height, '44px');
  assert.equal(ui.$('annotation-label').textContent, 'Calluna: Send');
  ui.send('guide:clear');
  assert.equal(ui.$('annotation').hidden, true);
});

test('the prompt and the Knot stay off the highlighted control', () => {
  const ui = load();
  // The Knot's home corner is bottom right.
  ui.$('orb').getBoundingClientRect = () => {
    const left = ui.$('app').dataset.corner === 'br' ? 1500 : 24;
    return { left, top: 800, right: left + 76, bottom: 876, width: 76, height: 76 };
  };
  for (const rect of [{ x: 1480, y: 790, w: 100, h: 90 }, { x: 700, y: 400, w: 200, h: 60 }, { x: 0, y: 0, w: 120, h: 40 }]) {
    ui.send('guide:target', rect);
    ui.send('task:event', confirmation('click_or_approval'));
    const left = parseFloat(ui.$('prompt').style.left);
    const top = parseFloat(ui.$('prompt').style.top);
    assert.ok(left + 290 <= rect.x || left >= rect.x + rect.w || top + 120 <= rect.y || top >= rect.y + rect.h, JSON.stringify(rect));
    assert.equal(ui.$('app').dataset.corner === 'br', rect.x !== 1480, 'moves only when covering');
    ui.send('guide:clear');
    assert.equal(ui.$('app').dataset.corner, 'br');
  }
});
