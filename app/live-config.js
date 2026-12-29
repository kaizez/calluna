// Which decision model the person set up. There is no default and no fallback.
// A key belongs to one address, is stored encrypted and is never shown again.
const {
  endpointModel,
  chatModel,
  formats,
  normalizeEndpoint,
} = require("./decision-model");

const variable = "OPENSKY_DECISION_URL";
// The format that means OneJev on this computer.
const local = "onejev";

// Read once at startup. The key then leaves the environment, so that no
// program Opensky starts inherits it.
function takeDecisionEnvironment(env) {
  const taken = {};
  for (const name of [
    variable,
    "OPENSKY_DECISION_FORMAT",
    "OPENSKY_DECISION_MODEL",
    "OPENSKY_DECISION_KEY",
  ])
    if (env[name] !== undefined) taken[name] = env[name];
  delete env.OPENSKY_DECISION_KEY;
  return taken;
}

// Null if nothing usable is set. An environment variable wins, as for keys.
function decisionSettings(config, storage, env = process.env) {
  if (env[variable]) {
    const url = env[variable];
    const format = formats.includes(env.OPENSKY_DECISION_FORMAT)
      ? env.OPENSKY_DECISION_FORMAT
      : /\/(?:v1|chat\/completions)\/?$/.test(url)
        ? "openai"
        : "proposals";
    return {
      url,
      format,
      model: env.OPENSKY_DECISION_MODEL || "",
      key: env.OPENSKY_DECISION_KEY || "",
      source: "environment",
    };
  }
  const saved = config.decision;
  if (saved?.format === local)
    return { url: "", format: local, model: "", key: "", source: "settings" };
  if (!saved?.url) return null;
  let key = "";
  if (saved.key) {
    try {
      key = storage.decryptString(Buffer.from(saved.key, "base64"));
    } catch {
      // A key from another computer. The model will refuse, and says so.
    }
  }
  return {
    url: saved.url,
    format: saved.format,
    model: saved.model || "",
    key,
    source: "settings",
  };
}

// The new config, or an error to show. An empty address removes the model.
function saveDecision(config, input, storage) {
  const { url = "", format, model = "", key = "" } = input ?? {};
  if ([url, model, key].some((value) => typeof value !== "string"))
    throw Error("That setting couldn’t be changed.");
  const next = { ...config };
  // The model on this computer has no address, name or key.
  if (format === local) {
    next.decision = { format: local };
    return next;
  }
  if (!url.trim()) {
    delete next.decision;
    return next;
  }
  if (!formats.includes(format))
    throw Error("That setting couldn’t be changed.");
  const address = normalizeEndpoint(url, format);
  if (model.length > 200 || key.length > 4096)
    throw Error("That setting couldn’t be changed.");
  if (format === "openai" && !model.trim())
    throw Error("Enter the model’s name.");
  next.decision = { url: address, format, model: model.trim() };
  if (key.trim()) {
    if (!storage.isEncryptionAvailable())
      throw Error("This computer can’t store the key safely.");
    next.decision.key = storage.encryptString(key.trim()).toString("base64");
  } else if (config.decision?.url === address && config.decision.key)
    next.decision.key = config.decision.key;
  return next;
}

// `options.local` makes the model on this computer, or gives null if it isn't
// installed or can't run here.
function createModel(settings, options) {
  if (settings?.format === local) return options?.local?.() ?? null;
  if (!settings?.url) return null;
  try {
    return settings.format === "openai"
      ? chatModel({ ...options, ...settings })
      : endpointModel({ ...options, ...settings });
  } catch {
    // A bad address from an environment variable counts as not set up.
    return null;
  }
}

module.exports = {
  takeDecisionEnvironment,
  decisionSettings,
  saveDecision,
  createModel,
  variable,
  local,
};
