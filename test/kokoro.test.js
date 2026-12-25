const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const kokoro = require("../app/kokoro");
const { Speaker, voiceSettings, pieces, limit } = require("../app/tts");
const { parse } = require("../app/kaori");

const { Kokoro, speakerFor, speakers, files } = kokoro;
const id = (name) => speakers.indexOf(name);
const tick = () => new Promise(setImmediate);
const sound = () => ({ samples: new Float32Array(24000), rate: 24000 });
const mic = Buffer.from([1, 2]);
const muted = (speaker) => speaker.filter(mic)[0] === 0;

test("speaker numbers match the model", () => {
  assert.equal(speakers.length, 53);
  assert.equal(id("af_heart"), 3);
  assert.equal(id("af_bella"), 2);
  assert.equal(id("bf_emma"), 21);
  assert.equal(id("zf_xiaoxiao"), 47);
});

test("Kokoro reads English and Chinese, and leaves the rest to the computer", () => {
  assert.equal(speakerFor({}, "auto", "Done lah"), id("af_bella"));
  assert.equal(
    speakerFor({}, "auto", "好的，打开了 Jellyfin"),
    id("zf_xiaoxiao"),
  );
  assert.equal(
    speakerFor({}, "auto", "Okay done already, 搞定"),
    id("af_bella"),
  );
  assert.equal(speakerFor({}, "zh-CN", "OK"), id("zf_xiaoxiao"));
  assert.equal(speakerFor({}, "de", "Fertig"), undefined);
  assert.equal(speakerFor({}, "auto", "完了しました"), undefined);
  assert.equal(speakerFor({ provider: "windows" }, "en", "Done"), undefined);
  assert.equal(
    speakerFor({ provider: "kokoro" }, "en", "Done"),
    id("af_bella"),
  );
  assert.equal(
    speakerFor({ english: "af_bella" }, "en", "Done"),
    id("af_bella"),
  );
  assert.equal(speakerFor({ english: "gone" }, "en", "Done"), id("af_bella"));
});

test("a long reply is cut into short pieces without losing words", () => {
  const text = (
    "Okay. " +
    "This sentence goes on and on, ".repeat(9) +
    "好的。完成了！"
  ).slice(0, limit);
  const parts = pieces(text);
  assert.ok(parts.length > 2 && parts.every((p) => p.length <= 160));
  assert.equal(parts[0], "Okay.");
  assert.equal(parts.join("").replace(/\s/g, ""), text.replace(/\s/g, ""));
  assert.deepEqual(pieces("It is 3.5 GB."), ["It is 3.5 GB."]);
});

test("the microphone stays muted from the reply until after its sound", async () => {
  let time = 0;
  const sent = [];
  const speaker = new Speaker({
    send: (s) => sent.push(s),
    now: () => time,
    generate: async () => sound(),
  });
  const said = speaker.say("One. Two.", "en", undefined, 3);
  assert.ok(muted(speaker), "muted while the sound is being made");
  await said;
  assert.deepEqual(
    sent.map((s) => [s.id, s.more, s.text]),
    [
      [1, true, undefined],
      [1, false, undefined],
    ],
  );
  time = 2000;
  assert.ok(muted(speaker), "two seconds of sound");
  speaker.finished(1);
  time = 2600;
  assert.ok(!muted(speaker));
});

test("a reply that was stopped or replaced is never heard", async () => {
  let time = 0;
  const sent = [];
  const waiting = [];
  const speaker = new Speaker({
    send: (s) => sent.push(s),
    now: () => time,
    generate: () => new Promise((...done) => waiting.push(done)),
  });
  const first = speaker.say("First.", "en", undefined, 3);
  speaker.cancel();
  time = 600;
  assert.ok(!muted(speaker));
  waiting[0][0](sound());
  await first;
  const second = speaker.say("Second.", "en", undefined, 3);
  speaker.say("Third.", "en");
  waiting[1][1](Error("late failure"));
  await second;
  assert.deepEqual(
    sent.map((s) => s.text),
    ["Third."],
  );
});

test("if Kokoro fails, exactly one voice reads the reply", async () => {
  const sent = [];
  let calls = 0;
  const speaker = new Speaker({
    send: (s) => sent.push(s),
    generate: async () => {
      if (++calls !== 2) throw Error("broken");
      return sound();
    },
  });
  await speaker.say("One. Two.", "en", "Zira", 3);
  assert.deepEqual(sent, [
    { id: 1, text: "One. Two.", language: "en", voice: "Zira" },
  ]);
  // After sound was heard, it stops there instead of starting over.
  sent.length = 0;
  calls = 1;
  await speaker.say("One. Two.", "en", "Zira", 3);
  assert.deepEqual(
    sent.map((s) => [s.text, !!s.audio, s.more]),
    [
      [undefined, true, true],
      [undefined, false, false],
    ],
  );
});

const zira = { name: "Microsoft Zira", lang: "en-US", local: true };
const settings = (input, state, config = {}, engine) =>
  voiceSettings(parse(input), {
    voices: [zira],
    config,
    engine: engine ?? {
      state: () => state,
      percent: () => 40,
      supported: true,
    },
  });

test("voice commands say honestly when Kokoro isn’t there", () => {
  for (const input of [
    "kaori voices",
    "kaori voice status",
    "kaori voice provider kokoro",
    "kaori voice af_bella",
  ])
    assert.match(
      settings(input, "missing").text,
      /Kokoro unavailable — install voice pack/,
      input,
    );
  assert.match(
    settings("kaori voice provider auto", "missing").text,
    /computer’s voice/,
  );
  assert.equal(settings("kaori voice af_bella", "missing").save, undefined);
  assert.match(settings("kaori voice status", "unsupported").text, /Windows/);
  assert.match(settings("kaori voice status", "downloading").text, /40%/);
  assert.doesNotMatch(settings("kaori voices", "missing").text, /af_heart/);
  assert.match(settings("kaori voice provider loud", "ready").text, /^Type:/);
});

test("a voice and a provider can be chosen", () => {
  assert.deepEqual(settings("kaori voice provider windows", "ready").save, {
    voiceProvider: "windows",
  });
  assert.deepEqual(settings("kaori voice bella", "ready").save, {
    kokoroVoice: "af_bella",
  });
  assert.deepEqual(settings("kaori voice zf_xiaoyi", "ready").save, {
    kokoroChineseVoice: "zf_xiaoyi",
  });
  assert.deepEqual(
    settings("kaori voice emma", "ready", { voiceProvider: "windows" }).save,
    { kokoroVoice: "bf_emma", voiceProvider: "auto" },
  );
  assert.deepEqual(settings("kaori voice zira", "ready").save, {
    speakVoice: zira.name,
    voiceProvider: "windows",
  });
  assert.deepEqual(settings("kaori voice zira", "missing").save, {
    speakVoice: zira.name,
  });
  assert.deepEqual(settings("kaori voice auto", "ready").save, {
    speakVoice: "",
    kokoroVoice: "",
    kokoroChineseVoice: "",
  });
  assert.match(settings("kaori voices", "ready").text, /af_bella \(selected\)/);
});

test("only the typed install command starts a download", () => {
  let started = 0;
  const engine = {
    state: () => "missing",
    supported: true,
    install: () => started++,
    percent: () => 0,
  };
  for (const input of [
    "kaori voices",
    "kaori voice status",
    "kaori voice provider kokoro",
    "kaori voice heart",
  ])
    settings(input, "missing", {}, engine);
  assert.equal(started, 0);
  settings("kaori voice install", "missing", {}, engine);
  assert.equal(started, 1);
});

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kokoro-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("every model file is pinned", () => {
  assert.match(
    kokoro.source,
    /^https:\/\/huggingface\.co\/.+\/[0-9a-f]{40}\/$/,
  );
  for (const { name, size, digest } of files) {
    assert.ok(!name.includes("..") && size > 0, name);
    assert.match(digest, /^[0-9a-f]{64}$/);
  }
});

test("nothing counts as installed until every file matches", async (t) => {
  const body = Buffer.from("model");
  const real = files.splice(0, files.length, {
    name: "nested/model",
    size: body.length,
    digest: createHash("sha256").update(body).digest("hex"),
  });
  t.after(() => files.splice(0, files.length, ...real));
  const asked = [];
  let reply = Buffer.from("wrong");
  const engine = new Kokoro({
    folder: folder(t),
    supported: true,
    request: async (url) => {
      asked.push(url);
      return new Response(reply);
    },
  });
  assert.equal(engine.state(), "missing");
  await engine.install();
  assert.equal(engine.failed, "changed");
  assert.equal(engine.state(), "missing");
  reply = body;
  await engine.install();
  assert.equal(engine.state(), "ready");
  assert.deepEqual(asked, Array(2).fill(kokoro.source + "nested/model"));
  const elsewhere = new Kokoro({ folder: folder(t), supported: false });
  assert.equal(elsewhere.install(), undefined);
  assert.equal(elsewhere.state(), "unsupported");
});

function worker() {
  const made = new EventEmitter();
  made.asked = [];
  made.killed = false;
  made.postMessage = (m) => made.asked.push(m);
  made.kill = () => (made.killed = true);
  return made;
}

test("the voice process is started on demand and dropped when it fails", async (t) => {
  const made = [];
  const engine = new Kokoro({
    folder: folder(t),
    supported: true,
    timeout: 20,
    fork: () => made[made.push(worker()) - 1],
  });
  await assert.rejects(engine.generate("Hi", 3), /unavailable/);
  assert.equal(made.length, 0);
  engine.installed = () => true;
  const good = engine.generate("Hi", 3);
  made[0].emit("message", { id: 1, ...sound() });
  assert.equal((await good).rate, 24000);
  const bad = engine.generate("Hi", 3);
  made[0].emit("message", { id: 2 });
  await assert.rejects(bad);
  // No answer in time: the process is replaced.
  await assert.rejects(engine.generate("Hi", 3), /stopped/);
  assert.ok(made[0].killed);
  const next = engine.generate("Hi", 3);
  assert.equal(made.length, 2);
  made[1].emit("exit", 1);
  await assert.rejects(next);
  engine.close();
});

test("the bar plays the pieces in turn, and anything new silences them", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../app/bar.js"), "utf8");
  const code = source.slice(
    source.indexOf("let utterance;"),
    source.indexOf('sky.on("ui"'),
  );
  const played = [];
  const sent = [];
  class AudioContext {
    currentTime = 0;
    resume() {}
    createBuffer(_, length, rate) {
      return { duration: length / rate, copyToChannel() {} };
    }
    createBufferSource() {
      const node = {
        connect() {},
        start: (at) => (node.at = at),
        stop: () => (node.stopped = true),
      };
      played.push(node);
      return node;
    }
  }
  const run = vm.createContext({
    window: {},
    AudioContext,
    sky: { send: (...args) => sent.push(args) },
  });
  vm.runInContext(code, run);
  const speak = (reply) => run.speak(reply);
  const piece = (id, more) => ({
    id,
    ...sound(),
    audio: sound().samples,
    rate: 24000,
    more,
  });
  speak(piece(1, true));
  played[0].onended();
  assert.deepEqual(sent, [], "more is coming");
  speak(piece(1, false));
  assert.equal(played[1].at, 1);
  played[1].onended();
  assert.deepEqual(sent, [["spoke", 1]]);
  speak(piece(2, true));
  run.hush();
  assert.ok(played[2].stopped);
  speak(piece(2, false));
  assert.equal(played.length, 3, "a stopped reply doesn't come back");
  assert.deepEqual(sent.at(-1), ["spoke", 2]);
  // The rest couldn't be made.
  speak(piece(3, true));
  played[3].onended();
  speak({ id: 3, more: false });
  assert.deepEqual(sent.at(-1), ["spoke", 3]);
  await tick();
});
