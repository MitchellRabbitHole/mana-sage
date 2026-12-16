// Board-photo benchmark: synthetic overhead photos of a play area.
import { findCards } from '../src/vision/board';
import { warp, homography, applyH } from '../src/vision/geometry';
import { computeSignature, similarity, SIG_W, SIG_H } from '../src/vision/signature';
import type { Signature } from '../src/types';
import { rnd, reseed, NAMES, makeCard, toImageData } from './synth';

const out = document.getElementById('out')!;
const log = (s: string) => { out.textContent += '\n' + s; console.log(s); };
out.textContent = '';

type Bg = 'felt' | 'wood' | 'playmat' | 'light' | 'black';
interface Truth { name: string; cx: number; cy: number; tapped: boolean; w: number }
interface Opts { tilt?: number; bg: Bg; n: number; gap: number; dark: number; glare: number; blur: number; jitter: number }

function scene(cards: Map<string, HTMLCanvasElement>, o: Opts): { img: ImageData; truth: Truth[] } {
  const W = 2000, H = 1500;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d')!;
  if (o.bg === 'felt' || o.bg === 'black') { x.fillStyle = o.bg === 'felt' ? '#1f3d2c' : '#121214'; x.fillRect(0, 0, W, H); }
  else if (o.bg === 'light') { x.fillStyle = '#d9d4c8'; x.fillRect(0, 0, W, H); }
  else if (o.bg === 'wood') { for (let i = 0; i < H; i += 6) { x.fillStyle = `hsl(28,45%,${24 + 10 * Math.sin(i / 31) + rnd() * 4}%)`; x.fillRect(0, i, W, 6); } }
  else {
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#2b1d4a'); g.addColorStop(0.5, '#7a3a2a'); g.addColorStop(1, '#1d3a5a');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    for (let i = 0; i < 40; i++) { x.fillStyle = `hsla(${rnd() * 360},50%,${15 + rnd() * 60}%,.7)`; x.beginPath(); x.arc(rnd() * W, rnd() * H, 30 + rnd() * 220, 0, 7); x.fill(); }
    x.strokeStyle = 'rgba(0,0,0,.6)'; x.lineWidth = 6; for (let i = 0; i < 12; i++) { x.beginPath(); x.moveTo(rnd() * W, rnd() * H); x.lineTo(rnd() * W, rnd() * H); x.stroke(); }
  }
  const cw = 120 + rnd() * 50, ch = cw * 88 / 63;
  const cell = ch + o.gap;
  const cols = Math.floor((W - 100) / cell), rows = Math.floor((H - 100) / cell);
  const slots: [number, number][] = [];
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) slots.push([q, r]);
  slots.sort(() => rnd() - 0.5);
  const names = [...cards.keys()].sort(() => rnd() - 0.5);
  const truth: Truth[] = [];
  x.filter = o.blur ? `blur(${o.blur}px)` : 'none';
  for (let i = 0; i < Math.min(o.n, slots.length); i++) {
    const [q, r] = slots[i];
    const tapped = rnd() < 0.35;
    const cx = 50 + q * cell + cell / 2 + (rnd() - 0.5) * o.gap * 0.4, cy = 50 + r * cell + cell / 2 + (rnd() - 0.5) * o.gap * 0.4;
    const rot = (tapped ? (rnd() < 0.5 ? 90 : -90) : 0) + (rnd() < 0.5 ? 180 : 0) + (rnd() - 0.5) * 2 * o.jitter;
    const name = names[i];
    x.save(); x.translate(cx, cy); x.rotate(rot * Math.PI / 180); x.drawImage(cards.get(name)!, -cw / 2, -ch / 2, cw, ch); x.restore();
    truth.push({ name, cx, cy, tapped, w: cw });
  }
  x.filter = 'none';
  // lighting: vignette / dim side + glare
  const lg = x.createLinearGradient(0, 0, W, 0); lg.addColorStop(0, `rgba(0,0,0,${1 - o.dark})`); lg.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = lg; x.fillRect(0, 0, W, H);
  for (let i = 0; i < (o.glare ? 2 : 0); i++) {
    const gx = rnd() * W, gy = rnd() * H, rr = 120 + rnd() * 200 * o.glare;
    const rg = x.createRadialGradient(gx, gy, 0, gx, gy, rr); rg.addColorStop(0, 'rgba(255,255,255,.95)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = rg; x.fillRect(0, 0, W, H);
  }
  const d = x.getImageData(0, 0, W, H);
  for (let i = 0; i < d.data.length; i += 4) { const n = (rnd() - 0.5) * 10; d.data[i] += n; d.data[i + 1] += n; d.data[i + 2] += n; }
  if (o.tilt) {
    // camera tilted towards the far side: the far edge of the table looks narrower
    const t = o.tilt * W;
    const quad = { tl: { x: -t, y: 0 }, tr: { x: W + t, y: 0 }, br: { x: W - t * 0.3, y: H }, bl: { x: t * 0.3, y: H } };
    const out = warp(d, quad, W, H);
    const Hm = homography([{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }], [quad.tl, quad.tr, quad.br, quad.bl]);
    for (const tr of truth) { const p = applyH(Hm, tr.cx, tr.cy); tr.cx = p.x; tr.cy = p.y; }
    return { img: out, truth };
  }
  return { img: d, truth };
}

const SC: Record<string, () => Opts> = {
  felt_spaced: () => ({ bg: 'felt', n: 12, gap: 60, dark: 1, glare: 0, blur: 0.6, jitter: 6 }),
  wood: () => ({ bg: 'wood', n: 12, gap: 50, dark: 0.85, glare: 0, blur: 0.8, jitter: 8 }),
  busy_playmat: () => ({ bg: 'playmat', n: 12, gap: 50, dark: 0.9, glare: 0, blur: 0.6, jitter: 6 }),
  light_table_glare: () => ({ bg: 'light', n: 12, gap: 50, dark: 0.8, glare: 1, blur: 0.8, jitter: 6 }),
  dim_black_mat: () => ({ bg: 'black', n: 12, gap: 50, dark: 0.55, glare: 0, blur: 1, jitter: 6 }),
  tilted_photo: () => ({ tilt: 0.12, bg: 'wood', n: 12, gap: 60, dark: 0.9, glare: 0.5, blur: 0.8, jitter: 6 }),
  tight_spacing: () => ({ bg: 'felt', n: 16, gap: 14, dark: 0.9, glare: 0, blur: 0.6, jitter: 3 }),
};

(async () => {
  reseed(777);
  const cards = new Map(NAMES.map((n) => [n, makeCard(n)]));
  const refs = new Map<string, Signature>();
  for (const [n, c] of cards) refs.set(n, computeSignature(toImageData(c), true));
  const summary: Record<string, any> = {};
  for (const [name, mk] of Object.entries(SC)) {
    let gt = 0, found = 0, fp = 0, tapOk = 0, idOk = 0, ms = 0;
    for (let k = 0; k < 6; k++) {
      const { img, truth } = scene(cards, mk());
      const t0 = performance.now();
      (globalThis as any).__bdbg = [];
      const res = findCards(img);
      const kW = img.width / 1300;
      ms += performance.now() - t0;
      gt += truth.length;
      const used = new Set<number>();
      for (let f0 of res) {
        // pick the reading (main or extended) that matches a known card best
        let f = f0, fb = -2;
        for (const cand of [f0, ...f0.alts]) {
          const a1 = computeSignature(warp(img, cand.quad, SIG_W, SIG_H)), a2 = computeSignature(warp(img, cand.quad, SIG_W, SIG_H, undefined, true));
          let b = -1; for (const r of refs.values()) b = Math.max(b, similarity(a1, r), similarity(a2, r));
          if (b > fb + (cand === f0 ? 0 : 0.05)) { fb = b; f = cand; }
        }
        const cx = (f.quad.tl.x + f.quad.br.x) / 2, cy = (f.quad.tl.y + f.quad.br.y) / 2;
        const ti = truth.findIndex((t, i) => !used.has(i) && Math.hypot(t.cx - cx, t.cy - cy) < t.w * 0.35);
        if (ti < 0) { fp++; continue; }
        used.add(ti); found++;
        const t = truth[ti];
        if (f.landscape === t.tapped) tapOk++;
        else { const q = f.quad; log(`  ${name}#${k} tapped mismatch: truth w=${t.w.toFixed(0)} tapped=${t.tapped}; found short=${Math.hypot(q.tr.x - q.tl.x, q.tr.y - q.tl.y).toFixed(0)} long=${Math.hypot(q.bl.x - q.tl.x, q.bl.y - q.tl.y).toFixed(0)} at ${t.cx.toFixed(0)},${t.cy.toFixed(0)}`); }
        const s1 = computeSignature(warp(img, f.quad, SIG_W, SIG_H));
        const s2 = computeSignature(warp(img, f.quad, SIG_W, SIG_H, undefined, true));
        let best = '', bs = -1;
        for (const [n, r] of refs) { const s = Math.max(similarity(s1, r), similarity(s2, r)); if (s > bs) { bs = s; best = n; } }
        if (best === t.name) idOk++;
      }
      if (new URLSearchParams(location.search).get('why') === name) for (const [i, t] of truth.entries()) if (!used.has(i)) {
        log(`  MISS ${t.name} at ${t.cx.toFixed(0)},${t.cy.toFixed(0)} tapped=${t.tapped}`);
        for (const d of (globalThis as any).__bdbg) if (Math.hypot(d.cx * kW - t.cx, d.cy * kW - t.cy) < t.w * 0.5) log('     ' + JSON.stringify(d));
      }
      if (k === Number(new URLSearchParams(location.search).get('k') ?? 0) && name === (new URLSearchParams(location.search).get('dbg') ?? 'busy_playmat')) {
        const cv = document.getElementById('dbg') as HTMLCanvasElement; cv.width = img.width; cv.height = img.height;
        const cx = cv.getContext('2d')!; cx.putImageData(img, 0, 0); cx.strokeStyle = '#0f0'; cx.lineWidth = 4;
        for (const f of res) { cx.beginPath(); const q = f.quad; cx.moveTo(q.tl.x, q.tl.y); cx.lineTo(q.tr.x, q.tr.y); cx.lineTo(q.br.x, q.br.y); cx.lineTo(q.bl.x, q.bl.y); cx.closePath(); cx.stroke(); cx.fillStyle = f.landscape ? '#f80' : '#0f0'; cx.fillRect(q.tl.x - 6, q.tl.y - 6, 12, 12); }
      }
    }
    summary[name] = { found: `${found}/${gt}`, fp, tapped: `${tapOk}/${found}`, id: `${idOk}/${found}`, ms: Math.round(ms / 6) };
    log(`${name.padEnd(20)} found ${found}/${gt}  false+ ${fp}  tapped ok ${tapOk}/${found}  id ok ${idOk}/${found}  ${Math.round(ms / 6)} ms`);
  }
  (window as any).__results = summary;
})();
