const { chromium, devices } = require('playwright');
const fs = require('fs');
const OUT = process.argv[2] || 'test-output'; require('fs').mkdirSync(OUT, { recursive: true });
(async () => {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 2, permissions: ['camera'] });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await p.goto((process.env.APP_URL || 'http://localhost:5179') + '/');
  await p.waitForTimeout(800);
  // seed fixture cards + a deck
  await p.evaluate(async () => {
    const { CARDS } = await import('/tests/fixtures.ts');
    const db = await import('/src/data/db.ts');
    for (const c of CARDS) { await db.put('cards', c.id, c); await db.put('names', c.name.toLowerCase(), c.id); }
    const entries = [['Tatyova, Benthic Druid',1],['Forest',16],['Island',14],['Command Tower',1],['Thornwood Falls',1],['Sol Ring',1],['Arcane Signet',1],['Llanowar Elves',1],['Cultivate',1],['Counterspell',1],['Rhystic Study',1],['Grizzly Bears',1],['Craterhoof Behemoth',1],['Harmonize',1],['Colossal Dreadmaw',1],['Birds of Paradise',1],['Beast Within',1]].map(([name,qty])=>({name,qty}));
    await db.put('decks', 'd1', { id: 'd1', name: 'Tatyova Landfall', commanders: ['Tatyova, Benthic Druid'], entries, createdAt: Date.now(), updatedAt: Date.now() });
    await db.put('meta', 'catalog', { names: CARDS.map((c) => c.name), at: Date.now() });
  });
  await p.reload();
  await p.waitForTimeout(800);
  const shot = async (n) => { await p.screenshot({ path: `${OUT}/${n}.png` }); };
  await shot('01-home');
  await p.click('.navbar >> text=Decks'); await p.waitForTimeout(300);
  await p.click('text=Tatyova Landfall'); await p.waitForTimeout(600);
  await shot('02-deck');
  await p.click('.tabs3 >> text=Stats'); await p.waitForTimeout(400);
  await shot('02b-deck-stats');
  await p.click('.tabs3 >> text=Guide'); await p.waitForTimeout(400);
  await shot('02c-deck-guide');
  await p.click('.tabs3 >> text=Cards'); await p.waitForTimeout(200);
  await p.click('.topbar .icon-btn'); await p.waitForTimeout(200);
  await p.click('.navbar >> text=Home'); await p.waitForTimeout(300);
  await p.click('text=New game'); await p.waitForTimeout(400);
  await shot('03-setup');
  await p.click('text=Start & scan opening hand'); await p.waitForTimeout(2500);
  await shot('04-scanner');
  // add opening hand via Type
  for (const n of ['Forest', 'Island', 'Thornwood Falls', 'Sol Ring', 'Counterspell', 'Cultivate', 'Grizzly Bears']) {
    await p.click('button[aria-label="Type name"]'); await p.waitForTimeout(250);
    await p.fill('.sheet input', n); await p.waitForTimeout(150);
    await p.click(`.sheet .result-row >> nth=0`); await p.waitForTimeout(250);
  }
  await shot('05-scanner-tray');
  await p.click('button[aria-label="Done"]'); await p.waitForTimeout(600);
  await shot('06-game-mulligan');
  await p.click('.tab >> text=Coach'); await p.waitForTimeout(300);
  await shot('07-coach-mulligan');
  await p.click('.advice button:has-text("Keep")'); await p.waitForTimeout(400);
  await shot('08-coach-turn1');
  // record opponent plays via evaluate for speed
  await p.evaluate(async () => {
    const s = await import('/src/store.ts');
    const e = await import('/src/engine/game.ts');
    s.act((g) => { const o = g.players[1]; e.opponentPlay(g, o.id, 'Colossal Dreadmaw'); e.opponentPlay(g, o.id, 'Forest'); e.opponentPlay(g, g.players[2].id, 'Serra Angel'); e.createToken(g, g.players[2].id, { name: 'Treasure', types: 'Artifact — Treasure' }, 2); });
  });
  await p.click('.tab >> text=Board'); await p.waitForTimeout(400);
  await shot('09-board');
  await p.click('.tab >> text=Me'); await p.waitForTimeout(300);
  await shot('10-me');
  await p.click('.handrow .mtg >> nth=3'); await p.waitForTimeout(400);
  await shot('11-card-sheet');
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  await p.click('.pchip >> nth=1'); await p.waitForTimeout(400);
  await shot('12-player-sheet');
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  // advance to combat and open attack planner
  await p.evaluate(async () => { const s = await import('/src/store.ts'); const e = await import('/src/engine/game.ts'); s.act((g) => { e.opponentPlay(g, g.players[0].id, 'Serra Angel'); e.opponentPlay(g, g.players[0].id, 'Grizzly Bears'); g.players[0].battlefield.forEach((x) => (x.summoningSick = false)); g.phase = 'main1'; }); });
  await p.click('.tab >> text=Coach'); await p.waitForTimeout(300);
  await shot('13-coach-main');
  await p.click('text=Open attack planner'); await p.waitForTimeout(400);
  await shot('14-attack');
  console.log('ERRORS:', JSON.stringify(errs.filter((e) => !/favicon|scryfall|Failed to load resource/.test(e)), null, 1));
  await b.close();
})();
