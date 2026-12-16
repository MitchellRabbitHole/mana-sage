import type { Deck, DeckEntry } from '../types';
import * as idb from './db';
import { uid } from '../engine/game';

/**
 * Parse common decklist formats:
 *   "1 Sol Ring", "1x Sol Ring", "Sol Ring", "1 Sol Ring (C21) 263",
 *   Moxfield / Archidekt / MTGO exports, with "Commander" / "Deck" section headers,
 *   and "*CMDR*" markers.
 */
export function parseDecklist(text: string): { entries: DeckEntry[]; commanders: string[] } {
  const entries = new Map<string, DeckEntry>();
  const commanders: string[] = [];
  let section = '';
  // blocks of card lines separated by blank lines (Moxfield puts the commander in its own last block)
  const blocks: { name: string; qty: number }[][] = [[]];
  let sawHeader = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { if (blocks[blocks.length - 1].length) blocks.push([]); continue; }
    if (line.startsWith('//') || line.startsWith('#')) {
      if (/commander/i.test(line)) section = 'commander';
      continue;
    }
    if (/^(commander|commanders)\s*:?$/i.test(line)) { section = 'commander'; sawHeader = true; continue; }
    if (/^(deck|mainboard|main|sideboard|maybeboard|companion|creatures?|lands?|instants?|sorcery|sorceries|artifacts?|enchantments?|planeswalkers?|other)\s*(\(\d+\))?\s*:?$/i.test(line)) {
      section = /sideboard|maybeboard/i.test(line) ? 'skip' : 'deck';
      sawHeader = true;
      continue;
    }
    if (section === 'skip') continue;
    const m = line.match(/^(\d+)\s*x?\s+(.+)$/i);
    let qty = 1;
    let rest = line;
    if (m) { qty = +m[1]; rest = m[2]; }
    let isCmdr = section === 'commander';
    if (/\*cmdr\*|\[commander\]/i.test(rest)) { isCmdr = true; rest = rest.replace(/\*cmdr\*|\[commander\]/gi, ''); }
    rest = rest.replace(/\s\*[FE]\*\s*$/i, '').replace(/\s#.*$/, '');
    const sm = rest.match(/^(.*?)\s+\(([A-Za-z0-9]{2,6})\)\s*([\w-]+)?\s*$/);
    let name = rest.trim();
    let set: string | undefined;
    let collector: string | undefined;
    if (sm) { name = sm[1].trim(); set = sm[2].toLowerCase(); collector = sm[3]; }
    name = normaliseName(name);
    if (!name) continue;
    blocks[blocks.length - 1].push({ name, qty });
    if (isCmdr && !commanders.includes(name)) commanders.push(name);
    const prev = entries.get(name);
    if (prev) prev.qty += qty;
    else entries.set(name, { name, qty, set, collector });
  }
  // Moxfield/plain export: no headers, commander(s) alone in a final block after a blank line
  const filled = blocks.filter((b) => b.length);
  if (!commanders.length && !sawHeader && filled.length >= 2) {
    const last = filled[filled.length - 1];
    if (last.length <= 2 && last.every((c) => c.qty === 1)) commanders.push(...last.map((c) => c.name));
  }
  return { entries: [...entries.values()], commanders };
}

/** Tidy a card name: collapse spaces, and write split/double-faced cards as "A // B". */
export function normaliseName(n: string): string {
  n = n.replace(/\s+/g, ' ').trim();
  const m = n.match(/^([^/]+?)\s*\/{1,2}\s*([^/]+)$/);
  return m ? `${m[1].trim()} // ${m[2].trim()}` : n;
}

export function deckSize(d: Deck) {
  return d.entries.reduce((s, e) => s + e.qty, 0);
}

export async function saveDeck(d: Deck) {
  d.updatedAt = Date.now();
  await idb.put('decks', d.id, d);
}

export async function listDecks(): Promise<Deck[]> {
  return (await idb.all<Deck>('decks')).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function emptyDeck(name = 'New deck'): Deck {
  return { id: uid(), name, commanders: [], entries: [], createdAt: Date.now(), updatedAt: Date.now() };
}

export function addToDeck(d: Deck, name: string, qty = 1) {
  const e = d.entries.find((x) => x.name === name);
  if (e) e.qty += qty;
  else d.entries.push({ name, qty });
}

export function deckText(d: Deck) {
  const lines: string[] = [];
  if (d.commanders.length) { lines.push('Commander'); d.commanders.forEach((c) => lines.push(`1 ${c}`)); lines.push('', 'Deck'); }
  d.entries.filter((e) => !d.commanders.includes(e.name)).forEach((e) => lines.push(`${e.qty} ${e.name}`));
  return lines.join('\n');
}
