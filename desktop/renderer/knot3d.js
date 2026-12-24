// The Knot: a glass trefoil drawn on canvas 2D, no libraries, CSP-safe.
// Trimmed port of companion/renderer/knot3d.js from Nūs Desktop (MIT,
// Copyright (c) 2026 Pranav Desu). See ../NOTICE and ../LICENSE-NUS.
(() => {
  'use strict';

  const TWO_PI = Math.PI * 2;
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const smooth = (v) => { const x = clamp01(v); return x * x * (3 - 2 * x); };

  function trefoilPoint(t) {
    return { x: Math.sin(t) + 2 * Math.sin(2 * t), y: Math.cos(t) - 2 * Math.cos(2 * t), z: -Math.sin(3 * t) };
  }

  // Opens only the final arc, so one end can be pulled out as the strand.
  function curvePoint(t, u) {
    if (u <= 0) return trefoilPoint(t);
    const a = trefoilPoint(t);
    const q = smooth((t / TWO_PI - 0.68) / 0.32);
    const e = q * smooth(u);
    const seam = trefoilPoint(TWO_PI);
    const b = { x: seam.x + Math.sin(q * Math.PI) * 0.3, y: seam.y - q * 6.4, z: seam.z + Math.sin(q * Math.PI) * 0.18 };
    return { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e, z: a.z + (b.z - a.z) * e };
  }

  function parseColor(raw, fallback) {
    const m = String(raw || '').trim().match(/^#([0-9a-f]{6})$/i);
    if (!m) return fallback;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  // Per-state motion and tint: monochrome at rest, accent while active.
  const STATES = {
    idle: { speed: 1, band: 1, tint: 0.12, glow: 0.35 },
    ready: { speed: 1.25, band: 1.3, tint: 0.3, glow: 0.5 },
    listening: { speed: 1.7, band: 1.9, tint: 0.62, glow: 0.75 },
    thinking: { speed: 2.4, band: 2.6, tint: 0.55, glow: 0.85 },
  };

  // Material: short cylinder slices shaded across the tube, shared with the strand.
  const D = [13, 15, 25];
  const S = [201, 206, 220];
  const LEVELS = 12;
  const OFFS = 9;
  const SL = 48;
  const mix = (a, b, f) => Math.round(a + (b - a) * f);
  const rgb = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
  const cache = new Map();

  function sprites(acc, tint) {
    const q = Math.round(clamp01(tint) * 12) / 12;
    const key = `${acc.join()}|${q}`;
    if (cache.has(key)) return cache.get(key);
    const set = [];
    for (let l = 0; l < LEVELS; l++) {
      const lit = l / (LEVELS - 1);
      const wall = [0, 1, 2].map((i) => mix(D[i], S[i], 0.14 + lit * 0.7));
      const core = [0, 1, 2].map((i) => mix(mix(S[i], 255, 0.3 + lit * 0.62), acc[i], q * 0.55));
      const row = [];
      for (let o = 0; o < OFFS; o++) {
        const s = (o / (OFFS - 1)) * 2 - 1;
        const hy = 0.5 - 0.3 * s;
        const c = document.createElement('canvas');
        c.width = c.height = SL;
        const g = c.getContext('2d');
        const grad = g.createLinearGradient(0, 0, 0, SL);
        const top = [0, 1, 2].map((i) => mix(wall[i], D[i], 0.5 - 0.3 * s));
        const bottom = [0, 1, 2].map((i) => mix(wall[i], D[i], 0.5 + 0.3 * s));
        const stops = [[0, top], [Math.max(0.02, hy - 0.3), wall], [hy, core], [Math.min(0.98, hy + 0.3), wall], [1, bottom]];
        let lastPos = -1;
        for (const [pos, col] of stops.sort((a, b) => a[0] - b[0])) {
          lastPos = Math.max(pos, lastPos + 0.001);
          grad.addColorStop(Math.min(1, lastPos), rgb(col));
        }
        g.fillStyle = grad;
        g.fillRect(0, 0, SL, SL);
        row.push(c);
      }
      set.push(row);
    }
    cache.set(key, set);
    return set;
  }

  // One light, from the upper left.
  const lightSide = (ang) => Math.sin(ang) * -0.6 - Math.cos(ang) * -0.8;

  function slice(ctx, p, sprite, dia) {
    const cs = Math.cos(p.ang), sn = Math.sin(p.ang);
    ctx.setTransform(cs, sn, -sn, cs, p.sx, p.sy);
    ctx.drawImage(sprite, -p.len / 2, -dia / 2, p.len, dia);
  }

  function drawTube(ctx, list, tube, set) {
    for (const p of list) {
      const row = set[Math.round(clamp01(0.5 + p.z * 0.5) * (LEVELS - 1))];
      slice(ctx, p, row[Math.round((p.s + 1) * 0.5 * (OFFS - 1))], (p.tube || tube) * 2 * p.persp);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  function drawBright(ctx, samples, tube, set, alphaAt) {
    const row = set[LEVELS - 1];
    samples.forEach((p, i) => {
      const a = alphaAt(i);
      if (a <= 0) return;
      ctx.globalAlpha = Math.min(1, a);
      slice(ctx, p, row[Math.round((p.s + 1) * 0.5 * (OFFS - 1))], (p.tube || tube) * 1.84 * p.persp);
    });
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  function drawLight(ctx, x, y, radius, acc, strength) {
    if (strength <= 0) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
    g.addColorStop(0, `rgba(255,255,255,${(0.6 * strength).toFixed(3)})`);
    g.addColorStop(0.3, `rgba(${mix(190, acc[0], 0.7)},${mix(200, acc[1], 0.7)},${mix(255, acc[2], 0.7)},${(0.36 * strength).toFixed(3)})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, TWO_PI);
    ctx.fill();
    ctx.restore();
  }

  // The reflective wall / core / rim treatment of the desktop mark.
  function drawReferenceTube(ctx, pts, tube, acc, tint, glow, dpr) {
    const [ar, ag, ab] = acc;
    const runLen = Math.floor((pts.length - 1) / 18);
    const runs = [];
    for (let i = 0; i < 18; i++) {
      const from = i * runLen, to = i === 17 ? pts.length - 1 : from + runLen;
      let z = 0;
      for (let j = from; j <= to; j++) z += pts[j].z;
      runs.push({ from, to, z: z / (to - from + 1) });
    }
    // The dark body is trimmed at both ends so it cannot bite into a neighbour.
    const path = (run, trim = 0) => {
      let { from, to } = run;
      for (let d = 0; from < to && d < trim; from++) d += Math.hypot(pts[from + 1].sx - pts[from].sx, pts[from + 1].sy - pts[from].sy);
      for (let d = 0; to > from && d < trim; to--) d += Math.hypot(pts[to].sx - pts[to - 1].sx, pts[to].sy - pts[to - 1].sy);
      ctx.beginPath();
      ctx.moveTo(pts[from].sx, pts[from].sy);
      for (let i = from + 1; i <= to; i++) ctx.lineTo(pts[i].sx, pts[i].sy);
    };
    const gradient = (run, colorAt) => {
      const a = pts[run.from], b = pts[run.to];
      const grad = ctx.createLinearGradient(a.sx, a.sy, b.sx, b.sy);
      [run.from, Math.floor((run.from + run.to) / 2), run.to].forEach((i, n) => grad.addColorStop(n / 2, colorAt(0.5 + pts[i].z * 0.5)));
      return grad;
    };
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const run of runs.sort((a, b) => a.z - b.z)) {
      const midLit = 0.5 + run.z * 0.5;
      const w = tube * pts[Math.floor((run.from + run.to) / 2)].persp;
      path(run, w * 0.95);
      ctx.strokeStyle = gradient(run, (lit) => rgb([D[0] + Math.round(lit * 9), D[1] + Math.round(lit * 10), D[2] + Math.round(lit * 13)]));
      ctx.lineWidth = w * 1.72;
      ctx.stroke();
      path(run);
      ctx.strokeStyle = gradient(run, (lit) => rgb([0, 1, 2].map((i) => mix(D[i], S[i], 0.2 + lit * 0.62))));
      ctx.lineWidth = w * 1.06;
      ctx.stroke();
      path(run);
      if (midLit > 0.55) {
        ctx.shadowBlur = (7 + glow * 16) * dpr * 0.7;
        ctx.shadowColor = `rgba(${Math.round(ar * 0.6 + 100)}, ${Math.round(ag * 0.6 + 100)}, 255, ${0.12 + glow * 0.25})`;
      }
      ctx.strokeStyle = gradient(run, (lit) => {
        const f = Math.min(1, 0.38 + lit * 0.55);
        return rgb([mix(mix(S[0], 255, f), ar, tint * 0.55), mix(mix(S[1], 255, f), ag, tint * 0.55), mix(mix(S[2], 255, f), ab, tint * 0.3)]);
      });
      ctx.lineWidth = w * 0.46;
      ctx.stroke();
      ctx.shadowBlur = 0;
      if (midLit > 0.58) {
        path(run);
        ctx.strokeStyle = `rgba(255, 255, 255, ${0.25 + ((midLit - 0.58) / 0.42) * 0.5})`;
        ctx.lineWidth = Math.max(1, w * 0.15);
        ctx.stroke();
      }
    }
  }

  // Draws on `canvas`; returns null when canvas is unavailable.
  function mount(canvas) {
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return null;
    const reduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const RATIO = 0.285, TUBE_RATIO = 0.05, FOV = 6.2, BASE_POSE = 2.35;

    let state = 'idle';
    let time = BASE_POSE, bandTime = BASE_POSE, tumble = BASE_POSE;
    let last = performance.now();
    let { speed, tint, glow, band } = STATES.idle;
    let unravel = 0, unravelTarget = 0;
    let rotate = 0;
    let lastTube = 1;
    let accent = [214, 219, 234], accentAt = 0;

    function resize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width * dpr)), h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      return dpr;
    }

    function projector() {
      const cx = canvas.width / 2, cy = canvas.height / 2;
      const R = Math.min(canvas.width, canvas.height) * RATIO;
      const cosX = Math.cos(tumble * 0.26), sinX = Math.sin(tumble * 0.26);
      const cosY = Math.cos(tumble * 0.17), sinY = Math.sin(tumble * 0.17);
      const rc = Math.cos(rotate), rs = Math.sin(rotate);
      return (p) => {
        const x = p.x / 3, y = p.y / 3, z = p.z / 1.2;
        const x1 = x * cosY + z * sinY, z1 = -x * sinY + z * cosY;
        const y1 = y * cosX - z1 * sinX, z2 = y * sinX + z1 * cosX;
        const persp = FOV / (FOV - z2 * 1.6);
        return { sx: cx + (x1 * rc - y1 * rs) * R * persp, sy: cy + (x1 * rs + y1 * rc) * R * persp, z: z2, persp };
      };
    }

    const tubeAt = (u, dpr) => Math.max(0.9 * dpr, Math.min(canvas.width, canvas.height) * TUBE_RATIO * (1 - u * 0.45));

    function render(now) {
      const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
      last = now;
      const target = STATES[state];
      const k = reduced ? 1 : 1 - Math.exp(-dt * 4.5);
      speed += (target.speed - speed) * k;
      tint += (target.tint - tint) * k;
      glow += (target.glow - glow) * k;
      band += (target.band - band) * k;
      unravel += (unravelTarget - unravel) * (reduced ? 1 : 1 - Math.exp(-dt * 2.75));
      if (!reduced) { time += dt * speed; bandTime += dt * band; }
      tumble = BASE_POSE + Math.sin(time * 0.18) * 0.16 * (1 - unravel * 0.85);
      if (now - accentAt > 500) {
        accent = parseColor(getComputedStyle(canvas.parentElement).getPropertyValue('--knot-accent'), accent);
        accentAt = now;
      }

      const dpr = resize();
      const W = canvas.width, H = canvas.height, R = Math.min(W, H) * RATIO;
      const tube = tubeAt(unravel, dpr);
      lastTube = tube;
      const project = projector();
      ctx.clearRect(0, 0, W, H);

      const halo = ctx.createRadialGradient(W / 2, H / 2, R * 0.2, W / 2, H / 2, R * 1.5);
      halo.addColorStop(0, `rgba(${accent.join()},${(0.05 + glow * 0.09) * (1 - unravel)})`);
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.rotate(-0.42);
      ctx.beginPath();
      ctx.ellipse(0, 0, R * 1.62, R * 0.58, 0, 0, TWO_PI);
      ctx.strokeStyle = `rgba(240, 237, 227, ${(0.05 + glow * 0.05) * (1 - unravel)})`;
      ctx.lineWidth = dpr;
      ctx.stroke();
      ctx.restore();

      const points = [];
      for (let i = 0; i <= 200; i++) points.push(project(curvePoint((i / 200) * TWO_PI, unravel)));
      drawReferenceTube(ctx, points, tube, accent, tint, glow, dpr);

      const phase = ((bandTime * 0.11) % 1 + 1) % 1;
      const light = points[Math.floor(phase * 200)];
      drawLight(ctx, light.sx, light.sy, tube * (2.6 + glow * 1.6) * light.persp, accent, 0.35 + glow * 0.45);
    }

    function loop(now) { render(now); requestAnimationFrame(loop); }
    const redraw = () => { if (reduced) render(performance.now()); };
    if (reduced) redraw(); else requestAnimationFrame(loop);
    window.addEventListener('resize', redraw);

    return {
      setState(next) { state = STATES[next] ? next : 'idle'; accentAt = 0; redraw(); },
      setUnravel(value) { unravelTarget = clamp01(Number(value) || 0); redraw(); },
      setRotate(rad) { rotate = Number(rad) || 0; redraw(); },
      // Viewport position of the open end at unravel level u (live when omitted).
      getTailAnchor(u) {
        const dpr = resize();
        const level = u == null ? unravel : clamp01(u);
        const pt = projector()(curvePoint(TWO_PI, level));
        const r = canvas.getBoundingClientRect();
        const scale = canvas.width && r.width ? r.width / canvas.width : 1;
        const tube = u == null ? lastTube : tubeAt(level, dpr);
        return { x: r.left + pt.sx * scale, y: r.top + pt.sy * scale, z: pt.z, r: tube * pt.persp * scale };
      },
    };
  }

  window.NusKnot3D = { mount, material: { sprites, drawTube, drawBright, drawLight, lightSide, parseColor } };
})();
