/**
 * Card localisation without ML.
 *
 * The user holds a card inside an on-screen guide. We search a band around each
 * side of the guide for the card's outer border using colour gradients (max over
 * R,G,B so a black border on a dark-but-coloured table still registers), sample
 * the edge in many slices, robustly fit a line per side, and intersect the lines
 * to get the four corners (this corrects rotation and perspective tilt).
 * If the fit is weak, we fall back to the guide rectangle — the guide is
 * card-shaped, so recognition still works (just slightly less precisely).
 */
import { type Pt, type Quad, type Rect, CARD_RATIO, quadArea, quadAspect, rectQuad, homography, applyH } from './geometry';

export interface Detection {
  quad: Quad;
  confidence: number; // 0..1
  found: boolean; // true if a real border was found (not guide fallback)
}

interface Line { a: number; b: number; inliers: number; strength: number } // x = a*y + b  or  y = a*x + b

function gradMax(img: ImageData, crop: Rect, scale: number) {
  const W = Math.max(8, Math.round(crop.w * scale));
  const H = Math.max(8, Math.round(crop.h * scale));
  // downsample crop (box filter via nearest of averaged 2x2 — fast enough)
  const r = new Float32Array(W * H);
  const g = new Float32Array(W * H);
  const b = new Float32Array(W * H);
  const d = img.data;
  const sw = img.width;
  for (let y = 0; y < H; y++) {
    const sy = Math.min(img.height - 2, Math.max(0, Math.floor(crop.y + y / scale)));
    for (let x = 0; x < W; x++) {
      const sx = Math.min(sw - 2, Math.max(0, Math.floor(crop.x + x / scale)));
      const i = (sy * sw + sx) * 4;
      const j = i + 4;
      const k = i + sw * 4;
      const l = k + 4;
      const o = y * W + x;
      r[o] = (d[i] + d[j] + d[k] + d[l]) / 4;
      g[o] = (d[i + 1] + d[j + 1] + d[k + 1] + d[l + 1]) / 4;
      b[o] = (d[i + 2] + d[j + 2] + d[k + 2] + d[l + 2]) / 4;
    }
  }
  const gx = new Float32Array(W * H);
  const gy = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const o = y * W + x;
      let mx = 0;
      let my = 0;
      for (const ch of [r, g, b]) {
        const sx = ch[o - W + 1] + 2 * ch[o + 1] + ch[o + W + 1] - ch[o - W - 1] - 2 * ch[o - 1] - ch[o + W - 1];
        const sy = ch[o + W - 1] + 2 * ch[o + W] + ch[o + W + 1] - ch[o - W - 1] - 2 * ch[o - W] - ch[o - W + 1];
        if (Math.abs(sx) > Math.abs(mx)) mx = sx;
        if (Math.abs(sy) > Math.abs(my)) my = sy;
      }
      gx[o] = Math.abs(mx);
      gy[o] = Math.abs(my);
    }
  }
  return { W, H, gx, gy };
}

function fitLine(pts: { t: number; s: number; w: number }[]): Line | null {
  // fit s = a*t + b with iterative outlier rejection
  let use = pts.filter((p) => p.w > 0);
  if (use.length < 4) return null;
  let a = 0;
  let b = 0;
  for (let iter = 0; iter < 3; iter++) {
    let sw = 0, st = 0, ss = 0, stt = 0, sts = 0;
    for (const p of use) {
      sw += p.w; st += p.w * p.t; ss += p.w * p.s; stt += p.w * p.t * p.t; sts += p.w * p.t * p.s;
    }
    const den = sw * stt - st * st;
    a = den !== 0 ? (sw * sts - st * ss) / den : 0;
    b = (ss - a * st) / sw;
    const res = use.map((p) => Math.abs(p.s - (a * p.t + b)));
    const med = [...res].sort((x, y) => x - y)[Math.floor(res.length / 2)];
    const thr = Math.max(2, med * 2.5);
    const next = use.filter((_, i) => res[i] <= thr);
    if (next.length === use.length || next.length < 4) break;
    use = next;
  }
  const strength = use.reduce((s, p) => s + p.w, 0) / use.length;
  return { a, b, inliers: use.length / pts.length, strength };
}

/**
 * For one side: sample `slices` strips perpendicular to the edge; in each strip
 * find the OUTERMOST position whose gradient is ≥60% of the strip maximum.
 */
function sideEdge(
  G: Float32Array, W: number, H: number,
  side: 'left' | 'right' | 'top' | 'bottom',
  slices = 14,
): Line | null {
  const vertical = side === 'left' || side === 'right';
  const along = vertical ? H : W; // direction the edge runs
  const across = vertical ? W : H;
  const band = Math.floor(across * 0.32);
  const outer = side === 'left' || side === 'top';
  const pts: { t: number; s: number; w: number }[] = [];
  const t0 = Math.floor(along * 0.18);
  const t1 = Math.floor(along * 0.82);
  const step = (t1 - t0) / slices;
  for (let k = 0; k < slices; k++) {
    const a0 = Math.floor(t0 + k * step);
    const a1 = Math.floor(t0 + (k + 1) * step);
    const prof = new Float32Array(band);
    for (let q = 0; q < band; q++) {
      const pos = outer ? q + 1 : across - 2 - q;
      let sum = 0;
      for (let t = a0; t < a1; t++) sum += vertical ? G[t * W + pos] : G[pos * W + t];
      prof[q] = sum / Math.max(1, a1 - a0);
    }
    let mx = 0;
    for (let q = 0; q < band; q++) mx = Math.max(mx, prof[q]);
    if (mx < 18) { pts.push({ t: (a0 + a1) / 2, s: 0, w: 0 }); continue; }
    let q = 0;
    while (q < band && prof[q] < mx * 0.6) q++;
    // refine to local max
    while (q + 1 < band && prof[q + 1] > prof[q]) q++;
    const pos = outer ? q + 1 : across - 2 - q;
    pts.push({ t: (a0 + a1) / 2, s: pos, w: mx });
  }
  return fitLine(pts);
}

function intersect(v: Line, h: Line): Pt {
  // v: x = a1*y + b1 ; h: y = a2*x + b2
  const y = (h.a * v.b + h.b) / (1 - h.a * v.a || 1e-9);
  const x = v.a * y + v.b;
  return { x, y };
}

/** Compute guide rectangle (card-shaped) for a frame of size w×h. */
export function guideRect(w: number, h: number, fill = 0.78): Rect {
  let gw = w * fill;
  let gh = gw / CARD_RATIO;
  if (gh > h * 0.82) { gh = h * 0.82; gw = gh * CARD_RATIO; }
  return { x: (w - gw) / 2, y: (h - gh) / 2, w: gw, h: gh };
}

export function detectCard(img: ImageData, guide: Rect): Detection {
  const pad = 0.14;
  const crop: Rect = {
    x: Math.max(0, guide.x - guide.w * pad),
    y: Math.max(0, guide.y - guide.h * pad),
    w: 0, h: 0,
  };
  crop.w = Math.min(img.width - crop.x, guide.w * (1 + 2 * pad));
  crop.h = Math.min(img.height - crop.y, guide.h * (1 + 2 * pad));
  const scale = Math.min(1, 300 / crop.w);
  const { W, H, gx, gy } = gradMax(img, crop, scale);
  const L = sideEdge(gx, W, H, 'left');
  const R = sideEdge(gx, W, H, 'right');
  const T = sideEdge(gy, W, H, 'top');
  const B = sideEdge(gy, W, H, 'bottom');
  const fallback: Detection = { quad: rectQuad(guide), confidence: 0, found: false };
  if (!L || !R || !T || !B) return fallback;

  const toImg = (p: Pt): Pt => ({ x: crop.x + p.x / scale, y: crop.y + p.y / scale });
  const quad: Quad = {
    tl: toImg(intersect(L, T)),
    tr: toImg(intersect(R, T)),
    br: toImg(intersect(R, B)),
    bl: toImg(intersect(L, B)),
  };
  const aspect = quadAspect(quad);
  const areaRatio = quadArea(quad) / (guide.w * guide.h);
  const aspectOk = Math.abs(aspect - CARD_RATIO) / CARD_RATIO;
  const inl = (L.inliers + R.inliers + T.inliers + B.inliers) / 4;
  const str = Math.min(1, Math.min(L.strength, R.strength, T.strength, B.strength) / 120);
  let confidence = inl * 0.5 + str * 0.5;
  if (aspectOk > 0.16) confidence *= 0.3;
  if (areaRatio < 0.45 || areaRatio > 1.45) confidence *= 0.3;
  if (!quadSane(quad)) confidence *= 0.3;
  if (confidence < 0.45) return { ...fallback, confidence };
  return { quad: expandIfInnerFrame(img, quad), confidence, found: true };
}

/** Physical black border ≈ 4.6% of card width / 3.3% of height. */
const BX = 0.046, BY = 0.033;

function lumAt(img: ImageData, p: Pt) {
  const x = Math.min(img.width - 1, Math.max(0, Math.round(p.x)));
  const y = Math.min(img.height - 1, Math.max(0, Math.round(p.y)));
  const i = (y * img.width + x) * 4;
  return 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
}

/**
 * On a dark table the black card border blends into the background and the
 * strongest edge is the coloured frame *inside* the border. Detect that case
 * (dark band outside the edge, brighter frame just inside it) and grow the quad
 * by the standard border width so the geometry matches a full card.
 */
export function expandIfInnerFrame(img: ImageData, q: Quad): Quad {
  const H = homography([q.tl, q.tr, q.br, q.bl], [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]);
  const band = (u0: number, u1: number, v0: number, v1: number) => {
    let s = 0, n = 0;
    for (let a = 0; a < 6; a++)
      for (let b = 0; b < 6; b++) {
        s += lumAt(img, applyH(H, u0 + ((u1 - u0) * (a + 0.5)) / 6, v0 + ((v1 - v0) * (b + 0.5)) / 6));
        n++;
      }
    return s / n;
  };
  const ox = BX * 0.8, oy = BY * 0.8, ix = 0.035, iy = 0.025;
  const sides = [
    { out: band(-ox, -0.008, 0.15, 0.85), inn: band(0.008, ix, 0.15, 0.85) },
    { out: band(1.008, 1 + ox, 0.15, 0.85), inn: band(1 - ix, 0.992, 0.15, 0.85) },
    { out: band(0.15, 0.85, -oy, -0.006), inn: band(0.15, 0.85, 0.006, iy) },
    { out: band(0.15, 0.85, 1.006, 1 + oy), inn: band(0.15, 0.85, 1 - iy, 0.994) },
  ];
  const votes = sides.filter((s) => s.out < 75 && s.inn > s.out + 30).length;
  if (votes < 3) return q;
  const ex = BX / (1 - 2 * BX), ey = BY / (1 - 2 * BY);
  return {
    tl: applyH(H, -ex, -ey),
    tr: applyH(H, 1 + ex, -ey),
    br: applyH(H, 1 + ex, 1 + ey),
    bl: applyH(H, -ex, 1 + ey),
  };
}

/** Reject non-card shapes: corners must be roughly square, opposite sides similar. */
export function quadSane(q: Quad): boolean {
  const P = [q.tl, q.tr, q.br, q.bl];
  for (let i = 0; i < 4; i++) {
    const a = P[(i + 3) % 4], b = P[i], c = P[(i + 1) % 4];
    const v1 = { x: a.x - b.x, y: a.y - b.y }, v2 = { x: c.x - b.x, y: c.y - b.y };
    const cos = (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) || 1);
    if (Math.abs(cos) > 0.34) return false; // > ~20° off square
  }
  const d = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
  const r1 = d(q.tl, q.tr) / Math.max(1, d(q.bl, q.br));
  const r2 = d(q.tl, q.bl) / Math.max(1, d(q.tr, q.br));
  return r1 > 0.75 && r1 < 1.33 && r2 > 0.75 && r2 < 1.33;
}
