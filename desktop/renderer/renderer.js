'use strict';

// The Knot overlay. Interaction patterns follow Nūs Desktop's companion
// renderer (MIT, see ../NOTICE); everything it does goes through window.calluna.
// Draws only the public event fields. Everything is set with textContent.
const api = window.calluna;
const $ = (id) => document.getElementById(id);
const LABELS = { accepted: 'Accepted', plan: 'Plan', confirmation: 'Your turn', action: 'Action', finding: 'Finding', verification: 'Check', blocked: 'Blocked', completed: 'Completed' };
const MAX_ROWS = 60;
const CORNERS = ['br', 'bl', 'tr', 'tl'];
const UI = '#knot-shell, #panel, #update, #prompt, #quick-ask, #tour';

let activeTask = null;
let pending = null;      // the open confirmation event
let target = null;       // highlighted control, in overlay CSS px
let listening = false;
let planning = false;    // goal is being handed to the thinking brain
let workerText = 'Starting';
let listenTimer = null;

const appEl = $('app');
const panel = $('panel');
const toolbar = $('toolbar');
const orb = $('orb');
const quickAsk = $('quick-ask');
const quickInput = $('quick-input');
const prompt = $('prompt');
const annotation = $('annotation');
const annotationLabel = $('annotation-label');

const knot = window.NusKnot3D ? window.NusKnot3D.mount(orb) : null;
const strand = window.NusStrand && knot ? window.NusStrand.mount($('strand-layer'), knot) : null;

// ---- click-through ------------------------------------------------------
// The window covers the work area; only the Knot's own surfaces take the mouse.
let interactive = null;
let pointer = null;
function setInteractive(next) {
  if (next === interactive) return;
  interactive = next;
  api?.setInteractive(next);
}
function probePointer() {
  if (!pointer) return;
  const el = document.elementFromPoint(pointer.x, pointer.y);
  setInteractive(Boolean(el && el.closest(UI)));
}
function probeAt(x, y) { pointer = { x, y }; probePointer(); }
document.addEventListener('mousemove', (event) => probeAt(event.clientX, event.clientY));
api?.on('overlay:cursor', (point) => probeAt(point.x, point.y));

// ---- the Knot -----------------------------------------------------------
function sync() {
  const state = listening ? 'listening' : pending ? 'ready' : (activeTask || planning) ? 'thinking' : (!panel.classList.contains('collapsed') || !quickAsk.hidden) ? 'ready' : 'idle';
  const open = !panel.classList.contains('collapsed');
  toolbar.dataset.knotState = state;
  toolbar.classList.toggle('open', open && !target);
  toolbar.classList.toggle('quick-open', !quickAsk.hidden);
  toolbar.classList.toggle('guiding', Boolean(target));
  orb.dataset.state = state;
  orb.setAttribute('aria-expanded', String(open));
  $('knot-title').textContent = { idle: 'Calluna idle', ready: 'Calluna ready', listening: 'Calluna listening', thinking: 'Calluna thinking' }[state];
  $('notch-state').textContent = { idle: 'Calluna', ready: 'Ready', listening: 'Listening', thinking: 'Thinking' }[state];
  $('notch-question').textContent = state === 'thinking' ? 'Turning your goal into safe steps…' : state === 'listening' ? 'Speak your request' : state === 'ready' ? 'Click to ask' : 'Ready when you are';
  probePointer();
}

function showPanel(open) {
  panel.classList.toggle('collapsed', !open);
  sync();
  if (target) avoidTarget();
}

// ---- placement ----------------------------------------------------------
const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const boxOf = (t, pad) => ({ left: t.x - pad, top: t.y - pad, right: t.x + t.w + pad, bottom: t.y + t.h + pad });

// Where a floating element goes when anchored at (x, y), opening toward (dx, dy).
function fit(el, x, y, dx, dy) {
  const width = el.offsetWidth, height = el.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, dx >= 0 ? x : x - width));
  const top = Math.max(8, Math.min(window.innerHeight - height - 8, dy >= 0 ? y : y - height));
  return { left, top, right: left + width, bottom: top + height };
}

function place(el, box) {
  el.style.left = `${box.left}px`;
  el.style.top = `${box.top}px`;
}

function byKnot(el) {
  const r = orb.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const dx = window.innerWidth / 2 > x ? 1 : -1, dy = window.innerHeight / 2 > y ? 1 : -1;
  return fit(el, x + dx * 46, y + dy * 4, dx, dy);
}

// The prompt must never cover the control it asks about: a click on our own
// button inside that rectangle would read as the user's click on the control.
function placePrompt() {
  if (prompt.hidden) return;
  if (!target) { place(prompt, byKnot(prompt)); return; }
  const t = boxOf(target, 14);
  const mx = (t.left + t.right) / 2, my = (t.top + t.bottom) / 2;
  const sx = window.innerWidth / 2 >= mx ? 1 : -1, sy = window.innerHeight / 2 >= my ? 1 : -1;
  const choices = [
    fit(prompt, mx, sy > 0 ? t.bottom : t.top, sx, sy),
    fit(prompt, mx, sy > 0 ? t.top : t.bottom, sx, -sy),
    fit(prompt, sx > 0 ? t.right : t.left, my, sx, sy),
    fit(prompt, sx > 0 ? t.left : t.right, my, -sx, sy),
    byKnot(prompt),
  ];
  place(prompt, choices.find((box) => !overlaps(box, t)) || choices[0]);
}

// The Knot lives in the chosen corner unless that would cover the target.
let homeCorner = 'br';
function setCorner(corner) {
  appEl.dataset.corner = corner;
  for (const button of document.querySelectorAll('#corner-pick button')) button.classList.toggle('on', button.dataset.corner === corner);
}

function avoidTarget() {
  const t = target && boxOf(target, 12);
  const covered = () => [orb, $('update'), panel].some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && overlaps(r, t);
  });
  for (const corner of [homeCorner, ...CORNERS.filter((c) => c !== homeCorner)]) {
    setCorner(corner);
    if (!t || !covered()) return;
  }
  setCorner(homeCorner);
}

// From any corner the Knot's open end points at the screen centre.
function aimKnot() {
  if (!knot) return;
  knot.setRotate(0);
  const seam = knot.getTailAnchor(0), open = knot.getTailAnchor(1);
  const r = orb.getBoundingClientRect();
  const want = Math.atan2(window.innerHeight / 2 - (r.top + r.height / 2), window.innerWidth / 2 - (r.left + r.width / 2));
  knot.setRotate(want - Math.atan2(open.y - seam.y, open.x - seam.x));
}

function relayout() {
  avoidTarget();
  aimKnot();
  if (target) strand?.setTarget(target);
  placePrompt();
  if (!quickAsk.hidden) place(quickAsk, byKnot(quickAsk));
  probePointer();
}

for (const button of document.querySelectorAll('#corner-pick button')) {
  button.addEventListener('click', () => {
    homeCorner = button.dataset.corner;
    try { window.localStorage.setItem('calluna.corner', homeCorner); } catch (_) {}
    relayout();
  });
}
window.addEventListener('resize', relayout);

// ---- the highlighted control --------------------------------------------
api?.on('guide:target', (rect) => {
  if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) return;
  target = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  annotation.style.left = `${rect.x}px`;
  annotation.style.top = `${rect.y}px`;
  annotation.style.width = `${rect.w}px`;
  annotation.style.height = `${rect.h}px`;
  annotationLabel.textContent = rect.label ? `Calluna: ${String(rect.label).slice(0, 80)}` : 'Calluna is looking here';
  annotation.hidden = false;
  closeQuickAsk();
  closeTour();
  panel.classList.add('collapsed');
  sync();
  relayout();
});

api?.on('guide:clear', () => {
  annotation.hidden = true;
  if (!target) return;
  target = null;
  strand?.rewind();
  setCorner(homeCorner);
  aimKnot();
  if ($('feed').children.length) panel.classList.remove('collapsed');
  sync();
  placePrompt();
});

api?.on('agent:state', (event) => { if (event?.event === 'takeover' || event?.event === 'stopped') row('blocked', 'Local agent', event.reason || 'Stopped'); });

// Visual-provider candidates are annotations only; they never become clicks.
api?.on('visual-targets', (payload) => {
  document.querySelectorAll('.visual-candidate').forEach((node) => node.remove());
  if (payload?.status !== 'available' || !Array.isArray(payload.candidates)) return;
  for (const candidate of payload.candidates.slice(0, 12)) {
    const r = candidate.rect; if (!r || ![r.x, r.y, r.w, r.h].every(Number.isFinite)) continue;
    const node = document.createElement('div'); node.className = 'visual-candidate'; node.textContent = `${candidate.label || 'Candidate'} · ${Math.round((candidate.confidence || 0) * 100)}%`;
    Object.assign(node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    document.body.append(node);
  }
});

// ---- the feed and the confirmation gate ----------------------------------
function row(kind, label, message) {
  const item = document.createElement('li');
  item.className = kind;
  if (label) {
    const tag = document.createElement('b');
    tag.textContent = label;
    item.append(tag);
  }
  item.append(document.createTextNode(message));
  $('feed').append(item);
  while ($('feed').children.length > MAX_ROWS) $('feed').firstChild.remove();
  item.scrollIntoView({ block: 'end' });
}

function setPrompt(event) {
  pending = event;
  prompt.hidden = !event;
  if (event) {
    closeQuickAsk();
    closeTour();
    $('prompt-text').textContent = event.message;
    $('prompt-preview').hidden = !event.preview;
    $('prompt-preview').textContent = event.preview || '';
    $('approve').hidden = event.data.awaiting === 'click';
    $('approve').textContent = event.data.awaiting === 'click_or_approval' ? 'Do it for me' : 'Approve';
    placePrompt();
  }
  sync();
}

function setBusy(taskId) {
  activeTask = taskId;
  $('stop').hidden = !taskId;
  $('send').hidden = Boolean(taskId);
}

function onTaskEvent(event) {
  row(event.event, `${LABELS[event.event] || event.event} · ${event.mode}`, event.message);
  if (event.data.controls) row('finding', 'Controls', event.data.controls.map((c) => c.name).join(', '));
  setBusy(event.event === 'blocked' || event.event === 'completed' ? null : event.taskId);
  setPrompt(event.event === 'confirmation' ? event : null);
  if (event.event === 'accepted') showPanel(true);
}

function answer(approve) {
  if (!pending) return;
  api.confirm(pending.taskId, pending.data.confirmationId, approve);
  setPrompt(null);
}

$('approve').addEventListener('click', () => answer(true));
$('decline').addEventListener('click', () => {
  // A click-only prompt has nothing to decline, so Cancel stops the task.
  if (pending?.data.awaiting === 'click') { api.cancel(pending.taskId); setPrompt(null); } else answer(false);
});
$('stop').addEventListener('click', () => { if (activeTask) api.cancel(activeTask); });
$('takeover').addEventListener('click', () => api?.localAgent?.takeover('mouse'));
$('codex-auth')?.addEventListener('click', async () => {
  const button = $('codex-auth');
  button.disabled = true;
  showPanel(true);
  try {
    const current = await api?.localAgent?.codexStatus?.();
    const result = current?.status === 'signed_in' ? await api.localAgent.codexSignOut() : await api?.localAgent?.codexSignIn?.();
    button.textContent = result?.status === 'signed_in' ? 'Sign out of Codex' : 'Sign in with Codex';
    if (result?.status === 'signed_in') row('completed', 'Codex sign-in', 'Connected. Codex is the reasoning brain; Calluna executes validated actions.');
    else if (result?.reason) row('blocked', 'Codex sign-in', `Could not start Codex sign-in (${result.reason}).`);
    else row('blocked', 'Codex sign-in', 'Codex is unavailable on this build.');
  } catch (_) {
    row('blocked', 'Codex sign-in', 'Could not start Codex sign-in.');
  } finally { button.disabled = false; }
});

// ---- asking --------------------------------------------------------------
async function ask(input) {
  const text = input.value.trim();
  if (!text || activeTask || planning) return;

  // Land the user's request immediately; planning must never make the UI feel stuck.
  input.value = '';
  row('asked', '', text);
  planning = true;
  sync();
  showPanel(true);
  row('plan', 'Thinking', 'Turning that into safe steps…');

  const reply = await api.submit(text);
  planning = false;
  if (!reply.ok) {
    row('blocked', reply.escalated ? 'Needs planning' : 'Blocked', reply.message);
    input.value = text;
    sync();
    showPanel(true);
    return;
  }
  sync();
}
$('ask').addEventListener('submit', (event) => { event.preventDefault(); return ask($('text')); });

function openQuickAsk() {
  if (pending) return;
  if (activeTask) { showPanel(true); return; }
  quickAsk.hidden = false;
  place(quickAsk, byKnot(quickAsk));
  setInteractive(true);
  sync();
  quickInput.focus();
}
function closeQuickAsk() {
  if (quickAsk.hidden) return;
  quickAsk.hidden = true;
  quickInput.blur();
  sync();
}
quickAsk.addEventListener('submit', (event) => {
  event.preventDefault();
  const done = ask(quickInput);
  closeQuickAsk();
  return done;
});
$('quick-more').addEventListener('click', () => { closeQuickAsk(); showPanel(true); });
api?.on('quick:open', openQuickAsk);

// One click opens the quick ask or closes what is open. The second click of a
// double-click is ignored, so it cannot undo the first.
let lastKnotClick = -Infinity;
orb.addEventListener('click', (event) => {
  const at = event.timeStamp || Date.now();
  const repeated = event.detail > 1 || at - lastKnotClick < 400;
  lastKnotClick = at;
  if (repeated) return;
  if (!quickAsk.hidden) closeQuickAsk();
  else if (!panel.classList.contains('collapsed')) showPanel(false);
  else if (pending) showPanel(true);
  else openQuickAsk();
});

// ---- voice ----------------------------------------------------------------
function tickClock(startedAt) {
  const elapsed = Math.floor((Date.now() - startedAt) / 1000);
  $('capture-clock').textContent = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
}

function renderVoice(voice) {
  if (!voice) return;
  const was = listening;
  listening = voice.status === 'starting' || voice.status === 'listening';
  $('mic').disabled = !voice.available;
  $('mic').title = voice.available ? (listening ? 'Stop mic' : 'Speak a command') : voice.message;
  $('mic').setAttribute('aria-label', listening ? 'Stop mic' : 'Speak a command');
  $('mic').setAttribute('aria-pressed', String(listening));
  $('voice-status').hidden = !voice.available || !voice.message;
  $('voice-status').textContent = voice.message;
  $('capture-chip').hidden = !listening;
  $('status').textContent = voice.available && voice.message ? voice.message : workerText;
  if (listening && !was) {
    const startedAt = Date.now();
    tickClock(startedAt);
    listenTimer = setInterval(() => tickClock(startedAt), 1000);
  } else if (!listening && was) clearInterval(listenTimer);
  // What was heard, or why nothing ran, stays readable after the Knot settles.
  if (was && !listening && voice.message) showPanel(true); else sync();
}
// Events may arrive before this reply, so the reply to listen is not rendered.
$('mic').addEventListener('click', () => { if (listening) api.voice.cancel(); else api.voice.listen(); });

// ---- mode, updates, window -------------------------------------------------
function renderMode(mode) {
  if (!mode) return;
  for (const button of document.querySelectorAll('#mode button')) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
}
for (const button of document.querySelectorAll('#mode button')) {
  button.addEventListener('click', () => api?.setMode(button.dataset.mode).then(renderMode));
}
$('brain-provider')?.addEventListener('change', async (event) => {
  const selected = await api?.localAgent?.selectProvider?.(event.target.value);
  if (selected) row('finding', 'Brain', selected === 'codex' ? 'Codex selected; Calluna remains the executor.' : 'OpenAI-compatible fallback selected.');
});

function renderState(state) {
  if (!state) return;
  workerText = state.sidecar && state.sidecar.available ? 'Windows worker ready' : 'Local worker unavailable';
  $('status').textContent = workerText;
}

// Startup checks stay quiet unless there is something to act on.
function renderUpdate(update) {
  if (!update) return;
  const { phase, version } = update;
  const actionable = ['available', 'downloading', 'downloaded', 'installing'].includes(phase) || (phase === 'error' && version);
  $('update').hidden = update.dismissed || !(actionable || update.manual);
  const text = {
    idle: `Calluna ${update.currentVersion}`,
    checking: 'Checking for updates…',
    'up-to-date': `Calluna ${update.currentVersion} is up to date.`,
    available: `Version ${version} is available.`,
    downloading: `Downloading ${version}… ${update.percent}%`,
    downloaded: `Version ${version} is ready. It installs only when you restart to update.`,
    installing: `Restarting to install ${version}…`,
    error: version ? `Version ${version}.` : '',
  }[phase] ?? '';
  $('update-text').textContent = [text, update.message].filter(Boolean).join(' ');
  $('update-check').hidden = !update.canCheck;
  $('update-download').hidden = !update.canDownload;
  $('update-restart').hidden = !update.canRestart;
  $('update-later').textContent = update.canRestart ? 'Restart later' : 'Later';
  if (target) avoidTarget();
  probePointer();
}
$('updates').addEventListener('click', () => api?.update.check().then(renderUpdate));
$('visual-context').addEventListener('click', async () => {
  if (planning || activeTask || typeof api?.requestVisualContext !== 'function') return;
  planning = true;
  showPanel(true);
  sync();
  row('plan', 'Thinking', 'Reading the current screen with Calluna context…');
  try {
    const result = await api.requestVisualContext({ purpose: 'Help me understand the current screen' });
    if (typeof api.requestVisualTargets === 'function') {
      const targets = await api.requestVisualTargets({ purpose: 'Suggest unlabeled controls for screen guidance' });
      window.dispatchEvent(new CustomEvent('calluna-visual-targets', { detail: targets }));
      document.querySelectorAll('.visual-candidate').forEach((node) => node.remove());
      if (targets?.status === 'available') for (const candidate of (targets.candidates || []).slice(0, 12)) {
        const r = candidate.rect; if (!r) continue; const node = document.createElement('div'); node.className = 'visual-candidate'; node.textContent = `${candidate.label} · ${Math.round(candidate.confidence * 100)}%`; Object.assign(node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` }); document.body.append(node);
      }
    }
    if (result?.status === 'available') row('finding', 'Screen context', result.result?.summary || 'Hermes returned visual context.');
    else if (result?.status === 'escalated') row('blocked', 'Needs visual guidance', 'Hermes vision is unavailable right now; no action was taken.');
    else row('blocked', 'Needs visual guidance', 'Visual understanding is not configured; no action was taken.');
  } catch (_) { row('blocked', 'Needs visual guidance', 'Visual understanding failed safely; no action was taken.'); }
  planning = false;
  sync();
});
for (const action of ['check', 'download', 'restart', 'later']) {
  $(`update-${action}`).addEventListener('click', () => api.update[action]().then(renderUpdate));
}
$('hide').addEventListener('click', () => api?.setVisible(false));

// ---- tutorial --------------------------------------------------------------
const TOUR = [
  ['This is the Knot', 'Click it and type what you want done, then press Enter. Hover over it for the mic, the assistance level, updates and the corner it lives in.'],
  ['Teach, Hint, Auto', 'The level you pick is the most Calluna may do on its own. Teach shows you the control and asks. Auto only replays a routine that was verified before, and consequential actions still ask.'],
  ['You stay in charge', 'The thread points at the control in question. Nothing that needs your approval runs until you give it here or click the control yourself. Voice cannot approve. Ctrl+Shift+Space brings the Knot back.'],
];
let tourStep = 0;
function renderTour() {
  $('tour-step').textContent = `Step ${tourStep + 1} of ${TOUR.length}`;
  $('tour-title').textContent = TOUR[tourStep][0];
  $('tour-body').textContent = TOUR[tourStep][1];
  $('tour-next').textContent = tourStep === TOUR.length - 1 ? 'Done' : 'Next';
}
function closeTour() {
  if ($('tour').hidden) return;
  $('tour').hidden = true;
  probePointer();
}
$('help').addEventListener('click', () => {
  if (pending) return;
  tourStep = 0;
  renderTour();
  $('tour').hidden = false;
});
$('tour-next').addEventListener('click', () => {
  if (tourStep === TOUR.length - 1) { closeTour(); return; }
  tourStep += 1;
  renderTour();
});
$('tour-skip').addEventListener('click', closeTour);

// Escape only closes surfaces. It never answers a confirmation.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!$('tour').hidden) closeTour();
  else if (!quickAsk.hidden) closeQuickAsk();
  else showPanel(false);
});

// ---- boot ------------------------------------------------------------------
try {
  const saved = window.localStorage.getItem('calluna.corner');
  if (CORNERS.includes(saved)) homeCorner = saved;
} catch (_) {}
relayout();
sync();

api?.update.getState().then(renderUpdate).catch(() => {});
api?.on('update:state', renderUpdate);
api?.getState().then(renderState).catch(() => { $('status').textContent = 'Local worker unavailable'; });
api?.on('overlay:state', (state) => {
  // Main resets click-through when it hides the window, so ask again.
  interactive = null;
  renderState(state);
  probePointer();
});
api?.on('task:event', onTaskEvent);
api?.getBackendInfo().then((info) => renderMode(info.mode)).catch(() => {});
api?.voice.getState().then(renderVoice).catch(() => {});
api?.on('voice:state', renderVoice);
