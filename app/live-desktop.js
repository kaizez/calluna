// Which steps from the decision model always ask first, whatever “Ask before”
// says. These are floors on top of the usual checks. They never remove one.
const { needsReview } = require("./controls/guard");

// Controls that end a session, a computer or a service.
const disruptive =
  /(?<![\p{L}\p{N}])(?:shut ?down|restart|reboot|power off|sign ?out|log ?(?:off|out)|hibernate|terminate|reset|format|deploy|destroy|stop (?:server|service|instance))(?![\p{L}\p{N}])/iu;

// Typing, anything declared as consequential, keys that can submit and Send.
const gated = (step) =>
  step.action === "type" ||
  step.effect !== "none" ||
  (step.action === "press" && needsReview(step)) ||
  (step.action === "target" && step.text === "send") ||
  step.action === "record" ||
  step.action === "copy_region";

// The model has no picture, so a click that no named control identifies is
// blind. That asks too.
const careful = (step, item) =>
  step.action.includes("click") && (!item || disruptive.test(item.name));

module.exports = { gated, careful };
