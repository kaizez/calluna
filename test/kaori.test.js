const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Kaori, parse, answer, clean, limits } = require("../app/kaori");

function file(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kaori-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return path.join(folder, "kaori-context.json");
}

test("a fresh install knows Jellyfin and Folia", (t) => {
  const context = new Kaori(file(t)).context();
  assert.match(context, /- jellyfin: .*media server/);
  assert.match(context, /- folia: .*homelab/);
  assert.match(context, /not a request/);
  assert.doesNotMatch(context, /:\/\//);
});

test("saves, recalls, lists and forgets, also after a restart", (t) => {
  const path = file(t);
  const store = new Kaori(path);
  assert.equal(store.save("Wiki", "the team notes tab"), "saved");
  // Windows has no such permission bits. The folder is the person’s own.
  if (process.platform !== "win32")
    assert.equal(fs.statSync(path).mode & 0o077, 0);
  const again = new Kaori(path);
  assert.deepEqual(again.recall("wiki"), [["wiki", "the team notes tab"]]);
  assert.match(answer(again, { action: "list" }).text, /wiki: the team/);
  assert.equal(again.forget("wiki"), true);
  assert.equal(again.forget("wiki"), false);
  assert.deepEqual(new Kaori(path).recall("wiki"), []);
});

test("a forgotten shipped entry stays forgotten until saved again", (t) => {
  const path = file(t);
  assert.equal(new Kaori(path).forget("folia"), true);
  const again = new Kaori(path);
  assert.doesNotMatch(again.context(), /folia/);
  again.save("folia", "my reading app");
  assert.match(new Kaori(path).context(), /folia: my reading app/);
});

test("credentials, keys and transcripts are never stored", (t) => {
  const path = file(t);
  const store = new Kaori(path);
  for (const meaning of [
    "password hunter2",
    "the api key is abc",
    "sk-proj-abcdefgh12345678",
    "ghp_abcdefghijklmnop1234",
    "a8F3kd92LsmQ0pZx7Vb1Ty6Ur4",
    "first line\nsecond line",
    "x".repeat(limits.meaning + 1),
  ])
    assert.equal(store.save("thing", meaning), "refused", meaning);
  assert.equal(fs.existsSync(path), false);
});

test("addresses lose sign-in details, queries and fragments", () => {
  assert.equal(
    clean("nas", "at https://me:pw@nas.example/web?x=1#frag, upstairs")[1],
    "at https://nas.example/web, upstairs",
  );
});

test("a file edited by hand is checked again and the list stays bounded", (t) => {
  const path = file(t);
  const saved = { bad: "password hunter2", ok: "fine" };
  for (let i = 0; i < 100; i++) saved["item " + i] = "value";
  fs.writeFileSync(path, JSON.stringify({ saved }));
  const store = new Kaori(path);
  assert.equal(store.saved.has("bad"), false);
  assert.equal(store.saved.size, limits.entries);
  assert.equal(store.save("one more", "value"), "full");
  fs.writeFileSync(path, "not json");
  assert.match(new Kaori(path).context(), /jellyfin/);
});

test("only commands that start with Kaori are taken", () => {
  for (const request of [
    "open Jellyfin",
    "open Folia",
    "remember that the meeting is at noon",
    "forget it",
    "list my files",
    "kaorin list",
  ])
    assert.equal(parse(request), null, request);
  assert.deepEqual(parse("Kaori, remember wiki means team notes"), {
    action: "save",
    name: "wiki",
    meaning: "team notes",
  });
  assert.deepEqual(parse("kaori recall folia?"), {
    action: "recall",
    name: "folia",
  });
  assert.deepEqual(parse("kaori forget folia"), {
    action: "forget",
    name: "folia",
  });
  assert.deepEqual(parse("kaori list"), { action: "list" });
  assert.deepEqual(parse("kaori speech off"), { action: "speech", on: false });
  assert.deepEqual(parse("kaori"), { action: "help" });
});

test("opening Jellyfin or Folia still goes to the AI", () => {
  const { local } = require("../app/commands");
  assert.ok(!local("open jellyfin", "en", "win32"));
  assert.ok(!local("open folia", "en", "win32"));
});
