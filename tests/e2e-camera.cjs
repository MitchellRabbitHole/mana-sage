const { chromium, devices } = require('playwright');
const fs = require('fs');
const OUT = process.argv[2] || 'test-output'; require('fs').mkdirSync(OUT, { recursive: true });
(async () => {
  // 1) render the synthetic camera video
  let b = await chromium.launch();
  let p = await b.newPage();
  p.on('pageerror', (e) => console.log('ERR', e.message));
  await p.goto((process.env.APP_URL || 'http://localhost:5179') + '/tests/make-video.html');
  await p.waitForFunction(() => window.__frames, null, { timeout: 120000 });
  const frames = await p.evaluate(() => window.__frames);
  const refs = await p.evaluate(() => window.__refs);
  await b.close();
  const y4m = OUT + '/cam.y4m';
  const fd = fs.openSync(y4m, 'w');
  fs.writeSync(fd, 'YUV4MPEG2 W720 H1280 F8:1 Ip A1:1 C420jpeg\n');
  for (const f of frames) { fs.writeSync(fd, 'FRAME\n'); fs.writeSync(fd, Buffer.from(f, 'base64')); }
  fs.closeSync(fd);
  console.log('video frames', frames.length);
  // 2) run the real app against the fake webcam
  b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`] });
  const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 2, permissions: ['camera'] });
  p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto((process.env.APP_URL || 'http://localhost:5179') + '/');
  await p.waitForTimeout(600);
  await p.evaluate(async (refs) => {
    const { CARDS } = await import('/tests/fixtures.ts');
    const db = await import('/src/data/db.ts');
    for (const c of CARDS) { await db.put('cards', c.id, c); await db.put('names', c.name.toLowerCase(), c.id); }
    for (const r of refs) await db.put('sigs', `${r.name}|scryfall|x`, { key: `${r.name}|scryfall|x`, name: r.name, source: 'scryfall', sig: r.sig, createdAt: Date.now() });
    const entries = refs.map((r) => ({ name: r.name, qty: 1 })).concat([{ name: 'Forest', qty: 20 }]);
    await db.put('decks', 'd1', { id: 'd1', name: 'Synthetic', commanders: [], entries, createdAt: Date.now(), updatedAt: Date.now() });
    await db.put('meta', 'catalog', { names: refs.map((r) => r.name), at: Date.now() });
  }, refs);
  await p.reload();
  await p.waitForTimeout(600);
  await p.click('text=New game'); await p.waitForTimeout(300);
  await p.click('text=Start & scan opening hand');
  const t0 = Date.now();
  await p.waitForSelector('.tray-item', { timeout: 30000 });
  console.log('first lock after', Date.now() - t0, 'ms:', await p.textContent('.tray-item .conf'));
  await p.waitForTimeout(150);
  await p.screenshot({ path: OUT + '/e2e-lock.png' });
  try {
    await p.waitForSelector('.tray-item >> nth=1', { timeout: 30000 });
    console.log('second lock:', await p.textContent('.tray-item >> nth=1'));
  } catch { console.log('no second lock'); }
  const logs = await p.evaluate(() => window.__scanLog);
  console.log(logs.filter((_, i) => i % 3 === 0).slice(-40).join('\n'));
  await p.waitForTimeout(500);
  await p.screenshot({ path: OUT + '/e2e-two.png' });
  console.log('ERRORS', errs);
  await b.close();
})();
