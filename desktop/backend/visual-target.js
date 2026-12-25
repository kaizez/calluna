'use strict';

// A provider may suggest screen targets, but this module never clicks. All
// candidates remain advisory until the normal confirmation + verification gate.
const { redactText } = require('./redact');

const MAX_CANDIDATES = 12;
function rectOf(value) {
  const r = value?.rect;
  if (!r || !['x', 'y', 'w', 'h'].every((k) => Number.isFinite(r[k]))) return null;
  if (r.w <= 0 || r.h <= 0 || r.w > 4096 || r.h > 4096) return null;
  return { x: Math.trunc(r.x), y: Math.trunc(r.y), w: Math.trunc(r.w), h: Math.trunc(r.h) };
}
function normalizeCandidates(result) {
  const source = Array.isArray(result) ? result : result?.candidates;
  if (!Array.isArray(source)) return [];
  return source.slice(0, MAX_CANDIDATES).map((item, index) => ({
    id: redactText(item?.id || `visual-${index + 1}`, 48),
    label: redactText(item?.label || item?.name || 'Unlabeled control', 80),
    rect: rectOf(item),
    confidence: Math.max(0, Math.min(1, Number(item?.confidence) || 0)),
  })).filter((item) => item.rect && item.confidence > 0);
}
function createVisualTargetProvider({ visualContext, provider = null } = {}) {
  return {
    configured: Boolean(provider || visualContext?.configured),
    async find({ image = '', purpose = '', displayId = '' } = {}) {
      if (!provider && !visualContext?.configured) return { status: 'vision-unavailable', candidates: [] };
      try {
        const result = provider ? await provider({ image, purpose, displayId }) : await visualContext.request({ image, purpose, displayId });
        if (result?.status !== 'available') return { status: 'vision-unavailable', reason: result?.reason || 'provider_unavailable', candidates: [] };
        return { status: 'available', candidates: normalizeCandidates(result.result || result) };
      } catch (_) { return { status: 'vision-unavailable', reason: 'provider_error', candidates: [] }; }
    },
  };
}
module.exports = { MAX_CANDIDATES, rectOf, normalizeCandidates, createVisualTargetProvider };
