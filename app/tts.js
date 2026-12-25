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

// The voices the bar found. Only ones that speak on this computer: a remote
// voice would send the reply to another service.
function cleanVoices(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (v) =>
        v?.local === true &&
        typeof v.name === "string" &&
        v.name.length <= 120 &&
        !/\p{Cc}/u.test(v.name) &&
        typeof v.lang === "string",
    )
    .slice(0, 80)
    .map(({ name, lang }) => ({ name, lang: lang.slice(0, 20), local: true }));
}

// Higher sounds more natural. Kaori’s voice is a woman’s where there is one.
function rank({ name, lang }) {
  return (
    (/natural|neural/i.test(name) ? 8 : 0) +
    (/\b(?:aria|jenny|sonia|libby|natasha|luna|zira|hazel|susan|eva|catherine|heera|huihui|yaoyao|xiaoxiao|samantha)\b/i.test(
      name,
    )
      ? 4
      : 0) +
    (/-SG\b/i.test(lang) ? 2 : 0) -
    (/desktop/i.test(name) ? 1 : 0)
  );
}

// The chosen voice if it's installed. Otherwise the most natural one for the
// language of the reply, or none, which leaves the computer's default.
function pickVoice(voices, chosen, language, text = "") {
  const wanted = voices.find((v) => v.name === chosen);
  if (wanted) return wanted;
  const code =
    language && language !== "auto"
      ? language.slice(0, 2)
      : /\p{Script=Han}/u.test(text)
        ? "zh"
        : "en";
  return voices
    .filter((v) => v.lang.toLowerCase().startsWith(code.toLowerCase()))
    .sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name))[0];
}

// “kaori voices” and “kaori voice NAME”. `voice` in the answer is what to save.
function voiceCommand(voices, command, chosen) {
  if (!voices.length)
    return {
      text: "Kaori found no installed voice, so replies can’t be spoken. Add one in your computer’s speech settings, then restart Opensky.",
    };
  const missing = chosen && !voices.some((v) => v.name === chosen);
  if (command.action === "voices")
    return {
      text: [
        ...voices.map(
          (v) =>
            v.name +
            " (" +
            v.lang +
            ")" +
            (v.name === chosen ? " · selected" : ""),
        ),
        missing
          ? chosen + " is selected but not installed. Using automatic."
          : "Choose with: kaori voice NAME, or kaori voice auto",
      ].join("\n"),
    };
  const wanted = command.name.trim().toLowerCase();
  if (wanted === "auto")
    return { voice: "", text: "Kaori picks the voice automatically." };
  const exact = voices.filter((v) => v.name.toLowerCase() === wanted);
  const found = exact.length
    ? exact
    : voices.filter((v) => v.name.toLowerCase().includes(wanted));
  if (found.length === 1)
    return { voice: found[0].name, text: "Voice set to " + found[0].name };
  return {
    text: found.length
      ? "More than one voice matches: " + found.map((v) => v.name).join(", ")
      : "That voice isn’t available on this computer. Type kaori voices to see the installed ones.",
  };
}

class Speaker {
  constructor({ send, now = () => performance.now() }) {
    this.send = send;
    this.now = now;
    this.id = 0;
    this.until = 0;
  }
  say(text, language, voice) {
    const words = speakable(text);
    if (!words) return;
    // Some voices never say that they finished. Don't stay deaf for good.
    this.until = this.now() + 3000 + words.length * 120;
    this.send({
      id: ++this.id,
      text: words,
      language,
      ...(voice && { voice }),
    });
  }
  finished(id) {
    if (id === this.id) this.until = Math.min(this.until, this.now() + tail);
  }
  // Microphone sound, or the same length of silence while Opensky talks.
  filter(bytes) {
    return this.now() < this.until ? Buffer.alloc(bytes.byteLength) : bytes;
  }
}

module.exports = {
  Speaker,
  speakable,
  limit,
  cleanVoices,
  pickVoice,
  voiceCommand,
};
