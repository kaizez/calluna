// Installing and serving OneJev. No network, no weights and no real process.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { OneJev, profile, total, revision } = require("../app/onejev");
const { ModelServer } = require("../app/on-device");
const liveConfig = require("../app/live-config");
const { blank, textBoxes } = require("../app/live-observe");

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "onejev-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const weights = [Buffer.alloc(200, "a"), Buffer.alloc(100, "b")];
// The same profile with files that fit in a test.
const small = {
  ...profile,
  files: profile.files.map((file, i) => ({
    name: file.name,
    size: weights[i].length,
    digest: createHash("sha256").update(weights[i]).digest("hex"),
  })),
};
const server = () => ({
  available: () => true,
  start: async () => "http://127.0.0.1:1/x",
  close() {},
});
const reply = (url, bytes, status = 200) => {
  const response = new Response(bytes, { status });
  Object.defineProperty(response, "url", { value: url });
  return response;
};
const device = (t, more = {}) =>
  new OneJev({
    folder: folder(t),
    profile: small,
    server: server(),
    memory: 8 * 2 ** 30,
    delay: async () => {},
    ...more,
  });

test("the files are pinned to one revision, with their sizes and sums", () => {
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.equal(
    profile.source,
    `https://huggingface.co/mradermacher/OneJev1.6-0.8B-GGUF/resolve/${revision}/`,
  );
  assert.deepEqual(
    profile.files.map((file) => [file.name, file.size]),
    [
      ["OneJev1.6-0.8B.Q8_0.gguf", 811844096],
      ["OneJev1.6-0.8B.mmproj-Q8_0.gguf", 115923712],
    ],
  );
  for (const file of profile.files) assert.match(file.digest, /^[0-9a-f]{64}$/);
  assert.equal(total, 927767808);
});

test("nothing downloads until asked, and then from the pinned address", async (t) => {
  const asked = [];
  const jev = device(t, {
    request: async (url) => {
      asked.push(url);
      return reply(url, weights[asked.length - 1]);
    },
  });
  assert.equal(jev.state().state, "idle");
  assert.equal(jev.usable(), false);
  await assert.rejects(jev.start(), /isn’t here yet/);
  assert.deepEqual(asked, []);
  await jev.download();
  assert.deepEqual(
    asked,
    profile.files.map((file) => profile.source + file.name),
  );
  assert.equal(jev.state().state, "ready");
  assert.equal(jev.usable(), true);
});

test("a stopped download resumes, and a wrong checksum is thrown away", async (t) => {
  const ranges = [];
  let cut = true;
  const jev = device(t, {
    request: async (url, { headers }) => {
      ranges.push(headers.Range);
      if (cut) {
        cut = false;
        return reply(url, weights[0].subarray(0, 50));
      }
      if (headers.Range === "bytes=50-")
        return reply(url, weights[0].subarray(50), 206);
      return reply(url, Buffer.alloc(100, "z"));
    },
  });
  await jev.download();
  assert.deepEqual(ranges.slice(0, 2), [undefined, "bytes=50-"]);
  assert.equal(jev.state().state, "changed");
  assert.equal(jev.usable(), false);
  const [, projector] = small.files;
  assert.equal(fs.existsSync(jev.file(projector.name)), false);
  assert.equal(fs.existsSync(jev.file(projector.name + ".part")), false);
});

test("a download can be cancelled", async (t) => {
  const started = Promise.withResolvers();
  const jev = device(t, {
    request: async (url, { signal }) => {
      started.resolve();
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
      signal.throwIfAborted();
    },
  });
  jev.download();
  await started.promise;
  await jev.cancel();
  assert.equal(jev.state().state, "idle");
});

test("too little memory or no runtime means no download", (t) => {
  const request = async () => assert.fail("It must not download.");
  const little = device(t, { memory: 2 * 2 ** 30, request });
  assert.equal(little.download(), undefined);
  assert.equal(little.state().enoughMemory, false);
  const bare = device(t, {
    server: { available: () => false, close() {} },
    request,
  });
  assert.equal(bare.download(), undefined);
  assert.equal(bare.state().runtime, false);
});

test("a server that can't start makes OneJev unusable until tried again", async (t) => {
  let fail = true;
  const jev = device(t, {
    server: {
      available: () => true,
      start: async () => {
        if (fail) throw Error("no");
        return "http://127.0.0.1:1/x";
      },
      close() {},
    },
    request: async (url) => reply(url, weights[url.includes("mmproj") ? 1 : 0]),
  });
  await jev.download();
  await assert.rejects(jev.start(), /couldn’t start/);
  assert.equal(jev.state().server, "failed");
  assert.equal(jev.usable(), false);
  fail = false;
  jev.stop();
  assert.equal(jev.usable(), true);
  await jev.start();
  assert.equal(jev.state().server, "ready");
});

test("llama-server is started for this computer only, and waited for", async (t) => {
  const spawned = [];
  let healthy = 0;
  const child = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { end() {} }),
    kill() {
      this.killed = true;
    },
  });
  const run = new ModelServer("/programs", "/models", {
    platform: "win32",
    arch: "x64",
    profile,
    spawn: (...args) => (spawned.push(args), child),
    request: async () =>
      Response.json({ status: ++healthy < 3 ? "loading" : "ok" }),
  });
  const url = await run.start();
  assert.equal(healthy, 3);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/);
  const [[program, args, how]] = spawned;
  assert.match(program, /llama-server\.exe$/);
  assert.equal(how.cwd, "/models");
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(after("--host"), "127.0.0.1");
  assert.equal(after("--api-prefix"), new URL(url).pathname);
  assert.equal(after("--model"), "OneJev1.6-0.8B.Q8_0.gguf");
  assert.equal(after("--mmproj"), "OneJev1.6-0.8B.mmproj-Q8_0.gguf");
  assert.ok(args.includes("--offline") && args.includes("--no-webui"));
  run.close();
  assert.equal(child.killed, true);
});

test("choosing OneJev needs no address and keeps no key", () => {
  const storage = { isEncryptionAvailable: () => false };
  const saved = liveConfig.saveDecision(
    { decision: { url: "https://example.com", key: "x" } },
    { format: "onejev" },
    storage,
  );
  assert.deepEqual(saved.decision, { format: "onejev" });
  const settings = liveConfig.decisionSettings(saved, storage, {});
  assert.equal(settings.format, "onejev");
  const model = {};
  assert.equal(liveConfig.createModel(settings, { local: () => model }), model);
  // Not installed or not supported: no model, so Opensky works as usual.
  assert.equal(liveConfig.createModel(settings, { local: () => null }), null);
  assert.equal(liveConfig.createModel(settings), null);
});

test("the bar and text boxes are painted over, or there is no picture", () => {
  const bitmap = Buffer.alloc(10 * 10 * 4, 255);
  blank(bitmap, 10, 10, [{ x: 0.2, y: 0.2, w: 0.2, h: 0.2 }], 0);
  const at = (x, y) => [
    ...bitmap.subarray((y * 10 + x) * 4, (y * 10 + x) * 4 + 4),
  ];
  assert.deepEqual(at(2, 2), [0, 0, 0, 255]);
  assert.deepEqual(at(5, 5), [255, 255, 255, 255]);
  const bounds = { x: 100, y: 0, width: 1000, height: 500 };
  const box = { role: "textbox", x: 200, y: 50, width: 100, height: 25 };
  assert.deepEqual(textBoxes({ controls: [box] }, bounds), [
    { x: 0.1, y: 0.1, w: 0.1, h: 0.05 },
  ]);
  assert.equal(textBoxes({ controls: [box], truncated: true }, bounds), null);
  assert.equal(textBoxes({ controls: [{ role: "textbox" }] }, bounds), null);
});

test("the OpenJev page offers only what each state allows", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../app/settings.js"),
    "utf8",
  );
  const code = source.slice(
    source.indexOf("// OpenJev in one line"),
    source.indexOf("// Who receives the words"),
  );
  const invoked = [];
  const stubs = {
    tr: (text, values = {}) =>
      text.replace(/\{(\w+)\}/g, (_, key) => values[key]),
    tip: (text) => text,
    safe: (text) => text,
    row: (...parts) => parts.filter(Boolean).join(" "),
    two: (...buttons) => buttons,
    btn: (_, text, click) => ({ button: text, click }),
    toggles: (title) => ({ toggle: title }),
    quietly: (run) => run,
    attempt: (run) => run,
    set() {},
    applyPrefs() {},
    sky: { invoke: async (...args) => invoked.push(args) },
  };
  const page = (local, selected = false) => {
    const prefs = { live: { local, selected } };
    const found = new Function(
      "prefs",
      ...Object.keys(stubs),
      code + "return openJevPage();",
    )(prefs, ...Object.values(stubs));
    const flat = found.flat().filter(Boolean);
    return {
      text: flat.filter((each) => typeof each === "string").join("\n"),
      buttons: flat.filter((each) => each.button),
      toggles: flat.filter((each) => each.toggle),
    };
  };
  const local = {
    runtime: true,
    enoughMemory: true,
    state: "idle",
    server: "stopped",
    needs: { memory: 4, storage: 2 },
    license: "Apache-2.0",
    done: 0,
    total,
  };
  const names = (shown) => shown.buttons.map((each) => each.button);
  // The size and the license are on screen before anything can download.
  const fresh = page(local);
  assert.match(fresh.text, /928 MB from huggingface\.co · Apache-2\.0/);
  assert.deepEqual(names(fresh), ["Download 928 MB"]);
  fresh.buttons[0].click();
  assert.deepEqual(invoked, [["onejev", "download"]]);
  assert.deepEqual(names(page({ ...local, state: "getting" })), [
    "Cancel download",
  ]);
  assert.match(page({ ...local, state: "space" }).text, /enough free space/);
  const ready = { ...local, state: "ready" };
  assert.deepEqual(names(page(ready)), ["Use OpenJev"]);
  assert.deepEqual(names(page(ready, true)), []);
  assert.equal(page(ready, true).toggles.length, 1);
  assert.deepEqual(names(page({ ...ready, server: "failed" }, true)), [
    "Try again",
  ]);
  assert.deepEqual(names(page({ ...local, runtime: false })), []);
  assert.deepEqual(names(page({ ...local, enoughMemory: false })), []);
});
