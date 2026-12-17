// Run card detection on a real photo: /tests/photo.html?img=/test-output/photos/table1.jpg
import { findCards } from '../src/vision/board';
import { cardBackScore } from '../src/vision/cardback';
const out = document.getElementById('out')!;
(async () => {
  const src = new URLSearchParams(location.search).get('img')!;
  const bmp = await createImageBitmap(await (await fetch(src)).blob());
  const c = document.getElementById('dbg') as HTMLCanvasElement;
  c.width = bmp.width; c.height = bmp.height;
  const x = c.getContext('2d')!;
  x.drawImage(bmp, 0, 0);
  const img = x.getImageData(0, 0, c.width, c.height);
  const dbgMaps: any[] = [];
  (globalThis as any).__boardDebug = (d: any) => dbgMaps.push(d);
  const wq = new URLSearchParams(location.search).get('why');
  const whyLog: string[] = [];
  if (wq) { const [x, y] = wq.split(',').map(Number); (globalThis as any).__boardWhy = { x, y, log: (s: string) => whyLog.push(s) }; }
  (globalThis as any).__backDbg = (d: any) => ((globalThis as any).__last = { b: +d.brown.toFixed(2), sd: Math.round(d.sd) });
  const t0 = performance.now();
  const found = findCards(img, +(new URLSearchParams(location.search).get('work') ?? 1300));
  const ms = performance.now() - t0;
  x.lineWidth = 6;
  found.forEach((f, i) => {
    const q = f.quad;
    x.strokeStyle = f.landscape ? '#ff4040' : '#40ff60';
    x.beginPath(); x.moveTo(q.tl.x, q.tl.y); x.lineTo(q.tr.x, q.tr.y); x.lineTo(q.br.x, q.br.y); x.lineTo(q.bl.x, q.bl.y); x.closePath(); x.stroke();
    x.fillStyle = '#ff0'; x.font = 'bold 48px sans-serif';
    x.fillText(String(i + 1), (q.tl.x + q.br.x) / 2 - 12, (q.tl.y + q.br.y) / 2 + 16);
  });
  const res = found.map((f) => ({ cx: Math.round((f.quad.tl.x + f.quad.br.x) / 2), cy: Math.round((f.quad.tl.y + f.quad.br.y) / 2), land: f.landscape, angle: Math.round(f.angle), score: +f.score.toFixed(2), fg: +(f.fg ?? 0).toFixed(2), all: +(f.fgAll ?? 0).toFixed(2), back: +cardBackScore(img, f.quad).toFixed(2), bd: (globalThis as any).__last }));
  out.textContent = whyLog.join('\n') + '\n' + `${found.length} cards in ${ms.toFixed(0)} ms\n` + res.map((r, i) => `${i + 1} ${JSON.stringify(r)}`).join('\n');
  if (dbgMaps[0]) {
    const { maps, w, h } = dbgMaps[0];
    maps.forEach((m: Uint8Array, i: number) => {
      const cc = document.createElement('canvas'); cc.width = w; cc.height = h; cc.id = 'map' + i; cc.style.display = 'block';
      const id = cc.getContext('2d')!.createImageData(w, h);
      for (let k = 0; k < m.length; k++) { const v = m[k] ? 255 : 0; id.data[k * 4] = id.data[k * 4 + 1] = id.data[k * 4 + 2] = v; id.data[k * 4 + 3] = 255; }
      cc.getContext('2d')!.putImageData(id, 0, 0); document.body.appendChild(cc);
    });
  }
  (window as any).__results = res;
})();
