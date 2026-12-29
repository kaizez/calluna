// OneJev as the live agent's decision model. It doesn't write text: it gives a
// probability for each of a list of lettered options. So the host lists what
// could be done with the controls and apps that are there now, the model picks,
// and the host builds the proposal, which decision-model.js checks like any
// other. Nothing here matches words against commands.
//
// The prompt layout and the way the answer is read follow OneJev's own
// llama.cpp backend (Apache-2.0): https://github.com/OmniJev/OneJev
const { appName, programs, folders, repeats } = require("./commands");
const { windowsApps } = require("./windows-apps");

const system =
  "Apply the question to the state. Choose exactly one of the listed options. " +
  "Respond with only its uppercase letter, with no explanation or reasoning.";
const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
// Two letters for longer lists. These are not one token in this vocabulary.
const split = new Set(
  "BQ BZ CJ CQ CZ DQ DZ EJ EY FJ FQ FV FZ GJ GK GQ GZ HJ IY JF JG JH JL JN JQ".split(
    " ",
  ),
);
const labels = [
  ...letters,
  ...letters.flatMap((a) =>
    letters.map((b) => a + b).filter((each) => !split.has(each)),
  ),
];
const maxControls = 60;
const maxTexts = 24;
// Below this it asks instead of acting. The loop refuses the same.
const sure = 0.7;

// The questions are worded as they worked best with the real model: one list of
// concrete things to do, and a short plain description of the moment.
const next = "Which action does the person want next?";
const which = "Which words should be typed? Leave out the command itself.";
const causes =
  "Does this step pay, delete, send, move files, run a command or accept terms?";
const keys = {
  enter: "press Enter",
  escape: "press Escape",
  tab: "press Tab to move to the next field",
  backspace: "press Backspace",
  "primary+l": "go to the address bar",
  "primary+t": "open a new tab",
  "primary+a": "select everything",
  "primary+c": "copy the selection",
  "primary+v": "paste",
};
const effectNames = {
  none: "no, none of these",
  pay: "it pays or buys",
  delete: "it deletes",
  send: "it sends or publishes",
  move: "it moves or renames files",
  run: "it runs a command",
  agree: "it accepts terms or installs",
};
// What the app says when it asks. i18n.js has the translations.
const unsure = "I’m not sure what to do next. Say it another way.";
const stuck = "I can’t do that from here.";

// Text from the screen can't end the state block or pose as the chat template.
const clean = (value) =>
  typeof value === "string"
    ? value
        .replace(/<(?=[|_/]|image:|video:|state|think)/gi, "‹")
        .replace(/\s+/g, " ")
        .slice(0, 500)
    : value;

function appList(platform) {
  const names = [...Object.keys(programs), ...folders];
  if (platform === "win32") names.push(...windowsApps);
  // Other names for the same program would only split the probability.
  return [...new Set(names.map(appName))].filter((name) => name !== "textedit");
}

// Every end of what was said, longest first. The model picks which of them is
// the text to type, if any.
function texts(goal) {
  const found = [];
  const words = goal.trim().split(/(?<=\s)/);
  for (let i = 0; i < words.length; i++) {
    const text = words.slice(i).join("").trim();
    if (text) found.push(text);
  }
  const quoted = goal.matchAll(/["“「『]([^"”」』]+)["”」』]/g);
  for (const [, text] of quoted) found.unshift(text);
  return [...new Set(found)].slice(0, maxTexts);
}

const place = ({ x, y }) =>
  (y < 333 ? "top" : y > 666 ? "bottom" : "middle") +
  " " +
  (x < 333 ? "left" : x > 666 ? "right" : "center");

// What could be done now, as options. Each one that acts builds its own
// proposal. `type` asks for the words afterwards.
function options(input, { ran = [], platform = process.platform } = {}) {
  const { state } = input;
  const offered = new Set(input.actions.map(({ name }) => name));
  const final = state.speech_final;
  const app = state.app?.foreground ?? "";
  const front = app ? { type: "foreground", app } : null;
  const used = (step) =>
    step.action !== "scroll" && ran.some((each) => repeats([each], [step]));
  const list = [];
  const add = (label, proposal) => {
    const { action, arguments: args } = proposal;
    if (!used({ action, ...args })) list.push({ label, proposal });
  };
  if (final) {
    const controls = state.screen.controls
      .filter(
        (each) =>
          each.enabled &&
          each.name &&
          Number.isFinite(each.x) &&
          Number.isFinite(each.y),
      )
      .slice(0, maxControls);
    const twice = new Set(
      controls
        .map(({ name }) => name)
        .filter((name, i, all) => all.indexOf(name) !== i),
    );
    for (const control of controls) {
      const { name, role, x, y, checked } = control;
      const only = ["radio", "tab"].includes(role);
      const toggles =
        typeof checked === "boolean" &&
        (only || ["checkbox", "switch"].includes(role));
      const target = { name, ...(role ? { role } : {}) };
      const about = [
        toggles && `${clean(role)}, ${checked ? "on" : "off"}`,
        twice.has(name) && place(control),
      ].filter(Boolean);
      const label =
        `“${clean(name)}”` + (about.length ? ` (${about.join(", ")})` : "");
      const press = (action, words, expected_result) =>
        offered.has(action) &&
        add(`${words} ${label}`, {
          action,
          target,
          arguments: { x, y },
          precondition: { type: "visible", ...target },
          expected_result,
        });
      // Choosing what is already chosen changes nothing to check.
      if (!(toggles && only && checked))
        press(
          "click",
          "click",
          toggles
            ? { type: "checked", ...target, equals: only || !checked }
            : { type: "controls_changed" },
        );
      // Files and folders in a list are opened or have a menu.
      if (["listitem", "treeitem"].includes(role)) {
        press("double_click", "double-click", { type: "controls_changed" });
        press("right_click", "open the menu of", { type: "controls_changed" });
      }
    }
  }
  if (front) {
    if (offered.has("open"))
      for (const name of appList(platform))
        add(`open ${name}`, {
          action: "open",
          arguments: { text: name, effect: "none" },
          precondition: front,
          expected_result: { type: "left", app },
        });
    if (offered.has("scroll"))
      for (const [label, dy] of [
        ["scroll down", 500],
        ["scroll up", -500],
      ])
        add(label, {
          action: "scroll",
          arguments: { dy, effect: "none" },
          precondition: front,
          expected_result: { type: "changed" },
        });
    if (final && offered.has("press"))
      for (const [text, label] of Object.entries(keys))
        add(label, {
          action: "press",
          arguments: { text, effect: "none" },
          precondition: front,
          expected_result: { type: "changed" },
        });
  }
  if (
    final &&
    offered.has("type") &&
    state.screen.values?.keyboard === "text box"
  )
    list.push({ label: "type words into the text box", type: true });
  list.push({
    label: final ? "wait for something to happen" : "wait for more words",
    status: "wait",
  });
  if (final)
    list.push(
      { label: "nothing: the request is already done", status: "done" },
      { label: "ask the person what they mean", status: "ask" },
      { label: "say that it cannot be done here", status: "blocked" },
    );
  return list.slice(0, labels.length);
}

// The words to type, among the ends of what was said.
function typing(text) {
  return {
    action: "type",
    arguments: { text, effect: "none" },
    precondition: { type: "value", key: "keyboard", equals: "text box" },
    expected_result: { type: "changed" },
  };
}

// What the model reads first. The controls are in the options.
function view(state, ran) {
  const done = ran.map((step) =>
    [step.action, clean(step.text ?? "")].join(" ").trim(),
  );
  return [
    `The person said: "${clean(state.goal)}"`,
    !state.speech_final && "The person is still speaking.",
    state.previous_goal &&
      `Before that they said: "${clean(state.previous_goal)}"`,
    `App in front: ${clean(state.app?.foreground ?? "")}`,
    state.screen.values?.keyboard === "text box" &&
      "A text box has the keyboard.",
    done.length && `Already done: ${done.join("; ")}`,
    state.last_result &&
      `Last result: ${state.last_result.action}: ${state.last_result.outcome}`,
    state.notes &&
      `Facts the person saved: ${clean(state.notes).slice(0, 600)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function prompt(state, question, choices, names) {
  const list = choices.map((each, i) => `${names[i]}. ${each}`).join("\n");
  const answer = choices.length > letters.length ? "label" : "letter";
  return (
    `<|im_start|>system\n${system}<|im_end|>\n` +
    `<|im_start|>user\n<state>\n${state}\n</state>\n\n` +
    `Question: ${question}\n\nOptions:\n${list}\n\n` +
    `Answer with one ${answer}: ${names.slice(0, choices.length).join(", ")}.<|im_end|>\n` +
    "<|im_start|>assistant\n<think>\n\n</think>\n\n"
  );
}

const maxReply = 1024 * 1024;
async function readJson(response) {
  if (!response.ok)
    throw Error("The local model returned " + response.status + ".");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxReply) throw Error("The local model sent too much.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// `server` resolves to the address of the bundled llama-server. Anything but
// this computer is refused, since a picture may go with the request.
function onejevModel({
  server,
  request = fetch,
  platform = process.platform,
  timeoutMs = 30000,
  wantsPicture = false,
}) {
  let known = null;
  async function call(url, path, body, signal) {
    return readJson(
      await request(url + path, {
        ...(body && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        redirect: "error",
        signal,
      }),
    );
  }
  async function connect(signal) {
    const url = await server();
    if (!/^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(url))
      throw Error("The local model has to be on this computer.");
    if (known?.url !== url) {
      const props = await call(url, "/props", null, signal);
      known = {
        url,
        ids: [],
        vision: !!props?.modalities?.vision,
        marker:
          typeof props?.media_marker === "string" ? props.media_marker : "",
      };
    }
    return known;
  }
  // The token of each answer label, checked to be exactly one.
  async function slots(model, count, signal) {
    for (let i = model.ids.length; i < count; i++) {
      const { tokens } = await call(
        model.url,
        "/tokenize",
        { content: labels[i], add_special: false },
        signal,
      );
      if (tokens?.length !== 1 || model.ids.includes(tokens[0]))
        throw Error("This model can’t read its answers.");
      model.ids.push(tokens[0]);
    }
    return model.ids.slice(0, count);
  }
  async function complete(model, text, image, extra, signal) {
    const body = await call(
      model.url,
      "/completion",
      {
        prompt: image
          ? { prompt_string: text, multimodal_data: [image] }
          : text,
        n_predict: 1,
        cache_prompt: true,
        temperature: 0,
        ...extra,
      },
      signal,
    );
    const top = body?.completion_probabilities?.[0];
    if (!top) throw Error("The local model sent no probabilities.");
    return top;
  }
  // The model's probability for each choice, as OneJev reads it: the chance
  // of each answer token, shared among the answer tokens alone.
  async function ask(model, state, question, choices, image, signal) {
    const count = choices.length;
    if (count === 1) return [1];
    const ids = await slots(model, count, signal);
    let text = prompt(state, question, choices, labels);
    if (image) text = text.replace("<image:1>", model.marker);
    const top = await complete(
      model,
      text,
      image,
      { n_probs: Math.max(64, 2 * count) },
      signal,
    );
    let found = new Map(
      (top.top_logprobs ?? []).map((each) => [each.id, each.logprob]),
    );
    let logits = ids.map((id) => found.get(id));
    if (!logits.every(Number.isFinite)) {
      // An answer token fell outside the listed ones. Ask for them by name.
      const forced = await complete(
        model,
        text,
        image,
        {
          n_probs: count,
          post_sampling_probs: true,
          samplers: ["temperature"],
          temperature: 1,
          logit_bias: ids.map((id) => [id, 100]),
        },
        signal,
      );
      found = new Map(
        (forced.top_probs ?? []).map((each) => [each.id, each.prob]),
      );
      logits = ids.map((id) => Math.log(Math.max(found.get(id) ?? 0, 1e-30)));
    }
    const best = Math.max(...logits);
    const weights = logits.map((each) => Math.exp(each - best));
    const sum = weights.reduce((a, b) => a + b, 0);
    if (!Number.isFinite(sum) || !(sum > 0))
      throw Error("The local model sent no probabilities.");
    return weights.map((each) => each / sum);
  }
  async function pick(model, state, question, choices, image, signal) {
    const all = await ask(model, state, question, choices, image, signal);
    const at = all.indexOf(Math.max(...all));
    return { at, p: all[at], all };
  }

  async function decide(input, { signal, ran = [], image } = {}) {
    const limit = AbortSignal.any([
      AbortSignal.timeout(timeoutMs),
      ...(signal ? [signal] : []),
    ]);
    const model = await connect(limit);
    const picture =
      image && model.vision && model.marker
        ? image.replace(/^data:image\/\w+;base64,/, "")
        : "";
    const list = options(input, { ran, platform });
    const final = input.state.speech_final;
    const state =
      view(input.state, ran) + (picture ? "\nScreen: <image:1>" : "");
    const reply = (value) => ({ proposals: [value] });
    // Words may still be coming, so nothing is asked about yet.
    const doubt = (confidence) =>
      reply(
        final
          ? { status: "ask", confidence, reason: unsure }
          : { status: "wait", confidence },
      );
    const first = await pick(
      model,
      state,
      next,
      list.map(({ label }) => label),
      picture,
      limit,
    );
    const chosen = list[first.at];
    let { proposal } = chosen;
    let confidence = first.p;
    let { label } = chosen;
    if (chosen.status) {
      const { status } = chosen;
      if (status === "wait") return reply({ status, confidence });
      if (status === "ask" || confidence < 0.5) return doubt(confidence);
      return reply({
        status,
        confidence,
        ...(status === "blocked" && { reason: stuck }),
      });
    }
    if (chosen.type) {
      const found = texts(input.state.goal);
      if (!found.length) return doubt(confidence);
      const words = await pick(
        model,
        `The person said: "${clean(input.state.goal)}"`,
        which,
        found.map((text) => `“${clean(text)}”`),
        "",
        limit,
      );
      // Both choices had to be right.
      confidence *= words.p;
      proposal = typing(found[words.at]);
      label = "type";
    }
    if (confidence < sure) return doubt(confidence);
    const args = { ...proposal.arguments };
    if (!args.effect) {
      const names = Object.keys(effectNames).filter((name) =>
        input.argument_schema.effect.enum.includes(name),
      );
      const effect = await pick(
        model,
        `Next step on the computer: ${label}`,
        causes,
        names.map((name) => effectNames[name]),
        "",
        limit,
      );
      // A weak “none” leans to the effect that makes Opensky ask first.
      const rest = effect.all.map((p, i) => (names[i] === "none" ? -1 : p));
      args.effect =
        names[effect.at] === "none" && effect.p < 0.35
          ? names[rest.indexOf(Math.max(...rest))]
          : names[effect.at];
    }
    return reply({ status: "act", confidence, ...proposal, arguments: args });
  }

  return {
    // The host wrote the proposal, including what should be seen afterwards.
    hostBuilt: true,
    wantsPicture,
    decideMs: timeoutMs + 1000,
    decide,
  };
}

module.exports = { onejevModel, options, texts, labels, unsure, stuck };
