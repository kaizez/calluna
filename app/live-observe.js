// What the live loop is told about the desktop: the app in front, the named
// controls, whether the picture changed, and where keys would go. A picture is
// shrunk to a few thousand grey dots to compare it with the next one, and is
// never handed on.
const { createHash } = require("node:crypto");

const size = { width: 64, height: 36 };
// A grey level that moved less than this is noise from compression.
const moved = 24;

// `bitmap` has four bytes a pixel. `masked` are parts to leave out, such as
// Opensky's own bar, as shares of the picture from 0 to 1.
function greys(bitmap, width, height, masked = []) {
  const out = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const hidden = masked.some(
        (m) =>
          (x + 1) / width > m.x &&
          x / width < m.x + m.w &&
          (y + 1) / height > m.y &&
          y / height < m.y + m.h,
      );
      if (!hidden)
        out[at] =
          (bitmap[at * 4] + 2 * bitmap[at * 4 + 1] + bitmap[at * 4 + 2]) >> 2;
    }
  return out;
}
function share(before, after) {
  if (!before || before.length !== after.length) return 1;
  let changed = 0;
  for (let i = 0; i < after.length; i++)
    if (Math.abs(after[i] - before[i]) > moved) changed++;
  return changed / after.length;
}

// Paints over parts of a picture, given as shares from 0 to 1, with a small
// margin. Used before a picture goes to the model on this computer.
function blank(bitmap, width, height, parts, margin = 0.005) {
  for (const m of parts) {
    const left = Math.max(0, Math.floor((m.x - margin) * width)),
      right = Math.min(width, Math.ceil((m.x + m.w + margin) * width)),
      top = Math.max(0, Math.floor((m.y - margin) * height)),
      bottom = Math.min(height, Math.ceil((m.y + m.h + margin) * height));
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++)
        bitmap.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  }
  return bitmap;
}

// Where the text boxes are, as shares of the screen. Null if some may be
// missing from the list, since their words couldn't be painted over.
function textBoxes(snapshot, bounds) {
  if (!Array.isArray(snapshot?.controls) || snapshot.truncated) return null;
  const boxes = [];
  for (const { role, x, y, width, height } of snapshot.controls) {
    if (role !== "textbox") continue;
    if (![x, y, width, height].every(Number.isFinite)) return null;
    boxes.push({
      x: (x - bounds.x) / bounds.width,
      y: (y - bounds.y) / bounds.height,
      w: width / bounds.width,
      h: height / bounds.height,
    });
  }
  return boxes;
}

function element({ role, label, name, x, y, w, h, target }) {
  return {
    id: target.control.id,
    role,
    name: name ?? label,
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
    ...(typeof target.control.state === "boolean" && {
      checked: target.control.state,
    }),
  };
}

// `busy` says that a step or a question is under way. Looking at the controls
// then would cancel the look that the step depends on.
function createObserver({
  front,
  controls,
  focus,
  frame,
  thumbnail,
  masked = () => [],
  busy = () => false,
  clock = Date.now,
}) {
  let previous = null,
    // The newest picture, kept only to check a step against it.
    latest = null;
  async function observe({ goal = false, alive = () => true } = {}) {
    const over = () => busy() || !alive();
    if (over()) return [];
    const events = [];
    const at = clock();
    const app = front();
    events.push({
      type: "app",
      foreground: app?.id ?? "",
      windowVisible: true,
      at,
    });
    if (over()) return events;
    const picture = await frame().catch(() => null);
    if (picture) {
      const { bitmap, width, height } = thumbnail(picture, size);
      const now = greys(bitmap, size.width, size.height, masked());
      events.push({
        type: "frame",
        hash: createHash("sha1").update(now).digest("hex"),
        changed: share(previous, now),
        width,
        height,
        at,
      });
      previous = now;
      latest = { frame: picture, at };
    }
    if (over()) return events;
    const listed = await controls({ goal }).catch(() => null);
    // A list that couldn't be read says nothing. Missing isn't the same as gone.
    if (listed)
      events.push({
        type: "uia",
        full: true,
        elements: listed.items.map(element),
        at,
      });
    if (listed && !listed.complete) {
      const last = events.at(-1);
      last.full = false;
    }
    if (over()) return events;
    const keys = await focus?.().catch(() => null);
    if (keys)
      events.push({
        type: "value",
        key: "keyboard",
        value: keys.field ? "text box" : "not a text box",
        at,
      });
    return events;
  }
  return {
    observe,
    latest: () => latest,
    reset() {
      previous = latest = null;
    },
  };
}

module.exports = { createObserver, greys, share, size, blank, textBoxes };
