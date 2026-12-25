'use strict';

// Wires the Node backend together. The only Electron-specific pieces arrive as
// options, so tests can build the whole backend on Linux with a mock worker.
const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('./store');
const { createExecutor } = require('./executor');
const { createTaskEngine } = require('./tasks');
const { createPipeline } = require('./pipeline');
const { createHermesPlanner } = require('./hermes-planner');
const { createMemory } = require('./memory');
const { createVoiceProviders } = require('./providers');
const { createVoice } = require('./voice');
const { createServer } = require('./server');
const { createVisualContext } = require('./visual-context');
const { createVisualTargetProvider } = require('./visual-target');
const { createExplanationService } = require('./explanation');
const { createContextPack } = require('./context-pack');
const { createOpenAICompatibleProvider } = require('./local-agent-provider');
const { createCodexProvider } = require('./codex-provider');
const { createLocalAgent } = require('./local-agent');
const { createOpenAIAuth } = require('./openai-auth');
const { createHermesContextSync } = require('./hermes-context-sync');

function createBackend({ worker, dataDir = null, openExternal, highlight, clearHighlight, beforeAct, env = process.env, timing, port, voiceTransports, capture, keyResolver, annotate, tokenStore }) {
  const store = createStore({ file: dataDir ? path.join(dataDir, 'hot-context.json') : null });
  const executor = createExecutor({ worker, openExternal, highlight, clearHighlight, beforeAct });
  const memory = createMemory({ url: env.CALLUNA_HINDSIGHT_URL, bank: env.CALLUNA_HINDSIGHT_BANK, apiKey: process.env.CALLUNA_HINDSIGHT_API_KEY });
  const visualContext = createVisualContext({ worker, visionUrl: env.CALLUNA_HERMES_VISION_URL });
  const tasks = createTaskEngine({ store, executor, memory, visualContext, timing });
  const planner = createHermesPlanner({ env });
  const visualTargets = createVisualTargetProvider({ visualContext });
  const explanations = createExplanationService();
  const pipeline = createPipeline(tasks, { planner, context: () => store.snapshot() });
  const contextPack = createContextPack({ file: dataDir ? path.join(dataDir, 'context-pack.json') : null });
  const auth = createOpenAIAuth({ env, openExternal, tokenStore });
  const openaiProvider = createOpenAICompatibleProvider({ env, keyResolver, auth });
  const codexProvider = createCodexProvider({ env });
  let selectedProvider = env.CALLUNA_AGENT_PROVIDER === 'openai' ? 'openai' : 'codex';
  const agentProvider = {
    get id() { return selectedProvider === 'codex' ? 'codex' : 'openai'; },
    select(value) { selectedProvider = value === 'openai' ? 'openai' : 'codex'; return selectedProvider; },
    status: async () => selectedProvider === 'codex' ? codexProvider.status() : (openaiProvider.available() ? { status: 'configured' } : { status: 'unavailable', reason: 'provider_not_configured' }),
    signIn: () => codexProvider.signIn(),
    signOut: () => codexProvider.signOut(),
    plan: (options) => codexProvider.plan(options),
    complete: (options) => openaiProvider.complete(options),
    available: () => selectedProvider === 'codex' || openaiProvider.available(),
  };

  const contextSync = createHermesContextSync({ url: env.CALLUNA_HERMES_CONTEXT_URL, contextPack });
  const agent = createLocalAgent({ provider: agentProvider, visualContext, contextPack, pipeline, tasks, capture, annotate });
  const providers = createVoiceProviders(pipeline, voiceTransports);
  const voice = createVoice({ providers, isBusy: () => Boolean(tasks.activeTaskId()) });
  const server = createServer({ tasks, pipeline, store, executor, memory, providers, port: port ?? (Number(env.CALLUNA_PORT) || 0) });
  // Local clients find the port and per-launch token here.
  const discovery = dataDir ? path.join(dataDir, 'backend.json') : null;
  let listeningPort = null;

  return {
    store, tasks, pipeline, executor, memory, providers, voice, visualContext, visualTargets, explanations, contextPack, contextSync, auth, agentProvider, codexProvider, agent, token: server.token,
    get port() { return listeningPort; },
    async start() {
      listeningPort = await server.listen();
      if (discovery) {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.rmSync(discovery, { force: true });
        fs.writeFileSync(discovery, JSON.stringify({ url: `http://127.0.0.1:${listeningPort}`, token: server.token, pid: process.pid }), { mode: 0o600 });
      }
      return listeningPort;
    },
    async stop() {
      voice.cancel();
      agent.stop('shutdown');
      contextSync.stop();
      const active = tasks.activeTaskId();
      if (active) tasks.cancel(active);
      if (discovery) { try { fs.rmSync(discovery, { force: true }); } catch (_) {} }
      await server.close();
    },
  };
}

module.exports = { createBackend };
