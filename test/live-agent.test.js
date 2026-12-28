const test = require("node:test");
const assert = require("node:assert/strict");
const { LiveAgent } = require("../app/live-agent");
const { LiveState, limits } = require("../app/live-state");
const { fakeModel } = require("./fixtures/fake-decision-model");

const button = { id: "b1", role: "button", name: "Save", x: 500, y: 500 };
const banner = { id: "s1", role: "text", name: "Saved" };
const save = { type: "visible", name: "Save" };
const saved = { type: "visible", name: "Saved" };
const click = (extra = {}) => ({
  status: "act",
  action: "click",
  arguments: { x: 500, y: 500, effect: "none" },
  precondition: save,
  expected_result: saved,
  ...extra,
});
const scroll = (dy = 300) => ({
  status: "act",
  action: "scroll",
  arguments: { dy, effect: "none" },
  precondition: { type: "foreground", app: "editor" },
  expected_result: { type: "changed" },
});

// A loop with a clock the test turns, and a desktop that only takes notes.
function setup(script = [], options = {}) {
  let now = 1000;
  const sent = [],
    events = [];
  const model = fakeModel(...script);
  const agent = new LiveAgent({
    model,
    clock: () => now,
    execute: async (steps) => {
      sent.push(steps);
      events.push("execute");
    },
    onEvent: ({ type }) => events.push(type),
    ...options,
  });
  const see = (...elements) =>
    agent.observe({ type: "uia", full: true, elements });
  const look = (hash = "a") => {
    agent.observe({ type: "app", foreground: "editor" });
    agent.observe({ type: "frame", hash, changed: 0.5 });
    see(button);
  };
  const pass = (ms) => (now += ms);
  return { agent, model, sent, events, see, look, pass };
}
const say = async (agent, words, options = { final: true }) => {
  agent.hear(words, options);
  await agent.idle();
};

test("observe, decide, act and observe happen in that order", async () => {
  const { agent, sent, events, see, look } = setup([click()]);
  look();
  await say(agent, "save the sample");
  assert.deepEqual(sent, [
    [{ action: "click", x: 500, y: 500, effect: "none" }],
  ]);
  assert.equal(agent.state.status, "idle");
  assert.equal(agent.state.pending.step.action, "click");
  // Nothing else is decided until the result is seen.
  see(button, { id: "n", name: "Other" });
  await agent.idle();
  assert.equal(sent.length, 1);
  see(button, banner);
  await agent.idle();
  assert.equal(agent.state.pending, null);
  assert.equal(agent.state.lastResult.outcome, "verified");
  assert.deepEqual(
    events.filter((e) => ["action", "execute", "verified"].includes(e)),
    ["action", "execute", "verified"],
  );
});

test("state lasts across observations and stays bounded", () => {
  const state = new LiveState(() => 5000);
  state.want("sample goal", true);
  state.apply({ type: "app", foreground: "editor" });
  state.apply({
    type: "uia",
    full: true,
    elements: [{ ...button, value: "private text" }],
  });
  state.apply({
    type: "frame",
    hash: "data:image/jpeg;base64,AAAA",
    image: "data:image/jpeg;base64,AAAA",
    changed: 0.4,
  });
  state.apply({ type: "value", key: "download", value: "running" });
  for (let i = 0; i < 500; i++) {
    state.apply({ type: "value", key: "download", value: "at " + i });
    state.note("sample", "x".repeat(1000));
  }
  const snapshot = state.snapshot();
  assert.equal(snapshot.goal, "sample goal");
  assert.equal(snapshot.app.foreground, "editor");
  assert.equal(snapshot.screen.values.download, "at 499");
  assert.ok(state.history.length <= limits.history);
  assert.ok(snapshot.recent_changes.length <= limits.changes);
  assert.doesNotMatch(JSON.stringify(snapshot), /data:image|private text/);
  // A copy can't change what is known.
  snapshot.screen.controls[0].name = "Delete";
  assert.equal(state.elements.get("b1").name, "Save");
  state.apply({
    type: "uia",
    full: true,
    elements: Array.from({ length: 200 }, (_, i) => ({ id: "e" + i })),
  });
  assert.equal(state.elements.size, limits.elements);
  // With controls left out, a missing one can't be called gone.
  assert.equal(state.test({ type: "gone", name: "Save" }), null);
});

test("repeats are coalesced, deltas apply and old news is dropped", () => {
  let now = 1000;
  const state = new LiveState(() => now);
  const listing = { type: "uia", full: true, elements: [button], at: 900 };
  assert.equal(state.apply(listing), true);
  assert.equal(state.apply(listing), false);
  assert.equal(state.apply({ type: "uia", added: [banner], at: 950 }), true);
  assert.equal(state.apply({ type: "uia", removed: ["s1"], at: 960 }), true);
  assert.equal(state.apply({ type: "uia", added: [banner], at: 100 }), false);
  assert.equal(state.apply({ type: "uia", removed: 5, added: {} }), false);
  assert.deepEqual([...state.elements.keys()], ["b1"]);
  assert.equal(state.apply({ type: "frame", hash: "a", changed: 1 }), true);
  assert.equal(state.apply({ type: "frame", hash: "a", changed: 1 }), false);
  assert.equal(
    state.apply({ type: "frame", hash: "b", changed: 0.0001 }),
    false,
  );
  // Another app's controls are forgotten.
  state.apply({ type: "app", foreground: "editor" });
  state.apply({ type: "app", foreground: "browser" });
  assert.equal(state.elements.size, 0);
  assert.equal(state.test({ type: "gone", name: "Save" }), null);
});

test("unfinished words get only one easy step of each kind", async () => {
  const { agent, model, sent, look, see } = setup([
    click(),
    scroll(300),
    scroll(600),
    scroll(300),
    scroll(300),
    click(),
  ]);
  look();
  await say(agent, "sav", { final: false });
  assert.equal(model.requests[0].state.partial_speech, "sav");
  assert.equal(model.requests[0].state.speech_final, false);
  assert.equal(sent.length, 0, "A click waits for the finished words.");
  await say(agent, "scroll", { final: false });
  assert.equal(sent.length, 1);
  look("b");
  await agent.idle();
  await say(agent, "scroll dow", { final: false });
  await say(agent, "scroll down", { final: true });
  assert.equal(sent.length, 1, "Changing words don't repeat the step.");
  see(button);
  await say(agent, "save it");
  assert.equal(sent.length, 2);
});

test("a correction of the same utterance doesn't start over", async () => {
  const { agent, sent, look } = setup([click(), click()]);
  look();
  await say(agent, "save", { final: true, utterance: 1 });
  await say(agent, "save it", { final: true, utterance: 1 });
  assert.equal(sent.length, 1);
  assert.equal(agent.state.pending.step.action, "click");
});

test("a step is refused when it isn't safe to send", async () => {
  const cases = [
    [click({ confidence: 0.3 }), "low_confidence"],
    [
      click({ precondition: { type: "visible", name: "Missing" } }),
      "precondition_unmet",
    ],
    [click({ target: { name: "Delete" } }), "precondition_unmet"],
    [click({ expected_result: save }), "nothing_to_verify"],
    [click({ arguments: { x: 1, y: 1 } }), "rejected"],
    [click({ action: "shell" }), "rejected"],
  ];
  for (const [proposal, why] of cases) {
    const { agent, sent, events, look } = setup([proposal]);
    look();
    await say(agent, "sample");
    assert.equal(sent.length, 0, why);
    assert.ok(events.includes(why), why + ": " + events);
  }
});

test("old observations are never acted on", async () => {
  let asked = 0;
  const old = setup([click(), click()], { refresh: () => void asked++ });
  old.look();
  old.pass(60000);
  await say(old.agent, "save");
  assert.equal(old.sent.length, 0);
  assert.equal(asked, 1);
  // The same screen, seen again, is enough to decide once more.
  old.look();
  await old.agent.idle();
  assert.equal(old.sent.length, 1);

  // The screen changed while the model was thinking.
  let moved;
  const late = setup([
    () => {
      moved.see(button, banner);
      return click();
    },
  ]);
  moved = late;
  late.look();
  await say(late.agent, "save");
  assert.equal(late.sent.length, 0);
  assert.ok(late.events.includes("stale_decision"));

  // The picture changed, so a point on the old one is no good.
  let painted;
  const point = setup([
    () => {
      painted.agent.observe({ type: "frame", hash: "z", changed: 0.3 });
      return click();
    },
  ]);
  painted = point;
  point.look();
  await say(point.agent, "save");
  assert.equal(point.sent.length, 0);
  assert.ok(point.events.includes("stale_observation"));
});

test("an unconfirmed step is never replayed and retries are bounded", async () => {
  const other = (x) =>
    click({ arguments: { x, y: 500, effect: "none" }, confidence: 0.9 });
  const { agent, sent, events, look, see, pass } = setup(
    [click(), click(), other(100), other(900), other(300)],
    { retryBudget: 3 },
  );
  look();
  await say(agent, "save");
  for (let i = 0; i < 6; i++) {
    pass(6000);
    look("f" + i);
    see(button, { id: "n" + i, name: "n" });
    await agent.idle();
  }
  assert.deepEqual(
    sent.map(([step]) => step.x),
    [500, 100, 900],
  );
  assert.ok(events.includes("not_repeated"));
  assert.equal(agent.state.status, "blocked");
  assert.equal(agent.state.retries.used, 3);
});

test("time alone gives up on a result that never shows", async () => {
  const { agent, look, pass } = setup([click()]);
  look();
  await say(agent, "save");
  pass(4999);
  agent.tick();
  assert.equal(agent.state.pending.step.action, "click");
  pass(1);
  agent.tick();
  await agent.idle();
  assert.equal(agent.state.pending, null);
  assert.equal(agent.state.lastResult.outcome, "unconfirmed");
});

test("observations that arrive together lead to one decision", async () => {
  const { agent, model, look } = setup();
  await say(agent, "sample");
  look();
  await agent.idle();
  assert.equal(model.requests.length, 2);
});

test("a step the pipeline didn't send counts and isn't sent again", async () => {
  const sent = [];
  const { agent, look, see } = setup([click(), click()], {
    execute: async (steps) => {
      sent.push(steps);
      return { sent: false };
    },
  });
  look();
  await say(agent, "save");
  see(button, { id: "n", name: "n" });
  await agent.idle();
  assert.equal(sent.length, 1);
  assert.equal(agent.state.lastResult.outcome, "not_sent");
});

test("a failure in the pipeline pauses until a person resumes", async () => {
  let tries = 0;
  const { agent, look, see } = setup([click(), click()], {
    execute: async () => {
      tries++;
      throw Error("Paused · You took control");
    },
  });
  look();
  await say(agent, "save");
  look("b");
  see(button);
  await agent.idle();
  assert.equal(tries, 1);
  assert.equal(agent.state.paused, "Paused · You took control");
  agent.resume();
  look("c");
  await agent.idle();
  assert.equal(tries, 1, "The same click isn't tried again.");
});

test("pause stops deciding, and resume needs a new look", async () => {
  let release;
  const { agent, model, sent, look, see } = setup([
    () => new Promise((resolve) => (release = resolve)),
    click(),
    click(),
  ]);
  look();
  agent.hear("save", { final: true });
  await new Promise(setImmediate);
  agent.pause();
  release({ proposals: [{ confidence: 1, ...click() }] });
  await agent.idle();
  see(button, banner);
  agent.hear("another request", { final: true });
  await agent.idle();
  assert.equal(sent.length, 0);
  assert.equal(model.requests.length, 1);
  assert.equal(agent.state.goal, "save");
  assert.equal(agent.sampleIn(), null);
  agent.resume();
  await agent.idle();
  assert.equal(sent.length, 0, "What was seen before the pause is gone.");
  look("b");
  await agent.idle();
  assert.equal(sent.length, 1);
});

test("cancel and end call off a step and a late reply", async () => {
  let signal, finish;
  const running = setup([click()], {
    execute: (_, options) => {
      signal = options.signal;
      return new Promise((resolve) => (finish = resolve));
    },
  });
  running.look();
  running.agent.hear("save", { final: true });
  await new Promise(setImmediate);
  running.agent.cancel();
  assert.equal(signal.aborted, true);
  finish();
  await running.agent.idle();
  assert.equal(running.agent.state.goal, "");
  assert.equal(running.agent.state.pending, null);

  // A model that never answers doesn't hold the loop.
  const silent = setup([() => new Promise(() => {})]);
  silent.look();
  silent.agent.hear("save", { final: true });
  await new Promise(setImmediate);
  silent.agent.end();
  await silent.agent.idle();
  assert.equal(silent.sent.length, 0);
  assert.equal(silent.agent.state.goal, "");
  assert.equal(silent.agent.state.elements.size, 0);
  silent.agent.hear("save", { final: true });
  await silent.agent.idle();
  assert.equal(silent.model.requests.length, 1);
});

test("a watch waits for what the model described", async () => {
  const wait = {
    status: "wait",
    watch: {
      condition: { type: "value", key: "download", equals: "complete" },
      note: "download",
    },
  };
  const { agent, model, events } = setup([
    wait,
    { status: "wait" },
    { status: "done" },
  ]);
  await say(agent, "tell me when it’s here");
  assert.equal(agent.state.watches.length, 1);
  assert.equal(agent.sampleIn(), 1000);
  agent.observe({ type: "value", key: "download", value: "running" });
  await agent.idle();
  assert.equal(events.includes("watch_triggered"), false);
  agent.observe({ type: "value", key: "download", value: "complete" });
  await agent.idle();
  assert.ok(events.includes("watch_triggered"));
  assert.equal(agent.state.watches.length, 0);
  assert.equal(model.requests.at(-1).state.history.at(-1).detail, "download");
  assert.equal(agent.state.status, "done");
});

test("a watch needs a new observation, expires and can be cleared", () => {
  let now = 1000;
  const state = new LiveState(() => now);
  const listing = { type: "uia", full: true, elements: [button] };
  state.apply(listing);
  const condition = { type: "visible", name: "save" };
  state.watch({ condition, ttlMs: 500 });
  assert.deepEqual(state.checkWatches(), [], "Old news doesn't count.");
  state.apply(listing);
  assert.equal(state.checkWatches()[0].type, "watch_triggered");
  state.watch({ condition: { type: "visible", name: "Never" }, ttlMs: 500 });
  now += 501;
  assert.equal(state.checkWatches()[0].type, "watch_expired");
  const id = state.watch({ condition });
  assert.equal(state.unwatch(id), true);
  for (let i = 0; i < 20; i++) state.watch({ condition });
  assert.equal(state.watches.length, limits.watches);
  state.unwatch();
  assert.equal(state.watches.length, 0);
});
