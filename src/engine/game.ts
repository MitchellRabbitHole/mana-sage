/** Game state mutations. All functions mutate a draft Game (the store clones for undo). */
import type { CardRef, Deck, Game, Permanent, Phase, Player, ZoneId } from '../types';
import { info } from './cardinfo';

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export const PLAYER_COLORS = ['#e0b34a', '#5aa9e6', '#e0605e', '#5dbb7a', '#a77be0', '#e08a4a'];

export function newGame(opts: {
  players: { name: string; isMe: boolean }[];
  deck?: Deck;
  startingLife: number;
  firstIdx: number;
}): Game {
  const deckNames: string[] = [];
  opts.deck?.entries.forEach((e) => {
    if (opts.deck!.commanders.includes(e.name)) return;
    for (let i = 0; i < e.qty; i++) deckNames.push(e.name);
  });
  const players: Player[] = opts.players.map((p, i) => ({
    id: uid(),
    name: p.name,
    color: PLAYER_COLORS[i % PLAYER_COLORS.length],
    isMe: p.isMe,
    life: opts.startingLife,
    poison: 0,
    cmdDamage: {},
    battlefield: [],
    graveyard: [],
    exile: [],
    command: p.isMe && opts.deck ? opts.deck.commanders.map((n) => ({ iid: uid(), name: n })) : [],
    hand: [],
    handCount: 7,
    libraryCount: p.isMe ? deckNames.length : 92,
    commanders: p.isMe && opts.deck ? [...opts.deck.commanders] : [],
    commanderCasts: {},
    eliminated: false,
    landsPlayedThisTurn: 0,
    seen: [],
  }));
  const g: Game = {
    id: uid(),
    deckId: opts.deck?.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    startingLife: opts.startingLife,
    players,
    turn: 1,
    activeIdx: opts.firstIdx,
    phase: 'mulligan',
    mulligans: 0,
    log: [],
    myLibrary: deckNames,
  };
  log(g, 'Game started. Scan your opening 7.');
  return g;
}

export function me(g: Game): Player {
  return g.players.find((p) => p.isMe)!;
}
export function player(g: Game, pid: string): Player {
  return g.players.find((p) => p.id === pid)!;
}
export function active(g: Game): Player {
  return g.players[g.activeIdx];
}
export function isMyTurn(g: Game) {
  return active(g).isMe;
}

export function log(g: Game, text: string, pid?: string) {
  g.log.unshift({ t: Date.now(), turn: g.turn, pid, text });
  if (g.log.length > 400) g.log.length = 400;
}

function zone(p: Player, z: ZoneId): CardRef[] {
  if (z === 'library') return [];
  return p[z] as CardRef[];
}

export function findCard(g: Game, iid: string): { p: Player; zone: ZoneId; card: CardRef } | null {
  for (const p of g.players)
    for (const z of ['hand', 'battlefield', 'graveyard', 'exile', 'command'] as ZoneId[]) {
      const c = zone(p, z).find((x) => x.iid === iid);
      if (c) return { p, zone: z, card: c };
    }
  return null;
}

function mkPerm(ref: CardRef, g: Game, opts: Partial<Permanent> = {}): Permanent {
  const i = info(ref.name);
  return {
    iid: ref.iid,
    name: ref.name,
    token: ref.token,
    tapped: i.isLand && i.entersTapped,
    counters: {},
    summoningSick: true,
    enteredTurn: g.turn,
    ...opts,
  };
}

// ── my library / hand ──
export function draw(g: Game, names: string[]) {
  const p = me(g);
  for (const n of names) {
    const idx = g.myLibrary.indexOf(n);
    if (idx >= 0) g.myLibrary.splice(idx, 1);
    p.hand.push({ iid: uid(), name: n });
  }
  p.libraryCount = g.myLibrary.length;
  if (names.length && g.phase !== 'mulligan' && isMyTurn(g) && ['untap', 'upkeep', 'draw'].includes(g.phase)) {
    g.drewThisTurn = true;
    g.phase = 'main1'; // the draw step is done: on to the main phase
  }
  if (names.length) log(g, `Drew ${names.join(', ')}`, p.id);
}

export function mulligan(g: Game) {
  const p = me(g);
  for (const c of p.hand) g.myLibrary.push(c.name);
  p.hand = [];
  g.mulligans++;
  p.libraryCount = g.myLibrary.length;
  log(g, `Mulligan #${g.mulligans}`, p.id);
}

export function keepHand(g: Game, bottom: string[]) {
  const p = me(g);
  for (const n of bottom) {
    const i = p.hand.findIndex((c) => c.name === n);
    if (i >= 0) {
      g.myLibrary.push(p.hand[i].name);
      p.hand.splice(i, 1);
    }
  }
  p.libraryCount = g.myLibrary.length;
  // Turn 1: in a two-player game the starting player skips their first draw (rule 103.8a);
  // in multiplayer Commander everyone draws, so the first turn starts at upkeep.
  const live = g.players.filter((x) => !x.eliminated).length;
  if (active(g).isMe && live <= 2) { g.phase = 'main1'; g.drewThisTurn = true; }
  else { g.phase = 'upkeep'; g.drewThisTurn = false; if (!active(g).isMe) active(g).handCount++; }
  log(g, `Kept ${p.hand.length} cards${bottom.length ? ` (bottomed ${bottom.join(', ')})` : ''}`, p.id);
}

// ── casting / playing ──
export function playFromHand(g: Game, iid: string, opts: { asCommanderFrom?: boolean } = {}) {
  const p = me(g);
  const src = p.hand.find((c) => c.iid === iid) ?? p.command.find((c) => c.iid === iid);
  if (!src) return;
  const fromCommand = p.command.includes(src);
  const list = fromCommand ? p.command : p.hand;
  list.splice(list.indexOf(src), 1);
  const i = info(src.name);
  if (i.isLand) p.landsPlayedThisTurn++;
  if (fromCommand) p.commanderCasts[src.name] = (p.commanderCasts[src.name] ?? 0) + 1;
  if (i.isPermanent) p.battlefield.push(mkPerm(src, g, { isCommander: p.commanders.includes(src.name) }));
  else p.graveyard.push(src);
  log(g, `${i.isLand ? 'Played' : 'Cast'} ${src.name}${fromCommand ? ' from command zone' : ''}`, p.id);
  void opts;
}

/** Record an opponent's spell / permanent (or my own from outside hand). */
export function opponentPlay(g: Game, pid: string, name: string, dest: ZoneId = 'battlefield', opts: { token?: boolean; tokenDef?: Permanent['tokenDef']; fromCommand?: boolean } = {}) {
  const p = player(g, pid);
  const ref: CardRef = { iid: uid(), name, token: opts.token };
  const i = info(name);
  if (!p.seen.includes(name) && !opts.token) p.seen.push(name);
  if (dest === 'battlefield' && (i.isPermanent || opts.token || !i.card)) {
    p.battlefield.push(mkPerm(ref, g, { tokenDef: opts.tokenDef, isCommander: p.commanders.includes(name) }));
    if (i.isLand) p.landsPlayedThisTurn++;
  } else if (dest === 'battlefield') p.graveyard.push(ref);
  else (zone(p, dest) as CardRef[]).push(ref);
  if (!p.isMe && !opts.token && !opts.fromCommand && !i.isLand) p.handCount = Math.max(0, p.handCount - 1);
  if (!p.isMe && i.isLand && dest === 'battlefield') p.handCount = Math.max(0, p.handCount - 1);
  if (opts.fromCommand) {
    p.commanderCasts[name] = (p.commanderCasts[name] ?? 0) + 1;
    if (!p.commanders.includes(name)) p.commanders.push(name);
    const ci = p.command.findIndex((c) => c.name === name);
    if (ci >= 0) p.command.splice(ci, 1);
    const perm = p.battlefield.find((x) => x.iid === ref.iid);
    if (perm) perm.isCommander = true;
  }
  log(g, `${opts.token ? 'Created token' : i.isLand ? 'Played' : 'Cast'} ${name}`, pid);
}

export function moveCard(g: Game, iid: string, to: ZoneId, toPid?: string) {
  const f = findCard(g, iid);
  if (!f) return;
  const from = zone(f.p, f.zone);
  from.splice(from.indexOf(f.card), 1);
  // detach anything attached to it
  if (f.zone === 'battlefield') for (const p of g.players) for (const x of p.battlefield) if (x.attachedTo === iid) x.attachedTo = undefined;
  const dest = toPid ? player(g, toPid) : f.p;
  const isCmd = dest.commanders.includes(f.card.name) || (f.p.commanders.includes(f.card.name));
  if (f.card.token && to !== 'battlefield') {
    log(g, `${f.card.name} token ceased to exist`, f.p.id);
    return;
  }
  const ref: CardRef = { iid: f.card.iid, name: f.card.name, token: f.card.token };
  if (to === 'library') {
    if (dest.isMe) { g.myLibrary.push(ref.name); dest.libraryCount = g.myLibrary.length; }
    else dest.libraryCount++;
  } else if (to === 'battlefield') dest.battlefield.push(mkPerm(ref, g, { isCommander: isCmd }));
  else if (to === 'hand' && !dest.isMe) dest.handCount++;
  else (zone(dest, to) as CardRef[]).push(ref);
  log(g, `${ref.name}: ${f.zone} → ${to}`, f.p.id);
}

export function perm(g: Game, iid: string): Permanent | undefined {
  for (const p of g.players) {
    const x = p.battlefield.find((b) => b.iid === iid);
    if (x) return x;
  }
}

export function stats(x: Permanent): { p: number; t: number } {
  const i = info(x.name);
  let p = x.tokenDef?.power ?? i.power;
  let t = x.tokenDef?.toughness ?? i.toughness;
  p += (x.counters['+1/+1'] ?? 0) - (x.counters['-1/-1'] ?? 0);
  t += (x.counters['+1/+1'] ?? 0) - (x.counters['-1/-1'] ?? 0);
  if (x.ptMod) { p += x.ptMod.p; t += x.ptMod.t; }
  return { p, t };
}

export function isCreaturePerm(x: Permanent) {
  if (x.tokenDef) return /creature/i.test(x.tokenDef.types);
  return info(x.name).isCreature || !!x.counters['animated'];
}

export function keywordsOf(x: Permanent): Set<string> {
  const k = new Set(info(x.name).keywords);
  if (x.tokenDef?.abilities) for (const a of x.tokenDef.abilities.toLowerCase().split(/,\s*/)) k.add(a.trim());
  return k;
}

// ── turn structure ──
const PHASES: Phase[] = ['untap', 'upkeep', 'draw', 'main1', 'combat', 'main2', 'end'];

export function nextPhase(g: Game) {
  if (g.phase === 'mulligan') { g.phase = 'main1'; return; }
  const i = PHASES.indexOf(g.phase);
  if (i === PHASES.length - 1) return passTurn(g);
  g.phase = PHASES[i + 1];
  if (g.phase === 'untap') untapStep(g);
}

export function passTurn(g: Game) {
  // end of turn cleanup
  for (const p of g.players) for (const x of p.battlefield) if (x.ptMod?.eot) x.ptMod = undefined;
  let n = g.activeIdx;
  for (let k = 0; k < g.players.length; k++) {
    n = (n + 1) % g.players.length;
    if (!g.players[n].eliminated) break;
  }
  if (n <= g.activeIdx) g.turn++;
  g.activeIdx = n;
  g.phase = 'untap';
  untapStep(g);
  g.phase = 'upkeep';
  g.drewThisTurn = false;
  const a = active(g);
  if (!a.isMe) a.handCount++; // they'll draw
  log(g, `Turn ${g.turn}: ${a.name}`, a.id);
}

function untapStep(g: Game) {
  const a = active(g);
  a.landsPlayedThisTurn = 0;
  for (const x of a.battlefield) {
    if (!x.counters['stun'] && !x.counters['no-untap']) x.tapped = false;
    x.summoningSick = false;
  }
}

// ── life & combat ──
export function changeLife(g: Game, pid: string, delta: number) {
  const p = player(g, pid);
  p.life += delta;
  checkElim(g, p);
}

export function checkElim(g: Game, p: Player) {
  const cmdLethal = Object.values(p.cmdDamage).some((v) => v >= 21);
  if (!p.eliminated && (p.life <= 0 || p.poison >= 10 || cmdLethal)) {
    p.eliminated = true;
    log(g, `${p.name} has been eliminated`, p.id);
  }
}

export interface Attack { iid: string; target: string; blocked?: boolean; blockerIids?: string[] }

/** Resolve combat damage to players (blocked attackers deal no player damage unless trample). */
export function resolveCombat(g: Game, attackerPid: string, attacks: Attack[]) {
  const ap = player(g, attackerPid);
  const lines: string[] = [];
  for (const a of attacks) {
    const x = ap.battlefield.find((b) => b.iid === a.iid);
    if (!x) continue;
    const k = keywordsOf(x);
    if (!k.has('vigilance')) x.tapped = true;
    const { p: pow } = stats(x);
    let dmg = pow * (k.has('double strike') ? 2 : 1);
    if (a.blocked) {
      if (!k.has('trample')) dmg = 0;
      else {
        const blockT = (a.blockerIids ?? []).reduce((s, bid) => { const b = perm(g, bid); return s + (b ? stats(b).t : 0); }, 0);
        dmg = Math.max(0, dmg - blockT);
      }
    }
    if (dmg <= 0) continue;
    const t = player(g, a.target);
    if (k.has('infect')) t.poison += dmg;
    else t.life -= dmg;
    if (x.isCommander) t.cmdDamage[attackerPid] = (t.cmdDamage[attackerPid] ?? 0) + dmg;
    if (k.has('lifelink')) ap.life += dmg;
    lines.push(`${x.name} → ${t.name} (${dmg})`);
    checkElim(g, t);
  }
  if (lines.length) log(g, `Combat: ${lines.join('; ')}`, attackerPid);
}

export function createToken(g: Game, pid: string, def: { name: string; power?: number; toughness?: number; types: string; abilities?: string }, count = 1) {
  const p = player(g, pid);
  for (let i = 0; i < count; i++)
    p.battlefield.push({
      iid: uid(), name: def.name, token: true, tapped: false, counters: {}, summoningSick: true, enteredTurn: g.turn,
      tokenDef: { power: def.power, toughness: def.toughness, types: def.types, abilities: def.abilities },
    });
  log(g, `Created ${count}× ${def.name} token`, pid);
}

export function commanderTax(p: Player, name: string) {
  return 2 * (p.commanderCasts[name] ?? 0);
}

export const ZONE_LABEL: Record<ZoneId, string> = {
  hand: 'Hand', battlefield: 'Battlefield', graveyard: 'Graveyard', exile: 'Exile', command: 'Command zone', library: 'Library',
};
