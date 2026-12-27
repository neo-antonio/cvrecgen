/* ---------- Card corner detection + straightening (used by the Photo Editor) ----------
   Runs on the device: no library, no upload.
   CVCard.detect(img)            img = { data, width, height } (ImageData)
                                 -> { quad: [[x,y] x4], score, sure }   corners in order: top left, top right, bottom right, bottom left
   CVCard.radius(img, quad)      -> corner radius as a share of the short side (0 = square)
   CVCard.warp(img, quad, w, h)  -> Uint8ClampedArray (RGBA) of the area inside the quad, straightened to w x h
   How it finds the card: strong straight lines that run roughly up-down and left-right are paired into four-sided shapes. A shape scores well when
   all four sides sit on a real edge, when those edges stop at the corners (table planks run on past them), and when it has a card-like shape. */
(function () {
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

  // smaller copy (area average), long side = max
  function shrink(img, max) {
    const k = Math.min(1, max / Math.max(img.width, img.height)), w = Math.round(img.width * k), h = Math.round(img.height * k), s = img.data, W = img.width;
    const out = new Float32Array(w * h * 3), step = Math.max(1, Math.floor(1 / k / 4));
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor(y / k), y1 = Math.max(y0 + 1, Math.min(img.height, Math.floor((y + 1) / k)));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor(x / k), x1 = Math.max(x0 + 1, Math.min(W, Math.floor((x + 1) / k)));
        let r = 0, g = 0, b = 0, n = 0;
        for (let j = y0; j < y1; j += step) for (let i = x0; i < x1; i += step) { const p = (j * W + i) * 4; r += s[p]; g += s[p + 1]; b += s[p + 2]; n++; }
        const q = (y * w + x) * 3; out[q] = r / n; out[q + 1] = g / n; out[q + 2] = b / n;
      }
    }
    return { px: out, w, h, k };
  }

  // edge strength split by direction: v = edges that run up-down, hz = edges that run left-right
  function edges(im) {
    const { px, w, h } = im, n = w * h, v = new Float32Array(n), hz = new Float32Array(n), ang = new Float32Array(n);
    const all = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      let bx = 0, by = 0, bm = 0;
      for (let c = 0; c < 3; c++) {
        const p = (dy, dx) => px[((y + dy) * w + x + dx) * 3 + c];
        const tl = p(-1, -1), t = p(-1, 0), tr = p(-1, 1), l = p(0, -1), r = p(0, 1), bl = p(1, -1), b = p(1, 0), br = p(1, 1);
        const gx = tr + 2 * r + br - tl - 2 * l - bl, gy = bl + 2 * b + br - tl - 2 * t - tr, m = gx * gx + gy * gy;
        if (m > bm) { bm = m; bx = gx; by = gy; }
      }
      const i = y * w + x, m = Math.sqrt(bm);
      if (Math.abs(bx) > Math.abs(by)) { v[i] = m; ang[i] = Math.atan(by / bx); } else if (m) { hz[i] = m; ang[i] = Math.atan(bx / by); }
      if ((x + y) % 3 === 0) all.push(m);
    }
    all.sort((a, b) => a - b);
    const top = Math.max(60, all[Math.floor(all.length * .93)] || 60);
    for (let i = 0; i < n; i++) { v[i] = Math.sqrt(Math.min(1, v[i] / top)); hz[i] = Math.sqrt(Math.min(1, hz[i] / top)); if (v[i] < .35) v[i] = 0; if (hz[i] < .35) hz[i] = 0; }
    return { v, hz, ang };
  }

  // Hough lines. Vertical: x = c + t*(y - h/2). Horizontal: y = c + t*(x - w/2). t = tan(tilt), up to about 24 degrees
  function lines(map, ang, w, h, vert, keep) {
    const T = 47, tMax = .45, len = vert ? w : h, mid = vert ? h / 2 : w / 2, pad = Math.ceil(tMax * mid), C = len + 2 * pad, acc = new Float32Array(T * C);
    const ts = Array.from({ length: T }, (_, i) => -tMax + 2 * tMax * i / (T - 1));
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const m = map[y * w + x]; if (!m) continue;
      const own = -Math.tan(ang[y * w + x]);   // the tilt this pixel's edge has
      const a = vert ? x : y, o = (vert ? y : x) - mid;
      for (let i = 0; i < T; i++) {
        const d = Math.abs(ts[i] - own); if (d > .22) continue;
        acc[i * C + Math.round(a - ts[i] * o) + pad] += m * (1 - d * 2);
      }
    }
    const out = [];
    const sm = new Float32Array(acc.length);
    for (let i = 0; i < T; i++) for (let c = 1; c < C - 1; c++) sm[i * C + c] = acc[i * C + c] + .5 * (acc[i * C + c - 1] + acc[i * C + c + 1]);
    const idx = [];
    for (let i = 0; i < T; i++) for (let c = 2; c < C - 2; c++) { const s = sm[i * C + c]; if (s > len * .06 && s >= sm[i * C + c - 1] && s >= sm[i * C + c + 1]) idx.push([s, i, c]); }
    idx.sort((a, b) => b[0] - a[0]);
    for (const [s, i, c] of idx) {
      const l = { t: ts[i], c: c - pad, s };
      if (out.some(q => Math.abs(q.t - l.t) < .07 && Math.abs(q.c - l.c) < len * .009 + 1)) continue;
      out.push(l); if (out.length >= keep) break;
    }
    return out;
  }
  // where a vertical line and a horizontal line cross
  const cross = (V, H, w, h) => { const y = (H.c + H.t * (V.c - V.t * h / 2 - w / 2)) / (1 - H.t * V.t); return [V.c + V.t * (y - h / 2), y]; };

  const dilate = (m, w, h, vert) => {   // let a side miss its edge by a pixel or so
    const o = new Float32Array(m.length), d = vert ? 1 : w;
    for (let i = d * 2; i < m.length - d * 2; i++) o[i] = Math.max(m[i], m[i - d], m[i + d], .8 * m[i - 2 * d], .8 * m[i + 2 * d]);
    return o;
  };

  function detect(img) {
    const im = shrink(img, 460), { w, h, k, px } = im, e = edges(im);
    const N = 30, V = lines(e.v, e.ang, w, h, true, N), H = lines(e.hz, e.ang, w, h, false, N);
    const mv = dilate(e.v, w, h, true), mh = dilate(e.hz, w, h, false);
    const at = (m, x, y) => { x = Math.round(x); y = Math.round(y); return x < 1 || y < 1 || x >= w - 1 || y >= h - 1 ? 0 : m[y * w + x]; };
    // edge under a side (0..1), and how much that edge carries on past both ends
    const side = (m, a, b) => {
      let s = 0, hit = 0, out = 0, no = 0; const n = 36;
      for (let i = 0; i < n; i++) { const t = .03 + .94 * i / (n - 1), v = at(m, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t); s += v; if (v > .3) hit++; }
      for (let i = 1; i <= 8; i++) for (const t of [-.03 - .02 * i, 1.03 + .02 * i]) {
        const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue; out += at(m, x, y); no++;
      }
      return { on: .5 * s / n + .5 * hit / n, past: no ? out / no : 0 };
    };
    // colour change across a side, a few pixels in and out
    const col = (x, y, c) => px[(clamp(Math.round(y), 0, h - 1) * w + clamp(Math.round(x), 0, w - 1)) * 3 + c];
    const step = (a, b, nx, ny) => {
      let s = 0; const n = 14;
      for (let i = 0; i < n; i++) { const t = .06 + .88 * i / (n - 1), x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t; let d = 0;
        for (let c = 0; c < 3; c++) d += Math.abs(col(x + nx * 4, y + ny * 4, c) - col(x - nx * 4, y - ny * 4, c)); s += Math.min(1, d / 110); }
      return s / n;
    };
    const found = [];
    for (const L of V) for (const R of V) {
      if (R.c - L.c < w * .16) continue;
      for (const T of H) for (const B of H) {
        if (B.c - T.c < h * .12) continue;
        const q = [cross(L, T, w, h), cross(R, T, w, h), cross(R, B, w, h), cross(L, B, w, h)];
        if (q.some(p => p[0] < -4 || p[1] < -4 || p[0] > w + 4 || p[1] > h + 4)) continue;
        const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), top = D(q[0], q[1]), bot = D(q[3], q[2]), lf = D(q[0], q[3]), rt = D(q[1], q[2]);
        if (Math.min(top, bot) / Math.max(top, bot) < .72 || Math.min(lf, rt) / Math.max(lf, rt) < .72) continue;
        const a = (top + bot) / (lf + rt), ar = a > 1 ? 1 / a : a;   // card .71, top loader / sleeve .74-.8, graded slab .6
        if (ar < .52 || ar > .88) continue;
        const area = (top + bot) * (lf + rt) / 4 / (w * h);
        if (area < .05 || area > .97) continue;
        const S = [side(mh, q[0], q[1]), side(mv, q[1], q[2]), side(mh, q[3], q[2]), side(mv, q[0], q[3])];
        const on = S.map(s => s.on), min = Math.min(...on), avg = (on[0] + on[1] + on[2] + on[3]) / 4;
        if (min < .3) continue;
        const past = S.reduce((t, s) => t + s.past, 0) / 4, pastMax = Math.max(...S.map(s => s.past));
        const shape = ar < .58 ? (.58 - ar) * 2 : ar > .82 ? (ar - .82) * 2 : 0;
        const cx = (q[0][0] + q[2][0]) / 2 / w - .5, cy = (q[0][1] + q[2][1]) / 2 / h - .5;
        // bigger wins between nested outlines (sleeve > top loader > card), so the whole holder is kept
        const s = .45 * avg + .55 * min - .3 * past - .1 * pastMax - shape - .25 * Math.hypot(cx, cy) - .9 * (Math.abs(L.t - R.t) + Math.abs(T.t - B.t)) + .22 * Math.log2(area / .05) / 4;
        found.push({ q, s, on, past, min, area });
      }
    }
    if (!found.length) return { quad: fallback(img), score: 0, sure: false };
    found.sort((a, b) => b.s - a.s);
    found.slice(0, 60).forEach(f => { const q = f.q; f.s += .22 * (Math.min(1, .25 * (step(q[0], q[1], 0, -1) + step(q[1], q[2], 1, 0) + step(q[3], q[2], 0, 1) + step(q[0], q[3], -1, 0)) * 1.4)); });
    const best = found.slice(0, 60).sort((a, b) => b.s - a.s)[0];
    const quad = refine(img, best.q.map(p => [(p[0] + .5) / k, (p[1] + .5) / k]));
    return { quad, score: best.s, sure: best.s > .62 && Math.min(...best.on) > .45 };
  }

  const fallback = img => {   // nothing found: a card-shaped box in the middle to drag from
    const h = Math.min(img.height * .7, img.width * .7 / .72), w = h * .72, x = (img.width - w) / 2, y = (img.height - h) / 2;
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  };

  // Exact position of each side, on a sharper copy. A side is slid and tilted while the colour step across it is averaged along its length: table grain
  // averages away, a real edge does not. A card in a top loader in a sleeve has several edges a few pixels apart, so the outermost clear one is taken.
  function refine(img, quad) {
    const im = shrink(img, 1000), { px, w, h, k } = im;
    let q = quad.map(p => [p[0] * k - .5, p[1] * k - .5]);
    const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), size = Math.sqrt((D(q[0], q[1]) + D(q[3], q[2])) * (D(q[0], q[3]) + D(q[1], q[2])) / 4);
    const pass = (R0, R1, tilt, outer) => {
      const cen = [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
      const sides = [0, 1, 2, 3].map(i => {
        const a = q[i], b = q[(i + 1) % 4], L = D(a, b) || 1, SEG = 5, n = SEG * 24;
        let nx = (b[1] - a[1]) / L, ny = -(b[0] - a[0]) / L;
        if (nx * ((a[0] + b[0]) / 2 - cen[0]) + ny * ((a[1] + b[1]) / 2 - cen[1]) < 0) { nx = -nx; ny = -ny; }   // pointing outwards
        const lo = -R0 - tilt - 3, W = R0 + R1 + 2 * tilt + 7, g = new Float32Array(n * W * 3);   // g = colour step outwards, per sample and offset
        for (let j = 0; j < n; j++) {
          const t = .04 + .92 * j / (n - 1), x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
          for (let d = 0; d < W; d++) {
            const at = o => (clamp(Math.round(y + ny * o), 0, h - 1) * w + clamp(Math.round(x + nx * o), 0, w - 1)) * 3, p1 = at(lo + d + 1.5), p2 = at(lo + d - 1.5);
            for (let c = 0; c < 3; c++) g[(j * W + d) * 3 + c] = px[p1 + c] - px[p2 + c];
          }
        }
        const prof = [];   // best tilt for every offset
        for (let d = -R0; d <= R1; d++) {
          let bs = 0, bt = 0;
          for (let t = -tilt; t <= tilt; t++) {
            const seg = [];
            for (let s = 0; s < SEG; s++) {
              let r = 0, gr = 0, bl = 0;
              for (let j = s * 24; j < s * 24 + 24; j++) { const o = (j * W + Math.round(d + t * (2 * j / (n - 1) - 1)) - lo) * 3; r += g[o]; gr += g[o + 1]; bl += g[o + 2]; }
              seg.push(Math.hypot(r, gr, bl) / 24);
            }
            seg.sort((x, y) => x - y);
            const v = (seg[0] + 2 * seg[1] + 2 * seg[2] + seg[3]) / 6 - .1 * Math.abs(t);
            if (v > bs) { bs = v; bt = t; }
          }
          prof.push({ d, t: bt, v: bs });
        }
        // a line that carries on past both corners belongs to the table (plank, cutting mat), not to the card
        const runsOn = p => [-1, 1].every(end => {
          const sum = [0, 0, 0]; let m = 0;
          for (let j = 0; j < 20; j++) {
            const f = .06 + .1 * j / 19, t = end < 0 ? -f : 1 + f, o = p.d + p.t * (2 * t - 1), x = a[0] + (b[0] - a[0]) * t + nx * o, y = a[1] + (b[1] - a[1]) * t + ny * o;
            if (x < 3 || y < 3 || x > w - 4 || y > h - 4) continue;
            const p1 = (Math.round(y + ny * 1.5) * w + Math.round(x + nx * 1.5)) * 3, p2 = (Math.round(y - ny * 1.5) * w + Math.round(x - nx * 1.5)) * 3;
            for (let c = 0; c < 3; c++) sum[c] += px[p1 + c] - px[p2 + c]; m++;
          }
          return m > 8 && Math.hypot(...sum) / m > .5 * p.v;
        });
        const top = Math.max(...prof.map(p => p.v));
        let pick = prof.find(p => p.v === top);
        if (outer) for (let j = prof.length - 2; j > 0; j--) { const p = prof[j]; if (p.v >= Math.max(8, .32 * top) && p.v >= prof[j - 1].v && p.v >= prof[j + 1].v && !runsOn(p)) { pick = p; break; } }
        return [[a[0] + nx * (pick.d - pick.t), a[1] + ny * (pick.d - pick.t)], [b[0] + nx * (pick.d + pick.t), b[1] + ny * (pick.d + pick.t)]];
      });
      q = [meet(sides[3], sides[0]), meet(sides[0], sides[1]), meet(sides[1], sides[2]), meet(sides[2], sides[3])];
    };
    const r = size / 100;
    pass(Math.round(r * 3), Math.round(r * 9), Math.round(r * 5), true);
    pass(Math.max(2, Math.round(r * .4)), Math.max(2, Math.round(r * .4)), Math.round(r * 1.5), false);
    return q.map(p => [clamp((p[0] + .5) / k, 0, img.width), clamp((p[1] + .5) / k, 0, img.height)]);
  }
  function meet(A, B) {
    const [p, r] = A, [s, t] = B, d = (p[0] - r[0]) * (s[1] - t[1]) - (p[1] - r[1]) * (s[0] - t[0]); if (Math.abs(d) < 1e-6) return r;
    const m = p[0] * r[1] - p[1] * r[0], n = s[0] * t[1] - s[1] * t[0];
    return [(m * (s[0] - t[0]) - (p[0] - r[0]) * n) / d, (m * (s[1] - t[1]) - (p[1] - r[1]) * n) / d];
  }

  // unit square -> quad (projective), then every output pixel reads the photo with bilinear sampling
  // pad = extra pixels of photo kept around the card on every side (used to look at what is behind its corners)
  function warp(img, q, w, h, pad = 0) {
    const [p0, p1, p2, p3] = q, sx = p0[0] - p1[0] + p2[0] - p3[0], sy = p0[1] - p1[1] + p2[1] - p3[1];
    const dx1 = p1[0] - p2[0], dx2 = p3[0] - p2[0], dy1 = p1[1] - p2[1], dy2 = p3[1] - p2[1], den = dx1 * dy2 - dx2 * dy1 || 1e-9;
    const g = (sx * dy2 - dx2 * sy) / den, i = (dx1 * sy - sx * dy1) / den;
    const a = p1[0] - p0[0] + g * p1[0], b = p3[0] - p0[0] + i * p3[0], d = p1[1] - p0[1] + g * p1[1], e = p3[1] - p0[1] + i * p3[1];
    const s = img.data, W = img.width, H = img.height, out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0, o = 0; y < h; y++) {
      const v = (y + .5 - pad) / (h - 2 * pad);
      for (let x = 0; x < w; x++, o += 4) {
        const u = (x + .5 - pad) / (w - 2 * pad), z = 1 / (g * u + i * v + 1);
        const X = clamp((a * u + b * v + p0[0]) * z - .5, 0, W - 1.001), Y = clamp((d * u + e * v + p0[1]) * z - .5, 0, H - 1.001);
        const xi = X | 0, yi = Y | 0, fx = X - xi, fy = Y - yi, n = (yi * W + xi) * 4, m = n + W * 4;
        const k0 = (1 - fx) * (1 - fy), k1 = fx * (1 - fy), k2 = (1 - fx) * fy, k3 = fx * fy;
        out[o] = s[n] * k0 + s[n + 4] * k1 + s[m] * k2 + s[m + 4] * k3;
        out[o + 1] = s[n + 1] * k0 + s[n + 5] * k1 + s[m + 1] * k2 + s[m + 5] * k3;
        out[o + 2] = s[n + 2] * k0 + s[n + 6] * k1 + s[m + 2] * k2 + s[m + 6] * k3;
        out[o + 3] = 255;
      }
    }
    return out;
  }

  // How round are the card's corners? Returns the radius as a share of the card's short side, or 0 when no rounded corner is seen.
  // Every radius is tried on all four corners: a real one has a clear colour step along the whole arc, with the table's colour in the bit it cuts off.
  function radius(img, q) {
    const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), w0 = (D(q[0], q[1]) + D(q[3], q[2])) / 2, h0 = (D(q[0], q[3]) + D(q[1], q[2])) / 2, k = 500 / Math.min(w0, h0);
    const pad = 24, W = Math.round(w0 * k) + 2 * pad, H = Math.round(h0 * k) + 2 * pad, px = warp(img, q, W, H, pad);
    let best = 0, bv = 0;
    for (let r = 9; r <= 70; r++) {
      const vals = [0, 1, 2, 3].map(c => {
        const sx = c === 0 || c === 3 ? -1 : 1, sy = c < 2 ? -1 : 1, cx = sx < 0 ? pad + r : W - pad - r, cy = sy < 0 ? pad + r : H - pad - r;
        const at = (d, a) => (Math.round(cy + sy * d * Math.sin(a)) * W + Math.round(cx + sx * d * Math.cos(a))) * 4;
        const seg = [];
        for (let s = 0; s < 3; s++) {
          const t = [0, 0, 0];
          for (let j = 0; j < 8; j++) { const a = (18 + 54 * (s * 8 + j) / 23) * Math.PI / 180, o = at(r + 1.5, a), i = at(r - 2, a); for (let n = 0; n < 3; n++) t[n] += (px[o + n] - px[i + n]) / 8; }
          seg.push(Math.hypot(...t));
        }
        // the cut-off bit against the table just outside the corner
        const cut = [0, 0, 0], out = [0, 0, 0]; let n1 = 0, n2 = 0;
        for (let d = r + 2; d < r * 1.414 - 1; d++) for (const a of [40, 45, 50]) { const o = at(d, a * Math.PI / 180); for (let n = 0; n < 3; n++) cut[n] += px[o + n]; n1++; }
        for (let d = 4; d < 18; d++) for (const a of [40, 45, 50]) { const o = at(r * 1.414 + d, a * Math.PI / 180); for (let n = 0; n < 3; n++) out[n] += px[o + n]; n2++; }
        const v = Math.min(...seg), off = n1 ? Math.hypot(...cut.map((x, n) => x / n1 - out[n] / n2)) : 0;
        return off < 12 + .5 * v ? v : 0;
      }).sort((a, b) => b - a);
      const v = (vals[1] + vals[2]) / 2;   // most corners have to agree; one may be worn or in glare
      if (v > bv) { bv = v; best = r; }
    }
    return bv > 14 ? best / 500 : 0;
  }

  window.CVCard = { detect, warp, radius, fallback };
})();
