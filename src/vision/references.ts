/**
 * Reference signature library.
 *  - "scryfall" refs: computed once from the Scryfall image of each deck card.
 *  - "learned" refs: captured from YOUR physical card under real lighting when
 *    you scan your deck (or correct a mis-scan). These make hand/draw scans
 *    extremely reliable because they encode your exact printing, sleeves & foil.
 */
import type { CardData, Signature, StoredSignature } from '../types';
import * as idb from '../data/db';
import { imageBlob } from '../data/scryfall';
import { computeSignature, deserialize, serialize, similarity, SIG_H, SIG_W } from './signature';

const cache = new Map<string, Signature[]>(); // name -> signatures
let loaded = false;

export async function loadAllRefs() {
  if (loaded) return;
  const all = await idb.allSigs();
  for (const s of all) push(s.name, deserialize(s.sig));
  loaded = true;
}

function push(name: string, sig: Signature) {
  const arr = cache.get(name) ?? [];
  arr.push(sig);
  cache.set(name, arr);
}

/** Test hook: inject a signature directly. */
export function __inject(name: string, sig: Signature) {
  push(name, sig);
}

export function refsFor(name: string): Signature[] {
  return cache.get(name) ?? [];
}

export function hasRefs(name: string) {
  return (cache.get(name)?.length ?? 0) > 0;
}

export function allRefNames(): string[] {
  return [...cache.keys()];
}

async function blobToImageData(blob: Blob): Promise<ImageData> {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = SIG_W;
  c.height = SIG_H;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, SIG_W, SIG_H);
  return ctx.getImageData(0, 0, SIG_W, SIG_H);
}

/** Build Scryfall reference signatures for the given cards (skips existing). */
export async function buildRefs(cards: CardData[], onProgress?: (done: number, total: number) => void) {
  await loadAllRefs();
  let done = 0;
  const total = cards.length;
  const queue = [...cards];
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const card = queue.shift()!;
      const key = `${card.name}|scryfall|${card.id}`;
      const exists = await idb.get('sigs', key);
      if (!exists && card.image) {
        const blob = await imageBlob(card.image);
        if (blob) {
          try {
            const sig = computeSignature(await blobToImageData(blob), true);
            const rec: StoredSignature = { key, name: card.name, source: 'scryfall', sig: serialize(sig), createdAt: Date.now() };
            await idb.put('sigs', key, rec);
            push(card.name, sig);
          } catch (e) {
            console.warn('ref failed', card.name, e);
          }
        }
      }
      if (card.art) imageBlob(card.art); // warm art thumbnail cache for offline UI
      onProgress?.(++done, total);
    }
  });
  await Promise.all(workers);
}

/** Store a learned signature from a real camera capture (max 4 per card). */
export async function learn(name: string, sig: Signature) {
  await loadAllRefs();
  const existing = await idb.sigsByName(name);
  const learned = existing.filter((s) => s.source === 'learned').sort((a, b) => a.createdAt - b.createdAt);
  // skip near-duplicates
  for (const s of learned) if (similarity(sig, deserialize(s.sig)) > 0.93) return;
  if (learned.length >= 4) await idb.del('sigs', learned[0].key);
  const key = `${name}|learned|${Date.now()}`;
  await idb.put('sigs', key, { key, name, source: 'learned', sig: serialize(sig), createdAt: Date.now() });
  push(name, sig);
}

export interface Ranked { name: string; score: number }

/** Rank candidate names by visual similarity (max over each name's refs). */
export function rank(sig: Signature, candidates: Iterable<string>): Ranked[] {
  const out: Ranked[] = [];
  for (const name of candidates) {
    const refs = cache.get(name);
    if (!refs?.length) continue;
    let best = -1;
    for (const r of refs) best = Math.max(best, similarity(sig, r));
    out.push({ name, score: best });
  }
  return out.sort((a, b) => b.score - a.score);
}
