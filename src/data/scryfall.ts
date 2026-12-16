/**
 * Scryfall client with aggressive offline caching.
 *  - Every card fetched is stored in IndexedDB (cards + names index) so it is
 *    available forever offline.
 *  - The full card-name catalog (~35k names, ~1 MB) is cached so card-name OCR
 *    and manual search work offline for ANY card, including opponents' cards.
 *  - Requests are spaced ≥100 ms apart per Scryfall's API guidelines.
 */
import type { CardData, CardFace } from '../types';
import * as idb from './db';

const API = 'https://api.scryfall.com';
let lastReq = 0;

async function throttle() {
  const wait = lastReq + 110 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastReq = Date.now();
}

async function api(path: string, init?: RequestInit): Promise<any> {
  await throttle();
  const res = await fetch(API + path, {
    ...init,
    headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 1000));
    return api(path, init);
  }
  const json = await res.json();
  if (!res.ok) throw Object.assign(new Error(json?.details || res.statusText), { status: res.status });
  return json;
}

export function isOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

export function slim(c: any): CardData {
  const faces: CardFace[] | undefined = c.card_faces?.map((f: any) => ({
    name: f.name,
    mana_cost: f.mana_cost ?? '',
    type_line: f.type_line ?? '',
    oracle_text: f.oracle_text ?? '',
    power: f.power,
    toughness: f.toughness,
    loyalty: f.loyalty,
    image: f.image_uris?.normal,
    art: f.image_uris?.art_crop,
  }));
  const front = faces?.[0];
  return {
    id: c.id,
    oracle_id: c.oracle_id ?? front?.name ?? c.id,
    name: c.name,
    mana_cost: c.mana_cost ?? front?.mana_cost ?? '',
    cmc: c.cmc ?? 0,
    type_line: c.type_line ?? front?.type_line ?? '',
    oracle_text: c.oracle_text ?? faces?.map((f) => f.oracle_text).join('\n//\n') ?? '',
    colors: c.colors ?? c.card_faces?.[0]?.colors ?? [],
    color_identity: c.color_identity ?? [],
    keywords: c.keywords ?? [],
    produced_mana: c.produced_mana,
    power: c.power ?? front?.power,
    toughness: c.toughness ?? front?.toughness,
    loyalty: c.loyalty ?? front?.loyalty,
    layout: c.layout,
    set: c.set,
    collector_number: c.collector_number,
    set_name: c.set_name,
    rarity: c.rarity,
    released_at: c.released_at,
    image: c.image_uris?.normal ?? front?.image,
    art: c.image_uris?.art_crop ?? front?.art,
    faces,
    legal_commander: c.legalities?.commander === 'legal',
  };
}

const norm = (s: string) => s.toLowerCase().trim();

async function remember(card: CardData) {
  await idb.put('cards', card.id, card);
  await idb.put('names', norm(card.name), card.id);
  card.faces?.forEach((f) => idb.put('names', norm(f.name), card.id));
}

// In-memory cache for synchronous lookups from the game engine / UI.
const memCards = new Map<string, CardData>();
const memById = new Map<string, CardData>();

/** A specific printing, by Scryfall id (sync, memory only). */
export function cachedById(id?: string): CardData | undefined {
  return id ? memById.get(id) : undefined;
}

export async function getCachedById(id: string): Promise<CardData | undefined> {
  const m = memById.get(id);
  if (m) return m;
  const c = await idb.get<CardData>('cards', id);
  if (c) memById.set(c.id, c);
  return c;
}

export function cachedCard(name: string): CardData | undefined {
  return memCards.get(norm(name));
}

function memo(card: CardData) {
  memById.set(card.id, card);
  memCards.set(norm(card.name), card);
  card.faces?.forEach((f) => memCards.set(norm(f.name), card));
}

/** Prime the in-memory cache directly (tests / bulk import). */
export function primeCache(cards: CardData[]) {
  cards.forEach(memo);
}

/** Load every cached card into memory at startup. The names index decides which printing a name resolves to. */
export async function warmCache() {
  const cards = await idb.all<CardData>('cards');
  cards.forEach(memo);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const names = await idb.entries<string>('names').catch(() => [] as [string, string][]);
  for (const [n, id] of names) { const c = byId.get(id); if (c) memCards.set(n, c); }
  return cards.length;
}

/** Make this printing the one a name resolves to (deck printing choice). */
export async function rememberPrinting(card: CardData) {
  await remember(card);
  memo(card);
}

/** Every paper printing of a card, newest first. */
export async function getPrintings(name: string): Promise<CardData[]> {
  if (!isOnline()) return [];
  const out: CardData[] = [];
  try {
    let res = await api('/cards/search?' + new URLSearchParams({ q: `!"${name.split(' // ')[0]}" game:paper`, unique: 'prints', order: 'released', dir: 'desc' }));
    out.push(...res.data.map(slim));
    for (let page = 0; res.has_more && page < 3; page++) {
      await throttle();
      res = await (await fetch(res.next_page)).json();
      out.push(...(res.data ?? []).map(slim));
    }
  } catch {
    /* offline / not found */
  }
  return out;
}

export async function getCachedByName(name: string): Promise<CardData | undefined> {
  const m = memCards.get(norm(name));
  if (m) return m;
  const id = await idb.get<string>('names', norm(name));
  if (!id) return undefined;
  const c = await idb.get<CardData>('cards', id);
  if (c) memo(c);
  return c;
}

/** Look a card up by (approximately) its name. Cache first, network second. */
export async function getCard(name: string, opts: { set?: string; fuzzy?: boolean; fresh?: boolean } = {}): Promise<CardData | undefined> {
  const cached = await getCachedByName(name);
  if (cached && !opts.set && !(opts.fresh && !cached.set_name)) return cached;
  if (!isOnline()) return cached;
  try {
    const q = new URLSearchParams({ [opts.fuzzy ? 'fuzzy' : 'exact']: name });
    if (opts.set) q.set('set', opts.set);
    const card = slim(await api('/cards/named?' + q));
    await remember(card);
    memo(card);
    return card;
  } catch (e: any) {
    if (!opts.fuzzy && e.status === 404) return getCard(name, { ...opts, fuzzy: true });
    return cached;
  }
}

/** Batch-fetch up to thousands of cards (75 per request). A requested set/collector number picks that printing. */
export async function getCollection(
  names: { name: string; set?: string; collector?: string; cardId?: string }[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ found: CardData[]; missing: string[]; byRequest: Map<string, CardData> }> {
  const found: CardData[] = [];
  const missing: string[] = [];
  const byRequest = new Map<string, CardData>();
  const todo: typeof names = [];
  const fits = (c: CardData, n: (typeof names)[number]) =>
    !!c.set_name && (!n.set || c.set === n.set.toLowerCase()) && (!n.collector || c.collector_number === n.collector);
  for (const n of names) {
    const c = (n.cardId && (await getCachedById(n.cardId))) || (await getCachedByName(n.name));
    if (c && fits(c, n)) { found.push(c); byRequest.set(n.name, c); }
    else todo.push(n);
  }
  const ident = (c: (typeof names)[number]) =>
    c.set && c.collector ? { set: c.set, collector_number: c.collector } : c.set ? { name: c.name, set: c.set } : { name: c.name };
  const key = (o: any) => `${norm(o.name ?? '')}|${(o.set ?? '').toLowerCase()}|${o.collector_number ?? ''}`;
  const sameName = (card: CardData, name: string) => {
    const n = norm(name);
    return norm(card.name) === n || norm(card.name.split(' // ')[0]) === norm(n.split(' // ')[0]) || !!card.faces?.some((f) => norm(f.name) === n);
  };
  for (let i = 0; i < todo.length; i += 75) {
    const chunk = todo.slice(i, i + 75);
    onProgress?.(found.length, names.length);
    if (!isOnline()) {
      missing.push(...chunk.map((c) => c.name));
      continue;
    }
    try {
      const res = await api('/cards/collection', { method: 'POST', body: JSON.stringify({ identifiers: chunk.map(ident) }) });
      const got: CardData[] = res.data.map(slim);
      const notFound = new Set<string>((res.not_found ?? []).map(key));
      for (const c of chunk) {
        let card: CardData | undefined;
        if (!notFound.has(key(ident(c)))) {
          card = (c.set && c.collector && got.find((g) => g.set === c.set!.toLowerCase() && g.collector_number === c.collector))
            || got.find((g) => sameName(g, c.name) && (!c.set || g.set === c.set.toLowerCase()))
            || got.find((g) => sameName(g, c.name));
        }
        // fallback: Scryfall's fuzzy matcher (typos, missing punctuation, front-face names, unknown set codes)
        if (!card) card = await getCard(c.name, { fuzzy: true, fresh: true });
        if (card) {
          await remember(card);
          memo(card);
          found.push(card);
          byRequest.set(c.name, card);
        } else missing.push(c.name);
      }
    } catch {
      missing.push(...chunk.map((c) => c.name));
    }
  }
  onProgress?.(found.length, names.length);
  return { found, missing, byRequest };
}

// ───────────────────────────── Name catalog ─────────────────────────────
let catalog: string[] | null = null;

export async function getNameCatalog(): Promise<string[]> {
  if (catalog) return catalog;
  const stored = await idb.get<{ names: string[]; at: number }>('meta', 'catalog');
  const stale = !stored || Date.now() - stored.at > 1000 * 60 * 60 * 24 * 14;
  if (stored) catalog = stored.names;
  if (stale && isOnline()) {
    try {
      const res = await api('/catalog/card-names');
      catalog = res.data as string[];
      await idb.put('meta', 'catalog', { names: catalog, at: Date.now() });
    } catch {
      /* keep stale */
    }
  }
  return catalog ?? [];
}

export async function catalogStatus() {
  const stored = await idb.get<{ names: string[]; at: number }>('meta', 'catalog');
  return stored ? { count: stored.names.length, at: stored.at } : null;
}

/** Search tokens (for "create token" flows). */
export async function searchTokens(q: string): Promise<CardData[]> {
  if (!isOnline()) return [];
  try {
    const res = await api('/cards/search?' + new URLSearchParams({ q: `t:token ${q}`, unique: 'cards' }));
    return res.data.slice(0, 20).map(slim);
  } catch {
    return [];
  }
}

/** Fetch an image as a blob and cache it in IndexedDB (in addition to the SW cache). */
export async function imageBlob(url: string): Promise<Blob | undefined> {
  const cached = await idb.get<Blob>('blobs', url);
  if (cached) return cached;
  if (!isOnline()) return undefined;
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) return undefined;
    const b = await res.blob();
    await idb.put('blobs', url, b);
    return b;
  } catch {
    return undefined;
  }
}
