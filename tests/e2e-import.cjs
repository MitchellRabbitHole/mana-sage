// Regression test: paste a 100-card Moxfield-style list, let "prepare" download
// card data (Scryfall mocked), and verify the deck keeps all its cards.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const URL = process.env.APP_URL || 'http://localhost:5179';
const list = fs.readFileSync(__dirname + '/sample-deck.txt', 'utf8');
let n = 0;
const fake = (name) => ({
  object: 'card', id: 'm' + n++, oracle_id: 'o' + n, name, mana_cost: /Island|Mountain|Plains|Wastes|Forge|Bluffs|Ardenvale|Retreat|Tower|Wilds|Orchard|Lake|Fortress|Monastery|Ancestry|Prairie|Coast|Reef|Expanse|Falls|Divide|Temple|Thriving/.test(name) ? '' : '{2}{W}',
  cmc: 3, type_line: /Island|Mountain|Plains/.test(name) ? 'Basic Land' : 'Creature — Test', oracle_text: '', colors: [], color_identity: [], keywords: [],
  layout: 'normal', set: 'tst', set_name: 'Test Set', rarity: ['common', 'uncommon', 'rare', 'mythic'][n % 4], released_at: '2024-02-09', collector_number: String(n),
  image_uris: { normal: 'https://cards.scryfall.io/normal/' + encodeURIComponent(name) + '.svg', art_crop: 'https://cards.scryfall.io/art/' + encodeURIComponent(name) + '.svg' }, legalities: { commander: 'legal' }, power: '2', toughness: '2',
});
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  await ctx.route('https://api.scryfall.com/**', async (route) => {
    const u = route.request().url();
    if (u.includes('/catalog/card-names')) return route.fulfill({ json: { data: ['Sol Ring', 'Dusk // Dawn'] } });
    if (u.includes('/cards/collection')) {
      await new Promise((r) => setTimeout(r, 300));
      const ids = JSON.parse(route.request().postData()).identifiers;
      return route.fulfill({ json: { data: ids.map((i) => fake(i.name)), not_found: [] } });
    }
    if (u.includes('/cards/search')) {
      const name = /!"([^"]+)"/.exec(decodeURIComponent(new globalThis.URL(u).searchParams.get('q')))[1];
      return route.fulfill({ json: { has_more: false, data: [{ ...fake(name), set: 'old', set_name: 'Old Printing', collector_number: '42', released_at: '1999-01-01' }, fake(name)] } });
    }
    if (u.includes('/cards/named')) return route.fulfill({ json: fake(new globalThis.URL(u).searchParams.get('fuzzy') || new globalThis.URL(u).searchParams.get('exact')) });
    return route.fulfill({ status: 404, json: {} });
  });
  let hue = 0;
  await ctx.route('https://cards.scryfall.io/**', (r) => {
    const name = decodeURIComponent(r.request().url().split('/').pop().replace('.svg', ''));
    const h = (hue += 47) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680"><rect width="488" height="680" rx="24" fill="#111"/><rect x="22" y="22" width="444" height="636" rx="14" fill="hsl(${h},35%,55%)"/><rect x="40" y="80" width="408" height="300" fill="hsl(${h},45%,30%)"/><text x="44" y="62" font-size="30" font-family="serif" font-weight="bold">${name.replace(/&/g, '&amp;').replace(/</g, '&lt;').slice(0, 24)}</text></svg>`;
    return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg, headers: { 'access-control-allow-origin': '*' } });
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(URL + '/');
  await p.waitForTimeout(500);
  await p.click('.navbar >> text=Decks'); await p.click('text=New'); await p.waitForTimeout(400);
  await p.click('text=Paste list');
  await p.fill('.sheet textarea', list);
  await p.click('.sheet button:has-text("Import")');
  await p.waitForSelector('text=Data 90/90', { timeout: 30000 });
  await p.waitForTimeout(800);
  const size = await p.textContent('.card >> nth=0');
  const cmdr = await p.textContent('text=COMMANDER >> xpath=following-sibling::*[1]').catch(() => '');
  const stored = await p.evaluate(async () => { const db = await import('/src/data/db.ts'); const d = (await db.all('decks'))[0]; return { total: d.entries.reduce((s, e) => s + e.qty, 0), cmd: d.commanders, dusk: d.entries.some((e) => e.name === 'Dusk // Dawn') }; });
  console.log('header:', size.replace(/\s+/g, ' ').slice(0, 60));
  console.log('stored:', JSON.stringify(stored));
  const out = process.argv[2] || 'test-output';
  await p.screenshot({ path: out + '/import.png' });
  const tiles = await p.locator('.deckcard img').count();
  const setLines = await p.locator('.deckcard .setline').count();
  console.log('card images:', tiles, 'set lines:', setLines);
  // switch to list view, then change a printing
  await p.click('.seg button:has-text("List")');
  await p.evaluate(() => document.querySelector('.screen.scroll').scrollTo(0, 1200));
  await p.waitForTimeout(300);
  await p.screenshot({ path: out + '/import-list.png' });
  await p.click('.result-row:has-text("Sol Ring")');
  await p.waitForSelector('.setinfo');
  await p.screenshot({ path: out + '/import-sheet.png' });
  await p.click('text=Change printing');
  await p.click('.sheet .result-row:has-text("Old Printing")');
  await p.waitForTimeout(500);
  const sol = await p.evaluate(async () => { const db = await import('/src/data/db.ts'); const d = (await db.all('decks'))[0]; return d.entries.find((e) => e.name === 'Sol Ring'); });
  console.log('sol ring entry:', JSON.stringify(sol));
  await p.screenshot({ path: out + '/import-sheet2.png' });
  await p.keyboard.press('Escape');
  await p.click('.seg button:has-text("Images")');
  await p.evaluate(() => document.querySelector('.screen.scroll').scrollTo(0, 1500));
  await p.waitForTimeout(500);
  await p.screenshot({ path: out + '/import-grid.png' });
  const ok = tiles >= 85 && setLines >= 85 && sol.set === 'old' && sol.collector === '42' && stored.total === 100 && stored.cmd[0] === "Zinnia, Valley's Voice" && stored.dusk && !errs.length;
  console.log(ok ? 'PASS' : 'FAIL', errs);
  await b.close();
  process.exit(ok ? 0 : 1);
})();
