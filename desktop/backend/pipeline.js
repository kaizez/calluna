'use strict';

// The one entry point for every input lane. Typed overlay input, the loopback
// API, and voice providers all call submit().
const { ProtocolError, SOURCES, MAX_STEPS, validateStep, correlationId } = require('./protocol');
const { classify, planCommonGoal } = require('./planner');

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

function createPipeline(tasks, { planner = null, context = () => ({}) } = {}) {
  function submit(input) {
    const request = normalizeRequest(input);
    if (request.escalation) return { status: 'escalated', correlationId: request.correlationId, ...request.escalation };
    return tasks.submit(request);
  }

  // Goal requests take the slow path only when Hermes planning is enabled.
  // The returned plan still goes through validateStep and the same task engine.
  async function submitText(input) {
    const source = input?.source ?? 'typed';
    const id = correlationId(input?.correlationId ?? input?.correlation_id);
    const text = input?.text;
    const request = normalizeRequest({ source, correlationId: id, text });
    if (!request.escalation) return tasks.submit(request);
    const shortcut = planCommonGoal(text);
    if (shortcut) {
      try {
        const validated = shortcut.map(validateStep);
        return tasks.submit({ source, correlationId: id, steps: validated });
      } catch (_) {
        // Fall through to Hermes rather than weakening validation.
      }
    }
    if (!planner?.enabled) return { status: 'escalated', correlationId: id, ...request.escalation };
    try {
      const steps = await planner.plan(text, context());
      const validated = steps.map(validateStep);
      if (!validated.length || validated.length > MAX_STEPS) throw new ProtocolError('invalid_plan', 'Hermes returned an unusable plan');
      return tasks.submit({ source, correlationId: id, steps: validated });
    } catch (error) {
      return { status: 'escalated', correlationId: id, code: 'planner_unavailable', message: 'I could not safely turn that goal into verified steps, so nothing was done.' };
    }
  }

  return { submit, submitText, planner };
}

module.exports = { normalizeRequest, createPipeline };
