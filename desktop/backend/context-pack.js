'use strict';

// Bounded, redacted Hermes context is an optional hint, never an action authority.
const fs = require('node:fs');
const path = require('node:path');
const { redactText } = require('./redact');

const MAX_BYTES = 48 * 1024;
const MAX_ITEMS = 32;
const MAX_TEXT = 600;
const SECTIONS = ['tools', 'infra', 'memory', 'preferences'];
const SECRET = /(key|token|secret|password|credential|cookie|authorization|private)/i;

function clean(value, depth = 0) {
  if (depth > 3) return '[bounded]';
  if (typeof value === 'string') return redactText(value, MAX_TEXT);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((item) => clean(item, depth + 1));
  if (!value || typeof value !== 'object') return undefined;
  const out = {};
  for (const [key, item] of Object.entries(value).slice(0, MAX_ITEMS)) {
    if (SECRET.test(key)) continue;
    const safe = clean(item, depth + 1);
    if (safe !== undefined) out[redactText(key, 80)] = safe;
  }
  return out;
}
function safePack(input) {
  const source = input && typeof input === 'object' ? input : {};
  const out = { version: 1, status: source.status === 'available' ? 'available' : 'stale', updatedAt: Number.isFinite(source.updatedAt) ? source.updatedAt : null };
  for (const section of SECTIONS) out[section] = clean(source[section] ?? (section === 'tools' ? [] : {}));
  const encoded = JSON.stringify(out);
  if (Buffer.byteLength(encoded, 'utf8') > MAX_BYTES) return { version: 1, status: 'stale', updatedAt: null, tools: [], infra: {}, memory: {}, preferences: {}, reason: 'pack_too_large' };
  return out;
}
function createContextPack({ file = null, now = Date.now } = {}) {
  let current = { version: 1, status: 'unavailable', updatedAt: null, tools: [], infra: {}, memory: {}, preferences: {} };
  function read() {
    if (!file) return current;
    try { current = safePack(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (_) { current = { ...current, status: 'stale', reason: 'unavailable' }; }
    return JSON.parse(JSON.stringify(current));
  }
  function sync(pack) {
    const next = safePack({ ...pack, status: pack?.status === 'available' ? 'available' : 'stale', updatedAt: now() });
    current = next;
    if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(next), { mode: 0o600 }); }
    return JSON.parse(JSON.stringify(next));
  }
  return { read, sync, snapshot: () => JSON.parse(JSON.stringify(current)), safePack };
}
module.exports = { MAX_BYTES, MAX_ITEMS, safePack, createContextPack };