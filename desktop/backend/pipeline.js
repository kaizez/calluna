'use strict';

// The one entry point for every input lane. Typed overlay input, the loopback
// API, and voice providers all call submit().
const { ProtocolError, SOURCES, MAX_STEPS, validateStep, correlationId } = require('./protocol');
const { classify } = require('./planner');

function normalizeRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProtocolError('invalid_request', 'request must be an object');
  const source = input.source ?? 'typed';
  if (!SOURCES.includes(source)) throw new ProtocolError('invalid_source', 'unsupported source');
  const id = correlationId(input.correlationId ?? input.correlation_id);
  let steps;
  if (typeof input.text === 'string') {
    const planned = classify(input.text);
    // The request text is deliberately not echoed back.
    if (planned.kind === 'escalation') return { source, correlationId: id, escalation: { code: planned.code, message: planned.message } };
    steps = planned.steps;
  }
  else if (Array.isArray(input.steps)) steps = input.steps;
  else if (input.capability) steps = [{ capability: input.capability, arguments: input.arguments }];
  else throw new ProtocolError('invalid_request', 'provide text, capability or steps');
  if (!steps.length || steps.length > MAX_STEPS) throw new ProtocolError('too_many_steps', `1-${MAX_STEPS} steps required`);
  return { source, correlationId: id, steps: steps.map(validateStep) };
}

function createPipeline(tasks) {
  return {
    // An escalated request creates no task and runs nothing.
    submit(input) {
      const request = normalizeRequest(input);
      if (request.escalation) return { status: 'escalated', correlationId: request.correlationId, ...request.escalation };
      return tasks.submit(request);
    },
  };
}

module.exports = { normalizeRequest, createPipeline };
