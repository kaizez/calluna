'use strict';

const crypto = require('node:crypto');
const { redactText } = require('./redact');

const PROTOCOL_VERSION = 1;
// semantic_click is accepted as an alias so the capability names of the earlier
// Companion protocol keep working.
const CAPABILITIES = Object.freeze(['open_app', 'focus_window', 'close_window', 'navigate_url', 'discover', 'click', 'semantic_click', 'type_text', 'drag', 'scroll', 'shortcut']);
const EVENT_TYPES = Object.freeze(['accepted', 'plan', 'confirmation', 'action', 'finding', 'verification', 'blocked', 'completed']);
const TERMINAL_EVENTS = new Set(['blocked', 'completed']);
const MODES = Object.freeze(['Teach', 'Hint', 'Auto']);
const SOURCES = Object.freeze(['typed', 'api', 'local_agent', 'local_whisper', 'gpt_voice', 'windows_speech']);
const CORRELATION_ID = /^[A-Za-z0-9_.:-]{1,96}$/;
const MAX_STEPS = 5;
const MAX_NAME = 120;
const MAX_TYPED = 2000;

class ProtocolError extends Error {
  constructor(code, message) { super(message); this.name = 'ProtocolError'; this.code = code; }
}

function cleanName(value, field) {
  if (typeof value !== 'string') throw new ProtocolError('invalid_arguments', `${field} must be a string`);
  const text = value.trim();
  if (!text || text.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(text)) throw new ProtocolError('invalid_arguments', `${field} is empty, too long or has control characters`);
  return text;
}

// App names are matched against Start menu entries, never treated as commands.
function cleanApp(value) {
  const name = cleanName(value, 'app');
  if (/[\\/:*?"<>|]/.test(name)) throw new ProtocolError('invalid_arguments', 'app must be a name, not a path or command');
  return name;
}

function cleanUrl(value) {
  if (typeof value !== 'string') throw new ProtocolError('invalid_arguments', 'url must be a string');
  let text = value.trim();
  if (!text || text.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(text)) throw new ProtocolError('invalid_arguments', 'url is empty, too long or has spaces');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) throw new ProtocolError('invalid_arguments', 'only http and https URLs are allowed');
    text = `https://${text}`;
  }
  let url;
  try { url = new URL(text); } catch (_) { throw new ProtocolError('invalid_arguments', 'invalid URL'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ProtocolError('invalid_arguments', 'only http and https URLs are allowed');
  if (url.username || url.password) throw new ProtocolError('invalid_arguments', 'URLs with embedded credentials are not allowed');
  return url.href;
}

// Returns only known fields; anything else the caller sent is dropped.
function validateStep(step) {
  if (!step || typeof step !== 'object') throw new ProtocolError('invalid_request', 'step must be an object');
  const capability = step.capability === 'semantic_click' ? 'click' : step.capability;
  if (!CAPABILITIES.includes(capability)) throw new ProtocolError('unsupported_capability', 'unsupported capability');
  const args = step.arguments ?? {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new ProtocolError('invalid_arguments', 'arguments must be an object');
  const out = {};
  if (capability === 'open_app' || capability === 'focus_window' || capability === 'close_window') out.app = cleanApp(args.app ?? args.name);
  if (capability === 'navigate_url') out.url = cleanUrl(args.url);
  if (capability === 'click') out.target = cleanName(args.target ?? args.name, 'target');
  if (capability === 'type_text') {
    // No newlines or control characters: typing must never press Enter.
    if (typeof args.text !== 'string' || !args.text || args.text.length > MAX_TYPED || /[\u0000-\u001f\u007f\u2028\u2029]/.test(args.text)) {
      throw new ProtocolError('invalid_arguments', 'text must be a single line of 1-2000 characters');
    }
    out.text = args.text;
    if (args.target != null) out.target = cleanName(args.target, 'target');
  }
  if (['click', 'type_text', 'discover'].includes(capability) && args.app != null) out.app = cleanApp(args.app);
  if (capability === 'click' && args.expect != null) out.expect = cleanName(args.expect, 'expect');
  if (capability === 'drag') { out.target = cleanName(args.target ?? args.name, 'target'); if (args.app != null) out.app = cleanApp(args.app); }
  if (capability === 'scroll') { const amount = Number(args.amount); if (!Number.isInteger(amount) || amount < -10000 || amount > 10000 || amount === 0) throw new ProtocolError('invalid_arguments', 'scroll amount is out of bounds'); out.amount = amount; if (args.app != null) out.app = cleanApp(args.app); }
  if (capability === 'shortcut') { const keys = cleanName(args.keys, 'keys'); if (!/^(Ctrl|Alt|Shift|Win)(\+(Ctrl|Alt|Shift|Win|[A-Z0-9]))*$/.test(keys)) throw new ProtocolError('invalid_arguments', 'shortcut is not allowlisted'); out.keys = keys; }
  return { capability, arguments: out };
}

function correlationId(value) {
  if (value == null || value === '') return crypto.randomUUID();
  if (typeof value !== 'string' || !CORRELATION_ID.test(value)) throw new ProtocolError('invalid_correlation_id', 'invalid correlation_id');
  return value;
}

// Event data is built from an allowlist, so raw arguments cannot ride along.
const DATA_FIELDS = {
  capability: (v) => (CAPABILITIES.includes(v) ? v : undefined),
  step: Number, steps: Number, count: Number, expiresAt: Number,
  verified: Boolean, replay: Boolean,
  confirmationId: (v) => String(v).slice(0, 64),
  awaiting: (v) => (['approval', 'click_or_approval', 'click'].includes(v) ? v : undefined),
  code: (v) => redactText(v, 48),
  evidence: (v) => redactText(v, 48),
  app: (v) => redactText(v, 80),
  targetName: (v) => redactText(v, 80),
  targetType: (v) => redactText(v, 40),
  host: (v) => redactText(v, 120),
  controls: (v) => (Array.isArray(v) ? v.slice(0, 25).map((c) => ({ name: redactText(c.name, 60), type: redactText(c.type, 30) })) : undefined),
};

function publicData(data = {}) {
  const out = {};
  for (const [key, clean] of Object.entries(DATA_FIELDS)) {
    if (data[key] === undefined || data[key] === null) continue;
    const value = clean(data[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function createEvent({ taskId, correlationId: cid, sequence, event, message, mode = 'Teach', data, now = Date.now() }) {
  if (!EVENT_TYPES.includes(event)) throw new ProtocolError('invalid_event', 'unsupported event');
  if (!MODES.includes(mode)) throw new ProtocolError('invalid_mode', 'unsupported mode');
  return Object.freeze({
    version: PROTOCOL_VERSION, taskId, correlationId: cid, sequence, event, mode,
    message: redactText(message), timestamp: new Date(now).toISOString(), data: Object.freeze(publicData(data)),
  });
}

module.exports = {
  PROTOCOL_VERSION, CAPABILITIES, EVENT_TYPES, TERMINAL_EVENTS, MODES, SOURCES, MAX_STEPS, MAX_TYPED,
  ProtocolError, validateStep, cleanUrl, correlationId, publicData, createEvent,
};
