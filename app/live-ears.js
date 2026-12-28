// Listening for the live loop with speech turned into text on this computer.
// Words go on while they're still being said. No AI hears the sound.
const { Speech } = require("./speech");

class Ears {
  constructor({
    recognize,
    heard,
    partial,
    missed,
    ready,
    working,
    error,
    next,
    cancel,
    rate = 24000,
  }) {
    Object.assign(this, { heard, partial, missed, ready, error, next, rate });
    this.cancel = cancel;
    this.id = this.newest = 0;
    this.controller = new AbortController();
    this.speech = new Speech(
      () => (this.id = this.next()),
      (audio, pending) => this.finish(audio, pending),
      () => {},
      rate,
      working,
    );
    // The live loop acts on unfinished words, so it's worth a slower preview
    // than the bar alone would be.
    this.speech.previewMs = 2000;
    this.speech.useLocalTranscription(recognize, (text) =>
      this.words(text, false, this.id),
    );
  }
  async voiceReady() {
    await this.ready?.(this.controller.signal);
  }
  audio(bytes) {
    if (!this.closed) this.speech.push(bytes);
  }
  words(text, final, utterance) {
    // Words from before something newer was said no longer count.
    if (this.closed || utterance < this.newest) return;
    this.newest = utterance;
    this.partial?.(text);
    this.heard(text, { final, utterance });
  }
  async finish(audio, pending) {
    const utterance = this.id;
    const { signal } = this.controller;
    try {
      const text = await this.speech.transcript(audio, signal, pending);
      if (signal.aborted) return;
      if (!text) return this.missed?.();
      this.words(text, true, utterance);
    } catch (error) {
      if (!signal.aborted) this.error?.(error.message);
    }
  }
  // A takeover or a typed request. What is being said no longer counts.
  interrupt() {
    this.controller.abort();
    this.controller = new AbortController();
    this.speech.reset();
    this.cancel?.();
  }
  close() {
    this.closed = true;
    this.controller.abort();
    this.speech.reset();
  }
}

module.exports = { Ears };
