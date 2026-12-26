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
// Handing a step back to the person, instead of asking what they want.
const handsBack =
  /\b(?:(?:can|could|would|will) you|please) (?:please |help (?:me )?(?:to )?)?(?:open|click|tap|select)\b|(?:帮我|幫我|请你|請你).{0,6}(?:打开|打開|点击|點擊)/i;
// Saying that the chat never opened.
const notOpened =
  /\bchat\b[^.!?]{0,30}(?:\b(?:hasn|isn|didn|wasn)[’']?t\b|\b(?:has|is|did|was) not\b|\bnever\b)[^.!?]{0,15}\bopen|\b(?:couldn[’']?t|could not|can[’']?t|cannot|unable to|failed to) open\b[^.!?]{0,30}\bchat\b/i;
// Saying that WhatsApp itself can't be seen or opened, or asking the person to
// open it. Only a look at the windows can tell whether that's true.
const noWindow =
  /\bwindow\s+(?:\w+\s+)?(?:isn[’']?t|hasn[’']?t|wasn[’']?t|is not|has not|not)\s+(?:(?:yet|actually|been)\s+){0,2}(?:visible|showing|shown|appear|open|up\b)|\bwhats\s?app\s+(?:isn[’']?t|hasn[’']?t|wasn[’']?t|is not|has not|was not)\s+(?:(?:yet|actually|been)\s+){0,2}(?:visible|showing|open|appear|launch)|(?:\b(?:couldn|can|don)[’']?t\b|\b(?:could not|cannot|unable to|failed to)\b)\s+(?:see|find|open|launch)\s+(?:the |your )?whats\s?app\b(?![^.!?]{0,20}\b(?:chat|message|box|row)\b)|\b(?:please|(?:can|could|would) you)\s+(?:please )?open whats\s?app\b/i;
const rowNotSelected =
  "WhatsApp is open; I can see the self-chat row but haven’t selected it yet.";
const pickRow =
  'use target "self chat" alone to open your own chat from the chat list. If it is not found by name but you see the row marked (You), give that target x and y at the middle of the row on the new image. Do not ask the user to open or click it.';
// How often a message box may be missed: in all, and after pointing at it.
const lookups = 5,
  pointed = 2;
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
    // What is known about the way to a sent message. Each is its own state, and
    // failing to find one control never takes back another.
    this.chat = this.boxSeen = this.focus = this.entered = false;
    this.rowSeen = this.sendSeen = false;
    // Null until the windows were looked at.
    this.appProcess = this.windowVisible = this.foreground = null;
    this.rowMisses = this.rowPointed = this.rowClicks = 0;
    this.misses = this.pointedMisses = 0;
    this.resumed = false;
    this.nudged = {};
  }
  // The newest look at the windows. It says nothing about the chat, and a chat
  // or box that wasn't found never changes it. `visible` is null if the system
  // can't list windows.
  observe({ front = false, visible = null } = {}) {
    this.foreground = front;
    this.windowVisible = front || visible;
    if (this.windowVisible) this.appProcess = true;
    if (this.windowVisible === false) this.rowSeen = this.sendSeen = false;
  }
  states() {
    return {
      app_process_found: this.appProcess,
      app_window_visible: this.windowVisible,
      app_window_foreground: this.foreground,
      target_chat_row_visible: this.rowSeen,
      target_chat_selected: this.chat,
      composer_visible: this.boxSeen,
      composer_focused: this.focus,
      text_entered: this.entered,
      send_visible: this.sendSeen,
      sent_verified: this.sent,
    };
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
    if (
      this.foreground &&
      (this.rowSeen || this.chat) &&
      steps.some((s) => s.action === "open" && s.text === "whatsapp")
    )
      return `WhatsApp is already open in front, so it was not opened again and nothing was done. Next: ${this.next()}`;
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
    this.saw(steps);
    if (steps.some(sends)) this.sendTried = true;
  }
  // The AI reads the header on its picture. Opensky can't read it itself.
  saw(steps) {
    for (const { action, text, chat } of steps) {
      // Looking for the row means that the chat isn't open yet.
      if (action === "target" && text === "self chat") continue;
      if (chat === "self") this.selected();
      // The row shows and the chat isn't open. That replaces what was thought
      // before, unless text already went somewhere.
      else if (chat === "self_row") {
        this.rowSeen = true;
        if (!this.entered && !this.sendTried)
          this.chat = this.boxSeen = this.focus = false;
      }
    }
  }
  selected() {
    this.chat = true;
    this.rowMisses = this.rowPointed = this.rowClicks = 0;
  }
  // The furthest point that is known to be reached.
  reached() {
    if (this.sent) return "the message was sent and checked";
    if (this.sendTried) return "Send was used, but the result is not confirmed";
    const chat = this.chat
      ? "the self-chat is open"
      : this.rowSeen
        ? "the self-chat row is showing but is not selected"
        : "which chat is open is not confirmed";
    if (this.drafted) return chat + "; the text is in the message box";
    if (this.entered)
      return chat + "; the text was typed but the controls can’t confirm it";
    if (this.focus) return chat + "; the message box has the keyboard";
    if (this.boxSeen) return chat + "; the message box is visible";
    return chat;
  }
  wrote(text) {
    if (typeof text === "string" && text) this.typed.add(text);
  }
  // `ok` is true only if the result could be checked.
  record(action, ok, why = "", seen = {}) {
    const { visual, typed, chat, clicked, found } = seen;
    if (chat) this.selected();
    this.steps++;
    this.last = action + (ok ? ": verified" : ": not confirmed");
    this.done = [...this.done, this.last].slice(-12);
    if (action === "target self chat") {
      // `ok` means that a chat is open now. Which one, only its header says.
      if (visual || found) this.rowSeen = true;
      if (ok) this.boxSeen = true;
      if (clicked) this.rowClicks++;
      else {
        this.rowMisses++;
        if (visual) this.rowPointed++;
      }
      if (
        this.rowPointed >= pointed ||
        this.rowMisses >= lookups ||
        this.rowClicks >= lookups
      ) {
        this.status = "failed";
        this.blocker =
          this.rowSeen && this.windowVisible !== false
            ? rowNotSelected
            : `${this.reached()}; the self-chat could not be selected.`;
      }
      return;
    }
    if (action === "target message box") {
      if (visual) this.boxSeen = true;
      if (ok || typed) this.boxSeen = this.focus = this.entered = true;
      if (ok) this.drafted = this.sendSeen = true;
      // Nothing was typed. This has its own bound, so that a box the controls
      // don't name can still be pointed at.
      if (!ok && !typed) {
        this.misses++;
        if (visual) this.pointedMisses++;
        if (this.pointedMisses >= pointed || this.misses >= lookups) {
          this.status = "failed";
          this.blocker = `${this.reached()}; ${
            this.pointedMisses
              ? "focus could not be obtained after bounded recovery."
              : "the message box was not found by name and was not pointed at on the picture."
          }`;
        }
        return;
      }
      this.misses = this.pointedMisses = 0;
    }
    if (action === "target send" && ok) {
      this.sent = this.sendTried = true;
      this.sendSeen = false;
    }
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
    if (!this.unfinished() || (asks(reply) && !handsBack.test(reply)))
      return "";
    const stage = this.drafted
      ? "send"
      : this.rowSeen && !this.chat
        ? "select"
        : "draft";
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
    if (this.entered)
      return 'compare the text on the new image and do not type it again. If it is right, use target "send" once. If Send is not found by name but you see it, click it once with effect send.';
    const box =
      'use target "message box" followed by one type step. If the box is not found by name but you see it, give that target x and y at its middle on the new image. Do not ask the user to open the chat or click for you.';
    if (this.chat)
      return (
        "the user’s own chat was already seen open. If its header still shows, do not open WhatsApp or search for the chat again: " +
        box +
        " If the message is already in the chat, do not write it again."
      );
    const own = this.rowSeen || ownChat.test(this.goal);
    const open = this.foreground
      ? "WhatsApp is already open in front, so do not open it again. "
      : this.windowVisible
        ? "WhatsApp is open but not in front, so bring its window forward. "
        : "";
    return (
      (open
        ? open +
          (own
            ? this.rowSeen
              ? "Your own chat’s row is showing and that chat is not open: " +
                pickRow +
                " Then "
              : "If your own chat is not open, " + pickRow + " Then "
            : "Find the chat, ")
        : "open WhatsApp if it is not in front, find the chat, ") +
      (own
        ? 'confirm from its header that it is the user\'s own chat, marked (You) or Message yourself, set chat "self" on your next step, and stop if you cannot confirm it, '
        : "confirm from its header that it is the right chat, ") +
      'then use target "message box" followed by one type step. If the message is already in the chat, do not write it again.'
    );
  }
  // What is known, as data for the AI that carries the request on.
  summary() {
    return [
      `Task state (data): goal ${JSON.stringify(this.goal)}`,
      "reached: " + this.reached(),
      this.windowVisible != null &&
        "WhatsApp window: " +
          (this.foreground
            ? "open in front"
            : this.windowVisible
              ? "open, not in front"
              : "not found"),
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
  // Whether the reply says something about the window that needs a fresh look.
  doubtsWindow(reply) {
    return (
      noWindow.test(reply ?? "") && /whats\s?app/i.test(this.goal + " " + reply)
    );
  }
  // Replaces a reply that says WhatsApp can't be seen while its window is there,
  // or that the chat never opened after it was seen open.
  // Null keeps the reply.
  truthful(reply) {
    const unopened = notOpened.test(reply ?? "");
    // Only a window that was seen makes the claim false.
    if (this.windowVisible && this.doubtsWindow(reply)) return this.where();
    if (this.rowSeen && !this.chat && unopened) return this.where();
    if (!this.chat || !unopened) return null;
    const next =
      this.status === "failed"
        ? this.blocker
        : this.sendTried || this.drafted || this.entered
          ? this.reached() + "."
          : this.reached() + "; the message has not been typed.";
    return next[0].toUpperCase() + next.slice(1);
  }
  // What to say instead, from the furthest state that is known.
  where() {
    const open = this.foreground
      ? "WhatsApp is open"
      : this.windowVisible === false
        ? "WhatsApp’s window was not found"
        : "WhatsApp is open but not in front";
    const further =
      this.chat || this.boxSeen || this.entered || this.sendTried || this.sent;
    if (this.rowSeen && !further)
      return this.foreground ? rowNotSelected : open + ".";
    if (this.status === "failed") return `${open}. ${this.blocker}`;
    return `${open}; ${this.reached()}${
      !wantsMessage(this.goal) || this.sendTried || this.drafted || this.entered
        ? "."
        : "; the message has not been typed."
    }`;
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
      (this.chat || this.misses || this.rowSeen) &&
        "Reached: " + this.reached() + ".",
      this.failures &&
        `Unconfirmed in a row: ${this.failures} of ${this.budget}. Look at the new image and find the target again; never reuse old coordinates.`,
      this.status === "failed" && "Blocked: " + this.blocker,
    ]
      .filter(Boolean)
      .join(" ");
  }
}

module.exports = { Task, carry, wantsMessage };
