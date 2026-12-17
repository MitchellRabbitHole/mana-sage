/**
 * ScanSession — the decision layer of the scanner.
 *
 * Each camera frame goes through:
 *   detect → rectify (perspective warp) → quality check → visual signature
 *   (+ 180° rotated) → rank against candidates → (async) OCR of name bar.
 * Evidence from several frames is fused before a card is accepted ("locked"),
 * so a single bad frame (glare flash, motion blur) can never produce a wrong card.
 * After a lock, the session waits for the card to leave the frame (or change),
 * which prevents double counting while still allowing duplicate basics.
 */
import { detectCard, guideRect, type Detection } from './detect';
import { warp, type Quad, type Rect } from './geometry';
import { computeSignature, similarity, SIG_H, SIG_W } from './signature';
import { measure, hintFor, type Hint, type Quality } from './quality';
import { rank, type Ranked } from './references';
import { readName, ocrBusy } from './ocr';
import { bestMatches, buildIndex, type NameIndex } from './fuzzy';
import type { Signature } from '../types';

const NAME_Y = [0.038, 0.026, 0.05];

export interface Lock {
  name: string;
  confidence: number; // 0..1
  method: 'visual' | 'ocr' | 'visual+ocr' | 'manual';
  alternatives: string[];
  sig: Signature;
  thumb: string; // dataURL of rectified card
}

export interface FrameResult {
  detection: Detection;
  guide: Rect;
  quality: Quality;
  hint: Hint;
  top: Ranked[];
  ocrText?: string;
  progress: number; // 0..1 evidence toward lock, for UI ring
  lock?: Lock;
  waitingForRemoval: boolean;
}

interface FrameEv { visual: Ranked[]; ocr?: { name: string; score: number } }

export interface SessionOptions {
  /** Names the card must be one of (e.g. remaining library). Empty = open set. */
  candidates: string[];
  /** Full name catalog for open-set OCR. */
  catalog: string[];
  useOcr: boolean;
  /** Names to compare visually when `candidates` is empty (open-set mode). */
  visualCandidates?: string[];
  /** Minimum visual score for a vote (higher in open-set mode). */
  visualThreshold?: number;
}

export class ScanSession {
  private cand: string[];
  private candIdx: NameIndex;
  private catIdx: NameIndex | null = null;
  private history: FrameEv[] = [];
  private lastLock: { name: string; sig: Signature; at: number } | null = null;
  private absentFrames = 0;
  private frameNo = 0;
  private lastOcrText = '';
  private canvas = document.createElement('canvas');

  constructor(private opts: SessionOptions) {
    this.cand = opts.candidates;
    this.candIdx = buildIndex(this.cand);
  }

  setCandidates(c: string[]) {
    this.cand = c;
    this.candIdx = buildIndex(c);
  }

  private catalogIndex() {
    if (!this.catIdx && this.opts.catalog.length) this.catIdx = buildIndex(this.opts.catalog);
    return this.catIdx;
  }

  reset() {
    this.history = [];
    this.lastLock = null;
  }

  /** Force-release the "remove card" wait (e.g. user taps "scan same again"). */
  release() {
    this.lastLock = null;
    this.history = [];
  }

  private get visCand() {
    return this.cand.length ? this.cand : this.opts.visualCandidates ?? [];
  }

  /**
   * @param frame  camera image (usually a region of interest around the guide)
   * @param guide  where the on-screen guide sits in `frame` coordinates
   * @param getHiRes  lazily grabs the same region at higher resolution (for OCR)
   */
  process(frame: ImageData, guide: Rect | null, torchAvail: boolean, torchOn: boolean, getHiRes?: () => ImageData | null): FrameResult {
    this.frameNo++;
    guide ??= guideRect(frame.width, frame.height);
    const detection = detectCard(frame, guide);
    const card = warp(frame, detection.quad, SIG_W, SIG_H);
    const quality = measure(card);
    const hint = hintFor(quality, detection.found, torchAvail, torchOn);
    const base: FrameResult = { detection, guide, quality, hint, top: [], progress: 0, waitingForRemoval: false };

    const tooBad = quality.brightness < 30 || quality.motion > 35 || quality.contrast < 12;
    // Is there a card at all? (strong border OR enough texture inside the guide)
    const present = detection.found || (quality.contrast > 28 && quality.sharpness > 60);

    if (this.lastLock) {
      // waiting for the user to remove / swap the card
      if (!present) this.absentFrames++;
      else {
        const sig = computeSignature(card);
        if (similarity(sig, this.lastLock.sig) < 0.45) this.absentFrames += 2;
        else this.absentFrames = 0;
      }
      if (this.absentFrames >= 2) {
        this.lastLock = null;
        this.absentFrames = 0;
        this.history = [];
      } else {
        return { ...base, hint: { level: 'ok', code: 'next', text: 'Got it! Next card…' }, waitingForRemoval: true };
      }
    }

    if (tooBad || !present) {
      this.history.push({ visual: [] });
      if (this.history.length > 8) this.history.shift();
      return base;
    }

    const sig = computeSignature(card);
    const sigR = computeSignature(warp(frame, detection.quad, SIG_W, SIG_H, undefined, true));
    const a = rank(sig, this.visCand);
    const b = rank(sigR, this.visCand);
    // merge upright and upside-down rankings (take the best per name)
    const merged = new Map<string, number>();
    for (const r of [...a, ...b]) merged.set(r.name, Math.max(merged.get(r.name) ?? -1, r.score));
    const top = [...merged.entries()].map(([name, score]) => ({ name, score })).sort((x, y) => y.score - x.score).slice(0, 5);
    const useSig = (b[0]?.score ?? -1) > (a[0]?.score ?? -1) + 0.1 ? sigR : sig;

    const ev: FrameEv = { visual: top };
    this.history.push(ev);
    if (this.history.length > 8) this.history.shift();

    // Kick off OCR asynchronously (results fused on later frames).
    const visualSure = top[0] && top[0].score > 0.8 && top[0].score - (top[1]?.score ?? 0) > 0.12;
    if (this.opts.useOcr && !ocrBusy() && !visualSure && this.frameNo % 2 === 0 && quality.sharpness > 50) {
      const src = getHiRes?.() ?? frame;
      const sx = src.width / frame.width;
      const q: Quad = {
        tl: { x: detection.quad.tl.x * sx, y: detection.quad.tl.y * sx },
        tr: { x: detection.quad.tr.x * sx, y: detection.quad.tr.y * sx },
        br: { x: detection.quad.br.x * sx, y: detection.quad.br.y * sx },
        bl: { x: detection.quad.bl.x * sx, y: detection.quad.bl.y * sx },
      };
      // Upside-down cards: if the artwork match already tells us the orientation, read that way;
      // otherwise alternate between upright and upside-down on successive OCR attempts.
      const visOrient = Math.abs((a[0]?.score ?? 0) - (b[0]?.score ?? 0)) > 0.08 && Math.max(a[0]?.score ?? 0, b[0]?.score ?? 0) > 0.5;
      const flip = visOrient ? useSig === sigR : ((this.frameNo >> 1) & 1) === 1;
      // redundancy: cycle through slightly different strip positions so small
      // localisation errors can't consistently cut the name in half
      const yOff = NAME_Y[(this.frameNo >> 1) % NAME_Y.length];
      const nameStrip = warp(src, q, 720, 80, { x: 0.06, y: yOff, w: 0.68, h: 0.06 }, flip);
      readName(nameStrip).then((r) => {
        if (!r || r.text.length < 3) return;
        this.lastOcrText = r.text;
        const idx = this.cand.length ? this.candIdx : this.catalogIndex();
        let m = idx ? bestMatches(r.text, idx, 3) : [];
        // card not in the candidate set? also try the global catalog
        if (this.cand.length && (!m[0] || m[0].score < 0.75)) {
          const ci = this.catalogIndex();
          if (ci) {
            const g = bestMatches(r.text, ci, 3);
            if (g[0] && g[0].score > (m[0]?.score ?? 0) + 0.1) m = g;
          }
        }
        if (m[0]) {
          const last = this.history[this.history.length - 1];
          if (last) last.ocr = m[0];
        }
      });
    }

    // ── evidence fusion ──
    const votes = new Map<string, number>();
    const recent = this.history.slice(-6);
    for (const f of recent) {
      const v = f.visual;
      if (v[0] && v[0].score > (this.opts.visualThreshold ?? 0.55)) {
        const margin = v[0].score - (v[1]?.score ?? 0);
        if (margin > 0.04) votes.set(v[0].name, (votes.get(v[0].name) ?? 0) + v[0].score * Math.min(1, margin * 8));
      }
      if (f.ocr && f.ocr.score >= 0.72) {
        const boost = f.ocr.score >= 0.9 ? 1.6 : 1.0;
        votes.set(f.ocr.name, (votes.get(f.ocr.name) ?? 0) + boost * f.ocr.score);
        if (v[0]?.name === f.ocr.name) votes.set(f.ocr.name, (votes.get(f.ocr.name) ?? 0) + 0.8);
      }
    }
    const ranked = [...votes.entries()].sort((x, y) => y[1] - x[1]);
    const [winner, wScore] = ranked[0] ?? ['', 0];
    const runner = ranked[1]?.[1] ?? 0;
    const NEED = 2.4;
    const progress = Math.min(1, wScore / NEED);
    const decisive = wScore >= NEED && wScore > runner * 2;

    if (decisive) {
      const usedOcr = recent.some((f) => f.ocr?.name === winner);
      const usedVis = recent.some((f) => f.visual[0]?.name === winner);
      const alternatives = [...new Set([...top.map((t) => t.name), ...ranked.map((r) => r[0])])].filter((n) => n !== winner).slice(0, 4);
      const lock: Lock = {
        name: winner,
        confidence: Math.min(0.99, wScore / (wScore + runner + 0.6)),
        method: usedOcr && usedVis ? 'visual+ocr' : usedOcr ? 'ocr' : 'visual',
        alternatives,
        sig: useSig,
        thumb: this.thumb(useSig === sigR ? warp(frame, detection.quad, SIG_W, SIG_H, undefined, true) : card),
      };
      this.lastLock = { name: winner, sig: useSig, at: Date.now() };
      this.absentFrames = 0;
      this.history = [];
      return { ...base, top, progress: 1, lock, ocrText: this.lastOcrText };
    }
    return { ...base, top, progress, ocrText: this.lastOcrText };
  }

  /** Manual shutter: process one frame and return the best guess immediately. */
  snapshot(frame: ImageData, guide?: Rect): { sig: Signature; top: Ranked[]; thumb: string; strip: ImageData; stripFlipped: ImageData } {
    guide ??= guideRect(frame.width, frame.height);
    const d = detectCard(frame, guide);
    const card = warp(frame, d.quad, SIG_W, SIG_H);
    const cardR = warp(frame, d.quad, SIG_W, SIG_H, undefined, true);
    const sig = computeSignature(card);
    const sigR = computeSignature(cardR);
    const a = rank(sig, this.visCand), b = rank(sigR, this.visCand);
    const flipped = (b[0]?.score ?? -1) > (a[0]?.score ?? -1) + 0.05;
    const merged = new Map<string, number>();
    for (const r of [...a, ...b]) merged.set(r.name, Math.max(merged.get(r.name) ?? -1, r.score));
    const top = [...merged.entries()].map(([name, score]) => ({ name, score })).sort((x, y) => y.score - x.score).slice(0, 5);
    const strip = warp(frame, d.quad, 720, 80, { x: 0.06, y: 0.038, w: 0.68, h: 0.06 }, flipped);
    const stripFlipped = warp(frame, d.quad, 720, 80, { x: 0.06, y: 0.038, w: 0.68, h: 0.06 }, !flipped);
    return { sig: flipped ? sigR : sig, top, thumb: this.thumb(flipped ? cardR : card), strip, stripFlipped };
  }

  matchOcr(text: string, k = 5) {
    const res: { name: string; score: number }[] = [];
    if (this.cand.length) res.push(...bestMatches(text, this.candIdx, k));
    const ci = this.catalogIndex();
    if (ci) res.push(...bestMatches(text, ci, k));
    const best = new Map<string, number>();
    for (const r of res) best.set(r.name, Math.max(best.get(r.name) ?? 0, r.score));
    return [...best.entries()].map(([name, score]) => ({ name, score })).sort((a, b) => b.score - a.score).slice(0, k);
  }

  private thumb(img: ImageData): string {
    this.canvas.width = img.width;
    this.canvas.height = img.height;
    this.canvas.getContext('2d')!.putImageData(img, 0, 0);
    return this.canvas.toDataURL('image/jpeg', 0.7);
  }
}
