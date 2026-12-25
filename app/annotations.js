// Annotations that stay. A label, box or line normally leaves after a few
// seconds. A pinned one has a window of its own, so that new requests and
// screen changes leave it alone until the person clears or replaces it.
// Nothing here can click or type, and no picture is kept.
const { withoutCommandPrefix } = require("./commands");

// The whole request is about marks that are there, or the next ones.
const pinCommand =
  /^(?:make (?:this|that|it|the (?:annotation|mark))(?: annotation)? (?:permanent|persistent)|keep (?:this|that|it|the annotation) (?:there|up|on(?: the)? screen|visible)(?: until i (?:say|tell you to) (?:stop|clear(?: it)?))?|pin (?:this|that|it|the annotation)|persistent annotations?)$/;
const clearCommand =
  /^(?:(?:clear|remove|stop|hide)(?: (?:all(?: the)?|the|my|that|this))?(?: (?:persistent|pinned))? annotations?|unpin(?: (?:this|that|it|everything|all))?)$/;
function parse(input) {
  if (typeof input !== "string") return null;
  const text = withoutCommandPrefix(input.trim().toLowerCase())
    .replace(/[.!?。！？]+$/u, "")
    .replace(/,? please$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (pinCommand.test(text)) return { action: "pin" };
  if (clearCommand.test(text)) return { action: "clear" };
  return null;
}

// A request for a new mark that should stay: “circle it and keep it there”.
const lasting =
  /\b(?:permanent(?:ly)?|persistent(?:ly)?|pinned|keep (?:it |this |that |them )?(?:there|up|on(?: the)? ?screen|visible)|until i (?:say|tell you to) (?:stop|clear))\b/i;
const marking =
  /\b(?:point(?:er| to| at| out)?|highlight|annotat\w*|mark|circle|underline|label|box|show me)\b/i;
const wantsPin = (text) =>
  typeof text === "string" &&
  ((lasting.test(text) && marking.test(text)) ||
    /\bpin an? (?:annotation|label|marker)\b/i.test(text));

const marked = new Set(["label", "box", "line"]);

class Pins {
  // `draw` puts one mark in the pins window and says whether it can be seen.
  // `erase` empties that window and `wipe` closes it.
  constructor({ draw, erase, wipe }) {
    Object.assign(this, { draw, erase, wipe });
    this.marks = [];
    this.recent = [];
    this.keep = this.next = this.fresh = false;
    this.queue = Promise.resolve();
  }
  get active() {
    return this.marks.length > 0;
  }
  // A new request. Its first mark replaces what was remembered before.
  begin(text) {
    // Asked for ahead of time, it holds until a mark is drawn.
    this.keep = this.next || wantsPin(text);
    this.fresh = true;
  }
  // Words still coming in can add the wish to keep, never take it away.
  hear(text) {
    if (wantsPin(text)) this.keep = true;
  }
  // Remembers a mark. True if it belongs in the pins window.
  record(mark) {
    if (!marked.has(mark.step.action)) return false;
    if (this.fresh) {
      this.recent = [];
      if (this.keep) this.marks = [];
      this.fresh = false;
    }
    this.recent.push(mark);
    if (this.keep) this.next = false;
    return this.keep;
  }
  add(mark) {
    this.marks.push(mark);
    // Redrawing everything also removes what this one replaced.
    return this.redraw();
  }
  // Draws every pinned mark again, one at a time. False if one can't be seen.
  redraw() {
    const run = async () => {
      this.erase();
      for (const mark of [...this.marks])
        if (!(await this.draw(mark))) return false;
      return true;
    };
    return (this.queue = this.queue.then(run, run).catch(() => false));
  }
  clear() {
    const had = this.active || this.next;
    this.marks = [];
    this.recent = [];
    this.keep = this.next = false;
    this.wipe();
    return had;
  }
  // “Pin this”. Answers with words for the person.
  async pin() {
    if (!this.recent.length) {
      if (this.active)
        return "The annotation already stays until you clear it.";
      this.next = true;
      return "The next annotation will stay until you say “clear annotations”.";
    }
    this.marks = [...this.recent];
    if (await this.redraw())
      return "Annotation pinned. Say “clear annotations” to remove it.";
    this.clear();
    return "Couldn’t show the annotation on screen.";
  }
  // Carries out a command and words the answer.
  async run({ action }) {
    if (action === "pin") return this.pin();
    return this.clear() ? "Annotations cleared." : "No annotation is pinned.";
  }
}

// Sends a mark to an overlay window and waits until it says it drew it. A
// window that is hidden or never answers counts as not shown.
async function deliver(win, send, held = () => false, limit = 1500) {
  if (!win || win.isDestroyed()) return false;
  const contents = win.webContents;
  let timer, listener;
  const drawn = contents.ipc
    ? new Promise((resolve) => {
        listener = (_, ok) => resolve(ok === true);
        contents.ipc.once("drawn", listener);
        timer = setTimeout(() => resolve(false), limit);
      })
    : true;
  try {
    send();
    return (await drawn) && !win.isDestroyed() && (win.isVisible() || held());
  } finally {
    clearTimeout(timer);
    if (listener) contents.ipc.removeListener("drawn", listener);
  }
}

module.exports = { parse, wantsPin, Pins, deliver };
