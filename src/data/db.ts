import { openDB, type IDBPDatabase } from 'idb';
import type { CardData, Deck, Game, StoredSignature } from '../types';

interface Schema {
  cards: { key: string; value: CardData };
  names: { key: string; value: string }; // lowercased name -> card id
  decks: { key: string; value: Deck };
  games: { key: string; value: Game };
  sigs: { key: string; value: StoredSignature; indexes: { byName: string } };
  meta: { key: string; value: any };
  blobs: { key: string; value: Blob };
}

let dbp: Promise<IDBPDatabase<any>> | null = null;

export function db(): Promise<IDBPDatabase<any>> {
  if (!dbp) {
    dbp = openDB('mana-sage', 1, {
      upgrade(d) {
        d.createObjectStore('cards');
        d.createObjectStore('names');
        d.createObjectStore('decks');
        d.createObjectStore('games');
        const s = d.createObjectStore('sigs');
        s.createIndex('byName', 'name');
        d.createObjectStore('meta');
        d.createObjectStore('blobs');
      },
    });
  }
  return dbp;
}

export type Store = keyof Schema;

export async function get<T = any>(store: Store, key: string): Promise<T | undefined> {
  return (await db()).get(store, key);
}
export async function put(store: Store, key: string, value: any): Promise<void> {
  await (await db()).put(store, value, key);
}
export async function del(store: Store, key: string): Promise<void> {
  await (await db()).delete(store, key);
}
export async function all<T = any>(store: Store): Promise<T[]> {
  return (await db()).getAll(store);
}
export async function entries<T = any>(store: Store): Promise<[string, T][]> {
  const d = await db();
  const [keys, vals] = await Promise.all([d.getAllKeys(store), d.getAll(store)]);
  return keys.map((k, i) => [String(k), vals[i]]);
}
export async function sigsByName(name: string): Promise<StoredSignature[]> {
  return (await db()).getAllFromIndex('sigs', 'byName', name);
}
export async function allSigs(): Promise<StoredSignature[]> {
  return (await db()).getAll('sigs');
}

/** Ask the browser not to evict our offline data. */
export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) await navigator.storage.persist();
  } catch {
    /* ignore */
  }
}
