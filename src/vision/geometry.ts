export interface Pt { x: number; y: number }
export interface Quad { tl: Pt; tr: Pt; br: Pt; bl: Pt }
export interface Rect { x: number; y: number; w: number; h: number }

/** Card aspect ratio (63mm × 88mm). */
export const CARD_RATIO = 63 / 88;

/** Solve the 3×3 homography H mapping (u,v) in unit square-ish dst coords to src quad. */
export function homography(src: Pt[], dst: Pt[]): number[] {
  // Solve A h = b for 8 unknowns (h33 = 1). Maps dst -> src.
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x: u, y: v } = dst[i];
    const { x, y } = src[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }
  const h = solve(A, b);
  return [...h, 1];
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-12));
}

export function applyH(H: number[], u: number, v: number): Pt {
  const w = H[6] * u + H[7] * v + H[8];
  return { x: (H[0] * u + H[1] * v + H[2]) / w, y: (H[3] * u + H[4] * v + H[5]) / w };
}

/**
 * Perspective-warp the region of `src` described by `quad` (card corners) into a
 * flat W×H image. `sub` selects a normalised sub-rectangle of the card (0..1),
 * which lets us pull a high-resolution crop of just the name bar for OCR.
 */
export function warp(
  src: ImageData,
  quad: Quad,
  W: number,
  H: number,
  sub: Rect = { x: 0, y: 0, w: 1, h: 1 },
  rotate180 = false,
): ImageData {
  const Hm = homography([quad.tl, quad.tr, quad.br, quad.bl], [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ]);
  const out = new ImageData(W, H);
  const o = out.data;
  const s = src.data;
  const sw = src.width;
  const sh = src.height;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      let u = sub.x + ((i + 0.5) / W) * sub.w;
      let v = sub.y + ((j + 0.5) / H) * sub.h;
      if (rotate180) {
        u = 1 - u;
        v = 1 - v;
      }
      const p = applyH(Hm, u, v);
      const x = Math.min(sw - 1.001, Math.max(0, p.x));
      const y = Math.min(sh - 1.001, Math.max(0, p.y));
      const x0 = x | 0;
      const y0 = y | 0;
      const fx = x - x0;
      const fy = y - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;
      const k = (j * W + i) * 4;
      for (let c = 0; c < 3; c++) {
        o[k + c] =
          s[i00 + c] * (1 - fx) * (1 - fy) + s[i10 + c] * fx * (1 - fy) + s[i01 + c] * (1 - fx) * fy + s[i11 + c] * fx * fy;
      }
      o[k + 3] = 255;
    }
  }
  return out;
}

export function rectQuad(r: Rect): Quad {
  return {
    tl: { x: r.x, y: r.y },
    tr: { x: r.x + r.w, y: r.y },
    br: { x: r.x + r.w, y: r.y + r.h },
    bl: { x: r.x, y: r.y + r.h },
  };
}

export function quadArea(q: Quad): number {
  const p = [q.tl, q.tr, q.br, q.bl];
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    a += p[i].x * p[j].y - p[j].x * p[i].y;
  }
  return Math.abs(a) / 2;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

export function quadAspect(q: Quad): number {
  const w = (dist(q.tl, q.tr) + dist(q.bl, q.br)) / 2;
  const h = (dist(q.tl, q.bl) + dist(q.tr, q.br)) / 2;
  return w / Math.max(1, h);
}

export function lerpQuad(a: Quad, b: Quad, t: number): Quad {
  const l = (p: Pt, q: Pt) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  return { tl: l(a.tl, b.tl), tr: l(a.tr, b.tr), br: l(a.br, b.br), bl: l(a.bl, b.bl) };
}
