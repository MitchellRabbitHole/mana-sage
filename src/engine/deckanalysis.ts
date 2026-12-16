/**
 * Deck statistics and a written strategy guide, generated from oracle text
 * with rules (no AI). Used by the deck's Stats and Guide tabs.
 */
import type { CardData, Deck } from '../types';
import { info, type CardInfo } from './cardinfo';
import { cachedById, cachedCard } from '../data/scryfall';

export const COLORS = ['W', 'U', 'B', 'R', 'G'] as const;
export const COLOR_NAME: Record<string, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless', M: 'Multicolor' };
export const COLOR_HEX: Record<string, string> = { W: '#f3e6b4', U: '#5aa9e6', B: '#8a7f99', R: '#e0605e', G: '#4cc38a', C: '#b9bcc6', M: '#d9b45a' };

export interface Row { name: string; qty: number; card?: CardData; i: CardInfo; commander: boolean }

export function rows(deck: Deck): Row[] {
  return deck.entries.map((e) => {
    const card = cachedById(e.cardId) ?? cachedCard(e.name);
    return { name: e.name, qty: e.qty, card, i: info(e.name, card), commander: deck.commanders.includes(e.name) };
  });
}

// ───────────────────────── statistics ─────────────────────────
export interface DeckStatsData {
  total: number;
  /** curve[mv][colorKey] = count (non-land cards). colorKey: W U B R G C M */
  curve: Record<string, number>[];
  colorCards: Record<string, number>;
  pips: Record<string, number>;
  generic: number;
  production: Record<string, number>; // sources per colour (lands + rocks + dorks)
  types: Record<string, number>;
  avgMv: number;
  totalMv: number;
  lands: number;
  value: number;
  priced: number;
  roles: { ramp: number; draw: number; removal: number; wipes: number; counters: number; tutors: number; protection: number; recursion: number };
}

const TYPE_ORDER = ['Creature', 'Planeswalker', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Battle', 'Land'];

export function stats(deck: Deck): DeckStatsData {
  const curve = Array.from({ length: 8 }, () => ({} as Record<string, number>));
  const colorCards: Record<string, number> = {};
  const pips: Record<string, number> = {};
  const production: Record<string, number> = {};
  const types: Record<string, number> = {};
  const roles = { ramp: 0, draw: 0, removal: 0, wipes: 0, counters: 0, tutors: 0, protection: 0, recursion: 0 };
  let total = 0, mvSum = 0, nonland = 0, lands = 0, value = 0, priced = 0, generic = 0;
  for (const r of rows(deck)) {
    total += r.qty;
    if (!r.card) continue;
    const i = r.i;
    const p = r.card.prices?.usd ?? r.card.prices?.usd_foil;
    if (p) { value += p * r.qty; priced += r.qty; }
    const front = r.card.type_line.split(' // ')[0];
    const t = TYPE_ORDER.find((x) => front.includes(x)) ?? 'Other';
    types[t] = (types[t] ?? 0) + r.qty;
    // mana production
    if (i.isManaSource || i.isLand) for (const c of new Set(r.card.produced_mana ?? i.manaColors)) production[c] = (production[c] ?? 0) + r.qty;
    if (i.isLand) { lands += r.qty; continue; }
    nonland += r.qty;
    mvSum += r.card.cmc * r.qty;
    const key = r.card.colors.length > 1 ? 'M' : r.card.colors[0] ?? 'C';
    const b = curve[Math.min(7, Math.floor(r.card.cmc))];
    b[key] = (b[key] ?? 0) + r.qty;
    colorCards[key] = (colorCards[key] ?? 0) + r.qty;
    for (const sym of (r.card.mana_cost.match(/\{[^}]+\}/g) ?? [])) {
      const s = sym.slice(1, -1);
      if (/^\d+$/.test(s)) generic += Number(s) * r.qty;
      for (const c of COLORS) if (s.includes(c)) pips[c] = (pips[c] ?? 0) + r.qty;
    }
    if (i.isRamp) roles.ramp += r.qty;
    if (i.isDraw || i.activatedDraw) roles.draw += r.qty;
    if (i.isRemoval) roles.removal += r.qty;
    if (i.isWipe) roles.wipes += r.qty;
    if (i.isCounter) roles.counters += r.qty;
    if (i.isTutor) roles.tutors += r.qty;
    if (i.isProtection) roles.protection += r.qty;
    if (i.isRecursion) roles.recursion += r.qty;
  }
  return { total, curve, colorCards, pips, generic, production, types, avgMv: nonland ? mvSum / nonland : 0, totalMv: mvSum, lands, value, priced, roles };
}

// ───────────────────────── strategy guide ─────────────────────────
interface Theme { id: string; label: string; test: (r: Row) => boolean; tip: string; payoff?: (r: Row) => boolean }

const has = (r: Row, re: RegExp) => re.test(r.i.text.toLowerCase()) || re.test((r.card?.type_line ?? '').toLowerCase());

const THEMES: Theme[] = [
  { id: 'tokens', label: 'Tokens / go-wide', test: (r) => has(r, /create[^.]*token/), payoff: (r) => has(r, /creatures you control get|for each creature you control|whenever a creature (token )?enters/), tip: 'Build a wide board, then turn it into damage with anthems or a mass pump. Wide boards fold to wipes — keep protection up before going all-in.' },
  { id: 'counters', label: '+1/+1 counters', test: (r) => has(r, /\+1\/\+1 counter/), payoff: (r) => has(r, /(double|twice that many|additional) .*counter|proliferate/), tip: 'Spread counters early; proliferate and doublers turn a modest board into a lethal one. Prioritise keeping your counter engines alive.' },
  { id: 'aristocrats', label: 'Sacrifice / aristocrats', test: (r) => has(r, /sacrifice (a|another|an?) (creature|artifact|permanent)|whenever (a|another) creature (you control )?dies/), payoff: (r) => has(r, /whenever (a|another) creature (you control )?dies|loses? \d+ life/), tip: 'Use sacrifice outlets to answer removal and steal value: drain triggers add up over a long game. Recursion lets you loop your best creatures.' },
  { id: 'graveyard', label: 'Graveyard / reanimator', test: (r) => has(r, /from (a|your) graveyard|mill|return target creature card|surveil|flashback|escape|unearth/), payoff: (r) => has(r, /return .* from your graveyard to the battlefield/), tip: 'Fill your graveyard early and treat it as a second hand. Watch out for graveyard hate — spread threats between the board and the yard.' },
  { id: 'spells', label: 'Spellslinger', test: (r) => r.i.types.has('instant') || r.i.types.has('sorcery'), payoff: (r) => has(r, /whenever you cast an? (instant|sorcery|noncreature)|magecraft|prowess/), tip: 'Chain cheap spells through your payoffs in one big turn. Keep a counterspell up during opponents\' turns.' },
  { id: 'artifacts', label: 'Artifacts', test: (r) => r.i.types.has('artifact'), payoff: (r) => has(r, /whenever (an|another) artifact|for each artifact|artifact spells? you cast|affinity|improvise/), tip: 'Cheap artifacts power your payoffs and ramp. Artifact wipes hurt you badly — hold back a couple of threats.' },
  { id: 'enchantments', label: 'Enchantments / auras', test: (r) => r.i.types.has('enchantment'), payoff: (r) => has(r, /whenever (an|another) enchantment|enchantment spell|constellation|for each aura/), tip: 'Enchantments stick around through creature wipes; build value with them and keep enchantment removal in mind from opponents.' },
  { id: 'lifegain', label: 'Lifegain', test: (r) => r.i.isLifegain, payoff: (r) => has(r, /whenever you gain life/), tip: 'Make life gain trigger many times per turn; your life total is also a resource for pay-life effects.' },
  { id: 'landfall', label: 'Landfall / lands', test: (r) => has(r, /landfall|whenever a land enters|play an additional land|lands? you control/), payoff: (r) => has(r, /landfall|whenever a land enters/), tip: 'Fetch lands and extra land drops double your landfall triggers. Sequence ramp before payoffs only when it does not cost you a trigger.' },
  { id: 'voltron', label: 'Voltron (equipment & auras)', test: (r) => has(r, /equip|enchant creature|equipped creature/), payoff: (r) => has(r, /equipped creature|enchanted creature/), tip: 'Suit up one threat (usually your commander) and win through commander damage. Protection pieces are as important as the equipment.' },
  { id: 'blink', label: 'Blink / ETB value', test: (r) => r.i.hasETB || has(r, /exile .* then return|return (it|that card) to the battlefield/), payoff: (r) => has(r, /exile (another )?target (creature|permanent) you control.*return/), tip: 'Re-use enters-the-battlefield effects with blink. Flicker your creatures in response to removal.' },
  { id: 'combat', label: 'Combat & extra combats', test: (r) => has(r, /additional combat|double strike|whenever .* attacks|haste/), payoff: (r) => has(r, /additional combat/), tip: 'Attack the player who can least punish you back; extra combats make even a small board lethal.' },
  { id: 'drain', label: 'Burn / life drain', test: (r) => has(r, /each opponent loses|deals? \d+ damage to each opponent|damage to any target/), payoff: (r) => has(r, /each opponent loses|to each opponent/), tip: 'Damage to each opponent ignores blockers — great against creature-heavy tables. Count life totals to find the turn you can drain out.' },
  { id: 'control', label: 'Control & stax', test: (r) => r.i.isCounter || r.i.isStax || r.i.isWipe, tip: 'Answer only what threatens you; let opponents spend resources on each other. Win late with a resilient finisher.' },
];

export interface Guide {
  summary: string[];
  themes: { label: string; count: number; examples: string[]; tip: string }[];
  plan: { phase: string; text: string }[];
  wincons: { name: string; why: string }[];
  keyCards: { name: string; why: string }[];
  mulligan: string[];
  warnings: string[];
  tips: string[];
}

function hyperAtLeast(N: number, K: number, n: number, k: number) {
  // P(X >= k), X ~ Hypergeometric(N population, K successes, n draws)
  const C = (a: number, b: number) => { if (b < 0 || b > a) return 0; let r = 1; for (let i = 1; i <= b; i++) r = (r * (a - b + i)) / i; return r; };
  let p = 0;
  for (let x = k; x <= Math.min(n, K); x++) p += (C(K, x) * C(N - K, n - x)) / C(N, n);
  return p;
}

export function guide(deck: Deck): Guide {
  const R = rows(deck).filter((r) => r.card);
  const s = stats(deck);
  const cmd = R.filter((r) => r.commander);
  const nonCmd = R.filter((r) => !r.commander);
  const cmdText = cmd.map((r) => r.i.text.toLowerCase()).join(' ');
  const identity = [...new Set(R.flatMap((r) => r.card!.color_identity))].sort((a, b) => 'WUBRG'.indexOf(a) - 'WUBRG'.indexOf(b));
  const pct = (x: number) => `${Math.round(x * 100)}%`;

  // themes, weighted by payoffs and by the commander's own text
  const scored = THEMES.map((t) => {
    const hits = nonCmd.filter(t.test);
    const pay = t.payoff ? nonCmd.filter(t.payoff).length : 0;
    const cmdBoost = cmd.some(t.test) || cmd.some((r) => t.payoff?.(r)) ? 8 : 0;
    const count = hits.reduce((a, r) => a + r.qty, 0);
    const base = t.id === 'spells' || t.id === 'artifacts' || t.id === 'enchantments' ? count * 0.5 : count;
    return { t, count, score: base + pay * 2 + cmdBoost, examples: [...hits].sort((a, b) => (t.payoff?.(b) ? 1 : 0) - (t.payoff?.(a) ? 1 : 0)).slice(0, 4).map((r) => r.name) };
  }).filter((x) => x.count >= 5).sort((a, b) => b.score - a.score).slice(0, 4);

  // typal
  const sub = new Map<string, number>();
  for (const r of R) {
    if (!r.i.isCreature) continue;
    const st = r.card!.type_line.split('—')[1];
    st?.split(/\s+/).filter(Boolean).forEach((x) => sub.set(x, (sub.get(x) ?? 0) + r.qty));
  }
  const tribe = [...sub.entries()].sort((a, b) => b[1] - a[1])[0];
  const typal = tribe && tribe[1] >= 10 ? tribe : null;

  const speed = s.avgMv < 2.6 ? 'fast' : s.avgMv < 3.3 ? 'midrange' : 'slow, high-impact';
  const summary: string[] = [];
  summary.push(`${cmd.map((r) => r.name).join(' & ') || 'No commander set'} · ${identity.map((c) => COLOR_NAME[c]).join('/') || 'Colorless'} · ${s.total} cards`);
  summary.push(`A ${speed} deck (average mana value ${s.avgMv.toFixed(2)}) with ${s.lands} lands and ${s.roles.ramp} ramp pieces.`);
  if (scored.length) summary.push(`Main plan: ${scored.slice(0, 2).map((x) => x.t.label.toLowerCase()).join(' + ')}${typal ? `, with a ${typal[0]} typal core (${typal[1]} creatures)` : ''}.`);
  else if (typal) summary.push(`A ${typal[0]} typal deck (${typal[1]} creatures).`);
  if (s.value) summary.push(`Estimated value $${s.value.toFixed(2)} (TCGplayer market, ${s.priced}/${s.total} cards priced).`);

  // win conditions
  const wc: { name: string; why: string; score: number }[] = [];
  for (const r of R) {
    const t = r.i.text.toLowerCase();
    let why = '', score = 0;
    if (/you win the game|loses the game/.test(t)) { why = 'Alternate win condition'; score = 10; }
    else if (/creatures you control get \+\d|creatures you control gain .*trample/.test(t) && r.i.cmc >= 5) { why = 'Mass pump — turns a wide board into lethal'; score = 9; }
    else if (/additional combat/.test(t)) { why = 'Extra combat'; score = 7; }
    else if (/each opponent loses|damage to each opponent/.test(t) && r.i.isEngine) { why = 'Repeatable drain'; score = 6; }
    else if (r.i.isWincon) { why = 'Game-ending threat'; score = 6; }
    else if (r.i.isCreature && r.i.power >= 6) { why = `Big threat (${r.i.power} power)`; score = 3 + r.i.power / 3; }
    if (r.commander && (scored.some((x) => x.t.id === 'voltron') || r.i.power >= 5)) { why ||= 'Commander damage (21) threat'; score += 2; }
    if (why) wc.push({ name: r.name, why, score });
  }
  const wincons = wc.sort((a, b) => b.score - a.score).slice(0, 6);

  // key cards
  const kc: { name: string; why: string; score: number }[] = [];
  for (const r of nonCmd) {
    const i = r.i;
    const parts: string[] = [];
    let sc = 0;
    if (i.isDraw && i.isEngine) { parts.push('repeatable card draw'); sc += 5; }
    if (i.isTutor) { parts.push('tutor'); sc += 4; }
    if (i.isWipe) { parts.push('board wipe'); sc += 3; }
    if (i.isRamp && i.cmc <= 2) { parts.push('cheap ramp'); sc += 3; }
    if (i.isProtection) { parts.push('protection'); sc += 2; }
    if (scored.some((x) => x.t.payoff?.(r))) { parts.push(`${scored.find((x) => x.t.payoff?.(r))!.t.label.toLowerCase()} payoff`); sc += 4; }
    if (sc) kc.push({ name: r.name, why: parts.join(', '), score: sc });
  }
  const keyCards = kc.sort((a, b) => b.score - a.score).slice(0, 8);

  // game plan by phase
  const cheapRamp = nonCmd.filter((r) => r.i.isRamp && r.i.cmc <= 2).map((r) => r.name);
  const engines = nonCmd.filter((r) => r.i.isEngine && (r.i.isDraw || r.i.isTokenMaker || scored.some((x) => x.t.payoff?.(r)))).map((r) => r.name);
  const cmdMv = cmd[0]?.card?.cmc ?? 0;
  const plan = [
    { phase: 'Turns 1–3', text: `Make every land drop and ramp${cheapRamp.length ? ` (${cheapRamp.slice(0, 3).join(', ')}${cheapRamp.length > 3 ? '…' : ''})` : ''}. ${cmd.length && cmdMv <= 4 ? `Your commander costs ${cmdMv} — cast it on curve if the table is quiet.` : ''}`.trim() },
    { phase: 'Turns 4–6', text: `${cmd.length && cmdMv > 4 ? `Land your commander (${cmdMv} mana) and ` : ''}deploy engines before threats${engines.length ? ` — ${engines.slice(0, 3).join(', ')}` : ''}. ${scored[0] ? scored[0].t.tip.split('.')[0] + '.' : ''}`.trim() },
    { phase: 'Late game', text: wincons.length ? `Close with ${wincons.slice(0, 3).map((w) => w.name).join(', ')}. Hold back a wipe or protection when you go for it.` : 'Grind value with your engines and pick off the biggest threat each turn.' },
  ];

  // mulligan
  const N = s.total - cmd.reduce((a, r) => a + r.qty, 0);
  const p3 = hyperAtLeast(N, s.lands, 7, 3);
  const p25 = hyperAtLeast(N, s.lands, 7, 2) - hyperAtLeast(N, s.lands, 7, 6);
  const mulligan = [
    `${pct(p3)} of opening hands have 3+ lands; ${pct(p25)} have 2–5 lands.`,
    `Keep: 3–4 lands with ramp or card draw${cheapRamp.length ? ` (e.g. ${cheapRamp.slice(0, 2).join(', ')})` : ''}. Two lands is fine with two cheap ramp pieces.`,
    'Mulligan: 0–1 or 6–7 lands, or hands with nothing to cast before turn 4.',
  ];

  // warnings
  const warnings: string[] = [];
  const want = (v: number, lo: number, label: string, why: string) => v < lo && warnings.push(`Only ${v} ${label} (aim for ${lo}+): ${why}`);
  want(s.lands, 33, 'lands', 'you will miss land drops');
  want(s.roles.ramp, 9, 'ramp pieces', 'you will fall behind on mana');
  want(s.roles.draw, 9, 'card-draw sources', 'you will run out of gas');
  want(s.roles.removal, 7, 'targeted removal spells', 'you cannot answer key threats');
  want(s.roles.wipes, 2, 'board wipes', 'you have no reset button when behind');
  if (s.avgMv > 3.6) warnings.push(`High curve (average ${s.avgMv.toFixed(2)}): add ramp or trim 6+ drops.`);
  const pipTotal = Object.values(s.pips).reduce((a, b) => a + b, 0);
  const srcTotal = identity.reduce((a, c) => a + (s.production[c] ?? 0), 0);
  for (const c of identity) {
    const need = (s.pips[c] ?? 0) / Math.max(1, pipTotal), have = (s.production[c] ?? 0) / Math.max(1, srcTotal);
    if (need > 0.15 && have < need * 0.7) warnings.push(`${COLOR_NAME[c]} is ${pct(need)} of your coloured pips but only ${pct(have)} of your coloured sources.`);
  }
  if (!R.some((r) => /exile (all|each|target) .*graveyard|exile .* cards? from (a|target|each) .*graveyard/.test(r.i.text.toLowerCase()))) warnings.push('No graveyard hate — reanimator and recursion decks will be hard to stop.');
  if (!R.some((r) => r.i.isRemoval && (r.i.removalTargets === 'artifact/enchantment' || r.i.removalTargets === 'permanent' || r.i.removalTargets === 'any'))) warnings.push('No answers to artifacts or enchantments.');
  const instantInteraction = R.filter((r) => r.i.isInstantSpeed && (r.i.isRemoval || r.i.isCounter || r.i.isProtection)).reduce((a, r) => a + r.qty, 0);
  if (instantInteraction < 4) warnings.push(`Only ${instantInteraction} instant-speed interaction spells — you will often be unable to respond on opponents' turns.`);

  const tips = [
    ...scored.slice(0, 3).map((x) => x.t.tip),
    s.roles.wipes ? 'Cast board wipes when you are behind on board, not just when someone else is ahead.' : '',
    s.roles.counters ? 'Save counterspells for game-winning spells and wipes, not value cards.' : '',
    cmd.length ? `Commander tax adds up: protect ${cmd[0].name} rather than recasting it repeatedly.` : '',
    'Attack the player whose board threatens you least to punish them for tapping out, and leave the strongest player to the table.',
  ].filter(Boolean);

  return {
    summary,
    themes: [
      ...(typal ? [{ label: `${typal[0]} typal`, count: typal[1], examples: R.filter((r) => r.card!.type_line.includes(typal[0])).slice(0, 4).map((r) => r.name), tip: `Lords and typal payoffs reward keeping as many ${typal[0]}s as possible.` }] : []),
      ...scored.map((x) => ({ label: x.t.label, count: x.count, examples: x.examples, tip: x.t.tip })),
    ],
    plan,
    wincons: wincons.map(({ name, why }) => ({ name, why })),
    keyCards: keyCards.map(({ name, why }) => ({ name, why })),
    mulligan,
    warnings,
    tips,
  };
}
