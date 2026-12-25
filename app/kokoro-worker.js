// Runs the Kokoro model away from the main process, so speaking never holds up
// the bar or Stop. It gets the words to say and returns sound, nothing else.
let engine;
function load(folder) {
  // Relative paths below. The model library can't open a folder whose name has
  // letters outside the Windows code page.
  process.chdir(folder);
  const { OfflineTts } = require("sherpa-onnx-node");
  return new OfflineTts({
    model: {
      kokoro: {
        model: "model.onnx",
        voices: "voices.bin",
        tokens: "tokens.txt",
        dataDir: "espeak-ng-data",
        lexicon: "lexicon-us-en.txt,lexicon-zh.txt",
      },
      numThreads: Math.max(
        1,
        Math.min(4, require("node:os").availableParallelism() - 1),
      ),
      provider: "cpu",
    },
    ruleFsts: "date-zh.fst,number-zh.fst,phone-zh.fst",
    maxNumSentences: 1,
  });
}

process.parentPort.on("message", ({ data: { id, text, speaker, folder } }) => {
  try {
    engine ||= load(folder);
    const { samples, sampleRate } = engine.generate({
      text,
      sid: speaker,
      speed: 1,
      // Electron doesn't allow sound held outside its own memory.
      enableExternalBuffer: false,
    });
    process.parentPort.postMessage({ id, samples, rate: sampleRate });
  } catch {
    process.parentPort.postMessage({ id });
  }
});
