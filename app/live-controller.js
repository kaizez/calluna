// The app's side of the live loop. It owns one LiveAgent session, looks at the
// desktop as often as the loop needs, and says what happened. It never sends
// input: steps go to `execute`, which is Opensky's usual pipeline.
const { LiveAgent } = require("./live-agent");

// Between looks while somebody is listening and nothing is asked yet. Kept
// below the age at which an observation is too old to act on.
const warmMs = 1500;
// A finished request that nothing moves along is given up after this long.
const stallMs = 30000;
const settled = ["ask", "blocked", "done"];

class LiveController {
  constructor({
    model,
    execute,
    observe,
    picture,
    notes,
    on = {},
    clock = Date.now,
    stall = stallMs,
    agentOptions = {},
  }) {
    Object.assign(this, { execute, observe, picture, notes, on, clock, stall });
    this.model = model;
    this.agentOptions = agentOptions;
    this.agent = null;
    this.listening = false;
    // Paused by the person, and not by something that went wrong.
    this.held = false;
    this.error = "";
    this.action = "";
  }
  // Started on the first words, so that nothing runs before it's needed.
  session() {
    if (this.agent && !this.agent.state.ended) return this.agent;
    const model = this.model();
    if (!model) return null;
    this.agent = new LiveAgent({
      needsSight: true,
      ...this.agentOptions,
      decideMs: model.decideMs ?? this.agentOptions.decideMs,
      clock: this.clock,
      model: {
        hostBuilt: model.hostBuilt,
        decide: async (input, options) => {
          this.on.thinking?.();
          // Only a model on this computer asks for one. Without it, the
          // words and controls go alone.
          const image = model.wantsPicture
            ? await Promise.resolve(this.picture?.()).catch(() => null)
            : null;
          const reply = await model.decide(input, {
            ...options,
            ...(image && { image }),
          });
          this.error = "";
          return reply;
        },
      },
      execute: async (steps, options) => {
        this.action = steps.map(({ action }) => action).join(", ");
        this.changed();
        const result = await this.execute(steps, options);
        if (result?.result)
          this.agent?.observe({
            type: "value",
            key: "last_step_result",
            value: String(result.result),
          });
        return result;
      },
      refresh: () => this.look(),
      notes: this.notes,
      onEvent: (event) => this.happened(event),
    });
    return this.agent;
  }
  // Partial and finished words. False if there's no model to take them.
  hear(words, { final = false, utterance } = {}) {
    const agent = this.session();
    if (!agent) return false;
    // New words are a new instruction. They take the place of a paused one.
    if (agent.state.paused) {
      agent.cancel();
      agent.unpause();
      this.held = false;
    }
    const fresh =
      utterance === undefined
        ? agent.state.speech.final
        : utterance !== agent.utterance;
    this.progress = this.clock();
    this.on.goal?.(words, { final, fresh });
    agent.hear(words, { final, utterance });
    this.changed();
    this.look();
    return true;
  }
  // One look at the desktop. Looks never overlap.
  look() {
    const { agent } = this;
    if (!agent || agent.state.ended || agent.state.paused)
      return Promise.resolve();
    return (this.looking ??= (async () => {
      try {
        const events = await this.observe({
          goal: !!agent.state.goal,
          // Stop, Pause or the end of listening ends the looking.
          alive: () =>
            agent === this.agent &&
            !agent.state.paused &&
            (this.listening || !!agent.state.goal),
        });
        if (agent === this.agent)
          for (const event of events ?? []) agent.observe(event);
      } catch {
        // A missed look is made up by the next one. Steps need fresh ones.
      } finally {
        this.looking = null;
        this.schedule();
      }
    })());
  }
  schedule() {
    clearTimeout(this.timer);
    const { agent } = this;
    if (!agent) return;
    const wait =
      agent.sampleIn() ??
      (this.listening && !agent.state.paused && !agent.state.ended
        ? warmMs
        : null);
    if (wait === null) return;
    this.timer = setTimeout(() => {
      this.giveUp();
      this.look().then(() => this.schedule());
    }, wait);
    this.timer.unref?.();
  }
  giveUp() {
    const { agent } = this;
    if (!agent || !this.working() || agent.executing) return;
    const { state } = agent;
    if (!state.speech.final || state.watches.length || state.pending) return;
    if (this.clock() - this.progress < this.stall) return;
    state.status = "blocked";
    agent.report("blocked", "Nothing changed, so there was no next step.");
  }
  // Whether a request is under way.
  working() {
    const state = this.agent?.state;
    return (
      !!state &&
      !!state.goal &&
      !state.paused &&
      !settled.includes(state.status)
    );
  }
  happened({ type, detail }) {
    const { agent } = this;
    if (!agent) return;
    if (["action", "verified", "waiting"].includes(type))
      this.progress = this.clock();
    if (type === "rejected")
      this.error = String(detail || "No answer").slice(0, 160);
    if (type === "verified") this.action = "";
    if (type === "waiting")
      this.on.waiting?.(agent.state.watches.at(-1)?.note || "");
    if (settled.includes(type) || type === "action_limit") {
      this.action = "";
      this.on.finished?.(
        type === "action_limit" ? "blocked" : type,
        type === "action_limit" ? "Too many steps for one request." : detail,
      );
    }
    if (type === "paused" && !this.holding)
      this.on.interrupted?.(agent.state.paused);
    if (type.startsWith("watch_")) this.on.watch?.(type, detail);
    this.changed();
    // A timer set for a slower pace must not delay what comes next.
    queueMicrotask(() => this.schedule());
  }
  // Whether a step already went out on the unfinished words of this sentence.
  ranEarly(utterance) {
    return (
      !!this.agent &&
      this.agent.utterance === utterance &&
      this.agent.early.length > 0
    );
  }
  setListening(on) {
    this.listening = !!on;
    // A pause that kept nothing doesn't stop the looking.
    if (on && this.agent?.state.paused && !this.agent.state.goal)
      this.agent.unpause();
    if (on && this.session()) this.look();
    else this.schedule();
  }
  pause() {
    const { agent } = this;
    if (!agent) return false;
    // Words that hadn't finished can't be taken up again.
    if (!agent.state.speech.final) this.cancel();
    const kept = !!agent.state.goal && !settled.includes(agent.state.status);
    this.held = true;
    this.holding = true;
    agent.pause("Paused");
    this.holding = false;
    this.schedule();
    this.changed();
    return kept;
  }
  resume() {
    this.held = false;
    this.progress = this.clock();
    this.agent?.resume();
    this.schedule();
    this.changed();
  }
  // Drops the request. The session stays for the next one.
  cancel() {
    const { agent } = this;
    if (!agent) return;
    this.held = false;
    this.action = "";
    agent.cancel();
    agent.unpause();
    this.schedule();
    this.changed();
  }
  // Forgets everything, such as when the session ends or the model changes.
  end() {
    clearTimeout(this.timer);
    this.listening = this.held = false;
    this.action = this.error = "";
    const { agent } = this;
    // Nothing was started, so there's nothing to show a change of.
    if (!agent) return;
    this.agent = null;
    agent.end();
    this.changed();
  }
  // What the person can see of it. All of it is in memory only.
  view() {
    const state = this.agent?.state;
    const goal = state?.goal ?? "";
    return {
      goal,
      partial: !!goal && !state.speech.final,
      app: state?.app?.foreground ?? "",
      action: this.action,
      result: state?.lastResult
        ? state.lastResult.action + ": " + state.lastResult.outcome
        : "",
      watches: (state?.watches ?? []).map(({ note, id }) => note || id),
      status: state?.status ?? "idle",
      paused: state?.paused ?? "",
      reason: state?.history.findLast(({ type }) =>
        ["ask", "blocked"].includes(type),
      )?.detail,
      error: this.error,
    };
  }
  changed() {
    this.on.changed?.();
  }
}

module.exports = { LiveController, warmMs, stallMs };
