'use strict';

// Planner boundary. classify() sorts an instruction into deterministic commands
// or a goal-level request that needs a planner this build does not have. No
// model is called: anything that does not parse is escalated, never guessed.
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

// Words that mark a sentence rather than an app or window name. A quoted name
// ('open "Dungeons and Dragons"') is taken as written.
const PROSE = /^(?:a|an|some|my|our|your|this|that|these|those|on|it)\b|\b(?:and|but|so|because|which|who|me|my|our|your|about|from|for|if|when|after|before|with)\b|\bto\b(?!\s+do$)/i;
const readsAsProse = (raw, name) => !/^["“']/.test(raw) && (name.split(/\s+/).length > 5 || PROSE.test(name));
// "write an email to Sam" asks for something to be composed, not typed as is.
const COMPOSE = /^(?:write|enter)\s+(?:me\s+)?(?:a|an|some|my)\s+.*\b(?:e-?mail|message|letter|report|reply|document|summary|proposal|note|post|plan)\b/i;

function parseStep(raw) {
  // Trailing sentence punctuation is dropped, except from text to be typed.
  const text = raw.trim().replace(/^please\s+/i, '');
  let m = text.match(/^(?:type|enter|write)\s+"([^"]*)"(?:\s+(?:into|in)\s+(.+?))?[.!]?$/i);
  if (m) return { capability: 'type_text', arguments: { text: m[1], ...(m[2] ? { target: unquote(m[2]) } : {}) } };
  if (COMPOSE.test(text)) return null;
  m = text.match(/^(?:type|enter|write)\s+(.+)$/i);
  if (m) return { capability: 'type_text', arguments: { text: m[1] } };

  const s = text.replace(/[.!?]+$/, '');
  m = s.match(/^(?:go to|navigate to|browse to|visit)\s+(\S+)$/i);
  if (m) {
    const destination = URL_ALIASES.get(m[1].toLowerCase()) || m[1];
    // "visit grandma" is not an address.
    if (!/[.:/]|^localhost$/i.test(destination)) return null;
    return { capability: 'navigate_url', arguments: { url: destination } };
  }
  m = s.match(/^(?:open|launch|start)\s+(.+)$/i);
  if (m) {
    const name = appName(m[1]);
    if (looksLikeUrl(name)) return { capability: 'navigate_url', arguments: { url: name } };
    return readsAsProse(m[1], name) ? null : { capability: 'open_app', arguments: { app: name } };
  }
  m = s.match(/^(?:focus|switch to|bring up)\s+(.+?)(?:\s+to (?:the )?front)?$/i);
  if (m) {
    const name = appName(m[1]);
    return readsAsProse(m[1], name) ? null : { capability: 'focus_window', arguments: { app: name } };
  }
  m = s.match(/^(?:close|quit|exit)\s+(.+)$/i);
  if (m) {
    const name = appName(m[1]);
    return readsAsProse(m[1], name) ? null : { capability: 'close_window', arguments: { app: name } };
  }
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

const ESCALATION_MESSAGE = 'That needs planning, which this version cannot do, so nothing was done. I can open, focus, close, go to a URL, click, type, or list controls; join commands with "then".';

// Returns { kind: 'commands', steps } or { kind: 'escalation', code, message }.
// One part that does not parse escalates the whole request, so none of it runs.
function classify(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw new ProtocolError('invalid_request', 'text must be 1-4000 characters');
  const steps = splitSteps(text).map(parseStep);
  if (!steps.length || steps.includes(null)) return { kind: 'escalation', code: 'unsupported_request', message: ESCALATION_MESSAGE };
  if (steps.length > MAX_STEPS) throw new ProtocolError('too_many_steps', `at most ${MAX_STEPS} steps`);
  return { kind: 'commands', steps };
}

// For callers that only accept commands.
function plan(text) {
  const result = classify(text);
  if (result.kind !== 'commands') throw new ProtocolError(result.code, result.message);
  return result.steps;
}

// Small, explicit goal shortcuts keep common messaging actions fast while the
// Hermes planner handles genuinely open-ended goals. They still produce normal
// bounded steps and pass through every existing confirmation/verification gate.
function planCommonGoal(text) {
  const raw = String(text || '').trim().replace(/[.!?]+$/, '');
  let m = raw.match(/^open\s+(.+?)\s+and\s+(?:text|message)\s+myself\s+["“']?([^"”']+?)["”']?$/i);
  if (m) {
    const app = appName(m[1]);
    return [
      { capability: 'open_app', arguments: { app } },
      { capability: 'discover', arguments: { app } },
      { capability: 'click', arguments: { target: 'You', app } },
      { capability: 'type_text', arguments: { text: m[2].trim(), target: 'message', app } },
      { capability: 'click', arguments: { target: 'Send', app } },
    ];
  }
  m = raw.match(/^open\s+(.+?)\s+and\s+(?:text|message|send\s+a\s+message\s+to)\s+(.+?)\s+to\s+say\s+["“']?([^"”']+?)["”']?$/i);
  if (m) {
    const app = appName(m[1]);
    return [
      { capability: 'open_app', arguments: { app } },
      { capability: 'discover', arguments: { app } },
      { capability: 'click', arguments: { target: unquote(m[2]), app } },
      { capability: 'type_text', arguments: { text: m[3].trim(), target: 'message', app } },
      { capability: 'click', arguments: { target: 'Send', app } },
    ];
  }
  return null;
}

// Human-readable step summary that never includes typed text.
function describeStep({ capability, arguments: args }) {
  if (capability === 'open_app') return `open ${args.app}`;
  if (capability === 'focus_window') return `focus ${args.app}`;
  if (capability === 'close_window') return `close ${args.app}`;
  if (capability === 'navigate_url') return `go to ${new URL(args.url).host}`;
  if (capability === 'click') return `click "${args.target}"`;
  if (capability === 'type_text') return `type text (${args.text.length} characters)${args.target ? ` into "${args.target}"` : ''}`;
  return 'list controls';
}

module.exports = { classify, plan, planCommonGoal, parseStep, splitSteps, describeStep };
