'use strict';

// Optional Hindsight HTTP adapter. Off unless a URL and bank are configured;
// every failure is swallowed so memory can never block startup or a task.
const { redactText } = require('./redact');

function allowedBase(value) {
  try {
    const url = new URL(value);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
    return url.href.replace(/\/+$/, '');
  } catch (_) { return null; }
}

function createMemory({ url, bank, apiKey, fetch = globalThis.fetch, timeoutMs = 2500 } = {}) {
  const base = url ? allowedBase(url) : null;
  const enabled = Boolean(base && bank && fetch);
  async function post(suffix, body) {
    const response = await fetch(`${base}/v1/default/banks/${encodeURIComponent(bank)}${suffix}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`hindsight ${response.status}`);
    return response.json();
  }
  return {
    enabled,
    async recall(query) {
      if (!enabled) return [];
      try {
        const reply = await post('/memories/recall', { query: redactText(query, 200), budget: 'low', max_tokens: 512 });
        return (reply.results || []).slice(0, 3).map((r) => redactText(r.text, 200)).filter(Boolean);
      } catch (_) { return []; }
    },
    async retain(content) {
      if (!enabled) return false;
      try { await post('/memories', { items: [{ content: redactText(content), context: 'calluna-desktop' }], async: true }); return true; }
      catch (_) { return false; }
    },
  };
}

module.exports = { createMemory, allowedBase };
