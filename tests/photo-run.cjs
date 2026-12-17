// node tests/photo-run.cjs <image path relative to repo, served by vite> [out.png]
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1300, height: 1000 } });
  p.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await p.goto((process.env.APP_URL || 'http://localhost:5179') + '/tests/photo.html?img=/' + process.argv[2] + (process.env.WHY ? '&why=' + process.env.WHY : '') + (process.env.WORK ? '&work=' + process.env.WORK : ''), { timeout: 600000, waitUntil: 'commit' });
  await p.waitForFunction(() => window.__results, null, { timeout: 600000 });
  console.log(await p.textContent('#out'));
  await p.locator('#dbg').screenshot({ path: process.argv[3] || 'test-output/photo-debug.png' });
  if (process.env.MAPS) { const n = await p.locator('canvas[id^=map]').count(); for (let i = 0; i < n; i++) await p.locator('#map' + i).screenshot({ path: `test-output/map${i}.png` }); }
  await b.close();
})();
