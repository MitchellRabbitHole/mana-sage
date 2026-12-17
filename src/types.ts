// ───────────────────────────── Card data ─────────────────────────────
export interface CardFace {
  name: string;
  mana_cost: string;
  type_line: string;
  oracle_text: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  image?: string;
  art?: string;
}

/** Slimmed-down Scryfall card (only what the app needs, keeps IndexedDB small). */
export interface CardData {
  id: string;
  oracle_id: string;
  name: string;
  mana_cost: string;
  cmc: number;
  type_line: string;
  oracle_text: string;
  colors: string[];
  color_identity: string[];
  keywords: string[];
  produced_mana?: string[];
  power?: string;
  toughness?: string;
  loyalty?: string;
  layout: string;
  set: string;
  collector_number: string;
  set_name?: string;
  rarity?: string;
  released_at?: string;
  prices?: Prices;
  prices_at?: number;
  artist?: string;
  legalities?: Record<string, string>;
  flavor_text?: string;
  edhrec_rank?: number;
  image?: string; // normal-size image URL
  art?: string; // art_crop URL
  faces?: CardFace[];
  legal_commander?: boolean;
}

export interface Prices {
  usd?: number;
  usd_foil?: number;
  usd_etched?: number;
  eur?: number;
  tix?: number;
}

// ───────────────────────────── Collection ─────────────────────────────
export type Finish = 'nonfoil' | 'foil' | 'etched';

/** One stack of identical cards you own (same printing, finish, condition, language, binder). */
export interface OwnedCard {
  id: string;
  cardId: string; // Scryfall printing id
  name: string;
  set: string;
  collector: string;
  finish: Finish;
  qty: number;
  lang: string;
  condition: string; // NM, LP, MP, HP, DMG
  binderId: string;
  addedAt: number;
  purchasePrice?: number;
}

export interface Binder {
  id: string;
  name: string;
  color: string;
  createdAt: number;
}

// ───────────────────────────── Decks ─────────────────────────────
export interface DeckEntry {
  name: string;
  qty: number;
  cardId?: string;
  set?: string;
  collector?: string;
}

export interface Deck {
  id: string;
  name: string;
  /** your own notes (the analysis is generated) */
  notes?: string;
  commanders: string[];
  entries: DeckEntry[];
  createdAt: number;
  updatedAt: number;
}

// ───────────────────────────── Vision ─────────────────────────────
/** Lighting-invariant visual descriptor of a card (see vision/signature.ts). */
export interface Signature {
  art: Float32Array; // normalised luminance grid of the art box
  artGx: Float32Array; // horizontal gradient of the art grid
  artGy: Float32Array; // vertical gradient of the art grid
  chroma: Float32Array; // gray-world corrected a/b chroma grid
  full: Float32Array; // whole-card luminance grid (frame, text box layout)
  mask: Uint8Array; // 1 = usable cell, 0 = glare / saturated
}

export interface StoredSignature {
  key: string; // `${name}|${source}|${n}`
  name: string;
  source: 'scryfall' | 'learned';
  sig: SerializedSignature;
  createdAt: number;
}

export interface SerializedSignature {
  art: number[];
  artGx: number[];
  artGy: number[];
  chroma: number[];
  full: number[];
  mask: number[];
}

// ───────────────────────────── Game ─────────────────────────────
export type ZoneId = 'hand' | 'battlefield' | 'graveyard' | 'exile' | 'command' | 'library';

export interface CardRef {
  iid: string; // unique instance id
  name: string;
  token?: boolean;
}

export interface Permanent extends CardRef {
  tapped: boolean;
  counters: Record<string, number>;
  attachedTo?: string;
  summoningSick: boolean;
  faceDown?: boolean;
  note?: string;
  /** user-entered P/T modifications (e.g. +2/+2 until end of turn) */
  ptMod?: { p: number; t: number; eot?: boolean };
  /** token definition when no Scryfall data exists */
  tokenDef?: { power?: number; toughness?: number; types: string; abilities?: string };
  isCommander?: boolean;
  /** For lands, whether it entered this turn tapped etc. */
  enteredTurn?: number;
}

export interface Player {
  id: string;
  name: string;
  color: string;
  isMe: boolean;
  life: number;
  poison: number;
  /** commander damage received, keyed by source player id */
  cmdDamage: Record<string, number>;
  battlefield: Permanent[];
  graveyard: CardRef[];
  exile: CardRef[];
  command: CardRef[];
  hand: CardRef[]; // known cards (only for me)
  handCount: number; // for opponents (estimated)
  libraryCount: number;
  commanders: string[];
  commanderCasts: Record<string, number>;
  eliminated: boolean;
  landsPlayedThisTurn: number;
  /** Cards this player revealed / cast this game (opponent profiling). */
  seen: string[];
}

export type Phase = 'mulligan' | 'untap' | 'upkeep' | 'draw' | 'main1' | 'combat' | 'main2' | 'end';

export interface LogEntry {
  t: number;
  turn: number;
  pid?: string;
  text: string;
}

export interface Game {
  id: string;
  deckId?: string;
  createdAt: number;
  updatedAt: number;
  startingLife: number;
  players: Player[];
  turn: number;
  activeIdx: number;
  phase: Phase;
  mulligans: number;
  log: LogEntry[];
  ended?: boolean;
  /** The ordered library of my deck, as names (unknown order; used for odds). */
  myLibrary: string[];
  /** I've drawn my card for this turn (turn order: untap → upkeep → draw → main…) */
  drewThisTurn?: boolean;
}
