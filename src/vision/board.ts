/**
 * Find every card in an overhead photo of a play area.
 *
 * No ML: cards are found as rectangles with the Magic card aspect ratio.
 *  1. Work on a downscaled copy (≈1000 px).
 *  2. Build several binary maps (strong colour edges at two thresholds, and
 *     "dark" pixels at three levels — card borders are usually the darkest thing
 *     on the table). Each map catches cases the others miss (busy playmats,
 *     dark mats, glare).
 *  3. Every connected blob is reduced to its convex hull and minimum-area
 *     rectangle. Blobs whose rectangle has card proportions, is well filled and
 *     has edge evidence along all four sides become candidates.
 *  4. Two cards lying edge to edge look like one sideways card; a straight seam
 *     across the middle exposes them and the candidate is split.
 *  5. Overlapping candidates are merged (best evidence wins).
 * Orientation (portrait = untapped for a player facing you, landscape = turned
 * sideways) falls out of the rectangle.
 */
import type { Pt, Quad } from './geometry';

export interface FoundCard {
  /** Corners in source-image pixels. tl→tr is a short side, tl→bl a long side. */
  quad: Quad;
  /** Long side closer to horizontal than vertical. */
  landscape: boolean;
  /** Rotation of the long axis from vertical, in degrees (-90..90). */
  angle: number;
  score: number;
  /**
   * Other readings of the same spot: when only the top part of a card was
   * found (frame edge + art bottom also make a card-shaped box) the real card
   * extends past it. Identification decides which reading is right.
   */
  alts: FoundCard[];
  /** share of the card's area that differs from the table surface (background model) */
  fg?: number;
  /** share of the whole photo that differs from the table surface */
  fgAll?: number;
}

interface RectC { cx: number; cy: number; dx: number; dy: number; hl: number; hs: number } // (dx,dy) unit long axis
interface Work { w: number; h: number; L: Float32Array; C: Float32Array; mag: Float32Array; edgeT: number }

const ASPECT = 88 / 63;

export function findCards(img: ImageData, maxWork = 1300): FoundCard[] {
  const W = prepareWork(img, maxWork);
  const k = img.width / W.w;
  const minShort = Math.max(14, Math.min(W.w, W.h) * 0.035);
  const maxLong = Math.max(W.w, W.h) * 0.85;

  const maps: Uint8Array[] = [];
  const mags = sortedSample(W.mag);
  const Ls = sortedSample(W.L);
  const lo = Ls[Math.floor(Ls.length * 0.01)], hi = Ls[Math.floor(Ls.length * 0.99)];
  for (const p of [0.78, 0.88]) maps.push(threshold(W.mag, mags[Math.floor(mags.length * p)], true));
  for (const f of [0.16, 0.27, 0.4]) maps.push(threshold(W.L, lo + f * (hi - lo), false));
  // Background model: the table surface (carpet, felt, wood, a mat) is usually most of the photo.
  // Anything whose local brightness, texture or colour is unlike it is an object.
  const fg = foreground(W, 3);
  for (const m of [fg, foreground(W, 4.5)]) maps.push(close(m, W.w, W.h, 1));
  let fgAll = 0;
  for (let i = 0; i < fg.length; i++) fgAll += fg[i];
  fgAll /= fg.length;
  const fgValid = fgAll < 0.5;
  const fgC = maps[maps.length - 2];
  // Edge *density*: card faces are full of detail, while stray lines on a
  // playmat are thin. Dense areas become solid blobs that thin lines can't bridge.
  const rad = Math.max(2, Math.round(minShort * 0.12));
  const dens = density(maps[0], W.w, W.h, rad);
  for (const t of [0.3, 0.45]) {
    const m = threshold(dens, t, true);
    maps.push(m);
    // opening (erode, then dilate) cuts the thin bridges that lines and
    // playmat strokes make between a card and its surroundings
    for (const e of [rad, rad * 2]) maps.push(threshold(density(threshold(density(m, W.w, W.h, e), 0.999, true), W.w, W.h, e), 0.001, true));
  }

  (globalThis as any).__boardDebug?.({ maps, w: W.w, h: W.h });
  let cands: (RectC & { score: number })[] = [];
  const why = (globalThis as any).__boardWhy as { x: number; y: number; log: (s: string) => void } | undefined;
  const near = (r: RectC) => why && Math.hypot(r.cx * k - why.x, r.cy * k - why.y) < Math.max(r.hs * k, 40);
  const fmt = (r: RectC) => `c=(${Math.round(r.cx * k)},${Math.round(r.cy * k)}) ${Math.round(r.hl * 2 * k)}x${Math.round(r.hs * 2 * k)}`;
  maps.forEach((m, mi) => {
    for (const r0 of rectsFromMap(m, W.w, W.h, minShort, maxLong, 0.8, why ? (r, reason) => near(r) && why.log(`map${mi} blob ${fmt(r)} rejected: ${reason}`) : undefined)) {
      const r = refine(r0, W, Math.max(3, rad * 2));
      const aspect = r.hl / r.hs;
      if (near(r0)) why!.log(`map${mi} rect ${fmt(r0)} → refined ${fmt(r)} aspect ${aspect.toFixed(2)}`);
      if (aspect < 1.12 || aspect > 1.72) continue;
      for (let rr of splitSeams(r, W)) {
        if (fgValid) {
          // pull sides that stick out over the table surface back onto the object
          const t = fgSnap(rr, fgC, W);
          if (t !== rr && t.hl / t.hs > 1.12 && t.hl / t.hs < 1.72 && evidence(t, W) > 0) {
            if (near(rr)) why!.log(`   snapped to the object: ${fmt(t)}`);
            rr = t;
          }
        }
        let s = evidence(rr, W);
        // a box whose sides run over bare table instead of along the object is a poor fit
        if (fgValid && s > 0) s *= 0.6 + 0.4 * rimFg(rr, fgC, W);
        if (near(rr)) why!.log(`   evidence ${s.toFixed(2)} ${fmt(rr)}`);
        if (s > 0) cands.push({ ...rr, score: s });
      }
    }
  });
  cands = nms(cands);
  // When the table surface is a clear majority of the photo, a "card" that looks just like the
  // surface (carpet texture, a reflection, an empty patch of mat) is not a card.
  if (fgValid) {
    const drop = cands.filter((c) => fgFrac(c, fg, W) < 0.15);
    if (why) drop.filter(near).forEach((c) => why.log(`dropped (looks like the table): ${fmt(c)}`));
    cands = cands.filter((c) => !drop.includes(c));
  }
  if (why) cands.filter(near).forEach((c) => why.log(`after NMS: ${fmt(c)} score ${c.score.toFixed(2)}`));
  // size consistency: drop rectangles far smaller/larger than the typical card
  if (cands.length >= 3) {
    const areas = cands.map((c) => c.hl * c.hs).sort((a, b) => a - b);
    const med = areas[areas.length >> 1];
    cands = cands.filter((c) => { const a = c.hl * c.hs; return a > med * 0.4 && a < med * 2.3; });
  }
  return cands.map((c) => {
    const f = toFound(c, c.score, k, W);
    f.fg = fgFrac(c, fg, W);
    f.fgAll = fgAll;
    for (const sign of [-1, 1]) {
      // candidate's long side becomes the card's width; card extends along the candidate's short axis
      const sx = -c.dy, sy = c.dx;
      const hl = c.hl * ASPECT, hs = c.hl;
      const shift = hl - c.hs;
      const h: RectC = { cx: c.cx + sx * shift * sign, cy: c.cy + sy * shift * sign, dx: sx, dy: sy, hl, hs };
      if (h.cx - hl < 0 && h.cx + hl > W.w) continue;
      const e = evidence(h, W);
      if (e >= 0.6) f.alts.push(toFound(h, e, k, W));
    }
    return f;
  });
}

// ───────────────────────── preprocessing ─────────────────────────
function prepareWork(img: ImageData, maxWork: number): Work {
  const f = Math.max(1, Math.max(img.width, img.height) / maxWork);
  const w = Math.max(1, Math.round(img.width / f)), h = Math.max(1, Math.round(img.height / f));
  const R = new Float32Array(w * h), G = new Float32Array(w * h), B = new Float32Array(w * h);
  const s = img.data, sw = img.width;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * f), y1 = Math.max(y0 + 1, Math.floor((y + 1) * f));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * f), x1 = Math.max(x0 + 1, Math.floor((x + 1) * f));
      let r = 0, g = 0, b = 0, n = 0;
      // sparse box filter (≤ 3x3 samples) is plenty for edges
      const sy = Math.max(1, Math.floor((y1 - y0) / 3)), sx = Math.max(1, Math.floor((x1 - x0) / 3));
      for (let yy = y0; yy < y1 && yy < img.height; yy += sy) for (let xx = x0; xx < x1 && xx < sw; xx += sx) {
        const i = (yy * sw + xx) * 4; r += s[i]; g += s[i + 1]; b += s[i + 2]; n++;
      }
      const o = y * w + x; R[o] = r / n; G[o] = g / n; B[o] = b / n;
    }
  }
  const L = new Float32Array(w * h), C = new Float32Array(w * h);
  for (let i = 0; i < L.length; i++) {
    L[i] = 0.299 * R[i] + 0.587 * G[i] + 0.114 * B[i];
    C[i] = Math.max(R[i], G[i], B[i]) - Math.min(R[i], G[i], B[i]);
  }
  const mag = new Float32Array(w * h);
  for (const C of [R, G, B]) {
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = C[i - w + 1] + 2 * C[i + 1] + C[i + w + 1] - C[i - w - 1] - 2 * C[i - 1] - C[i + w - 1];
      const gy = C[i + w - 1] + 2 * C[i + w] + C[i + w + 1] - C[i - w - 1] - 2 * C[i - w] - C[i - w + 1];
      const m = Math.abs(gx) + Math.abs(gy);
      if (m > mag[i]) mag[i] = m;
    }
  }
  const ms = sortedSample(mag);
  return { w, h, L, C, mag, edgeT: Math.max(60, ms[Math.floor(ms.length * 0.8)]) };
}

function sortedSample(a: Float32Array): Float32Array {
  const step = Math.max(1, Math.floor(a.length / 40000));
  const out = new Float32Array(Math.ceil(a.length / step));
  for (let i = 0, j = 0; i < a.length; i += step) out[j++] = a[i];
  return out.sort();
}

function threshold(a: Float32Array, t: number, above: boolean): Uint8Array {
  const m = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) m[i] = (above ? a[i] > t : a[i] < t) ? 1 : 0;
  return m;
}

function boxMean(a: Float32Array, w: number, h: number, r: number): Float32Array {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += a[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      out[y * w + x] = (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

function fgFrac(r: RectC, fg: Uint8Array, W: Work): number {
  const sx = -r.dy, sy = r.dx;
  let n = 0, on = 0;
  for (let a = -0.9; a <= 0.9; a += 0.1) for (let b = -0.9; b <= 0.9; b += 0.1) {
    const x = Math.round(r.cx + r.dx * r.hl * a + sx * r.hs * b), y = Math.round(r.cy + r.dy * r.hl * a + sy * r.hs * b);
    if (x < 0 || y < 0 || x >= W.w || y >= W.h) continue;
    n++; on += fg[y * W.w + x];
  }
  return n ? on / n : 0;
}

/** Lowest, over the four sides, share of object pixels in a thin strip just inside the side. */
function rimFg(r: RectC, fg: Uint8Array, W: Work): number {
  const sx = -r.dy, sy = r.dx;
  let worst = 1;
  for (let side = 0; side < 4; side++) {
    const alongLong = side < 2;
    const sign = side % 2 === 0 ? -1 : 1;
    let on = 0, n = 0;
    for (const inset of [0.02, 0.05]) for (let k = 0; k < 16; k++) {
      const t = -0.85 + 1.7 * (k + 0.5) / 16;
      const a = alongLong ? sign * (1 - inset * r.hs / r.hl) : t, b = alongLong ? t : sign * (1 - inset);
      const x = Math.round(r.cx + r.dx * r.hl * a + sx * r.hs * b), y = Math.round(r.cy + r.dy * r.hl * a + sy * r.hs * b);
      if (x < 0 || y < 0 || x >= W.w || y >= W.h) continue;
      n++; on += fg[y * W.w + x];
    }
    worst = Math.min(worst, n ? on / n : 0);
  }
  return worst;
}

/** Move each side inward while it lies on the table surface rather than the object (≤ 22%). */
function fgSnap(r: RectC, fg: Uint8Array, W: Work): RectC {
  const lx = r.dx, ly = r.dy, sx = -r.dy, sy = r.dx;
  const off = [-r.hl, r.hl, -r.hs, r.hs];
  const frac = (side: number, o: number) => {
    const alongLong = side < 2;
    const nx = alongLong ? lx : sx, ny = alongLong ? ly : sy;
    const tx = alongLong ? sx : lx, ty = alongLong ? sy : ly;
    const t0 = alongLong ? off[2] : off[0], t1 = alongLong ? off[3] : off[1];
    let on = 0, n = 0;
    for (let k = 0; k < 20; k++) {
      const t = t0 + (t1 - t0) * (0.1 + 0.8 * (k + 0.5) / 20);
      const x = Math.round(r.cx + nx * o + tx * t), y = Math.round(r.cy + ny * o + ty * t);
      if (x < 0 || y < 0 || x >= W.w || y >= W.h) continue;
      n++; on += fg[y * W.w + x];
    }
    return n ? on / n : 0;
  };
  let moved = false;
  for (let iter = 0; iter < 2; iter++) for (let side = 0; side < 4; side++) {
    const dir = side % 2 === 0 ? 1 : -1; // inward
    const max = Math.round((side < 2 ? r.hl : r.hs) * 0.22);
    let d = 0;
    while (d < max && frac(side, off[side] + dir * d) < 0.55) d++;
    if (d >= max || d === 0) continue;
    off[side] += dir * d;
    moved = true;
  }
  if (!moved) return r;
  const cl = (off[0] + off[1]) / 2, cs = (off[2] + off[3]) / 2;
  const hl = (off[1] - off[0]) / 2, hs = (off[3] - off[2]) / 2;
  const out: RectC = { cx: r.cx + lx * cl + sx * cs, cy: r.cy + ly * cl + sy * cs, dx: lx, dy: ly, hl, hs };
  return hs > hl ? { cx: out.cx, cy: out.cy, dx: sx, dy: sy, hl: hs, hs: hl } : out;
}

function medMad(a: Float32Array): [number, number] {
  const s = sortedSample(a);
  const med = s[s.length >> 1];
  const dev = new Float32Array(s.length);
  for (let i = 0; i < s.length; i++) dev[i] = Math.abs(s[i] - med);
  dev.sort();
  return [med, Math.max(1, dev[dev.length >> 1] * 1.4826)];
}

/** Pixels unlike the dominant surface (robust z-score of local mean, texture and colour). */
function foreground(W: Work, z: number): Uint8Array {
  const { w, h, L, C } = W;
  const m = boxMean(L, w, h, 2);
  const L2 = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) L2[i] = L[i] * L[i];
  const m2 = boxMean(L2, w, h, 2);
  const sd = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) sd[i] = Math.sqrt(Math.max(0, m2[i] - m[i] * m[i]));
  const c = boxMean(C, w, h, 2);
  const [mm, ma] = medMad(m), [sm, sa] = medMad(sd), [cm, ca] = medMad(c);
  const out = new Uint8Array(L.length);
  for (let i = 0; i < out.length; i++) {
    const s = Math.max(Math.abs(m[i] - mm) / ma, Math.abs(sd[i] - sm) / sa * 0.8, (c[i] - cm) / ca);
    out[i] = s > z ? 1 : 0;
  }
  return out;
}

/** Morphological closing (fills small gaps inside objects). */
function close(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const dil = threshold(density(m, w, h, r), 0.001, true);
  return threshold(density(dil, w, h, r), 0.999, true);
}

function density(m: Uint8Array, w: number, h: number, r: number): Float32Array {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += m[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      out[y * w + x] = s / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/**
 * Snap each side of a rough rectangle to the outermost strong straight edge
 * nearby (the card's outer border rather than its inner frame or art box).
 */
function refine(r: RectC, W: Work, R: number): RectC {
  const lx = r.dx, ly = r.dy, sx = -r.dy, sy = r.dx;
  // side offsets from the centre: along long axis (-a, +b), short axis (-c, +d)
  const off = [-r.hl, r.hl, -r.hs, r.hs];
  for (let iter = 0; iter < 2; iter++) {
    for (let side = 0; side < 4; side++) {
      const alongLong = side < 2;
      const nx = alongLong ? lx : sx, ny = alongLong ? ly : sy; // side normal
      const tx = alongLong ? sx : lx, ty = alongLong ? sy : ly; // side direction
      const t0 = alongLong ? off[2] : off[0], t1 = alongLong ? off[3] : off[1];
      const dir = side % 2 === 0 ? -1 : 1;
      const scores: number[] = [];
      for (let d = -R; d <= R; d++) {
        const o = off[side] + d;
        let sum = 0;
        for (let k = 0; k < 24; k++) {
          const t = t0 + (t1 - t0) * (0.1 + 0.8 * (k + 0.5) / 24);
          sum += Math.min(W.edgeT * 2, magAt(W, r.cx + nx * o + tx * t, r.cy + ny * o + ty * t));
        }
        scores.push(sum / 24);
      }
      const max = Math.max(...scores);
      if (max < W.edgeT * 0.6) continue;
      // outermost offset that is nearly as strong as the best
      let pick = scores.indexOf(max);
      for (let i = 0; i < scores.length; i++) {
        const j = dir > 0 ? scores.length - 1 - i : i;
        if (scores[j] >= max * 0.72 && (j === 0 || j === scores.length - 1 || (scores[j] >= scores[j - 1] && scores[j] >= scores[j + 1]))) { pick = j; break; }
      }
      off[side] += pick - R;
    }
  }
  const cl = (off[0] + off[1]) / 2, cs = (off[2] + off[3]) / 2;
  const hl = (off[1] - off[0]) / 2, hs = (off[3] - off[2]) / 2;
  if (hl <= 0 || hs <= 0) return r;
  const out: RectC = { cx: r.cx + lx * cl + sx * cs, cy: r.cy + ly * cl + sy * cs, dx: lx, dy: ly, hl, hs };
  return hs > hl ? { cx: out.cx, cy: out.cy, dx: sx, dy: sy, hl: hs, hs: hl } : out;
}

// ───────────────────────── blobs → rectangles ─────────────────────────
function rectsFromMap(m: Uint8Array, w: number, h: number, minShort: number, maxLong: number, minFill: number, dbg?: (r: RectC, reason: string) => void): RectC[] {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const rowMin = new Int32Array(h), rowMax = new Int32Array(h), rowOn = new Uint8Array(h);
  const out: RectC[] = [];
  for (let start = 0; start < m.length; start++) {
    if (!m[start] || seen[start]) continue;
    let sp = 0, n = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack[sp++] = start; seen[start] = 1;
    const touched: number[] = [];
    while (sp) {
      const i = stack[--sp];
      const x = i % w, y = (i / w) | 0;
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (!rowOn[y]) { rowOn[y] = 1; touched.push(y); rowMin[y] = x; rowMax[y] = x; }
      else { if (x < rowMin[y]) rowMin[y] = x; if (x > rowMax[y]) rowMax[y] = x; }
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (m[j] && !seen[j]) { seen[j] = 1; stack[sp++] = j; }
        }
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const pts: Pt[] = [];
    for (const y of touched) { pts.push({ x: rowMin[y], y }, { x: rowMax[y] + 1, y }); rowOn[y] = 0; }
    if (Math.max(bw, bh) < minShort * 1.2 || Math.min(bw, bh) < minShort * 0.6 || Math.max(bw, bh) > maxLong * 1.45) continue;
    if (n < minShort * 2) continue;
    const hull = convexHull(pts);
    const r = minAreaRect(hull);
    if (!r) continue;
    const aspect = r.hl / r.hs;
    if (aspect < 1.12 || aspect > 1.72 || r.hs * 2 < minShort || r.hl * 2 > maxLong) { dbg?.(r, `aspect ${aspect.toFixed(2)} size ${Math.round(r.hl * 2)}x${Math.round(r.hs * 2)}`); continue; }
    if (polyArea(hull) / (4 * r.hl * r.hs) < minFill) { dbg?.(r, `fill ${(polyArea(hull) / (4 * r.hl * r.hs)).toFixed(2)}`); continue; }
    out.push(r);
  }
  return out;
}

function convexHull(p: Pt[]): Pt[] {
  if (p.length < 3) return p;
  const pts = [...p].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [], upper: Pt[] = [];
  for (const q of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = pts.length - 1; i >= 0; i--) { const q = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function polyArea(p: Pt[]) {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const j = (i + 1) % p.length; a += p[i].x * p[j].y - p[j].x * p[i].y; }
  return Math.abs(a) / 2;
}

/** Rotating calipers over the hull edges. */
function minAreaRect(hull: Pt[]): RectC | null {
  if (hull.length < 3) return null;
  let best: RectC | null = null, bestA = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-6) continue;
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const q of hull) {
      const u = q.x * ux + q.y * uy, v = -q.x * uy + q.y * ux;
      if (u < minU) minU = u; if (u > maxU) maxU = u; if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    const A = (maxU - minU) * (maxV - minV);
    if (A < bestA) {
      bestA = A;
      const cu = (minU + maxU) / 2, cv = (minV + maxV) / 2;
      const cx = cu * ux - cv * uy, cy = cu * uy + cv * ux;
      const hu = (maxU - minU) / 2, hv = (maxV - minV) / 2;
      best = hu >= hv ? { cx, cy, dx: ux, dy: uy, hl: hu, hs: hv } : { cx, cy, dx: -uy, dy: ux, hl: hv, hs: hu };
    }
  }
  return best;
}

// ───────────────────────── verification ─────────────────────────
function magAt(W: Work, x: number, y: number) {
  const xi = Math.round(x), yi = Math.round(y);
  if (xi < 1 || yi < 1 || xi >= W.w - 1 || yi >= W.h - 1) return 0;
  return W.mag[yi * W.w + xi];
}

/** Fraction of points on a segment with a strong edge within ±tol along the normal. */
function lineSupport(W: Work, ax: number, ay: number, bx: number, by: number, nx: number, ny: number, tol: number, n = 24) {
  let hit = 0;
  for (let k = 0; k < n; k++) {
    const t = (k + 0.5) / n;
    const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
    let m = 0;
    for (let d = -tol; d <= tol; d++) m = Math.max(m, magAt(W, x + nx * d, y + ny * d));
    if (m >= W.edgeT) hit++;
  }
  return hit / n;
}

function corners(r: RectC): Pt[] {
  const sx = -r.dy, sy = r.dx; // short axis
  return [
    { x: r.cx - r.dx * r.hl - sx * r.hs, y: r.cy - r.dy * r.hl - sy * r.hs },
    { x: r.cx - r.dx * r.hl + sx * r.hs, y: r.cy - r.dy * r.hl + sy * r.hs },
    { x: r.cx + r.dx * r.hl + sx * r.hs, y: r.cy + r.dy * r.hl + sy * r.hs },
    { x: r.cx + r.dx * r.hl - sx * r.hs, y: r.cy + r.dy * r.hl - sy * r.hs },
  ];
}

/** Edge evidence along the four sides (0 = reject). */
function evidence(r: RectC, W: Work): number {
  // judge the perspective-fitted outline when there is one (a tilted photo turns cards into trapezoids)
  const c = fitQuad(r, W) ?? corners(r);
  const tol = Math.max(2, Math.round(r.hs * 0.05));
  const sides: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    // shrink the side a little so we don't count the corner of a neighbour
    const ax = a.x + (b.x - a.x) * 0.08, ay = a.y + (b.y - a.y) * 0.08, bx = b.x - (b.x - a.x) * 0.08, by = b.y - (b.y - a.y) * 0.08;
    sides.push(lineSupport(W, ax, ay, bx, by, -(b.y - a.y) / len, (b.x - a.x) / len, tol));
  }
  const mean = sides.reduce((s, x) => s + x, 0) / 4;
  if (mean < 0.6 || Math.min(...sides) < 0.3) return 0;
  const aspectFit = 1 - Math.min(1, Math.abs(r.hl / r.hs - ASPECT) / 0.25);
  return mean * (0.7 + 0.3 * aspectFit);
}

/**
 * A long rectangle made of two cards side by side has a straight seam through
 * its middle, parallel to its short sides. Split it into the two halves.
 */
function splitSeams(r: RectC, W: Work): RectC[] {
  // the halves of a 1.4-aspect rectangle have aspect ~0.7*2 = 1.43 when split along the long axis
  const sx = -r.dy, sy = r.dx;
  const tol = Math.max(1, Math.round(r.hl * 0.02));
  const ax = r.cx - sx * r.hs * 0.85, ay = r.cy - sy * r.hs * 0.85, bx = r.cx + sx * r.hs * 0.85, by = r.cy + sy * r.hs * 0.85;
  const seam = lineSupport(W, ax, ay, bx, by, r.dx, r.dy, tol, 30);
  if (seam < 0.9) return [r];
  // darkness along the seam: two black borders meet there
  let dark = 0, ref = 0;
  for (let k = 0; k < 20; k++) {
    const t = (k + 0.5) / 20;
    const x = Math.round(ax + (bx - ax) * t), y = Math.round(ay + (by - ay) * t);
    const x2 = Math.round(x + r.dx * r.hl * 0.5), y2 = Math.round(y + r.dy * r.hl * 0.5);
    if (x < 0 || y < 0 || x >= W.w || y >= W.h || x2 < 0 || y2 < 0 || x2 >= W.w || y2 >= W.h) continue;
    dark += W.L[y * W.w + x]; ref += W.L[y2 * W.w + x2];
  }
  if (dark > ref * 0.85) return [r];
  const half = r.hl / 2;
  const a: RectC = { cx: r.cx - r.dx * half, cy: r.cy - r.dy * half, dx: sx, dy: sy, hl: r.hs, hs: half };
  const b: RectC = { cx: r.cx + r.dx * half, cy: r.cy + r.dy * half, dx: sx, dy: sy, hl: r.hs, hs: half };
  return [a, b];
}

function nms<T extends RectC & { score: number }>(c: T[]): T[] {
  const inside = (p: { cx: number; cy: number }, r: RectC, f = 1) => {
    const vx = p.cx - r.cx, vy = p.cy - r.cy;
    return Math.abs(vx * r.dx + vy * r.dy) < r.hl * f && Math.abs(-vx * r.dy + vy * r.dx) < r.hs * f;
  };
  // A card's art box is itself card-shaped: when one candidate sits inside a
  // clearly larger one, the larger (the whole card) wins if its evidence is comparable.
  const better = (a: T, b: T) => {
    const A = a.hl * a.hs, B = b.hl * b.hs;
    if (A > B * 1.3 && a.score >= b.score * 0.75) return true;
    if (B > A * 1.3 && b.score >= a.score * 0.75) return false;
    return a.score >= b.score;
  };
  const keep: T[] = [];
  for (const r of [...c].sort((a, b) => b.score - a.score)) {
    const clash = keep.filter((k) => inside(r, k, 0.8) || inside(k, r, 0.8));
    if (!clash.length) { keep.push(r); continue; }
    if (clash.every((k) => better(r, k))) {
      for (const k of clash) keep.splice(keep.indexOf(k), 1);
      keep.push(r);
    }
  }
  return keep;
}

/**
 * Fit each side as its own straight line (outermost strong edge per sample,
 * robust least squares), so perspective (a tilted phone) is handled.
 * Returns the corners in the rect's own (long/short) frame order, or null.
 */
function fitQuad(r: RectC, W: Work): Pt[] | null {
  const c = corners(r);
  const R = Math.max(3, Math.round(r.hs * 0.12));
  const lines: { px: number; py: number; ux: number; uy: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const tx = (b.x - a.x) / len, ty = (b.y - a.y) / len;
    // outward normal: away from the centre
    let nx = -ty, ny = tx;
    const mx = (a.x + b.x) / 2 - r.cx, my = (a.y + b.y) / 2 - r.cy;
    if (nx * mx + ny * my < 0) { nx = -nx; ny = -ny; }
    const pts: Pt[] = [];
    for (let k = 0; k < 28; k++) {
      const t = 0.1 + 0.8 * (k + 0.5) / 28;
      const bx = a.x + (b.x - a.x) * t, by = a.y + (b.y - a.y) * t;
      for (let d = R; d >= -R; d--) {
        const m = magAt(W, bx + nx * d, by + ny * d);
        if (m >= W.edgeT && m >= magAt(W, bx + nx * (d + 1), by + ny * (d + 1)) && m >= magAt(W, bx + nx * (d - 1), by + ny * (d - 1))) {
          pts.push({ x: bx + nx * d, y: by + ny * d });
          break;
        }
      }
    }
    if (pts.length < 8) return null;
    let L = fitLine(pts);
    const keep = pts.filter((p) => Math.abs((p.x - L.px) * -L.uy + (p.y - L.py) * L.ux) < 1.5);
    if (keep.length >= 6) L = fitLine(keep);
    lines.push(L);
  }
  const out: Pt[] = [];
  for (let i = 0; i < 4; i++) {
    const A = lines[(i + 3) % 4], B = lines[i];
    const den = A.ux * B.uy - A.uy * B.ux;
    if (Math.abs(den) < 1e-6) return null;
    const t = ((B.px - A.px) * B.uy - (B.py - A.py) * B.ux) / den;
    out.push({ x: A.px + A.ux * t, y: A.py + A.uy * t });
  }
  // sanity: corners must stay near the rectangle's
  for (let i = 0; i < 4; i++) if (Math.hypot(out[i].x - c[i].x, out[i].y - c[i].y) > r.hs * 0.3) return null;
  return out;
}

function fitLine(p: Pt[]) {
  let mx = 0, my = 0;
  for (const q of p) { mx += q.x; my += q.y; }
  mx /= p.length; my /= p.length;
  let sxx = 0, sxy = 0, syy = 0;
  for (const q of p) { const dx = q.x - mx, dy = q.y - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { px: mx, py: my, ux: Math.cos(th), uy: Math.sin(th) };
}

function toFound(r: RectC, score: number, k: number, W: Work): FoundCard {
  // long axis in image: portrait if more vertical
  let dx = r.dx, dy = r.dy;
  const landscape = Math.abs(dx) > Math.abs(dy);
  // "down" along the card: +y for portrait, +x for landscape
  if (landscape ? dx < 0 : dy < 0) { dx = -dx; dy = -dy; }
  const rx = dy, ry = -dx; // card's "right" vector (see header comment)
  const P = (u: number, v: number): Pt => ({ x: (r.cx + rx * u * r.hs + dx * v * r.hl) * k, y: (r.cy + ry * u * r.hs + dy * v * r.hl) * k });
  let quad: Quad = { tl: P(-1, -1), tr: P(1, -1), br: P(1, 1), bl: P(-1, 1) };
  const fq = fitQuad(r, W);
  if (fq) {
    // map each fitted corner onto the nearest ideal corner
    const snap = (p: Pt): Pt => {
      let best = fq[0], bd = Infinity;
      for (const q of fq) { const d = Math.hypot(q.x * k - p.x, q.y * k - p.y); if (d < bd) { bd = d; best = q; } }
      return { x: best.x * k, y: best.y * k };
    };
    quad = { tl: snap(quad.tl), tr: snap(quad.tr), br: snap(quad.br), bl: snap(quad.bl) };
  }
  const angle = (Math.atan2(dx, dy) * 180) / Math.PI;
  return { quad, landscape, angle, score, alts: [] };
}
