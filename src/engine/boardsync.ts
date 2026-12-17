/**
 * Turn what a board photo shows into game-state changes.
 *
 * Cards in the photo are paired with the player's known permanents by name
 * (identical copies are interchangeable, so pairing prefers copies that already
 * have the photographed tapped state). Unpaired photo cards are new; known
 * permanents that were not seen are NOT removed by default, because a card can
 * simply be hidden under another one.
 */
import type { Game, Player } from '../types';
import { info } from './cardinfo';
import { me, opponentPlay, playFromHand, moveCard, player, log } from './game';

export interface Sighted {
  id: number;
  name?: string;
  /** card lies sideways in the photo */
  landscape: boolean;
}

export type NewSource = 'hand' | 'command' | 'library' | 'none';

export interface PlanItem {
  sightingId: number;
  kind: 'same' | 'tap' | 'untap' | 'new' | 'unknown';
  name?: string;
  iid?: string; // existing permanent
  tapped: boolean;
  source?: NewSource;
  include: boolean;
}

export interface MissingItem {
  iid: string;
  name: string;
  action: 'keep' | 'graveyard' | 'exile' | 'hand';
}

export interface SyncPlan {
  pid: string;
  items: PlanItem[];
  missing: MissingItem[];
}

/**
 * Seats around the table, in turn order, clockwise from you. Players on your
 * left and right see their cards upright when the cards lie sideways in your
 * photo, so for them "sideways" means untapped.
 */
export function seatSideways(g: Game, pid: string): boolean {
  const n = g.players.length;
  const mi = g.players.findIndex((p) => p.isMe);
  const pi = g.players.findIndex((p) => p.id === pid);
  if (mi < 0 || pi < 0 || n < 3) return false;
  const k = (pi - mi + n) % n;
  const angle = (360 * k) / n; // 0 = you, 90 = left, 180 = across, 270 = right
  return (angle > 45 && angle < 135) || (angle > 225 && angle < 315);
}

/**
 * Where each player sits in a whole-table photo, as an angle around the table: 0 = bottom
 * edge of the photo (you, by default), 90 = left, 180 = top, 270 = right. The others follow
 * clockwise in turn order (the next player sits on your left). `rotation` (quarter turns)
 * moves everyone round, for photos taken from another side of the table.
 */
export function tableSeats(g: Game, rotation = 0): Record<string, number> {
  const live = g.players.filter((p) => !p.eliminated);
  const n = live.length;
  const mi = Math.max(0, live.findIndex((p) => p.isMe));
  const out: Record<string, number> = {};
  live.forEach((p, i) => {
    const k = (i - mi + n) % n;
    out[p.id] = ((360 * k) / n + rotation * 90) % 360;
  });
  return out;
}

/** Players on the left and right edges see their own cards sideways in the photo. */
export const seatIsSideways = (angle: number) => (angle > 45 && angle < 135) || (angle > 225 && angle < 315);

export function seatLabel(angle: number) {
  return angle < 45 || angle >= 315 ? 'bottom' : angle < 135 ? 'left' : angle < 225 ? 'top' : 'right';
}

/**
 * The player whose edge of the table is nearest a card at (u, v) — photo coordinates as
 * fractions 0..1; `aspect` is the photo's width / height. Each seat owns the band along its
 * edge, so a row of cards spread right across the bottom still belongs to the bottom player.
 */
export function nearestSeat(seats: Record<string, number>, u: number, v: number, aspect = 1): string {
  const x = (u - 0.5) * aspect, y = v - 0.5;
  const hw = aspect / 2, hh = 0.5;
  let best = '', bd = Infinity;
  for (const [pid, a] of Object.entries(seats)) {
    const t = (a * Math.PI) / 180;
    const dx = -Math.sin(t), dy = Math.cos(t); // direction from the centre towards the seat
    const reach = hw * Math.abs(dx) + hh * Math.abs(dy); // how far the photo extends that way
    const d = reach - (x * dx + y * dy);
    if (d < bd - 1e-9) { bd = d; best = pid; }
  }
  return best;
}

export function planSync(g: Game, pid: string, sightings: Sighted[], sideways: boolean): SyncPlan {
  const p = player(g, pid);
  const pool = p.battlefield.map((x) => ({ iid: x.iid, name: x.name, tapped: x.tapped, used: false }));
  const items: PlanItem[] = [];
  const handLeft = p.isMe ? p.hand.map((c) => c.name) : [];
  const cmdLeft = p.command.map((c) => c.name);

  // pair confident names first; same-state copies first so fewer changes are proposed
  const named = sightings.filter((s) => s.name);
  for (const s of named) {
    const tapped = s.landscape !== sideways;
    const same = pool.filter((x) => !x.used && x.name === s.name);
    const m = same.find((x) => x.tapped === tapped) ?? same[0];
    if (m) {
      m.used = true;
      items.push({ sightingId: s.id, kind: m.tapped === tapped ? 'same' : tapped ? 'tap' : 'untap', name: s.name, iid: m.iid, tapped, include: true });
    } else {
      let source: NewSource = 'none';
      const hi = handLeft.indexOf(s.name!);
      const ci = cmdLeft.indexOf(s.name!);
      if (ci >= 0 || p.commanders.includes(s.name!)) { source = 'command'; if (ci >= 0) cmdLeft.splice(ci, 1); }
      else if (hi >= 0) { source = 'hand'; handLeft.splice(hi, 1); }
      else if (p.isMe && g.myLibrary.includes(s.name!)) source = 'library';
      else if (!p.isMe) source = 'hand';
      items.push({ sightingId: s.id, kind: 'new', name: s.name, tapped, source, include: true });
    }
  }
  for (const s of sightings.filter((x) => !x.name)) {
    items.push({ sightingId: s.id, kind: 'unknown', tapped: s.landscape !== sideways, include: false });
  }
  items.sort((a, b) => a.sightingId - b.sightingId);
  const missing: MissingItem[] = pool.filter((x) => !x.used).map((x) => ({ iid: x.iid, name: x.name, action: 'keep' }));
  return { pid, items, missing };
}

/** Apply a (possibly user-edited) plan. Returns a short summary. */
export function applySync(g: Game, plan: SyncPlan): string {
  const p = player(g, plan.pid);
  let tapped = 0, untapped = 0, added = 0, removed = 0;
  for (const it of plan.items) {
    if (!it.include || !it.name) continue;
    if (it.iid) {
      const x = p.battlefield.find((b) => b.iid === it.iid);
      if (x && x.tapped !== it.tapped) { x.tapped = it.tapped; it.tapped ? tapped++ : untapped++; }
      continue;
    }
    const before = new Set(p.battlefield.map((b) => b.iid));
    addPermanent(g, p, it.name, it.source ?? 'none');
    const fresh = p.battlefield.find((b) => !before.has(b.iid) && b.name === it.name);
    if (fresh) { fresh.tapped = it.tapped; added++; }
  }
  for (const m of plan.missing) {
    if (m.action === 'keep') continue;
    if (!p.battlefield.some((b) => b.iid === m.iid)) continue;
    moveCard(g, m.iid, m.action);
    removed++;
  }
  const parts = [tapped && `${tapped} tapped`, untapped && `${untapped} untapped`, added && `${added} new`, removed && `${removed} removed`].filter(Boolean);
  const summary = parts.length ? parts.join(', ') : 'no changes';
  log(g, `Board photo update: ${summary}`, p.id);
  return summary;
}

function addPermanent(g: Game, p: Player, name: string, source: NewSource) {
  if (p.isMe) {
    if (source === 'hand' || source === 'command') {
      const ref = (source === 'hand' ? p.hand : p.command).find((c) => c.name === name);
      if (ref) {
        playFromHand(g, ref.iid);
        // an instant/sorcery seen on the battlefield is really a permanent copy; nothing else to do
        return;
      }
    }
    if (source === 'library') {
      const i = g.myLibrary.indexOf(name);
      if (i >= 0) { g.myLibrary.splice(i, 1); p.libraryCount = g.myLibrary.length; }
    }
    opponentPlay(g, me(g).id, name, 'battlefield');
    return;
  }
  opponentPlay(g, p.id, name, 'battlefield', { fromCommand: source === 'command' });
  if (source === 'none' && !info(name).isLand) p.handCount++; // put onto the battlefield from elsewhere
}
