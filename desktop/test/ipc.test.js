const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('renderer bridge exposes only bounded overlay channels', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(preload, /contextBridge\.exposeInMainWorld/);
  assert.match(preload, /overlay:get-state/);
  assert.match(preload, /overlay:set-visible/);
  assert.match(preload, /screen:list/);
  assert.match(preload, /ALLOWED_EVENTS/);
  assert.match(preload, /ALLOWED_EVENTS\.has\(channel\)/);
});
