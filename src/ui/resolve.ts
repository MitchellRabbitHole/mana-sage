import { getGame } from '../store';
import { getCachedByName, getCard, isOnline } from '../data/scryfall';
import { buildRefs } from '../vision/references';
import { clearInfoCache } from '../engine/cardinfo';

/** When back online, fetch Scryfall data for any card names recorded offline. */
export async function resolveUnknownCards() {
  const g = getGame();
  if (!g || !isOnline()) return;
  const names = new Set<string>();
  for (const p of g.players) for (const z of [p.battlefield, p.graveyard, p.exile, p.command, p.hand]) for (const c of z) if (!c.token) names.add(c.name);
  let changed = false;
  for (const n of names) {
    if (await getCachedByName(n)) continue;
    const c = await getCard(n);
    if (c) { changed = true; buildRefs([c]); }
  }
  if (changed) clearInfoCache();
}
