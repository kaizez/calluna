'use strict';

// Local Whisper boundary. It deliberately does not synthesize audio or claim
// availability: a Windows host must provide an authorised executable/runtime.
const cp = require('node:child_process');
const fs = require('node:fs');
function createLocalWhisperTransport({ platform = process.platform, executable = process.env.CALLUNA_WHISPER_EXECUTABLE, spawn = cp.spawn } = {}) {
  const available = platform === 'win32' && Boolean(executable && (() => { try { return fs.existsSync(executable); } catch (_) { return false; } })());
  if (!available) return null;
  return { available: true, id: 'local-whisper', start() { throw new Error('Whisper capture hook requires the configured Windows runtime'); }, async stop() {} };
}
module.exports = { createLocalWhisperTransport };
