'use strict';

const { redactText } = require('./redact');
const MAX_EVENTS = 80;
function createExplanationService() {
  const events = [];
  return {
    explain({ packet = null, visual = null, purpose = 'screen' } = {}) {
      const controls = (packet?.controls || []).slice(0, 12).map((c) => ({ label: redactText(c.name || c.type || 'control', 60), type: redactText(c.type || '', 30), rect: c.rect || null }));
      const result = { purpose: redactText(purpose, 60), foreground: packet?.foreground ? { title: redactText(packet.foreground.title, 80), process: redactText(packet.foreground.process, 60) } : null, controls, visual: visual?.status === 'available' ? { status: 'available', candidates: Number(visual.candidates?.length || 0) } : { status: 'unavailable' } };
      events.push(result); while (events.length > MAX_EVENTS) events.shift();
      return result;
    },
    list() { return events.slice(); },
  };
}
module.exports = { createExplanationService, MAX_EVENTS };
