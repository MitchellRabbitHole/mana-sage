/** Recently viewed cards (for the Home screen). */
import type { CardData } from '../types';
import * as idb from './db';
import { getCachedById } from './scryfall';

export async function recordView(card: CardData) {
  await idb.put('recent', card.id, { id: card.id, at: Date.now() });
  const all = await idb.all<{ id: string; at: number }>('recent');
  if (all.length > 40) for (const x of all.sort((a, b) => b.at - a.at).slice(40)) await idb.del('recent', x.id);
}

export async function recentCards(n = 20): Promise<CardData[]> {
  const all = (await idb.all<{ id: string; at: number }>('recent')).sort((a, b) => b.at - a.at).slice(0, n);
  const out: CardData[] = [];
  for (const x of all) { const c = await getCachedById(x.id); if (c) out.push(c); }
  return out;
}
