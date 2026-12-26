const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter } = require("node:events");
const { setImmediate: tick } = require("node:timers/promises");

function loadCommand(t, Client, driver = {}, cursor, options = {}) {
  const ipcMain = new EventEmitter();
  const handles = new Map();
  ipcMain.handle = (name, fn) => handles.set(name, fn);
  if (driver.gnome) t.after(() => ipcMain.emit("stop", {}));
  // Load the real command handler with no desktop, credentials, or provider.
  function stub(name, exports) {
    const id = require.resolve(name);
    const original = require.cache[id];
    require.cache[id] = { loaded: true, exports };
    t.after(() => {
      if (original) require.cache[id] = original;
      else delete require.cache[id];
    });
  }
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1000, height: 800 },
    scaleFactor: 1,
  };
  stub("electron", {
    ipcMain,
    nativeImage: options.nativeImage,
    desktopCapturer: options.desktopCapturer,
    app: {
      commandLine: { appendSwitch() {} },
      relaunch() {},
      exit() {},
      requestSingleInstanceLock: () => false,
      quit() {},
      on() {},
    },
    globalShortcut: { isRegistered: () => true, unregister() {} },
    screen: {
      getCursorScreenPoint: cursor,
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
      getDisplayMatching: () => ({
        ...display,
        workArea: display.bounds,
        scaleFactor: options.scale?.() ?? 1,
      }),
      screenToDipRect: (_, rect) =>
        Object.fromEntries(
          Object.entries(rect).map(([key, value]) => [key, value / 2]),
        ),
      dipToScreenRect: (_, rect) => rect,
      screenToDipPoint: (point) => point,
    },
    systemPreferences: { isTrustedAccessibilityClient: () => true },
  });
  stub("../app/updates", { Updates: class {} });
  // The fixture uses one unscaled monitor unless it provides native geometry.
  driver.cursorPixels ??= cursor;
  driver.monitorPixels ??= (rect) => rect;
  stub("../app/native", driver);
  stub("../app/linux", { linux: () => driver });
  stub("../app/controls/platform", {
    platformAccess: () => options.access ?? { close() {} },
  });
  if (options.approve) {
    stub("../app/controls/review", {
      approve: options.approve,
      reviewing: () => false,
      reviewCount: () => 0,
      patchMatches: (before, after) => before === after,
    });
    stub("../app/controls/front", {
      ...require("../app/controls/front"),
      frontApp: () => ({ name: "Editor", pid: 42 }),
      frontWindow: () => "editor:42",
      keepFront: () => ({ stop() {} }),
    });
  }
  if (options.frontWindow) {
    stub("../app/controls/front", {
      ...require("../app/controls/front"),
      frontWindow: options.frontWindow,
      frontApp: () => null,
    });
    stub("../app/controls/window-mac", options.macSource);
  }
  stub("../app/providers", {
    takeProviderEnvironment: () => ({}),
    availableKey: () => "chatgpt",
    readKey: () => "",
    modelSettings: () => ({}),
    reviewLevel: () => "all",
    slots: {},
  });
  stub("../app/codex", { Subscription: Client });
  const main = require.resolve("../app/main");
  // A real command must come from the bar's main frame.
  const ends = new EventEmitter();
  const webContents = {
    mainFrame: {},
    send(_channel, name, data) {
      if (name === "open") webContents.opened = data;
      if (name === "release") options.release?.();
      if (name === "media" && options.media) {
        const frame = options.media(data);
        queueMicrotask(() =>
          ipcMain.emit(
            "result",
            { sender: webContents, senderFrame: webContents.mainFrame },
            data.id,
            frame,
          ),
        );
      }
      if (name === "lesson") webContents.lesson = data;
      if (name === "speak") options.spoke?.(data);
      if (name === "end") {
        webContents.last = data;
        ends.emit("end", data);
      }
    },
  };
  const fakeBar = {
    options,
    webContents,
    isDestroyed: () => false,
    isFocused: () => false,
    isVisible: () => true,
    show() {},
    focus() {},
  };
  compileFunction(
    fs.readFileSync(main, "utf8") +
      `
      bar=fakeBar;
      visibility={park(){},restore(){}};
      if (!fakeBar.options.media) guard.read=async()=>"same";
      if (fakeBar.options.foreground || fakeBar.options.frontWindow) {
        config = { oneWindow:true, reviewMode:"all", shareControls:true };
        if (fakeBar.options.foreground) windowOnly.foreground = fakeBar.options.foreground;
        fakeBar.showFromShortcut = show;
        fakeBar.selection = () => windowOnly.pin;
        fakeBar.inputPixels = () => monitorPixels(shared());
        fakeBar.prepareSelection = (target)=>{candidate=target};
        fakeBar.source = ()=>new Promise(resolve=>sharing.answer(resolve));
        fakeBar.act = act;
        fakeBar.observe = (frame)=>guard.observe(frame,true);
        fakeBar.take = media;
      }
      if (fakeBar.options.memory) memory = fakeBar.options.memory;
      if (fakeBar.options.kokoro) kokoro = fakeBar.options.kokoro;
      fakeBar.listen = () => (voice = true);
      fakeBar.uncertain = () => {
        guard.unverified = true;
        guard.reason = "scroll";
        finish("done");
      };
    `,
    ["require", "__dirname", "fakeBar", "process"],
    { filename: main },
  )(
    createRequire(main),
    path.dirname(main),
    fakeBar,
    options.platform
      ? Object.create(process, {
          platform: { value: options.platform },
          env: { value: {} },
        })
      : process,
  );
  const [command] = ipcMain.listeners("command");
  const submit = (event, input, editor) =>
    command(
      { sender: webContents, senderFrame: webContents.mainFrame, ...event },
      input,
      editor,
    );
  const [next] = ipcMain.listeners("next");
  submit.last = () => webContents.last;
  submit.opened = () => webContents.opened;
  submit.diagnostics = (event) => handles.get("testAccess")(event);
  submit.permission = (action, event = {}) =>
    handles.get("permissions")(
      { sender: webContents, senderFrame: webContents.mainFrame, ...event },
      action,
    );
  submit.bar = fakeBar;
  submit.lesson = () => webContents.lesson;
  submit.retry = () => next({ sender: webContents }, "retry");
  submit.next = (act) =>
    new Promise((resolve) => {
      ends.once("end", resolve);
      next({ sender: webContents }, act);
    });
  submit.stop = () => ipcMain.emit("stop", {});
  return submit;
}

test("a late typed command failure cannot stop its replacement", async (t) => {
  const attempts = [];
  const errors = [];
  let restartOnAsk = false;
  class Client {
    constructor(_, callbacks) {
      this.interrupt = callbacks.cancel;
    }
    ask() {
      if (restartOnAsk) this.interrupt();
      const attempt = Promise.withResolvers();
      attempts.push(attempt);
      return attempt.promise;
    }
    fail(message) {
      errors.push(message);
    }
  }
  const command = loadCommand(t, Client);
  const first = command({}, "Describe this picture");
  await tick();
  const second = command({}, "Describe the other picture");
  await tick();
  assert.equal(attempts.length, 2);
  attempts[0].reject(Error("stale"));
  await first;
  assert.deepEqual(errors, []);
  attempts[1].reject(Error("current"));
  await second;
  assert.deepEqual(errors, ["current"]);

  // OpenAI Realtime interrupts synchronously at the start of ask().
  restartOnAsk = true;
  const third = command({}, "Describe the last picture");
  await tick();
  attempts[2].reject(Error("current after restart"));
  await third;
  assert.deepEqual(errors, ["current", "current after restart"]);
});

test("only a held Enter waits and takeover prevents dispatch", async (t) => {
  const attempts = [];
  class Client {
    constructor(_, callbacks) {
      this.interrupt = callbacks.cancel;
    }
    async ask(text) {
      attempts.push(text);
    }
  }
  let active = "first-window";
  let x = 0;
  let held = true;
  let change;
  const checks = [];
  const driver = {
    active: () => active,
    enterHeld: () => held,
    async waitForEnterRelease({ interrupted }) {
      checks.push(interrupted());
      change();
      const paused = interrupted();
      checks.push(paused);
      if (paused) throw Error("Paused · You took control");
    },
  };
  const command = loadCommand(t, Client, driver, () => ({ x, y: 0 }));
  change = () => (active = "replacement-window");
  await command({}, "Describe the first picture");
  assert.deepEqual(attempts, []);
  // Only Linux shares one pointer with the person, so only there a moving
  // mouse takes over.
  const shared = process.platform === "linux";
  change = () => (x += 80);
  await command({}, "Describe the second picture");
  assert.deepEqual(checks, [false, true, false, shared]);
  assert.equal(attempts.length, shared ? 0 : 1);
  attempts.length = 0;

  change = () => (held = false);
  await command({}, "Describe the third picture");
  // A button submit may have no foreground window as the bar blurs.
  active = null;
  await command({}, "Describe the fourth picture");
  assert.deepEqual(checks, [false, true, false, shared, false, false]);
  assert.deepEqual(attempts, [
    "Describe the third picture",
    "Describe the fourth picture",
  ]);
});

test("Stop during a Linux scroll result prevents further reads and input, a moving mouse doesn’t", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const stopping of [true, false]) {
    const scrolls = [];
    let frames = 0;
    const command = loadCommand(
      t,
      null,
      { typing: () => false, scroll: (dy) => scrolls.push(dy) },
      () => ({ x: frames >= 2 ? 180 : 100, y: 100 }),
      {
        platform: "linux",
        access: { close() {}, run: async () => null },
        media: () => {
          if (++frames === 2 && stopping) command.stop();
          return "unchanged";
        },
      },
    );
    t.after(command.stop);
    require("electron").app.getPath = () => directory;
    await command({}, 'save workflow twice ["scroll down","scroll down"]');
    await command({}, "run workflow twice");
    // The page stays the same, so the second scroll waits for an answer.
    assert.deepEqual(scrolls, [600]);
    if (stopping) assert.equal(frames, 2);
    else {
      assert.ok(frames > 2);
      assert.equal(command.last().kind, "notice");
    }
  }
});

test("Hyprland setup checks one local image only on an explicit screen request", async (t) => {
  const captures = [];
  let empty = true;
  let stop;
  const command = loadCommand(
    t,
    null,
    {
      hypr: true,
      monitor: async () => {
        stop?.();
        return { name: "DP-1" };
      },
      screenshot: async (name) => {
        captures.push(name);
        return Buffer.from("synthetic");
      },
    },
    null,
    {
      platform: "linux",
      nativeImage: {
        createFromBuffer: (bytes) => {
          assert.equal(bytes.toString(), "synthetic");
          return { isEmpty: () => empty };
        },
      },
      media: assert.fail,
    },
  );
  await command.permission("input");
  assert.throws(
    () => command.permission("screen", { senderFrame: {} }),
    /Unknown window/,
  );
  assert.deepEqual(captures, []);
  await assert.rejects(command.permission("screen"), /screen/i);
  empty = false;
  const result = await command.permission("screen");
  assert.doesNotMatch(JSON.stringify(result), /synthetic|DP-1/);
  stop = command.stop;
  await assert.rejects(command.permission("screen"), /aborted|Cancelled/);
  assert.deepEqual(captures, ["DP-1", "DP-1"]);
});

test("X11 setup releases the test stream on successful and failed decoding", async (t) => {
  let requests = 0,
    released = 0;
  const command = loadCommand(t, null, { x11: true }, null, {
    platform: "linux",
    media: ({ kind }) => {
      assert.equal(kind, "frame");
      requests++;
      return "synthetic";
    },
    nativeImage: {
      createFromDataURL: (data) => {
        assert.equal(data, "synthetic");
        return { isEmpty: () => requests > 1 };
      },
    },
    release: () => released++,
  });
  await command.permission("screen");
  assert.equal(released, 1);
  await assert.rejects(command.permission("screen"), /screen/i);
  assert.equal(released, 2);
  assert.equal(requests, 2);
});

test("GNOME asks to share for workflow replay only", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "workflows.json");
  let requests = 0;
  const driver = {
    gnome: true,
    ready: () => true,
    async open() {
      requests++;
      throw Error("Sharing declined");
    },
  };
  const command = loadCommand(t, null, driver);
  const getPath = t.mock.fn(() => directory);
  require("electron").app.getPath = getPath;
  await command({}, 'save workflow demo ["scroll down"]');
  await command({}, "Please list workflows");
  await command({}, "delete workflow");
  assert.equal(requests, 0);
  assert.equal(getPath.mock.callCount(), 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    demo: ["scroll down"],
  });

  await command({}, "Run workflow demo");
  assert.equal(requests, 1);
  assert.equal(getPath.mock.callCount(), 3);

  await command({}, "delete workflow demo");
  assert.equal(requests, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {});
});

test("typed learning needs an explicit review and an edit bound to that review", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lesson-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "workflows.json");
  const asked = [],
    scrolls = [];
  let voice;
  class Client {
    constructor(_, callbacks) {
      voice = this.callbacks = callbacks;
      this.interrupt = callbacks.cancel;
    }
    async ask(text) {
      asked.push(text);
      this.callbacks.done("Private model answer");
    }
    close() {}
  }
  const driver = {
    active: () => "editor",
    typing: () => false,
    scroll: (dy) => scrolls.push(dy),
  };
  const submit = loadCommand(t, Client, driver, () => ({ x: 0, y: 0 }));
  t.after(submit.stop);
  require("electron").app.getPath = () => directory;
  await submit({ senderFrame: {} }, "learn workflow denied");
  assert.equal(submit.lesson(), undefined);
  await submit({}, "learn workflow");
  await submit({}, "review workflow");
  assert.equal(submit.lesson(), undefined);
  await submit({}, "learn workflow Read Page");
  assert.deepEqual(submit.lesson(), { count: 0 });
  assert.match(submit.last().text, /ChatGPT/);
  await submit({}, "review workflow");
  assert.deepEqual(submit.lesson(), { count: 0 });
  await submit({}, "scroll down");
  await submit({}, "a little more");
  assert.deepEqual(scrolls, [600, 200]);
  await submit({}, "Describe the example");
  assert.deepEqual(submit.lesson(), { count: 2 });
  await submit({}, "learn workflow another");
  await submit({}, 'save workflow skip ["new tab"]');
  await submit({}, "review workflow");
  const { draft, editor } = submit.lesson();
  assert.equal(
    draft,
    'save workflow read-page ["scroll down 600","scroll down 200"]',
  );
  assert.match(submit.last().text, /scroll down 200/);
  assert(!fs.existsSync(file));
  for (const input of [
    "arbitrary private text",
    "browser type Search = secret",
    "scroll down",
    "delete workflow existing",
    "run workflow existing",
    'save workflow bad ["type private"]',
  ]) {
    await submit({}, input, editor);
    await submit.retry();
    assert.equal(submit.lesson().editor, editor);
    assert.equal(submit.last().kind, "reply");
    assert(!fs.existsSync(file));
  }
  await submit({ senderFrame: null }, draft, editor);
  await submit({}, draft);
  assert(!fs.existsSync(file));
  await submit({}, "cancel workflow", editor);
  assert.equal(submit.lesson(), null);
  await submit({}, draft, editor);
  await submit({}, "private text", editor);
  assert(!fs.existsSync(file));
  await submit({}, "learn workflow read");
  await submit({}, "scroll down");
  await submit({}, "review workflow");
  const current = submit.lesson();
  await submit({}, current.draft, editor);
  assert(!fs.existsSync(file));
  await Promise.all([
    submit({}, current.draft.replace("read", "edited"), current.editor),
    submit({}, current.draft.replace("read", "duplicate"), current.editor),
  ]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    edited: ["scroll down 600"],
  });
  assert.equal(submit.lesson(), null);
  assert.equal(
    voice.workflow("Please review workflow"),
    "Type workflow learning commands in the bar.",
  );
  await submit.retry();
  assert.deepEqual(asked, ["Describe the example"]);
  assert.deepEqual(scrolls, [600, 200, 600]);
});

test("learning the find command keeps the original search out of review and storage", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lesson-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "workflows.json");
  const keys = [];
  const typed = [];
  const driver = {
    active: () => "editor",
    typing: () => false,
    press: (key) => keys.push(key),
    type: (fragment) => typed.push(fragment),
  };
  const submit = loadCommand(t, null, driver, () => ({ x: 0, y: 0 }), {
    access: { close() {}, run: async () => null },
    approve: async () => false,
  });
  t.after(submit.stop);
  require("electron").app.getPath = () => directory;
  await submit({}, "learn workflow find-text");
  await submit({}, "find on page");
  await submit({}, "type ferry tickets");
  assert.deepEqual(keys, ["primary+f"]);
  assert.equal(typed.flat().join(""), "ferry tickets");
  await submit({}, "review workflow");
  const { draft, editor } = submit.lesson();
  assert.equal(
    draft,
    'save workflow find-text ["find on page","type {{text}}"]',
  );
  assert.doesNotMatch(submit.last().text, /ferry tickets/);
  assert(!fs.existsSync(file));
  await submit({}, draft.replace("{{text}}", "{{query}}"), editor);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    "find-text": ["find on page", "type {{query}}"],
  });
  await submit.retry();
  assert.equal(typed.flat().join(""), "ferry tickets");
});

test("stop, inactivity, a failed action and late input erase the entire lesson", async (t) => {
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let fail = false;
  const driver = {
    active: () => "editor",
    typing: () => false,
    async scroll(dy) {
      if (fail) throw Error("Paused · You took control");
      if (dy === 100) {
        entered.resolve();
        await gate.promise;
      }
    },
  };
  const submit = loadCommand(t, null, driver, () => ({ x: 0, y: 0 }));
  t.after(submit.stop);
  await submit({}, "learn workflow original");
  await submit({}, "scroll down");
  const pending = submit({}, "scroll down 100");
  await Promise.race([
    entered.promise,
    pending.then(() =>
      assert.fail("Scroll finished without reaching the driver"),
    ),
  ]);
  submit.stop();
  await submit({}, "learn workflow replacement");
  gate.resolve();
  await pending;
  assert.deepEqual(submit.lesson(), { count: 0 });
  await submit({}, "scroll up");
  assert.deepEqual(submit.lesson(), { count: 1 });
  fail = true;
  await submit({}, "scroll down");
  assert.equal(submit.lesson(), null);
  await submit({}, "review workflow");
  assert(!submit.lesson());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await submit({}, "learn workflow idle");
  t.mock.timers.tick(300001);
  assert.equal(submit.lesson(), null);
});

test("only verified provider actions enter a draft, with no prompt, frame or answer", async (t) => {
  const scrolls = [];
  let frame = "Private screenshot";
  class Client {
    constructor(_, callbacks) {
      this.callbacks = callbacks;
      this.interrupt = callbacks.cancel;
    }
    async ask() {
      await this.callbacks.observe(frame, false);
      await this.callbacks.bind(frame)([{ action: "scroll", dy: 413 }]);
      this.callbacks.done("Private model answer");
    }
    fail(message) {
      assert.fail(message);
    }
    close() {}
  }
  const driver = {
    active: () => "editor",
    typing: () => false,
    scroll: (dy) => scrolls.push(dy),
  };
  const submit = loadCommand(t, Client, driver, () => ({ x: 0, y: 0 }), {
    access: { close() {}, run: async () => null },
    nativeImage: {
      createFromDataURL: (name) => ({
        isEmpty: () => false,
        getSize: () => ({ width: 128, height: 128 }),
        toBitmap: () => {
          const pixels = Buffer.alloc(128 * 128 * 4);
          for (let y = 0; y < 128; y++) {
            // A scroll moves the same rows upwards. An unchanged picture
            // cannot be verified, even if the provider claims success.
            const row = y + (name === "same" ? 17 : 0);
            pixels.fill(
              Math.abs(Math.floor(Math.sin(row * 45) * 100000)) % 230,
              y * 512,
              (y + 1) * 512,
            );
          }
          return pixels;
        },
      }),
    },
  });
  t.after(submit.stop);
  await submit({}, "learn workflow reports");
  await submit({}, "Private task");
  await submit({}, "review workflow");
  assert.equal(
    submit.lesson()?.draft,
    'save workflow reports ["scroll down 413"]',
  );
  assert.doesNotMatch(submit.last().text, /Private/);
  submit.stop();
  // The provider now claims success despite the desktop showing no change.
  frame = "same";
  await submit({}, "learn workflow reports");
  await submit({}, "scroll down");
  await submit({}, "Private task");
  assert.equal(submit.lesson(), null);
  assert.equal(submit.last().kind, "notice");
  assert.deepEqual(scrolls, [413, 600, 413]);
});

test("a different window or nested frame cannot submit a typed or browser command", async (t) => {
  const attempted = [];
  class Client {
    constructor(_, callbacks) {
      this.interrupt = callbacks.cancel;
    }
    async ask(text) {
      attempted.push(text);
    }
  }
  const command = loadCommand(t, Client);
  for (const event of [
    { sender: {} },
    { senderFrame: {} },
    { sender: null },
    { senderFrame: null },
  ]) {
    await command(event, "Describe the screen");
    await command(event, "browser type Search = test");
  }
  assert.deepEqual(attempted, []);
  await command({}, "Describe the second screen");
  assert.deepEqual(attempted, ["Describe the second screen"]);
});

test("retrying a numbered command stays local after its badges disappear", async (t) => {
  const asked = [],
    prompts = [],
    presses = [];
  let voice,
    onEndReason = "cancel",
    pause = false;
  class Client {
    constructor(_, callbacks) {
      voice = callbacks;
      this.interrupt = callbacks.cancel;
      this.done = callbacks.done;
    }
    async ask(text) {
      asked.push(text);
      this.done("ok");
    }
    close() {}
  }
  const driver = {
    active: () => "editor",
    monitorPixels: (bounds) => bounds,
    cursorPixels: () => ({ x: 0, y: 0 }),
    typing: () => false,
    enterHeld: () => pause,
    async waitForEnterRelease() {
      throw Error("Paused · The target changed. Ask again.");
    },
    click: () => presses.push("click"),
  };
  const access = {
    close() {},
    async run(method) {
      if (method === "snapshot")
        return {
          window: "editor",
          controls: [100, 400].map((x) => ({
            id: String(x),
            role: "button",
            name: "Save",
            x,
            y: 50,
            width: 60,
            height: 30,
          })),
        };
      if (method === "matches") return true;
      presses.push(method);
      return true;
    },
  };
  const submit = loadCommand(t, Client, driver, () => ({ x: 0, y: 0 }), {
    access,
    approve: async (proposal, _, { onEnd }) => {
      prompts.push(proposal.item.number);
      onEnd(onEndReason, "Click Save?");
      return false;
    },
  });
  t.after(submit.stop);
  const missing = {
    kind: "note",
    text: "No matching number. Try “show numbers”.",
  };
  for (const why of ["cancel", "timeout"]) {
    onEndReason = why;
    await submit({}, "show numbers");
    await submit({}, "click 2");
    const { notice } = submit.last();
    assert.equal(notice?.id, why === "cancel" ? "cancelled" : "timeout");
    assert.equal(notice.right.act, "carry");
    await submit.next(notice.right.act);
    assert.deepEqual(asked, []);
    assert.deepEqual(submit.last(), missing);
  }
  assert.deepEqual(prompts, [2, 2]);
  // These mean something else once the badges are gone. An interrupted
  // selection must never turn into a plain click or a model request.
  for (const text of ["click", "click # 2", "click Save"]) {
    await submit({}, "show numbers");
    pause = true;
    await submit({}, text);
    pause = false;
    assert.equal(submit.last().notice?.right.act, "carry");
    for (const retry of ["carry", "retry"]) {
      await submit.next(retry);
      assert.deepEqual(submit.last(), missing);
    }
  }
  assert.deepEqual(asked, []);
  assert.deepEqual(presses, []);
  await submit({}, "Describe this picture");
  await submit.next("carry");
  // Local speech recognition checks workflows before numbered controls.
  // A new spoken selection must replace the earlier model request.
  for (const text of ["show numbers", "click Save"]) {
    assert.equal(voice.workflow(text), undefined);
    await voice.numbers(text);
  }
  await submit.next("carry");
  assert.deepEqual(submit.last(), missing);
  assert.deepEqual(presses, []);
  assert.deepEqual(asked, [
    "Describe this picture",
    "Carry on with this request. Part of it may already be done, so look at the screen first: Describe this picture",
  ]);
});

test("computer commands stay local, and diagnostic IPC rejects an unrelated frame", async (t) => {
  const submit = loadCommand(
    t,
    class {
      constructor() {
        assert.fail("no client");
      }
    },
  );
  t.after(submit.stop);
  await submit({}, "check my computer");
  assert.equal(submit.opened(), "access");
  await submit({}, "use this window");
  assert.match(submit.last().text, /Turn on One window only/);
  await submit({}, "use this window private sample");
  assert.doesNotMatch(submit.last().text, /private/);
  await assert.rejects(
    submit.diagnostics({ sender: submit.bar.webContents, senderFrame: {} }),
    /current task/,
  );
});

test("window selection, reviewed native press, capture and Stop stay bound to the same source", async (t) => {
  const frame = { x: 100, y: 80, width: 800, height: 600 };
  const workArea = { x: 0, y: 20, width: 1080, height: 940 };
  const pin = {
    id: "123",
    token: "w",
    frame,
    display: { id: 1, bounds: frame, workArea, scaleFactor: 1, rotation: 0 },
  };
  let focus = pin;
  let changeAtApproval = false;
  const events = [];
  const control = {
    id: "one",
    role: "button",
    name: "Next",
    x: 480,
    y: 365,
    width: 40,
    height: 30,
  };
  const submit = loadCommand(
    t,
    class {
      constructor() {
        assert.fail("no model");
      }
    },
    {
      active: () => 123n,
      typing: () => false,
      click: assert.fail,
      press: assert.fail,
      move: assert.fail,
    },
    () => ({ x: 200, y: 200 }),
    {
      foreground: async () => focus,
      desktopCapturer: {
        getSources: async (options) => {
          assert.deepEqual(options, {
            types: ["window"],
            thumbnailSize: { width: 0, height: 0 },
            fetchWindowIcons: false,
          });
          return [{ id: "screen:123:0" }, { id: "window:123:0" }];
        },
      },
      media: (data) => {
        assert.equal(data.windowOnly, true);
        return events.includes("press") ? "after" : "before";
      },
      access: {
        close() {},
        run: async (method) => {
          if (method === "snapshot")
            return { window: "w", controls: [control] };
          if (method === "press") events.push("press");
          return true;
        },
      },
      approve: async (proposal, _, { display }) => {
        assert.deepEqual(display.workArea, workArea);
        assert.equal(proposal.item.name, "Next");
        events.push("review");
        if (changeAtApproval) focus = { ...pin, token: "other" };
        return true;
      },
    },
  );
  t.after(submit.stop);
  const bar = submit.bar;
  assert.equal(await bar.source(), null);
  await submit({}, "private request");
  assert.match(submit.last().text, /shortcut/);
  bar.prepareSelection("different");
  await submit({}, "use this window");
  assert.equal(await bar.source(), null);
  bar.prepareSelection("w");
  await submit({}, "use this window");
  assert.equal(submit.last().text, "Using this window only.");
  assert.deepEqual(await bar.source(), { video: { id: "window:123:0" } });
  assert.equal(await bar.take("frame"), "before");
  await assert.rejects(bar.take("record", 1), /One window only/);
  const click = { action: "click", x: 500, y: 500 };
  await bar.observe("before");
  await assert.rejects(
    bar.act([click, { action: "open", text: "browser" }]),
    /One window only/,
  );
  await assert.rejects(bar.act([{ ...click, x: 10 }]), /One window only/);
  assert.deepEqual(events, []);
  await bar.act([click]);
  assert.deepEqual(events, ["review", "press"]);
  changeAtApproval = true;
  await bar.observe("after");
  await assert.rejects(bar.act([click]), /shortcut/);
  assert.deepEqual(events, ["review", "press", "review"]);
  assert.equal(await bar.source(), null);
  await assert.rejects(bar.take("frame"), /shortcut/);
  focus = pin;
  submit.stop();
  assert.equal(await bar.source(), null);
  await assert.rejects(bar.take("frame"), /shortcut/);
});
test("Look again can inspect a model result but cannot execute more desktop actions", async (t) => {
  const inputs = [];
  let blocked = false;
  class Client {
    constructor(_, callbacks) {
      this.callbacks = callbacks;
      this.interrupt = callbacks.cancel;
    }
    async ask(text) {
      inputs.push(text);
      if (inputs.length === 1) return;
      await assert.rejects(
        this.callbacks.act([{ action: "scroll", dy: 40 }]),
        /only checks/,
      );
      blocked = true;
      this.callbacks.done("I looked again");
    }
    close() {}
  }
  const submit = loadCommand(t, Client, { scroll: assert.fail });
  t.after(submit.stop);
  await submit({}, "Read a document");
  submit.bar.uncertain();
  assert.equal(submit.last().notice.right.act, "carry");
  await submit.next("carry");
  assert.equal(blocked, true);
  assert.equal(inputs.length, 2);
  assert.match(inputs[1], /without taking any action/);
});

for (const platform of ["darwin", "win32", "linux"]) {
  test(
    platform +
      " window selection binds the pre-shortcut foreground identity and native geometry",
    async (t) => {
      let generation = 1;
      const pid = process.pid + 100;
      let scale = platform === "win32" ? 2 : 1;
      const bounds = { x: -600, y: 20, width: 600, height: 480 };
      const frame = Object.fromEntries(
        Object.entries(bounds).map(([k, v]) => [k, v * scale]),
      );
      const handle = { darwin: "941", win32: "942", linux: "943" }[platform];
      const desktopCapturer = {
        getSources: async ({ types }) => {
          assert.deepEqual(types, ["window"]);
          return [{ id: "window:" + handle + ":0" }, { id: "window:99:0" }];
        },
      };
      const access = {
        close() {},
        focus: async () => ({
          window: "stable-" + generation,
          source: "943",
          frame,
        }),
      };
      const submit = loadCommand(
        t,
        class {
          constructor() {
            assert.fail("no model");
          }
        },
        { active: () => 942n, monitorPixels: assert.fail },
        () => ({ x: 0, y: 0 }),
        {
          platform,
          desktopCapturer,
          access,
          scale: () => scale,
          frontWindow: () => pid + ":" + generation,
          macSource: (owner, rect) =>
            owner === pid && rect === frame ? "941" : null,
        },
      );
      t.after(submit.stop);
      await submit.bar.showFromShortcut();
      generation++;
      await submit({}, "use this window");
      assert.equal(
        submit.bar.selection(),
        null,
        "never authorize a replacement that reused an ID",
      );
      await submit.bar.showFromShortcut();
      await submit({}, "use this window");
      const pin = submit.bar.selection();
      assert.equal(pin?.id, handle);
      assert.deepEqual(pin.frame, frame);
      assert.deepEqual(pin.display.bounds, bounds);
      if (platform === "win32")
        assert.deepEqual(submit.bar.inputPixels(), frame);
      assert.deepEqual(await submit.bar.source(), {
        video: { id: "window:" + handle + ":0" },
      });
      scale = 1.5;
      assert.equal(
        await submit.bar.source(),
        null,
        "fail closed if the scale changes",
      );
      scale = platform === "win32" ? 2 : 1;
      generation++;
      assert.equal(
        await submit.bar.source(),
        null,
        "changed owner is never shared",
      );
    },
  );
}

test("Kaori context reaches the AI and its reply is spoken", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kaori-main-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const { Kaori } = require("../app/kaori");
  const asked = [];
  const heard = [];
  const spoken = [];
  let client;
  class Client {
    constructor(_, callbacks) {
      client = callbacks;
    }
    async ask(text) {
      asked.push(text);
    }
    audio(bytes) {
      heard.push([...bytes]);
    }
    interrupt() {}
    close() {}
  }
  const command = loadCommand(t, Client, {}, () => ({ x: 0, y: 0 }), {
    memory: new Kaori(path.join(folder, "kaori.json")),
    spoke: (speech) => spoken.push(speech.text),
  });
  await command({}, "kaori remember wiki means the team notes tab");
  assert.equal(command.last().text, "Kaori saved that.");
  assert.deepEqual(asked, []);
  await command({}, "open Jellyfin");
  assert.deepEqual(asked, ["open Jellyfin"]);
  for (const entry of ["- jellyfin:", "- folia:", "- wiki: the team notes tab"])
    assert.ok(client.preferences.includes(entry), entry);
  client.done("Opened Jellyfin.");
  assert.deepEqual(spoken, ["Opened Jellyfin."]);
  command.bar.listen();
  t.after(() => command.stop());
  require("electron").ipcMain.emit("audio", {}, Buffer.from([1, 2]));
  assert.deepEqual(heard, [[0, 0]]);
});

test("one voice reads a reply: Kokoro when installed, else the computer’s", async (t) => {
  let client;
  class Client {
    constructor(_, callbacks) {
      client = callbacks;
    }
    async ask() {}
    interrupt() {}
    close() {}
  }
  let installed = true;
  const made = [];
  const spoken = [];
  const command = loadCommand(t, Client, {}, () => ({ x: 0, y: 0 }), {
    kokoro: {
      installed: () => installed,
      state: () => (installed ? "ready" : "missing"),
      generate: async (text, speaker) => {
        made.push([text, speaker]);
        return { samples: new Float32Array(2400), rate: 24000 };
      },
    },
    spoke: (speech) => spoken.push(speech),
  });
  const reply = async () => {
    await command({}, "open Jellyfin");
    client.done("Opened Jellyfin.");
    await new Promise(setImmediate);
  };
  await reply();
  assert.deepEqual(made, [["Opened Jellyfin.", 2]]);
  assert.equal(spoken.length, 1);
  assert.ok(spoken[0].audio && !spoken[0].text);
  installed = false;
  await reply();
  assert.equal(made.length, 1);
  assert.equal(spoken.length, 2);
  assert.equal(spoken[1].text, "Opened Jellyfin.");
});

test("annotation commands stay on this computer", async (t) => {
  const asked = [];
  class Client {
    async ask(text) {
      asked.push(text);
    }
    interrupt() {}
    close() {}
  }
  const command = loadCommand(t, Client, {}, () => ({ x: 0, y: 0 }));
  await command({}, "clear annotations");
  assert.equal(command.last().text, "No annotation is pinned.");
  await command({}, "pin this");
  assert.match(command.last().text, /next annotation/);
  assert.deepEqual(asked, []);
});

// A request that stays under way until the test ends it.
function pausable(t, options = {}, driver = {}) {
  const seen = {
    asked: [],
    audio: [],
    clients: 0,
    paused: 0,
    closed: 0,
    ui: [],
  };
  class Client {
    constructor(_, callbacks) {
      seen.client = callbacks;
      seen.clients++;
    }
    async ask(text) {
      seen.asked.push(text);
      seen.client.status("Thinking…");
    }
    audio(bytes) {
      seen.audio.push(bytes);
    }
    pause() {
      seen.paused++;
    }
    interrupt() {}
    close() {
      seen.closed++;
    }
  }
  const command = loadCommand(
    t,
    Client,
    driver,
    () => ({ x: 0, y: 0 }),
    options,
  );
  const { webContents } = command.bar;
  const send = webContents.send;
  webContents.send = (channel, name, data) => {
    seen.ui.push([name, data]);
    send(channel, name, data);
  };
  const emit = (channel, ...args) =>
    require("electron").ipcMain.emit(
      channel,
      { sender: webContents, senderFrame: webContents.mainFrame },
      ...args,
    );
  t.after(() => emit("stop"));
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  };
  return { command, seen, emit, settle };
}

test("Pause keeps the request, and Resume carries it on", async (t) => {
  const { command, seen, emit, settle } = pausable(t);
  await command({}, "open WhatsApp and text myself hello");
  emit("pause");
  assert.equal(seen.paused, 1);
  assert.equal(seen.closed, 0);
  assert.deepEqual(
    seen.ui.filter(([name]) => name === "held"),
    [["held", true]],
  );
  // Nothing is heard or asked while paused.
  emit("audio", Buffer.alloc(960));
  await settle();
  assert.equal(seen.audio.length, 0);
  assert.equal(seen.asked.length, 1);
  emit("next", "resume");
  await settle();
  assert.equal(seen.clients, 1);
  assert.match(seen.asked[1], /^Carry on with this request that was paused/);
  assert.match(seen.asked[1], /text myself hello/);
  emit("next", "resume");
  await settle();
  assert.equal(seen.asked.length, 2, "a second press resumes nothing");
});

test("End session stops everything and clears the request", async (t) => {
  const { command, seen, emit, settle } = pausable(t);
  await command({}, "open WhatsApp and text myself hello");
  emit("pause");
  emit("end");
  assert.equal(seen.closed, 1);
  assert.equal(command.last().text, "Session ended. Context cleared.");
  assert.ok(seen.ui.some(([name]) => name === "ended"));
  emit("next", "resume");
  await settle();
  assert.equal(seen.asked.length, 1);
  await command({}, "open Jellyfin");
  assert.equal(seen.clients, 2);
});

test("Pause lets the key under way finish and sends nothing after it", async (t) => {
  const pressed = [];
  let emit;
  const made = pausable(
    t,
    { platform: "linux" },
    {
      typing: () => false,
      press: async (key) => {
        pressed.push("down " + key);
        emit("pause");
        await new Promise(setImmediate);
        pressed.push("up " + key);
      },
    },
  );
  emit = made.emit;
  const { command, seen, settle } = made;
  await command({}, "move around");
  await assert.rejects(
    seen.client.act(
      [
        { action: "press", text: "down" },
        { action: "press", text: "up" },
      ],
      true,
    ),
  );
  await settle();
  assert.deepEqual(pressed, ["down down", "up down"]);
});

test("talking over a reply hushes it and starts nothing", async (t) => {
  const { command, seen, emit, settle } = pausable(t);
  await command({}, "open Jellyfin");
  seen.client.done("Here is a long answer about your files.");
  command.bar.listen();
  const loud = Buffer.from(new Int16Array(480).fill(9000).buffer);
  const quiet = Buffer.alloc(960);
  for (let i = 0; i < 40; i++) emit("audio", quiet);
  for (let i = 0; i < 20; i++) emit("audio", loud);
  await settle();
  assert.ok(seen.ui.some(([name]) => name === "hush"));
  assert.deepEqual(
    seen.ui.filter(([name]) => name === "speaking").map(([, on]) => on),
    [true, false],
  );
  assert.ok(seen.audio.every((bytes) => bytes.every((byte) => !byte)));
  assert.equal(seen.asked.length, 1);
  assert.equal(seen.closed, 0);
});

test("a message that was never sent is not reported as done", async (t) => {
  const spoken = [];
  const { command, seen } = pausable(t, {
    spoke: (speech) => spoken.push(speech),
  });
  await command({}, "send Sam a WhatsApp saying hi");
  seen.client.done("Done");
  assert.match(command.last().text, /^Couldn’t confirm the message was sent/);
  assert.deepEqual(spoken, []);
});

test("a pause that was left behind doesn’t block the next one", async (t) => {
  const { command, seen, emit } = pausable(t);
  await command({}, "open Jellyfin");
  emit("pause");
  await command({}, "what is in Jellyfin now");
  emit("pause");
  assert.equal(seen.paused, 2);
  assert.deepEqual(
    seen.ui.filter(([name]) => name === "held").map(([, on]) => on),
    [true, false, true],
  );
});

test("a reply that WhatsApp’s window isn’t visible is checked first", async (t) => {
  const id = require.resolve("../app/controls/front");
  const real = require(id);
  const original = require.cache[id];
  require.cache[id] = {
    loaded: true,
    exports: {
      ...real,
      frontApp: () => ({ id: "WhatsApp.Root.exe", name: "WhatsApp.Root" }),
      visibleApps: () => ["whatsapp.root.exe"],
    },
  };
  t.after(() => {
    if (original) require.cache[id] = original;
    else delete require.cache[id];
  });
  const { command, seen, settle } = pausable(t, { platform: "win32" });
  await command({}, "open WhatsApp and text myself hello");
  seen.client.done(
    "I tried opening WhatsApp, but its window isn’t visible yet.",
  );
  await settle();
  assert.match(command.last().text, /WhatsApp is open; /);
  assert.doesNotMatch(command.last().text, /isn’t visible/);
});
