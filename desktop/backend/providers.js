'use strict';

// Voice lanes. A provider only produces final transcripts; they go through the
// same pipeline as typing and can never approve a confirmation. A transport is
// { start(deliver, hooks), stop() }. The Windows recognizer is implemented in
// worker/speech.js; local Whisper has an explicit adapter boundary.
const { createLocalWhisperTransport } = require('./whisper');
function createVoiceProvider({ id, source, pipeline, transport = null }) {
  return {
    id, source,
    available: Boolean(transport),
    async start({ onListening, onTranscript, onResult } = {}) {
      if (!transport) throw new Error(`${id} is not implemented`);
        await transport.start(async (transcript) => {
          onTranscript?.(transcript);
          const result = pipeline.submitText ? await pipeline.submitText({ source, text: transcript }) : pipeline.submit({ source, text: transcript });
          onResult?.(result);
          return result;
        }, { onListening });
    },
    async stop() { await transport?.stop(); },
  };
}

function createVoiceProviders(pipeline, transports = {}) {
  const localWhisper = transports.localWhisper ?? createLocalWhisperTransport();
  return [
    createVoiceProvider({ id: 'local-whisper', source: 'local_whisper', pipeline, transport: localWhisper }),
    createVoiceProvider({ id: 'gpt-voice', source: 'gpt_voice', pipeline, transport: transports.gptVoice }),
    createVoiceProvider({ id: 'windows-speech', source: 'windows_speech', pipeline, transport: transports.windowsSpeech }),
  ];
}

module.exports = { createVoiceProvider, createVoiceProviders };
