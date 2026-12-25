const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCandidates, createVisualTargetProvider } = require('../backend/visual-target');
const { createEvidenceCapture, verificationBoundary } = require('../backend/evidence');
const { createExplanationService } = require('../backend/explanation');
const { createStore } = require('../backend/store');
const { createLocalWhisperTransport } = require('../backend/whisper');

test('visual candidates are bounded advisory rectangles', () => {
  const candidates = normalizeCandidates({ candidates: [{ label: 'Save', rect: { x: 1.8, y: 2, w: 40, h: 20 }, confidence: 0.8 }, { label: 'bad', rect: null, confidence: 1 }] });
  assert.equal(candidates.length, 1); assert.deepEqual(candidates[0].rect, { x: 1, y: 2, w: 40, h: 20 });
});
test('visual target provider fails closed when unavailable', async () => {
  const result = await createVisualTargetProvider({}).find({ purpose: 'find button' });
  assert.equal(result.status, 'vision-unavailable'); assert.deepEqual(result.candidates, []);
});
test('before after evidence stays in memory and has explicit boundary', async () => {
  const capture = createEvidenceCapture({ capture: async () => 'data:image/png;base64,ok', worker: { request: async (op) => op === 'fg' ? { title: 'Editor', process: 'Editor' } : { elements: [] } } });
  await capture.take('before'); await capture.take('after');
  assert.equal(verificationBoundary({ evidence: capture.result('verified'), changed: true }).status, 'verified');
  assert.equal(capture.before().thumbnail.present, true);
});
test('walkthrough records are bounded and redacted by the existing store', () => {
  const store = createStore();
  store.recordWalkthrough({ intent: 'open token=secret', steps: ['click Save'], result: 'completed', mode: 'Teach', latency: 10 });
  assert.equal(store.walkthroughs().length, 1); assert.doesNotMatch(JSON.stringify(store.walkthroughs()), /secret/);
});
test('screen explanations expose redacted structure, not raw image text', () => {
  const explanation = createExplanationService().explain({ packet: { foreground: { title: 'token=secret', process: 'Editor' }, controls: [{ name: 'Save', type: 'Button' }] }, visual: { status: 'available', candidates: [{}] } });
  assert.equal(explanation.visual.status, 'available'); assert.doesNotMatch(JSON.stringify(explanation), /secret/);
});
test('local Whisper is explicitly unavailable without a Windows runtime', () => assert.equal(createLocalWhisperTransport({ platform: 'linux' }), null));
