// What the current request is and how its steps went. This is bookkeeping for
// the one model loop that is already running, not a second one. It never sends
// input. It is forgotten with the next request or with End session.

// How every request to carry on begins. Such words are Opensky's, not the
// person's, so they never replace the goal.
const carry = "Carry on with this request";

const browsers = {
  zen: /\bzen\b/i,
  chrome: /\bchrome\b/i,
  edge: /\b(?:microsoft )?edge browser\b|\bmicrosoft edge\b|\bopen edge\b/i,
};
const named = (text) =>
  Object.keys(browsers).filter((name) => browsers[name].test(text));
const passive = (step) =>
  step.action === "wait" || step.action.startsWith("mark_");
const sends = (step) =>
  step.effect === "send" ||
  (step.action === "press" && /(?:^|\+)enter$/i.test(step.text ?? ""));

// Only a WhatsApp request that clearly asks to send. Reading or checking
// messages must never be pushed towards sending one.
const reading =
  /\b(?:read|check|show|find|search|summari[sz]e|draft)\b|\bdon['’]?t send\b|\bdo not send\b|\bwithout sending\b|\bmessages? from\b/i;
const sending =
  /\b(?:send|text|message|msg|dm)\s+(?:a |an |the )?(?!box\b|history\b)[\p{L}\p{N}“"']|\btell\s+\S+\s+(?:that|i\b)|(?:发|發|傳|传).{0,12}(?:消息|信息|訊息)|(?:发给|發給|傳給|传给)/iu;
const wantsMessage = (goal) =>
  /whats\s?app/i.test(goal) && sending.test(goal) && !reading.test(goal);
const ownChat =
  /\bmyself\b|\bmy ?self\b|\bmy own\b|\bmessage yourself\b|\bto me\b|\btext me\b|自己/i;
const asks = (reply) => /[?？]/.test(reply ?? "");
// Words that give up a request, or start another one.
const leaves =
  /^\s*(?:open|close|scroll|click|press|type|stop|cancel|never ?mind|forget)\b/i;

class Task {
  constructor(budget = 3) {
    this.budget = budget;
    this.begin("");
  }
  begin(goal) {
    const words = typeof goal === "string" ? goal.slice(0, 500) : "";
    if (words.startsWith(carry)) return;
    // The AI asked something, and this is the answer. The request goes on.
    if (this.waiting && words && !leaves.test(words)) {
      this.waiting = false;
      this.base = this.goal.slice(0, 500) + " — then the user said: ";
      this.goal = this.base + words;
      return;
    }
    this.goal = words;
    this.base = "";
    this.waiting = false;
    this.steps = this.failures = this.nudges = 0;
    this.last = this.blocker = "";
    this.status = "active";
    this.done = [];
    this.typed = new Set();
    this.drafted = this.sendTried = this.sent = this.declined = false;
    this.resumed = false;
    this.nudged = {};
  }
  // Words of the same request can still be coming in.
  hear(goal) {
    if (typeof goal !== "string" || goal.startsWith(carry)) return;
    // The first words of a new request looked like part of an answer.
    if (this.base && leaves.test(goal)) this.begin("");
    this.goal = this.base + goal.slice(0, 500);
  }
  // Paused or taken over, and now going on. Everything known stays.
  resume() {
    this.resumed = true;
    if (this.status !== "failed") this.status = "active";
  }
  // Why these steps may not go out, or "".
  refuse(steps) {
    if (steps.every(passive)) return "";
    if (this.status === "failed")
      return (
        "Stopped: " +
        this.blocker +
        " Nothing was done. Tell the user exactly what is blocked and do not claim success."
      );
    // After a pause or a reminder, the same words or Send must not go twice.
    if (this.resumed || this.nudges) {
      if (this.sendTried && steps.some(sends))
        return "Send was already used for this request, so nothing was done. Never send twice. Check the chat and tell the user what you see.";
      if (
        steps.some((s) => s.action === "type" && this.typed.has(s.text ?? ""))
      )
        return "That text was already typed for this request, so nothing was typed. Look at the screen and go on from there.";
    }
    const wanted = named(this.goal);
    const other =
      wanted.length &&
      steps.find(
        ({ action, text }) =>
          action === "open" &&
          (text === "browser" || text in browsers) &&
          !wanted.includes(text),
      );
    return other
      ? `The user named ${wanted.join(" and ")}, so ${other.text} was not opened. Never substitute another browser without asking.`
      : "";
  }
  // Called before steps go out, so that a stop part way still counts them.
  attempt(steps) {
    if (steps.some(sends)) this.sendTried = true;
  }
  wrote(text) {
    if (typeof text === "string" && text) this.typed.add(text);
  }
  // `ok` is true only if the result could be checked.
  record(action, ok, why = "") {
    this.steps++;
    this.last = action + (ok ? ": verified" : ": not confirmed");
    this.done = [...this.done, this.last].slice(-12);
    if (action === "target message box" && ok) this.drafted = true;
    if (action === "target send" && ok) this.sent = this.sendTried = true;
    if (ok) {
      this.failures = 0;
      return;
    }
    if (++this.failures >= this.budget) {
      this.status = "failed";
      this.blocker = `${this.failures} steps in a row could not be confirmed. Last: ${why || action}`;
    }
  }
  // A message that was asked for and that Send was never used for.
  unfinished() {
    return (
      this.status === "active" &&
      !this.sendTried &&
      !this.declined &&
      wantsMessage(this.goal)
    );
  }
  // Used for a message that can't be confirmed as sent.
  unsent() {
    return !this.sent && !this.declined && wantsMessage(this.goal);
  }
  // The AI ended its turn. If the request clearly isn't finished, this is what
  // to tell it, a few times at most. Otherwise "".
  carryOn(reply) {
    if (!this.unfinished() || asks(reply)) return "";
    const stage = this.drafted ? "send" : "draft";
    if (this.nudges >= 4 || (this.nudged[stage] ?? 0) >= 2) return "";
    this.nudged[stage] = (this.nudged[stage] ?? 0) + 1;
    this.nudges++;
    return `${carry}. It is not finished. ${this.summary()} Look at the new image first and never repeat a step that already ran. Next: ${this.next()} If you cannot go on, say exactly what is blocked.`;
  }
  next() {
    if (!wantsMessage(this.goal))
      return "Do only the part that is still missing.";
    if (this.sendTried)
      return "Check in the chat whether the message is there. Do not send it again. Report what you see.";
    if (this.drafted)
      return 'compare the text in the message box with what was asked, then use target "send" once.';
    return (
      "open WhatsApp if it is not in front, find the chat, " +
      (ownChat.test(this.goal)
        ? "confirm from its header that it is the user's own chat, marked (You) or Message yourself, and stop if you cannot confirm it, "
        : "confirm from its header that it is the right chat, ") +
      'then use target "message box" followed by one type step. If the message is already in the chat, do not write it again.'
    );
  }
  // What is known, as data for the AI that carries the request on.
  summary() {
    return [
      `Task state (data): goal ${JSON.stringify(this.goal)}`,
      this.done.length && "steps so far: " + this.done.join("; "),
      this.typed.size && "text was already typed",
      this.sendTried &&
        (this.sent
          ? "the message was sent and checked"
          : "Send was used, but the result is not confirmed"),
    ]
      .filter(Boolean)
      .join("; ")
      .concat(".");
  }
  // The request is over. A block or a named browser doesn't carry into the
  // next one, even if its words never arrive. A question keeps the goal.
  finish(confirmed = true, reply = "") {
    if (this.unfinished() && asks(reply)) {
      this.waiting = true;
      return;
    }
    if (this.status === "active")
      this.status = confirmed ? "completed" : "unconfirmed";
    else if (this.status === "failed") this.status = "blocked";
    this.goal = this.base = "";
    this.waiting = false;
  }
  // Sent along with a result, once something is worth remembering.
  note() {
    if (!this.steps) return "";
    return [
      `Task state (data): goal ${JSON.stringify(this.goal)}; steps ${this.steps}; last ${this.last}.`,
      this.failures &&
        `Unconfirmed in a row: ${this.failures} of ${this.budget}. Look at the new image and find the target again; never reuse old coordinates.`,
      this.status === "failed" && "Blocked: " + this.blocker,
    ]
      .filter(Boolean)
      .join(" ");
  }
}

module.exports = { Task, carry, wantsMessage };
