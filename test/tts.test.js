const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const { Speaker, speakable, limit } = require("../app/tts");

test("reads a short plain reply and skips state words", () => {
  assert.equal(speakable("**Opened** `Jellyfin`."), "Opened Jellyfin .");
  assert.equal(speakable("See https://a.example/x?k=1 now"), "See a link now");
  assert.equal(speakable("Listening…"), "");
  assert.equal(speakable("Paused · You took control"), "");
  assert.ok(speakable("word ".repeat(500)).length <= limit + 1);
});

test("the AI hears silence while Opensky talks, then hears again", () => {
  let time = 0;
  const sent = [];
  const speaker = new Speaker({ send: (s) => sent.push(s), now: () => time });
  const sound = Buffer.from([1, 2, 3, 4]);
  assert.equal(speaker.filter(sound), sound);
  speaker.say("Done", "en");
  assert.deepEqual(sent, [{ id: 1, text: "Done", language: "en" }]);
  assert.deepEqual(speaker.filter(sound), Buffer.alloc(4));
  speaker.finished(0);
  time = 1000;
  assert.deepEqual(speaker.filter(sound), Buffer.alloc(4));
  speaker.finished(1);
  time = 1600;
  assert.equal(speaker.filter(sound), sound);
  // A voice that never reports the end can't keep the microphone off.
  speaker.say("Done", "en");
  time = 60000;
  assert.equal(speaker.filter(sound), sound);
});

// Run the bar's own speech code with a pretend voice.
test("the bar speaks a reply and anything new cuts it short", () => {
  const source = readFileSync(join(__dirname, "../app/bar.js"), "utf8");
  const code = source.slice(
    source.indexOf("let utterance;"),
    source.indexOf("  switch (name) {", source.indexOf('sky.on("ui"')),
  );
  const spoken = [];
  const sent = [];
  let cancelled = 0;
  let handler;
  const speechSynthesis = {
    speak: (s) => spoken.push(s),
    cancel: () => cancelled++,
  };
  vm.runInNewContext(code + '  if (name === "speak") speak(data);\n});', {
    window: { speechSynthesis },
    speechSynthesis,
    SpeechSynthesisUtterance: class {
      constructor(text) {
        this.text = text;
      }
    },
    sky: {
      on: (_, fn) => (handler = fn),
      send: (...args) => sent.push(args),
    },
  });
  handler("speak", { id: 1, text: "Done", language: "auto" });
  assert.equal(spoken[0].text, "Done");
  handler("busy", false);
  assert.equal(cancelled, 0);
  handler("busy", true);
  assert.equal(cancelled, 1);
  assert.deepEqual(sent, [["spoke", 1]]);
  handler("speak", { id: 2, text: "Again", language: "de" });
  assert.equal(spoken[1].lang, "de");
  spoken[1].onend();
  assert.deepEqual(sent.at(-1), ["spoke", 2]);
});
