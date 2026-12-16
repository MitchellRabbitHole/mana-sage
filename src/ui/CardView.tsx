/**
 * Card details, openable from anywhere: image (flip for double-faced cards),
 * rules text, set & rarity, TCGplayer prices with history, format legality,
 * other printings, and actions (add to collection / deck).
 */
import { useEffect, useState } from 'preact/hooks';
import type { Binder, CardData, Deck, Finish, OwnedCard } from '../types';
import { Icon } from './icons';
import { ManaCost, Sheet, Stepper } from './components';
import { getById, getCard, getPrintings, isOnline, priceHistory, storePrinting, type PricePoint } from '../data/scryfall';
import { recordView } from '../data/recent';
import { addOwned, listBinders, listOwned } from '../data/collection';
import { addToDeck, listDecks, saveDeck } from '../data/decks';
import { toast } from '../store';

type Target = { card?: CardData; id?: string; name?: string };
let open: ((t: Target | null) => void) | null = null;
export function openCardView(t: Target) { open?.(t); }

export function CardViewHost() {
  const [t, setT] = useState<Target | null>(null);
  useEffect(() => { open = setT; return () => { open = null; }; }, []);
  if (!t) return null;
  return <CardView key={t.card?.id ?? t.id ?? t.name} target={t} onClose={() => setT(null)} onOpen={setT} />;
}

export const money = (v?: number) => (v == null ? '—' : `$${v.toFixed(2)}`);
export const RARITY: Record<string, string> = { common: 'Common', uncommon: 'Uncommon', rare: 'Rare', mythic: 'Mythic rare', special: 'Special', bonus: 'Bonus' };
const FORMATS = ['commander', 'standard', 'pioneer', 'modern', 'legacy', 'vintage', 'pauper', 'brawl', 'oathbreaker', 'historic', 'timeless', 'penny'];

function CardView({ target, onClose, onOpen }: { target: Target; onClose: () => void; onOpen: (t: Target) => void }) {
  const [c, setC] = useState<CardData | undefined>(target.card);
  const [face, setFace] = useState(0);
  const [hist, setHist] = useState<PricePoint[]>([]);
  const [owned, setOwned] = useState<OwnedCard[]>([]);
  const [prints, setPrints] = useState<CardData[] | null>(null);
  const [adding, setAdding] = useState<'collection' | 'deck' | null>(null);
  useEffect(() => {
    (async () => {
      let card = target.card ?? (target.id ? await getById(target.id) : target.name ? await getCard(target.name) : undefined);
      if (!card) { toast('Card not available offline', 'warn'); onClose(); return; }
      if (target.card) await storePrinting(target.card);
      setC(card);
      recordView(card);
      setHist(await priceHistory(card.id));
      setOwned((await listOwned()).filter((o) => o.name === card!.name));
    })();
  }, []);
  if (!c) return null;
  const f = c.faces?.[face];
  const img = f?.image ?? c.image;
  const p = c.prices ?? {};
  return (
    <Sheet title={c.name} onClose={onClose} right={<ManaCost cost={f?.mana_cost ?? c.mana_cost} />}>
      <div class="col">
        <div style={{ position: 'relative' }}>
          {img ? <img class="big-card" src={img} alt={c.name} /> : <div class="empty">No image</div>}
          {c.faces && c.faces.length > 1 && c.faces[1].image && <button class="btn sm cv-flip" onClick={() => setFace(1 - face)}><Icon name="refresh" size={16} />Flip</button>}
        </div>
        <div class="row wrap gap6" style={{ justifyContent: 'center' }}>
          <button class="btn sm primary" onClick={() => setAdding('collection')}><Icon name="plus" size={16} />Collection{owned.length ? ` (${owned.reduce((a, o) => a + o.qty, 0)} owned)` : ''}</button>
          <button class="btn sm" onClick={() => setAdding('deck')}><Icon name="deck" size={16} />Add to deck</button>
        </div>
        <div class="card col gap6" style={{ padding: 12 }}>
          <div class="small" style={{ fontWeight: 650 }}>{f?.type_line ?? c.type_line}</div>
          <div class="oracle" style={{ padding: 0, background: 'none' }}>{f?.oracle_text ?? c.oracle_text}</div>
          {(f?.power ?? c.power) && <div style={{ fontWeight: 800 }}>{f?.power ?? c.power}/{f?.toughness ?? c.toughness}</div>}
          {(f?.loyalty ?? c.loyalty) && <div style={{ fontWeight: 800 }}>Loyalty {f?.loyalty ?? c.loyalty}</div>}
          {c.flavor_text && <div class="small muted" style={{ fontStyle: 'italic' }}>{c.flavor_text}</div>}
        </div>
        <div class="setinfo">
          <div><span class="dim tiny">Set</span><b>{c.set_name ?? c.set.toUpperCase()}</b></div>
          <div><span class="dim tiny">Number</span><b>{c.set.toUpperCase()} #{c.collector_number}</b></div>
          <div><span class="dim tiny">Rarity</span><b class="row gap4" style={{ alignItems: 'center' }}><span class={`rar ${c.rarity ?? ''}`} />{RARITY[c.rarity ?? ''] ?? '—'}</b></div>
          {c.released_at && <div><span class="dim tiny">Released</span><b>{c.released_at}</b></div>}
          {c.artist && <div><span class="dim tiny">Artist</span><b>{c.artist}</b></div>}
          {c.edhrec_rank && <div><span class="dim tiny">EDHREC rank</span><b>#{c.edhrec_rank.toLocaleString()}</b></div>}
        </div>
        <div class="card col gap6" style={{ padding: 12 }}>
          <div class="row between"><h3>Prices</h3><span class="tiny dim">TCGplayer market via Scryfall{c.prices_at ? ` · ${new Date(c.prices_at).toLocaleDateString()}` : ''}</span></div>
          <div class="prices">
            <div><span class="tiny dim">Normal</span><b>{money(p.usd)}</b></div>
            <div><span class="tiny dim">Foil</span><b>{money(p.usd_foil)}</b></div>
            {p.usd_etched != null && <div><span class="tiny dim">Etched</span><b>{money(p.usd_etched)}</b></div>}
            <div><span class="tiny dim">EUR</span><b>{p.eur == null ? '—' : `€${p.eur.toFixed(2)}`}</b></div>
            <div><span class="tiny dim">MTGO</span><b>{p.tix == null ? '—' : `${p.tix} tix`}</b></div>
          </div>
          {hist.length > 1 && <Spark points={hist.map((h) => h.usd ?? h.usd_foil ?? 0)} />}
        </div>
        {owned.length > 0 && (
          <div class="card col gap4" style={{ padding: 12 }}>
            <h3>In your collection</h3>
            {owned.map((o) => <div key={o.id} class="small row between"><span>{o.qty}× {o.set.toUpperCase()} #{o.collector}{o.finish !== 'nonfoil' ? ` · ${o.finish}` : ''} · {o.condition}</span></div>)}
          </div>
        )}
        {c.legalities && (
          <div class="legalgrid">
            {FORMATS.map((fm) => { const v = c.legalities![fm] ?? 'not_legal'; return <div key={fm} class={`lg ${v}`}><span>{fm}</span><b>{v === 'legal' ? 'Legal' : v === 'banned' ? 'Banned' : v === 'restricted' ? 'Restricted' : 'Not legal'}</b></div>; })}
          </div>
        )}
        <div class="col gap6">
          <button class="btn sm ghost" onClick={async () => setPrints(isOnline() ? await getPrintings(c.name) : [])}><Icon name="list" size={16} />Other printings</button>
          {prints && !prints.length && <div class="tiny dim">Connect to the internet to see printings.</div>}
          {prints?.map((x) => (
            <button key={x.id} class={`result-row ${x.id === c.id ? 'cur' : ''}`} onClick={() => onOpen({ card: x })}>
              <img src={x.image?.replace('/normal/', '/small/')} loading="lazy" alt="" style={{ width: 40, borderRadius: 3 }} />
              <div class="grow col" style={{ textAlign: 'left', gap: 1, minWidth: 0 }}>
                <div class="ellipsis" style={{ fontWeight: 650 }}>{x.set_name}</div>
                <div class="tiny dim">{x.set.toUpperCase()} #{x.collector_number} · {x.released_at?.slice(0, 4)} · {RARITY[x.rarity ?? ''] ?? ''}</div>
              </div>
              <b class="small">{money(x.prices?.usd ?? x.prices?.usd_foil)}</b>
            </button>
          ))}
        </div>
      </div>
      {adding === 'collection' && <AddToCollection card={c} onClose={(added) => { setAdding(null); if (added) listOwned().then((o) => setOwned(o.filter((x) => x.name === c.name))); }} />}
      {adding === 'deck' && <AddToDeck card={c} onClose={() => setAdding(null)} />}
    </Sheet>
  );
}

function Spark({ points }: { points: number[] }) {
  const max = Math.max(...points), min = Math.min(...points);
  const W = 300, H = 50;
  const d = points.map((v, i) => `${(i / (points.length - 1)) * W},${H - ((v - min) / Math.max(0.01, max - min)) * (H - 6) - 3}`).join(' ');
  const up = points[points.length - 1] >= points[0];
  return (
    <div class="col gap4">
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 50 }} preserveAspectRatio="none"><polyline points={d} fill="none" stroke={up ? 'var(--ok)' : 'var(--bad)'} stroke-width="2" vector-effect="non-scaling-stroke" /></svg>
      <div class="tiny dim">{points.length} days tracked · low {money(min)} · high {money(max)}</div>
    </div>
  );
}

export function AddToCollection({ card, onClose }: { card: CardData; onClose: (added: boolean) => void }) {
  const [binders, setBinders] = useState<Binder[]>([]);
  const [binder, setBinder] = useState('main');
  const [qty, setQty] = useState(1);
  const [finish, setFinish] = useState<Finish>('nonfoil');
  const [cond, setCond] = useState('NM');
  useEffect(() => { listBinders().then((b) => { setBinders(b); setBinder(b[0].id); }); }, []);
  return (
    <Sheet title="Add to collection" onClose={() => onClose(false)}>
      <div class="col">
        <div class="small muted">{card.name} · {card.set_name ?? card.set.toUpperCase()} #{card.collector_number}</div>
        <div class="row between"><span>Quantity</span><Stepper value={qty} min={1} onChange={setQty} /></div>
        <div class="seg">{(['nonfoil', 'foil', 'etched'] as Finish[]).map((x) => <button key={x} class={finish === x ? 'on' : ''} onClick={() => setFinish(x)}>{x === 'nonfoil' ? 'Normal' : x === 'foil' ? 'Foil' : 'Etched'}</button>)}</div>
        <div class="seg">{['NM', 'LP', 'MP', 'HP', 'DMG'].map((x) => <button key={x} class={cond === x ? 'on' : ''} onClick={() => setCond(x)}>{x}</button>)}</div>
        <label class="col gap4"><span class="tiny dim">Binder</span>
          <select class="select" value={binder} onChange={(e) => setBinder((e.target as HTMLSelectElement).value)}>{binders.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        </label>
        <button class="btn primary" onClick={async () => { await addOwned(card, { qty, finish, condition: cond, binderId: binder }); toast(`Added ${qty}× ${card.name}`, 'ok'); onClose(true); }}><Icon name="check" size={18} />Add</button>
      </div>
    </Sheet>
  );
}

function AddToDeck({ card, onClose }: { card: CardData; onClose: () => void }) {
  const [decks, setDecks] = useState<Deck[]>([]);
  useEffect(() => { listDecks().then(setDecks); }, []);
  return (
    <Sheet title="Add to deck" onClose={onClose}>
      <div class="col gap6">
        {!decks.length && <div class="empty small">No decks yet.</div>}
        {decks.map((d) => (
          <button key={d.id} class="list-item" onClick={async () => { addToDeck(d, card.name); const e = d.entries.find((x) => x.name === card.name); if (e && !e.cardId) e.cardId = card.id; await saveDeck(d); toast(`Added ${card.name} to ${d.name}`, 'ok'); onClose(); }}>
            <div class="grow" style={{ textAlign: 'left' }}><b>{d.name}</b><div class="tiny dim">{d.entries.reduce((a, e) => a + e.qty, 0)} cards{d.entries.some((e) => e.name === card.name) ? ' · already in deck' : ''}</div></div>
            <Icon name="plus" size={18} />
          </button>
        ))}
      </div>
    </Sheet>
  );
}
