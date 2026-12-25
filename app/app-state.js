// How far opening an app got. It only reads: it never opens again, never opens
// something else and never sends input.

// verified: it is in front. visible: it has a window that isn't in front.
// launched: it was started, but no window of it can be seen.
async function observeApp({
  inFront,
  visible,
  delay,
  signal,
  looks = 15,
  wait = 200,
}) {
  for (let i = 0; ; i++) {
    signal.throwIfAborted();
    if (inFront()) return "verified";
    if (i >= looks) break;
    await delay(wait);
  }
  return visible?.() ? "visible" : "launched";
}

// What the AI is told about it.
function appEvidence(name, state) {
  return {
    verified: `${name} is verified: its program owns the window in front.`,
    visible: `${name} has a window open, but it is not in front, so it is not verified. Choose it on the taskbar in the image, then look again. Do not open it again and do not use another app instead.`,
    launched: `${name} was started, but no window of it can be seen yet, so it is not verified. Wait and look again. Do not open it again and do not use another app instead.`,
  }[state];
}

module.exports = { observeApp, appEvidence };
