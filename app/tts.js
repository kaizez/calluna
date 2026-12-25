// Spoken replies use the voice that comes with the computer, or Kokoro once its
// voice pack is installed. Either only reads the final reply aloud. It never
// starts, changes or confirms an action.
const kokoro = require("./kokoro");
const { power } = require("./speech");
const limit = 400;
// Talking over a reply: this much louder than the reply itself sounds in the
// microphone, for about 0.3 seconds. The first 0.8 seconds measure that echo.
const over = { least: 1200 ** 2, times: 4, blocks: 15, measure: 40 };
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

// Short pieces, so that sound starts before a long reply is all made.
function pieces(text, size = 160) {
  const out = [];
  for (let part of text.match(/.+?(?:[.!?](?=\s|$)|[。！？；]|$)\s*/g) ?? []) {
    while (part.length > size) {
      const cut = part.slice(0, size);
      const at =
        Math.max(cut.lastIndexOf(" ") + 1, cut.lastIndexOf("，") + 1) || size;
      out.push(part.slice(0, at));
      part = part.slice(at);
    }
    // The first piece stays on its own, to be heard soonest.
    if (out.length > 1 && out.at(-1).length + part.length <= size)
      out[out.length - 1] += part;
    else out.push(part);
  }
  return out.map((p) => p.trim()).filter(Boolean);
}

class Speaker {
  constructor({
    send,
    now = () => performance.now(),
    generate,
    wait = 20000,
    changed = () => {},
  }) {
    this.send = send;
    this.changed = changed;
    this.speaking = false;
    this.now = now;
    this.generate = generate;
    this.wait = wait;
    this.id = 0;
    this.until = 0;
  }
  // `speaker` is a Kokoro voice. Without one the computer's own voice reads.
  say(text, language, voice, speaker) {
    const words = speakable(text);
    if (!words) return;
    const id = ++this.id;
    this.echo = this.measured = this.loud = 0;
    this.playing = false;
    this.mark(true);
    if (speaker === undefined || !this.generate)
      return this.system(id, words, language, voice);
    // Deaf from now on, so nothing new starts while the sound is being made.
    this.until = this.now() + this.wait;
    return this.natural(id, words, language, voice, speaker);
  }
  system(id, words, language, voice) {
    // Some voices never say that they finished. Don't stay deaf for good.
    this.until = this.now() + 3000 + words.length * 120;
    this.playing = true;
    this.send({ id, text: words, language, ...(voice && { voice }) });
  }
  async natural(id, words, language, voice, speaker) {
    const parts = pieces(words);
    let ends = 0,
      slack = 0;
    for (let i = 0; i < parts.length; i++) {
      let sound;
      try {
        sound = await this.generate(parts[i], speaker);
      } catch {
        if (id !== this.id) return;
        // Exactly one voice reads a reply. Switch only before any was heard.
        if (!i) this.system(id, words, language, voice);
        else this.send({ id, more: false });
        return;
      }
      // Stopped, or replaced by a newer reply.
      if (id !== this.id) return;
      const more = i + 1 < parts.length;
      const length = (sound.samples.length / sound.rate) * 1000;
      ends = Math.max(ends, this.now()) + length;
      // The bar says when it finished. This only covers a bar that never does,
      // so leave room for a speaker that is slow to wake.
      slack += length / 2;
      this.until = ends + slack + (more ? this.wait : 5000);
      this.playing = true;
      this.send({ id, audio: sound.samples, rate: sound.rate, more });
    }
  }
  finished(id) {
    if (id === this.id) this.hushed();
  }
  // Something new cuts the reply short, including one still being made.
  cancel() {
    this.id++;
    this.hushed();
  }
  hushed() {
    this.until = Math.min(this.until, this.now() + tail);
    this.mark(false);
  }
  mark(speaking) {
    if (speaking === this.speaking) return;
    this.speaking = speaking;
    this.changed(speaking);
  }
  // Whether this microphone sound is somebody talking over the reply.
  interrupts(bytes) {
    if (!this.speaking || this.now() >= this.until) return false;
    const level = power(Buffer.from(bytes));
    if (this.playing && this.measured < over.measure) {
      this.measured++;
      this.echo = Math.max(this.echo, level);
      return false;
    }
    const limit = Math.max(over.least, this.echo * over.times);
    this.loud = level > limit ? this.loud + 1 : 0;
    return this.loud >= over.blocks;
  }
  // Microphone sound, or the same length of silence while Opensky talks.
  filter(bytes) {
    return this.now() < this.until ? Buffer.alloc(bytes.byteLength) : bytes;
  }
}

const missing =
  "Kokoro unavailable — install voice pack. Type kaori voice install (" +
  kokoro.megabytes +
  " MB from huggingface.co).";
const unsupported = "Kokoro is only available in Opensky for Windows.";

function kokoroStatus(engine) {
  switch (engine?.state() ?? "unsupported") {
    case "ready":
      return "Kokoro is installed.";
    case "downloading":
      return (
        "Kokoro voice pack is downloading: " +
        engine.percent() +
        "%. Type kaori voice cancel to stop."
      );
    case "missing":
      return engine.failed
        ? "Kokoro download failed (" + engine.failed + "). " + missing
        : missing;
    default:
      return unsupported;
  }
}

// Every “kaori voice…” command. `save` is what to keep in the preferences.
function voiceSettings(command, { voices, config, engine }) {
  const provider = ["kokoro", "windows"].includes(config.voiceProvider)
    ? config.voiceProvider
    : "auto";
  const ready = engine?.state() === "ready";
  const using = (wanted) =>
    wanted !== "windows" && ready
      ? "Replies use Kokoro for English and Chinese, and the computer’s voice otherwise."
      : "Replies use the computer’s voice.";
  const status = (wanted = provider) =>
    "Voice provider: " +
    wanted +
    ". " +
    using(wanted) +
    "\n" +
    kokoroStatus(engine);
  switch (command.action) {
    case "status":
      return { text: status() };
    case "install": {
      if (!engine?.supported) return { text: unsupported };
      if (ready) return { text: "Kokoro is already installed." };
      engine.install();
      return { text: kokoroStatus(engine) };
    }
    case "cancel":
      if (engine?.state() !== "downloading")
        return { text: "Nothing is downloading." };
      engine.cancel();
      return { text: "Download stopped. kaori voice install continues it." };
    case "provider": {
      const wanted = command.provider;
      if (!["kokoro", "windows", "auto"].includes(wanted))
        return { text: "Type: kaori voice provider kokoro, windows or auto" };
      return { save: { voiceProvider: wanted }, text: status(wanted) };
    }
    case "voices": {
      const system = voiceCommand(voices, command, config.speakVoice).text;
      if (!ready) return { text: system + "\n" + kokoroStatus(engine) };
      const english = config.kokoroVoice || kokoro.defaults.en;
      const chinese = config.kokoroChineseVoice || kokoro.defaults.zh;
      return {
        text: [
          "Kokoro: " +
            kokoro.voices
              .map((v) =>
                v === english || v === chinese ? v + " (selected)" : v,
              )
              .join(", "),
          "Computer:",
          system,
        ].join("\n"),
      };
    }
  }
  const name = command.name.trim().toLowerCase();
  if (name === "auto")
    return {
      save: { speakVoice: "", kokoroVoice: "", kokoroChineseVoice: "" },
      text: "Kaori picks the voice automatically.",
    };
  const natural = kokoro.findVoice(name);
  // A full Kokoro name can't mean a computer voice.
  if (natural && (ready || natural === name)) {
    if (!ready) return { text: kokoroStatus(engine) };
    return {
      save: {
        [natural.startsWith("z") ? "kokoroChineseVoice" : "kokoroVoice"]:
          natural,
        ...(provider === "windows" && { voiceProvider: "auto" }),
      },
      text:
        "Voice set to Kokoro " +
        natural +
        (provider === "windows" ? ". Voice provider is now auto." : ""),
    };
  }
  const found = voiceCommand(voices, command, config.speakVoice);
  if (found.voice === undefined) return found;
  return {
    save: {
      speakVoice: found.voice,
      ...(ready && provider !== "windows" && { voiceProvider: "windows" }),
    },
    text:
      found.text +
      (ready && provider !== "windows"
        ? ". Voice provider is now windows."
        : ""),
  };
}

module.exports = {
  Speaker,
  speakable,
  limit,
  cleanVoices,
  pickVoice,
  voiceCommand,
  voiceSettings,
  kokoroStatus,
  pieces,
};
