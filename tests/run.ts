import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { CARDS } from './fixtures';
import { primeCache } from '../src/data/scryfall';
import { newGame, draw, me, playFromHand, opponentPlay, passTurn, resolveCombat, nextPhase, keepHand, mulligan, stats, createToken, moveCard } from '../src/engine/game';
import { coach, planBlocks, mulliganAdvice, threats } from '../src/engine/coach';
import { parseCost, pay } from '../src/engine/mana';
import { info } from '../src/engine/cardinfo';
import { parseDecklist } from '../src/data/decks';
import { bestMatches, buildIndex } from '../src/vision/fuzzy';
import type { Deck } from '../src/types';
import { planSync, applySync, seatSideways, tableSeats, nearestSeat, seatIsSideways } from '../src/engine/boardsync';
import { parseCollectionText, parseCsv } from '../src/data/collection';
import { stats as deckStats, guide } from '../src/engine/deckanalysis';
import { buildQuery } from '../src/ui/screens/Search';

primeCache(CARDS);
let passed = 0;
const t = (name: string, fn: () => void) => { try { fn(); passed++; console.log('  ✓', name); } catch (e) { console.log('  ✗', name); throw e; } };

console.log('mana');
t('parse cost', () => {
  const c = parseCost('{2}{W}{W}');
  assert.equal(c.generic, 2); assert.equal(c.pips.length, 2);
  assert.deepEqual(parseCost('{X}{G/U}{2/W}').pips, [['G', 'U'], ['W']]);
});
t('pay with colour constraints', () => {
  const src = [
    { id: 'a', name: 'Forest', colors: ['G'] as any, amount: 1, isLand: true },
    { id: 'b', name: 'Island', colors: ['U'] as any, amount: 1, isLand: true },
    { id: 'c', name: 'Sol Ring', colors: ['C'] as any, amount: 2, isLand: false },
  ];
  assert.ok(pay(parseCost('{2}{G}{U}'), src));
  assert.equal(pay(parseCost('{U}{U}'), src), null);
  assert.equal(pay(parseCost('{3}{G}{U}'), src), null);
});

console.log('card info');
t('roles', () => {
  assert.ok(info('Cultivate').isRamp);
  assert.ok(info('Sol Ring').isRamp && info('Sol Ring').manaAmount === 2);
  assert.ok(info('Counterspell').isCounter);
  assert.ok(info('Swords to Plowshares').isRemoval);
  assert.ok(info('Wrath of God').isWipe);
  assert.ok(info('Harmonize').isDraw && info('Harmonize').drawCount === 3);
  assert.ok(info('Thornwood Falls').entersTapped);
  assert.ok(!info('Forest').entersTapped);
  assert.ok(info('Serra Angel').keywords.has('flying'));
  assert.ok(info('Beast Within').isRemoval && info('Beast Within').isInstantSpeed);
  assert.deepEqual(info('Birds of Paradise').manaColors.length, 5);
});

console.log('decklists');
t('parse moxfield style', () => {
  const { entries, commanders } = parseDecklist('Commander\n1 Tatyova, Benthic Druid\n\nDeck\n1 Sol Ring (C21) 263\n10x Forest\nIsland\n\nSideboard\n1 Hill Giant');
  assert.deepEqual(commanders, ['Tatyova, Benthic Druid']);
  assert.equal(entries.find((e) => e.name === 'Forest')!.qty, 10);
  assert.equal(entries.find((e) => e.name === 'Sol Ring')!.set, 'c21');
  assert.ok(!entries.some((e) => e.name === 'Hill Giant'));
});

t('moxfield export: commander alone in last block, split card slash', () => {
  const { entries, commanders } = parseDecklist('1 Sol Ring\n1 Dusk/Dawn\n2 Island\n2 Island\n\n1 Zinnia, Valley\'s Voice');
  assert.deepEqual(commanders, ["Zinnia, Valley's Voice"]);
  assert.ok(entries.some((e) => e.name === 'Dusk // Dawn'));
  assert.equal(entries.find((e) => e.name === 'Island')!.qty, 4);
  // a plain list with no blank line must not invent a commander
  assert.deepEqual(parseDecklist('1 Sol Ring\n1 Forest').commanders, []);
});

console.log('fuzzy OCR matching');
t('ocr errors', () => {
  const idx = buildIndex(CARDS.map((c) => c.name).concat(['Smothering Tithe', 'Swords of Doom', 'Sol Talisman']));
  assert.equal(bestMatches('Sw0rds to P1owshares', idx)[0].name, 'Swords to Plowshares');
  assert.equal(bestMatches('Smothering Tit', idx)[0].name, 'Smothering Tithe');
  assert.equal(bestMatches('C0unterspel', idx)[0].name, 'Counterspell');
  assert.equal(bestMatches('Tatyova Benthic Drnid', idx)[0].name, 'Tatyova, Benthic Druid');
});

const deck: Deck = {
  id: 'd', name: 'Test', commanders: ['Tatyova, Benthic Druid'], createdAt: 0, updatedAt: 0,
  entries: [
    { name: 'Tatyova, Benthic Druid', qty: 1 }, { name: 'Forest', qty: 18 }, { name: 'Island', qty: 16 }, { name: 'Command Tower', qty: 1 }, { name: 'Thornwood Falls', qty: 1 },
    ...['Sol Ring', 'Arcane Signet', 'Llanowar Elves', 'Cultivate', 'Counterspell', 'Rhystic Study', 'Grizzly Bears', 'Craterhoof Behemoth', 'Harmonize', 'Colossal Dreadmaw', 'Birds of Paradise', 'Beast Within'].map((name) => ({ name, qty: 1 })),
  ],
};

console.log('mulligan');
t('7 lands → mulligan; 3 lands + ramp → keep', () => {
  let g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'Opp', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  draw(g, Array(7).fill('Forest'));
  assert.equal(mulliganAdvice(g).title, 'Mulligan');
  mulligan(g);
  assert.equal(me(g).hand.length, 0);
  draw(g, ['Forest', 'Island', 'Command Tower', 'Sol Ring', 'Cultivate', 'Grizzly Bears', 'Rhystic Study']);
  const a = mulliganAdvice(g);
  assert.match(a.title, /Keep/);
  assert.equal(a.cardNames!.length, 1, 'bottoms one after a mulligan');
  keepHand(g, a.cardNames!);
  assert.equal(me(g).hand.length, 6);
});

console.log('turn coaching');
t('turn 1: play land then Sol Ring; hold Counterspell', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }, { name: 'B', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  draw(g, ['Forest', 'Island', 'Thornwood Falls', 'Sol Ring', 'Counterspell', 'Cultivate', 'Craterhoof Behemoth']);
  keepHand(g, []);
  g.phase = 'main1';
  const r = coach(g);
  const land = r.advice.find((a) => a.kind === 'land')!;
  assert.ok(land, 'recommends a land');
  assert.notEqual(land.title, 'Play Thornwood Falls', 'avoids tapped land when it wants to cast');
  const casts = r.advice.filter((a) => a.kind === 'cast').map((a) => a.title);
  assert.ok(casts.some((c) => c.includes('Sol Ring')), 'casts Sol Ring: ' + casts.join('|'));
  assert.ok(!casts.some((c) => c.includes('Counterspell')), 'does not cast Counterspell main phase');
  assert.ok(r.advice.some((a) => a.kind === 'hold' && a.title.includes('Counterspell')));
});
t('turn 3: Cultivate before creatures; commander considered with mana', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  draw(g, ['Forest', 'Island', 'Forest', 'Cultivate', 'Grizzly Bears', 'Harmonize']);
  keepHand(g, []);
  g.phase = 'main1';
  for (const iid of me(g).hand.filter((c) => c.name !== 'Cultivate' && c.name !== 'Grizzly Bears' && c.name !== 'Harmonize').map((c) => c.iid).slice(0, 2)) { playFromHand(g, iid); me(g).landsPlayedThisTurn = 0; }
  me(g).battlefield.forEach((x) => (x.summoningSick = false));
  const r = coach(g);
  const casts = r.advice.filter((a) => a.kind === 'cast').map((a) => a.title);
  assert.ok(casts[0].includes('Cultivate'), 'ramp first: ' + casts.join('|'));
});
t('board wipe recommended when behind, not when ahead', () => {
  const d2: Deck = { ...deck, entries: [...deck.entries, { name: 'Wrath of God', qty: 1 }, { name: 'Plains', qty: 4 }] };
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }], deck: d2, startingLife: 40, firstIdx: 0 });
  draw(g, ['Wrath of God']);
  keepHand(g, []);
  g.phase = 'main1';
  for (const n of ['Plains', 'Plains', 'Plains', 'Plains']) opponentPlay(g, me(g).id, n);
  me(g).landsPlayedThisTurn = 1;
  const opp = g.players[1];
  for (const n of ['Colossal Dreadmaw', 'Colossal Dreadmaw', 'Serra Angel']) opponentPlay(g, opp.id, n);
  let casts = coach(g).advice.filter((a) => a.kind === 'cast').map((a) => a.title);
  assert.ok(casts.some((c) => c.includes('Wrath')), 'wipe when behind: ' + casts.join('|'));
  opp.battlefield = [];
  for (const n of ['Colossal Dreadmaw', 'Serra Angel', 'Craterhoof Behemoth']) opponentPlay(g, me(g).id, n);
  casts = coach(g).advice.filter((a) => a.kind === 'cast').map((a) => a.title);
  assert.ok(!casts.some((c) => c.includes('Wrath')), 'no wipe when ahead: ' + casts.join('|'));
});

console.log('combat');
t('attack plan: flyer evades ground blockers, lethal detection', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }, { name: 'B', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  keepHand(g, []);
  g.phase = 'combat';
  opponentPlay(g, me(g).id, 'Serra Angel');
  opponentPlay(g, me(g).id, 'Grizzly Bears');
  me(g).battlefield.forEach((x) => (x.summoningSick = false));
  const A = g.players[1], B = g.players[2];
  opponentPlay(g, A.id, 'Colossal Dreadmaw');
  B.life = 4;
  const r = coach(g);
  const plan = r.attack!;
  assert.equal(plan.lethalOn, B.id, 'finds lethal on B (4 life) with 4-power flyer + unblocked bear');
  assert.ok(r.advice[0].kind === 'win');
  resolveCombat(g, me(g).id, plan.assignments.map((a) => ({ iid: a.iid, target: a.target })));
  assert.ok(B.eliminated);
  const angel = me(g).battlefield.find((x) => x.name === 'Serra Angel')!;
  assert.equal(angel.tapped, false, 'vigilance keeps angel untapped');
});
t('commander damage tracked', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  keepHand(g, []);
  const c = me(g).command[0];
  playFromHand(g, c.iid);
  assert.equal(me(g).commanderCasts['Tatyova, Benthic Druid'], 1);
  const t = me(g).battlefield.find((x) => x.isCommander)!;
  t.summoningSick = false;
  resolveCombat(g, me(g).id, [{ iid: t.iid, target: g.players[1].id }]);
  assert.equal(g.players[1].cmdDamage[me(g).id], 3);
  assert.equal(g.players[1].life, 37);
  moveCard(g, t.iid, 'command');
  assert.equal(me(g).command.length, 1);
  const r = coach(g);
  assert.ok(true, String(r.headline));
});
t('block planner: chump only when lethal', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }], deck, startingLife: 40, firstIdx: 1 });
  keepHand(g, []);
  opponentPlay(g, me(g).id, 'Grizzly Bears');
  opponentPlay(g, me(g).id, 'Llanowar Elves');
  const A = g.players[1];
  opponentPlay(g, A.id, 'Hill Giant');
  createToken(g, A.id, { name: 'Goblin', power: 1, toughness: 1, types: 'Creature — Goblin' });
  const ids = A.battlefield.map((x) => x.iid);
  let p = planBlocks(g, ids);
  const goblin = p.blocks.find((b) => b.attackerName === 'Goblin')!;
  assert.equal(goblin.blockerName, 'Grizzly Bears', 'bear eats the goblin');
  assert.equal(p.blocks.find((b) => b.attackerName === 'Hill Giant')!.blockerIid, undefined, 'no chump at 40 life');
  me(g).life = 3;
  p = planBlocks(g, ids);
  assert.ok(p.blocks.every((b) => b.blockerIid), 'chumps when facing lethal');
});
t('turn passing untaps and clears summoning sickness', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  keepHand(g, []);
  opponentPlay(g, me(g).id, 'Grizzly Bears');
  const b = me(g).battlefield[0];
  b.tapped = true;
  passTurn(g); // A
  assert.equal(b.tapped, true);
  passTurn(g); // me
  assert.equal(b.tapped, false);
  assert.equal(b.summoningSick, false);
  assert.equal(g.turn, 2);
  nextPhase(g);
  assert.equal(g.phase, 'draw');
});
t('threat ranking', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }, { name: 'B', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  opponentPlay(g, g.players[1].id, 'Craterhoof Behemoth');
  opponentPlay(g, g.players[2].id, 'Llanowar Elves');
  const th = threats(g);
  assert.equal(th[0].name, 'A');
  assert.equal(th[0].topThreat!.name, 'Craterhoof Behemoth');
  const st = stats(g.players[1].battlefield[0]);
  assert.equal(st.p, 5);
});
console.log('board photo sync');
t('seats: left/right players are sideways', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'L', isMe: false }, { name: 'X', isMe: false }, { name: 'R', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  assert.deepEqual(g.players.map((p) => seatSideways(g, p.id)), [false, true, false, true]);
});
t('photo: tap changes, duplicates, new cards from hand, unseen kept', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  draw(g, ['Forest', 'Forest', 'Llanowar Elves', 'Sol Ring']);
  const my = me(g);
  for (const c of [...my.hand].filter((c) => c.name === 'Forest')) playFromHand(g, c.iid);
  playFromHand(g, my.hand.find((c) => c.name === 'Sol Ring')!.iid);
  my.battlefield[0].tapped = true; // one Forest tapped
  // photo: two forests (one sideways), Elves (new, from hand, upright); Sol Ring hidden; one unknown card
  const plan = planSync(g, my.id, [
    { id: 0, name: 'Forest', landscape: true }, { id: 1, name: 'Forest', landscape: false },
    { id: 2, name: 'Llanowar Elves', landscape: false }, { id: 3, landscape: false },
  ], false);
  assert.deepEqual(plan.items.map((i) => i.kind), ['same', 'same', 'new', 'unknown']);
  assert.equal(plan.items[2].source, 'hand');
  assert.deepEqual(plan.missing.map((m) => [m.name, m.action]), [['Sol Ring', 'keep']]);
  applySync(g, plan);
  assert.equal(my.hand.length, 0);
  assert.ok(my.battlefield.some((b) => b.name === 'Llanowar Elves' && !b.tapped));
  assert.ok(my.battlefield.some((b) => b.name === 'Sol Ring'));
  // next photo: everything untapped, Sol Ring to graveyard
  const p2 = planSync(g, my.id, [{ id: 0, name: 'Forest', landscape: false }, { id: 1, name: 'Forest', landscape: false }, { id: 2, name: 'Llanowar Elves', landscape: true }], false);
  assert.deepEqual(p2.items.map((i) => i.kind).sort(), ['same', 'tap', 'untap']);
  p2.missing[0].action = 'graveyard';
  applySync(g, p2);
  assert.ok(my.battlefield.every((b) => b.name !== 'Forest' || !b.tapped));
  assert.ok(my.battlefield.find((b) => b.name === 'Llanowar Elves')!.tapped);
  assert.ok(my.graveyard.some((c) => c.name === 'Sol Ring'));
});
t('photo: opponent on my left — sideways means untapped', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'L', isMe: false }, { name: 'X', isMe: false }, { name: 'R', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  const L = g.players[1];
  const side = seatSideways(g, L.id);
  const plan = planSync(g, L.id, [{ id: 0, name: 'Grizzly Bears', landscape: true }, { id: 1, name: 'Forest', landscape: false }], side);
  applySync(g, plan);
  assert.equal(L.battlefield.find((b) => b.name === 'Grizzly Bears')!.tapped, false);
  assert.equal(L.battlefield.find((b) => b.name === 'Forest')!.tapped, true);
  assert.equal(L.handCount, 5);
});
console.log('mana: filter lands, X spells, turn order');
t('Ferrous Lake: one land is 1 colourless, not blue/red', () => {
  const src = (id: string, n: string) => { const i = info(n); return { id, name: n, colors: i.manaAmount ? i.manaColors : [], amount: i.manaAmount, isLand: true, filter: i.manaFilter }; };
  const lake = src('a', 'Ferrous Lake');
  assert.deepEqual(info('Ferrous Lake').manaColors, ['C']);
  assert.equal(pay(parseCost('{U}'), [lake]), null, 'a lone filter land cannot make blue');
  assert.ok(pay(parseCost('{1}'), [lake]));
  const two = [lake, src('b', 'Ferrous Lake')];
  assert.ok(pay(parseCost('{U}{R}'), two), 'two lakes: one pays the other → UR');
  assert.equal(pay(parseCost('{U}{U}'), two), null, 'two lakes cannot make UU');
  assert.equal(pay(parseCost('{2}{U}'), two), null, 'filtering costs a mana');
  const bluffs = [src('c', 'Cascade Bluffs'), src('d', 'Island')];
  assert.ok(pay(parseCost('{R}{R}'), bluffs), 'Shadowmoor filter: Island pays {U/R} → RR');
});
t('coach never suggests uncastable or X=0 spells', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  draw(g, ['Pull from Tomorrow', 'Ferrous Lake', 'Grizzly Bears', 'Harmonize', 'Island', 'Island', 'Cultivate']);
  keepHand(g, []);
  const lake = me(g).hand.find((c) => c.name === 'Ferrous Lake')!;
  playFromHand(g, lake.iid);
  g.phase = 'main1';
  let r = coach(g);
  assert.ok(!r.advice.some((a) => a.kind === 'cast' && /Pull from Tomorrow/.test(a.title)), r.advice.map((a) => a.title).join('|'));
  // with 3 Islands + lake: X = 2 (UU + 2)
  for (let k = 0; k < 3; k++) { me(g).battlefield.push({ iid: 'i' + k, name: 'Island', tapped: false, summoningSick: false, counters: {}, enteredTurn: 0 } as any); }
  me(g).landsPlayedThisTurn = 1;
  r = coach(g);
  const pull = r.advice.find((a) => /Pull from Tomorrow/.test(a.title));
  assert.ok(pull && /X = 2/.test(pull.title), r.advice.map((a) => a.title).join('|'));
});
t('turn order: draw first, nothing else planned before the draw', () => {
  const g = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }, { name: 'B', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  draw(g, ['Forest', 'Island', 'Sol Ring', 'Harmonize', 'Grizzly Bears', 'Cultivate', 'Counterspell']);
  keepHand(g, []);
  assert.equal(g.phase, 'upkeep', 'multiplayer: the first player still draws');
  let r = coach(g);
  assert.equal(r.advice[0].kind, 'draw');
  assert.ok(!r.advice.some((a) => a.kind === 'cast' || a.kind === 'land' || a.kind === 'attack'), r.advice.map((a) => a.title).join('|'));
  draw(g, ['Forest']);
  assert.equal(g.phase, 'main1');
  r = coach(g);
  assert.ok(r.advice.some((a) => a.kind === 'land') && !r.advice.some((a) => a.kind === 'draw' && /Draw for turn/.test(a.title)));
  const g2 = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  draw(g2, ['Forest', 'Island', 'Sol Ring', 'Harmonize', 'Grizzly Bears', 'Cultivate', 'Counterspell']);
  keepHand(g2, []);
  assert.equal(g2.phase, 'main1', 'two-player: the starting player skips the first draw');
});

console.log('collection import');
t('ManaBox-style CSV', () => {
  const csv = 'Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Condition,Language,Purchase price currency\n"Atraxa, Praetors\' Voice",2X2,Double Masters 2022,190,foil,mythic,1,1,0000579f-7b35-4ed3-b44c-db2a538066fe,12.5,false,false,near_mint,en,USD\nSol Ring,C21,Commander 2021,263,normal,uncommon,3,2,def-456,1,false,false,lightly_played,de,USD';
  const r = parseCollectionText(csv);
  assert.equal(r.length, 2);
  assert.equal(r[0].name, "Atraxa, Praetors' Voice");
  assert.equal(r[0].finish, 'foil'); assert.equal(r[0].set, '2x2'); assert.equal(r[0].collector, '190'); assert.equal(r[0].id, '0000579f-7b35-4ed3-b44c-db2a538066fe');
  assert.equal(r[1].qty, 3); assert.equal(r[1].finish, 'nonfoil'); assert.equal(r[1].condition, 'LP'); assert.equal(r[1].lang, 'de');
});
t('plain list lines', () => {
  const r = parseCollectionText('4 Sol Ring (C21) 263 *F*\n1x Island\nCounterspell');
  assert.deepEqual(r.map((x) => [x.qty, x.name, x.set, x.collector, x.finish]), [[4, 'Sol Ring', 'c21', '263', 'foil'], [1, 'Island', undefined, undefined, 'nonfoil'], [1, 'Counterspell', undefined, undefined, 'nonfoil']]);
});
t('csv quoting & separators', () => {
  assert.deepEqual(parseCsv('a;b\n"x;y";"he said ""hi"""'), [['a', 'b'], ['x;y', 'he said "hi"']]);
});

console.log('search & deck analysis');
t('search query builder', () => {
  const f = { formats: ['commander'], colors: ['G', 'U'], colorMode: '<=' as const, identity: true, types: ['Creature'], rarity: ['rare', 'mythic'], mvMin: '2', mvMax: '', priceMin: '', priceMax: '5', oracle: 'draw a card', keyword: '', artist: '', set: '', lang: 'en' };
  assert.equal(buildQuery('elf', f), 'elf f:commander id<=gu t:creature (r:rare OR r:mythic) mv>=2 usd<=5 o:"draw a card" lang:en');
});
t('deck stats & guide', () => {
  const s = deckStats(deck);
  assert.equal(s.total, 49);
  assert.equal(s.lands, 36);
  const nonland = s.curve.reduce((a, c) => a + Object.values(c).reduce((x, y) => x + y, 0), 0);
  assert.equal(nonland, 13);
  assert.ok(s.roles.ramp >= 4 && s.roles.draw >= 2 && s.roles.counters >= 1, JSON.stringify(s.roles));
  const g = guide(deck);
  assert.ok(g.summary.length && g.plan.length === 3 && g.mulligan.length);
  assert.ok(g.warnings.some((w) => /removal/i.test(w)), g.warnings.join('|'));
});
t('whole-table photo: seats and card owners', () => {
  const g4 = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }, { name: 'B', isMe: false }, { name: 'C', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  const [m, a, b, c] = g4.players.map((p) => p.id);
  const s = tableSeats(g4);
  assert.deepEqual([s[m], s[a], s[b], s[c]], [0, 90, 180, 270]);
  assert.ok(!seatIsSideways(s[m]) && seatIsSideways(s[a]) && !seatIsSideways(s[b]) && seatIsSideways(s[c]));
  // a row along the bottom of a landscape photo is mine, even at the corners
  for (const u of [0.12, 0.5, 0.88]) assert.equal(nearestSeat(s, u, 0.88, 4 / 3), m);
  for (const u of [0.12, 0.88]) assert.equal(nearestSeat(s, u, 0.12, 4 / 3), b);
  assert.equal(nearestSeat(s, 0.05, 0.5, 4 / 3), a);
  assert.equal(nearestSeat(s, 0.95, 0.5, 4 / 3), c);
  // two players: across the table; a quarter turn moves everyone round
  const g2 = newGame({ players: [{ name: 'Me', isMe: true }, { name: 'A', isMe: false }], deck, startingLife: 40, firstIdx: 0 });
  const s2 = tableSeats(g2, 1);
  assert.deepEqual(Object.values(s2), [90, 270]);
  assert.equal(nearestSeat(s2, 0.1, 0.9, 1), g2.players[0].id);
});
console.log(`\n${passed} tests passed`);
