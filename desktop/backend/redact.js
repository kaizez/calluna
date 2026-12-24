'use strict';

// Every string that leaves the task engine (events, store, memory, logs) goes
// through here. Redaction is best effort; typed text is additionally kept out of
// those paths by construction (see protocol.publicData and planner.describeStep).
const MAX_TEXT = 280;

const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted token]'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '[redacted token]'],
  [/\b(?:gh[pousr]_|github_pat_|xox[abprs]-)[A-Za-z0-9_-]{8,}/g, '[redacted token]'],
  [/\bAKIA[0-9A-Z]{12,}/g, '[redacted token]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted token]'],
  [/\b(password|passwd|pwd|passcode|secret|token|api[_-]?key|authorization|cookie|otp|pin)\b(\s*(?:is|=|:)\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1$2[redacted]'],
  [/(https?:\/\/)[^\s/@]+@/gi, '$1'],
  [/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted email]'],
  [/(?:[A-Za-z]:\\|\\\\|(?<![\w/:])\/(?:home|Users|tmp|var|etc)\/)[^\s,;"']*/g, '[redacted path]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[redacted number]'],
  [/\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{32,}={0,2}/g, '[redacted]'],
];

function redactText(value, max = MAX_TEXT) {
  let text = String(value ?? '').slice(0, 4000);
  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement);
  // Control and bidi characters could disguise what a confirmation prompt says.
  text = text.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

module.exports = { redactText, MAX_TEXT };
