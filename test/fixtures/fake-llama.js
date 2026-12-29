// A stand-in for llama-server's /props, /tokenize and /completion. `choose`
// gets each question with its options and says which one the “model” prefers,
// and how strongly. No network and no weights.
const { labels } = require("../../app/onejev-model");

const base = "http://127.0.0.1:9999/secret";

function fakeLlama(choose, { vision = false, url = base } = {}) {
  const calls = [];
  const request = async (address, { body, redirect, signal } = {}) => {
    signal?.throwIfAborted();
    const path = address.slice(url.length);
    const sent = body ? JSON.parse(body) : null;
    calls.push({ path, body: sent, redirect });
    if (path === "/props")
      return Response.json({
        modalities: { vision },
        media_marker: "<__media_x__>",
      });
    if (path === "/tokenize")
      return Response.json({ tokens: [1000 + labels.indexOf(sent.content)] });
    const text = sent.prompt.prompt_string ?? sent.prompt;
    const question = /\nQuestion: (.*)\n\nOptions:\n/.exec(text)[1];
    const options = text
      .split("\n\nOptions:\n")[1]
      .split("\n\nAnswer with")[0]
      .split("\n")
      .map((line) => line.replace(/^[A-Z]+\. /, ""));
    const answer = choose({ question, options, text });
    if (answer?.raw) return Response.json(answer.raw);
    const [want, p = 0.98] = Array.isArray(answer) ? answer : [answer];
    const at = options.findIndex((each) =>
      typeof want === "number" ? each === options[want] : each.startsWith(want),
    );
    if (at < 0) throw Error(`No option ${want} in ${options.join(" | ")}`);
    return Response.json({
      completion_probabilities: [
        {
          top_logprobs: options.map((_, i) => ({
            id: 1000 + i,
            logprob: Math.log(i === at ? p : (1 - p) / (options.length - 1)),
          })),
        },
      ],
    });
  };
  return { request, calls, server: async () => url };
}

module.exports = { fakeLlama };
