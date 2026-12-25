'use strict';

const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_TOOL_CALLS = 4;
const MAX_SSE_EVENTS = 128;
const MAX_SSE_BYTES = 512 * 1024;
function providerConfig(env = process.env) {
  const endpoint = String(env.CALLUNA_AGENT_ENDPOINT || env.CALLUNA_OPENAI_ENDPOINT || '').replace(/\/$/, '');
  const model = String(env.CALLUNA_AGENT_MODEL || env.CALLUNA_OPENAI_MODEL || '').slice(0, 160);
  return { endpoint, model, keyRef: String(env.CALLUNA_AGENT_KEY_REF || env.CALLUNA_OPENAI_KEY_REF || '').slice(0, 240), configured: Boolean(endpoint && model) };
}
function parseSSE(buffer, limits = {}) {
  const maxBytes = limits.maxBytes || MAX_SSE_BYTES, maxEvents = limits.maxEvents || MAX_SSE_EVENTS;
  if (Buffer.byteLength(buffer, 'utf8') > maxBytes) throw new Error('provider_stream_too_large');
  const events = []; let current = [];
  for (const line of String(buffer).split(/\r?\n/)) {
    if (!line) { if (current.length) { events.push(current.join('\n')); current = []; if (events.length > maxEvents) throw new Error('provider_stream_too_many_events'); } continue; }
    if (line.startsWith('data:')) current.push(line.slice(5).trimStart());
  }
  if (current.length) events.push(current.join('\n'));
  return events;
}
function createOpenAICompatibleProvider({ env = process.env, fetchImpl = globalThis.fetch, keyResolver = null, auth = null, timeoutMs = 20000 } = {}) {
  const config = providerConfig(env);
  async function bearer() {
    try { const token = await auth?.accessToken?.(); if (token) return String(token); } catch (_) {}
    try { return config.keyRef && keyResolver ? String(await keyResolver(config.keyRef) || '') : ''; } catch (_) { return ''; }
  }
  async function complete({ messages, tools = [], signal, onEvent, stream = false } = {}) {
    if (!config.configured) return { status: 'unavailable', reason: 'provider_not_configured' };
    if (typeof fetchImpl !== 'function') return { status: 'unavailable', reason: 'transport_unavailable' };
    const key = await bearer();
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
    signal?.addEventListener?.('abort', () => controller.abort(), { once: true });
    try {
      const response = await fetchImpl(`${config.endpoint}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, signal: controller.signal, body: JSON.stringify({ model: config.model, messages, tools: tools.slice(0, 32), tool_choice: 'auto', stream: Boolean(stream || onEvent) }) });
      if (!response.ok) return { status: 'unavailable', reason: `provider_http_${response.status}` };
      if (stream || onEvent) {
        const raw = await response.text(); const events = parseSSE(raw); let message = { role: 'assistant', content: '', tool_calls: [] };
        for (const item of events) { if (item === '[DONE]') continue; let body; try { body = JSON.parse(item); } catch (_) { continue; } const delta = body?.choices?.[0]?.delta || {}; message.content += String(delta.content || ''); if (Array.isArray(delta.tool_calls)) message.tool_calls.push(...delta.tool_calls); try { await onEvent?.(body); } catch (_) {} }
        message.content = message.content.slice(0, 4000); message.tool_calls = message.tool_calls.slice(0, MAX_TOOL_CALLS);
        return { status: 'available', message };
      }
      const raw = await response.text(); if (Buffer.byteLength(raw, 'utf8') > MAX_RESPONSE_BYTES) return { status: 'unavailable', reason: 'provider_response_too_large' };
      const message = JSON.parse(raw)?.choices?.[0]?.message; if (!message || typeof message !== 'object') return { status: 'unavailable', reason: 'provider_invalid_response' };
      return { status: 'available', message: { role: 'assistant', content: String(message.content || '').slice(0, 4000), tool_calls: Array.isArray(message.tool_calls) ? message.tool_calls.slice(0, MAX_TOOL_CALLS) : [] } };
    } catch (error) { return { status: 'unavailable', reason: error?.name === 'AbortError' ? 'provider_timeout' : (error?.message === 'provider_stream_too_large' ? error.message : 'provider_unavailable') }; }
    finally { clearTimeout(timer); }
  }
  return { config, complete, stream: (options) => complete({ ...options, stream: true }), available: () => config.configured, authAvailable: () => Boolean(auth?.status?.().status === 'signed_in') };
}
module.exports = { MAX_RESPONSE_BYTES, MAX_TOOL_CALLS, MAX_SSE_EVENTS, MAX_SSE_BYTES, parseSSE, providerConfig, createOpenAICompatibleProvider };
