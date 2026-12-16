/** Frame quality checks that drive the live coaching hints in the scanner. */
export interface Quality {
  brightness: number; // 0..255 mean luminance (raw)
  contrast: number; // std of luminance
  sharpness: number; // variance of Laplacian
  glare: number; // fraction of clipped pixels
  motion: number; // mean abs diff vs previous thumbnail
}

let prevThumb: Float32Array | null = null;

export function measure(img: ImageData): Quality {
  const { width: w, height: h, data: d } = img;
  const g = new Float32Array(w * h);
  let s = 0, s2 = 0, clip = 0;
  for (let p = 0; p < w * h; p++) {
    const i = p * 4;
    const v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    g[p] = v; s += v; s2 += v * v;
    if (Math.min(d[i], d[i + 1], d[i + 2]) >= 245) clip++;
  }
  const n = w * h;
  const mean = s / n;
  const contrast = Math.sqrt(Math.max(0, s2 / n - mean * mean));
  let ls = 0, ls2 = 0, lc = 0;
  for (let y = 1; y < h - 1; y += 2)
    for (let x = 1; x < w - 1; x += 2) {
      const o = y * w + x;
      const lap = g[o - 1] + g[o + 1] + g[o - w] + g[o + w] - 4 * g[o];
      ls += lap; ls2 += lap * lap; lc++;
    }
  const sharpness = ls2 / lc - (ls / lc) ** 2;
  // motion via 16x16 thumbnail
  const T = 16;
  const th = new Float32Array(T * T);
  for (let y = 0; y < T; y++)
    for (let x = 0; x < T; x++) th[y * T + x] = g[Math.floor(((y + 0.5) * h) / T) * w + Math.floor(((x + 0.5) * w) / T)];
  let motion = 0;
  if (prevThumb) {
    for (let i = 0; i < th.length; i++) motion += Math.abs(th[i] - prevThumb[i]);
    motion /= th.length;
  }
  prevThumb = th;
  return { brightness: mean, contrast, sharpness, glare: clip / n, motion };
}

export type Hint = { level: 'ok' | 'warn' | 'bad'; text: string; code: string };

export function hintFor(q: Quality, cardFound: boolean, torchAvailable: boolean, torchOn: boolean): Hint {
  if (q.brightness < 45) return { level: 'bad', code: 'dark', text: torchAvailable && !torchOn ? 'Too dark — tap the flashlight' : 'Too dark — find more light' };
  if (q.glare > 0.06) return { level: 'warn', code: 'glare', text: 'Glare on card — tilt it slightly away from the light' };
  if (q.motion > 22) return { level: 'warn', code: 'motion', text: 'Hold steady…' };
  if (q.sharpness < 40) return { level: 'warn', code: 'blur', text: 'Blurry — move a little further away to focus' };
  if (!cardFound) return { level: 'warn', code: 'nocard', text: 'Fit the card inside the frame' };
  if (q.brightness < 70) return { level: 'warn', code: 'dim', text: 'Low light — scanning anyway' };
  return { level: 'ok', code: 'ok', text: 'Scanning…' };
}
