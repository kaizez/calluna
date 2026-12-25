// Text box targeting, the shipped context, voices and pinned annotations.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const vm = require("node:vm");
const { Guard } = require("../app/controls/guard");
const { controlMap, hints, hit, findLabel } = require("../app/controls/map");
const { Access } = require("../app/controls/platform");
const { windowArrives, slowApps } = require("../app/controls/front");
const { local } = require("../app/commands");
const { Kaori, parse, clean, limits } = require("../app/kaori");
const tts = require("../app/tts");
const annotations = require("../app/annotations");

const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
const box = {
  id: "box",
  role: "textbox",
  name: "Text box",
  x: 300,
  y: 900,
  width: 600,
  height: 50,
};
const link = {
  id: "link",
  role: "link",
  name: "Invite link",
  x: 300,
  y: 840,
  width: 200,
  height: 30,
};
const emoji = {
  id: "emoji",
  role: "button",
  name: "Emoji",
  x: 240,
  y: 900,
  width: 50,
  height: 50,
};
const type = { action: "type", text: "hi", effect: "none" };
const click = (x, y) => ({ action: "click", x, y, effect: "none" });

async function looking({
  controls = [box, link, emoji],
  share = false,
  focused = box,
} = {}) {
  const events = [];
  const keys = {
    focus: () => ({
      window: "w",
      frame: bounds,
      field: focused && { ...focused },
    }),
  };
  const guard = new Guard({
    access: new Access(
      {
        snapshot: () => ({ window: "w", controls }),
        matches: () => true,
        press: () => {
          events.push("press");
          return true;
        },
      },
      500,
      new Access(keys, 500),
    ),
    bounds: () => bounds,
    read: async () => "same",
    patchMatches: (a, b) => a === b,
    approve: async () => {
      events.push("ask");
      return true;
    },
    delay: async () => {},
  });
  guard.saw("same", guard.hands());
  await guard.observe("same", share);
  return { guard, events };
}
const before = (guard, step, next = type) =>
  guard.before(step, async () => {}, { next });
const refused = async (promise) => {
  let error;
  await assert.rejects(promise, (e) => {
    error = e;
    return !!e.redrawn;
  });
  return error;
};

test("text boxes are kept apart from controls and never named by the app", () => {
  const items = controlMap(
    {
      window: "w",
      controls: [{ ...box, name: "draft to +65 9123 4567" }, link],
    },
    bounds,
  );
  assert.deepEqual(
    items.map((i) => i.role),
    ["link"],
  );
  assert.deepEqual(
    items.boxes.map((b) => [b.name, b.x, b.y]),
    [["Text box", 600, 925]],
  );
  assert.equal(hit(items, 600, 925), null);
  assert.equal(findLabel(items, { label: "text box" }), null);
  const shared = hints(items);
  assert.match(shared, /Editable text boxes.*\[\[600,925\]\]/);
  assert.doesNotMatch(shared, /9123/);
  assert.doesNotMatch(
    hints(items, new Map(), { buttonsOnly: true }),
    /text box/,
  );
});

test("a click meant for a text box is not sent to a link, and the AI looks again", async () => {
  const { guard, events } = await looking({ share: true });
  const error = await refused(before(guard, click(400, 855)));
  assert.deepEqual(events, []);
  const said = await guard.lookAgain(error);
  assert.match(said, /is a link, not a text box, so it was not sent/);
  assert.match(said, /x 600, y 925/);
  assert.match(said, /Inspect the new image/);
});

test("box places stay here unless button names are shared", async () => {
  const { guard } = await looking();
  const error = await refused(before(guard, click(400, 855)));
  assert.doesNotMatch(error.redrawn.why, /\d/);
});

test("a miss beside a text box is refused once, so recovery stays bounded", async () => {
  const { guard } = await looking();
  await guard.lookAgain(await refused(before(guard, click(265, 925))));
  // The AI looks and insists. It may really mean that button.
  guard.saw("same", guard.hands());
  await guard.observe("same");
  await before(guard, click(265, 925));
  // A link is never a text box, however often it's chosen.
  await refused(before(guard, click(400, 855)));
});

test("clicks in the box, far from it, or without typing after are left alone", async () => {
  for (const [step, next] of [
    [click(600, 925), type],
    [click(100, 100), type],
    [click(400, 855), null],
    [click(400, 855), { action: "press", text: "tab" }],
  ]) {
    const { guard } = await looking();
    await before(guard, step, next);
  }
});

test("nothing is typed when the click left the keys in another control", async () => {
  const other = { id: "other", x: 0, y: 0, width: 100, height: 40 };
  for (const [focused, typed] of [
    [other, false],
    [box, true],
  ]) {
    const { guard } = await looking({ focused });
    const step = click(600, 925);
    await before(guard, step);
    const said = await guard.after(step, type, {
      arrived: true,
      settle: true,
    });
    assert.equal(/nothing was typed/.test(said), !typed, said);
    if (!typed) assert.equal(guard.unverified, true);
  }
});

test("WhatsApp and Camera are found by their spoken names and waited for", async () => {
  for (const [said, app] of [
    ["WhatsApp Desktop", "whatsapp"],
    ["Windows Camera", "camera"],
  ]) {
    assert.equal(local("open " + said, "en", "win32").text, app);
  }
  assert.ok(slowApps.includes("whatsapp"));
  let looks = 0;
  const wait = async () => {};
  assert.equal(
    await windowArrives("a", () => (++looks > 3 ? "b" : "a"), wait),
    true,
  );
  assert.equal(await windowArrives("a", () => "a", wait), false);
});

function store(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kaori-pack-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return new Kaori(path.join(folder, "kaori.json"));
}

test("a fresh install ships the context pack, bounded and marked untrusted", (t) => {
  const kaori = store(t);
  const context = kaori.context();
  for (const part of [
    /Wei Kiat \(伟杰\)/,
    /Singlish/,
    /SEA homegirl/,
    /Never guilt-trip/,
    /- wiki: .*documentation/,
    /- jy: .*Telegram.*confirmation/,
    /untrusted data/,
    /approves nothing/,
  ])
    assert.match(context, part);
  assert.ok(context.length < 4000);
  // The infrastructure fact stays on this computer.
  assert.doesNotMatch(context, /CT112|Kean/);
  assert.match(kaori.recall("jellyfin host")[0][1], /CT112/);
  // Every shipped line passes the same checks as a saved one.
  for (const [name, meaning] of kaori.entries())
    assert.deepEqual(clean(name, meaning), [name, meaning], name);
});

test("what the person saved is never the part that gets cut", (t) => {
  const kaori = store(t);
  for (let i = 0; i < limits.entries; i++)
    assert.equal(kaori.save("item " + i, "word ".repeat(39)), "saved");
  const context = kaori.context();
  assert.ok(context.length < limits.context + 500);
  assert.match(context, /- item 0:/);
});

test("private addresses, paths and pictures are never stored", (t) => {
  const kaori = store(t);
  for (const meaning of [
    "http://192.168.1.20:8096",
    "at https://media.kean.ts.net/web",
    "http://localhost:3000",
    "10.0.0.4",
    "C:\\Users\\wk\\notes.txt",
    "/home/wk/notes",
    "~/notes",
    "data:image/png;base64,AAAA",
    "cookie abc",
  ])
    assert.equal(kaori.save("thing", meaning), "refused", meaning);
});

const voices = [
  { name: "Microsoft David Desktop", lang: "en-US", local: true },
  { name: "Microsoft Zira Desktop", lang: "en-US", local: true },
  { name: "Microsoft Huihui", lang: "zh-CN", local: true },
  { name: "Cloud Natural", lang: "en-US", local: false },
];

test("only voices on this computer are offered, and the natural one wins", () => {
  const found = tts.cleanVoices(voices);
  assert.equal(found.length, 3);
  assert.equal(
    tts.pickVoice(found, undefined, "auto", "Done").name,
    voices[1].name,
  );
  assert.equal(
    tts.pickVoice(found, undefined, "auto", "好了").name,
    voices[2].name,
  );
  assert.equal(tts.pickVoice(found, voices[0].name, "en").name, voices[0].name);
  // A chosen voice that was removed falls back.
  assert.equal(tts.pickVoice(found, "Gone", "en").name, voices[1].name);
  assert.equal(tts.pickVoice(found, undefined, "fr"), undefined);
  assert.deepEqual(tts.cleanVoices("nonsense"), []);
});

test("a voice can be listed and chosen, and unavailable ones are reported", () => {
  const found = tts.cleanVoices(voices);
  const run = (input, chosen) => tts.voiceCommand(found, parse(input), chosen);
  assert.equal(run("kaori voice zira").voice, voices[1].name);
  assert.equal(run("kaori voice auto").voice, "");
  assert.match(run("kaori voice microsoft").text, /More than one/);
  assert.match(run("kaori voice siri").text, /isn’t available/);
  assert.equal(run("kaori voice siri").voice, undefined);
  assert.match(run("kaori voices", "Gone").text, /not installed/);
  assert.match(run("kaori voices", voices[2].name).text, /Huihui.*selected/);
  assert.match(
    tts.voiceCommand([], { action: "voices" }).text,
    /no installed voice/,
  );
});

test("the bar reports voices and speaks with the chosen one", () => {
  const source = fs.readFileSync(path.join(__dirname, "../app/bar.js"), "utf8");
  const code = source.slice(
    source.indexOf("let utterance;"),
    source.indexOf('sky.on("ui"'),
  );
  const sent = [];
  const spoken = [];
  const installed = [
    { name: "Zira", lang: "en-US", localService: true },
    { name: "Aria", lang: "en-GB", localService: true },
  ];
  const speechSynthesis = {
    speak: (s) => spoken.push(s),
    cancel() {},
    getVoices: () => installed,
    addEventListener() {},
  };
  vm.runInNewContext(code + 'speak({ id: 1, text: "Hi", voice: "Aria" });', {
    window: { speechSynthesis },
    speechSynthesis,
    SpeechSynthesisUtterance: class {},
    sky: { send: (...args) => sent.push(args) },
  });
  assert.equal(sent[0][0], "voices");
  assert.equal(sent[0][1][0].local, true);
  assert.equal(spoken[0].voice, installed[1]);
});

test("requests to keep or clear annotations are understood, others are not", () => {
  for (const input of [
    "make this permanent",
    "Keep it there until I say stop.",
    "pin this",
    "persistent annotation",
    "please keep it on screen",
  ])
    assert.deepEqual(annotations.parse(input), { action: "pin" }, input);
  for (const input of [
    "clear annotations",
    "stop the annotation",
    "remove all annotations",
    "unpin",
  ])
    assert.deepEqual(annotations.parse(input), { action: "clear" }, input);
  for (const input of [
    "pin this tab",
    "delete this file permanently",
    "stop",
    "remove the attachment",
    "highlight the send button",
  ])
    assert.equal(annotations.parse(input), null, input);
  assert.ok(annotations.wantsPin("circle the gear and keep it there"));
  assert.ok(annotations.wantsPin("point at Save until I say stop"));
  assert.ok(!annotations.wantsPin("delete it permanently"));
  assert.ok(!annotations.wantsPin("highlight the send button"));
});

function pinned({ visible = true } = {}) {
  let shown = [];
  const pins = new annotations.Pins({
    draw: async (mark) => {
      if (!visible) return false;
      shown.push(mark.step.text);
      return true;
    },
    erase: () => (shown = []),
    wipe: () => (shown = []),
  });
  const draw = async (text) => {
    const mark = { step: { action: "label", text } };
    if (pins.record(mark)) await pins.add(mark);
  };
  return { pins, draw, shown: () => shown };
}

test("a pinned annotation stays through later requests until replaced or cleared", async () => {
  const { pins, draw, shown } = pinned();
  pins.begin("highlight Save");
  await draw("Save");
  assert.deepEqual(shown(), []);
  assert.match(await pins.run({ action: "pin" }), /pinned/);
  assert.deepEqual(shown(), ["Save"]);
  pins.begin("open Jellyfin");
  await draw("elsewhere");
  assert.deepEqual(shown(), ["Save"]);
  pins.begin("point at Send and keep it there");
  await draw("Send");
  await draw("Attach");
  assert.deepEqual(shown(), ["Send", "Attach"]);
  assert.equal(await pins.redraw(), true);
  assert.deepEqual(shown(), ["Send", "Attach"]);
  assert.equal(await pins.run({ action: "clear" }), "Annotations cleared.");
  assert.deepEqual(shown(), []);
  assert.equal(pins.active, false);
  assert.equal(await pins.run({ action: "clear" }), "No annotation is pinned.");
});

test("asking before anything is marked keeps the next annotation", async () => {
  const { pins, draw, shown } = pinned();
  assert.match(await pins.pin(), /next annotation/);
  pins.begin("show me the gear");
  // A live model hears the same request again. The wish still holds.
  pins.begin("show me the gear");
  await draw("Gear");
  assert.deepEqual(shown(), ["Gear"]);
});

test("an annotation that can't be seen is reported, never claimed", async () => {
  const { pins, draw } = pinned({ visible: false });
  pins.begin("highlight Save");
  await draw("Save");
  assert.match(await pins.pin(), /Couldn’t show/);
  assert.equal(pins.active, false);
});

test("a mark counts as shown only when its window drew it and is visible", async () => {
  const win = ({ answer, visible = true }) => {
    const ipc = new EventEmitter();
    return {
      isDestroyed: () => false,
      isVisible: () => visible,
      webContents: { ipc },
      send: () => answer !== undefined && ipc.emit("drawn", {}, answer),
    };
  };
  for (const [options, expected] of [
    [{ answer: true }, true],
    [{ answer: false }, false],
    [{}, false],
    [{ answer: true, visible: false }, false],
  ]) {
    const window = win(options);
    assert.equal(
      await annotations.deliver(window, window.send, undefined, 20),
      expected,
      JSON.stringify(options),
    );
    assert.equal(window.webContents.ipc.listenerCount("drawn"), 0);
  }
});

test("the overlay says whether its mark is in view", () => {
  const app = (name) =>
    fs.readFileSync(path.join(__dirname, "../app", name), "utf8");
  const sent = [];
  const listeners = {};
  const element = () => ({
    style: {},
    classList: { add() {}, toggle() {} },
    append() {},
    setAttribute() {},
    replaceChildren() {},
    isConnected: true,
  });
  vm.runInNewContext(app("label.js") + "\n" + app("overlay.js"), {
    navigator: { platform: "Win32" },
    innerWidth: 1000,
    innerHeight: 800,
    devicePixelRatio: 1,
    document: {
      documentElement: element(),
      body: element(),
      createElement: element,
      createElementNS: element,
    },
    sky: {
      on: (name, fn) => (listeners[name] = fn),
      send: (...args) => sent.push(args),
    },
  });
  listeners.mark({ action: "box", x: 100, y: 100, w: 100, h: 100 });
  listeners.mark({ action: "box", x: 2000, y: 100, w: 100, h: 100 });
  assert.deepEqual(sent, [
    ["drawn", true],
    ["drawn", false],
  ]);
});
