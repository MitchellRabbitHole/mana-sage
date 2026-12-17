/**
 * The Coach — a deterministic, explainable, rules-based advisor.
 * No AI calls: it combines Commander heuristics with exact mana solving,
 * threat scoring and combat simulation. Every recommendation carries a "why".
 */
import type { Game, Permanent, Player } from '../types';
import { info, type CardInfo } from './cardinfo';
import { type Color, type Cost, type ManaSource, pay, costTotal, colorsOfCost, manaSummary } from './mana';
import { me, isCreaturePerm, keywordsOf, stats, commanderTax, active, isMyTurn } from './game';

export type AdviceKind = 'mulligan' | 'land' | 'cast' | 'attack' | 'hold' | 'block' | 'draw' | 'threat' | 'warn' | 'info' | 'win';

export interface Advice {
  id: string;
  kind: AdviceKind;
  priority: number; // higher first
  title: string;
  why: string[];
  cardIids?: string[];
  cardNames?: string[];
  playIid?: string; // one-tap action: play this card from hand/command
}

export interface ThreatRow {
  pid: string;
  name: string;
  score: number;
  power: number;
  topThreat?: { iid: string; name: string; score: number };
  notes: string[];
}

export interface AttackAssignment { iid: string; name: string; target: string; targetName: string; label: 'unblockable' | 'safe' | 'trade' | 'risky'; dmg: number }
export const LABEL = { unblockable: 'no possible blockers', safe: 'survives any block', trade: 'trades at worst', risky: 'risky' } as const;
export interface AttackPlan { assignments: AttackAssignment[]; held: { iid: string; name: string; reason: string }[]; lethalOn?: string; summary: string }

export interface CoachReport {
  headline: string;
  advice: Advice[];
  threats: ThreatRow[];
  mana: { total: number; colors: Record<string, number>; sources: ManaSource[] };
  attack?: AttackPlan;
  odds: { land: number; ramp: number; draw: number; library: number; nextLandIn2: number };
}

// ───────────────────────── helpers ─────────────────────────
const live = (g: Game) => g.players.filter((p) => !p.eliminated);
const opps = (g: Game) => live(g).filter((p) => !p.isMe);

export function manaSources(p: Player, opts: { includeTapped?: boolean } = {}): ManaSource[] {
  const out: ManaSource[] = [];
  for (const x of p.battlefield) {
    if (x.tapped && !opts.includeTapped) continue;
    const i = info(x.name);
    if (!i.isManaSource) continue;
    if (!i.isLand && i.isCreature && x.summoningSick && !i.keywords.has('haste')) continue;
    out.push(sourceOf(x.iid, i));
  }
  return out;
}

/** Colours a source can help with, counting a filter land's output. */
const fixColors = (i: CardInfo): Color[] => [...new Set([...i.manaColors, ...(i.manaFilter?.out.flat() ?? [])])].filter((c) => c !== 'C');

export function sourceOf(id: string, i: CardInfo): ManaSource {
  const plain = i.manaAmount > 0;
  return { id, name: i.name, colors: plain ? (i.manaColors.length ? i.manaColors : ['C']) : [], amount: plain ? i.manaAmount : 0, isLand: i.isLand, filter: i.manaFilter };
}

/** Largest X (≥ 1) this cost can be paid with, or 0. */
function maxX(cost: Cost, sources: ManaSource[]): number {
  if (!cost.x) return 0;
  let x = 0;
  while (x < 30 && pay(cost, sources, x + 1)) x++;
  return x;
}

function sumCost(costs: Cost[]): Cost {
  return costs.reduce<Cost>((a, c) => ({ generic: a.generic + c.generic, pips: [...a.pips, ...c.pips], x: a.x + c.x, phyrexian: a.phyrexian + c.phyrexian }), { generic: 0, pips: [], x: 0, phyrexian: 0 });
}

function withTax(i: CardInfo, tax: number): Cost {
  return { ...i.cost, generic: i.cost.generic + tax };
}

function boardPower(p: Player) {
  return p.battlefield.filter(isCreaturePerm).reduce((s, x) => s + Math.max(0, stats(x).p), 0);
}

function permThreat(x: Permanent): number {
  const i = info(x.name);
  let s = 0;
  if (isCreaturePerm(x)) {
    const st = stats(x);
    s += st.p * 1.1 + st.t * 0.3;
    const k = keywordsOf(x);
    if (k.has('flying') || k.has('unblockable') || k.has('trample') || k.has('menace')) s += 1.5;
    if (k.has('double strike')) s += st.p;
    if (k.has('infect')) s += 4;
  }
  if (i.types.has('planeswalker')) s += 5 + (x.counters['loyalty'] ?? 0) * 0.5;
  if (i.isEngine) s += 2.5;
  if (i.isWincon) s += 4;
  if (i.isStax) s += 3;
  if (i.isAnthem) s += 3;
  if (i.isTokenMaker) s += 1.5;
  if (x.isCommander) s += 3;
  if (!i.isLand && !i.isCreature) s += Math.min(4, i.cmc * 0.4);
  if (i.isLand) s = i.isManaSource && i.manaAmount > 1 ? 1 : 0.1;
  return s;
}

export function threats(g: Game): ThreatRow[] {
  const my = me(g);
  return opps(g)
    .map((p) => {
      const power = boardPower(p);
      const nonland = p.battlefield.filter((x) => !info(x.name).isLand);
      const lands = p.battlefield.length - nonland.length;
      let top: ThreatRow['topThreat'];
      for (const x of p.battlefield) {
        const s = permThreat(x);
        if (!top || s > top.score) top = { iid: x.iid, name: x.name, score: s };
      }
      const notes: string[] = [];
      const engines = nonland.filter((x) => info(x.name).isEngine).length;
      const stax = nonland.filter((x) => info(x.name).isStax).length;
      const cmdOn = p.battlefield.some((x) => x.isCommander);
      const cmdDmgToMe = my.cmdDamage[p.id] ?? 0;
      let score = power * 1.0 + nonland.length * 0.6 + lands * 0.45 + engines * 2 + stax * 2.5 + p.handCount * 0.35 + (cmdOn ? 3 : 0) + cmdDmgToMe * 0.25;
      score += nonland.reduce((s, x) => s + permThreat(x) * 0.35, 0);
      if (p.life <= 10) { score *= 0.85; notes.push('Low life — vulnerable'); }
      if (power >= my.life * 0.5 && power > 0) notes.push(`Board can deal ${power} — dangerous to you`);
      if (cmdDmgToMe >= 14) notes.push(`${cmdDmgToMe}/21 commander damage on you!`);
      if (stax) notes.push('Running stax/tax pieces');
      if (engines >= 2) notes.push(`${engines} value engines online`);
      if (lands >= 8) notes.push(`Lots of mana (${lands} lands)`);
      return { pid: p.id, name: p.name, score: Math.round(score * 10) / 10, power, topThreat: top && top.score > 1 ? top : undefined, notes };
    })
    .sort((a, b) => b.score - a.score);
}

// ───────────────────────── library odds ─────────────────────────
function hyperAtLeastOne(N: number, K: number, n: number) {
  if (K <= 0 || N <= 0) return 0;
  if (n >= N) return 1;
  let p = 1;
  for (let i = 0; i < n; i++) p *= (N - K - i) / (N - i);
  return Math.max(0, 1 - p);
}

export function odds(g: Game) {
  const lib = g.myLibrary;
  const N = lib.length;
  const lands = lib.filter((n) => info(n).isLand).length;
  const ramp = lib.filter((n) => !info(n).isLand && info(n).isRamp).length;
  const draw = lib.filter((n) => info(n).isDraw || info(n).activatedDraw).length;
  return {
    library: N,
    land: N ? lands / N : 0,
    ramp: N ? ramp / N : 0,
    draw: N ? draw / N : 0,
    nextLandIn2: hyperAtLeastOne(N, lands, 2),
  };
}

// ───────────────────────── mulligan ─────────────────────────
export function mulliganAdvice(g: Game): Advice {
  const hand = me(g).hand.map((c) => info(c.name));
  const n = hand.length;
  const lands = hand.filter((i) => i.isLand);
  const L = lands.length;
  const ramp = hand.filter((i) => !i.isLand && i.isRamp);
  const cheap = hand.filter((i) => !i.isLand && i.cmc <= 3);
  const landColors = new Set<Color>(lands.flatMap((i) => fixColors(i)));
  ramp.forEach((r) => fixColors(r).forEach((c) => landColors.add(c)));
  const castableEarly = cheap.filter((i) => [...colorsOfCost(i.cost)].every((c) => landColors.has(c)));
  const why: string[] = [];
  let score = 0;
  if (n < 7 && g.mulligans === 0) why.push(`Only ${n} cards scanned — scan all 7 for a full evaluation.`);
  if (L <= 1) { score -= 4; why.push(`${L} land${L === 1 ? '' : 's'} — very likely to miss land drops.`); }
  else if (L === 2) { score += ramp.length ? 1 : -1; why.push(`2 lands${ramp.length ? ` + ${ramp.length} ramp piece(s)` : ' and no ramp'} — ${ramp.length ? 'keepable' : 'risky'}.`); }
  else if (L <= 4) { score += 3; why.push(`${L} lands — ideal for Commander.`); }
  else if (L === 5) { score += cheap.length + ramp.length >= 1 ? 1 : -1; why.push('5 lands — a bit flood-prone; needs action.'); }
  else { score -= 3; why.push(`${L} lands — flooded, too little action.`); }
  if (ramp.length) { score += Math.min(2, ramp.length); why.push(`Ramp: ${ramp.map((r) => r.name).join(', ')}.`); }
  if (castableEarly.length >= 2) { score += 1; why.push(`${castableEarly.length} plays castable by turn 3.`); }
  else if (castableEarly.length === 0 && L >= 2) { score -= 1; why.push('No early plays castable with these colours.'); }
  if (hand.some((i) => i.isDraw)) { score += 0.5; why.push('Has card draw to refuel.'); }
  const offColor = hand.filter((i) => !i.isLand && [...colorsOfCost(i.cost)].some((c) => !landColors.has(c)));
  if (offColor.length >= 3) { score -= 1; why.push(`${offColor.length} cards need colours you can't make yet.`); }
  if (g.mulligans >= 2) { score += 2; why.push('Already down cards — lean towards keeping.'); }
  const keep = score >= 2 || (g.mulligans >= 2 && score >= 0);
  // which to bottom
  let bottom: string[] = [];
  if (g.mulligans > 0) {
    const ranked = [...hand].sort((a, b) => cardKeepValue(b, L) - cardKeepValue(a, L));
    bottom = ranked.slice(n - g.mulligans).map((i) => i.name);
    why.push(`Put on bottom: ${bottom.join(', ')}.`);
  }
  return {
    id: 'mull',
    kind: 'mulligan',
    priority: 100,
    title: keep ? `Keep this hand${g.mulligans === 0 ? '' : ` (bottom ${g.mulligans})`}` : 'Mulligan',
    why,
    cardNames: bottom,
  };
}

function cardKeepValue(i: CardInfo, lands: number) {
  if (i.isLand) return lands <= 3 ? 10 : 10 - lands; // keep lands unless flooded
  let v = 5 - Math.max(0, i.cmc - 3);
  if (i.isRamp) v += 3;
  if (i.isDraw) v += 1.5;
  if (i.isRemoval) v += 1;
  return v;
}

// ───────────────────────── card valuation ─────────────────────────
interface Ctx { g: Game; my: Player; threats: ThreatRow[]; handSize: number; myPower: number; oppMaxPower: number; oppTotalPower: number }

function spellValue(i: CardInfo, ctx: Ctx, isCommander: boolean): { v: number; why: string } {
  const t = ctx.g.turn;
  let v = 1 + i.cmc * 0.9; // using mana is good
  let why = '';
  if (i.isRamp) { v += t <= 5 ? 5 : 1.5; why = t <= 5 ? 'Ramp early accelerates everything else' : 'Extra mana'; }
  if (i.isDraw) { v += (ctx.handSize <= 2 ? 3.5 : 1.5) + i.drawCount * 0.4; why ||= ctx.handSize <= 2 ? 'Refills your nearly empty hand' : 'Card advantage'; }
  if (i.isTutor) { v += 2; why ||= 'Finds your best card'; }
  if (i.isRemoval && !i.isWipe) {
    const top = ctx.threats[0]?.topThreat;
    if (top && top.score >= 4) { v += 4 + top.score * 0.3; why = `Answers ${top.name} (${ctx.threats[0].name})`; }
    else { v -= 1.5; why ||= 'Save removal for a real threat'; }
    if (i.isInstantSpeed) v -= 1; // prefer holding instants
  }
  if (i.isWipe) {
    const diff = ctx.oppTotalPower - ctx.myPower * 1.5;
    if (diff >= 8 || ctx.oppMaxPower >= ctx.my.life * 0.6) { v += 8; why = `Board wipe: opponents have ${ctx.oppTotalPower} power vs your ${ctx.myPower}`; }
    else { v -= 8; why = 'Wipe would hurt you as much as them — hold it'; }
  }
  if (i.isCounter) { v -= 6; why = 'Counterspell — hold mana up instead of tapping out'; }
  if (i.isProtection && !i.isPermanent) { v -= 4; why = 'Hold protection for when your key piece is targeted'; }
  if (i.isCreature) {
    v += i.power * 0.5 + i.toughness * 0.25;
    if (i.keywords.has('flying') || i.keywords.has('unblockable') || i.keywords.has('trample')) v += 1;
    if (i.keywords.has('haste')) v += 1;
    why ||= `${i.power}/${i.toughness} body`;
  }
  if (i.isEngine) { v += 2; why ||= 'Repeatable value engine'; }
  if (i.isAnthem) { v += Math.min(4, ctx.my.battlefield.filter(isCreaturePerm).length); why ||= 'Pumps your team'; }
  if (i.isTokenMaker) v += 1;
  if (i.isStax) v += 1.5;
  if (i.isWincon) { v += t >= 6 ? 4 : 1; why ||= 'Win condition'; }
  if (isCommander) { v += 3; why ||= 'Your commander drives the deck'; }
  if (i.isRecursion) { v += ctx.my.graveyard.length >= 3 ? 1.5 : -1; }
  return { v, why: why || 'Develops your board' };
}

// ───────────────────────── cast planning ─────────────────────────
interface Option { iid: string; name: string; info: CardInfo; cost: Cost; v: number; why: string; fromCommand: boolean; x?: number }

function bestSubset(options: Option[], sources: ManaSource[]): Option[] {
  // exhaustive for ≤ 12 options, greedy by value density otherwise
  const opts = options.slice().sort((a, b) => b.v - a.v);
  const maxMana = manaSummary(sources).total;
  if (opts.length <= 12) {
    let best: Option[] = [];
    let bestV = 0;
    const n = opts.length;
    for (let mask = 1; mask < 1 << n; mask++) {
      let v = 0, tot = 0;
      const pick: Option[] = [];
      for (let k = 0; k < n; k++) if (mask & (1 << k)) { pick.push(opts[k]); v += opts[k].v; tot += costTotal(opts[k].cost); }
      if (v <= bestV || tot > maxMana) continue;
      if (pay(sumCost(pick.map((p) => p.cost)), sources)) { best = pick; bestV = v; }
    }
    return best;
  }
  const chosen: Option[] = [];
  for (const o of opts) if (pay(sumCost([...chosen, o].map((p) => p.cost)), sources)) chosen.push(o);
  return chosen;
}

function chooseLand(my: Player, hand: { iid: string; i: CardInfo }[], sources: ManaSource[], wantCast: boolean): { iid: string; name: string; why: string } | null {
  const lands = hand.filter((h) => h.i.isLand);
  if (!lands.length) return null;
  const have = new Set<Color>(sources.flatMap((s) => s.colors));
  my.battlefield.forEach((x) => fixColors(info(x.name)).forEach((c) => have.add(c)));
  const needed = new Map<Color, number>();
  for (const h of hand) if (!h.i.isLand) for (const c of colorsOfCost(h.i.cost)) if (!have.has(c)) needed.set(c, (needed.get(c) ?? 0) + 1);
  let best: { iid: string; name: string; why: string; s: number } | null = null;
  for (const l of lands) {
    let s = 0;
    const why: string[] = [];
    const fixes = fixColors(l.i).filter((c) => needed.has(c));
    if (fixes.length) { s += 5 + fixes.reduce((a, c) => a + (needed.get(c) ?? 0), 0); why.push(`gives ${fixes.join('/')} you're missing`); }
    s += fixColors(l.i).length * 0.5;
    if (l.i.entersTapped) {
      if (wantCast) { s -= 3; why.push('enters tapped (costs you tempo now)'); }
      else { s += 2; why.push("enters tapped — play it now since you won't use all your mana"); }
    }
    if (l.i.manaAmount > 1) s += 3;
    if (!best || s > best.s) best = { iid: l.iid, name: l.i.name, why: why.join('; ') || 'best available land', s };
  }
  return best;
}

// ───────────────────────── combat ─────────────────────────
function canBlock(att: Permanent, blk: Permanent): boolean {
  const ka = keywordsOf(att);
  const kb = keywordsOf(blk);
  if (ka.has('unblockable')) return false;
  if (ka.has('flying') && !kb.has('flying') && !kb.has('reach')) return false;
  if (ka.has('shadow') && !kb.has('shadow')) return false;
  return true;
}

function fight(att: Permanent, blk: Permanent) {
  const a = stats(att), b = stats(blk);
  const ka = keywordsOf(att), kb = keywordsOf(blk);
  const aFirst = ka.has('first strike') || ka.has('double strike');
  const bFirst = kb.has('first strike') || kb.has('double strike');
  const aKills = a.p >= b.t || (ka.has('deathtouch') && a.p > 0);
  const bKills = b.p >= a.t || (kb.has('deathtouch') && b.p > 0);
  if (ka.has('indestructible')) return { attackerDies: false, blockerDies: aKills && !kb.has('indestructible') };
  if (aFirst && !bFirst && aKills) return { attackerDies: false, blockerDies: !kb.has('indestructible') };
  if (bFirst && !aFirst && bKills) return { attackerDies: true, blockerDies: false };
  return { attackerDies: bKills, blockerDies: aKills && !kb.has('indestructible') };
}

export function planAttack(g: Game, th: ThreatRow[]): AttackPlan | undefined {
  const my = me(g);
  const attackers = my.battlefield.filter((x) => isCreaturePerm(x) && !x.tapped && (!x.summoningSick || keywordsOf(x).has('haste')) && !keywordsOf(x).has('defender') && stats(x).p > 0);
  if (!attackers.length) return undefined;
  const os = opps(g);
  const threatOf = new Map(th.map((t) => [t.pid, t.score]));

  // crack-back risk: what can hit me next turn cycle
  const incoming = os.map((o) => o.battlefield.filter(isCreaturePerm).reduce((s, x) => s + Math.max(0, stats(x).p), 0));
  const maxIncoming = Math.max(0, ...incoming);
  const totalIncoming = incoming.reduce((a, b) => a + b, 0);
  const dangerous = maxIncoming >= my.life * 0.75 || totalIncoming * 0.6 >= my.life;

  type Eval = { x: Permanent; o: Player; label: AttackAssignment['label']; dmg: number };
  const evals: Eval[] = [];
  for (const x of attackers) {
    const k = keywordsOf(x);
    const dmg = stats(x).p * (k.has('double strike') ? 2 : 1);
    for (const o of os) {
      const blockers = o.battlefield.filter((b) => isCreaturePerm(b) && !b.tapped && canBlock(x, b));
      const effective = k.has('menace') && blockers.length < 2 ? [] : blockers;
      let label: AttackAssignment['label'];
      if (!effective.length) label = 'unblockable';
      else {
        const results = effective.map((b) => fight(x, b));
        if (results.every((r) => !r.attackerDies)) label = 'safe';
        else if (results.every((r) => !r.attackerDies || r.blockerDies)) label = 'trade';
        else label = 'risky';
      }
      evals.push({ x, o, label, dmg });
    }
  }

  // lethal search: unblockable damage per opponent (incl. commander damage)
  let lethalOn: string | undefined;
  for (const o of os) {
    const free = evals.filter((e) => e.o === o && e.label === 'unblockable');
    const total = free.reduce((s, e) => s + e.dmg, 0);
    const cmd = free.filter((e) => e.x.isCommander).reduce((s, e) => s + e.dmg, 0);
    const infect = free.filter((e) => keywordsOf(e.x).has('infect')).reduce((s, e) => s + e.dmg, 0);
    if (total >= o.life || (o.cmdDamage[my.id] ?? 0) + cmd >= 21 || o.poison + infect >= 10) { lethalOn = o.id; break; }
  }

  const assignments: AttackAssignment[] = [];
  const held: AttackPlan['held'] = [];
  // decide blockers to keep home
  let keepHome = 0;
  if (dangerous && !lethalOn) keepHome = Math.min(attackers.length, Math.ceil(attackers.length / 2));
  const sortedForDefense = attackers.slice().sort((a, b) => stats(b).t + stats(b).p * 0.5 - (stats(a).t + stats(a).p * 0.5));
  const homeSet = new Set<string>();
  for (const x of sortedForDefense) {
    if (homeSet.size >= keepHome) break;
    if (keywordsOf(x).has('vigilance')) continue; // can attack and still block
    homeSet.add(x.iid);
  }

  for (const x of attackers) {
    if (homeSet.has(x.iid)) { held.push({ iid: x.iid, name: x.name, reason: 'Keep back as a blocker — big crack-back risk' }); continue; }
    const options = evals.filter((e) => e.x === x && (lethalOn ? e.o.id === lethalOn : true));
    const scoreOf = (e: Eval) => {
      const labelS = { unblockable: 3, safe: 2, trade: 0.5, risky: -3 }[e.label];
      const lowLife = e.o.life <= e.dmg ? 4 : e.o.life <= 15 ? 1 : 0;
      return labelS + (threatOf.get(e.o.id) ?? 0) * 0.15 + lowLife + (e.x.isCommander ? (e.o.cmdDamage[my.id] ?? 0) * 0.1 : 0);
    };
    options.sort((a, b) => scoreOf(b) - scoreOf(a));
    const best = options[0];
    if (!best || (best.label === 'risky' && !lethalOn)) {
      held.push({ iid: x.iid, name: x.name, reason: best ? 'Every target has a blocker that kills it for free' : 'No legal target' });
      continue;
    }
    assignments.push({ iid: x.iid, name: x.name, target: best.o.id, targetName: best.o.name, label: best.label, dmg: best.dmg });
  }

  const byTarget = new Map<string, number>();
  assignments.forEach((a) => byTarget.set(a.targetName, (byTarget.get(a.targetName) ?? 0) + a.dmg));
  const summary = lethalOn
    ? `LETHAL available on ${g.players.find((p) => p.id === lethalOn)!.name}!`
    : assignments.length
      ? `Attack: ${[...byTarget.entries()].map(([n, d]) => `${n} (up to ${d})`).join(', ')}`
      : 'No profitable attacks — hold back.';
  return { assignments, held, lethalOn, summary };
}

export interface BlockSuggestion { attackerIid: string; attackerName: string; blockerIid?: string; blockerName?: string; reason: string }

/** On an opponent's turn: recommend blocks against their declared attackers. */
export function planBlocks(g: Game, attackerIids: string[]): { blocks: BlockSuggestion[]; damageTaken: number } {
  const my = me(g);
  const atts = attackerIids.map((id) => g.players.flatMap((p) => p.battlefield).find((x) => x.iid === id)!).filter(Boolean);
  const free = my.battlefield.filter((x) => isCreaturePerm(x) && !x.tapped);
  const used = new Set<string>();
  const incoming = atts.reduce((s, a) => s + stats(a).p * (keywordsOf(a).has('double strike') ? 2 : 1), 0);
  const lethal = incoming >= my.life;
  const blocks: BlockSuggestion[] = [];
  let taken = 0;
  // handle biggest attackers first
  const ctrl = (iid: string) => g.players.find((p) => p.battlefield.some((x) => x.iid === iid))?.id ?? '';
  for (const a of atts.slice().sort((x, y) => stats(y).p - stats(x).p)) {
    const cands = free.filter((b) => !used.has(b.iid) && canBlock(a, b));
    let pick: Permanent | undefined;
    let reason = '';
    const good = cands.filter((b) => { const f = fight(a, b); return f.attackerDies && !f.blockerDies; });
    const trades = cands.filter((b) => { const f = fight(a, b); return f.attackerDies && f.blockerDies; });
    if (good.length) { pick = good.sort((x, y) => permThreat(x) - permThreat(y))[0]; reason = 'Kills the attacker and survives'; }
    else if (trades.length && permThreat(a) >= Math.min(...trades.map(permThreat))) { pick = trades.sort((x, y) => permThreat(x) - permThreat(y))[0]; reason = 'Favourable trade'; }
    else if (cands.length && (lethal || stats(a).p >= my.life * 0.35 || (a.isCommander && (my.cmdDamage[ctrl(a.iid)] ?? 0) + stats(a).p >= 21))) {
      pick = cands.sort((x, y) => permThreat(x) - permThreat(y))[0];
      reason = lethal ? 'Chump block — otherwise this damage is lethal' : 'Chump to avoid a huge hit';
    }
    const k = keywordsOf(a);
    if (k.has('menace') && pick) { pick = undefined; reason = 'Menace: needs two blockers'; }
    if (pick) used.add(pick.iid);
    else taken += stats(a).p * (k.has('double strike') ? 2 : 1);
    blocks.push({ attackerIid: a.iid, attackerName: a.name, blockerIid: pick?.iid, blockerName: pick?.name, reason: pick ? reason : reason || 'Take it — no good block' });
  }
  return { blocks, damageTaken: taken };
}

// ───────────────────────── main entry ─────────────────────────
export function coach(g: Game): CoachReport {
  const my = me(g);
  const th = threats(g);
  const sources = manaSources(my);
  const { total, colors } = manaSummary(sources);
  const advice: Advice[] = [];
  const od = odds(g);
  const report: CoachReport = { headline: '', advice, threats: th, mana: { total, colors, sources }, odds: od };

  if (g.phase === 'mulligan') {
    const m = mulliganAdvice(g);
    advice.push(m);
    report.headline = m.title;
    return report;
  }

  const myTurn = isMyTurn(g);
  const hand = my.hand.map((c) => ({ iid: c.iid, i: info(c.name) }));
  const ctx: Ctx = {
    g, my, threats: th, handSize: hand.length,
    myPower: boardPower(my),
    oppMaxPower: Math.max(0, ...opps(g).map(boardPower)),
    oppTotalPower: opps(g).reduce((s, p) => s + boardPower(p), 0),
  };

  // danger warnings
  for (const o of opps(g)) {
    const cd = my.cmdDamage[o.id] ?? 0;
    if (cd >= 14) advice.push({ id: 'cmd-' + o.id, kind: 'warn', priority: 90, title: `${cd}/21 commander damage from ${o.name}`, why: ['Prioritise removing or blocking their commander.'] });
  }
  if (my.poison >= 6) advice.push({ id: 'poison', kind: 'warn', priority: 90, title: `${my.poison}/10 poison counters`, why: ['Infect creatures must be blocked or removed.'] });
  if (ctx.oppMaxPower >= my.life) advice.push({ id: 'lethal-risk', kind: 'warn', priority: 95, title: 'You are facing lethal on board', why: [`An opponent has ${ctx.oppMaxPower} power vs your ${my.life} life. Keep blockers / hold interaction / consider a wipe.`] });

  if (myTurn) {
    let phase = g.phase;
    const beforeMain = phase === 'upkeep' || phase === 'draw' || phase === 'untap';
    if (beforeMain && !g.drewThisTurn) {
      // Turn order: untap → upkeep (triggers) → draw. Nothing else is planned until the draw is done.
      const upkeep = my.battlefield.filter((x) => /at the beginning of (your|each) upkeep/.test(info(x.name).text.toLowerCase()));
      if (upkeep.length && phase !== 'draw') advice.push({ id: 'upkeep', kind: 'info', priority: 97, title: `Upkeep: resolve ${upkeep.map((u) => u.name).join(', ')}`, why: ['These trigger at the beginning of your upkeep, before you draw.'], cardIids: upkeep.map((u) => u.iid) });
      advice.push({ id: 'draw', kind: 'draw', priority: 96, title: 'Draw for turn — scan the card', why: [`${Math.round(od.land * 100)}% chance it's a land. ${od.library} cards left in library.`, 'Land drops, spells and attacks are planned once you have drawn.'] });
      phase = 'untap'; // nothing below applies yet
    } else if (beforeMain) phase = 'main1'; // already drew: you're heading into your main phase

    // land drop
    const landDropAvailable = my.landsPlayedThisTurn === 0;
    let srcWithLand = sources;
    let landPick: ReturnType<typeof chooseLand> = null;
    const inMain = phase === 'main1' || phase === 'main2';
    if (landDropAvailable && inMain) {
      landPick = chooseLand(my, hand, sources, hand.some((h) => !h.i.isLand));
      if (landPick) {
        const li = info(landPick.name);
        if (!li.entersTapped) srcWithLand = [...sources, sourceOf(landPick.iid, li)];
        advice.push({ id: 'land', kind: 'land', priority: 85, title: `Play ${landPick.name}`, why: [landPick.why], cardIids: [landPick.iid], playIid: landPick.iid });
      }
    } else if (landDropAvailable && inMain && !hand.some((h) => h.i.isLand)) {
      advice.push({ id: 'noland', kind: 'info', priority: 30, title: 'No land in hand', why: [`${Math.round(od.nextLandIn2 * 100)}% to find one in your next 2 draws. Prioritise card draw and ramp.`] });
    }

    // cast plan
    if (inMain) {
      const options: Option[] = [];
      for (const h of hand) {
        if (h.i.isLand || !h.i.card) continue;
        let { v, why } = spellValue(h.i, ctx, false);
        let cost = h.i.cost;
        let x = 0;
        if (cost.x) {
          // X spells are only worth casting with X ≥ 1; plan for the biggest X we can afford
          x = maxX(cost, srcWithLand);
          if (!x) continue;
          cost = { ...cost, generic: cost.generic + cost.x * x, x: 0 };
          v += x * (h.i.isDraw ? 1.2 : 0.9);
          why = `${why} (X = ${x})`;
        }
        options.push({ iid: h.iid, name: h.i.name, info: h.i, cost, v, why, fromCommand: false, x });
      }
      for (const c of my.command) {
        const i = info(c.name);
        if (!i.card) continue;
        const tax = commanderTax(my, c.name);
        const { v, why } = spellValue(i, ctx, true);
        options.push({ iid: c.iid, name: c.name, info: i, cost: withTax(i, tax), v, why: tax ? `${why} (tax +${tax})` : why, fromCommand: true });
      }
      const positive = options.filter((o) => o.v > 0);
      const plan = bestSubset(positive, srcWithLand);
      // order: ramp first, draw, removal, then the rest; non-haste creatures after combat if attacking
      const order = (o: Option) => (o.info.isRamp ? 0 : o.info.isDraw ? 1 : o.info.isRemoval || o.info.isWipe ? 2 : o.info.isCreature && !o.info.keywords.has('haste') ? 4 : 3);
      plan.sort((a, b) => order(a) - order(b));
      let p = 75;
      for (const o of plan) {
        const sorc = !o.info.isInstantSpeed;
        const post = phase === 'main1' && o.info.isCreature && !o.info.keywords.has('haste') && !o.info.isRamp && !o.info.isAnthem;
        advice.push({
          id: 'cast-' + o.iid, kind: 'cast', priority: p--,
          title: `${post ? 'After combat: cast' : 'Cast'} ${o.name}${o.x ? ` with X = ${o.x}` : ''}${o.fromCommand ? ' (commander)' : ''}`,
          why: [o.why + (sorc ? '' : ' — instant speed, can also wait for end of turn')],
          cardIids: [o.iid], playIid: o.iid,
        });
      }
      const spent = plan.reduce((s, o) => s + costTotal(o.cost), 0);
      const left = manaSummary(srcWithLand).total - spent;
      // instant-speed interaction to hold
      const holds = options.filter((o) => (o.info.isCounter || (o.info.isInstantSpeed && (o.info.isRemoval || o.info.isProtection))) && !plan.includes(o));
      for (const h of holds) {
        const affordable = costTotal(h.cost) <= left;
        advice.push({ id: 'hold-' + h.iid, kind: 'hold', priority: 50, title: `${affordable ? 'Hold up' : 'Keep in hand'}: ${h.name}`, why: [affordable ? `Leave ${h.info.card?.mana_cost || costTotal(h.cost)} open on opponents' turns.` : 'Not enough mana left this turn — plan to hold it up next turn.'], cardIids: [h.iid] });
      }
      if (!plan.length && hand.some((h) => !h.i.isLand)) {
        const castable = options.filter((o) => pay(o.cost, srcWithLand));
        if (!castable.length) advice.push({ id: 'nocast', kind: 'info', priority: 40, title: 'Nothing castable right now', why: [`You have ${manaSummary(srcWithLand).total} mana available.`] });
      }
    }

    // attack
    if ((phase === 'main1' || phase === 'combat') && g.turn > 0) {
      const atk = planAttack(g, th);
      if (atk) {
        report.attack = atk;
        advice.push({
          id: 'attack', kind: atk.lethalOn ? 'win' : 'attack', priority: atk.lethalOn ? 99 : phase === 'combat' ? 88 : 60,
          title: atk.summary,
          why: [...atk.assignments.map((a) => `${a.name} → ${a.targetName} (${LABEL[a.label]}, ${a.dmg} dmg)`), ...atk.held.map((h) => `Hold ${h.name}: ${h.reason}`)],
          cardIids: atk.assignments.map((a) => a.iid),
        });
      }
    }

    // activated draw / end-step reminders
    if (phase === 'end' || phase === 'main2') {
      const drawers = my.battlefield.filter((x) => info(x.name).activatedDraw && !x.tapped);
      if (drawers.length) advice.push({ id: 'drawers', kind: 'draw', priority: 45, title: `Use ${drawers.map((d) => d.name).join(', ')} before passing`, why: ['Card draw abilities are free value — or hold for an opponent\'s end step if they need open mana.'] });
      if (hand.length > 7) advice.push({ id: 'discard', kind: 'warn', priority: 70, title: `Discard to 7 (you have ${hand.length})`, why: ['Discard excess lands first if you have 5+ on the battlefield; otherwise the highest-cost card you can\'t cast soon.'] });
    }
  } else {
    // opponent's turn
    const a = active(g);
    const counters = hand.filter((h) => h.i.isCounter && pay(h.i.cost, sources));
    const instants = hand.filter((h) => h.i.isInstantSpeed && !h.i.isCounter && !h.i.isLand && pay(h.i.cost, sources, h.i.cost.x ? 1 : 0));
    if (counters.length) advice.push({ id: 'ctr', kind: 'hold', priority: 70, title: `${counters.map((c) => c.i.name).join(', ')} ready`, why: [`Counter only a game-changing spell from ${a.name} (wincon, board wipe that hurts you, or a big engine).`] });
    for (const h of instants) {
      const top = th[0]?.topThreat;
      if (h.i.isRemoval && top) advice.push({ id: 'inst-' + h.iid, kind: 'hold', priority: 65, title: `${h.i.name}: target ${top.name}`, why: [`Best used at ${a.name}'s end step, or in response if it attacks you.`], cardIids: [h.iid], playIid: h.iid });
      else if (h.i.isDraw || h.i.isTokenMaker) advice.push({ id: 'inst-' + h.iid, kind: 'draw', priority: 55, title: `Cast ${h.i.name} at end of ${a.name}'s turn`, why: ['Instant-speed value: use mana you held up for interaction you didn\'t need.'], cardIids: [h.iid], playIid: h.iid });
    }
    const drawers = my.battlefield.filter((x) => info(x.name).activatedDraw && !x.tapped);
    if (drawers.length && g.phase === 'end') advice.push({ id: 'eot-draw', kind: 'draw', priority: 60, title: `End step: activate ${drawers.map((d) => d.name).join(', ')}`, why: ['Use your untapped mana now — it untaps on your turn anyway.'] });
    if (g.phase === 'combat') advice.push({ id: 'blocks', kind: 'block', priority: 80, title: `${a.name} attacking? Tap "Blocks" to plan blocks`, why: ['Select their attackers and the coach will suggest safe blocks and chumps.'] });
  }

  // threat summary
  if (th[0] && th[0].score > 3) {
    advice.push({ id: 'threat', kind: 'threat', priority: 35, title: `Biggest threat: ${th[0].name}`, why: [th[0].topThreat ? `Watch out for ${th[0].topThreat.name}.` : 'Strongest overall position.', ...th[0].notes] });
  }

  advice.sort((a, b) => b.priority - a.priority);
  report.headline = advice[0]?.title ?? (myTurn ? 'Pass the turn' : 'Waiting for your turn');
  return report;
}
