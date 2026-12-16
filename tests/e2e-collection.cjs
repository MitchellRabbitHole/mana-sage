// Search → card view → add to collection → binder; collection import; prices. Scryfall is mocked.
const { chromium, devices } = require('playwright');
const APP = process.env.APP_URL || 'http://localhost:5179';
const OUT = process.argv[2] || 'test-output';
let n = 0;
const uuid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const fake = (name, extra = {}) => {
  const i = n++;
  return {
    object: 'card', id: uuid(i), oracle_id: 'o' + i, name, mana_cost: '{1}{G}', cmc: 2, type_line: 'Creature — Elf', oracle_text: '{T}: Add {G}.', colors: ['G'], color_identity: ['G'], keywords: [],
    layout: 'normal', set: 'tst', set_name: 'Test Set', rarity: ['common', 'uncommon', 'rare', 'mythic'][i % 4], released_at: '2025-02-07', collector_number: String(i + 1), artist: 'A. Painter',
    image_uris: { normal: 'https://cards.scryfall.io/normal/' + encodeURIComponent(name) + '.svg', small: 'https://cards.scryfall.io/small/' + encodeURIComponent(name) + '.svg', art_crop: 'https://cards.scryfall.io/art/' + encodeURIComponent(name) + '.svg' },
    legalities: { commander: 'legal', standard: 'not_legal', modern: 'legal', legacy: 'banned' }, power: '1', toughness: '1',
    prices: { usd: (1.25 * (i + 1)).toFixed(2), usd_foil: (3 * (i + 1)).toFixed(2), eur: '0.90', tix: '0.02' }, edhrec_rank: 100 + i, ...extra,
  };
};
const ELVES = ['Llanowar Elves', 'Elvish Mystic', 'Fyndhorn Elves', 'Elves of Deep Shadow', 'Priest of Titania', 'Elvish Archdruid'].map((x) => fake(x));
const SOL = fake('Sol Ring', { set: 'c21', set_name: 'Commander 2021', collector_number: '263', type_line: 'Artifact', mana_cost: '{1}', colors: [], color_identity: [], prices: { usd: '2.00', usd_foil: '5.00' } });
const byName = new Map(ELVES.map((c) => [c.name, c]));
const queries = [];

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'] });
  await ctx.route('https://api.scryfall.com/**', async (route) => {
    const u = new globalThis.URL(route.request().url());
    if (u.pathname.startsWith('/catalog/card-names')) return route.fulfill({ json: { data: [...byName.keys(), 'Sol Ring'] } });
    if (u.pathname === '/sets') return route.fulfill({ json: { data: [{ code: 'tst', name: 'Test Set', released_at: '2025-02-07', set_type: 'expansion', card_count: 6, icon_svg_uri: '' }, { code: 'old', name: 'Old Set', released_at: '1999-01-01', set_type: 'core', card_count: 300 }] } });
    if (u.pathname === '/cards/search') {
      queries.push(Object.fromEntries(u.searchParams));
      return route.fulfill({ json: { has_more: false, total_cards: ELVES.length, data: ELVES } });
    }
    if (u.pathname === '/cards/random') return route.fulfill({ json: ELVES[2] });
    if (u.pathname === '/cards/collection') {
      const ids = JSON.parse(route.request().postData()).identifiers;
      const sol = (i) => i.name === 'Sol Ring' || (i.set === 'c21' && i.collector_number === '263');
      const data = ids.map((i) => (i.id ? ELVES.find((c) => c.id === i.id) : sol(i) ? SOL : byName.get(i.name))).filter(Boolean);
      return route.fulfill({ json: { data, not_found: ids.filter((i) => !(i.id || byName.has(i.name) || sol(i))) } });
    }
    if (u.pathname.startsWith('/cards/named')) { const nm = u.searchParams.get('exact') || u.searchParams.get('fuzzy'); const c = byName.get(nm); return c ? route.fulfill({ json: c }) : route.fulfill({ status: 404, json: { details: 'not found' } }); }
    if (u.pathname.startsWith('/cards/') && /\/cards\/[0-9a-f-]{36}$/.test(u.pathname)) return route.fulfill({ json: ELVES.find((c) => u.pathname.endsWith(c.id)) ?? ELVES[0] });
    return route.fulfill({ status: 404, json: {} });
  });
  let hue = 0;
  await ctx.route('https://cards.scryfall.io/**', (r) => {
    const name = decodeURIComponent(r.request().url().split('/').pop().replace('.svg', ''));
    const h = (hue += 47) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680"><rect width="488" height="680" rx="24" fill="#111"/><rect x="22" y="22" width="444" height="636" rx="14" fill="hsl(${h},35%,55%)"/><rect x="40" y="80" width="408" height="300" fill="hsl(${h},45%,30%)"/><text x="44" y="62" font-size="30" font-family="serif" font-weight="bold">${name.slice(0, 24)}</text></svg>`;
    return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg });
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errs.push(m.text()));
  await p.goto(APP + '/');
  await p.waitForTimeout(800);
  const shot = (f) => p.screenshot({ path: `${OUT}/${f}.png` });
  const ok = [];
  const check = (cond, msg) => { ok.push([!!cond, msg]); console.log(cond ? '  ✓' : '  ✗', msg); };

  // ── Search ──
  await p.click('.navbar >> text=Search'); await p.waitForTimeout(300);
  await p.fill('.searchbar input', 'elf');
  await p.click('.chips >> text=Commander');
  await p.click('button.pip.G');
  await p.selectOption('select.select >> nth=1', 'usd');
  await shot('c01-search-filters');
  await p.press('.searchbar input', 'Enter');
  await p.waitForSelector('.rescard', { timeout: 10000 });
  await p.waitForTimeout(500);
  await shot('c02-search-results');
  const last = queries[queries.length - 1];
  check(last && /elf/.test(last.q) && /f:commander/.test(last.q) && /c>=g/.test(last.q) && last.order === 'usd', 'search sends filters & order: ' + JSON.stringify(last));
  check((await p.locator('.rescard').count()) === ELVES.length, 'results grid shows all cards');

  // ── card view → add to collection ──
  await p.click('.rescard >> nth=1');
  await p.waitForSelector('.sheet .prices', { timeout: 5000 });
  await p.waitForTimeout(400);
  await shot('c03-card-view');
  check(/\$2\.50/.test(await p.textContent('.sheet .prices')), 'card view shows TCGplayer price');
  check((await p.locator('.sheet .lg.legal').count()) >= 2, 'legality grid');
  await p.click('.sheet >> text=Collection');
  await p.waitForSelector('text=Add to collection');
  await p.click('.sheet:has-text("Add to collection") .seg >> text=Foil');
  await p.click('.sheet:has-text("Add to collection") button.primary:has-text("Add")');
  await p.waitForTimeout(500);
  await p.click('.sheet .sheet-close, .sheet button[aria-label="Close"]').catch(() => {});
  await p.keyboard.press('Escape').catch(() => {});
  await p.waitForTimeout(300);

  // ── Collection ──
  await p.goto(APP + '/'); await p.waitForTimeout(800);
  await p.click('.navbar >> text=Collection'); await p.waitForTimeout(800);
  await shot('c04-collection');
  const hdr = await p.textContent('.screen');
  check(/\$6\.00/.test(hdr), 'collection value counts the foil price ($6.00)');
  // import
  await p.click('.screen >> text=Import');
  await p.fill('.sheet textarea', '2 Sol Ring (C21) 263\n1 Llanowar Elves\n1 Not A Real Card');
  await p.click('.sheet button.primary:has-text("Import")');
  await p.waitForTimeout(2500);
  await shot('c05-collection-after-import');
  const hdr2 = await p.textContent('.screen');
  check(/4 cards/.test(hdr2) && /\$11\.25/.test(hdr2), 'import adds cards (4 total, $11.25)');
  await p.click('.binder >> nth=0'); await p.waitForTimeout(800);
  await shot('c06-binder');
  const rows = await p.locator('.result-row').allTextContents();
  console.log('binder rows:', rows.map((r) => r.replace(/\s+/g, ' ')).join(' | '));
  check(rows.length === 3 && /Elvish Mystic.*Foil/.test(rows.join('|')), 'binder lists stacks incl. foil');
  // edit a stack
  await p.click('.result-row:has-text("Sol Ring")'); await p.waitForTimeout(400);
  await p.click('.sheet .seg >> text=LP');
  await p.click('.sheet button.primary:has-text("Save")'); await p.waitForTimeout(400);
  check(/LP/.test(await p.textContent('.result-row:has-text("Sol Ring")')), 'edit condition');
  await p.click('button[aria-label="Toggle view"]'); await p.waitForTimeout(500);
  await shot('c07-binder-grid');

  // ── Home ──
  await p.click('.navbar >> text=Home'); await p.waitForTimeout(3500);
  await shot('c08-home');
  check(/Recently viewed/.test(await p.textContent('.screen')), 'home shows recently viewed');
  check(/New: Test Set/.test(await p.textContent('.screen')), 'home shows newest set');

  console.log('ERRORS:', JSON.stringify(errs));
  await b.close();
  if (errs.length || ok.some(([c]) => !c)) { console.log('FAIL'); process.exit(1); }
  console.log('PASS');
})();
