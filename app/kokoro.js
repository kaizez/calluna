// The optional Kokoro voice. It speaks on this computer, in a process of its
// own. Nothing is downloaded until someone types “kaori voice install”.
const fs = require("node:fs");
const path = require("node:path");
const { download } = require("./download");

// One fixed revision of the sherpa-onnx conversion of hexgrad/Kokoro-82M, and
// only the files English and Chinese need. Each must match before it's used.
const source =
  "https://huggingface.co/csukuangfj/kokoro-multi-lang-v1_0/resolve/f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b/";
const files = [
  [
    "model.onnx",
    325560556,
    "b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11",
  ],
  [
    "voices.bin",
    28200960,
    "1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29",
  ],
  [
    "tokens.txt",
    687,
    "6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425",
  ],
  [
    "lexicon-us-en.txt",
    5956885,
    "7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14",
  ],
  [
    "lexicon-zh.txt",
    2365182,
    "902bc2d20ac7c449c5ecbbbb23c89d12119c03ed5b8ed27f114f0260c9e35229",
  ],
  [
    "date-zh.fst",
    59154,
    "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718",
  ],
  [
    "number-zh.fst",
    64482,
    "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd",
  ],
  [
    "phone-zh.fst",
    88630,
    "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7",
  ],
  [
    "espeak-ng-data/phontab",
    55796,
    "886f3fa402cb0ba73d483aa8ad000af47a6b7cc06293c75a97913fba68a530f6",
  ],
  [
    "espeak-ng-data/phonindex",
    39074,
    "3ca7b8fa3b42624e4b0f152707e7a39245fce569aa99ea47c055d9e622fcf0c4",
  ],
  [
    "espeak-ng-data/phondata",
    550424,
    "4e0288957874029a8c3c9f41a8f517ad4bf18127046decbdd4b9d1d6807ce3a3",
  ],
  [
    "espeak-ng-data/intonations",
    2040,
    "3f8af65fd3eda9759a10f021d61361c120871f463515229c925995c7f90918cc",
  ],
  [
    "espeak-ng-data/en_dict",
    166944,
    "71bd330ba8a2e3e8076e631508208ef49449d6147c17b7bd2b4b1e1468292e35",
  ],
  [
    "espeak-ng-data/lang/gmw/en-US",
    257,
    "41534c2a22df5dd4f1052ff9e1a33a3ea7bff5a26b5c02bdad5ba8ddb7524704",
  ],
  [
    "LICENSE",
    11358,
    "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
  ],
].map(([name, size, digest]) => ({ name, size, digest }));
const total = files.reduce((sum, item) => sum + item.size, 0);
const megabytes = Math.round(total / 1e6);

// The model's speaker numbers, in order. Only English and Chinese voices are
// offered, because only those have their word lists installed.
const speakers = [
  ..."alloy aoede bella heart jessica kore nicole nova river sarah sky"
    .split(" ")
    .map((n) => "af_" + n),
  ..."adam echo eric fenrir liam michael onyx puck santa"
    .split(" ")
    .map((n) => "am_" + n),
  ..."alice emma isabella lily".split(" ").map((n) => "bf_" + n),
  ..."daniel fable george lewis".split(" ").map((n) => "bm_" + n),
  // Other languages keep their numbers but aren't offered.
  ...Array(17).fill(null),
  ..."xiaobei xiaoni xiaoxiao xiaoyi".split(" ").map((n) => "zf_" + n),
  ..."yunjian yunxi yunxia yunyang".split(" ").map((n) => "zm_" + n),
];
const voices = speakers.filter(Boolean);
const defaults = { en: "af_heart", zh: "zf_xiaoxiao" };

// “af_bella” or just “bella”.
function findVoice(name) {
  const wanted = String(name).trim().toLowerCase();
  return voices.find((v) => v === wanted || v.slice(3) === wanted);
}

// Which of the two languages Kokoro should read, or neither.
function spokenLanguage(language, text) {
  if (language && language !== "auto") {
    const code = language.slice(0, 2).toLowerCase();
    return Object.hasOwn(defaults, code) ? code : undefined;
  }
  // Scripts it has no word list for.
  if (
    /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Cyrillic}\p{Script=Thai}\p{Script=Greek}\p{Script=Hebrew}]/u.test(
      text,
    )
  )
    return;
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  // A little Chinese in an English reply is still an English reply.
  return han && han * 3 >= latin ? "zh" : "en";
}

// The speaker for this reply, or nothing when the computer's voice should read it.
function speakerFor({ provider, english, chinese }, language, text) {
  if (provider === "windows") return;
  const code = spokenLanguage(language, text);
  if (!code) return;
  const chosen = code === "zh" ? chinese : english;
  const name = voices.includes(chosen) ? chosen : defaults[code];
  return speakers.indexOf(name);
}

class Kokoro {
  constructor({
    folder,
    fork,
    supported,
    request,
    delay,
    timeout = 20000,
    idle = 10 * 60000,
  }) {
    Object.assign(this, {
      folder,
      fork,
      supported,
      request,
      delay,
      timeout,
      idle,
    });
    this.done = 0;
    this.waiting = new Map();
    this.next = 0;
  }
  file(name) {
    return path.join(this.folder, ...name.split("/"));
  }
  installed() {
    return (
      this.supported &&
      files.every(
        (item) =>
          fs.statSync(this.file(item.name), { throwIfNoEntry: false })?.size ===
          item.size,
      )
    );
  }
  state() {
    if (!this.supported) return "unsupported";
    if (this.job) return "downloading";
    return this.installed() ? "ready" : "missing";
  }
  percent() {
    return Math.floor((this.done / total) * 100);
  }
  install() {
    if (!this.supported || this.job || this.installed()) return this.job;
    const controller = (this.controller = new AbortController());
    this.failed = undefined;
    this.done = 0;
    this.job = (async () => {
      let before = 0;
      for (const item of files) {
        await download(
          { ...item, url: source + item.name },
          this.file(item.name),
          {
            signal: controller.signal,
            request: this.request,
            delay: this.delay,
            progress: (done) => (this.done = before + done),
          },
        );
        before += item.size;
      }
    })()
      .catch((error) => {
        if (error.kind !== "cancelled") this.failed = error.kind || "failed";
      })
      .finally(() => (this.job = undefined));
    return this.job;
  }
  cancel() {
    this.controller?.abort();
  }
  start() {
    const worker = this.fork(this.folder);
    const lost = () => this.drop(worker);
    worker.on("exit", lost);
    worker.on("error", lost);
    worker.on("message", ({ id, samples, rate }) => {
      const request = this.waiting.get(id);
      if (!request) return;
      this.waiting.delete(id);
      clearTimeout(request.timer);
      if (samples?.length && rate > 0) request.resolve({ samples, rate });
      else request.reject(Error("Kokoro could not speak."));
      this.rest();
    });
    return worker;
  }
  generate(text, speaker) {
    if (!this.installed()) return Promise.reject(Error("Kokoro unavailable."));
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      clearTimeout(this.resting);
      try {
        const worker = (this.worker ||= this.start());
        const timer = setTimeout(() => this.drop(worker), this.timeout);
        this.waiting.set(id, { resolve, reject, timer });
        worker.postMessage({ id, text, speaker, folder: this.folder });
      } catch (error) {
        this.waiting.delete(id);
        reject(error);
      }
    });
  }
  // Frees the memory the model takes after a quiet while.
  rest() {
    clearTimeout(this.resting);
    if (this.waiting.size) return;
    this.resting = setTimeout(() => this.close(), this.idle);
    this.resting.unref?.();
  }
  drop(worker) {
    if (worker !== this.worker) return;
    this.worker = undefined;
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(Error("Kokoro stopped."));
    }
    this.waiting.clear();
    worker.kill();
  }
  close() {
    clearTimeout(this.resting);
    this.cancel();
    if (this.worker) this.drop(this.worker);
  }
}

module.exports = {
  Kokoro,
  files,
  total,
  megabytes,
  source,
  speakers,
  voices,
  defaults,
  findVoice,
  spokenLanguage,
  speakerFor,
};
