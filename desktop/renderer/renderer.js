'use strict';

// Draws only the public event fields. Everything is set with textContent.
const $ = (id) => document.getElementById(id);
const LABELS = { accepted: 'Accepted', plan: 'Plan', confirmation: 'Your turn', action: 'Action', finding: 'Finding', verification: 'Check', blocked: 'Blocked', completed: 'Completed' };
const MAX_ROWS = 60;
let activeTask = null;
let pending = null;

function row(kind, label, message) {
  const item = document.createElement('li');
  item.className = kind;
  const tag = document.createElement('b');
  tag.textContent = label;
  item.append(tag, document.createTextNode(message));
  $('feed').append(item);
  while ($('feed').children.length > MAX_ROWS) $('feed').firstChild.remove();
  item.scrollIntoView({ block: 'end' });
}

function setPrompt(event) {
  pending = event;
  $('prompt').hidden = !event;
  if (!event) return;
  $('prompt-text').textContent = event.message;
  $('prompt-preview').hidden = !event.preview;
  $('prompt-preview').textContent = event.preview || '';
  $('approve').hidden = event.data.awaiting === 'click';
  $('approve').textContent = event.data.awaiting === 'click_or_approval' ? 'Do it for me' : 'Approve';
}

function setBusy(taskId) {
  activeTask = taskId;
  $('stop').hidden = !taskId;
  $('send').hidden = Boolean(taskId);
}

let listening = false;
function renderVoice(voice) {
  if (!voice) return;
  listening = voice.status === 'starting' || voice.status === 'listening';
  $('mic').disabled = !voice.available;
  $('mic').title = voice.available ? 'Speak a command' : voice.message;
  $('mic').textContent = listening ? 'Stop mic' : 'Mic';
  $('mic').setAttribute('aria-pressed', String(listening));
  $('voice-status').hidden = !voice.available || !voice.message;
  $('voice-status').textContent = voice.message;
}

function onTaskEvent(event) {
  row(event.event, `${LABELS[event.event] || event.event} · ${event.mode}`, event.message);
  if (event.data.controls) row('finding', 'Controls', event.data.controls.map((c) => c.name).join(', '));
  setPrompt(event.event === 'confirmation' ? event : null);
  setBusy(event.event === 'blocked' || event.event === 'completed' ? null : event.taskId);
}

function answer(approve) {
  if (!pending) return;
  window.calluna.confirm(pending.taskId, pending.data.confirmationId, approve);
  setPrompt(null);
}

function renderState(state) {
  if (state) $('status').textContent = state.sidecar && state.sidecar.available ? 'Windows worker ready' : 'Local worker unavailable';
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
}

window.calluna?.update.getState().then(renderUpdate).catch(() => {});
window.calluna?.on('update:state', renderUpdate);
$('updates').addEventListener('click', () => window.calluna?.update.check().then(renderUpdate));
for (const action of ['check', 'download', 'restart', 'later']) {
  $(`update-${action}`).addEventListener('click', () => window.calluna.update[action]().then(renderUpdate));
}

window.calluna?.getState().then(renderState).catch(() => { $('status').textContent = 'Local worker unavailable'; });
window.calluna?.on('overlay:state', renderState);
window.calluna?.on('task:event', onTaskEvent);
window.calluna?.getBackendInfo().then((info) => { $('mode').value = info.mode; }).catch(() => {});

$('ask').addEventListener('submit', async (submitEvent) => {
  submitEvent.preventDefault();
  const text = $('text').value.trim();
  if (!text || activeTask) return;
  const reply = await window.calluna.submit(text);
  if (!reply.ok) { row('blocked', reply.escalated ? 'Needs planning' : 'Blocked', reply.message); return; }
  $('text').value = '';
});
// Events may arrive before this reply, so the reply to listen is not rendered.
window.calluna?.voice.getState().then(renderVoice).catch(() => {});
window.calluna?.on('voice:state', renderVoice);
$('mic').addEventListener('click', () => { if (listening) window.calluna.voice.cancel(); else window.calluna.voice.listen(); });
$('approve').addEventListener('click', () => answer(true));
$('decline').addEventListener('click', () => {
  // A click-only prompt has nothing to decline, so Cancel stops the task.
  if (pending?.data.awaiting === 'click') { window.calluna.cancel(pending.taskId); setPrompt(null); } else answer(false);
});
$('stop').addEventListener('click', () => { if (activeTask) window.calluna.cancel(activeTask); });
$('mode').addEventListener('change', () => window.calluna?.setMode($('mode').value));
$('hide').addEventListener('click', () => window.calluna?.setVisible(false));
