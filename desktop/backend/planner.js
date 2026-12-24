'use strict';

// Deterministic typed-command planner. No model is called: an instruction that
// does not parse is refused rather than guessed.
const { ProtocolError, MAX_STEPS } = require('./protocol');

// Split on "then" or a command-boundary comma outside double quotes.
function splitSteps(text) {
  const parts = [];
  let current = '';
  const tokens = text.split(/("[^"]*")/);
  for (const token of tokens) {
    if (token.startsWith('"')) { current += token; continue; }
    const pieces = token.split(/\s*(?:\b(?:and then|then)\b|,(?=\s*(?:open|launch|start|focus|switch to|bring up|go to|navigate to|browse to|visit|click|press|tap|select|type|enter|write|list|show|find)\b))\s*/i);
    current += pieces[0];
    for (const piece of pieces.slice(1)) { parts.push(current); current = piece; }
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

const looksLikeUrl = (s) => /^https?:\/\/\S+$/i.test(s) || /^(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|sg|edu|gov|app|ai|co|uk|au|my)(?::\d+)?(?:\/\S*)?$/i.test(s);
const unquote = (s) => s.replace(/^["“'](.*)["”']$/, '$1').trim();
const APP_ALIASES = new Map([
  ['zen browser', 'zen'],
  ['zen', 'zen'],
  ['chrome browser', 'chrome'],
  ['google chrome', 'chrome'],
  ['microsoft edge', 'edge'],
  ['edge browser', 'edge'],
]);
const URL_ALIASES = new Map([
  ['telegram', 'https://web.telegram.org/'],
]);
const appName = (s) => {
  const cleaned = unquote(s).replace(/^the\s+/i, '').replace(/\s+app$/i, '').trim();
  return APP_ALIASES.get(cleaned.toLowerCase()) || cleaned;
};

function parseStep(raw) {
  // Trailing sentence punctuation is dropped, except from text to be typed.
  const text = raw.trim().replace(/^please\s+/i, '');
  let m = text.match(/^(?:type|enter|write)\s+"([^"]*)"(?:\s+(?:into|in)\s+(.+?))?[.!]?$/i);
  if (m) return { capability: 'type_text', arguments: { text: m[1], ...(m[2] ? { target: unquote(m[2]) } : {}) } };
  m = text.match(/^(?:type|enter|write)\s+(.+)$/i);
  if (m) return { capability: 'type_text', arguments: { text: m[1] } };

  const s = text.replace(/[.!?]+$/, '');
  m = s.match(/^(?:go to|navigate to|browse to|visit)\s+(\S+)$/i);
  if (m) {
    const destination = URL_ALIASES.get(m[1].toLowerCase()) || m[1];
    return { capability: 'navigate_url', arguments: { url: destination } };
  }
  m = s.match(/^(?:open|launch|start)\s+(.+)$/i);
  if (m) {
    const name = appName(m[1]);
    return looksLikeUrl(name) ? { capability: 'navigate_url', arguments: { url: name } } : { capability: 'open_app', arguments: { app: name } };
  }
  m = s.match(/^(?:focus|switch to|bring up)\s+(.+?)(?:\s+to (?:the )?front)?$/i);
  if (m) return { capability: 'focus_window', arguments: { app: appName(m[1]) } };
  // An app qualifier is only read after a quoted target ('click "Sign in" in Edge'),
  // because control names such as "Sign in" contain the word "in".
  m = s.match(/^(?:click|press|tap|select)(?:\s+on)?\s+"([^"]+)"(?:\s+in\s+(.+))?$/i);
  if (m) return { capability: 'click', arguments: { target: m[1], ...(m[2] ? { app: unquote(m[2]) } : {}) } };
  m = s.match(/^(?:click|press|tap|select)(?:\s+on)?\s+(?:the\s+)?(.+?)(?:\s+button)?$/i);
  if (m) return { capability: 'click', arguments: { target: m[1] } };
  m = s.match(/^(?:list|show|find)\s+(?:the\s+)?(?:controls|buttons)(?:\s+in\s+(.+))?$/i);
  if (m) return { capability: 'discover', arguments: m[1] ? { app: unquote(m[1]) } : {} };
  return null;
}

function plan(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw new ProtocolError('invalid_request', 'text must be 1-4000 characters');
  const parts = splitSteps(text);
  if (parts.length > MAX_STEPS) throw new ProtocolError('too_many_steps', `at most ${MAX_STEPS} steps`);
  return parts.map((part) => {
    const step = parseStep(part);
    if (!step) throw new ProtocolError('unsupported_request', 'I can open, focus, go to a URL, click, type, or list controls.');
    return step;
  });
}

// Human-readable step summary that never includes typed text.
function describeStep({ capability, arguments: args }) {
  if (capability === 'open_app') return `open ${args.app}`;
  if (capability === 'focus_window') return `focus ${args.app}`;
  if (capability === 'navigate_url') return `go to ${new URL(args.url).host}`;
  if (capability === 'click') return `click "${args.target}"`;
  if (capability === 'type_text') return `type text (${args.text.length} characters)${args.target ? ` into "${args.target}"` : ''}`;
  return 'list controls';
}

module.exports = { plan, parseStep, splitSteps, describeStep };
