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
    prices: parsePrices(c.prices),
    prices_at: c.prices ? Date.now() : undefined,
    artist: c.artist,
    legalities: c.legalities,
    flavor_text: c.flavor_text ?? c.card_faces?.[0]?.flavor_text,
    edhrec_rank: c.edhrec_rank,
    image: c.image_uris?.normal ?? front?.image,
    art: c.image_uris?.art_crop ?? front?.art,
    faces,
    legal_commander: c.legalities?.commander === 'legal',
  };
}

function parsePrices(p: any): CardData['prices'] {
  if (!p) return undefined;
  const n = (v: any) => (v == null || v === '' ? undefined : Number(v));
  return { usd: n(p.usd), usd_foil: n(p.usd_foil), usd_etched: n(p.usd_etched), eur: n(p.eur), tix: n(p.tix) };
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


// ───────────────────────────── Search & browse ─────────────────────────────
export interface SearchOptions {
  order?: string; // name, set, released, rarity, color, usd, tix, eur, cmc, power, toughness, edhrec, penny, artist, review
  dir?: 'auto' | 'asc' | 'desc';
  unique?: 'cards' | 'art' | 'prints';
  includeExtras?: boolean;
}
export interface SearchPage { cards: CardData[]; total: number; next?: string; warnings?: string[] }

/** Full Scryfall search syntax (https://scryfall.com/docs/syntax). */
export async function searchCards(q: string, o: SearchOptions = {}): Promise<SearchPage> {
  const params = new URLSearchParams({ q, order: o.order ?? 'name', dir: o.dir ?? 'auto', unique: o.unique ?? 'cards' });
  if (o.includeExtras) params.set('include_extras', 'true');
  try {
    const res = await api('/cards/search?' + params);
    return { cards: res.data.map(slim), total: res.total_cards ?? res.data.length, next: res.has_more ? res.next_page : undefined, warnings: res.warnings };
  } catch (e: any) {
    if (e.status === 404) return { cards: [], total: 0, warnings: e.message ? [e.message] : undefined };
    throw e;
  }
}

export async function nextPage(url: string): Promise<SearchPage> {
  await throttle();
  const res = await (await fetch(url, { headers: { Accept: 'application/json' } })).json();
  return { cards: (res.data ?? []).map(slim), total: res.total_cards ?? 0, next: res.has_more ? res.next_page : undefined };
}

export interface SetInfo { code: string; name: string; released_at?: string; set_type: string; card_count: number; icon_svg_uri?: string; parent_set_code?: string; digital?: boolean }

export async function getSets(): Promise<SetInfo[]> {
  const stored = await idb.get<{ sets: SetInfo[]; at: number }>('meta', 'sets');
  if (stored && (Date.now() - stored.at < 1000 * 60 * 60 * 24 * 3 || !isOnline())) return stored.sets;
  try {
    const res = await api('/sets');
    const sets: SetInfo[] = res.data.filter((x: any) => !x.digital).map((x: any) => ({ code: x.code, name: x.name, released_at: x.released_at, set_type: x.set_type, card_count: x.card_count, icon_svg_uri: x.icon_svg_uri, parent_set_code: x.parent_set_code }));
    await idb.put('meta', 'sets', { sets, at: Date.now() });
    return sets;
  } catch {
    return stored?.sets ?? [];
  }
}

export async function randomCard(q?: string): Promise<CardData | undefined> {
  if (!isOnline()) return undefined;
  try {
    return slim(await api('/cards/random' + (q ? '?' + new URLSearchParams({ q }) : '')));
  } catch {
    return undefined;
  }
}

/** A specific printing, cache first. Doesn't change which printing a name resolves to. */
export async function getById(id: string): Promise<CardData | undefined> {
  const c = await getCachedById(id);
  if (c) return c;
  if (!isOnline()) return undefined;
  try {
    const card = slim(await api('/cards/' + id));
    await storePrinting(card);
    return card;
  } catch {
    return undefined;
  }
}

/** Store a printing without making it the default for its name. */
export async function storePrinting(card: CardData) {
  await idb.put('cards', card.id, card);
  memById.set(card.id, card);
  if (!memCards.has(norm(card.name))) { memo(card); await idb.put('names', norm(card.name), card.id); }
}

/**
 * Refresh prices (Scryfall's USD prices are TCGplayer market prices, updated
 * daily) for the given printings. Keeps a price history per card.
 */
export async function refreshPrices(ids: string[], opts: { maxAgeH?: number; onProgress?: (d: number, t: number) => void } = {}): Promise<number> {
  if (!isOnline()) return 0;
  const maxAge = (opts.maxAgeH ?? 20) * 3600e3;
  const stale: string[] = [];
  for (const id of new Set(ids)) {
    const c = await getCachedById(id);
    if (!c || !c.prices_at || Date.now() - c.prices_at > maxAge) stale.push(id);
  }
  let done = 0;
  for (let i = 0; i < stale.length; i += 75) {
    const chunk = stale.slice(i, i + 75);
    opts.onProgress?.(done, stale.length);
    try {
      const res = await api('/cards/collection', { method: 'POST', body: JSON.stringify({ identifiers: chunk.map((id) => ({ id })) }) });
      for (const raw of res.data) {
        const fresh = slim(raw);
        const old = await getCachedById(fresh.id);
        const card = old ? { ...old, prices: fresh.prices, prices_at: fresh.prices_at, legalities: fresh.legalities, edhrec_rank: fresh.edhrec_rank, set_name: fresh.set_name, rarity: fresh.rarity } : fresh;
        await idb.put('cards', card.id, card);
        memById.set(card.id, card);
        if (memCards.get(norm(card.name))?.id === card.id) memCards.set(norm(card.name), card);
        await recordPrice(card);
        done++;
      }
    } catch {
      /* try again next time */
    }
  }
  opts.onProgress?.(done, stale.length);
  return done;
}

export interface PricePoint { at: number; usd?: number; usd_foil?: number; usd_etched?: number }

async function recordPrice(card: CardData) {
  if (!card.prices) return;
  const h = (await idb.get<PricePoint[]>('prices', card.id)) ?? [];
  const last = h[h.length - 1];
  const p: PricePoint = { at: Date.now(), usd: card.prices.usd, usd_foil: card.prices.usd_foil, usd_etched: card.prices.usd_etched };
  if (last && Date.now() - last.at < 12 * 3600e3) h[h.length - 1] = p; else h.push(p);
  await idb.put('prices', card.id, h.slice(-90));
}

export async function priceHistory(id: string): Promise<PricePoint[]> {
  return (await idb.get<PricePoint[]>('prices', id)) ?? [];
}

export interface PrintIdent { id?: string; name?: string; set?: string; collector?: string }

/** Resolve exact printings in bulk (75 per request). Result is index-aligned with the input. */
export async function resolvePrintings(list: PrintIdent[], onProgress?: (d: number, t: number) => void): Promise<(CardData | undefined)[]> {
  const out: (CardData | undefined)[] = new Array(list.length).fill(undefined);
  const todo: number[] = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    const c = x.id ? await getCachedById(x.id) : undefined;
    if (c) out[i] = c; else todo.push(i);
  }
  const ident = (x: PrintIdent) =>
    x.id ? { id: x.id } : x.set && x.collector ? { set: x.set.toLowerCase(), collector_number: x.collector } : x.set ? { name: x.name, set: x.set.toLowerCase() } : { name: x.name };
  for (let k = 0; k < todo.length; k += 75) {
    onProgress?.(k, todo.length);
    if (!isOnline()) break;
    const chunk = todo.slice(k, k + 75);
    try {
      const res = await api('/cards/collection', { method: 'POST', body: JSON.stringify({ identifiers: chunk.map((i) => ident(list[i])) }) });
      const got: CardData[] = res.data.map(slim);
      for (const c of got) await storePrinting(c);
      for (const i of chunk) {
        const x = list[i];
        const n = (x.name ?? '').toLowerCase();
        const same = (c: CardData) => c.name.toLowerCase() === n || c.name.toLowerCase().split(' // ')[0] === n.split(' // ')[0] || !!c.faces?.some((f) => f.name.toLowerCase() === n);
        out[i] = (x.id && got.find((c) => c.id === x.id))
          || (x.set && x.collector && got.find((c) => c.set === x.set!.toLowerCase() && c.collector_number === x.collector))
          || got.find((c) => same(c) && (!x.set || c.set === x.set.toLowerCase()))
          || undefined;
      }
    } catch { /* leave unresolved */ }
  }
  // second chance: unknown set codes / typos → name only (fuzzy)
  for (const i of todo) {
    if (out[i] || !list[i].name) continue;
    const c = await getCard(list[i].name!, { fuzzy: true });
    if (c) out[i] = c;
  }
  onProgress?.(todo.length, todo.length);
  return out;
}
