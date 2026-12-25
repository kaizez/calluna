'use strict';

const { redactText } = require('./redact');
const MAX_CONTROLS = 80;
const MAX_RESULT_TEXT = 1200;
const MAX_THUMBNAIL_BYTES = 1_500_000;
function redactContextPacket({ foreground = {}, controls = [] } = {}) {
  const cleanControl = (control) => ({ name: redactText(control?.name || ''), type: redactText(control?.type || ''), automationId: redactText(control?.automationId || ''), state: redactText(control?.state || ''), rect: control?.rect && ['x', 'y', 'w', 'h'].every((key) => Number.isFinite(control.rect[key])) ? { x: control.rect.x, y: control.rect.y, w: control.rect.w, h: control.rect.h } : null });
  return { foreground: { title: redactText(foreground.title || ''), process: redactText(foreground.process || '') }, controls: Array.isArray(controls) ? controls.slice(0, MAX_CONTROLS).map(cleanControl) : [] };
}
function safeThumbnail(value) {
  const dataUrl = typeof value === 'string' ? value : value?.dataUrl;
  if (!dataUrl?.startsWith('data:image/') || Buffer.byteLength(dataUrl, 'utf8') > MAX_THUMBNAIL_BYTES) return null;
  return dataUrl;
}
function createVisualContext({ worker, visionUrl = '', provider = null, capture = null, fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const ring = { before: null, after: null };
  async function currentPacket() { if (!worker?.request) return redactContextPacket(); const foreground = await worker.request('fg').catch(() => ({})); const listed = await worker.request('uia.list').catch(() => ({})); return redactContextPacket({ foreground, controls: listed.elements || listed.controls || [] }); }
  async function captureMemory(label) {
    let thumbnail = null;
    if (typeof capture === 'function') { try { thumbnail = safeThumbnail(await capture()); } catch (_) {} }
    const evidence = { label, packet: await currentPacket(), thumbnail: thumbnail ? { present: true, dataUrl: thumbnail } : { present: false }, at: Date.now() };
    ring[label] = evidence; return JSON.parse(JSON.stringify(evidence));
  }
  async function request({ image = '', purpose = '', displayId = '' } = {}) {
    const packet = await currentPacket();
    const base = { packet, displayId: String(displayId).slice(0, 64), screenshot: Boolean(image) };
    if (provider) { try { const result = await provider({ image: safeThumbnail(image), purpose: redactText(purpose, 160), context: packet }); return { status: 'available', ...base, result: result || {} }; } catch (_) { return { status: 'unavailable', reason: 'vision_provider_failed', ...base }; } }
    if (!visionUrl) return { status: 'unavailable', reason: 'vision_not_configured', ...base };
    if (typeof fetchImpl !== 'function') return { status: 'unavailable', reason: 'vision_transport_unavailable', ...base };
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(visionUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ purpose: redactText(purpose, 160), context: packet, image: safeThumbnail(image) }) });
      if (!response.ok) throw new Error(`vision endpoint returned ${response.status}`);
      const result = await response.json();
      return { status: 'available', ...base, result: JSON.parse(JSON.stringify(result, (_key, value) => typeof value === 'string' ? redactText(value, MAX_RESULT_TEXT) : value)) };
    } catch (_) { return { status: 'unavailable', reason: 'vision_unavailable', ...base }; } finally { clearTimeout(timer); }
  }
  return { request, currentPacket, captureBefore: () => captureMemory('before'), captureAfter: () => captureMemory('after'), evidence: () => JSON.parse(JSON.stringify(ring)), configured: Boolean(visionUrl || provider), providerAvailable: Boolean(visionUrl || provider) };
}
module.exports = { MAX_CONTROLS, MAX_THUMBNAIL_BYTES, redactContextPacket, createVisualContext };
