'use strict';

// The one entry point for every input lane. Typed overlay input, the loopback
// API, and later voice providers all call submit().
const { ProtocolError, SOURCES, MAX_STEPS, validateStep, correlationId } = require('./protocol');
const { plan } = require('./planner');

function normalizeRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProtocolError('invalid_request', 'request must be an object');
  const source = input.source ?? 'typed';
  if (!SOURCES.includes(source)) throw new ProtocolError('invalid_source', 'unsupported source');
  let steps;
  if (typeof input.text === 'string') steps = plan(input.text);
  else if (Array.isArray(input.steps)) steps = input.steps;
  else if (input.capability) steps = [{ capability: input.capability, arguments: input.arguments }];
  else throw new ProtocolError('invalid_request', 'provide text, capability or steps');
  if (!steps.length || steps.length > MAX_STEPS) throw new ProtocolError('too_many_steps', `1-${MAX_STEPS} steps required`);
  return { source, correlationId: correlationId(input.correlationId ?? input.correlation_id), steps: steps.map(validateStep) };
}

function createPipeline(tasks) {
  return { submit: (input) => tasks.submit(normalizeRequest(input)) };
}

module.exports = { normalizeRequest, createPipeline };
