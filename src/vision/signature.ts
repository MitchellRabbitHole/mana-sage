/**
 * Lighting-invariant visual signature of a rectified card image.
 *
 * Redundancies for bad conditions:
 *  • Auto-levels per channel (2nd–98th percentile stretch) → dim rooms, warm bulbs.
 *  • Gray-world white balance on chroma → colour casts.
 *  • Glare mask: clipped / near-white low-saturation pixels are excluded per cell,
 *    so a specular hotspot on a foil or sleeve only removes part of the evidence
 *    instead of corrupting it.
 *  • Z-scored luminance (mean 0, std 1) → exposure invariance.
 *  • Gradient channels → robust to smooth lighting gradients / vignetting.
 *  • Whole-card grid in addition to the art box → works for borderless,
 *    showcase and full-art frames whose art box is in a different place.
 */
import type { SerializedSignature, Signature } from '../types';

export const SIG_W = 250;
export const SIG_H = 350;

const ART = { x0: 0.075, x1: 0.925, y0: 0.11, y1: 0.555 };
const AGW = 24, AGH = 16; // art grid
const CGW = 8, CGH = 6; // chroma grid
const FGW = 12, FGH = 17; // full-card grid

export interface Prepared {
  L: Float32Array; A: Float32Array; B: Float32Array; glare: Uint8Array; w: number; h: number;
}

/** Normalise colour/exposure and compute Lab-ish channels + glare mask. */
export function prepare(img: ImageData): Prepared {
  const { width: w, height: h, data: d } = img;
  const n = w * h;
  // percentiles per channel via histograms (ignoring a 4% margin = card border)
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  const mx = Math.floor(w * 0.04), my = Math.floor(h * 0.04);
  let cnt = 0;
  for (let y = my; y < h - my; y += 2)
    for (let x = mx; x < w - mx; x += 2) {
      const i = (y * w + x) * 4;
      hist[0][d[i]]++; hist[1][d[i + 1]]++; hist[2][d[i + 2]]++; cnt++;
    }
  const pct = (hst: Uint32Array, p: number) => {
    let acc = 0; const target = cnt * p;
    for (let v = 0; v < 256; v++) { acc += hst[v]; if (acc >= target) return v; }
    return 255;
  };
  const lo = hist.map((hst) => pct(hst, 0.02));
  const hi = hist.map((hst) => Math.max(pct(hst, 0.98), 1));
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  const glare = new Uint8Array(n);
  const hiMax = 0.93 * Math.max(...hi);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const r0 = d[i], g0 = d[i + 1], b0 = d[i + 2];
    const mxc = Math.max(r0, g0, b0), mnc = Math.min(r0, g0, b0);
    // specular: clipped, or very bright and nearly colourless relative to the scene max
    if (mnc >= 245 || (mxc > hiMax && mxc - mnc < 18 && mnc > 200)) glare[p] = 1;
    const r = Math.min(255, Math.max(0, ((r0 - lo[0]) * 255) / Math.max(16, hi[0] - lo[0])));
    const g = Math.min(255, Math.max(0, ((g0 - lo[1]) * 255) / Math.max(16, hi[1] - lo[1])));
    const b = Math.min(255, Math.max(0, ((b0 - lo[2]) * 255) / Math.max(16, hi[2] - lo[2])));
    L[p] = 0.299 * r + 0.587 * g + 0.114 * b;
    A[p] = r - g; // red-green opponent
    B[p] = (r + g) / 2 - b; // yellow-blue opponent
  }
  return { L, A, B, glare, w, h };
}

function grid(P: Prepared, ch: Float32Array, x0: number, x1: number, y0: number, y1: number, gw: number, gh: number, maskOut?: Uint8Array) {
  const out = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      const sx = Math.floor((x0 + ((x1 - x0) * gx) / gw) * P.w);
      const ex = Math.floor((x0 + ((x1 - x0) * (gx + 1)) / gw) * P.w);
      const sy = Math.floor((y0 + ((y1 - y0) * gy) / gh) * P.h);
      const ey = Math.floor((y0 + ((y1 - y0) * (gy + 1)) / gh) * P.h);
      let s = 0, c = 0, gl = 0, tot = 0;
      for (let y = sy; y < ey; y++)
        for (let x = sx; x < ex; x++) {
          const p = y * P.w + x;
          tot++;
          if (P.glare[p]) { gl++; continue; }
          s += ch[p]; c++;
        }
      out[gy * gw + gx] = c ? s / c : 0;
      if (maskOut) maskOut[gy * gw + gx] = tot && gl / tot < 0.35 ? 1 : 0;
    }
  return out;
}

function zscore(v: Float32Array, mask?: Uint8Array) {
  let s = 0, c = 0;
  for (let i = 0; i < v.length; i++) if (!mask || mask[i]) { s += v[i]; c++; }
  const m = c ? s / c : 0;
  let q = 0;
  for (let i = 0; i < v.length; i++) if (!mask || mask[i]) q += (v[i] - m) ** 2;
  const sd = Math.sqrt(q / Math.max(1, c)) || 1;
  for (let i = 0; i < v.length; i++) v[i] = (v[i] - m) / sd;
  return v;
}

export function computeSignature(img: ImageData, reference = false): Signature {
  const P = prepare(img);
  if (reference) P.glare.fill(0);
  const mask = new Uint8Array(AGW * AGH);
  const art = zscore(grid(P, P.L, ART.x0, ART.x1, ART.y0, ART.y1, AGW, AGH, mask), mask);
  const artGx = new Float32Array(AGW * AGH);
  const artGy = new Float32Array(AGW * AGH);
  for (let y = 0; y < AGH; y++)
    for (let x = 0; x < AGW; x++) {
      const i = y * AGW + x;
      artGx[i] = x + 1 < AGW ? art[i + 1] - art[i] : 0;
      artGy[i] = y + 1 < AGH ? art[i + AGW] - art[i] : 0;
    }
  // gray-world: subtract whole-card mean chroma
  let ma = 0, mb = 0;
  for (let p = 0; p < P.A.length; p++) { ma += P.A[p]; mb += P.B[p]; }
  ma /= P.A.length; mb /= P.B.length;
  const ca = grid(P, P.A, ART.x0, ART.x1, ART.y0, ART.y1, CGW, CGH);
  const cb = grid(P, P.B, ART.x0, ART.x1, ART.y0, ART.y1, CGW, CGH);
  const chroma = new Float32Array(CGW * CGH * 2);
  for (let i = 0; i < CGW * CGH; i++) { chroma[2 * i] = ca[i] - ma; chroma[2 * i + 1] = cb[i] - mb; }
  const fmask = new Uint8Array(FGW * FGH);
  const full = zscore(grid(P, P.L, 0.03, 0.97, 0.03, 0.97, FGW, FGH, fmask), fmask);
  return { art, artGx, artGy, chroma, full, mask };
}

function pearson(a: Float32Array, b: Float32Array, m1?: Uint8Array, m2?: Uint8Array, stride = 1) {
  let sa = 0, sb = 0, c = 0;
  for (let i = 0; i < a.length; i++) {
    const k = Math.floor(i / stride);
    if ((m1 && !m1[k]) || (m2 && !m2[k])) continue;
    sa += a[i]; sb += b[i]; c++;
  }
  if (c < a.length * 0.3) return 0; // too much glare: no evidence
  const ma = sa / c, mb = sb / c;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    const k = Math.floor(i / stride);
    if ((m1 && !m1[k]) || (m2 && !m2[k])) continue;
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return num / (Math.sqrt(da * db) || 1);
}

/** Similarity in roughly [-1, 1]; ≥0.75 is a strong match, ≤0.4 unrelated. */
export function similarity(q: Signature, r: Signature): number {
  const art = pearson(q.art, r.art, q.mask, r.mask);
  const grad = (pearson(q.artGx, r.artGx, q.mask, r.mask) + pearson(q.artGy, r.artGy, q.mask, r.mask)) / 2;
  const full = pearson(q.full, r.full);
  let cd = 0;
  for (let i = 0; i < q.chroma.length; i += 2) cd += Math.hypot(q.chroma[i] - r.chroma[i], q.chroma[i + 1] - r.chroma[i + 1]);
  cd /= q.chroma.length / 2;
  const chroma = Math.exp(-cd / 28) * 2 - 1; // map to [-1,1]
  return 0.42 * art + 0.18 * grad + 0.15 * chroma + 0.25 * full;
}

export function serialize(s: Signature): SerializedSignature {
  return {
    art: Array.from(s.art), artGx: Array.from(s.artGx), artGy: Array.from(s.artGy),
    chroma: Array.from(s.chroma), full: Array.from(s.full), mask: Array.from(s.mask),
  };
}
export function deserialize(s: SerializedSignature): Signature {
  return {
    art: Float32Array.from(s.art), artGx: Float32Array.from(s.artGx), artGy: Float32Array.from(s.artGy),
    chroma: Float32Array.from(s.chroma), full: Float32Array.from(s.full), mask: Uint8Array.from(s.mask),
  };
}
