import { detectCard, guideRect } from '../src/vision/detect';
import { warp } from '../src/vision/geometry';
import { computeSignature, similarity, SIG_W, SIG_H } from '../src/vision/signature';
import { readName, initOcr } from '../src/vision/ocr';
import { bestMatches, buildIndex } from '../src/vision/fuzzy';
import { ScanSession } from '../src/vision/scanner';
import type { Signature } from '../src/types';

const out = document.getElementById('out')!;
const log = (s: string) => { out.textContent += '\n' + s; console.log(s); };
out.textContent = '';

import { rnd, pick, NAMES, makeCard, toImageData, photograph, SCEN } from './synth';

(async () => {
  const cards = NAMES.map((n) => ({ name: n, canvas: makeCard(n) }));
  const refs = new Map<string, Signature>();
  for (const c of cards) refs.set(c.name, computeSignature(toImageData(c.canvas), true));
  log(`Built ${refs.size} reference fingerprints`);
  const results: Record<string, any> = {};
  for (const [scen, mk] of Object.entries(SCEN)) {
    let ok = 0, found = 0, margins: number[] = [];
    const N = 60;
    for (let k = 0; k < N; k++) {
      const card = cards[k % cards.length];
      const img = photograph(card.canvas, mk());
      const g = guideRect(img.width, img.height);
      const det = detectCard(img, g);
      if (det.found) found++;
      const s1 = computeSignature(warp(img, det.quad, SIG_W, SIG_H));
      const s2 = computeSignature(warp(img, det.quad, SIG_W, SIG_H, undefined, true));
      const scores = [...refs.entries()].map(([n, r]) => ({ n, s: Math.max(similarity(s1, r), similarity(s2, r)) })).sort((a, b) => b.s - a.s);
      if (scores[0].n === card.name) ok++;
      margins.push(scores[0].s - scores[1].s);
    }
    margins.sort((a, b) => a - b);
    results[scen] = { top1: `${ok}/${N}`, borderFound: `${found}/${N}`, medianMargin: margins[N >> 1].toFixed(3) };
    log(`${scen.padEnd(22)} top-1 ${ok}/${N}  border found ${found}/${N}  median margin ${margins[N >> 1].toFixed(3)}`);
  }

  // multi-frame session: must lock the right card, never a wrong one
  let locks = 0, wrong = 0, frames = 0;
  const sess = new ScanSession({ candidates: NAMES, catalog: [], useOcr: false });
  // inject refs into the module cache via learn-less path: monkeypatch rank by setting refs through references module
  const refMod = await import('../src/vision/references');
  for (const [n, s] of refs) (refMod as any).__inject?.(n, s);
  for (let k = 0; k < 30; k++) {
    const card = cards[(k * 7) % cards.length];
    const scen = pick(Object.keys(SCEN));
    const cond = SCEN[scen]();
    let locked = '';
    const codes: string[] = [];
    for (let f = 0; f < 12 && !locked; f++) {
      frames++;
      // same hand-held card, small per-frame jitter
      const jit = { ...cond, rot: cond.rot + (rnd() - 0.5) * 1.5 };
      const r = sess.process(photograph(card.canvas, jit), null, false, false);
      if (r.lock) locked = r.lock.name;
      codes.push(r.hint.code + ':' + (r.top[0]?.name === card.name ? 'T' : 'F') + (r.top[0]?.score ?? 0).toFixed(2) + '/' + r.progress.toFixed(2));
    }
    if (!locked) log(`  no lock ${card.name} [${scen}] ${codes.join(' ')}`);
    if (locked) { locks++; if (locked !== card.name) { wrong++; log(`  WRONG lock ${locked} vs ${card.name} (${scen})`); } }
    // remove card: feed empty frames
    for (let f = 0; f < 3; f++) { const c = document.createElement('canvas'); c.width = 720; c.height = 1280; const x = c.getContext('2d')!; x.fillStyle = '#1c1d22'; x.fillRect(0, 0, 720, 1280); sess.process(x.getImageData(0, 0, 720, 1280), null, false, false); }
  }
  log(`Session: ${locks}/30 cards locked, ${wrong} wrong, avg ${(frames / 30).toFixed(1)} frames per card`);
  results.session = { locks, wrong };

  // OCR on name strips (real Tesseract, offline assets)
  try {
    await initOcr();
    const idx = buildIndex(NAMES);
    let ocrOk = 0; const M = 14;
    for (let k = 0; k < M; k++) {
      const card = cards[k * 3 % cards.length];
      const scen = ['ideal', 'dim_warm_light', 'rotated_perspective', 'upside_down', 'glare_and_dim'][k % 5];
      const img = photograph(card.canvas, SCEN[scen]());
      const det = detectCard(img, guideRect(img.width, img.height));
      let r = await readName(warp(img, det.quad, 720, 80, { x: 0.06, y: 0.038, w: 0.68, h: 0.06 }));
      let m = r ? bestMatches(r.text, idx, 1)[0] : undefined;
      if (!m || m.score < 0.7) { r = await readName(warp(img, det.quad, 720, 80, { x: 0.06, y: 0.038, w: 0.68, h: 0.06 }, true)); m = r ? bestMatches(r.text, idx, 1)[0] : undefined; }
      const good = m?.name === card.name;
      if (good) ocrOk++;
      log(`  OCR [${scen}] "${r?.text}" → ${m?.name} (${m?.score.toFixed(2)}) ${good ? '✓' : '✗ expected ' + card.name}`);
    }
    log(`OCR name recovery: ${ocrOk}/${M}`);
    results.ocr = `${ocrOk}/${M}`;
  } catch (e) {
    log('OCR error ' + e);
    results.ocr = 'error ' + e;
  }
  (window as any).__results = results;
  log('DONE');
})();
