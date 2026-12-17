/**
 * Identify every card in a board photo.
 *   findCards → for each card (and each alternative reading of it):
 *   rectify both ways up → visual fingerprint vs. candidate cards →
 *   if not sure: read the name bar (OCR) and fuzzy-match the name catalog.
 */
import { findCards } from './board';
import { cardBackScore } from './cardback';
import { expandIfInnerFrame } from './detect';
import { warp, type Quad } from './geometry';
import { computeSignature, SIG_H, SIG_W } from './signature';
import { rank } from './references';
import { readName } from './ocr';
import { bestMatches, buildIndex, type NameIndex } from './fuzzy';

export interface Sighting {
  id: number;
  quad: Quad;
  landscape: boolean;
  /** true when the card's top points the "other" way (rotated 180° from the quad order) */
  flipped: boolean;
  name?: string;
  confidence: number;
  method: 'visual' | 'ocr' | 'none';
  alternatives: string[];
  ocrText?: string;
  thumb: string;
  /** the back of a card: a library, or a face-down card — never a battlefield change */
  back?: boolean;
}

export interface AnalyzeOptions {
  candidates: string[];
  catalog: string[];
  useOcr: boolean;
  /** minimum visual similarity to accept a match (raise it for small, open candidate sets) */
  visualMin?: number;
  onProgress?: (label: string, done: number, total: number) => void;
}

const VIS_MIN = 0.6;
const VIS_MARGIN = 0.05;
const NAME_Y = [0.038, 0.05, 0.026];

const tick = () => new Promise((r) => setTimeout(r, 0));

export async function analyzePhoto(img: ImageData, o: AnalyzeOptions): Promise<Sighting[]> {
  o.onProgress?.('Finding cards', 0, 1);
  await tick();
  const found = findCards(img);
  const candIdx: NameIndex | null = o.candidates.length ? buildIndex(o.candidates) : null;
  let catIdx: NameIndex | null = null;
  const out: Sighting[] = [];
  for (let i = 0; i < found.length; i++) {
    o.onProgress?.('Identifying cards', i, found.length);
    await tick();
    const f = found[i];
    if (cardBackScore(img, f.quad) >= 0.55) {
      out.push({ id: i, quad: f.quad, landscape: f.landscape, flipped: false, confidence: 0, method: 'none', alternatives: [], thumb: thumbOf(warp(img, f.quad, 146, 204)), back: true });
      continue;
    }
    // choose the reading (whole card vs. extended) and orientation that best matches a known card
    let best = { quad: f.quad, landscape: f.landscape, flipped: false, top: [] as { name: string; score: number }[] };
    let bestScore = -2;
    for (const reading of [f, ...f.alts]) {
      const q = expandIfInnerFrame(img, reading.quad);
      for (const flip of [false, true]) {
        const sig = computeSignature(warp(img, q, SIG_W, SIG_H, undefined, flip));
        const top = rank(sig, o.candidates).slice(0, 4);
        const s = (top[0]?.score ?? -1) - (reading === f ? 0 : 0.05);
        if (s > bestScore) { bestScore = s; best = { quad: q, landscape: reading.landscape, flipped: flip, top }; }
      }
    }
    const t0 = best.top[0], t1 = best.top[1];
    let name: string | undefined, confidence = 0, method: Sighting['method'] = 'none', ocrText: string | undefined;
    if (t0 && t0.score >= (o.visualMin ?? VIS_MIN) && t0.score - (t1?.score ?? 0) >= VIS_MARGIN) {
      name = t0.name;
      confidence = Math.min(0.99, 0.5 + (t0.score - 0.5) + (t0.score - (t1?.score ?? 0)));
      method = 'visual';
    }
    if ((!name || confidence < 0.75) && o.useOcr) {
      o.onProgress?.('Reading card names', i, found.length);
      // try the visually preferred way up first, then the other
      outer: for (const flip of [best.flipped, !best.flipped]) {
        for (const y of NAME_Y) {
          const strip = warp(img, best.quad, 720, 80, { x: 0.06, y, w: 0.68, h: 0.06 }, flip);
          const r = await readName(strip);
          if (!r || r.text.replace(/[^a-z]/gi, '').length < 3) continue;
          ocrText = r.text;
          let m = candIdx ? bestMatches(r.text, candIdx, 2) : [];
          if (!m[0] || m[0].score < 0.75) {
            catIdx ??= o.catalog.length ? buildIndex(o.catalog) : null;
            const g = catIdx ? bestMatches(r.text, catIdx, 2) : [];
            if (g[0] && g[0].score > (m[0]?.score ?? 0)) m = g;
          }
          if (m[0] && m[0].score >= 0.8) {
            if (name && name !== m[0].name && confidence >= 0.6) break outer; // disagreement: keep the visual answer
            name = m[0].name;
            confidence = Math.max(confidence, m[0].score * 0.95);
            method = method === 'visual' ? 'visual' : 'ocr';
            best.flipped = flip;
            break outer;
          }
        }
      }
    }
    out.push({
      id: i,
      quad: best.quad,
      landscape: best.landscape,
      flipped: best.flipped,
      name,
      confidence,
      method,
      alternatives: best.top.map((t) => t.name).filter((n) => n !== name).slice(0, 3),
      ocrText,
      thumb: thumbOf(warp(img, best.quad, 146, 204, undefined, best.flipped)),
    });
  }
  o.onProgress?.('Done', found.length, found.length);
  return out;
}

let cv: HTMLCanvasElement | null = null;
function thumbOf(img: ImageData): string {
  cv ??= document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  cv.getContext('2d')!.putImageData(img, 0, 0);
  return cv.toDataURL('image/jpeg', 0.75);
}
