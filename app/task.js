// What the current request is and how its steps went. This is bookkeeping for
// the one model loop that is already running, not a second one. It never sends
// input, and it is forgotten with the next request.

const browsers = {
  zen: /\bzen\b/i,
  chrome: /\bchrome\b/i,
  edge: /\b(?:microsoft )?edge browser\b|\bmicrosoft edge\b|\bopen edge\b/i,
};
const named = (text) =>
  Object.keys(browsers).filter((name) => browsers[name].test(text));
const passive = (step) =>
  step.action === "wait" || step.action.startsWith("mark_");

class Task {
  constructor(budget = 3) {
    this.budget = budget;
    this.begin("");
  }
  begin(goal) {
    this.goal = typeof goal === "string" ? goal.slice(0, 500) : "";
    this.steps = this.failures = 0;
    this.last = this.blocker = "";
    this.status = "active";
  }
  // Words of the same request can still be coming in.
  hear(goal) {
    if (typeof goal === "string") this.goal = goal.slice(0, 500);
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
  // `ok` is true only if the result could be checked.
  record(action, ok, why = "") {
    this.steps++;
    this.last = action + (ok ? ": verified" : ": not confirmed");
    if (ok) {
      this.failures = 0;
      return;
    }
    if (++this.failures >= this.budget) {
      this.status = "failed";
      this.blocker = `${this.failures} steps in a row could not be confirmed. Last: ${why || action}`;
    }
  }
  // The request is over. A block or a named browser doesn't carry into the
  // next one, even if its words never arrive.
  finish(confirmed = true) {
    if (this.status === "active")
      this.status = confirmed ? "completed" : "unconfirmed";
    else if (this.status === "failed") this.status = "blocked";
    this.goal = "";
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

module.exports = { Task };
