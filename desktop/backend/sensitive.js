'use strict';

// Local safety rules, adapted from Nūs companion/src/guide/sensitive.js (MIT).
// A prompt is not a safety boundary: these are enforced in code.
const SENSITIVE_FIELD = /\b(password|passcode|passwd|pwd|pin|cvv|cvc|ssn|passport|otp)\b|\b(?:card|credit|debit|account|routing|social security|national id|government id|tax id|driver.?s? licen[cs]e)\s*(?:number|no|num)?\b|\b(?:security|verification|one time)\s*code\b/;

// Controls whose activation can lose data, spend money or reach other people.
const CONSEQUENTIAL = /\b(delete|remove|erase|discard|clear|reset|format|wipe|uninstall|install|send|submit|post|publish|share|reply|forward|pay|buy|purchase|order|checkout|transfer|donate|subscribe|unsubscribe|sign out|log ?out|shut ?down|restart|power|confirm|accept|agree|allow|yes|ok|overwrite|replace|save|run|execute|empty|block|revoke|disable)\b/;

function words(...parts) {
  return parts.filter(Boolean).join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase();
}

function sensitiveTarget(element) {
  if (!element) return false;
  if (element.isPassword === true) return true;
  return SENSITIVE_FIELD.test(words(element.name, element.automationId));
}

function consequentialTarget(element) {
  if (!element) return true;
  // An unnamed control cannot be judged, so it is treated as consequential.
  if (!element.name) return true;
  return CONSEQUENTIAL.test(words(element.name, element.automationId));
}

module.exports = { sensitiveTarget, consequentialTarget };
