'use strict';

// The only code that talks to the Windows worker on behalf of a task. Electron
// specifics (openExternal, the highlight window, blurring the overlay) are
// injected so this runs on Linux against a mock worker.
const ALIASES = { edge: 'msedge', 'microsoft edge': 'msedge', 'google chrome': 'chrome', calculator: 'calculatorapp', 'file explorer': 'explorer', settings: 'systemsettings', word: 'winword', excel: 'excel', 'vs code': 'code', 'visual studio code': 'code' };

function windowMatches(win, app) {
  const want = app.toLowerCase();
  const process = String(win.process || '').toLowerCase();
  const title = String(win.title || '').toLowerCase().replace(/[\u200b]/g, '');
  const alias = ALIASES[want] || want.replace(/\s+/g, '');
  return process === alias || process === want || title === want || title.endsWith(`- ${want}`) || title.endsWith(`— ${want}`);
}

// Nūs click test: inside the target's radius, in physical pixels.
function clickHits(point, rect) {
  if (!point || !rect) return false;
  return point.x >= rect.x - 4 && point.x <= rect.x + rect.w + 4 && point.y >= rect.y - 4 && point.y <= rect.y + rect.h + 4;
}

function createExecutor({ worker, openExternal, highlight = () => {}, clearHighlight = () => {}, beforeAct = () => {}, ignorePid = process.pid }) {
  const ask = (op, params, timeout) => worker.request(op, params, timeout);
  return {
    available: () => Boolean(worker?.status().available),
    highlight, clearHighlight, beforeAct,
    foreground: () => ask('fg', { ignorePid }),
    matches: windowMatches,
    async windows() { return (await ask('win.list', { ignorePid }, 5000)).windows || []; },
    async findWindow(app) { return (await this.windows()).find((w) => windowMatches(w, app)) || null; },
    async resolveWindow(app) {
      const win = app ? await this.findWindow(app) : await this.foreground();
      return win && Number(win.hwnd) ? win : null;
    },
    launch: (name) => ask('app.launch', { name }, 15000),
    focus: (hwnd) => ask('win.focus', { hwnd }),
    close: (hwnd) => ask('win.close', { hwnd }),
    openUrl: (url) => openExternal(url),
    browserUrl: (hwnd) => ask('browser.url', { hwnd }, 5000),
    async controls(hwnd) { return (await ask('uia.list', { hwnd, max: 150 }, 5000)).elements || []; },
    find: (hwnd, name) => ask('uia.find', { hwnd, name }, 5000),
    async focused(hwnd) { return (await ask('uia.focused', { hwnd })).element || null; },
    async invoke(hwnd, element) {
      try { return await ask('uia.invoke', { hwnd, name: element.name, type: element.type, automationId: element.automationId }, 8000); }
      catch (error) {
        // A modal dialog can block InvokePattern; restart so later requests work.
        if (!/timed out/.test(error.message)) throw error;
        worker.restart?.();
        // Verification needs the relaunched sidecar.
        for (let i = 0; i < 40; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (worker.status().available) break;
        }
        return { invoked: true, reason: 'timeout' };
      }
    },
    setValue: (hwnd, element, text) => ask('uia.setvalue', { hwnd, name: element.name, type: element.type, automationId: element.automationId, text }, 10000),
    drag: (params) => ask('input.drag', params, 10000),
    scroll: (params) => ask('input.scroll', params, 8000),
    shortcut: (keys) => ask('input.shortcut', { keys }, 8000),
    // Resolves true when the user clicks inside rect, false when aborted.
    waitForClick(rect, signal) {
      return new Promise((resolve, reject) => {
        let off = () => {};
        const done = (value) => { off(); signal.removeEventListener('abort', onAbort); ask('watch.stop', {}).catch(() => {}); resolve(value); };
        const onAbort = () => done(false);
        if (signal.aborted) return resolve(false);
        off = worker.on('click', (point) => { if (clickHits(point, rect)) done(true); });
        signal.addEventListener('abort', onAbort);
        ask('watch.start', { click: true }).catch((error) => { off(); signal.removeEventListener('abort', onAbort); reject(error); });
      });
    },
  };
}

module.exports = { createExecutor, windowMatches, clickHits };
