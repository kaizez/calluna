// The live loop: observe, decide, act, observe. It takes words while they are
// still being said and changes to the screen as they come. It never sends input
// itself. Steps go to `execute`, which must be Opensky's usual pipeline, with
// its checks, questions and Stop. live-controller.js runs it in the app.
const { LiveState } = require("./live-state");
const {
  actions: allActions,
  consequential,
  decisionRequest,
  proposals,
} = require("./decision-model");
const { repeats } = require("./commands");

// While words are still coming, only steps that are easy to undo may run.
const provisional = [
  "move",
  "scroll",
  "open",
  "label",
  "box",
  "line",
  "wait",
  "mark_list",
];
// The same verified step this many times for one goal, as in RUN-5.
const maxSame = 5;
const pointed = (step) => step.x != null || step.y != null;

// Settles with the promise, or fails as soon as the work is called off.
function unless(signal, promise) {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    Promise.resolve(promise)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

class LiveAgent {
  constructor({
    model,
    execute,
    refresh,
    actions = allActions,
    clock = Date.now,
    minConfidence = 0.7,
    retryBudget = 3,
    maxActions = 20,
    maxAgeMs = 2000,
    verifyMs = 5000,
    decideMs = 5000,
    maxDecisions = 200,
    notes,
    needsSight = false,
    onEvent = () => {},
  }) {
    if (typeof model?.decide !== "function")
      throw Error("A decision model is needed.");
    if (typeof execute !== "function") throw Error("An executor is needed.");
    Object.assign(this, {
      model,
      execute,
      refresh,
      actions,
      clock,
      minConfidence,
      retryBudget,
      maxActions,
      maxAgeMs,
      verifyMs,
      decideMs,
      maxDecisions,
      notes,
      needsSight,
      onEvent,
    });
    this.state = new LiveState(clock);
    this.epoch = 0;
    this.controller = new AbortController();
    this.running = null;
    this.executing = false;
    this.dirty = false;
    // True while a step waits for something newer to be seen.
    this.stalled = false;
    this.utterance = undefined;
    this.newGoal();
  }
  newGoal() {
    this.stalled = false;
    this.ran = [];
    this.refused = [];
    this.early = [];
    this.decisions = 0;
    this.state.retries = { budget: this.retryBudget, used: 0 };
    this.state.lastResult = null;
    this.state.confidence = null;
    this.state.status = "idle";
  }
  report(type, detail = "") {
    this.state.note(type, detail);
    this.onEvent({ type, detail });
  }
  // Ends what is under way. A step that already went out is never sent again.
  halt() {
    this.epoch++;
    this.controller.abort(Error("Cancelled"));
    this.controller = new AbortController();
    const { pending } = this.state;
    if (pending) {
      this.refused.push(pending.step);
      this.state.pending = null;
      this.state.lastResult = {
        action: pending.step.action,
        outcome: "unknown",
      };
    }
    clearTimeout(this.timer);
    this.dirty = false;
  }
  // Words as they are heard. A new utterance takes the place of the last one.
  // An `utterance` id, if the voice path has one, tells a correction of the
  // same words from a new request.
  hear(words, { final = false, utterance } = {}) {
    const { state } = this;
    if (state.ended || state.paused || typeof words !== "string") return;
    const starts =
      utterance === undefined
        ? state.speech.final
        : utterance !== this.utterance;
    // Without an id, the same finished words again aren't a new request.
    if (
      utterance === undefined &&
      starts &&
      final &&
      words.slice(0, 500) === state.goal
    )
      return;
    this.utterance = utterance;
    if (starts) {
      this.halt();
      state.unwatch();
      state.previousGoal = state.goal;
      this.newGoal();
    }
    if (!state.want(words, final)) return;
    if (state.status === "waiting" || state.status === "done")
      state.status = "idle";
    this.wake();
  }
  observe(event) {
    const { state } = this;
    if (state.paused) return;
    const { sequence } = state;
    const changed = state.apply(event);
    // A repeat is no news, but it can confirm a result or bring a fresh look.
    const settled = this.settle();
    const watches = state.checkWatches();
    watches.forEach((watch) => this.settled(watch));
    const looked = this.stalled && state.sequence !== sequence;
    if (changed || settled || watches.length || looked) this.wake();
  }
  settled(watch) {
    this.onEvent({ type: watch.type, detail: watch.note || watch.id });
    if (this.state.status === "waiting") this.state.status = "idle";
  }
  // Time passing: watches run out, and a result that never showed is given up.
  tick() {
    const settled = this.state.checkWatches();
    settled.forEach((watch) => this.settled(watch));
    const gaveUp = this.settle();
    if (settled.length || gaveUp) this.wake();
    this.schedule();
  }
  schedule() {
    clearTimeout(this.timer);
    const times = this.state.watches.map((watch) => watch.expiresAt);
    if (this.state.pending && !this.executing)
      times.push(this.state.pending.deadline);
    if (!times.length) return;
    this.timer = setTimeout(
      () => this.tick(),
      Math.max(10, Math.min(...times) - this.clock()),
    );
    this.timer.unref?.();
  }
  // Looks for the expected result. True once the step is settled either way.
  settle() {
    const { pending } = this.state;
    if (!pending || this.executing) return false;
    if (this.state.test(pending.expected, pending.since) === true) {
      this.state.pending = null;
      this.state.retries.used = 0;
      this.decisions = 0;
      this.state.lastResult = {
        action: pending.step.action,
        outcome: "verified",
      };
      this.report("verified", pending.step.action);
      return true;
    }
    if (this.clock() < pending.deadline) return false;
    this.state.pending = null;
    // Never the same click or words again. The model has to decide afresh.
    this.refused.push(pending.step);
    this.state.lastResult = {
      action: pending.step.action,
      outcome: "unconfirmed",
    };
    this.failed("unconfirmed", pending.step.action);
    return true;
  }
  failed(type, detail) {
    const { retries } = this.state;
    retries.used++;
    this.report(type, detail);
    if (retries.used >= retries.budget) {
      this.state.status = "blocked";
      this.report("blocked", "The retry budget is used up.");
    }
  }
  // Stops at once. Nothing looks or acts until resume.
  pause(reason = "Paused") {
    if (this.state.ended || this.state.paused) return;
    this.halt();
    this.state.paused = String(reason).slice(0, 160);
    this.report("paused");
  }
  resume() {
    if (this.state.ended || !this.state.paused) return;
    this.state.paused = "";
    // What was seen before the pause may be gone.
    this.state.expire();
    this.report("resumed");
    Promise.resolve(this.refresh?.()).catch(() => {});
    this.wake();
  }
  // Lifts a pause without taking up what was paused.
  unpause() {
    if (this.state.ended || !this.state.paused) return;
    this.state.paused = "";
    this.state.expire();
  }
  // Drops the request. The loop can take another one.
  cancel() {
    this.halt();
    this.state.unwatch();
    this.state.want("", true);
    this.newGoal();
    this.report("cancelled");
  }
  // Drops everything that was known.
  end() {
    this.halt();
    this.state.reset();
    this.state.ended = true;
    this.newGoal();
  }
  // How soon to look again, in milliseconds. Null means there's no need.
  sampleIn() {
    const { state } = this;
    if (state.ended || state.paused) return null;
    if (state.pending) return 150;
    if (!state.speech.final) return 250;
    if (state.watches.length) return 1000;
    return state.goal && !["ask", "blocked", "done"].includes(state.status)
      ? 1000
      : null;
  }
  wake() {
    this.dirty = true;
    if (this.running) return;
    this.running = (async () => {
      while (this.dirty) {
        // Observations that arrive together lead to one decision.
        await null;
        this.dirty = false;
        await this.cycle();
      }
    })()
      .catch((error) => this.pause(error?.message))
      .finally(() => {
        this.running = null;
        this.schedule();
      });
  }
  // Resolves when there is nothing left to decide for now.
  async idle() {
    while (this.running) await this.running;
  }
  ready() {
    const { state } = this;
    return (
      !state.ended &&
      !state.paused &&
      !state.pending &&
      !!state.goal &&
      !["ask", "blocked", "done"].includes(state.status)
    );
  }
  async cycle() {
    if (!this.ready()) return;
    const { state, epoch } = this;
    // A model that hasn't been shown anything yet would only guess, and its
    // answer would be out of date by the first look. So look first.
    const seen = (source) => state.fresh(source, this.maxAgeMs);
    if (this.needsSight && !["app", "uia", "frame"].some(seen)) {
      this.stalled = true;
      await this.refresh?.();
      return;
    }
    const { signal } = this.controller;
    const before = {
      ...state.mark(),
      intent: state.intent,
      goal: state.goal,
      utterance: this.utterance,
    };
    if (++this.decisions > this.maxDecisions) {
      state.status = "blocked";
      return this.report("blocked", "Too many decisions for one request.");
    }
    const limit = AbortSignal.any([signal, AbortSignal.timeout(this.decideMs)]);
    let ranked;
    try {
      const input = decisionRequest(state.snapshot(), this.actions);
      // Facts the person saved themselves. The host says what they are.
      const notes = this.notes?.();
      if (notes) input.state.notes = String(notes).slice(0, 6000);
      const { hostBuilt } = this.model;
      const reply = await unless(
        limit,
        this.model.decide(input, {
          signal: limit,
          // So that a model that picks from a list isn't offered these again.
          ...(hostBuilt && {
            ran: structuredClone([...this.ran, ...this.refused]),
          }),
        }),
      );
      if (epoch !== this.epoch) return;
      ranked = proposals(reply, this.actions, { hostBuilt });
    } catch (error) {
      if (epoch !== this.epoch) return;
      // The next observation asks again, within the budget.
      return this.failed("rejected", error?.message);
    }
    const [best] = ranked;
    // Words that only went on since the model was asked don't spoil a step
    // that is easy to undo. Anything else is decided again.
    const extended =
      !state.speech.final &&
      this.utterance === before.utterance &&
      state.goal.startsWith(before.goal) &&
      provisional.includes(best.step?.action) &&
      best.step.effect === "none";
    // Something else is wanted, or there, than what the model was told.
    if (
      (state.intent !== before.intent && !extended) ||
      state.scene !== before.scene
    ) {
      this.report("stale_decision");
      this.dirty = true;
      return;
    }
    state.confidence = best.confidence;
    if (best.status !== "act") return this.answer(best);
    const why = this.refusal(best, before);
    const stale = why === "stale_observation";
    // Ask for a fresh look once, not again and again.
    const ask = stale && !this.stalled;
    this.stalled = stale;
    if (why) {
      this.report(why, best.step.action);
      if (ask) await this.refresh?.();
      return;
    }
    await this.act(best, epoch, signal);
  }
  answer({ status, reason, watch }) {
    const { state } = this;
    if (watch) state.watch(watch);
    // Words may still be coming, so nothing is finished or asked yet.
    if (status !== "wait" && !state.speech.final) return;
    // A question or a block is for the person. Their words start the next turn.
    state.status = status === "wait" ? "waiting" : status;
    this.report(state.status, reason);
  }
  // Why the best step may not go out now, or "".
  refusal({ step, confidence, precondition, expected, target }, { visual }) {
    const { state } = this;
    const { speech } = state;
    if (confidence < this.minConfidence) return "low_confidence";
    if (
      !speech.final &&
      (!provisional.includes(step.action) || step.effect !== "none")
    )
      return "waiting_for_final_words";
    if (this.refused.some((each) => repeats([each], [step])))
      return "not_repeated";
    // Unfinished words get one step of each kind, however they change, and what
    // ran on them isn't run again when they're finished.
    const ranEarly = speech.final
      ? (each) => repeats([each], [step])
      : (each) => each.action === step.action;
    if (this.early.some(ranEarly)) return "not_repeated";
    if (this.ran.filter((each) => repeats([each], [step])).length >= maxSame)
      return "not_repeated";
    if (this.ran.length >= this.maxActions) {
      state.status = "blocked";
      return "action_limit";
    }
    const fresh = (source) => state.fresh(source, this.maxAgeMs);
    if (!["app", "uia", "frame"].some(fresh)) return "stale_observation";
    // A point is only good for the picture it was chosen on.
    if (pointed(step) && (!fresh("frame") || state.visual !== visual))
      return "stale_observation";
    if (precondition) {
      if (!sources(precondition).every(fresh)) return "stale_observation";
      if (state.test(precondition) !== true) return "precondition_unmet";
    }
    if (target && state.test({ type: "visible", ...target }) !== true)
      return "precondition_unmet";
    // A result that already holds can't show that the step did anything.
    if (expected && state.test(expected) === true) return "nothing_to_verify";
    return "";
  }
  async act({ step, expected }, epoch, signal) {
    const { state } = this;
    const since = state.mark();
    state.pending = {
      step,
      expected: expected ?? { type: "changed" },
      since,
      deadline: Infinity,
    };
    state.status = "acting";
    this.ran.push(step);
    if (!state.speech.final) this.early.push(step);
    this.report("action", step.action);
    this.executing = true;
    let result;
    try {
      // Awaited even if called off, so that two steps never run at once.
      result = await this.execute([structuredClone(step)], { signal });
    } catch (error) {
      // Stop, a takeover or a moved target. Only a person can carry on.
      if (epoch === this.epoch) this.pause(error?.message);
      return;
    } finally {
      this.executing = false;
    }
    if (epoch !== this.epoch) {
      this.dirty = true;
      return;
    }
    state.status = "idle";
    if (result?.sent === false) {
      state.pending = null;
      this.ran.pop();
      this.refused.push(step);
      state.lastResult = { action: step.action, outcome: "not_sent" };
      return this.failed("not_sent", step.action);
    }
    if (!expected && !consequential(step)) {
      state.pending = null;
      state.lastResult = { action: step.action, outcome: "sent" };
      // Look, and decide what comes next.
      await this.refresh?.();
      if (epoch === this.epoch) this.dirty = true;
      return;
    }
    state.pending.deadline = this.clock() + this.verifyMs;
    await this.refresh?.();
    if (epoch === this.epoch && this.settle()) this.dirty = true;
  }
}

// Where the facts behind a condition come from.
function sources(condition) {
  if (condition.type === "all") return condition.of.flatMap(sources);
  if (["foreground", "left"].includes(condition.type)) return ["app"];
  if (condition.type === "value") return ["value:" + condition.key];
  return ["changed", "controls_changed"].includes(condition.type)
    ? []
    : ["uia"];
}

module.exports = { LiveAgent, provisional };
