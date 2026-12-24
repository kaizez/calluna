'use strict';

// Loopback-only HTTP API with server-sent events. It can submit, watch and
// cancel tasks, but it has no route that approves a confirmation: only the
// person at the overlay can do that.
const http = require('node:http');
const crypto = require('node:crypto');
const { PROTOCOL_VERSION, CAPABILITIES, TERMINAL_EVENTS, ProtocolError } = require('./protocol');

const MAX_BODY = 16 * 1024;
const MAX_STREAMS = 8;

function createServer({ tasks, pipeline, store, executor, memory, providers = [], token = crypto.randomBytes(32).toString('base64url'), port = 0 }) {
  const streams = new Set();
  const expected = Buffer.from(`Bearer ${token}`);

  function send(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify(body));
  }
  const fail = (res, status, code, message) => send(res, status, { error: { code, message } });

  function authorized(req) {
    const given = Buffer.from(String(req.headers.authorization || ''));
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) { reject(new ProtocolError('too_large', 'body too large')); req.destroy(); return; }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (_) { reject(new ProtocolError('invalid_json', 'body must be JSON')); }
      });
      req.on('error', reject);
    });
  }

  function stream(req, res, task) {
    if (streams.size >= MAX_STREAMS) return fail(res, 429, 'too_many_streams', 'too many event streams');
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    let last = Number(req.headers['last-event-id']) || 0;
    let off = () => {};
    const close = () => { off(); streams.delete(res); res.end(); };
    const write = (event) => {
      if (event.sequence <= last) return;
      last = event.sequence;
      res.write(`id: ${event.sequence}\nevent: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`);
      if (TERMINAL_EVENTS.has(event.event)) close();
    };
    streams.add(res);
    off = tasks.subscribe((event) => { if (event.taskId === task.taskId) write(event); });
    res.on('close', () => { off(); streams.delete(res); });
    for (const event of tasks.get(task.taskId).events) write(event);
    if (task.status !== 'running' && streams.has(res)) close();
  }

  async function handle(req, res) {
    // A page in a browser must not be able to drive the desktop: refuse any
    // Origin, and any Host other than loopback (DNS rebinding).
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') return fail(res, 403, 'forbidden_host', 'loopback only');
    if (req.headers.origin !== undefined) return fail(res, 403, 'forbidden_origin', 'browser requests are not accepted');
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && pathname === '/v1/health') return send(res, 200, { ok: true, protocol: PROTOCOL_VERSION });
    if (!authorized(req)) return fail(res, 401, 'unauthorized', 'missing or wrong token');

    if (req.method === 'GET' && pathname === '/v1/capabilities') {
      return send(res, 200, {
        protocol: PROTOCOL_VERSION, capabilities: CAPABILITIES, windowsWorker: executor.available(),
        memory: Boolean(memory?.enabled), voice: providers.map((p) => ({ id: p.id, available: p.available })),
        planner: Boolean(pipeline.planner?.enabled), confirmation: 'overlay-only',
      });
    }
    if (req.method === 'GET' && pathname === '/v1/state') {
      const { activeApp, modeCeiling } = store.snapshot();
      return send(res, 200, { activeApp, modeCeiling, activeTaskId: tasks.activeTaskId() });
    }
    if (req.method === 'POST' && pathname === '/v1/tasks') {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return fail(res, 415, 'unsupported_media_type', 'send application/json');
      const body = await readJson(req);
      const task = await pipeline.submitText({ ...body, source: 'api' });
      if (task.status === 'escalated') return send(res, 400, { status: 'escalated', correlationId: task.correlationId, error: { code: task.code, message: task.message } });
      return send(res, 202, task);
    }
    const match = pathname.match(/^\/v1\/tasks\/([0-9a-f-]{36})(\/events|\/cancel)?$/);
    const task = match && tasks.get(match[1]);
    if (task) {
      if (req.method === 'GET' && !match[2]) return send(res, 200, task);
      if (req.method === 'GET' && match[2] === '/events') return stream(req, res, task);
      if (req.method === 'POST' && match[2] === '/cancel') return send(res, 200, { cancelled: tasks.cancel(task.taskId) });
    }
    return fail(res, 404, 'not_found', 'not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (error instanceof ProtocolError) return fail(res, error.code === 'busy' ? 409 : error.code === 'too_large' ? 413 : 400, error.code, error.message);
      return fail(res, 500, 'internal', 'request failed');
    });
  });
  server.requestTimeout = 10000;
  server.maxConnections = 32;

  return {
    token,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(server.address().port); });
    }),
    close: () => new Promise((resolve) => {
      for (const res of streams) res.end();
      streams.clear();
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}

module.exports = { createServer, MAX_BODY };
