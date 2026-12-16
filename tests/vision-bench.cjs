const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  p.on('console', (m) => console.log(m.text()));
  p.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await p.goto((process.env.APP_URL || 'http://localhost:5179') + '/tests/vision.html');
  await p.waitForFunction(() => (window).__results, null, { timeout: 400000 });
  await b.close();
})();
