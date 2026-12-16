/**
 * Offline OCR of the card name bar using Tesseract (WASM, bundled in /ocr).
 * No network or cloud AI: the engine and English model are precached by the
 * service worker.
 */
import { createWorker, PSM, type Worker } from 'tesseract.js';

let workerP: Promise<Worker> | null = null;
let busy = false;

function base(): string {
  return new URL('ocr/', document.baseURI).href;
}

export function initOcr(): Promise<Worker> {
  if (!workerP) {
    workerP = (async () => {
      const w = await createWorker('eng', 1, {
        workerPath: base() + 'worker.min.js',
        corePath: base(),
        langPath: base().replace(/\/$/, ''),
        gzip: true,
        workerBlobURL: false,
      });
      await w.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz ,'-",
        preserve_interword_spaces: '1',
      });
      return w;
    })();
    workerP.catch(() => (workerP = null));
  }
  return workerP;
}

export function ocrBusy() {
  return busy;
}

/** Make dark-on-light, contrast-stretched, padded grayscale for Tesseract. */
export function preprocessForOcr(img: ImageData): HTMLCanvasElement {
  const { width: w, height: h, data: d } = img;
  const g = new Float32Array(w * h);
  const hist = new Uint32Array(256);
  for (let p = 0; p < w * h; p++) {
    const v = Math.round(0.299 * d[p * 4] + 0.587 * d[p * 4 + 1] + 0.114 * d[p * 4 + 2]);
    g[p] = v; hist[v]++;
  }
  // Otsu threshold
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = w * h - wB;
    if (!wF) break;
    sB += t * hist[t];
    const mB = sB / wB, mF = (sum - sB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = t; }
  }
  let dark = 0;
  for (let p = 0; p < w * h; p++) if (g[p] < thr) dark++;
  const invert = dark > (w * h) / 2; // text is the minority class
  // percentile stretch
  let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > w * h * 0.03) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > w * h * 0.03) { hi = i; break; } }
  const pad = 16;
  const c = document.createElement('canvas');
  c.width = w + pad * 2;
  c.height = h + pad * 2;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  const out = ctx.createImageData(w, h);
  for (let p = 0; p < w * h; p++) {
    let v = ((g[p] - lo) * 255) / Math.max(1, hi - lo);
    v = Math.min(255, Math.max(0, v));
    if (invert) v = 255 - v;
    out.data[p * 4] = out.data[p * 4 + 1] = out.data[p * 4 + 2] = v;
    out.data[p * 4 + 3] = 255;
  }
  ctx.putImageData(out, pad, pad);
  return c;
}

export async function readName(img: ImageData): Promise<{ text: string; confidence: number } | null> {
  if (busy) return null;
  busy = true;
  try {
    const w = await initOcr();
    const canvas = preprocessForOcr(img);
    const { data } = await w.recognize(canvas);
    const text = data.text.replace(/\n/g, ' ').trim();
    return { text, confidence: data.confidence / 100 };
  } catch (e) {
    console.warn('OCR failed', e);
    return null;
  } finally {
    busy = false;
  }
}
