/**
 * Is this the back of a Magic card (a library or a face-down card)? The back is a big
 * brown/orange oval in the middle of a dark brown frame — unlike any card face.
 * Returns the share of the central oval that has that colour (≈ 0.8+ for a back).
 */
import { warp, type Quad } from './geometry';

export function cardBackScore(img: ImageData, quad: Quad): number {
  const W = 48, H = 66;
  const d = warp(img, quad, W, H).data;
  let n = 0, brown = 0, sl = 0, sl2 = 0, nb = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x + 0.5) / W - 0.5, v = (y + 0.5) / H - 0.5;
    if ((u / 0.3) ** 2 + (v / 0.3) ** 2 > 1) continue; // the oval's middle
    const i = (y * W + x) * 4;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    n++;
    if (mx < 50 || mx - mn < 0.25 * mx) continue;
    let h = 0;
    if (mx === r) h = ((g - b) / (mx - mn)) * 60; else if (mx === g) h = (2 + (b - r) / (mx - mn)) * 60; else h = (4 + (r - g) / (mx - mn)) * 60;
    if (h < 0) h += 360;
    if (h >= 8 && h <= 42) { brown++; const L = (r + g + b) / 3; sl += L; sl2 += L * L; nb++; }
  }
  if (!n || !nb) return 0;
  // the oval is one smooth colour: card art of the same hue is full of detail
  const sd = Math.sqrt(Math.max(0, sl2 / nb - (sl / nb) ** 2));
  (globalThis as any).__backDbg?.({ brown: brown / n, sd });
  return (brown / n) * (sd < 22 ? 1 : sd < 34 ? 0.7 : 0.4);
}
