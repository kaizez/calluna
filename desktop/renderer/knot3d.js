// The Knot's activation mark and the material of its strand. The mark itself is
// static SVG in index.html (styled and animated by style.css); this file only
// orients its notch and reports where the strand leaves it. The strand material
// is a trimmed port of companion/renderer/knot3d.js from Nūs Desktop (MIT,
// Copyright (c) 2026 Pranav Desu). See ../NOTICE and ../LICENSE-NUS.
(() => {
  'use strict';

  const TWO_PI = Math.PI * 2;
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  // Material: short cylinder slices shaded across the tube, used by the strand.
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

  // Mark geometry, in units of the SVG's 72 x 72 viewBox.
  const VIEW = 72;
  const SEAM = 12;   // inner edge of the ring, on the notch axis
  const MOUTH = 24;  // just outside the notch, where the strand starts
  const THREAD = 3;  // half-width of the strand as it leaves the mark
  const QUARTER = Math.PI / 2;

  // `orb` holds the mark; returns null when the mark is missing.
  function mount(orb) {
    const notch = orb.querySelector('.mark-notch');
    if (!notch) return null;
    let angle = 0, unravel = 0;

    return {
      // The notch rests on a diagonal, so it reads the same in every corner.
      setRotate(rad) {
        angle = Math.round(((Number(rad) || 0) - QUARTER / 2) / QUARTER) * QUARTER + QUARTER / 2;
        notch.setAttribute('transform', `rotate(${(angle * 180) / Math.PI} 36 36)`);
      },
      // While the strand is out, the core moves into the mouth of the notch.
      setUnravel(value) {
        unravel = clamp01(Number(value) || 0);
        orb.classList.toggle('unravelled', unravel > 0);
      },
      // Viewport position of the strand's origin at unravel level u (live when omitted).
      getTailAnchor(u) {
        const level = u == null ? unravel : clamp01(u);
        const r = orb.getBoundingClientRect();
        const scale = r.width / VIEW;
        const reach = (SEAM + (MOUTH - SEAM) * level) * scale;
        return {
          x: r.left + r.width / 2 + Math.cos(angle) * reach,
          y: r.top + r.height / 2 + Math.sin(angle) * reach,
          z: 0, r: THREAD * scale,
        };
      },
    };
  }

  window.NusKnot3D = { mount, material: { sprites, drawTube, drawBright, drawLight, lightSide } };
})();
