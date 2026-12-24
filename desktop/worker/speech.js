'use strict';

// Voice transport over speech.ps1: one process per utterance, so the microphone
// is only open between start() and the result. Returns null where it cannot run,
// which leaves the provider marked unavailable.
const path = require('node:path');
const fs = require('node:fs');
const cp = require('node:child_process');

const MAX_BUFFER = 64 * 1024;
const TIMEOUT_MS = 30000;
// Commands such as "open ..." run without a prompt, so doubtful audio is dropped.
const MIN_CONFIDENCE = 0.4;

const MESSAGES = {
  no_recognizer: 'Windows has no speech recognizer for your language. Add one in Windows speech settings.',
  no_microphone: 'I could not open a microphone. Check the device and Windows microphone privacy settings.',
  no_speech: 'I did not hear anything.',
  low_confidence: 'I was not sure what you said, so nothing was done. Please try again.',
  timeout: 'Listening took too long, so I stopped.',
  failed: 'Voice input failed.',
};

class VoiceError extends Error {
  constructor(code) {
    const known = Object.hasOwn(MESSAGES, code) ? code : 'failed';
    super(MESSAGES[known]);
    this.name = 'VoiceError';
    this.code = known;
  }
}

function speechScriptPath(resourcesPath) {
  const candidates = [];
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'win', 'speech.ps1'));
  candidates.push(path.join(__dirname, 'speech.ps1'));
  return candidates.find((candidate) => { try { return fs.existsSync(candidate); } catch (_) { return false; } }) || null;
}

function createSpeechTransport({ resourcesPath, platform = process.platform, spawn = cp.spawn, script = speechScriptPath(resourcesPath), timeoutMs = TIMEOUT_MS, minConfidence = MIN_CONFIDENCE } = {}) {
  if (platform !== 'win32' || !script) return null;
  let cancel = null;

  return {
    // Resolves after one utterance is delivered, or quietly if stop() is called.
    start(deliver, { onListening } = {}) {
      if (cancel) return Promise.reject(new VoiceError('failed'));
      return new Promise((resolve, reject) => {
        let child;
        try { child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
        catch (_) { reject(new VoiceError('failed')); return; }
        let buffer = '';
        let settled = false;
        let timer = null;
        const settle = (error) => {
          if (settled) return;
          settled = true; cancel = null; clearTimeout(timer);
          try { child.kill(); } catch (_) {}
          if (error) reject(error); else resolve();
        };
        timer = setTimeout(() => settle(new VoiceError('timeout')), timeoutMs);
        cancel = () => settle();
        const handle = async (line) => {
          let message;
          try { message = JSON.parse(line.replace(/^\uFEFF/, '')); } catch (_) { return; }
          if (message?.ev === 'listening') onListening?.();
          else if (message?.ev === 'error') settle(new VoiceError(message.code));
          else if (message?.ev === 'result') {
            const text = typeof message.text === 'string' ? message.text.trim() : '';
            if (!text) return settle(new VoiceError('no_speech'));
            if (!(Number(message.confidence) >= minConfidence)) return settle(new VoiceError('low_confidence'));
            try { await deliver(text); settle(); } catch (error) { settle(error); }
          }
        };
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          buffer += chunk;
          if (buffer.length > MAX_BUFFER) return settle(new VoiceError('failed'));
          let at;
          while (!settled && (at = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, at).replace(/\r$/, '');
            buffer = buffer.slice(at + 1);
            handle(line);
          }
        });
        child.on('error', () => settle(new VoiceError('failed')));
        // 'close' follows the last stdout data; 'exit' can arrive before it.
        child.on('close', () => settle(new VoiceError('failed')));
      });
    },
    async stop() { cancel?.(); },
  };
}

module.exports = { createSpeechTransport, speechScriptPath, VoiceError, MIN_CONFIDENCE };
