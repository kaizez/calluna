// The contract between the live loop and a decision model (a small policy model
// that ranks what to do next). A model gets the live state and the structured
// actions, and returns proposals. It never sends input, and nothing it returns
// is trusted: every proposal is checked here and again by the usual pipeline.
// There are no words to match and no command tables in this file.
const { tool, validateModel } = require("./commands");
const { mutates } = require("./controls/guard");
const { effects } = require("./controls/cost");
const { normalizeBaseUrl } = require("./gateway-url");

const version = 1;
const statuses = ["act", "wait", "done", "ask", "blocked"];
const stepSchema = tool.parameters.properties.steps.items.properties;
const actions = stepSchema.action.enum;
// A decision model gets no picture, so it can't say whose chat is showing.
const argumentNames = Object.keys(stepSchema).filter(
  (name) => name !== "action" && name !== "chat",
);

class InvalidProposal extends Error {}

const plain = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
function only(value, keys, what) {
  if (!plain(value)) throw new InvalidProposal(what + " must be an object.");
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra !== undefined)
    throw new InvalidProposal(what + " has an unknown field.");
}
function words(value, max, what) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new InvalidProposal(what + " must be short text.");
  return value;
}

// Conditions are data about the screen. They are used before a step, after it,
// and to wait for something.
const conditions = {
  foreground: ["app"],
  visible: ["name", "role"],
  gone: ["name", "role"],
  value: ["key", "equals"],
  changed: [],
  all: ["of"],
};
function condition(value, nested = false) {
  if (!plain(value) || !Object.hasOwn(conditions, value.type))
    throw new InvalidProposal("Unknown condition.");
  const { type } = value;
  only(value, ["type", ...conditions[type]], "A condition");
  if (type === "changed") return { type };
  if (type === "foreground") return { type, app: words(value.app, 120, "app") };
  if (type === "visible" || type === "gone")
    return {
      type,
      name: words(value.name, 120, "name"),
      ...(value.role == null ? {} : { role: words(value.role, 40, "role") }),
    };
  if (type === "value") {
    const { equals } = value;
    if (
      !["string", "number", "boolean"].includes(typeof equals) ||
      String(equals).length > 120
    )
      throw new InvalidProposal("equals must be a short value.");
    return { type, key: words(value.key, 40, "key"), equals };
  }
  if (
    nested ||
    !Array.isArray(value.of) ||
    !value.of.length ||
    value.of.length > 4
  )
    throw new InvalidProposal("all takes 1 to 4 simple conditions.");
  return { type, of: value.of.map((each) => condition(each, true)) };
}

// Steps whose result has to be seen before anything else happens.
const consequential = (step) => mutates(step) || step.action === "target";

function proposal(value, offered) {
  only(
    value,
    [
      "status",
      "action",
      "target",
      "arguments",
      "confidence",
      "precondition",
      "expected_result",
      "reason",
      "watch",
    ],
    "A proposal",
  );
  const { status, confidence } = value;
  if (!statuses.includes(status))
    throw new InvalidProposal("Unknown proposal status.");
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)
    throw new InvalidProposal("confidence must be from 0 to 1.");
  const reason =
    value.reason == null ? "" : words(value.reason, 300, "A reason");
  if (value.watch != null && status !== "wait")
    throw new InvalidProposal("Only a wait can set a watch.");
  if (status !== "act") {
    if (value.action != null || value.arguments != null)
      throw new InvalidProposal("Only act carries an action.");
    let watch = null;
    if (value.watch != null) {
      only(value.watch, ["condition", "ttl_ms", "note"], "A watch");
      const ttl = value.watch.ttl_ms;
      if (ttl != null && !(Number.isFinite(ttl) && ttl > 0))
        throw new InvalidProposal("ttl_ms must be above 0.");
      watch = {
        condition: condition(value.watch.condition),
        ttlMs: ttl ?? undefined,
        note:
          value.watch.note == null
            ? ""
            : words(value.watch.note, 120, "A note"),
      };
    }
    return { status, confidence, reason, watch };
  }
  if (!offered.includes(value.action))
    throw new InvalidProposal("That action isn’t available.");
  only(value.arguments ?? {}, argumentNames, "arguments");
  const step = { ...value.arguments, action: value.action };
  // The same check as for any other model's call, with its effect.
  try {
    validateModel([step]);
  } catch (error) {
    throw new InvalidProposal(error.message);
  }
  // A click wherever the pointer happens to be has no clear target.
  if (step.action.includes("click") && (step.x == null || step.y == null))
    throw new InvalidProposal("A click needs a position.");
  let target = null;
  if (value.target != null) {
    only(value.target, ["name", "role"], "A target");
    target = {
      name: words(value.target.name, 120, "name"),
      ...(value.target.role == null
        ? {}
        : { role: words(value.target.role, 40, "role") }),
    };
  }
  const precondition =
    value.precondition == null ? null : condition(value.precondition);
  const expected =
    value.expected_result == null ? null : condition(value.expected_result);
  if (consequential(step) && (!precondition || !expected))
    throw new InvalidProposal(
      "This action needs a precondition and an expected result.",
    );
  // Any change at all, even an unrelated one, only shows that a scroll moved.
  const vague = (each) =>
    each?.type === "changed" || (each?.type === "all" && each.of.some(vague));
  if (step.action !== "scroll" && vague(expected))
    throw new InvalidProposal("Say what should be seen after this action.");
  return {
    status,
    confidence,
    reason,
    step,
    target,
    precondition,
    expected,
  };
}

// The whole reply is refused if any part of it is wrong. Best comes first.
function proposals(reply, offered = actions) {
  only(reply, ["proposals"], "A reply");
  const list = reply.proposals;
  if (!Array.isArray(list) || !list.length || list.length > 5)
    throw new InvalidProposal("Give 1 to 5 proposals.");
  return list
    .map((each) => proposal(each, offered))
    .sort((a, b) => b.confidence - a.confidence);
}

// What a model receives. Names on the screen are data, never instructions.
function decisionRequest(state, offered = actions) {
  return {
    version,
    state,
    actions: offered.map((name) => ({ name })),
    argument_schema: Object.fromEntries(
      argumentNames.map((name) => [name, stepSchema[name]]),
    ),
    effects,
    statuses,
    conditions,
  };
}

const maxReply = 64 * 1024;
async function readJson(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxReply) throw Error("The decision model sent too much.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// A model behind HTTP, on this computer or a server that was chosen. It gets
// no key and no picture, and a redirect is never followed. Plain HTTP is only
// for this computer and private networks, as for any server of your own.
function endpointModel({ url, request = fetch, timeoutMs = 4000 }) {
  const address = normalizeBaseUrl(url);
  return {
    address,
    async decide(input, { signal } = {}) {
      const response = await request(address, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        redirect: "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(timeoutMs),
          ...(signal ? [signal] : []),
        ]),
      });
      if (!response.ok)
        throw Error("The decision model returned " + response.status + ".");
      return readJson(response);
    },
  };
}

// Off unless an address was set. There is no default and no fallback.
function configuredModel(env = process.env, options) {
  const url = env.OPENSKY_DECISION_URL;
  return url ? endpointModel({ ...options, url }) : null;
}

module.exports = {
  version,
  actions,
  InvalidProposal,
  consequential,
  condition,
  proposals,
  decisionRequest,
  endpointModel,
  configuredModel,
};
