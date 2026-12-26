// The user's own WhatsApp chat is open, but the controls don't name the box.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Task } = require("../app/task");
const { Guard } = require("../app/controls/guard");
const { validate } = require("../app/commands");

const id = (letter) => letter.repeat(64);
const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
const goal = "open WhatsApp and text myself hello";
const complaint =
  "Still no response, leh. The self-chat hasn’t opened, and I haven’t sent anything. Could you open it for me?";
const control = (key, role, name, x, y, width = 80, height = 40) => ({
  id: id(key),
  role,
  name,
  x,
  y,
  width,
  height,
});
const box = control("b", "textbox", "Text box", 350, 920, 500);
const send = control("d", "button", "Send", 880, 920);
const mic = control("e", "button", "Voice message", 920, 920, 60, 40);
const attach = control("f", "button", "Attach", 300, 920, 40, 40);
const field = { x: 350, y: 920, width: 500, height: 40 };

// A window whose controls never list the message box, as in the report.
// `focusable` is whether clicking the box gives it the keyboard.
function app({
  front = "WhatsApp.Root.exe",
  controls = () => [attach, mic],
  focusable = true,
  approve = async () => true,
} = {}) {
  let view = 0,
    keys = null;
  const events = [];
  const task = new Task();
  task.begin(goal);
  const guard = new Guard({
    bounds: () => bounds,
    front: () => ({ id: front }),
    access: {
      close() {},
      focus: async () => ({ window: id("w"), frame: bounds, field: keys }),
      run: async (method) =>
        method === "snapshot"
          ? { window: id("w"), controls: controls(view) }
          : true,
    },
    read: async () => "view" + view,
    patchMatches: (a, b) => a === b,
    approve: async (proposal) => {
      events.push("ask " + proposal.step.action);
      return approve(proposal);
    },
    delay: async () => {},
    report: (...args) => task.record(...args),
  });
  // Like the executor, it passes on what the guard saw after each step.
  const dispatch = async (steps) => {
    task.attempt(steps);
    const said = [];
    for (const [i, step] of steps.entries()) {
      await guard.before(step, async () => {}, { next: steps[i + 1] });
      events.push(step.action);
      if (step.action === "click" && focusable)
        keys = { id: id("k"), ...field };
      if (step.action === "type") view++;
      const seen = await guard.after(step, steps[i + 1], {
        arrived: true,
        settle: true,
        hand: { at: performance.now(), own: {} },
      });
      said.push(seen);
      if (guard.unverified) break;
    }
    return said.filter(Boolean).join(" ");
  };
  const call = async (steps) => {
    const image = "view" + view;
    guard.saw(image, guard.hands());
    await guard.observe(image);
    const run = guard.bind(image, dispatch);
    const said = await run(validate(steps));
    return { said, unsent: run.unsent() };
  };
  return { call, events, task, guard };
}
const target = (extra = {}) => ({
  action: "target",
  text: "message box",
  effect: "none",
  chat: "self",
  ...extra,
});
const write = (extra) => [
  target(extra),
  { action: "type", text: "hello", effect: "none" },
];
const at = { x: 600, y: 940 };

test("a failed box lookup keeps the self-chat and says so truthfully", async () => {
  const chat = app();
  const { said, unsent } = await chat.call(write());
  assert.equal(unsent, true);
  assert.deepEqual(chat.events, []);
  assert.match(said, /not found by name/);
  assert.match(said, /does not show that the chat is closed/);
  assert.match(said, /x and y/);
  assert.doesNotMatch(said, /Open the chat first/);
  assert.equal(chat.task.chat, true);
  assert.equal(chat.task.status, "active");
  assert.match(chat.task.note(), /the self-chat is open/);
  assert.equal(
    chat.task.truthful(complaint),
    "The self-chat is open; the message has not been typed.",
  );
});

test("a box that is pointed at gets the keyboard, then text, after both questions", async () => {
  const chat = app();
  await chat.call(write());
  const { said } = await chat.call(write(at));
  assert.deepEqual(chat.events, ["ask click", "click", "ask type", "type"]);
  assert.match(said, /do not type it again/);
  assert.equal(chat.task.focus, true);
  assert.equal(chat.task.entered, true);
  assert.equal(chat.task.drafted, false);
  assert.equal(chat.task.sent, false);
  assert.match(chat.task.next(), /do not type it again/);
});

test("with controls back after typing, the draft is verified and can be sent", async () => {
  const chat = app({
    controls: (view) => (view === 1 ? [box, send] : view ? [box] : []),
  });
  const { said } = await chat.call(write(at));
  assert.match(said, /Verified: the message box changed/);
  assert.equal(chat.task.drafted, true);
  assert.match(chat.task.next(), /target "send" once/);
});

test("nothing is typed when the keyboard can't be shown to be in the box", async () => {
  const chat = app({ focusable: false });
  const first = await chat.call(write(at));
  assert.match(first.said, /did not put the keyboard/);
  assert.equal(chat.task.status, "active");
  await chat.call(write({ x: 700, y: 940 }));
  assert.ok(!chat.events.includes("type"));
  assert.equal(chat.events.filter((e) => e === "click").length, 2);
  assert.equal(chat.task.status, "failed");
  assert.equal(
    chat.task.blocker,
    "the self-chat is open; the message box is visible; focus could not be obtained after bounded recovery.",
  );
  assert.match(chat.task.truthful(complaint), /^The self-chat is open/);
  assert.match(chat.task.refuse(write(at)), /Nothing was done/);
});

test("a spot that failed is not clicked again", async () => {
  const chat = app({ focusable: false });
  await chat.call(write(at));
  const { said, unsent } = await chat.call(write(at));
  assert.equal(unsent, true);
  assert.match(said, /already failed/);
  assert.equal(chat.events.filter((e) => e === "click").length, 1);
  assert.match(
    chat.task.blocker,
    /self-chat is open.*focus could not be obtained/,
  );
});

test("lookups alone have their own bound, which leaves room to point", async () => {
  const chat = app();
  for (let i = 0; i < 4; i++) await chat.call(write());
  assert.equal(chat.task.status, "active");
  await chat.call(write());
  assert.equal(chat.task.status, "failed");
  assert.match(chat.task.blocker, /self-chat is open.*not pointed at/);
});

test("a point is refused off the box, on a button and outside WhatsApp", async () => {
  for (const [options, point] of [
    [{}, { x: 600, y: 100 }],
    [{}, { x: 950, y: 940 }],
    [{ front: "chrome.exe" }, at],
  ]) {
    const chat = app(options);
    const { unsent } = await chat.call(write(point));
    assert.equal(unsent, true);
    assert.deepEqual(chat.events, []);
  }
  // Two boxes are ambiguous, and a point does not settle that.
  const second = control("c", "textbox", "Text box", 350, 800, 500);
  const chat = app({ controls: () => [box, second] });
  assert.match((await chat.call(write(at))).said, /More than one box/);
  assert.deepEqual(chat.events, []);
});

test("saying no to the question still types nothing", async () => {
  const chat = app({ approve: async () => false });
  await assert.rejects(chat.call(write(at)), /Action cancelled/);
  assert.deepEqual(chat.events, ["ask click"]);
});

test("a point only goes with a message box and the text for it", () => {
  assert.ok(validate(write(at)));
  for (const steps of [
    [target(at)],
    write({ x: 600 }),
    [target({ ...at, text: "send" })],
  ])
    assert.throws(() => validate(steps), /Unsupported action/);
});

test("the request goes on from the open chat instead of starting again", () => {
  const task = new Task();
  task.begin(goal);
  task.attempt([{ action: "wait", chat: "self" }]);
  task.record("target message box", false);
  const more = task.carryOn(complaint);
  assert.match(more, /already seen open/);
  assert.match(more, /do not open WhatsApp or search/);
  assert.doesNotMatch(more, /open WhatsApp if it is not in front/);
  assert.equal(task.goal, goal);
  assert.equal(task.chat, true);
  // A real question is still left for the person.
  assert.equal(task.carryOn("Which chat should I use?"), "");
  assert.equal(task.carryOn("Could you tell me what to open with?"), "");
  // Once reminded often enough, asking is allowed and the state stays.
  assert.ok(task.carryOn(complaint));
  assert.equal(task.carryOn(complaint), "");
  task.finish(true, complaint);
  task.begin("it is open already");
  assert.equal(task.chat, true);
  assert.match(task.goal, /text myself hello.*open already/);
});

test("a reply is only corrected when the chat was seen open", () => {
  const task = new Task();
  task.begin(goal);
  assert.equal(task.truthful(complaint), null);
  task.saw([{ chat: "self" }]);
  for (const reply of [
    "The self-chat has not been opened.",
    "I couldn’t open your self-chat.",
  ])
    assert.match(task.truthful(reply), /self-chat is open/, reply);
  assert.equal(task.truthful("Sent. The chat is open."), null);
  task.begin("open calculator");
  assert.equal(task.chat, false);
});

// The reported screen: WhatsApp in front, the self-chat row in the chat list,
// and the empty pane on the right. No chat is open.
const stale = "I tried opening WhatsApp, but its window isn’t visible yet.";
const truth =
  "WhatsApp is open; I can see the self-chat row but haven’t selected it yet.";
const emptyPane = [
  control("s", "textbox", "Text box", 20, 60, 300),
  control("d", "button", "Send document", 450, 500, 100),
  control("e", "button", "Add contact", 600, 500, 100),
  control("f", "button", "Invite a friend", 450, 600, 100),
  control("g", "button", "Ask Meta AI", 600, 600, 100),
];
const row = { x: 180, y: 220 };
const pick = (extra = {}) => ({
  action: "target",
  text: "self chat",
  effect: "none",
  ...extra,
});
function screenshot() {
  const task = new Task();
  task.begin(goal);
  task.observe({ front: true, visible: true });
  task.saw([{ action: "wait", chat: "self_row" }]);
  return task;
}

test("the empty home pane keeps window, row and chat apart", () => {
  assert.deepEqual(screenshot().states(), {
    app_process_found: true,
    app_window_visible: true,
    app_window_foreground: true,
    target_chat_row_visible: true,
    target_chat_selected: false,
    composer_visible: false,
    composer_focused: false,
    text_entered: false,
    send_visible: false,
    sent_verified: false,
  });
});

test("a failed chat lookup never says the window is gone", () => {
  const task = screenshot();
  task.record("target self chat", false, "not found", { visual: true });
  task.record("target message box", false);
  assert.equal(task.states().app_window_visible, true);
  assert.equal(task.states().app_window_foreground, true);
  assert.equal(task.states().target_chat_selected, false);
});

test("a stale “window not visible” reply is replaced by what was seen", () => {
  const task = screenshot();
  assert.equal(task.doubtsWindow(stale), true);
  assert.equal(task.truthful(stale), truth);
  for (const reply of [
    "I couldn’t open WhatsApp.",
    "WhatsApp is not open yet.",
    "Could you open WhatsApp for me?",
  ])
    assert.equal(task.truthful(reply), truth, reply);
  // Open behind another window is said as such.
  task.observe({ front: false, visible: true });
  assert.equal(task.truthful(stale), "WhatsApp is open but not in front.");
});

test("the newest look decides, and only it can prove the window absent", () => {
  const task = screenshot();
  // Proven absent: the reply stands.
  task.observe({ front: false, visible: false });
  assert.equal(task.states().app_window_visible, false);
  assert.equal(task.states().target_chat_row_visible, false);
  assert.equal(task.truthful(stale), null);
  // The system can't list windows: unknown, so nothing is claimed.
  task.observe({ front: false, visible: null });
  assert.equal(task.states().app_window_visible, null);
  assert.equal(task.truthful(stale), null);
  // It shows up after all.
  task.observe({ front: true, visible: true });
  assert.match(task.truthful(stale), /^WhatsApp is open; /);
  // Other replies and other requests are left alone.
  assert.equal(task.truthful("Which chat should I use?"), null);
  task.begin("open the settings window");
  task.observe({ front: true, visible: true });
  assert.equal(task.truthful("The window isn’t visible yet."), null);
});

test("the request goes on with the row, not by launching again", () => {
  const task = screenshot();
  const more = task.carryOn(stale);
  assert.match(more, /already open in front, so do not open it again/);
  assert.match(more, /target "self chat"/);
  assert.match(more, /x and y at the middle of the row/);
  assert.doesNotMatch(more, /open WhatsApp if it is not in front/);
  assert.match(
    task.refuse([{ action: "open", text: "whatsapp", effect: "none" }]),
    /already open in front/,
  );
  assert.equal(task.refuse([pick(row)]), "");
  assert.equal(task.goal, goal);
});

test("the visible row is pointed at, after the usual question", async () => {
  const chat = app({ controls: () => emptyPane });
  chat.task.observe({ front: true, visible: true });
  const { said } = await chat.call([pick(row)]);
  assert.deepEqual(chat.events, ["ask click", "click"]);
  // The controls can't show which chat opened, so it isn't claimed.
  assert.match(said, /can’t show that a chat opened/);
  assert.equal(chat.task.chat, false);
  assert.equal(chat.task.rowSeen, true);
  assert.equal(chat.task.status, "active");
  // The AI reads the header on the next picture.
  await chat.call([{ action: "wait", effect: "none", chat: "self" }]);
  assert.equal(chat.task.states().target_chat_selected, true);
  assert.equal(chat.task.states().sent_verified, false);
});

test("a row that the controls name is used before any point", async () => {
  const named = control("h", "button", "Wei (You)", 20, 200, 300, 60);
  const chat = app({
    controls: () => [
      ...emptyPane,
      named,
      ...(chat.events.includes("click") ? [box] : []),
    ],
  });
  const { said } = await chat.call([pick()]);
  assert.deepEqual(chat.events, ["ask click", "click"]);
  assert.match(said, /A chat is open now\. Check that its header/);
  assert.equal(chat.task.rowSeen, true);
  // Which chat it is still has to be read from the header.
  assert.equal(chat.task.chat, false);
  assert.equal(chat.task.states().composer_visible, true);
});

test("a row point is bounded to the chat list, and the blocker is exact", async () => {
  const chat = app({ controls: () => emptyPane });
  chat.task.observe({ front: true, visible: true });
  // The right pane, and then the search box.
  for (const point of [
    { x: 500, y: 520 },
    { x: 100, y: 70 },
  ]) {
    const { unsent } = await chat.call([pick(point)]);
    assert.equal(unsent, true);
  }
  assert.deepEqual(chat.events, []);
  assert.equal(chat.task.status, "failed");
  assert.equal(chat.task.blocker, truth);
  assert.equal(chat.task.states().app_window_visible, true);
  assert.equal(chat.task.truthful(stale), truth);
});

test("after the row is opened, Send still asks first and is checked", async () => {
  let shown = () => emptyPane;
  const chat = app({ controls: () => shown() });
  chat.task.observe({ front: true, visible: true });
  await chat.call([pick(row)]);
  shown = () => [box, send];
  await chat.call([{ action: "wait", effect: "none", chat: "self" }]);
  chat.events.length = 0;
  shown = () => (chat.events.includes("click") ? [box] : [box, send]);
  await chat.call([{ action: "target", text: "send", effect: "send" }]);
  assert.deepEqual(chat.events, ["ask click", "click"]);
  assert.equal(chat.task.states().sent_verified, true);
  assert.equal(chat.task.states().send_visible, false);
});
