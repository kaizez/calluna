// The strand: the Knot's thread, unwound to the control being discussed and
// wound back afterwards. Trimmed port of companion/renderer/strand.js from
// Nūs Desktop (MIT, Copyright (c) 2026 Pranav Desu). The target ring is drawn
// by Calluna's own highlight window, so it is not repeated here.
(() => {
  'use strict';

  const STRAND_TUBE = 2.5;
  const SAMPLE_STEP = 3.2;
  const JOIN = 200;             // px over which the strand adopts the Knot's live tail
  const GAP = 9;                // px the tip stops short of the target box
  const PULSE_SPEED = 260;
  const PULSE_HALF = 42;
  const PULSE_PERIOD = 2600;
  const HOLD_MS = 30000;        // a settled pointer stops animating to spare the CPU

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const smooth = (v) => { const x = clamp(v, 0, 1); return x * x * (3 - 2 * x); };
  const easeInOut = (v) => (v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);

  // Samples of a cubic with their arc length.
  function cubic(a, b, c, d) {
    const est = Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(c.x - b.x, c.y - b.y) + Math.hypot(d.x - c.x, d.y - c.y);
    const n = Math.max(4, Math.ceil(est / SAMPLE_STEP));
    const out = [];
    let len = 0;
    for (let i = 0; i <= n; i++) {
      const t = i / n, m = 1 - t;
      const p = {
        x: m * m * m * a.x + 3 * m * m * t * b.x + 3 * m * t * t * c.x + t * t * t * d.x,
        y: m * m * m * a.y + 3 * m * m * t * b.y + 3 * m * t * t * c.y + t * t * t * d.y,
      };
      if (i) len += Math.hypot(p.x - out[i - 1].x, p.y - out[i - 1].y);
      p.len = len;
      out.push(p);
    }
    return out;
  }

  function mount(canvas, knot) {
    const M = window.NusKnot3D && window.NusKnot3D.material;
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!M || !ctx || !knot) return null;
    const reduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const ACCENT = [120, 144, 255];

    let target = null, path = [], start = null;
    let progress = 0, from = 0, to = 0, moveAt = 0, moveMs = 1, settledAt = 0;
    let frame = null;

    function layout() {
      const open = knot.getTailAnchor(1), seam = knot.getTailAnchor(0);
      if (!open || !target) return;
      start = open;
      const W = window.innerWidth, H = window.innerHeight;
      const A = { x: open.x, y: open.y };
      // Stop just outside the box, on the line from its centre to the Knot.
      const cx = target.x + target.w / 2, cy = target.y + target.h / 2;
      const d = Math.hypot(A.x - cx, A.y - cy) || 1;
      const vx = (A.x - cx) / d, vy = (A.y - cy) / d;
      const reach = Math.min((target.w / 2 + GAP) / (Math.abs(vx) || 1e-4), (target.h / 2 + GAP) / (Math.abs(vy) || 1e-4), d - 4);
      const B = { x: cx + vx * reach, y: cy + vy * reach };
      const dx = B.x - A.x, dy = B.y - A.y, L = Math.hypot(dx, dy) || 1;
      const ux = dx / L, uy = dy / L;
      let tx = A.x - seam.x, ty = A.y - seam.y;
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl; ty /= tl;
      // One gentle bow toward the screen centre.
      let nx = -uy, ny = ux;
      if (nx * (W / 2 - (A.x + dx / 2)) + ny * (H / 2 - (A.y + dy / 2)) < 0) { nx = -nx; ny = -ny; }
      const amp = clamp(L * 0.12, 14, 120), lead = Math.min(L * 0.32, 96), land = Math.min(L * 0.3, 130);
      const c1 = { x: A.x + tx * lead + nx * amp * 0.45, y: A.y + ty * lead + ny * amp * 0.45 };
      const c2 = { x: B.x - ux * land + nx * amp * 0.7, y: B.y - uy * land + ny * amp * 0.7 };
      for (const c of [c1, c2]) { c.x = clamp(c.x, 10, W - 10); c.y = clamp(c.y, 10, H - 10); }
      path = cubic(A, c1, c2, B);
    }

    function draw(now) {
      frame = null;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = Math.round(window.innerWidth * dpr), ch = Math.round(window.innerHeight * dpr);
      if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
      ctx.clearRect(0, 0, cw, ch);

      const k = reduced ? 1 : clamp((now - moveAt) / moveMs, 0, 1);
      progress = from + (to - from) * easeInOut(k);
      knot.setUnravel(clamp(progress * 1.6, 0, 1));
      if (to === 0 && k >= 1) { target = null; path = []; return; }

      const total = path.length ? path[path.length - 1].len : 0;
      const visible = progress * total;
      const live = knot.getTailAnchor() || start;
      const list = [];
      for (const s of path) {
        if (s.len > visible) break;
        const near = smooth(1 - s.len / JOIN);
        list.push({
          x: s.x + (live.x - path[0].x) * near, y: s.y + (live.y - path[0].y) * near, len: s.len,
          tube: (STRAND_TUBE + ((start.r || 5) - STRAND_TUBE) * near) * dpr,
          z: -0.35 + (clamp(start.z, -1, 1) + 0.35) * near,
        });
      }
      const L = [];
      for (let i = 0; i < list.length; i++) {
        const p = list[i], a = list[Math.max(0, i - 1)], b = list[Math.min(list.length - 1, i + 1)];
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        L.push({ sx: p.x * dpr, sy: p.y * dpr, z: p.z, tube: p.tube, at: p.len, ang, s: M.lightSide(ang), persp: 1, len: SAMPLE_STEP * 2.2 * dpr });
      }
      if (L.length > 1) {
        const set = M.sprites(ACCENT, 0.55);
        M.drawTube(ctx, L, STRAND_TUBE * dpr, set);
        // A light leaves the Knot on a slow period and runs to the tip.
        const pulse = to === 1 && k >= 1 && !reduced ? (((now - settledAt) % PULSE_PERIOD) / 1000) * PULSE_SPEED : null;
        if (pulse !== null) {
          const run = L.filter((p) => Math.abs(p.at - pulse) <= PULSE_HALF);
          M.drawBright(ctx, run, STRAND_TUBE * dpr, set, (i) => 0.9 * (1 - Math.abs(run[i].at - pulse) / PULSE_HALF));
        }
        const head = L[L.length - 1];
        M.drawLight(ctx, head.sx, head.sy, 11 * dpr, ACCENT, 0.6);
      }
      if (to === 1 && k >= 1 && (reduced || now - settledAt >= HOLD_MS)) return;
      frame = requestAnimationFrame(draw);
    }

    function move(next, ms) {
      const now = performance.now();
      from = progress; to = next; moveAt = now; moveMs = Math.max(1, ms); settledAt = now + moveMs;
      if (frame === null) frame = requestAnimationFrame(draw);
    }

    window.addEventListener('resize', () => { if (target) { layout(); move(to, 1); } });

    return {
      setTarget(rect) {
        target = rect;
        layout();
        move(1, Math.min(800, 650 + (path.length ? path[path.length - 1].len : 0) * 0.25));
      },
      rewind() { if (target) move(0, 420); },
    };
  }

  window.NusStrand = { mount };
})();
