// A decision model for tests only. It replays what the test scripted, in order,
// and keeps what it was asked. It understands nothing.
function fakeModel(...script) {
  const model = {
    requests: [],
    script,
    async decide(request, options) {
      model.requests.push(request);
      const next = model.script.shift() ?? { status: "wait" };
      const reply =
        typeof next === "function" ? await next(request, options) : next;
      return reply.proposals
        ? reply
        : { proposals: [{ confidence: 0.9, ...reply }] };
    },
  };
  return model;
}
module.exports = { fakeModel };
