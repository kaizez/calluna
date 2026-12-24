'use strict';

// Interfaces for future voice lanes. A provider only produces final transcripts;
// it goes through the same pipeline as typing and can never approve a
// confirmation. Neither provider is implemented yet.
function createVoiceProvider({ id, source, pipeline, transport = null }) {
  return {
    id, source,
    available: Boolean(transport),
    async start() {
      if (!transport) throw new Error(`${id} is not implemented`);
      await transport.start((transcript) => pipeline.submit({ source, text: transcript }));
    },
    async stop() { await transport?.stop(); },
  };
}

function createVoiceProviders(pipeline, transports = {}) {
  return [
    createVoiceProvider({ id: 'local-whisper', source: 'local_whisper', pipeline, transport: transports.localWhisper }),
    createVoiceProvider({ id: 'gpt-voice', source: 'gpt_voice', pipeline, transport: transports.gptVoice }),
  ];
}

module.exports = { createVoiceProvider, createVoiceProviders };
