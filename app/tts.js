// Spoken replies use the voice that comes with the computer. It only reads the
// final reply aloud. It never starts, changes or confirms an action.
const limit = 400;
// While Opensky talks, the AI hears silence, so it can't answer itself. The
// tail lets the room go quiet.
const tail = 500;

function speakable(text) {
  if (typeof text !== "string") return "";
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "a link")
    .replace(/[*_`#>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Words that only mark a state aren't a reply.
  if (/^(?:listening…|paused\b.*)$/i.test(plain)) return "";
  if (plain.length <= limit) return plain;
  const cut = plain.slice(0, limit);
  return cut.slice(0, cut.lastIndexOf(" ") + 1 || limit).trim() + "…";
}

class Speaker {
  constructor({ send, now = () => performance.now() }) {
    this.send = send;
    this.now = now;
    this.id = 0;
    this.until = 0;
  }
  say(text, language) {
    const words = speakable(text);
    if (!words) return;
    // Some voices never say that they finished. Don't stay deaf for good.
    this.until = this.now() + 3000 + words.length * 120;
    this.send({ id: ++this.id, text: words, language });
  }
  finished(id) {
    if (id === this.id) this.until = Math.min(this.until, this.now() + tail);
  }
  // Microphone sound, or the same length of silence while Opensky talks.
  filter(bytes) {
    return this.now() < this.until ? Buffer.alloc(bytes.byteLength) : bytes;
  }
}

module.exports = { Speaker, speakable, limit };
