'use strict';

const DEFAULT_TIMEOUT_MS = 8000;
function createHermesContextSync({ url = '', contextPack, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, now = Date.now } = {}) {
  const endpoint = String(url || '').trim(); let timer = null; let state = { status: endpoint ? 'stale' : 'unavailable', reason: endpoint ? 'not_synced' : 'endpoint_not_configured', updatedAt: null };
  async function sync() {
    if (!endpoint) return { ...state };
    if (typeof fetchImpl !== 'function') return { ...state, status: 'unavailable', reason: 'transport_unavailable' };
    const controller = new AbortController(); timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(endpoint, { headers: { accept: 'application/json' }, signal: controller.signal });
      if (!response.ok) throw new Error(`http_${response.status}`);
      const body = await response.json(); const pack = contextPack.sync({ ...(body && typeof body === 'object' ? body : {}), status: 'available', updatedAt: now() });
      state = { status: pack.status, updatedAt: pack.updatedAt }; return { ...state, pack };
    } catch (error) { state = { status: 'unavailable', reason: error?.name === 'AbortError' ? 'timeout' : 'sync_failed', updatedAt: state.updatedAt }; return { ...state }; }
    finally { clearTimeout(timer); timer = null; }
  }
  function start(intervalMs = 15 * 60 * 1000) { stop(); if (!endpoint) return; timer = setInterval(() => { sync().catch(() => {}); }, Math.max(60000, Number(intervalMs) || 0)); timer.unref?.(); }
  function stop() { if (timer) { clearInterval(timer); clearTimeout(timer); timer = null; } }
  return { sync, start, stop, status: () => ({ ...state }) };
}
module.exports = { DEFAULT_TIMEOUT_MS, createHermesContextSync };
