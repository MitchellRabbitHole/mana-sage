/**
 * Oracle-text analysis: turns card text into strategic features the coach can
 * reason about (no AI — regular expressions over Scryfall oracle text).
 */
import type { CardData } from '../types';
import { cachedCard } from '../data/scryfall';
import { type Color, parseCost, type Cost } from './mana';

export interface CardInfo {
  name: string;
  card?: CardData;
  cost: Cost;
  cmc: number;
  types: Set<string>;
  isLand: boolean;
  isCreature: boolean;
  isInstantSpeed: boolean; // instant or flash
  isPermanent: boolean;
  power: number;
  toughness: number;
  keywords: Set<string>;
  // mana
  manaColors: Color[];
  manaAmount: number;
  /** filter ability: pay `cost` (from other sources) + tap to get `out` (one entry per mana, listing allowed colours) */
  manaFilter?: { cost: Cost; out: Color[][] };
  isManaSource: boolean;
  entersTapped: boolean;
  isRamp: boolean;
  // roles
  isDraw: boolean;
  drawCount: number;
  isRemoval: boolean;
  removalTargets: 'creature' | 'permanent' | 'artifact/enchantment' | 'planeswalker' | 'any' | null;
  isWipe: boolean;
  isCounter: boolean;
  isTutor: boolean;
  isProtection: boolean;
  isRecursion: boolean;
  isTokenMaker: boolean;
  isAnthem: boolean;
  isWincon: boolean;
  isEngine: boolean; // repeatable value ("whenever", "at the beginning of")
  isStax: boolean;
  isLifegain: boolean;
  hasETB: boolean;
  activatedDraw: boolean; // e.g. "{T}: Draw a card"
  text: string;
}

const cacheInfo = new Map<string, CardInfo>();

const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, x: 2 };

export function info(name: string, card?: CardData): CardInfo {
  const hit = cacheInfo.get(name);
  if (hit && (hit.card || !card)) return hit;
  const c = card ?? cachedCard(name);
  const text = (c?.oracle_text ?? '').replace(new RegExp(escapeRe(c?.name ?? name), 'g'), 'CARDNAME');
  const t = text.toLowerCase();
  const typeLine = c?.type_line ?? '';
  const front = typeLine.split(' // ')[0];
  const types = new Set(front.split(/[\s—-]+/).filter(Boolean).map((s) => s.toLowerCase()));
  const kw = new Set((c?.keywords ?? []).map((k) => k.toLowerCase()));
  for (const k of ['flying', 'trample', 'haste', 'vigilance', 'deathtouch', 'lifelink', 'first strike', 'double strike', 'reach', 'menace', 'hexproof', 'indestructible', 'defender', 'flash', 'ward'])
    if (new RegExp(`(^|\\n|, )${k}(,|\\n|$| \\()`, 'i').test(text)) kw.add(k);
  if (/can't be blocked/.test(t) && !/can't be blocked except/.test(t)) kw.add('unblockable');

  const isLand = types.has('land');
  const isCreature = types.has('creature');
  const isInstantSpeed = types.has('instant') || kw.has('flash');
  const isPermanent = !types.has('instant') && !types.has('sorcery');
  const cost = parseCost(c?.mana_cost);
  const pt = (v?: string) => (v && /^\d+$/.test(v) ? +v : v ? 1 : 0);

  // mana production. Abilities whose cost includes mana (filter lands such as Ferrous Lake
  // "{1}, {T}: Add {U}{R}") don't add mana on their own: they convert it, so they are kept
  // apart from the plain "{T}: Add …" abilities and only used when other mana can pay them.
  let manaColors: Color[] = [];
  let manaAmount = 0;
  let manaFilter: CardInfo['manaFilter'];
  const lines = t.split('\n').map((l) => l.replace(/^\(|\)$/g, '').trim());
  const abil = lines.map((l) => /^([^:]*\{t\}[^:]*): add ([^.]+)\./.exec(l)).filter(Boolean) as RegExpExecArray[];
  const isFilterCost = (cost: string) => /\{(\d+|[wubrgc](\/[wubrgc])?)\}/.test(cost.replace(/\{t\}|\{q\}/g, ''));
  const plain = abil.filter((m) => !isFilterCost(m[1]));
  const filt = abil.find((m) => isFilterCost(m[1]));
  if (filt) {
    const a = filt[2];
    const groups = a.split(/,\s*(?:or\s+)?|\s+or\s+/).map((g) => [...g.matchAll(/\{([wubrgc])\}/g)].map((m) => m[1].toUpperCase() as Color)).filter((g) => g.length);
    if (groups.length) {
      const n = groups[0].length;
      const out: Color[][] = groups.length === 1 ? groups[0].map((c) => [c]) : Array.from({ length: n }, () => [...new Set(groups.flat())]);
      manaFilter = { cost: parseCost(filt[1].replace(/\{t\}|\{q\}/g, '').toUpperCase()), out };
    }
  }
  const addMatch = plain[0] ?? null;
  if (isLand || addMatch) {
    const produced = (c?.produced_mana ?? []).filter((x) => 'WUBRGC'.includes(x)) as Color[];
    manaColors = produced.length && !manaFilter ? produced : [];
    if (addMatch) {
      const a = plain.map((m) => m[2]).join(' or ');
      const syms = [...a.matchAll(/\{([wubrgc])\}/g)].map((m) => m[1].toUpperCase() as Color);
      if (/any color|one mana of any|any type/.test(a)) manaColors = ['W', 'U', 'B', 'R', 'G'];
      else if (!manaColors.length) manaColors = [...new Set(syms)];
      const first = addMatch[2];
      const fsyms = [...first.matchAll(/\{([wubrgc])\}/g)];
      manaAmount = /\bor\b/.test(first) || plain.length > 1 ? 1 : Math.max(1, fsyms.length);
      if (/add (two|three) mana/.test(first)) manaAmount = NUM[first.match(/add (two|three)/)![1]];
      if (/\{c\}\{c\}/.test(first)) manaAmount = 2;
    } else manaAmount = manaColors.length ? 1 : 0;
    if (isLand && !manaColors.length && !manaFilter && /search your library/.test(t)) {
      // fetchland — treat as any colour it can fetch (approx: identity of basics mentioned)
      manaColors = (['W', 'U', 'B', 'R', 'G'] as Color[]).filter((col) =>
        t.includes({ W: 'plains', U: 'island', B: 'swamp', R: 'mountain', G: 'forest' }[col] as string),
      );
      if (!manaColors.length) manaColors = ['W', 'U', 'B', 'R', 'G'];
      manaAmount = 1;
    }
  }
  const isManaSource = manaAmount > 0 || !!manaFilter;
  const entersTapped = /enters( the battlefield)? tapped/.test(t) && !/unless|you may pay/.test(t.split('enters')[1]?.slice(0, 120) ?? '');
  const isRamp =
    (!isLand && isManaSource) ||
    /search your library for (?:up to )?(?:a|one|two|three) (?:basic )?(?:land|forest|plains|island|swamp|mountain)/.test(t) ||
    /put (?:a|an|up to \w+) (?:basic )?land cards? from your hand onto the battlefield/.test(t) ||
    /you may play (an )?additional land/.test(t);

  const drawM = t.match(/draws? (a|an|one|two|three|four|five|seven|x) cards?/);
  const isDraw = !!drawM && !/each opponent draws|target opponent draws/.test(t);
  const drawCount = drawM ? NUM[drawM[1]] ?? 1 : 0;
  const activatedDraw = /\{[^}]*\}[^:]*: draw a card/.test(t) || /\{t\}[^:]*:[^.]*draw/.test(t);

  let removalTargets: CardInfo['removalTargets'] = null;
  const rm = t.match(/(destroy|exile) target (nonland permanent|permanent|creature|artifact or enchantment|artifact|enchantment|planeswalker|nonland|creature or planeswalker)/);
  if (rm) {
    const k = rm[2];
    removalTargets = k.includes('permanent') || k === 'nonland' ? 'permanent' : k.includes('creature') ? 'creature' : k.includes('planeswalker') ? 'planeswalker' : 'artifact/enchantment';
  } else if (/deals? (\d+|x) damage to (any target|target creature)/.test(t)) removalTargets = 'creature';
  else if (/target creature gets -\d+\/-\d+|target creature gets -x\/-x/.test(t)) removalTargets = 'creature';
  else if (/return target (nonland permanent|creature|permanent) to its owner's hand/.test(t)) removalTargets = 'permanent';
  else if (/fights? (target|up to one target) creature/.test(t)) removalTargets = 'creature';
  else if (/(target opponent|each opponent) sacrifices a creature/.test(t)) removalTargets = 'creature';
  const isRemoval = !!removalTargets;
  const isWipe = /(destroy|exile) all (creatures|nonland permanents|other creatures|permanents|artifacts|enchantments)|all creatures get -|deals? \d+ damage to each creature|each player sacrifices (all|a creature)|return all (nonland permanents|creatures) to their owners' hands/.test(t);
  const isCounter = /counter target (spell|noncreature spell|creature spell|instant|activated)/.test(t);
  const isTutor = /search your library for (a|an|up to \w+) (card|instant|sorcery|creature|artifact|enchantment)/.test(t) && !/land card/.test(t.match(/search your library for[^.]+/)?.[0] ?? '');
  const isProtection = /(gain|have|has) (hexproof|indestructible|shroud|protection)|phase out|can't be countered/.test(t) && !isCreature;
  const isRecursion = /return (target|up to \w+ target|a|all) [^.]*cards? from (your|a) graveyard/.test(t);
  const isTokenMaker = /create (a|an|one|two|three|x|\w+) [^.]*tokens?/.test(t);
  const isAnthem = /(creatures|other creatures) you control get \+\d+\/\+\d+/.test(t);
  const isWincon = /you win the game|each opponent loses \d+ life|infinite|double (the )?damage|extra turn|each opponent loses x life/.test(t) || cost.generic + cost.pips.length >= 7 && isCreature;
  const isEngine = /^(whenever|at the beginning of)/m.test(t) || /whenever/.test(t);
  const isStax = /(players|opponents|each player) can't|spells cost \{\d\} more|don't untap|skip (their|your) untap/.test(t);
  const isLifegain = /you gain \d+ life|lifelink/.test(t);
  const hasETB = /when CARDNAME enters|when cardname enters/.test(t);

  const res: CardInfo = {
    name: c?.name ?? name,
    card: c,
    cost,
    cmc: c?.cmc ?? cost.generic + cost.pips.length,
    types,
    isLand,
    isCreature,
    isInstantSpeed,
    isPermanent,
    power: pt(c?.power),
    toughness: pt(c?.toughness),
    keywords: kw,
    manaColors,
    manaAmount,
    manaFilter,
    isManaSource,
    entersTapped,
    isRamp,
    isDraw,
    drawCount,
    isRemoval,
    removalTargets,
    isWipe,
    isCounter,
    isTutor,
    isProtection,
    isRecursion,
    isTokenMaker,
    isAnthem,
    isWincon,
    isEngine,
    isStax,
    isLifegain,
    hasETB,
    activatedDraw,
    text,
  };
  cacheInfo.set(name, res);
  return res;
}

export function clearInfoCache() {
  cacheInfo.clear();
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Short role tags for UI chips. */
export function roles(i: CardInfo): string[] {
  const r: string[] = [];
  if (i.isRamp) r.push('Ramp');
  if (i.isDraw || i.activatedDraw) r.push('Draw');
  if (i.isWipe) r.push('Wipe');
  else if (i.isRemoval) r.push('Removal');
  if (i.isCounter) r.push('Counter');
  if (i.isTutor) r.push('Tutor');
  if (i.isProtection) r.push('Protection');
  if (i.isRecursion) r.push('Recursion');
  if (i.isTokenMaker) r.push('Tokens');
  if (i.isAnthem) r.push('Anthem');
  if (i.isStax) r.push('Stax');
  if (i.isWincon) r.push('Finisher');
  if (i.isEngine && !r.length) r.push('Engine');
  return r;
}
