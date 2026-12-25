'use strict';

// Sign in with ChatGPT boundary. Tokens never cross into renderer or logs.
const http = require('node:http');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const DEFAULT_ISSUER = 'https://auth.openai.com';
const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PATH = '/oauth/callback';
const MAX_TOKEN_AGE_MS = 12 * 60 * 60 * 1000;

function base64url(value) { return Buffer.from(value).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_'); }
function providerAuthConfig(env = process.env) {
  const clientId = String(env.CALLUNA_OPENAI_CLIENT_ID || '').trim();
  const issuer = String(env.CALLUNA_OPENAI_ISSUER || DEFAULT_ISSUER).replace(/\/$/, '');
  const configured = Boolean(clientId && /^https:\/\//i.test(issuer));
  return { clientId, issuer, authorizeUrl: `${issuer}/oauth/authorize`, tokenUrl: `${issuer}/oauth/token`, callbackPath: CALLBACK_PATH, configured };
}

function createOpenAIAuth({ env = process.env, openExternal = null, fetchImpl = globalThis.fetch, tokenStore = null, randomBytes = crypto.randomBytes } = {}) {
  const config = providerAuthConfig(env);
  let active = null;
  function status() {
    let available = false;
    try { available = Boolean(tokenStore?.get?.()); } catch (_) { available = false; }
    return { status: available ? 'signed_in' : (config.configured ? 'signed_out' : 'unavailable'), configured: config.configured, issuer: config.issuer };
  }
  async function accessToken() {
    try { const item = await tokenStore?.get?.(); if (!item?.accessToken) return ''; if (item.expiresAt && item.expiresAt <= Date.now()) { await tokenStore.clear?.(); return ''; } return String(item.accessToken); } catch (_) { return ''; }
  }
  async function signOut() { try { await tokenStore?.clear?.(); } catch (_) {} return status(); }
  async function signIn() {
    if (!config.configured) return { status: 'unavailable', reason: 'openai_client_id_not_configured' };
    if (typeof openExternal !== 'function' || typeof fetchImpl !== 'function') return { status: 'unavailable', reason: 'auth_transport_unavailable' };
    if (active) return { status: 'unavailable', reason: 'auth_in_progress' };
    const verifier = base64url(randomBytes(32));
    const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64url(randomBytes(24));
    const server = http.createServer();
    active = { server, state };
    try {
      await new Promise((resolve, reject) => server.listen(0, CALLBACK_HOST, resolve).once('error', reject));
      const address = server.address();
      const redirectUri = `http://${CALLBACK_HOST}:${address.port}${CALLBACK_PATH}`;
      const authUrl = new URL(config.authorizeUrl);
      authUrl.search = new URLSearchParams({ client_id: config.clientId, response_type: 'code', redirect_uri: redirectUri, scope: 'openid profile offline_access', state, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
      await openExternal(authUrl.href);
      const code = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('auth callback timed out')), 120000);
        server.on('request', (req, res) => {
          try {
            const incoming = new URL(req.url, redirectUri);
            if (incoming.pathname !== CALLBACK_PATH || incoming.searchParams.get('state') !== state) throw new Error('invalid auth callback');
            const error = incoming.searchParams.get('error'); if (error) throw new Error('auth_denied');
            const value = incoming.searchParams.get('code'); if (!value) throw new Error('missing auth code');
            clearTimeout(timer); res.end('Calluna sign-in complete. You may close this window.'); resolve(value);
          } catch (error) { clearTimeout(timer); res.statusCode = 400; res.end('Sign-in could not be validated.'); reject(error); }
        });
      });
      const response = await fetchImpl(config.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: config.clientId, code, redirect_uri: redirectUri, code_verifier: verifier }).toString() });
      if (!response.ok) return { status: 'unavailable', reason: `auth_http_${response.status}` };
      const body = await response.json();
      if (!body?.access_token) return { status: 'unavailable', reason: 'auth_invalid_token_response' };
      await tokenStore?.set?.({ accessToken: String(body.access_token), expiresAt: Date.now() + Math.min(MAX_TOKEN_AGE_MS, Math.max(60000, Number(body.expires_in || 3600) * 1000)) });
      return status();
    } catch (error) { return { status: 'unavailable', reason: error.message === 'auth_denied' ? 'auth_denied' : 'auth_unavailable' }; }
    finally { try { server.close(); } catch (_) {} active = null; }
  }
  return { config, status, signIn, signOut, accessToken };
}
module.exports = { DEFAULT_ISSUER, CALLBACK_PATH, providerAuthConfig, createOpenAIAuth };
