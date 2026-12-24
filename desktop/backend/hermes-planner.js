'use strict';

// Optional Hermes-backed goal planner. Hermes proposes steps; Calluna validates
// them and executes them locally through the existing Windows worker.
const crypto = require('node:crypto');

const DEFAULT_URL = 'https://openclaw.tail6c9b9.ts.net:8766';
const MAX_WAIT_MS = 120000;
const POLL_MS = 250;

function extractResult(body) {
  const result = body && typeof body.result === 'string' ? body.result : '';
  return result.trim();
}

function parsePlan(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let value;
  try { value = JSON.parse(raw); } catch (_) { throw new Error('Hermes returned an invalid plan.'); }
  if (!value || !Array.isArray(value.steps) || value.steps.length === 0) throw new Error('Hermes returned no executable steps.');
  return value.steps;
}

function createHermesPlanner({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const baseUrl = String(env.CALLUNA_HERMES_URL || DEFAULT_URL).replace(/\/$/, '');
  const origin = String(env.CALLUNA_HERMES_ORIGIN || `${baseUrl}/`).replace(/\/$/, '');
  const enabled = env.CALLUNA_HERMES_ENABLED === '1' || Boolean(env.CALLUNA_HERMES_URL);
  let available = enabled;

  async function request(path, options = {}) {
    if (!fetchImpl) throw new Error('Fetch is unavailable.');
    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...options,
      headers: { accept: 'application/json', 'content-type': 'application/json', origin, ...(options.headers || {}) },
    });
    if (!response.ok) throw new Error(`Hermes planner request failed (${response.status}).`);
    return response.json();
  }

  async function plan(text, context = {}) {
    if (!enabled) throw new Error('Hermes planning is not configured.');
    const taskId = crypto.randomUUID();
    const prompt = [
      'You are Calluna’s goal planner. Do not perform actions and do not use tools.',
      'Return ONLY JSON in this exact shape: {"steps":[{"capability":"...","arguments":{...}}]}.',
      'Allowed capabilities: open_app(app), focus_window(app), close_window(app), navigate_url(url), discover(app optional), click(target, app optional), type_text(text, target optional, app optional).',
      'For messaging goals, decompose the request into verified UI steps. For example, "open WhatsApp and text myself hi" becomes open_app WhatsApp, discover WhatsApp, click the self-chat row (usually "You" or the user\'s own chat), type_text "hi" into the message field, then click the visible Send button. Never invent a contact or send without the normal confirmation gate.',
      'For Telegram messaging, use the requested chat name as the click target, then type into the message field and click the visible Send button. If the chat or send control cannot be named safely, return {"steps":[]}.',
      'For "close <app>", use close_window with that app. Do not use click on an X icon.',
      'Use at most 5 steps. Never include credentials, passwords, IDs, secrets, shell commands, file paths, or hidden reasoning.',
      'If the request is unsafe, ambiguous, or cannot be represented by those capabilities, return {"steps":[]}.',
      `Current app context: ${JSON.stringify({ activeApp: context.activeApp || '', mode: context.mode || 'Teach' })}`,
      `User goal: ${String(text).slice(0, 4000)}`,
    ].join('\n');
    const created = await request('/delegate', { method: 'POST', body: JSON.stringify({ request: prompt, task_id: taskId }) });
    const deadline = now() + MAX_WAIT_MS;
    let task = created;
    while (now() < deadline) {
      if (task.status === 'completed') {
        const steps = parsePlan(extractResult(task));
        available = true;
        return steps;
      }
      if (['failed', 'cancelled', 'unknown'].includes(task.status)) throw new Error('Hermes could not produce a plan.');
      await sleep(POLL_MS);
      task = await request(`/delegate/${encodeURIComponent(taskId)}`);
    }
    throw new Error('Hermes planning timed out.');
  }

  return { enabled, available: () => available, plan };
}

module.exports = { createHermesPlanner, parsePlan, DEFAULT_URL };
