const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1000, height: 900 } });
  p.on('console', (m) => console.log(m.text()));
  p.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await p.goto((process.env.APP_URL || 'http://localhost:5179') + '/tests/board.html' + (process.argv[3] ? '?dbg=' + process.argv[3] + '&why=' + process.argv[3] : ''), { timeout: 600000, waitUntil: 'commit' });
  await p.waitForFunction(() => (window).__results, null, { timeout: 600000 });
  await p.locator('#dbg').screenshot({ path: (process.argv[2] || 'test-output') + '/board-debug.png' });
  await b.close();
})();
