// Long requests, app checks, pausing and talking over a reply.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const { Task, carry, wantsMessage } = require("../app/task");
const { observeApp, appEvidence } = require("../app/app-state");
const semantic = require("../app/semantic");
const { Gemini } = require("../app/gemini");
const { Speaker } = require("../app/tts");
const { defaults } = require("../app/providers");

const goal = "open WhatsApp and text myself hello";

test("only a clear request to send a WhatsApp message is pushed on", () => {
  for (const text of [
    goal,
    "send Sam a WhatsApp saying hi",
    "message my own chat on whatsapp",
    "打开WhatsApp给我自己发消息",
  ])
    assert.ok(wantsMessage(text), text);
  for (const text of [
    "open WhatsApp",
    "read my WhatsApp messages",
    "check WhatsApp for a message from Sam",
    "draft a WhatsApp text to Sam but don't send it",
    "send the report by email",
  ])
    assert.ok(!wantsMessage(text), text);
});

test("a message request goes on in bounded steps and keeps its goal", () => {
  const task = new Task();
  task.begin(goal);
  task.record("open", false);
  assert.match(task.carryOn("I opened WhatsApp."), /marked \(You\)/);
  // Words that Opensky sends itself never replace the goal.
  task.begin(carry + ". Next: something");
  task.hear(carry + " again");
  assert.equal(task.goal, goal);
  assert.ok(task.carryOn("Done"));
  assert.equal(task.carryOn("Done"), "", "two reminders for one stage");
  task.record("target message box", true);
  assert.match(task.carryOn("Typed."), /use target "send" once/);
  // Send was used. Nothing asks for it again, confirmed or not.
  task.attempt([{ action: "click", effect: "send" }]);
  assert.equal(task.carryOn("Hm"), "");
  assert.ok(task.unsent());
  task.record("target send", true);
  assert.ok(!task.unsent());
});

test("a question keeps the goal for the answer", () => {
  const task = new Task();
  task.begin("send Sam a WhatsApp");
  assert.equal(task.carryOn("What should I say?"), "");
  task.finish(true, "What should I say?");
  task.begin("say I’m late");
  assert.match(task.goal, /send Sam a WhatsApp.*I’m late/);
  task.finish(true, "Which chat?");
  // A new request can come in pieces.
  task.begin("op");
  task.hear("open the calculator");
  assert.equal(task.goal, "open the calculator");
  task.begin("send Sam a WhatsApp");
  task.finish(true, "What should I say?");
  task.begin("open calculator");
  assert.equal(task.goal, "open calculator");
});

test("after a reminder or a pause nothing is typed or sent twice", () => {
  const send = [{ action: "click", effect: "send" }];
  const type = [{ action: "type", text: "hello" }];
  const task = new Task();
  task.begin(goal);
  task.wrote("hello");
  task.attempt(send);
  assert.equal(task.refuse(type), "");
  task.resume();
  assert.match(task.refuse(type), /already typed/);
  assert.match(task.refuse(send), /Never send twice/);
  assert.match(
    task.refuse([{ action: "press", text: "enter" }]),
    /Never send twice/,
  );
  assert.equal(task.goal, goal);
  task.begin("send it again");
  assert.equal(task.refuse(send), "");
});

test("Gemini Live goes on after it only opened WhatsApp, in the same turn", async (t) => {
  class Socket extends EventEmitter {
    readyState = 0;
    sent = [];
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
  const task = new Task();
  task.begin(goal);
  const actions = [];
  const answers = [];
  const errors = [];
  const bot = new Gemini(
    "google-test",
    {
      provider: "gemini",
      model: defaults.gemini,
      frame: async () => "data:image/jpeg;base64,eA==",
      arm() {},
      cancel() {},
      status() {},
      done: (s) => answers.push(s),
      error: (s) => errors.push(s),
      act: async (steps) => {
        actions.push(steps);
        const [{ action }] = steps;
        task.record(action, true);
        if (action === "type") task.record("target message box", true);
        if (steps[0].effect === "send") task.record("target send", true);
        return "Executed";
      },
      carryOn: (reply) => task.carryOn(reply),
    },
    Socket,
  );
  t.after(() => bot.close());
  const ready = bot.voiceReady();
  bot.ws.readyState = 1;
  bot.ws.emit("open");
  bot.ws.message({ setupComplete: {} });
  await ready;
  await bot.ask("go");
  const settle = async () => {
    for (let i = 0; i < 4; i++) await flush();
  };
  let id = 0;
  const round = async (step, reply) => {
    bot.ws.message({
      toolCall: {
        functionCalls: [
          { id: "c" + ++id, name: "desktop", args: { steps: [step] } },
        ],
      },
    });
    await settle();
    bot.ws.message({ serverContent: { turnComplete: true } });
    bot.ws.message({
      serverContent: { outputTranscription: { text: reply } },
    });
    bot.ws.message({ serverContent: { turnComplete: true } });
    await settle();
  };
  const reminders = () =>
    bot.ws.sent.filter((m) => JSON.stringify(m).includes(carry)).length;
  // The only app this can open on every system stands in for WhatsApp.
  await round(
    { action: "open", text: "browser", effect: "none" },
    "I opened WhatsApp.",
  );
  assert.deepEqual(answers, []);
  assert.equal(reminders(), 1);
  await round({ action: "type", text: "hello", effect: "none" }, "Typed.");
  assert.deepEqual(answers, []);
  assert.equal(reminders(), 2);
  await round(
    { action: "click", x: 900, y: 900, effect: "send" },
    "Sent and checked.",
  );
  assert.deepEqual(answers, ["Sent and checked."]);
  assert.equal(reminders(), 2);
  assert.equal(actions.length, 3);
  assert.deepEqual(errors, []);

  // Pausing closes the connection and keeps what lets the chat go on.
  bot.handle = "resume-1";
  const first = bot.ws;
  bot.pause();
  assert.equal(first.readyState, 3);
  assert.equal(bot.handle, "resume-1");
  assert.equal(bot.closed, undefined);
  const again = bot.connect();
  bot.ws.readyState = 1;
  bot.ws.emit("open");
  assert.match(JSON.stringify(bot.ws.sent[0]), /resume-1/);
  bot.ws.message({ setupComplete: {} });
  await again;
  // Part way through a turn, the next connection starts fresh.
  await bot.ask("go");
  bot.pause();
  assert.equal(bot.handle, null);
  assert.equal(bot.turn, null);
});

const frame = { x: 0, y: 0, w: 1000, h: 1000 };
function fakeGuard(looks, id = "WhatsApp.exe") {
  let look = 0;
  return {
    front: () => ({ id }),
    map: async () => looks[Math.min(look++, looks.length - 1)],
    focused: async () => ({ frame }),
    signal: new AbortController().signal,
    delay: async () => {},
    looks: () => look,
  };
}
const items = (list, boxes = []) => Object.assign([...list], { boxes });

test("one missing look at the window doesn’t stop a named target", async () => {
  const box = { left: 100, top: 900, w: 600, h: 40 };
  const guard = fakeGuard([items([]), items([], [box])]);
  assert.equal((await semantic.settle(guard, "message box")).item, box);
  assert.equal(guard.looks(), 2);
  const gone = fakeGuard([items([])]);
  assert.match(
    (await semantic.settle(gone, "message box")).why,
    /can’t be read/,
  );
  assert.equal(gone.looks(), 3);
});

test("a popup is looked for again before it is reported", async () => {
  const button = {
    role: "button",
    name: "Not now",
    left: 400,
    top: 500,
    w: 100,
    h: 30,
  };
  const text = { role: "text", name: "Hi", left: 1, top: 100, w: 10, h: 10 };
  const guard = fakeGuard([items([text]), items([button])], "zen.exe");
  assert.equal((await semantic.settle(guard, "close popup")).item, button);
});

test("an opened app is verified, only visible, or only launched", async () => {
  const signal = new AbortController().signal;
  const delay = async () => {};
  let looks = 0;
  const state = (front, visible) =>
    observeApp({
      inFront: () => front(),
      visible: () => visible,
      delay,
      signal,
      looks: 3,
    });
  assert.equal(await state(() => ++looks > 2, false), "verified");
  assert.equal(await state(() => false, true), "visible");
  assert.equal(await state(() => false, false), "launched");
  assert.match(appEvidence("Zen", "visible"), /not verified.*another app/);
});

test("talking over a reply cuts it off, its own echo doesn’t", () => {
  let now = 0;
  const changes = [];
  const speaker = new Speaker({
    send() {},
    now: () => now,
    changed: (value) => changes.push(value),
  });
  const sound = (amplitude) =>
    Buffer.from(new Int16Array(320).fill(amplitude).buffer);
  speaker.say("A long reply", "en");
  const hear = (amplitude, blocks) => {
    let cut = false;
    for (let i = 0; i < blocks; i++)
      cut = speaker.interrupts(sound(amplitude)) || cut;
    return cut;
  };
  assert.equal(hear(900, 100), false, "the echo of the reply");
  assert.equal(hear(8000, 10), false, "a knock");
  hear(900, 1);
  assert.equal(hear(8000, 15), true);
  speaker.cancel();
  assert.deepEqual(changes, [true, false]);
  assert.equal(speaker.interrupts(sound(8000)), false);
  // Silent while the room settles, then the microphone is back.
  const bytes = sound(8000);
  assert.notDeepEqual(speaker.filter(bytes), bytes);
  now = 1000;
  assert.equal(speaker.filter(bytes), bytes);
});
