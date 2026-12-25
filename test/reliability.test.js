// Editable annotations, task state, named apps, popups and WhatsApp targets.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const annotations = require("../app/annotations");
const semantic = require("../app/semantic");
const { Task } = require("../app/task");
const { Guard } = require("../app/controls/guard");
const { controlMap } = require("../app/controls/map");
const { local, validate, validateModel, appName } = require("../app/commands");
const { openWindowsApp } = require("../app/windows-apps");
const { Gemini } = require("../app/gemini");
const { defaults } = require("../app/providers");

function board({ visible = () => true } = {}) {
  let shown = [];
  const pins = new annotations.Pins({
    draw: async ({ step }) => {
      if (!visible(step)) return false;
      shown.push(step.text);
      return true;
    },
    erase: () => (shown = []),
    wipe: () => (shown = []),
  });
  const create = (text, x = 100) =>
    pins.create({ action: "label", text, x, y: 100 });
  return { pins, create, shown: () => shown };
}
const parse = (text) => annotations.parse(text, { active: true });

test("annotations are created, listed, updated and deleted by ID", async () => {
  const { pins, create, shown } = board();
  const { ok, id } = await create("You 2-1 Me");
  assert.equal(ok, true);
  assert.deepEqual(pins.list(), [
    { id, shape: "label", text: "You 2-1 Me", x: 100, y: 100 },
  ]);
  const moved = await pins.update({ id, x: 400, text: "You 2-2 Me" });
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.pinned[0], {
    id,
    shape: "label",
    text: "You 2-2 Me",
    x: 400,
    y: 100,
  });
  assert.deepEqual(shown(), ["You 2-2 Me"]);
  assert.equal((await pins.update({ id, shape: "box" })).ok, false);
  assert.equal(
    (await pins.update({ id, shape: "box", w: 100, h: 50 })).ok,
    true,
  );
  assert.equal((await pins.remove({ id: "nope" })).ok, false);
  assert.equal((await pins.remove({ id })).ok, true);
  assert.equal(pins.active, false);
  assert.deepEqual(shown(), []);
});

test("a spoken score change edits the pinned scoreboard", async () => {
  const { pins, create, shown } = board();
  await create("Scoreboard 2-1");
  await create("Rock paper scissors");
  const command = parse("I won, change the score to 3-1.");
  assert.deepEqual(command, { action: "score", value: "3-1" });
  assert.equal(pins.handles(command), true);
  assert.equal(await pins.run(command), "Annotation updated.");
  assert.deepEqual(shown(), ["Scoreboard 3-1", "Rock paper scissors"]);
  // It survives a redraw, such as after a screen change.
  assert.equal(await pins.redraw(), true);
  assert.deepEqual(shown(), ["Scoreboard 3-1", "Rock paper scissors"]);
});

test("with several matches it asks instead of guessing", async () => {
  const { pins, create, shown } = board();
  await create("Home 1-0");
  await create("Away 0-1");
  assert.match(await pins.run(parse("change the score to 2-0")), /Which one/);
  assert.match(await pins.run(parse("remove marker")), /More than one.*Which/);
  assert.match(await pins.run(parse("delete that marker")), /Which one/);
  assert.deepEqual(shown(), ["Home 1-0", "Away 0-1"]);
  assert.equal(
    await pins.run(parse("delete the away marker")),
    "Annotation removed.",
  );
  assert.deepEqual(shown(), ["Home 1-0"]);
  assert.equal(await pins.run(parse("unpin this")), "Annotation removed.");
  assert.equal(pins.active, false);
});

test("remove, delete and clear commands are recognised locally", () => {
  for (const input of [
    "remove marker",
    "delete that marker",
    "Remove the marker, please.",
    "unpin this",
    "delete the scoreboard marker",
  ])
    assert.equal(annotations.parse(input)?.action, "delete", input);
  for (const input of [
    "clear annotations",
    "remove all markers",
    "delete the marks",
    "clear all labels",
  ])
    assert.equal(annotations.parse(input)?.action, "clear", input);
  // Without a pinned mark, these are about an app.
  for (const input of ["delete the label", "change the score to 3-1"])
    assert.equal(annotations.parse(input), null, input);
  assert.equal(parse("delete the file"), null);
});

test("a change that can't be shown is reported and taken back", async () => {
  const { pins, create, shown } = board({
    visible: (step) => step.text !== "bad",
  });
  const { id } = await create("good");
  const result = await pins.update({ id, text: "bad" });
  assert.equal(result.ok, false);
  assert.match(result.message, /Couldn’t show/);
  assert.equal(result.pinned[0].text, "good");
  assert.deepEqual(shown(), ["good"]);
  assert.equal((await create("bad")).ok, false);
  assert.equal(pins.list().length, 1);
});

const id = (letter) => letter.repeat(64);
const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
const control = (key, role, name, x, y, width = 80, height = 40) => ({
  id: id(key),
  role,
  name,
  x,
  y,
  width,
  height,
});
const search = control("a", "textbox", "Text box", 50, 80, 250);
const compose = control("b", "textbox", "Text box", 350, 920, 500);
const link = control("c", "link", "Send", 500, 850);
const send = control("d", "button", "Send", 880, 920);
const frame = { x: 0, y: 0, w: 1000, h: 1000 };
const map = (...controls) =>
  controlMap({ window: id("w"), controls }, bounds, true);

test("the message box and Send are told apart from links and search", () => {
  const items = map(search, link, compose, send);
  assert.equal(semantic.composeBox(items, frame).item.top, 920);
  assert.equal(semantic.sendButton(items, frame).item.role, "button");
  assert.match(
    semantic.composeBox(map(search), frame).why,
    /No message box is visible/,
  );
  assert.match(
    semantic.sendButton(map(compose, link), frame).why,
    /No Send button/,
  );
});

test("popups are closed only with a button that agrees to nothing", () => {
  const button = (key, name, x = 400, y = 500) =>
    control(key, "button", name, x, y);
  const pick = (...controls) => semantic.popupButton(map(...controls), frame);
  assert.equal(
    pick(button("a", "Set as default"), button("b", "Not now", 600)).item.name,
    "Not now",
  );
  // A default prompt is never answered with OK, or a window's own Close.
  assert.ok(
    pick(button("a", "Set as default"), button("b", "OK", 600)).why,
    "OK",
  );
  assert.equal(pick(button("a", "OK")).item.name, "OK");
  assert.ok(pick(button("a", "Close", 900, 5)).why);
  assert.match(
    pick(button("a", "OK"), button("b", "Cancel", 600)).why,
    /question/,
  );
  assert.ok(pick(button("a", "OK"), button("b", "Close", 600)).why);
});

// A small window that changes as its buttons are pressed.
function app({ front = "WhatsApp.exe", views, approve = async () => true }) {
  let view = 0;
  const events = [],
    reports = [];
  const current = () => views[view];
  const same = (target) =>
    current().controls.some((c) => c.id === target.control.id);
  const guard = new Guard({
    bounds: () => bounds,
    front: () => ({ id: front }),
    access: {
      close() {},
      focus: async () => ({ window: id("w"), frame: bounds, field: null }),
      run: async (method, target) => {
        if (method === "snapshot")
          return { window: id("w"), controls: current().controls };
        if (method === "matches") return same(target);
        events.push("press " + target.control.name);
        view++;
        return true;
      },
    },
    read: async () => "view" + view,
    patchMatches: (a, b) => a === b,
    approve: async (proposal) => {
      events.push("ask " + proposal.kind);
      return approve();
    },
    delay: async () => {},
    report: (...args) => reports.push(args),
  });
  // Stands in for the executor: it goes through the guard like any click.
  const dispatch = async (steps) => {
    for (const [i, step] of steps.entries()) {
      const before = await guard.before(step, async () => {}, {
        next: steps[i + 1],
      });
      if (before.pressed) continue;
      events.push(step.action);
      // Focusing a box changes nothing to see. Text does.
      if (step.action === "type") view++;
    }
    guard.unverified = false;
    return "";
  };
  const call = async (steps) => {
    const image = "view" + view;
    guard.saw(image, guard.hands());
    await guard.observe(image);
    const run = guard.bind(image, dispatch);
    const said = await run(validate(steps));
    return { said, unsent: run.unsent() };
  };
  return { call, events, reports, guard };
}
const step = (text) => ({ action: "target", text, effect: "none" });

test("a WhatsApp message is written, verified, sent and verified", async () => {
  const chat = app({
    views: [
      { controls: [search, compose] }, // before the text
      { controls: [search, compose, send] }, // text is in
      { controls: [search, compose] }, // sent
    ],
  });
  const written = await chat.call([
    step("message box"),
    { action: "type", text: "on my way", effect: "none" },
  ]);
  assert.match(written.said, /Verified: the message box changed/);
  const sent = await chat.call([step("send")]);
  assert.match(sent.said, /Verified: the Send button is gone/);
  assert.deepEqual(chat.events, [
    "ask null",
    "click",
    "ask null",
    "type",
    "ask send",
    "press Send",
  ]);
});

test("sending keeps the confirmation, and a refusal sends nothing", async () => {
  const chat = app({
    views: [{ controls: [compose, send] }],
    approve: async () => false,
  });
  await assert.rejects(chat.call([step("send")]), /Action cancelled/);
  assert.deepEqual(chat.events, ["ask send"]);
});

test("missing targets and the wrong app fail safely", async () => {
  for (const [options, why] of [
    [{ views: [{ controls: [compose] }] }, /No Send button/],
    [{ front: "chrome.exe", views: [{ controls: [send] }] }, /not the window/],
  ]) {
    const chat = app(options);
    const { said, unsent } = await chat.call([step("send")]);
    assert.match(said, why);
    assert.match(said, /Nothing was sent/);
    assert.equal(unsent, true);
    assert.deepEqual(chat.events, []);
    assert.equal(chat.reports[0][1], false);
  }
});

test("a stale target is not pressed, and is found anew", async () => {
  const views = [{ controls: [compose, send] }, { controls: [compose] }];
  const chat = app({ views });
  let stale = true;
  const run = chat.guard.access.run;
  chat.guard.access.run = async (method, target) =>
    method === "matches" && stale ? false : run(method, target);
  assert.match((await chat.call([step("send")])).said, /changed before/);
  assert.deepEqual(chat.events, []);
  stale = false;
  assert.match((await chat.call([step("send")])).said, /Verified/);
});

test("a send that can't be confirmed counts against the retry budget", async () => {
  const chat = app({
    views: [{ controls: [compose, send] }, { controls: [compose, send] }],
  });
  const { said } = await chat.call([step("send")]);
  assert.match(said, /Could not confirm that the message was sent/);
  assert.match(said, /Do not press Send again/);
  assert.deepEqual(
    chat.reports.map((r) => r[1]),
    [false],
  );
});

test("a default-browser prompt is declined and checked to be gone", async () => {
  const makeDefault = control("e", "button", "Set as default", 400, 500);
  const notNow = control("f", "button", "Not now", 600, 500);
  const page = app({
    front: "chrome.exe",
    views: [{ controls: [makeDefault, notNow] }, { controls: [] }],
  });
  // An empty page still has a window frame but nothing to read.
  page.guard.access.run = ((run) => async (method, target) => {
    const result = await run(method, target);
    if (method === "snapshot" && !result.controls.length)
      result.controls = [link];
    return result;
  })(page.guard.access.run);
  const { said } = await page.call([step("close popup")]);
  assert.match(said, /Verified: the popup is closed/);
  assert.equal(page.events.at(-1), "press Not now");
});

test("a target step takes no coordinates and nothing else along", () => {
  for (const steps of [
    [{ ...step("send"), x: 1, y: 1 }],
    [step("send"), { action: "press", text: "enter", effect: "send" }],
    [{ action: "wait", effect: "none" }, step("send")],
    [step("anything")],
  ])
    assert.throws(() => validate(steps), /Unsupported action/);
  validateModel([{ action: "mark_delete", id: "m1", effect: "none" }]);
});

test("task state bounds retries, keeps the goal and reports completion", () => {
  const task = new Task();
  task.begin("send Sam a WhatsApp saying hi");
  assert.equal(task.note(), "");
  const click = [{ action: "click" }];
  task.record("click", true);
  assert.equal(task.refuse(click), "");
  for (let i = 0; i < 2; i++) task.record("click", false);
  assert.match(task.note(), /Sam.*Unconfirmed in a row: 2 of 3/);
  assert.equal(task.refuse(click), "");
  task.record("click", false, "no Send button");
  assert.match(task.refuse(click), /3 steps.*no Send button/);
  assert.equal(task.refuse([{ action: "mark_list" }]), "");
  task.finish();
  assert.equal(task.status, "blocked");
  // The block ends with its request.
  assert.equal(task.refuse(click), "");
  task.begin("next");
  task.record("type", true);
  task.finish();
  assert.equal(task.status, "completed");
});

test("Zen and Chrome never stand in for each other", () => {
  for (const name of ["Zen", "Zen Browser", "zen.exe", "Zen Browser.exe"])
    assert.equal(appName(name), "zen", name);
  for (const name of ["Chrome", "Google Chrome"])
    assert.equal(appName(name), "chrome", name);
  assert.deepEqual(local("open Zen Browser.exe", "en", "win32"), {
    action: "open",
    text: "zen",
  });
  const task = new Task();
  task.begin("open Zen and check my mail");
  for (const text of ["chrome", "browser", "edge"])
    assert.match(task.refuse([{ action: "open", text }]), /was not opened/);
  assert.equal(task.refuse([{ action: "open", text: "zen" }]), "");
  task.begin("open the browser");
  assert.equal(task.refuse([{ action: "open", text: "chrome" }]), "");
});

test("Zen opens only its own program, and a missing Zen opens nothing", async () => {
  const env = {
    ProgramFiles: "C:\\Program Files",
    LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
  };
  const runs = [];
  const run = (file) => {
    runs.push(file);
    const child = new EventEmitter();
    child.unref = () => {};
    process.nextTick(() => child.emit("spawn"));
    return child;
  };
  for (const root of [env.ProgramFiles, env.LOCALAPPDATA]) {
    const file = root + "\\Zen Browser\\zen.exe";
    assert.equal(
      await openWindowsApp("zen", { env, run, exists: (f) => f === file }),
      "zen.exe",
    );
  }
  assert.ok(runs.every((file) => file.endsWith("zen.exe")));
  await assert.rejects(
    openWindowsApp("zen", {
      env,
      run: assert.fail,
      exists: (f) => /chrome/.test(f),
    }),
    (e) => e.notInstalled === "Zen Browser",
  );
});

class Socket extends EventEmitter {
  readyState = 0;
  sent = [];
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(json) {
    this.sent.push(JSON.parse(json));
  }
  message(event) {
    this.emit("message", Buffer.from(JSON.stringify(event)));
  }
  close() {
    this.readyState = 3;
  }
}
async function live(t, options) {
  const actions = [],
    answers = [],
    errors = [];
  const image = "data:image/jpeg;base64,eA==";
  const bot = new Gemini(
    "google-test",
    {
      provider: "gemini",
      model: defaults.gemini,
      frame: async () => image,
      arm() {},
      cancel() {},
      status() {},
      done: (s) => answers.push(s),
      error: (s) => errors.push(s),
      act: async (steps) => (actions.push(steps), "Executed"),
      ...options,
    },
    Socket,
  );
  t.after(() => bot.close());
  const ready = bot.voiceReady();
  bot.ws.open();
  bot.ws.message({ setupComplete: {} });
  await ready;
  await bot.ask("go");
  const call = async (callId, steps) => {
    bot.ws.message({
      toolCall: {
        functionCalls: [{ id: callId, name: "desktop", args: { steps } }],
      },
    });
    await flush();
    await flush();
  };
  const outputs = () =>
    bot.ws.sent
      .flatMap((m) => m.toolResponse?.functionResponses ?? [])
      .map((r) => r.response.output);
  return { bot, call, outputs, actions, answers, errors };
}

test("an unsupported shortcut goes back to the model, not into a popup", async (t) => {
  const { call, outputs, actions, errors } = await live(t);
  const bad = [{ action: "press", text: "alt+f4", effect: "none" }];
  await call("1", bad);
  assert.deepEqual([actions, errors], [[], []]);
  assert.match(outputs()[0], /Nothing ran.*Unsupported shortcut.*close popup/);
  await call("2", [{ action: "press", text: "escape", effect: "none" }]);
  assert.equal(actions.length, 1);
});

test("the correction is bounded", async (t) => {
  const { call, errors } = await live(t);
  const bad = [{ action: "press", text: "f13", effect: "none" }];
  for (const callId of ["1", "2", "3"]) await call(callId, bad);
  assert.deepEqual(errors, ["Unsupported shortcut"]);
});

test("an annotation command never becomes a click, and the answer is the real one", async (t) => {
  const answer = "Annotation removed.";
  const { bot, call, outputs, actions, answers } = await live(t, {
    annotate: (text, turn) =>
      text === "go" || text === "remove marker"
        ? (turn.annotation = Promise.resolve(answer))
        : null,
    heard: (_, turn) => turn.annotation,
  });
  bot.turn.heard = "remove marker";
  await call("1", [{ action: "click", x: 1, y: 1, effect: "none" }]);
  assert.deepEqual(actions, []);
  assert.match(outputs()[0], /did this itself: Annotation removed/);
  bot.ws.message({ serverContent: { turnComplete: true } });
  bot.ws.message({
    serverContent: {
      outputTranscription: { text: "I clicked it away." },
      turnComplete: true,
    },
  });
  await flush();
  assert.deepEqual(answers, [answer]);
});

test("the app wires pins, task state and targets into the one model loop", () => {
  const main = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../app/main.js"),
    "utf8",
  );
  for (const wired of [
    /annotationIntent\(text\)\?\.action === "pin" \? null/,
    /report: \(action, ok, why\) => task\.record/,
    /pins\.describe\(\)/,
    /task\.refuse\(steps\)/,
    /task\.finish\(false\)/,
    /a\.startsWith\("mark_"\)/,
    /error\.notInstalled/,
  ])
    assert.match(main, wired);
});
