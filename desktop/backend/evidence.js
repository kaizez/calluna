'use strict';

const { redactContextPacket } = require('./visual-context');
const MAX_BYTES = 1_500_000;
const clone = (value) => value == null ? null : JSON.parse(JSON.stringify(value));

function createEvidenceCapture({ capture = null, worker = null, now = Date.now } = {}) {
  let before = null; let after = null;
  async function uia() {
    if (!worker?.request) return null;
    const [foreground, listed] = await Promise.all([
      worker.request('fg').catch(() => ({})), worker.request('uia.list').catch(() => ({})),
    ]);
    return redactContextPacket({ foreground, controls: listed.elements || listed.controls || [] });
  }
  async function take(label = 'snapshot') {
    const packet = await uia();
    let thumbnail = null;
    if (typeof capture === 'function') {
      try {
        const value = await capture();
        if (typeof value === 'string' && value.startsWith('data:image/') && Buffer.byteLength(value) <= MAX_BYTES) thumbnail = value;
        else if (value?.dataUrl && Buffer.byteLength(value.dataUrl) <= MAX_BYTES) thumbnail = value.dataUrl;
      } catch (_) {}
    }
    const evidence = { label, at: now(), uia: packet, thumbnail: thumbnail ? { present: true, dataUrl: thumbnail } : { present: false } };
    if (label === 'before') before = evidence; else after = evidence;
    return clone(evidence);
  }
  function result(status, reason = '') {
    const hasVisual = Boolean(before?.thumbnail.present && after?.thumbnail.present);
    const hasUia = Boolean(before?.uia || after?.uia);
    const verified = status === 'verified';
    return { status, reason: reason || (verified ? 'changed' : 'not_verified'), verified, visual: hasVisual, uia: hasUia, before: clone(before), after: clone(after) };
  }
  return { take, before: () => clone(before), after: () => clone(after), result, reset: () => { before = null; after = null; } };
}
function verificationBoundary({ evidence, changed = false, visionAvailable = true } = {}) {
  if (!visionAvailable) return { status: 'vision-unavailable', verified: false, reason: 'vision_unavailable' };
  if (!evidence) return { status: 'blocked', verified: false, reason: 'evidence_missing' };
  if (!changed) return { status: 'blocked', verified: false, reason: 'no_observable_change' };
  return { status: 'verified', verified: true, reason: 'before_after_changed' };
}
module.exports = { createEvidenceCapture, verificationBoundary, MAX_BYTES };
