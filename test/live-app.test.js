// The live agent as the app runs it, with a scripted model and no desktop.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter, once } = require("node:events");
const {
  setImmediate: tick,
  setTimeout: delay,
} = require("node:timers/promises");
const { LiveController } = require("../app/live-controller");
const { createObserver, greys, share } = require("../app/live-observe");
const { Ears } = require("../app/live-ears");
const liveConfig = require("../app/live-config");
const { chatModel, chatReply, proposals } = require("../app/decision-model");
const { gated, careful } = require("../app/live-desktop");
const { Guard } = require("../app/controls/guard");
const { Gemini } = require("../app/gemini");
const { fakeModel } = require("./fixtures/fake-decision-model");
const { fakeLlama } = require("./fixtures/fake-llama");

async function until(check, what = "condition") {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await delay(5);
  }
  assert.fail("Waited for " + what);
}
const act = (action, more = {}, args = {}) => ({
  status: "act",
  action,
  arguments: { effect: "none", ...args },
  ...more,
});
const inFront = (app) => ({ type: "foreground", app });
const openNotes = act(
  "open",
  { precondition: inFront("desktop"), expected_result: inFront("notes") },
  { text: "notes" },
);
const typeHello = act(
  "type",
  {
    precondition: inFront("notes"),
    expected_result: { type: "visible", name: "Saved" },
  },
  { text: "hello" },
);

// A desktop that is only data, and an executor that asks as the app's does.
function harness(t, script, { model, confirm = () => true } = {}) {
  const desktop = { app: "desktop", controls: [], picture: 0 };
  const sent = [],
    asked = [],
    events = [];
  const scripted = fakeModel(...script);
  const controller = new LiveController({
    model: model === undefined ? () => scripted : model,
    observe: async () => [
      { type: "app", foreground: desktop.app },
      { type: "uia", full: true, elements: desktop.controls },
      { type: "frame", hash: "p" + desktop.picture, changed: 0.5 },
    ],
    execute: async ([step]) => {
      if (gated(step)) {
        asked.push(step.action);
        if (!confirm(step)) throw Error("Action cancelled");
      }
      sent.push(step.action);
      if (step.action === "open") desktop.app = "notes";
      if (step.action === "type") {
        desktop.controls = [{ id: "s", role: "button", name: "Saved" }];
      }
      desktop.picture++;
      return { sent: true, result: "" };
    },
    on: {
      finished: (type) => events.push(type),
      interrupted: (reason) => events.push("interrupted " + reason),
    },
  });
  t.after(() => controller.end());
  return { controller, model: scripted, desktop, sent, asked, events };
}

test("unfinished words open an app, and typing waits and asks", async (t) => {
  const h = harness(t, [openNotes, typeHello, typeHello, { status: "done" }]);
  h.controller.hear("open notes", { utterance: 1 });
  await until(() => h.sent.length === 1, "the early step");
  assert.deepEqual(h.sent, ["open"]);
  // The model asks to type while the words are unfinished. Nothing goes out.
  await until(() => h.model.requests.length >= 2, "the next decision");
  await h.controller.agent.idle();
  assert.deepEqual(h.sent, ["open"]);
  assert.deepEqual(h.asked, []);
  h.controller.hear("open notes and type hello", { final: true, utterance: 1 });
  await until(() => h.events.includes("done"), "done");
  assert.deepEqual(h.sent, ["open", "type"]);
  assert.deepEqual(h.asked, ["type"]);
  const last = h.model.requests.at(-1).state;
  assert.equal(last.last_result.outcome, "verified");
  assert.equal(h.controller.view().goal, "open notes and type hello");
});

test("a “no” stops the request without another try", async (t) => {
  const h = harness(t, [typeHello, typeHello], { confirm: () => false });
  h.desktop.app = "notes";
  h.controller.hear("type hello", { final: true });
  await until(() => h.events.length, "the answer");
  assert.deepEqual(h.events, ["interrupted Action cancelled"]);
  assert.deepEqual(h.sent, []);
  await delay(400);
  assert.deepEqual(h.asked, ["type"]);
});

test("a change on the screen wakes the next decision", async (t) => {
  const h = harness(t, [{ status: "wait" }, openNotes, { status: "done" }]);
  h.desktop.app = "loading";
  h.controller.hear("open notes when it’s ready", { final: true });
  await until(() => h.model.requests.length === 1, "the first decision");
  await delay(50);
  assert.equal(h.model.requests.length, 1);
  h.desktop.app = "desktop";
  await until(() => h.events.includes("done"), "done");
  assert.deepEqual(h.sent, ["open"]);
});

test("pause keeps the request, and resume carries it on", async (t) => {
  const h = harness(t, [{ status: "wait" }, openNotes, { status: "done" }]);
  h.controller.hear("open notes", { final: true });
  await until(() => h.model.requests.length === 1, "a decision");
  assert.equal(h.controller.pause(), true);
  h.desktop.picture++;
  await delay(1200);
  assert.equal(h.model.requests.length, 1);
  assert.equal(h.controller.view().goal, "open notes");
  assert.equal(h.controller.view().paused, "Paused");
  assert.deepEqual(h.events, []);
  h.controller.resume();
  await until(() => h.events.includes("done"), "done");
  assert.deepEqual(h.sent, ["open"]);
  h.controller.cancel();
  assert.equal(h.controller.view().goal, "");
});

test("without a model nothing is heard, looked at or done", async (t) => {
  let looks = 0;
  const h = harness(t, [openNotes], { model: () => null });
  h.controller.observe = async () => (looks++, []);
  assert.equal(h.controller.hear("open notes", { final: true }), false);
  h.controller.setListening(true);
  await delay(30);
  assert.equal(looks, 0);
  assert.deepEqual(h.sent, []);
});

test("a model that fails is shown and given up on", async (t) => {
  const broken = {
    decide: async () => {
      throw Error("The decision model returned 500.");
    },
  };
  const h = harness(t, [], { model: () => broken });
  h.controller.hear("open notes", { final: true });
  await until(() => h.events.includes("blocked"), "blocked");
  assert.match(h.controller.view().error, /500/);
  assert.deepEqual(h.sent, []);
});

test("words that go on while the model decides don't spoil a safe step", async (t) => {
  let release;
  const h = harness(t, [
    () => new Promise((resolve) => (release = () => resolve(openNotes))),
  ]);
  h.controller.hear("open notes", { utterance: 1 });
  await until(() => release, "the decision");
  h.controller.hear("open notes and then", { utterance: 1 });
  release();
  await until(() => h.sent.length === 1, "the step");
});

test("unfinished words can't end a request or ask about it", async (t) => {
  const h = harness(t, [{ status: "ask", reason: "Which one?" }]);
  h.controller.hear("open", { utterance: 1 });
  await until(() => h.model.requests.length === 1, "the decision");
  await h.controller.agent.idle();
  assert.deepEqual(h.events, []);
});

test("pause drops words that hadn't finished", async (t) => {
  const h = harness(t, [{ status: "wait" }]);
  h.controller.hear("open no", { utterance: 1 });
  assert.equal(h.controller.pause(), false);
  assert.equal(h.controller.view().goal, "");
});

test("a pause stops a look that is already under way", async (t) => {
  let release, alive;
  const h = harness(t, [{ status: "wait" }]);
  h.controller.observe = async (options) => {
    alive = options.alive;
    await new Promise((resolve) => (release = resolve));
    return [];
  };
  h.controller.hear("open notes", { final: true });
  await until(() => release, "a look");
  assert.equal(alive(), true);
  h.controller.pause();
  assert.equal(alive(), false);
  release();
});

const reply = (content, more = {}) => ({
  choices: [{ message: { content }, ...more }],
});
const wait = { proposals: [{ status: "wait", confidence: 1 }] };

test("a chat reply is read only if it's the one JSON object", () => {
  assert.deepEqual(chatReply(reply(JSON.stringify(wait))), wait);
  assert.deepEqual(
    chatReply(reply("```json\n" + JSON.stringify(wait) + "\n```")),
    wait,
  );
  assert.deepEqual(
    chatReply(reply([{ type: "text", text: JSON.stringify(wait) }])),
    wait,
  );
  for (const body of [
    {},
    reply(null),
    reply("I will click Save."),
    reply("Sure: " + JSON.stringify(wait)),
    reply(JSON.stringify(wait), { finish_reason: "length" }),
    reply(JSON.stringify({ proposals: [], note: "x" })),
    reply("[1]"),
  ])
    assert.throws(() => chatReply(body));
  assert.throws(() =>
    proposals(chatReply(reply('{"proposals":[{"status":"act"}]}'))),
  );
});

test("a chat model gets the state and its key, at its own address", async () => {
  const calls = [];
  const request = async (address, init) => {
    calls.push({ address, ...init });
    return new Response(JSON.stringify(reply(JSON.stringify(wait))));
  };
  const model = chatModel({
    url: "http://127.0.0.1:11434/v1",
    model: "small",
    key: "test-key",
    request,
  });
  assert.deepEqual(await model.decide({ state: { goal: "hi" } }), wait);
  const [call] = calls;
  assert.equal(call.address, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(call.redirect, "error");
  assert.equal(call.headers.Authorization, "Bearer test-key");
  const body = JSON.parse(call.body);
  assert.equal(body.model, "small");
  assert.equal(JSON.parse(body.messages[1].content).state.goal, "hi");
  assert.throws(() => chatModel({ url: "http://example.com/v1", model: "x" }));
});

test("a saved model key belongs to one address", () => {
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from("sealed:" + text),
    decryptString: (data) => data.toString().slice(7),
  };
  const save = (config, input) =>
    liveConfig.saveDecision(config, input, storage);
  const first = save(
    {},
    { url: "https://a.example/v1", format: "openai", model: "m", key: "k" },
  );
  assert.ok(!JSON.stringify(first).includes('"k"'));
  const read = (config, env = {}) =>
    liveConfig.decisionSettings(config, storage, env);
  assert.equal(read(first).key, "k");
  const same = { url: "https://a.example/v1", format: "openai", model: "n" };
  assert.equal(read(save(first, same)).key, "k");
  assert.equal(
    read(save(first, { ...same, url: "https://b.example/v1" })).key,
    "",
  );
  assert.equal(read(save(first, { url: "", format: "openai" })), null);
  assert.throws(() => save({}, { ...same, model: "" }));
  assert.throws(() => save({}, { ...same, url: "http://a.example/v1" }));
  assert.throws(() => save({}, { ...same, format: "other" }));
  const env = {
    OPENSKY_DECISION_URL: "http://127.0.0.1:9100/decide",
    OPENSKY_DECISION_KEY: "secret",
  };
  const taken = liveConfig.takeDecisionEnvironment(env);
  assert.equal(env.OPENSKY_DECISION_KEY, undefined);
  assert.deepEqual(
    [read(first, taken).source, read(first, taken).format],
    ["environment", "proposals"],
  );
});

test("some steps ask whatever “Ask before” says", () => {
  const step = (action, more) => ({ action, effect: "none", ...more });
  assert.ok(gated(step("type", { text: "a" })));
  assert.ok(gated(step("press", { text: "enter" })));
  assert.ok(gated(step("target", { text: "send" })));
  assert.ok(gated(step("scroll", { effect: "delete" })));
  assert.ok(!gated(step("press", { text: "tab" })));
  assert.ok(!gated(step("open", { text: "notes" })));
  assert.ok(careful(step("click"), null));
  assert.ok(careful(step("click"), { name: "Shut down" }));
  assert.ok(!careful(step("click"), { name: "Downloads" }));
  const guard = new Guard({
    reviewMode: () => "never",
    careful: () => true,
    access: { close() {} },
  });
  assert.equal(guard.asks(step("click"), { name: "Restart" }, null), true);
});

test("the observer reports changes, not pictures", async () => {
  const bitmap = Buffer.alloc(64 * 36 * 4);
  const observer = createObserver({
    front: () => ({ id: "notes.exe" }),
    controls: async () => ({
      complete: true,
      items: [
        {
          role: "button",
          name: "Save",
          x: 10,
          y: 20,
          w: 30,
          h: 40,
          target: { control: { id: "a" } },
        },
      ],
    }),
    focus: async () => ({ field: { id: "f" } }),
    frame: async () => "data:image/jpeg;base64,x",
    thumbnail: () => ({ bitmap, width: 1000, height: 800 }),
  });
  const first = await observer.observe();
  assert.deepEqual(
    first.map(({ type }) => type),
    ["app", "frame", "uia", "value"],
  );
  assert.ok(!JSON.stringify(first).includes("data:image"));
  assert.equal(first[2].elements[0].name, "Save");
  assert.equal((await observer.observe())[1].changed, 0);
  bitmap.fill(200);
  assert.equal((await observer.observe())[1].changed, 1);
  const masked = greys(bitmap, 64, 36, [{ x: 0, y: 0, w: 1, h: 1 }]);
  assert.equal(share(Buffer.alloc(64 * 36), masked), 0);
});

test("local speech sends unfinished words, then finished ones", async () => {
  const heard = [];
  let id = 0;
  const ears = new Ears({
    recognize: async () => "open notes",
    heard: (text, more) => heard.push({ text, ...more }),
    next: () => ++id,
    working: () => false,
  });
  const block = (level) => {
    const data = Buffer.alloc(960);
    for (let i = 0; i < data.length; i += 2) data.writeInt16LE(level, i);
    return data;
  };
  for (let i = 0; i < 30; i++) ears.audio(block(4000));
  await until(() => heard.length, "unfinished words");
  assert.deepEqual(heard[0], {
    text: "open notes",
    final: false,
    utterance: 1,
  });
  for (let i = 0; i < 80; i++) {
    ears.audio(block(0));
    await tick();
  }
  assert.deepEqual(heard.at(-1), {
    text: "open notes",
    final: true,
    utterance: 1,
  });
  ears.close();
});

test("Gemini Live as ears hears, and runs none of its calls", () => {
  const heard = [],
    sent = [];
  let id = 0;
  const client = Object.create(Gemini.prototype);
  Object.assign(client, {
    direct: true,
    ears: {
      next: () => ++id,
      heard: (text, more) => heard.push({ text, ...more }),
    },
    wire: { results: (results) => results },
    send: (message) => sent.push(message),
    act: () => assert.fail("acted"),
  });
  client.overhear({ transcript: "open " });
  client.overhear({ transcript: "notes" });
  client.overhear({
    calls: [{ id: "1", name: "desktop", args: { steps: [] } }],
  });
  client.overhear({ done: true });
  assert.deepEqual(heard, [
    { text: "open ", final: false, utterance: 1 },
    { text: "open notes", final: false, utterance: 1 },
    { text: "open notes", final: true, utterance: 1 },
  ]);
  assert.match(sent[0].response.output, /^Nothing ran/);
});

// main.js with a stand-in Electron, to prove the wiring: who gets a request,
// and that a live step meets the same question as any other.
async function loadApp(t, { live, script, settings = {}, oneJev }) {
  const requests = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      requests.push(JSON.parse(body));
      const next = script.shift() ?? { status: "wait" };
      response.end(
        JSON.stringify({ proposals: [{ confidence: 0.9, ...next }] }),
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  function stub(name, exports) {
    const id = require.resolve(name);
    const original = require.cache[id];
    require.cache[id] = { loaded: true, exports };
    t.after(() => {
      if (original) require.cache[id] = original;
      else delete require.cache[id];
    });
  }
  const ipcMain = new EventEmitter();
  ipcMain.handle = () => {};
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1000, height: 800 },
    scaleFactor: 1,
  };
  stub("electron", {
    ipcMain,
    app: {
      commandLine: { appendSwitch() {} },
      requestSingleInstanceLock: () => false,
      quit() {},
      on() {},
    },
    nativeImage: {
      createFromDataURL: () => ({
        resize: () => ({ toBitmap: () => Buffer.alloc(64 * 36 * 4) }),
        getSize: () => ({ width: 1000, height: 800 }),
      }),
    },
    globalShortcut: { isRegistered: () => true, unregister() {} },
    screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
      getDisplayMatching: () => ({ ...display, workArea: display.bounds }),
      screenToDipRect: (_, rect) => rect,
      dipToScreenRect: (_, rect) => rect,
      screenToDipPoint: (point) => point,
    },
    systemPreferences: { isTrustedAccessibilityClient: () => true },
  });
  stub("../app/updates", { Updates: class {} });
  const driver = {
    typing: () => false,
    cursorPixels: () => ({ x: 0, y: 0 }),
    // Windows asks which window is in front before it takes a picture.
    active: () => "notes:42",
  };
  driver.monitorPixels = (rect) => rect;
  stub("../app/native", driver);
  stub("../app/linux", { linux: () => driver });
  stub("../app/controls/platform", {
    platformAccess: () => ({
      close() {},
      run: async () => ({ window: "w", controls: [] }),
    }),
  });
  const questions = [];
  stub("../app/controls/review", {
    approve: async (proposal) => {
      questions.push(proposal.step.action);
      return false;
    },
    reviewing: () => false,
    reviewCount: () => 0,
    patchMatches: (before, after) => before === after,
  });
  stub("../app/controls/front", {
    ...require("../app/controls/front"),
    frontApp: () => ({ id: "notes", name: "Notes", pid: 42 }),
    frontWindow: () => "notes:42",
    keepFront: () => ({ stop() {} }),
  });
  stub("../app/providers", {
    takeProviderEnvironment: () => ({}),
    availableKey: () => "chatgpt",
    readKey: () => "",
    modelSettings: () => ({}),
    reviewLevel: () => "never",
    slots: {},
  });
  const conversation = [];
  stub("../app/codex", {
    Subscription: class {
      async ask(text) {
        conversation.push(text);
      }
      interrupt() {}
      close() {}
    },
  });
  const ends = [],
    spoken = [];
  const webContents = {
    mainFrame: {},
    send(_channel, name, data) {
      if (name === "end") ends.push(data);
      if (name === "speak") spoken.push(data.text);
      if (name === "media")
        queueMicrotask(() =>
          ipcMain.emit(
            "result",
            { sender: webContents, senderFrame: webContents.mainFrame },
            data.id,
            "data:image/jpeg;base64,x",
          ),
        );
    },
  };
  const bar = {
    webContents,
    isDestroyed: () => false,
    isFocused: () => false,
    isVisible: () => false,
  };
  const main = require.resolve("../app/main");
  // With OneJev there is no address at all.
  const env = oneJev
    ? {}
    : {
        OPENSKY_DECISION_URL:
          "http://127.0.0.1:" + server.address().port + "/decide",
      };
  compileFunction(
    fs.readFileSync(main, "utf8") +
      `
      bar=fakeBar;
      visibility={park(){},restore(){},review(){}};
      refreshSettings=()=>{};
      config={liveAgent:live,...fakeSettings};
      oneJev=fakeOneJev;
      fakeBar.hear=liveHeard;
      fakeBar.quit=()=>{stop();liveMode.end();live=null;clearTimeout(idleTimer)};
    `.replace("config={liveAgent:live,", "config={liveAgent:fakeLive,"),
    [
      "require",
      "__dirname",
      "fakeBar",
      "process",
      "fakeLive",
      "fakeSettings",
      "fakeOneJev",
    ],
    { filename: main },
  )(
    createRequire(main),
    path.dirname(main),
    bar,
    Object.create(process, { env: { value: env } }),
    live,
    settings,
    oneJev,
  );
  t.after(() => bar.quit());
  const [command] = ipcMain.listeners("command");
  const type = (text) =>
    command({ sender: webContents, senderFrame: webContents.mainFrame }, text);
  return { type, bar, requests, conversation, questions, ends, spoken };
}

test("in the app, a typed request goes to the live model and asks first", async (t) => {
  const copy = act("copy_region", {}, { x: 10, y: 10, w: 100, h: 100 });
  const app = await loadApp(t, { live: true, script: [copy, copy] });
  await app.type("copy that corner of the screen");
  await until(() => app.ends.length, "the end");
  assert.deepEqual(app.conversation, []);
  assert.equal(app.requests[0].state.goal, "copy that corner of the screen");
  // “Never ask” doesn't carry over to the live model, and a “no” ends it.
  assert.deepEqual(app.questions, ["copy_region"]);
  assert.equal(app.ends.at(-1).text, "Not done. Nothing else was sent.");
  await delay(300);
  assert.equal(app.requests.length, 1);
});

test("in the app, unfinished speech runs a safe step through the pipeline", async (t) => {
  const app = await loadApp(t, {
    live: true,
    script: [act("wait"), { status: "wait" }, { status: "done" }],
  });
  app.bar.hear("wait a", { final: false, utterance: 1 });
  await until(() => app.requests.length >= 2, "the step and the next look");
  assert.equal(app.requests[1].state.last_result.outcome, "sent");
  assert.equal(app.requests[1].state.speech_final, false);
  assert.deepEqual(app.questions, []);
  app.bar.hear("wait a moment", { final: true, utterance: 1 });
  await until(() => app.ends.length, "the end");
  assert.equal(app.ends.at(-1).kind, "done");
  assert.deepEqual(app.conversation, []);
});

test("in the app, live agent off leaves requests with the AI", async (t) => {
  const app = await loadApp(t, { live: false, script: [] });
  await app.type("describe this picture");
  await until(() => app.conversation.length, "the AI");
  assert.deepEqual(app.requests, []);
});

test("in the app, a finished live request is silent unless asked for", async (t) => {
  const quiet = await loadApp(t, { live: true, script: [{ status: "done" }] });
  await quiet.type("is it saved");
  await until(() => quiet.ends.length, "the end");
  assert.deepEqual(quiet.spoken, []);
  const spoken = await loadApp(t, {
    live: true,
    script: [{ status: "done" }],
    settings: { liveAcknowledge: true },
  });
  await spoken.type("is it saved");
  await until(() => spoken.spoken.length, "the reply");
  assert.deepEqual(spoken.spoken, ["Done"]);
});

test("in the app, a question is read aloud and never holds up the next step", async (t) => {
  const app = await loadApp(t, {
    live: true,
    script: [
      { status: "ask", reason: "Which file?" },
      act("wait"),
      { status: "done" },
    ],
  });
  await app.type("open the file");
  await until(() => app.spoken.length, "the question");
  assert.deepEqual(app.spoken, ["Which file?"]);
  // The voice never says it finished. The next request runs all the same.
  await app.type("the second one");
  await until(() => app.ends.length === 2, "the end");
  assert.equal(app.ends.at(-1).kind, "done");
});

test("in the app, OneJev takes a request with no address set up", async (t) => {
  const llama = fakeLlama(() => "nothing:");
  const original = globalThis.fetch;
  globalThis.fetch = llama.request;
  t.after(() => (globalThis.fetch = original));
  let usable = true;
  const app = await loadApp(t, {
    live: true,
    script: [],
    settings: { decision: { format: "onejev" } },
    oneJev: {
      usable: () => usable,
      start: llama.server,
      state: () => ({}),
      stop() {},
      close() {},
    },
  });
  await app.type("is it saved");
  await until(() => app.ends.length, "the end");
  assert.equal(app.ends.at(-1).kind, "done");
  assert.ok(llama.calls.some((each) => each.path === "/completion"));
  assert.deepEqual(app.requests, []);
  assert.deepEqual(app.conversation, []);
  // Removed or unable to run: the AI gets requests as it always did.
  usable = false;
  await app.type("describe this picture");
  await until(() => app.conversation.length, "the AI");
});
