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

function createBackend({ worker, dataDir = null, openExternal, highlight, clearHighlight, beforeAct, env = process.env, timing, port, voiceTransports }) {
  const store = createStore({ file: dataDir ? path.join(dataDir, 'hot-context.json') : null });
  const executor = createExecutor({ worker, openExternal, highlight, clearHighlight, beforeAct });
  const memory = createMemory({ url: env.CALLUNA_HINDSIGHT_URL, bank: env.CALLUNA_HINDSIGHT_BANK, apiKey: env.CALLUNA_HINDSIGHT_API_KEY });
  const tasks = createTaskEngine({ store, executor, memory, timing });
  const planner = createHermesPlanner({ env });
  const pipeline = createPipeline(tasks, { planner, context: () => store.snapshot() });
  const providers = createVoiceProviders(pipeline, voiceTransports);
  const voice = createVoice({ providers, isBusy: () => Boolean(tasks.activeTaskId()) });
  const server = createServer({ tasks, pipeline, store, executor, memory, providers, port: port ?? (Number(env.CALLUNA_PORT) || 0) });
  // Local clients find the port and per-launch token here.
  const discovery = dataDir ? path.join(dataDir, 'backend.json') : null;
  let listeningPort = null;

  return {
    store, tasks, pipeline, executor, memory, providers, voice, token: server.token,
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
      const active = tasks.activeTaskId();
      if (active) tasks.cancel(active);
      if (discovery) { try { fs.rmSync(discovery, { force: true }); } catch (_) {} }
      await server.close();
    },
  };
}

module.exports = { createBackend };
