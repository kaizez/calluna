const test = require('node:test');
const assert = require('node:assert/strict');
const { captureScreenThumbnail, MAX_CAPTURE_DATA_URL_BYTES } = require('../main');
const { redactContextPacket, createVisualContext } = require('../backend/visual-context');

test('screen thumbnail capture stays bounded and is returned in memory only', async () => {
  const thumbnail = { toDataURL: () => 'data:image/png;base64,AAAA' };
  const capture = await captureScreenThumbnail({ getSources: async (options) => {
    assert.deepEqual(options.thumbnailSize, { width: 1920, height: 1080 });
    return [{ id: 'screen:1', display_id: '1', thumbnail }];
  } }, { width: 99999, height: 99999 });
  assert.equal(capture.dataUrl, 'data:image/png;base64,AAAA');
  assert.equal(capture.width, 1920);
  assert.ok(Buffer.byteLength(capture.dataUrl) < MAX_CAPTURE_DATA_URL_BYTES);
});

test('visual context redacts sensitive control text and keeps geometry', () => {
  const packet = redactContextPacket({ foreground: { title: 'mail me@example.com', process: 'Browser' }, controls: [{ name: 'token=supersecret', type: 'Button', rect: { x: 1, y: 2, w: 3, h: 4 } }] });
  assert.doesNotMatch(JSON.stringify(packet), /supersecret|me@example.com/);
  assert.deepEqual(packet.controls[0].rect, { x: 1, y: 2, w: 3, h: 4 });
});

test('visual context is explicit when Hermes vision is not configured', async () => {
  const worker = { request: async (op) => op === 'fg' ? { title: 'Editor', process: 'Editor' } : { elements: [{ name: 'Save', type: 'Button', rect: { x: 1, y: 2, w: 3, h: 4 } }] } };
  const adapter = createVisualContext({ worker });
  const result = await adapter.request({ image: 'data:image/png;base64,AAA' });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reason, 'vision_not_configured');
  assert.equal(result.screenshot, true);
});
