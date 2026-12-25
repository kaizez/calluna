'use strict';

// Hot context and verified routines in one small JSON file. JSON (not SQLite)
// avoids a native module in the Windows build; every list is bounded.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { redactText } = require('./redact');

const MAX_TURNS = 20;
const MAX_FINGERPRINTS = 200;
const MAX_ROUTINES = 200;
const MAX_WALKTHROUGHS = 100;
const HINT_AFTER = 2;
const AUTO_AFTER = 4;
const MODE_RANK = { Teach: 0, Hint: 1, Auto: 2 };

const emptyState = () => ({ version: 1, modeCeiling: 'Auto', activeApp: null, turns: [], fingerprints: {}, routines: {}, walkthroughs: [] });

function hash(value) { return crypto.createHash('sha256').update(value).digest('hex').slice(0, 32); }

// Typed text is never part of a routine, so type_text has no routine key.
function routineKey(step) {
  const { capability, arguments: args } = step;
  if (capability === 'type_text' || capability === 'discover') return null;
  return hash(JSON.stringify([capability, (args.app || '').toLowerCase(), (args.target || '').toLowerCase(), args.url || '']));
}

function fingerprintOf(element, processName) {
  return {
    process: String(processName || '').toLowerCase().slice(0, 80),
    type: String(element.type || '').slice(0, 40),
    automationId: String(element.automationId || '').slice(0, 120),
    name: String(element.name || '').slice(0, 160),
  };
}

// Stored fingerprints keep a hash of the control name, not the name itself.
function fingerprintHash(fp) { return hash(JSON.stringify([fp.process, fp.type, fp.automationId, fp.name])); }

function prune(map, max) {
  const keys = Object.keys(map);
  if (keys.length <= max) return;
  keys.sort((a, b) => map[a].at - map[b].at).slice(0, keys.length - max).forEach((k) => delete map[k]);
}

function createStore({ file = null, now = Date.now } = {}) {
  let state = emptyState();
  if (file) {
    try {
      const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (loaded?.version !== 1) throw new Error('unknown store version');
      state = { ...emptyState(), ...loaded };
    } catch (error) {
      if (error.code !== 'ENOENT') { try { fs.renameSync(file, `${file}.corrupt`); } catch (_) {} }
    }
  }

  function save() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  return {
    snapshot: () => structuredClone(state),
    get modeCeiling() { return state.modeCeiling; },
    setModeCeiling(mode) {
      if (!(mode in MODE_RANK)) throw new Error('unsupported mode');
      state.modeCeiling = mode; save(); return mode;
    },
    setActiveApp(app) {
      state.activeApp = app ? { process: redactText(app.process, 80), title: redactText(app.title, 120), at: now() } : null;
      save();
    },
    addTurn(turn) {
      state.turns.push({ source: turn.source, text: redactText(turn.text, 200), outcome: turn.outcome, at: now() });
      state.turns = state.turns.slice(-MAX_TURNS); save();
    },
    rememberFingerprint(fp) {
      state.fingerprints[fingerprintHash(fp)] = { process: fp.process, type: fp.type, at: now() };
      prune(state.fingerprints, MAX_FINGERPRINTS); save();
    },
    getRoutine(key) { return key && state.routines[key] ? { ...state.routines[key] } : null; },
    recordWalkthrough(record) {
      const clean = { intent: redactText(record?.intent || '', 200), app: redactText(record?.app || '', 80), targetFingerprint: record?.targetFingerprint ? fingerprintHash(record.targetFingerprint) : null, steps: Array.isArray(record?.steps) ? record.steps.slice(0, 5).map((step) => redactText(step, 120)) : [], result: redactText(record?.result || 'blocked', 40), mode: MODE_RANK[record?.mode] !== undefined ? record.mode : 'Teach', latency: Number.isFinite(record?.latency) ? Math.max(0, Math.min(3600000, record.latency)) : 0, replayCandidates: Array.isArray(record?.replayCandidates) ? record.replayCandidates.slice(0, 12).map((candidate) => ({ label: redactText(candidate.label || '', 80), confidence: Number(candidate.confidence) || 0 })) : [], at: now() };
      state.walkthroughs.push(clean); state.walkthroughs = state.walkthroughs.slice(-MAX_WALKTHROUGHS); save(); return { ...clean };
    },
    walkthroughs() { return state.walkthroughs.map((item) => ({ ...item, steps: item.steps.slice(), replayCandidates: item.replayCandidates.slice() })); },
    // Only verified outcomes reach this. A different fingerprint starts over.
    recordVerified(key, { capability, fingerprint = null }) {
      if (!key) return null;
      const print = fingerprint ? fingerprintHash(fingerprint) : null;
      const previous = state.routines[key];
      const successes = previous && previous.fingerprint === print ? previous.successes + 1 : 1;
      state.routines[key] = { capability, fingerprint: print, successes, at: now() };
      prune(state.routines, MAX_ROUTINES); save();
      return { ...state.routines[key] };
    },
    downgrade(key) {
      if (key && state.routines[key]) { state.routines[key].successes = 0; save(); }
    },
    // The routine only counts when the live control still matches it.
    matches(routine, fingerprint) {
      return Boolean(routine && routine.successes > 0 && routine.fingerprint === (fingerprint ? fingerprintHash(fingerprint) : null));
    },
    modeFor(routine, matched) {
      const earned = !matched ? 'Teach' : routine.successes >= AUTO_AFTER ? 'Auto' : routine.successes >= HINT_AFTER ? 'Hint' : 'Teach';
      return MODE_RANK[earned] <= MODE_RANK[state.modeCeiling] ? earned : state.modeCeiling;
    },
  };
}

module.exports = { createStore, routineKey, fingerprintOf, fingerprintHash, HINT_AFTER, AUTO_AFTER };
