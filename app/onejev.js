// The live agent's own model on this computer: OneJev 1.6 0.8B, a small
// decision model. Opensky brings llama-server, and downloads the model once,
// when someone chooses Install. It is downloaded, checked and served the same
// way as the private conversation model.
const { OnDevice, ModelServer } = require("./on-device");

// A fixed revision. The sizes and SHA-256 sums are the ones published for it.
const revision = "6d88aee6cb19c7999924063be57ded2e27d022e0";
const profile = {
  id: "onejev-1.6-0.8b",
  name: "OneJev 1.6 0.8B",
  license: "Apache-2.0",
  source: `https://huggingface.co/mradermacher/OneJev1.6-0.8B-GGUF/resolve/${revision}/`,
  files: [
    {
      name: "OneJev1.6-0.8B.Q8_0.gguf",
      size: 811844096,
      digest:
        "1225c4f8d907636c2d4725ae5ca33a2ba32a64e84efc6a09052839790970b3ae",
    },
    {
      name: "OneJev1.6-0.8B.mmproj-Q8_0.gguf",
      size: 115923712,
      digest:
        "231e2ba51cd7f4c8092009428e249fd5cb2c2562a4c306cadba682f354fffdf4",
    },
  ],
  // Gigabytes of memory in the computer, and of free space to install.
  needs: { memory: 4, storage: 2 },
  // A picture costs time on a processor, so it stays small.
  flags: [
    ["--ctx-size", "8192", "--parallel", "1"],
    ["--image-min-tokens", "64", "--image-max-tokens", "512"],
  ].flat(),
};
const total = profile.files.reduce((sum, file) => sum + file.size, 0);

class OneJev extends OnDevice {
  constructor({
    programs,
    folder,
    translated,
    server,
    profile: own = profile,
    ...options
  }) {
    const make = () =>
      new ModelServer(programs, folder, { translated, profile: own });
    super({
      ...options,
      programs,
      folder,
      translated,
      profile: own,
      server: server ?? make(),
    });
    this.make = server ? () => server : make;
    // "stopped", "starting", "ready" or "failed".
    this.running = "stopped";
  }
  // Enough to choose it and run it here.
  enoughMemory() {
    // Sold as 4 GB, reported as slightly less or more.
    return Math.round(this.memory / 2 ** 30) >= this.profile.needs.memory;
  }
  usable() {
    return (
      this.server.available() &&
      this.enoughMemory() &&
      this.running !== "failed" &&
      this.complete()
    );
  }
  state() {
    return {
      ...super.state(),
      runtime: this.server.available(),
      enoughMemory: this.enoughMemory(),
      server: this.running,
      license: this.profile.license,
    };
  }
  download() {
    // Never more than can run here.
    if (!this.server.available() || !this.enoughMemory()) return;
    return super.download();
  }
  async start() {
    const { server } = this;
    if (this.running !== "ready") this.running = "starting";
    try {
      const url = await super.start();
      if (server === this.server) this.running = "ready";
      return url;
    } catch (error) {
      // A server that was stopped on purpose didn't fail.
      if (server === this.server) {
        this.running = this.complete() ? "failed" : "stopped";
        this.changed(this.state());
      }
      throw error;
    }
  }
  // Frees the memory. A later request starts it again.
  stop() {
    this.server.close();
    this.server = this.make();
    this.running = "stopped";
  }
}

module.exports = { OneJev, profile, total, revision };
