// Finds a few known controls by role and name, so that nobody has to guess
// where they are. It only reads the control map. Sending input stays with the
// guard, with every check and question it has for any other click.

const chat = /whatsapp/i;
const sendName = /^(?:send|发送|發送|傳送)$/i;
// Turning a prompt down. None of these agrees to anything.
const decline = /^(?:not now|no,? thanks|maybe later|skip|dismiss)$/i;
const acknowledge = /^(?:ok|close)$/i;
const makesDefault =
  /\b(?:set|make)\b.{0,40}\bdefault\b|^set (?:as )?default$/i;
// A button like this means the window asks something. That's for the person.
const question =
  /^(?:cancel|yes|no|delete|allow|accept|agree|continue|install|save|don.t save)$/i;

const within = (item, frame) => {
  const x = item.left + item.w / 2,
    y = item.top + item.h / 2;
  return (
    x >= frame.x &&
    x < frame.x + frame.w &&
    y >= frame.y &&
    y < frame.y + frame.h
  );
};
const only = (found, none, many) =>
  found.length === 1
    ? { item: found[0] }
    : { why: found.length ? many : none, ambiguous: found.length > 1 };

// How WhatsApp marks the person's own chat.
const ownRow =
  /[(（](?:you|你|您)[)）]|message yourself|给自己发消息|傳訊息給自己/i;
// The chat list is on the left of the window, under its search box.
function inChatList(item, frame) {
  return (
    within(item, frame) &&
    item.left + item.w / 2 < frame.x + frame.w / 2 &&
    item.top + item.h / 2 > frame.y + frame.h * 0.1
  );
}
function selfRow(items, frame) {
  return only(
    items.filter((item) => ownRow.test(item.name) && inChatList(item, frame)),
    "Your own chat’s row was not found by name in the WhatsApp chat list.",
    "More than one control could be your own chat.",
  );
}
// The same stand-in as for the message box, for a row the AI sees.
function rowPoint({ x, y }, frame, items) {
  const spot = { left: x, top: y, w: 0, h: 0 };
  return (
    !!frame &&
    inChatList(spot, frame) &&
    !(items ?? []).some((i) => on(i, x, y))
  );
}
const on = (item, x, y) =>
  x >= item.left &&
  x < item.left + item.w &&
  y >= item.top &&
  y < item.top + item.h;
// The box at the bottom of the chat. The search box is at the top.
function composeBox(items, frame) {
  const boxes = (items.boxes ?? []).filter(
    (box) =>
      within(box, frame) && box.top + box.h / 2 >= frame.y + frame.h * 0.7,
  );
  return only(
    boxes,
    "The message box was not found by name at the bottom of the WhatsApp window.",
    "More than one box could be the message box.",
  );
}
function sendButton(items, frame) {
  return only(
    items.filter(
      (item) =>
        item.role === "button" &&
        sendName.test(item.name) &&
        within(item, frame),
    ),
    "No Send button is showing. WhatsApp only shows it once the message box has text.",
    "More than one Send button is showing.",
  );
}
function popupButton(items, frame) {
  const buttons = items.filter(
    (item) => item.role === "button" && within(item, frame),
  );
  const prompt = items.some((item) => makesDefault.test(item.name));
  let found = buttons.filter(({ name }) => decline.test(name));
  if (!found.length && !prompt) {
    if (buttons.some(({ name }) => question.test(name)))
      return {
        why: "This window asks a question. Ask the user what to answer.",
      };
    // A window's own Close button, and a tab's, sit along the top.
    found = buttons.filter(
      (item) => acknowledge.test(item.name) && item.top > frame.y + 60,
    );
  }
  return only(
    found,
    "No button that safely closes a popup was found. Ask the user to close it.",
    "More than one button could close this. Ask the user to close it.",
  );
}

// A point the AI sees on its picture can stand in for a box that the controls
// don't name. It has to be where a message box sits in the window in front now,
// and not on any control that does have a name.
function composePoint({ x, y }, frame, items) {
  if (
    !frame ||
    !within({ left: x, top: y, w: 0, h: 0 }, frame) ||
    y < frame.y + frame.h * 0.7
  )
    return false;
  return !(items ?? []).some((item) => on(item, x, y));
}
// Whether the keys are now in a box of that size and place. The whole page or
// window having them says nothing.
function composeFocused(at, point) {
  const { field, frame } = at ?? {};
  return (
    !!field &&
    !!frame &&
    point.x >= field.x &&
    point.x < field.x + field.w &&
    point.y >= field.y &&
    point.y < field.y + field.h &&
    field.h <= frame.h * 0.35 &&
    field.y + field.h / 2 >= frame.y + frame.h * 0.6
  );
}

// Looks at the window in front now, never at an earlier answer.
async function discover(guard, name) {
  if (name !== "close popup" && !chat.test(guard.front()?.id ?? ""))
    return {
      why: "WhatsApp is not the window in front. Open it or choose it first.",
    };
  const items = await guard.map({ named: true });
  const frame = (await guard.focused())?.frame;
  guard.signal.throwIfAborted();
  if (!frame || (!items.length && !items.boxes?.length))
    return {
      why: "The controls of this window can’t be read right now.",
      items,
    };
  const find = {
    "message box": composeBox,
    "self chat": selfRow,
    send: sendButton,
    "close popup": popupButton,
  }[name];
  return { ...find(items, frame), items, frame };
}

// A window can take a moment to draw or to name its controls, so one missing
// look doesn't end anything. This only reads, a few times at most.
async function settle(guard, name) {
  let found;
  for (let look = 0; look < 3; look++) {
    if (look) await guard.delay(300);
    found = await discover(guard, name);
    guard.signal.throwIfAborted();
    if (found.item) break;
  }
  return found;
}

// What the window shows after the step. Only a positive sign counts.
async function confirm(guard, name, item) {
  for (let look = 0; look < 3; look++) {
    if (look) await guard.delay(300);
    const now = await discover(guard, name);
    if (name === "message box") {
      // WhatsApp shows Send only while the box holds text.
      if (now.frame && sendButton(now.items, now.frame).item)
        return {
          ok: true,
          text: "Verified: the message box changed and a Send button is showing. Opensky does not read the words, so compare them on the new image before you send.",
        };
    } else if (name === "self chat") {
      // A box to write in shows that some chat is open, not whose it is.
      if (now.frame && composeBox(now.items, now.frame).item)
        return {
          ok: true,
          text: 'A chat is open now. Check that its header is your own chat, marked (You) or Message yourself, and set chat "self" on your next step.',
        };
    } else if (name === "send") {
      if (
        now.frame &&
        composeBox(now.items, now.frame).item &&
        !now.items.some(
          (each) => each.role === "button" && sendName.test(each.name),
        )
      )
        return {
          ok: true,
          text: "Verified: the Send button is gone, so the message left the box. Check the chat on the new image.",
        };
    } else if (
      now.frame &&
      !now.items.some(
        (each) => each.target.control.id === item.target.control.id,
      )
    )
      return { ok: true, text: "Verified: the popup is closed." };
  }
  return {
    ok: false,
    text: {
      "message box":
        "Could not confirm that the text is in the message box. Do not send. Look at the new image.",
      "self chat":
        'The row was clicked, but the controls can’t show that a chat opened. Look at the new image. If its header is your own chat, set chat "self" on your next step and go on. If no chat opened, try another point on the row, or press primary+f, search for your own name and open that result.',
      send: "Could not confirm that the message was sent. Do not press Send again. Tell the user to check the chat.",
      "close popup":
        "The popup still seems to be there. Do not continue past it; tell the user.",
    }[name],
  };
}

module.exports = {
  composeBox,
  selfRow,
  rowPoint,
  sendButton,
  popupButton,
  composePoint,
  composeFocused,
  discover,
  settle,
  confirm,
};
