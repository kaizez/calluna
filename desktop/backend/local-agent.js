'use strict';

// Local OpenSky-inspired see -> think -> act loop. Hermes is deliberately not
// imported or called here; it remains an optional pipeline escalation path.
const crypto = require('node:crypto');
const { toolSchemas, validateToolCall } = require('./agent-tools');
const { redactText } = require('./redact');
const MAX_TURNS = 8;
function createLocalAgent({ provider, visualContext, contextPack, pipeline, tasks, annotate = () => {}, capture = null, now = Date.now } = {}) {
  const listeners = new Set();
  let active = null;
  function emit(event, data = {}) { const message = { event, at: now(), ...data }; for (const listener of listeners) { try { listener(message); } catch (_) {} } }
  function stop(reason = 'stopped') { if (!active) return false; active.controller.abort(); active.reason = reason; emit('stopped', { reason }); return true; }
  function takeover(source = 'user') { return stop(source === 'mouse' || source === 'keyboard' ? 'user_takeover' : 'takeover'); }
  async function see() {
    let screenshot = null;
    try { screenshot = typeof capture === 'function' ? await capture() : null; } catch (_) { screenshot = null; }
    const context = await visualContext?.currentPacket?.() || {};
    return { screenshot: typeof screenshot === 'string' ? screenshot : screenshot?.dataUrl || null, context };
  }
  async function run(text, source = 'typed') {
    if (active) return { status: 'blocked', reason: 'busy' };
    const controller = new AbortController();
    active = { controller, id: crypto.randomUUID(), reason: '' };
    const history = [{ role: 'user', content: redactText(text, 4000) }];
    emit('started', { id: active.id, source });
    try {
      const pack = contextPack?.read?.() || { status: 'unavailable', tools: [], infra: {}, memory: {}, preferences: {} };
      if (provider?.id === 'codex' && typeof provider.plan === 'function') {
        const observation = await see();
        const result = await provider.plan({ goal: text, context: observation.context, pack, signal: controller.signal });
        if (controller.signal.aborted) return { status: 'stopped', reason: active.reason || 'stopped' };
        if (result?.status !== 'available') { emit('unavailable', { reason: result?.reason || 'codex_unavailable' }); return { status: 'unavailable', reason: result?.reason || 'codex_unavailable' }; }
        if (!Array.isArray(result.actions) || !result.actions.length) { emit('blocked', { reason: 'codex_empty_plan' }); return { status: 'blocked', reason: 'codex_empty_plan' }; }
        const submitted = pipeline?.submit?.({ source: 'local_agent', steps: result.actions, correlationId: `codex-${active.id.slice(0, 24)}` });
        if (!submitted || submitted.status === 'blocked' || submitted.status === 'escalated') { emit('blocked', { reason: 'local_capability_rejected' }); return { status: 'blocked', reason: 'local_capability_rejected' }; }
        emit('action', { taskId: submitted.taskId, name: 'codex_validated_plan', count: result.actions.length });
        await tasks?.settled?.(submitted.taskId);
        const final = tasks?.get?.(submitted.taskId);
        return final?.status === 'completed' ? { status: 'completed', actions: result.actions.length } : { status: 'blocked', reason: 'local_action_blocked' };
      }
      const system = ['You are Calluna local desktop agent.', 'Use only the supplied local tools. Coordinate candidates are advisory and never executable.', 'Every consequential action goes through the existing validation and confirmation gate. Stop when the user takes over.', `Hermes context pack state: ${pack.status || 'unavailable'} (stale is not fresh truth).`, `Context pack: ${JSON.stringify(pack)}`].join('\n');
      history.unshift({ role: 'system', content: system });
      for (let turn = 0; turn < MAX_TURNS; turn += 1) {
        if (controller.signal.aborted) return { status: 'stopped', reason: active.reason || 'stopped' };
        const observation = await see();
        const userMessage = { role: 'user', content: [{ type: 'text', text: `Current bounded UIA context: ${JSON.stringify(observation.context)}` }] };
        if (observation.screenshot) userMessage.content.push({ type: 'image_url', image_url: { url: observation.screenshot } });
        history.push(userMessage);
        const reply = await provider?.complete?.({ messages: history, tools: toolSchemas(), signal: controller.signal });
        if (controller.signal.aborted) return { status: 'stopped', reason: active.reason || 'stopped' };
        if (!reply || reply.status !== 'available') { emit('unavailable', { reason: reply?.reason || 'provider_unavailable' }); return { status: 'unavailable', reason: reply?.reason || 'provider_unavailable' }; }
        const message = reply.message || {};
        history.push(message);
        const calls = Array.isArray(message.tool_calls) ? message.tool_calls.slice(0, 4) : [];
        if (!calls.length) { emit('completed', { id: active.id, message: redactText(message.content || 'Done.', 400) }); return { status: 'completed', message: message.content || '' }; }
        for (const call of calls) {
          if (controller.signal.aborted) return { status: 'stopped', reason: active.reason || 'stopped' };
          let tool;
          try { tool = validateToolCall(call); } catch (error) { emit('blocked', { reason: error.code || 'invalid_tool_call' }); return { status: 'blocked', reason: error.code || 'invalid_tool_call' }; }
          emit('tool', { name: tool.name, confirmationRequired: Boolean(tool.confirmationRequired) });
          if (tool.stop) { stop('model_stop'); return { status: 'stopped', reason: 'model_stop' }; }
          if (tool.advisory) { emit('candidate', { x: tool.arguments.x, y: tool.arguments.y, label: tool.arguments.label }); history.push({ role: 'tool', tool_call_id: call.id || '', content: 'advisory only; coordinate requires user confirmation and verified UIA target' }); continue; }
          if (tool.name === 'annotate') { annotate(tool.arguments); history.push({ role: 'tool', tool_call_id: call.id || '', content: 'annotation shown' }); continue; }
          if (!tool.step) { emit('blocked', { reason: 'unsupported_tool' }); return { status: 'blocked', reason: 'unsupported_tool' }; }
          const submitted = pipeline?.submit?.({ source: 'local_agent', steps: [tool.step], correlationId: `agent-${active.id.slice(0, 24)}` });
          if (!submitted || submitted.status === 'blocked' || submitted.status === 'escalated') { emit('blocked', { reason: 'local_capability_rejected' }); return { status: 'blocked', reason: 'local_capability_rejected' }; }
          emit('action', { taskId: submitted.taskId, name: tool.name });
          await tasks?.settled?.(submitted.taskId);
          const result = tasks?.get?.(submitted.taskId);
          history.push({ role: 'tool', tool_call_id: call.id || '', content: JSON.stringify({ status: result?.status || 'unknown', evidence: visualContext?.evidence?.() || {} }).slice(0, 2000) });
          if (result?.status !== 'completed') return { status: 'blocked', reason: 'local_action_blocked' };
        }
      }
      emit('blocked', { reason: 'turn_limit' });
      return { status: 'blocked', reason: 'turn_limit' };
    } finally { active = null; }
  }
  return { run, stop, takeover, active: () => Boolean(active), subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
}
module.exports = { MAX_TURNS, createLocalAgent };