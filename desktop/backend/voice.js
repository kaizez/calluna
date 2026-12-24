'use strict';

// Push-to-talk state for the overlay. It can start and cancel listening; the
// transcript goes through pipeline.submit, and nothing here can approve a
// confirmation. Transcripts are not logged or stored.
const { redactText } = require('./redact');

function createVoice({ providers, isBusy = () => false }) {
  const provider = providers.find((p) => p.available) || null;
  const listeners = new Set();
  let session = 0;
  let state = {
    available: Boolean(provider), provider: provider?.id ?? null,
    status: provider ? 'idle' : 'unavailable',
    message: provider ? '' : 'Voice input is not available on this system.',
  };

  function set(status, message = '') {
    state = { ...state, status, message: redactText(message) };
    for (const listener of listeners) { try { listener({ ...state }); } catch (_) {} }
    return { ...state };
  }

  const active = () => state.status === 'starting' || state.status === 'listening';

  // Resolves with the final state once the utterance has been handled.
  async function listen() {
    if (!provider || active()) return { ...state };
    if (isBusy()) return set('idle', 'Another task is still running.');
    const mine = ++session;
    let heard = '';
    let result = null;
    set('starting', 'Starting the microphone…');
    try {
      await provider.start({
        onListening: () => { if (mine === session) set('listening', 'Listening…'); },
        onTranscript: (text) => { heard = text; },
        onResult: (value) => { result = value; },
      });
    } catch (error) {
      if (mine !== session) return { ...state };
      return set('idle', ['VoiceError', 'ProtocolError'].includes(error.name) ? error.message : 'Voice input failed.');
    }
    if (mine !== session) return { ...state };
    if (result?.status === 'escalated') return set('idle', `Heard "${redactText(heard, 80)}". ${result.message}`);
    // For commands the task feed shows the parsed steps, never typed text.
    return set('idle', result ? '' : 'I did not hear anything.');
  }

  function cancel() {
    if (!active()) return false;
    session += 1;
    Promise.resolve(provider.stop()).catch(() => {});
    set('idle', 'Stopped listening.');
    return true;
  }

  return {
    listen, cancel,
    state: () => ({ ...state }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

module.exports = { createVoice };
