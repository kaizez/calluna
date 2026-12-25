const test = require('node:test');
const assert = require('node:assert/strict');
const { createOverlayState, overlayWindowOptions, normalizeCaptureRequest, IPC_CHANNELS } = require('../main');

test('overlay state is transparent, always-on-top, and tray-backed', () => {
  const state = createOverlayState();
  const options = overlayWindowOptions('/tmp/preload.js', { width: 10, height: 99999 });
  assert.deepEqual(state, { visible: true, alwaysOnTop: true, tray: true, sidecar: { available: false } });
  assert.equal(options.transparent, true);
  assert.equal(options.alwaysOnTop, true);
  assert.equal(options.skipTaskbar, true);
  assert.equal(options.width, 320);
  assert.equal(options.height, 2160);
  assert.deepEqual(IPC_CHANNELS, ['overlay:get-state', 'overlay:set-visible', 'screen:list', 'screen:capture', 'visual-context:request', 'visual-targets:request']);
});

test('screen capture request is bounded and defaults safely', () => {
  assert.deepEqual(normalizeCaptureRequest({ width: 99999, height: 1 }), { width: 1920, height: 64 });
  assert.deepEqual(normalizeCaptureRequest(null), { width: 640, height: 360 });
});
