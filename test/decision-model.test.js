const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const {
  InvalidProposal,
  proposals,
  decisionRequest,
  endpointModel,
  configuredModel,
} = require("../app/decision-model");

const save = { type: "visible", name: "Save", role: "button" };
const saved = { type: "visible", name: "Saved" };
const click = (extra = {}) => ({
  status: "act",
  action: "click",
  target: { name: "Save", role: "button" },
  arguments: { x: 500, y: 500, effect: "none" },
  confidence: 0.9,
  precondition: save,
  expected_result: saved,
  reason: "Save the sample file",
  ...extra,
});
const one = (proposal, offered) =>
  proposals({ proposals: [proposal] }, offered)[0];

test("proposals are ranked and become the usual steps", () => {
  const ranked = proposals({
    proposals: [{ status: "wait", confidence: 0.2 }, click()],
  });
  assert.deepEqual(
    ranked.map((p) => p.status),
    ["act", "wait"],
  );
  assert.deepEqual(ranked[0].step, {
    action: "click",
    x: 500,
    y: 500,
    effect: "none",
  });
});

test("unsafe or malformed proposals are refused", () => {
  const bad = [
    click({ action: "shell", arguments: { effect: "run" } }),
    // Every step says what it causes, and stays inside the screen.
    click({ arguments: { x: 500, y: 500 } }),
    click({ arguments: { x: 5000, y: 500, effect: "none" } }),
    // Neither a control reference nor the action can be slipped in.
    click({ arguments: { x: 1, y: 1, effect: "none", ref: "c1" } }),
    click({ arguments: { action: "press", effect: "none" } }),
    // A model without the picture can't say whose chat is showing.
    click({ arguments: { x: 1, y: 1, effect: "send", chat: "self" } }),
    click({
      action: "press",
      arguments: { text: "rm -rf /", effect: "none" },
    }),
    click({
      action: "open",
      arguments: { text: "some-program", effect: "none" },
    }),
    click({ arguments: { effect: "none" } }),
    click({ expected_result: { type: "changed" } }),
    click({ precondition: null }),
    click({ expected_result: null }),
    click({ expected_result: { type: "script", code: "true" } }),
    click({ confidence: 2 }),
    click({ status: "approve" }),
    click({ approved: true }),
    { status: "done", action: "click", confidence: 1 },
  ];
  for (const proposal of bad)
    assert.throws(
      () => one(proposal),
      InvalidProposal,
      JSON.stringify(proposal),
    );
  // An action that wasn't offered, and one bad entry spoiling a whole reply.
  assert.throws(() => one(click(), ["scroll"]), InvalidProposal);
  assert.throws(
    () => proposals({ proposals: [click(), { status: "wait" }] }),
    InvalidProposal,
  );
  for (const reply of [null, {}, { proposals: [] }, "click"])
    assert.throws(() => proposals(reply), InvalidProposal);
});

test("a request carries the state and the structured actions", () => {
  const request = decisionRequest({ goal: "sample" }, ["click", "scroll"]);
  assert.deepEqual(request.actions, [{ name: "click" }, { name: "scroll" }]);
  assert.ok(request.argument_schema.effect);
  assert.equal(request.argument_schema.chat, undefined);
  assert.equal(request.state.goal, "sample");
});

test("no model is used unless an address was set", () => {
  assert.equal(configuredModel({}), null);
  assert.equal(
    configuredModel({ OPENSKY_DECISION_URL: "http://127.0.0.1:9100/decide" })
      .address,
    "http://127.0.0.1:9100/decide",
  );
  for (const url of [
    "http://example.com/decide",
    "https://user:pass@example.com/decide",
    "https://example.com/decide?key=1",
    "file:///tmp/model",
  ])
    assert.throws(() => endpointModel({ url }), undefined, url);
});

test("the endpoint adapter posts JSON and follows no redirect", async (t) => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push({ url: req.url, headers: req.headers, body });
      if (req.url === "/moved")
        return res.writeHead(307, { location: "/decide" }).end();
      if (req.url === "/huge") return res.end("x".repeat(70 * 1024));
      if (req.url === "/broken") return res.writeHead(500).end();
      if (req.url === "/slow") return;
      res.end(
        JSON.stringify({ proposals: [{ status: "wait", confidence: 1 }] }),
      );
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const ask = (path, options) =>
    endpointModel({ url: base + path, ...options }).decide({ version: 1 });
  assert.equal((await ask("/decide")).proposals[0].status, "wait");
  assert.equal(seen[0].body, '{"version":1}');
  assert.equal(seen[0].headers.authorization, undefined);
  await assert.rejects(ask("/moved"));
  assert.equal(seen.filter((r) => r.url === "/decide").length, 1);
  await assert.rejects(ask("/huge"), /too much/);
  await assert.rejects(ask("/broken"), /500/);
  await assert.rejects(ask("/slow", { timeoutMs: 50 }));
});
