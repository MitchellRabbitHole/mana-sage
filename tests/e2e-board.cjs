// Virtual battlefield + board-photo update, end to end.
// Card images are generated per name (mocked Scryfall image host); the "photo"
// is composed in the page from those images, rotated and lit like a real table.
const { chromium, devices } = require('playwright');
const OUT = process.argv[2] || 'test-output'; require('fs').mkdirSync(OUT, { recursive: true });

function svgCard(name) {
  let s = [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const hue = () => Math.floor(r() * 360);
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, '&#39;');
  let shapes = '';
  for (let i = 0; i < 16; i++) {
    if (r() < 0.5) shapes += `<circle cx="${37 + r() * 414}" cy="${75 + r() * 303}" r="${15 + r() * 90}" fill="hsl(${hue()},${40 + r() * 50}%,${15 + r() * 70}%)" fill-opacity="${0.5 + r() * 0.5}"/>`;
    else shapes += `<polygon points="${Array.from({ length: 4 }, () => `${37 + r() * 414},${75 + r() * 303}`).join(' ')}" fill="hsl(${hue()},${40 + r() * 50}%,${15 + r() * 70}%)" fill-opacity="${0.5 + r() * 0.5}"/>`;
  }
  let lines = '';
  for (let l = 0; l < 6; l++) lines += `<rect x="48" y="${445 + l * 26}" width="${140 + r() * 240}" height="9" fill="#333"/>`;
  const frame = ['#d8cfa8', '#3b78b8', '#3a3340', '#b8453a', '#2f7d4c', '#a8a8b0', '#c9a85a'][Math.floor(r() * 7)];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680"><rect width="488" height="680" rx="24" fill="#111"/><rect x="22" y="22" width="444" height="636" fill="${frame}"/><rect x="30" y="30" width="428" height="40" fill="#e9e2cc"/><text x="42" y="58" font-size="24" font-family="Georgia,serif" font-weight="bold" fill="#111">${esc(name)}</text><defs><clipPath id="a"><rect x="37" y="75" width="414" height="303"/></clipPath></defs><rect x="37" y="75" width="414" height="303" fill="hsl(${hue()},40%,40%)"/><g clip-path="url(#a)">${shapes}</g><rect x="30" y="385" width="428" height="36" fill="#e9e2cc"/><rect x="37" y="428" width="414" height="200" fill="#efe9d8"/>${lines}</svg>`;
}

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 2 });
  // real card images are JPEG/PNG (SVG can't be decoded by createImageBitmap), so rasterise the mocks
  const helper = await (await b.newContext()).newPage();
  const png = new Map();
  await ctx.route('https://cards.scryfall.io/**', async (rt) => {
    const name = decodeURIComponent(rt.request().url().split('/').pop().replace(/\.(svg|png).*$/, ''));
    if (!png.has(name)) {
      const b64 = await helper.evaluate(async (svg) => {
        const im = new Image(); im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await im.decode();
        const c = document.createElement('canvas'); c.width = 488; c.height = 680; c.getContext('2d').drawImage(im, 0, 0);
        return c.toDataURL('image/png').split(',')[1];
      }, svgCard(name));
      png.set(name, Buffer.from(b64, 'base64'));
    }
    rt.fulfill({ status: 200, contentType: 'image/png', body: png.get(name), headers: { 'access-control-allow-origin': '*' } });
  });
  await ctx.route('https://api.scryfall.com/**', (rt) => rt.fulfill({ status: 404, json: {} }));
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await p.goto((process.env.APP_URL || 'http://localhost:5179') + '/');
  await p.waitForTimeout(800);
  await p.evaluate(async () => {
    const { CARDS } = await import('/tests/fixtures.ts');
    const db = await import('/src/data/db.ts');
    for (const c of CARDS) {
      c.image = `https://cards.scryfall.io/normal/front/${encodeURIComponent(c.name)}.png`;
      c.art = c.image;
      await db.put('cards', c.id, c); await db.put('names', c.name.toLowerCase(), c.id);
    }
    const entries = [['Tatyova, Benthic Druid',1],['Forest',16],['Island',14],['Command Tower',1],['Thornwood Falls',1],['Sol Ring',1],['Arcane Signet',1],['Llanowar Elves',1],['Cultivate',1],['Counterspell',1],['Rhystic Study',1],['Grizzly Bears',1],['Craterhoof Behemoth',1],['Harmonize',1],['Colossal Dreadmaw',1],['Birds of Paradise',1],['Beast Within',1]].map(([name,qty])=>({name,qty}));
    await db.put('decks', 'd1', { id: 'd1', name: 'Tatyova Landfall', commanders: ['Tatyova, Benthic Druid'], entries, createdAt: Date.now(), updatedAt: Date.now() });
    await db.put('meta', 'catalog', { names: CARDS.map((c) => c.name), at: Date.now() });
  });
  await p.reload();
  await p.waitForTimeout(800);
  // fingerprints for the deck (what "Prepare for offline" does)
  await p.evaluate(async () => {
    const sf = await import('/src/data/scryfall.ts');
    const refs = await import('/src/vision/references.ts');
    const { CARDS } = await import('/tests/fixtures.ts');
    const cards = [];
    for (const c of CARDS) cards.push(await sf.getCachedByName(c.name));
    await refs.buildRefs(cards.filter(Boolean));
  });
  // start a game and set up a board
  await p.evaluate(async () => {
    const s = await import('/src/store.ts');
    const e = await import('/src/engine/game.ts');
    const db = await import('/src/data/db.ts');
    const deck = await db.get('decks', 'd1');
    const g = e.newGame({ players: [{ name: 'Me', isMe: true }, { name: 'Alex', isMe: false }, { name: 'Sam', isMe: false }, { name: 'Jo', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
    g.phase = 'main1'; g.turn = 4;
    s.setGame(g);
    s.act((d) => {
      e.draw(d, ['Forest', 'Forest', 'Island', 'Sol Ring', 'Llanowar Elves', 'Grizzly Bears', 'Counterspell', 'Harmonize']);
      const my = e.me(d);
      for (const n of ['Forest', 'Forest', 'Island', 'Sol Ring']) e.playFromHand(d, my.hand.find((c) => c.name === n).iid);
      my.battlefield.forEach((x) => (x.summoningSick = false));
      const [a, sm, jo] = d.players.slice(1);
      e.opponentPlay(d, a.id, 'Forest'); e.opponentPlay(d, a.id, 'Forest'); e.opponentPlay(d, a.id, 'Colossal Dreadmaw'); e.opponentPlay(d, a.id, 'Birds of Paradise');
      a.battlefield[0].tapped = true;
      e.opponentPlay(d, sm.id, 'Island'); e.opponentPlay(d, sm.id, 'Island'); e.opponentPlay(d, sm.id, 'Island'); e.opponentPlay(d, sm.id, 'Rhystic Study'); e.opponentPlay(d, sm.id, 'Arcane Signet');
      sm.battlefield[1].tapped = true;
      e.opponentPlay(d, jo.id, 'Command Tower'); e.opponentPlay(d, jo.id, 'Craterhoof Behemoth');
      e.createToken(d, jo.id, { name: 'Beast', power: 3, toughness: 3, types: 'Creature — Beast' }, 2);
    });
  });
  await p.click('.hero'); // continue game
  await p.waitForSelector('.bf');
  await p.waitForTimeout(1500);
  await p.screenshot({ path: `${OUT}/board-01.png`, fullPage: false });
  await p.evaluate(() => document.querySelector('.scroll.grow').scrollTo(0, 99999));
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${OUT}/board-02-mine.png` });

  // photo of MY area: Forest tapped, Forest untapped, Island untapped, Sol Ring tapped,
  // Llanowar Elves newly cast (from hand) and tapped, Grizzly Bears newly cast
  await p.click('.bf-area.mine button[aria-label^="Update"]');
  await p.waitForSelector('.bp-cam');
  await p.evaluate(async () => {
    const layout = [['Forest', true], ['Forest', false], ['Island', false], ['Sol Ring', true], ['Llanowar Elves', true], ['Grizzly Bears', false]];
    const W = 2400, H = 1800;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.fillStyle = '#23422f'; x.fillRect(0, 0, W, H);
    for (let i = 0; i < 4000; i++) { x.fillStyle = `rgba(0,0,0,${Math.random() * 0.15})`; x.fillRect(Math.random() * W, Math.random() * H, 3, 3); }
    const load = (u) => new Promise((res) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => res(im); im.src = u; });
    const cw = 300, ch = cw * 88 / 63;
    for (let i = 0; i < layout.length; i++) {
      const [name, tapped] = layout[i];
      const im = await load(`https://cards.scryfall.io/normal/front/${encodeURIComponent(name)}.png`);
      const cx = 330 + (i % 3) * 760 + (Math.random() - 0.5) * 60, cy = 470 + Math.floor(i / 3) * 860 + (Math.random() - 0.5) * 60;
      x.save(); x.translate(cx, cy); x.rotate(((tapped ? 90 : 0) + (Math.random() - 0.5) * 10) * Math.PI / 180);
      x.shadowColor = 'rgba(0,0,0,.5)'; x.shadowBlur = 14; x.drawImage(im, -cw / 2, -ch / 2, cw, ch); x.restore();
    }
    const g = x.createRadialGradient(W * 0.7, H * 0.3, 0, W * 0.7, H * 0.3, 700); g.addColorStop(0, 'rgba(255,250,235,.35)'); g.addColorStop(1, 'rgba(255,250,235,0)');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'board.jpg', { type: 'image/jpeg' }));
    const inp = document.querySelector('.bp-cam input[type=file]');
    inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await p.waitForSelector('.bp-item', { timeout: 60000 });
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${OUT}/board-03-review.png` });
  const review = await p.$$eval('.bp-item', (els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
  console.log('review:\n  ' + review.join('\n  '));
  await p.evaluate(() => document.querySelector('.bp-screen').scrollTo(0, 99999));
  await p.waitForTimeout(300);
  await p.screenshot({ path: `${OUT}/board-04-review-list.png` });
  await p.click('.bp-apply button');
  await p.waitForTimeout(800);
  const mine = await p.evaluate(async () => { const s = await import('/src/store.ts'); const g = s.getGame(); const m = g.players.find((x) => x.isMe); return { bf: m.battlefield.map((x) => `${x.name}${x.tapped ? '(T)' : ''}`).sort(), hand: m.hand.map((c) => c.name).sort() }; });
  console.log('after apply:', JSON.stringify(mine));
  await p.evaluate(() => document.querySelector('.scroll.grow').scrollTo(0, 99999));
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${OUT}/board-05-after.png` });
  // ---- whole-table photo: my cards at the bottom, Sam's (seat opposite) upside down at the top, a library card back on the right
  await p.click('.fab');
  await p.waitForTimeout(400);
  await p.click('text=Photo of the battlefield');
  await p.waitForSelector('.bp-cam');
  await p.evaluate(async () => {
    const W = 3000, H = 2600;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.fillStyle = '#2a2f3a'; x.fillRect(0, 0, W, H);
    for (let i = 0; i < 5000; i++) { x.fillStyle = `rgba(255,255,255,${Math.random() * 0.06})`; x.fillRect(Math.random() * W, Math.random() * H, 3, 3); }
    const load = (u) => new Promise((res) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => res(im); im.src = u; });
    const cw = 260, ch = cw * 88 / 63;
    const put = async (name, cx, cy, deg) => {
      const im = await load(`https://cards.scryfall.io/normal/front/${encodeURIComponent(name)}.png`);
      x.save(); x.translate(cx, cy); x.rotate((deg + (Math.random() - 0.5) * 8) * Math.PI / 180);
      x.shadowColor = 'rgba(0,0,0,.5)'; x.shadowBlur = 12; x.drawImage(im, -cw / 2, -ch / 2, cw, ch); x.restore();
    };
    // mine (bottom), all untapped except Forest #2
    const mine = [['Forest', 0], ['Forest', 0], ['Island', 0], ['Sol Ring', 0], ['Llanowar Elves', 0], ['Grizzly Bears', 0]];
    for (let i = 0; i < mine.length; i++) await put(mine[i][0], 450 + i * 400, 2200, mine[i][1]);
    // Sam (top, facing me → upside down); Craterhoof is new for Sam
    const sam = ['Island', 'Island', 'Island', 'Rhystic Study', 'Arcane Signet', 'Craterhoof Behemoth'];
    for (let i = 0; i < sam.length; i++) await put(sam[i], 2550 - i * 400, 400, 180);
    // a library: brown card back, right edge
    x.save(); x.translate(2800, 1300); x.rotate(Math.PI / 2);
    x.fillStyle = '#111'; x.fillRect(-cw / 2, -ch / 2, cw, ch);
    const gr = x.createRadialGradient(0, 0, 10, 0, 0, ch / 2); gr.addColorStop(0, '#b07a3a'); gr.addColorStop(1, '#6a3f1c');
    x.fillStyle = gr; x.fillRect(-cw / 2 + 12, -ch / 2 + 12, cw - 24, ch - 24); x.restore();
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'table.jpg', { type: 'image/jpeg' }));
    const inp = document.querySelector('.bp-cam input[type=file]');
    inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await p.waitForSelector('.bp-item', { timeout: 90000 });
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${OUT}/board-06-table-review.png` });
  const review2 = await p.$$eval('.bp-item', (els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
  console.log('table review:\n  ' + review2.join('\n  '));
  await p.click('.bp-apply button');
  await p.waitForTimeout(800);
  const table = await p.evaluate(async () => { const s = await import('/src/store.ts'); const g = s.getGame(); const f = (n) => g.players.find((x) => x.name === n).battlefield.map((x) => `${x.name}${x.tapped ? '(T)' : ''}`).sort(); return { me: f('Me'), sam: f('Sam'), alex: f('Alex').length, jo: f('Jo').length }; });
  console.log('after table apply:', JSON.stringify(table));
  const tableOk = table.sam.includes('Craterhoof Behemoth') && table.sam.length === 6 && !table.sam.includes('Island(T)') && table.me.length === 6 && table.alex === 4 && table.jo === 4;
  console.log('whole-table', tableOk ? 'ok' : 'WRONG');
  const want = ['Forest', 'Forest(T)', 'Grizzly Bears', 'Island', 'Llanowar Elves(T)', 'Sol Ring(T)'];
  const ok = tableOk && JSON.stringify(mine.bf) === JSON.stringify(want) && JSON.stringify(mine.hand) === JSON.stringify(['Counterspell', 'Harmonize']);
  const bad = errs.filter((e) => !/favicon|Failed to load resource/.test(e));
  console.log(ok && !bad.length ? 'PASS' : 'FAIL', JSON.stringify(bad));
  await b.close();
  process.exit(ok && !bad.length ? 0 : 1);
})();
