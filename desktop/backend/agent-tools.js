'use strict';
const { ProtocolError, validateStep } = require('./protocol');
const TOOLS = Object.freeze([
  ['click_coordinate_candidate', 'Advisory coordinate candidate; never executes pixels', { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, label: { type: 'string' }, confidence: { type: 'number' } }, required: ['x', 'y'] }],
  ['uia_press', 'Press a named UI Automation control', { type: 'object', properties: { target: { type: 'string' }, app: { type: 'string' } }, required: ['target'] }],
  ['uia_type', 'Type into a validated UI Automation field', { type: 'object', properties: { text: { type: 'string' }, target: { type: 'string' }, app: { type: 'string' } }, required: ['text'] }],
  ['drag', 'Drag a validated UI Automation element; unavailable unless worker supports it', { type: 'object', properties: { target: { type: 'string' }, app: { type: 'string' } }, required: ['target'] }],
  ['scroll', 'Scroll a validated local window; unavailable unless worker supports it', { type: 'object', properties: { amount: { type: 'integer' }, app: { type: 'string' } }, required: ['amount'] }],
  ['shortcut', 'Send an allowlisted shortcut through the local worker', { type: 'object', properties: { keys: { type: 'string' } }, required: ['keys'] }],
  ['open_app', 'Open an app through the local worker', { type: 'object', properties: { app: { type: 'string' } }, required: ['app'] }],
  ['focus_window', 'Focus a local window', { type: 'object', properties: { app: { type: 'string' } }, required: ['app'] }],
  ['navigate_url', 'Open an HTTP(S) URL', { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }],
  ['annotate', 'Show a bounded annotation only', { type: 'object', properties: { label: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }, required: ['label'] }],
  ['stop', 'Stop and yield control to the user', { type: 'object', properties: {} }],
]);
function toolSchemas() { return TOOLS.map(([name, description, parameters]) => ({ type: 'function', function: { name, description, parameters } })); }
function parseArguments(value) { try { return typeof value === 'string' ? JSON.parse(value) : (value || {}); } catch (_) { throw new ProtocolError('invalid_tool_call', 'tool arguments are not valid JSON'); } }
function validateToolCall(call) {
  const name = String(call?.function?.name || call?.name || '');
  const found = TOOLS.find((item) => item[0] === name);
  if (!found) throw new ProtocolError('unsupported_tool', 'unsupported local agent tool');
  const args = parseArguments(call?.function?.arguments ?? call?.arguments);
  if (name === 'click_coordinate_candidate') {
    if (![args.x, args.y].every((n) => Number.isFinite(Number(n))) || Number(args.x) < 0 || Number(args.y) < 0) throw new ProtocolError('invalid_tool_call', 'coordinate candidate is invalid');
    return { name, arguments: { x: Number(args.x), y: Number(args.y), label: String(args.label || '').slice(0, 80), confidence: Math.max(0, Math.min(1, Number(args.confidence) || 0)) }, advisory: true, confirmationRequired: true };
  }
  if (name === 'drag' || name === 'scroll' || name === 'shortcut') return { name, step: validateStep({ capability: name, arguments: args }), confirmationRequired: true };
  if (name === 'uia_press') return { name, step: validateStep({ capability: 'click', arguments: args }), confirmationRequired: true };
  if (name === 'uia_type') return { name, step: validateStep({ capability: 'type_text', arguments: args }), confirmationRequired: true };
  if (name === 'open_app' || name === 'focus_window' || name === 'navigate_url') return { name, step: validateStep({ capability: name, arguments: args }), confirmationRequired: name !== 'focus_window' };
  if (name === 'annotate') return { name, arguments: { label: String(args.label).slice(0, 80), x: Number(args.x) || 0, y: Number(args.y) || 0, w: Math.max(0, Number(args.w) || 0), h: Math.max(0, Number(args.h) || 0) }, confirmationRequired: false };
  if (name === 'stop') return { name, arguments: {}, stop: true };
  throw new ProtocolError('unsupported_tool', `${name} is not available in this worker build`);
}
module.exports = { TOOLS, toolSchemas, validateToolCall };