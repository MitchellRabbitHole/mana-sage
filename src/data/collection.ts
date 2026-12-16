/**
 * Your card collection: binders ("collections" / lists) holding owned cards,
 * with import/export and valuation from Scryfall's daily TCGplayer prices.
 */
import type { Binder, CardData, Finish, OwnedCard } from '../types';
import * as idb from './db';
import { getCachedById, priceHistory, refreshPrices, resolvePrintings, type PrintIdent } from './scryfall';

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const BINDER_COLORS = ['#4cc38a', '#5aa9e6', '#e7bf62', '#e0605e', '#a77be0', '#e08a4a', '#98a2b8'];
export const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG'];

// ───────────────────────── binders ─────────────────────────
export async function listBinders(): Promise<Binder[]> {
  let b = await idb.all<Binder>('binders');
  if (!b.length) {
    const main: Binder = { id: 'main', name: 'My cards', color: BINDER_COLORS[0], createdAt: Date.now() };
    await idb.put('binders', main.id, main);
    b = [main];
  }
  return b.sort((a, c) => a.createdAt - c.createdAt);
}
export async function saveBinder(b: Binder) { await idb.put('binders', b.id, b); }
export async function deleteBinder(id: string, moveTo?: string) {
  for (const o of await listOwned()) {
    if (o.binderId !== id) continue;
    if (moveTo) await addOwnedStack({ ...o, binderId: moveTo }, o.id);
    else await idb.del('owned', o.id);
  }
  await idb.del('binders', id);
}

// ───────────────────────── owned cards ─────────────────────────
export async function listOwned(binderId?: string): Promise<OwnedCard[]> {
  const all = await idb.all<OwnedCard>('owned');
  return binderId ? all.filter((o) => o.binderId === binderId) : all;
}

const stackKey = (o: Pick<OwnedCard, 'cardId' | 'finish' | 'condition' | 'lang' | 'binderId'>) => `${o.cardId}|${o.finish}|${o.condition}|${o.lang}|${o.binderId}`;

/** Add cards; identical stacks (printing, finish, condition, language, binder) merge. */
export async function addOwned(card: CardData, o: { qty?: number; finish?: Finish; binderId?: string; condition?: string; lang?: string; purchasePrice?: number } = {}): Promise<OwnedCard> {
  return addOwnedStack({
    id: uid(), cardId: card.id, name: card.name, set: card.set, collector: card.collector_number,
    finish: o.finish ?? 'nonfoil', qty: o.qty ?? 1, lang: o.lang ?? 'en', condition: o.condition ?? 'NM',
    binderId: o.binderId ?? 'main', addedAt: Date.now(), purchasePrice: o.purchasePrice,
  });
}

async function addOwnedStack(o: OwnedCard, replacing?: string): Promise<OwnedCard> {
  const all = await idb.all<OwnedCard>('owned');
  const same = all.find((x) => x.id !== replacing && stackKey(x) === stackKey(o));
  if (replacing) await idb.del('owned', replacing);
  if (same) { same.qty += o.qty; await idb.put('owned', same.id, same); return same; }
  await idb.put('owned', o.id, o);
  return o;
}

export async function updateOwned(o: OwnedCard) {
  if (o.qty <= 0) { await idb.del('owned', o.id); return; }
  await addOwnedStack(o, o.id);
}
export async function deleteOwned(id: string) { await idb.del('owned', id); }

/** Total copies owned per card name (any printing, any binder). */
export async function ownedByName(): Promise<Map<string, number>> {
  const m = new Map<string, number>();
  for (const o of await listOwned()) m.set(o.name, (m.get(o.name) ?? 0) + o.qty);
  return m;
}

// ───────────────────────── prices ─────────────────────────
export function unitPrice(o: Pick<OwnedCard, 'finish'>, c?: CardData): number {
  const p = c?.prices;
  if (!p) return 0;
  const v = o.finish === 'foil' ? p.usd_foil ?? p.usd : o.finish === 'etched' ? p.usd_etched ?? p.usd_foil ?? p.usd : p.usd ?? p.usd_foil;
  return v ?? 0;
}

export interface Valuation { value: number; change: number; count: number; priced: number }

/** Current value and the change since the previous daily price snapshot. */
export async function valuate(owned: OwnedCard[]): Promise<Valuation> {
  let value = 0, before = 0, count = 0, priced = 0;
  for (const o of owned) {
    const c = await getCachedById(o.cardId);
    const now = unitPrice(o, c);
    value += now * o.qty;
    count += o.qty;
    if (now) priced += o.qty;
    const h = await priceHistory(o.cardId);
    const prev = h.length >= 2 ? h[h.length - 2] : undefined;
    const pv = prev ? (o.finish === 'foil' ? prev.usd_foil ?? prev.usd : o.finish === 'etched' ? prev.usd_etched ?? prev.usd : prev.usd ?? prev.usd_foil) ?? now : now;
    before += pv * o.qty;
  }
  return { value, change: value - before, count, priced };
}

/** Refresh prices for everything you own (at most once a day per card). */
export async function refreshCollectionPrices(onProgress?: (d: number, t: number) => void) {
  const ids = (await listOwned()).map((o) => o.cardId);
  const n = await refreshPrices(ids, { onProgress });
  await idb.put('meta', 'pricesAt', Date.now());
  return n;
}
export async function lastPriceRefresh(): Promise<number | undefined> { return idb.get<number>('meta', 'pricesAt'); }

// ───────────────────────── import / export ─────────────────────────
export interface ImportRow extends PrintIdent { qty: number; finish: Finish; condition: string; lang: string; purchasePrice?: number }

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  const sep = (text.split('\n')[0].match(/;/g)?.length ?? 0) > (text.split('\n')[0].match(/,/g)?.length ?? 0) ? ';' : text.split('\n')[0].includes('\t') ? '\t' : ',';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

const finishOf = (v: string | undefined): Finish => {
  const s = (v ?? '').toLowerCase().trim();
  if (/etched/.test(s)) return 'etched';
  if (s === 'true' || s === 'yes' || s === '1' || /^foil/.test(s)) return 'foil';
  return 'nonfoil';
};
const condOf = (v?: string) => {
  const s = (v ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return 'NM';
  if (/^(nm|nearmint|mint|m)$/.test(s)) return 'NM';
  if (/^(lp|lightlyplayed|excellent|ex|slightlyplayed|sp)/.test(s)) return 'LP';
  if (/^(mp|moderatelyplayed|good|gd)/.test(s)) return 'MP';
  if (/^(hp|heavilyplayed|played|pl|poor)/.test(s)) return 'HP';
  if (/^(dmg|damaged)/.test(s)) return 'DMG';
  return 'NM';
};

/**
 * Accepts a CSV export (ManaBox, Moxfield, Deckbox, Archidekt, TCGplayer… — columns are
 * matched by name) or a plain list ("4 Sol Ring (C21) 263 *F*").
 */
export function parseCollectionText(text: string): ImportRow[] {
  const first = text.split(/\r?\n/).find((l) => l.trim()) ?? '';
  if (/[,;\t]/.test(first) && /name/i.test(first)) {
    const rows = parseCsv(text);
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
    const iName = col('name', 'card name', 'card', 'cardname');
    const iQty = col('quantity', 'qty', 'count', 'amount', 'total quantity');
    const iSet = col('set code', 'set', 'edition', 'set_code', 'edition code', 'setcode');
    const iCn = col('collector number', 'collector_number', 'card number', 'number', 'cn', 'collector #', 'collectornumber');
    const iFoil = col('foil', 'finish', 'printing', 'is foil');
    const iId = col('scryfall id', 'scryfall_id', 'scryfallid');
    const iCond = col('condition', 'cond');
    const iLang = col('language', 'lang');
    const iPrice = col('purchase price', 'purchase_price', 'price bought', 'acquired price');
    if (iName < 0) return [];
    return rows.slice(1).map((r) => {
      const get = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
      const set = get(iSet);
      return {
        name: get(iName),
        qty: Math.max(1, parseInt(get(iQty) || '1', 10) || 1),
        set: set && set.length <= 6 ? set.toLowerCase() : undefined,
        collector: get(iCn) || undefined,
        id: /^[0-9a-f-]{36}$/i.test(get(iId)) ? get(iId).toLowerCase() : undefined,
        finish: finishOf(get(iFoil)),
        condition: condOf(get(iCond)),
        lang: (get(iLang) || 'en').toLowerCase().slice(0, 3).replace('english', 'en'),
        purchasePrice: parseFloat(get(iPrice)) || undefined,
      } as ImportRow;
    }).filter((r) => r.name);
  }
  const out: ImportRow[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || /^(\/\/|#)/.test(line) || /^(deck|sideboard|commander|maybeboard)$/i.test(line)) continue;
    const foil = /\*(f|foil)\*|\(foil\)|\bfoil\b/i.test(line) ? 'foil' : /\*e\*|\betched\b/i.test(line) ? 'etched' : 'nonfoil';
    line = line.replace(/\*[a-z]+\*/gi, '').replace(/\((foil|etched)\)/gi, '').trim();
    const m = /^(\d+)\s*x?\s+(.+)$/i.exec(line);
    const qty = m ? parseInt(m[1], 10) : 1;
    let name = m ? m[2] : line;
    let set: string | undefined, collector: string | undefined;
    const sm = /^(.*?)\s+[\(\[]([a-z0-9]{2,6})[\)\]](?:\s+([\w★-]+))?\s*$/i.exec(name);
    if (sm) { name = sm[1]; set = sm[2].toLowerCase(); collector = sm[3]; }
    name = name.replace(/\s*\/\/?\s*/g, ' // ').trim();
    out.push({ name, qty, set, collector, finish: foil as Finish, condition: 'NM', lang: 'en' });
  }
  return out;
}

export async function importRows(rows: ImportRow[], binderId: string, onProgress?: (d: number, t: number) => void): Promise<{ added: number; missing: string[] }> {
  const cards = await resolvePrintings(rows, onProgress);
  let added = 0;
  const missing: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const c = cards[i], r = rows[i];
    if (!c) { missing.push(r.name ?? '?'); continue; }
    await addOwned(c, { qty: r.qty, finish: r.finish, condition: r.condition, lang: r.lang, binderId, purchasePrice: r.purchasePrice });
    added += r.qty;
  }
  return { added, missing };
}

export async function exportCsv(owned: OwnedCard[]): Promise<string> {
  const esc = (v: any) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = ['Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,Scryfall ID,Purchase price,Condition,Language,Price (USD)'];
  for (const o of owned) {
    const c = await getCachedById(o.cardId);
    lines.push([o.name, o.set, c?.set_name, o.collector, o.finish === 'nonfoil' ? 'normal' : o.finish, c?.rarity, o.qty, o.cardId, o.purchasePrice, o.condition, o.lang, unitPrice(o, c).toFixed(2)].map(esc).join(','));
  }
  return lines.join('\n');
}
