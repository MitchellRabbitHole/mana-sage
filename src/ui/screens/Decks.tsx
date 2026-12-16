import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Route } from '../App';
import { Icon } from '../icons';
import { CardSearch, ManaCost, Sheet, Stepper, useCard } from '../components';
import { addToDeck, deckSize, deckText, emptyDeck, listDecks, parseDecklist, saveDeck } from '../../data/decks';
import type { CardData, Deck, DeckEntry } from '../../types';
import * as idb from '../../data/db';
import { cachedById, cachedCard, getCachedById, getCollection, getCard, getPrintings, isOnline, getNameCatalog, rememberPrinting } from '../../data/scryfall';
import { buildRefs, hasRefs, loadAllRefs } from '../../vision/references';
import { openScanner } from '../Scanner';
import { toast } from '../../store';
import { info, roles } from '../../engine/cardinfo';
import { ownedByName } from '../../data/collection';
import { DeckGuideView, DeckStatsView, MissingSheet } from './DeckInsights';
import { money, openCardView } from '../CardView';
import { stats } from '../../engine/deckanalysis';

export function Decks({ nav }: { nav: (r: Route) => void }) {
  const [decks, setDecks] = useState<Deck[]>([]);
  const [owned, setOwned] = useState<Map<string, number>>(new Map());
  useEffect(() => { listDecks().then(setDecks); ownedByName().then(setOwned); }, []);
  const create = async () => {
    const d = emptyDeck(`Deck ${decks.length + 1}`);
    await saveDeck(d);
    nav({ name: 'deck', id: d.id });
  };
  return (
    <div class="screen scroll">
      <div class="topbar">
        <h2 class="grow" style={{ paddingLeft: 4 }}>Decks</h2>
        <button class="btn sm primary" onClick={create}><Icon name="plus" size={18} />New</button>
      </div>
      <div class="pad col" style={{ paddingTop: 0 }}>
        {!decks.length && <div class="empty">No decks yet. Create one, then paste a list or scan your cards.</div>}
        <div class="decktiles">{decks.sort((a, b) => b.updatedAt - a.updatedAt).map((d) => <DeckRow key={d.id} d={d} owned={owned} onClick={() => nav({ name: 'deck', id: d.id })} />)}</div>
      </div>
    </div>
  );
}

function DeckRow({ d, owned, onClick }: { d: Deck; owned: Map<string, number>; onClick: () => void }) {
  const cmd = useCard(d.commanders[0]);
  const cmd2 = useCard(d.commanders[1]);
  const size = deckSize(d);
  const have = d.entries.reduce((a, e) => a + Math.min(e.qty, owned.get(e.name) ?? 0), 0);
  const ci = [...new Set([...(cmd?.color_identity ?? []), ...(cmd2?.color_identity ?? [])])].sort((a, b) => 'WUBRG'.indexOf(a) - 'WUBRG'.indexOf(b));
  return (
    <button class="decktile" onClick={onClick}>
      <div class="art" style={{ backgroundImage: cmd?.art ? `url(${cmd.art})` : undefined }}>
        <span class="pips">{ci.length ? ci.map((x) => <i key={x} class={`pip ${x}`} />) : <i class="pip C" />}</span>
      </div>
      <div class="meta">
        <b class="ellipsis">{d.name}</b>
        <span class="tiny dim ellipsis">{d.commanders.join(' & ') || 'No commander set'}</span>
        <span class="tiny"><span class={size === 100 ? 'ok' : 'dim'}>{size}/100</span>{owned.size > 0 && size > 0 && <span class="dim"> · own {Math.round((have / size) * 100)}%</span>}</span>
      </div>
    </button>
  );
}

const GROUPS: [string, (c?: CardData) => boolean][] = [
  ['Creatures', (c) => !!c && /Creature/.test(c.type_line.split(' // ')[0])],
  ['Planeswalkers', (c) => !!c && /Planeswalker/.test(c.type_line)],
  ['Instants', (c) => !!c && /Instant/.test(c.type_line)],
  ['Sorceries', (c) => !!c && /Sorcery/.test(c.type_line)],
  ['Artifacts', (c) => !!c && /Artifact/.test(c.type_line)],
  ['Enchantments', (c) => !!c && /Enchantment/.test(c.type_line)],
  ['Lands', (c) => !!c && /Land/.test(c.type_line.split(' // ')[0])],
  ['Other', () => true],
];

export function DeckEditor({ id, nav }: { id: string; nav: (r: Route) => void }) {
  const [deck, setDeckState] = useState<Deck | null>(null);
  // Always mutate the LATEST deck: async flows (import → download) outlive the render they started in.
  const deckRef = useRef<Deck | null>(null);
  const setDeck = (d: Deck) => { deckRef.current = d; setDeckState(d); };
  const [paste, setPaste] = useState(false);
  const [adding, setAdding] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [prep, setPrep] = useState<{ label: string; done: number; total: number } | null>(null);
  const [, force] = useState(0);
  const [tab, setTabState] = useState<'cards' | 'stats' | 'guide'>(() => (sessionStorage.getItem('deckTab') as 'stats') || 'cards');
  const setTab = (t: 'cards' | 'stats' | 'guide') => { sessionStorage.setItem('deckTab', t); setTabState(t); };
  const [owned, setOwned] = useState<Map<string, number>>(new Map());
  const [missing, setMissing] = useState(false);
  useEffect(() => { ownedByName().then(setOwned); }, []);
  const [view, setViewState] = useState<'cards' | 'list'>(() => (localStorage.getItem('deckView') as 'list') || 'cards');
  const setView = (v: 'cards' | 'list') => { localStorage.setItem('deckView', v); setViewState(v); };
  useEffect(() => {
    idb.get<Deck>('decks', id).then((d) => { if (d) { setDeck(d); refreshPrintInfo(d); } });
    loadAllRefs().then(() => force((x) => x + 1));
  }, [id]);
  if (!deck) return null;

  const update = async (fn: (d: Deck) => void) => {
    const d = structuredClone(deckRef.current!);
    fn(d);
    await saveDeck(d);
    setDeck(d);
  };

  const names = deck.entries.map((e) => e.name);

  const withData = names.filter((n) => cachedCard(n)).length;
  const withRefs = names.filter((n) => hasRefs(n)).length;
  const size = deckSize(deck);

  // Card data cached by older versions has no set name/rarity: quietly fetch it (and record which printing each entry is).
  async function refreshPrintInfo(d: Deck) {
    if (!isOnline()) return;
    const stale = d.entries.filter((e) => { const c = cachedById(e.cardId) ?? cachedCard(e.name); return c ? !c.set_name : false; })
      .concat(d.entries.filter((e) => !e.cardId && cachedCard(e.name)?.set_name));
    if (!stale.length) return;
    const { byRequest } = await getCollection(stale.map((e) => ({ name: e.name, set: e.set, collector: e.collector, cardId: e.cardId })));
    if (!byRequest.size || !deckRef.current) return;
    const d2 = structuredClone(deckRef.current);
    d2.entries.forEach((e) => { const c = byRequest.get(e.name); if (c) e.cardId = c.id; });
    await saveDeck(d2);
    setDeck(d2);
  }

  const prepare = async (d: Deck = deckRef.current!) => {
    if (!isOnline()) { toast('Connect to the internet once to download card data', 'warn'); return; }
    setPrep({ label: 'Downloading card list', done: 0, total: 1 });
    await getNameCatalog();
    setPrep({ label: 'Downloading card data', done: 0, total: d.entries.length });
    const { found, missing, byRequest } = await getCollection(d.entries.map((e) => ({ name: e.name, set: e.set, collector: e.collector, cardId: e.cardId })), (done, total) => setPrep({ label: 'Downloading card data', done, total }));
    // normalise names to Scryfall canonical names (incl. fuzzy-matched ones)
    const canon = new Map(found.map((c) => [c.name.toLowerCase(), c.name]));
    found.forEach((c) => c.faces?.forEach((f) => canon.set(f.name.toLowerCase(), c.name)));
    byRequest.forEach((c, req) => canon.set(req.toLowerCase(), c.name));
    await update((x) => {
      x.entries.forEach((e) => { const c = byRequest.get(e.name); if (c) e.cardId = c.id; const n = canon.get(e.name.toLowerCase()); if (n) e.name = n; });
      x.commanders = x.commanders.map((c) => canon.get(c.toLowerCase()) ?? c);
    });
    setPrep({ label: 'Building scan fingerprints', done: 0, total: found.length });
    await buildRefs(found, (done, total) => setPrep({ label: 'Building scan fingerprints', done, total }));
    setPrep(null);
    if (missing.length) toast(`${missing.length} card(s) not found: ${missing.slice(0, 3).join(', ')}`, 'warn');
    else toast('Deck ready for offline play', 'ok');
  };

  const scanDeck = async () => {
    const res = await openScanner({ title: 'Scan your deck', subtitle: 'Hold each card in the frame — it adds automatically', candidates: [], learn: true });
    if (!res?.length) return;
    const ns = res.map((r) => r.name);
    await update((d) => ns.forEach((n) => addToDeck(d, n)));
    toast(`Added ${ns.length} card${ns.length > 1 ? 's' : ''}`, 'ok');
    if (isOnline()) {
      const { found } = await getCollection(ns.map((name) => ({ name })));
      buildRefs(found).then(() => force((x) => x + 1));
    }
  };

  const grouped = new Map<string, typeof deck.entries>();
  for (const e of deck.entries) {
    if (deck.commanders.includes(e.name)) continue;
    const c = cachedCard(e.name);
    const g = GROUPS.find(([, f]) => f(c))![0];
    grouped.set(g, [...(grouped.get(g) ?? []), e]);
  }

  return (
    <div class="screen scroll">
      <div class="topbar">
        <button class="icon-btn" onClick={() => nav({ name: 'decks' })}><Icon name="back" /></button>
        <input value={deck.name} onChange={(e) => update((d) => (d.name = (e.target as HTMLInputElement).value))} style={{ fontWeight: 700, fontSize: 17, background: 'transparent', border: 0, padding: '6px 4px' }} />
      </div>
      <div class="pad col" style={{ paddingTop: 0 }}>
        <div class="card col">
          <div class="row between">
            <div><div style={{ fontSize: 28, fontWeight: 800 }}>{size}<span class="muted" style={{ fontSize: 15 }}> / 100</span></div><div class="tiny dim">cards incl. commander</div></div>
            <div class="col gap4" style={{ alignItems: 'flex-end' }}>
              <span class={`chip ${withData === names.length && names.length ? 'ok' : 'warn'}`}>Data {withData}/{names.length}</span>
              <span class={`chip ${withRefs === names.length && names.length ? 'ok' : 'warn'}`}>Scan-ready {withRefs}/{names.length}</span>
            </div>
          </div>
          {prep ? (
            <div class="col gap6">
              <div class="small muted">{prep.label}… {prep.done}/{prep.total}</div>
              <div class="progress"><div style={{ width: `${(prep.done / Math.max(1, prep.total)) * 100}%` }} /></div>
            </div>
          ) : (
            <div class="row">
              <button class="btn sm primary grow" onClick={scanDeck}><Icon name="scan" size={18} />Scan cards</button>
              <button class="btn sm grow" onClick={() => setPaste(true)}><Icon name="list" size={18} />Paste list</button>
              <button class="icon-btn" onClick={() => setAdding(true)} aria-label="Add by name"><Icon name="plus" /></button>
            </div>
          )}
          {!prep && names.length > 0 && (withData < names.length || withRefs < names.length) && (
            <button class="btn sm ghost" onClick={() => prepare()}><Icon name="wifiOff" size={18} />Prepare for offline play & scanning</button>
          )}
        </div>

        <div class="tabs3">
          <button class={tab === 'cards' ? 'on' : ''} onClick={() => setTab('cards')}>Cards</button>
          <button class={tab === 'stats' ? 'on' : ''} onClick={() => setTab('stats')}>Stats</button>
          <button class={tab === 'guide' ? 'on' : ''} onClick={() => setTab('guide')}>Guide</button>
        </div>

        {tab === 'stats' && <DeckStatsView deck={deck} />}
        {tab === 'guide' && <DeckGuideView deck={deck} onNotes={(t) => update((d) => (d.notes = t))} />}
        {tab === 'cards' && <>
        <div class="row gap6">
          <div class="seg grow">
            <button class={view === 'cards' ? 'on' : ''} onClick={() => setView('cards')}><Icon name="grid" size={16} /> Images</button>
            <button class={view === 'list' ? 'on' : ''} onClick={() => setView('list')}><Icon name="list" size={16} /> List</button>
          </div>
        </div>
        {names.length > 0 && <OwnSummary deck={deck} owned={owned} onClick={() => setMissing(true)} />}

        <div class="section-title">Commander</div>
        {deck.commanders.length ? (
          view === 'cards' ? (
            <div class="deckgrid">{deck.commanders.map((c) => { const e = deck.entries.find((x) => x.name === c) ?? { name: c, qty: 1 }; return <DeckCard key={c} owned={owned.get(c)} e={e} badge="CMDR" scanReady={hasRefs(c)} onClick={() => setSel(c)} />; })}</div>
          ) : (
            <div class="col gap6">{deck.commanders.map((c) => { const e = deck.entries.find((x) => x.name === c) ?? { name: c, qty: 1 }; return <EntryRow key={c} owned={owned.get(c)} e={e} scanReady={hasRefs(c)} onClick={() => setSel(c)} />; })}</div>
          )
        ) : (
          <div class="empty small">Tap any card below and choose “Set as commander”.</div>
        )}

        {GROUPS.map(([g]) => grouped.get(g)).map((list, i) => list?.length ? (
          <div key={i}>
            <div class="section-title">{GROUPS[i][0]} <span>{list.reduce((s, e) => s + e.qty, 0)}</span></div>
            {(() => {
              const sorted = list.sort((a, b) => (cachedCard(a.name)?.cmc ?? 0) - (cachedCard(b.name)?.cmc ?? 0) || a.name.localeCompare(b.name));
              return view === 'cards' ? (
                <div class="deckgrid">{sorted.map((e) => <DeckCard key={e.name} owned={owned.get(e.name)} e={e} scanReady={hasRefs(e.name)} onClick={() => setSel(e.name)} />)}</div>
              ) : (
                <div class="col gap6">{sorted.map((e) => <EntryRow key={e.name} owned={owned.get(e.name)} e={e} scanReady={hasRefs(e.name)} onClick={() => setSel(e.name)} />)}</div>
              );
            })()}
          </div>
        ) : null)}

        </>}

        <button class="btn sm ghost" style={{ marginTop: 24 }} onClick={() => { navigator.clipboard?.writeText(deckText(deck)); toast('Deck list copied', 'ok'); }}>Copy deck list</button>
        <button class="btn sm danger" onClick={async () => { if (confirm('Delete this deck?')) { await idb.del('decks', deck.id); nav({ name: 'decks' }); } }}>Delete deck</button>
      </div>

      {paste && <PasteSheet onClose={() => setPaste(false)} onImport={async (text, replace) => {
        const { entries, commanders } = parseDecklist(text);
        let next: Deck | null = null;
        await update((d) => {
          if (replace) { d.entries = []; d.commanders = []; }
          entries.forEach((e) => { const x = d.entries.find((y) => y.name === e.name); if (x) x.qty += e.qty; else d.entries.push(e); });
          commanders.forEach((c) => !d.commanders.includes(c) && d.commanders.push(c));
          next = d;
        });
        setPaste(false);
        toast(`Imported ${entries.reduce((s, e) => s + e.qty, 0)} cards`, 'ok');
        if (next && isOnline()) prepare(next);
      }} />}

      {adding && (
        <Sheet title="Add card" onClose={() => setAdding(false)}>
          <CardSearch autoFocus onPick={async (n) => { await update((d) => addToDeck(d, n)); setAdding(false); toast(`Added ${n}`, 'ok'); const c = await getCard(n); if (c) buildRefs([c]).then(() => force((x) => x + 1)); }} />
        </Sheet>
      )}

      {missing && <MissingSheet deck={deck} owned={owned} onClose={() => setMissing(false)} />}
      {sel && (
        <EntrySheet name={sel} deck={deck} onClose={() => setSel(null)} update={update} onPrinting={(c) => buildRefs([c]).then(() => force((x) => x + 1))} />
      )}
    </div>
  );
}

/** The card for a deck entry: its chosen printing when known, else whatever printing the name resolves to. */
function useEntryCard(name: string, cardId?: string): CardData | undefined {
  const byName = useCard(name);
  const [c, setC] = useState<CardData | undefined>(() => cachedById(cardId));
  useEffect(() => {
    if (!cardId) { setC(undefined); return; }
    const m = cachedById(cardId);
    if (m) { setC(m); return; }
    let live = true;
    getCachedById(cardId).then((x) => live && setC(x));
    return () => void (live = false);
  }, [cardId]);
  return c ?? byName;
}

const RARITY: Record<string, string> = { common: 'Common', uncommon: 'Uncommon', rare: 'Rare', mythic: 'Mythic rare', special: 'Special', bonus: 'Bonus' };

function SetLine({ c, short }: { c?: CardData; short?: boolean }) {
  if (!c?.set) return <span class="tiny dim">{c ? '' : 'no data yet'}</span>;
  return (
    <span class="setline" title={`${c.set_name ?? c.set.toUpperCase()} · #${c.collector_number}${c.rarity ? ' · ' + (RARITY[c.rarity] ?? c.rarity) : ''}`}>
      <span class={`rar ${c.rarity ?? ''}`} />
      {short ? (
        <span class="ellipsis"><b>{c.set.toUpperCase()}</b> · #{c.collector_number}</span>
      ) : (
        <span class="ellipsis">{c.set_name ?? ''} <b>({c.set.toUpperCase()})</b> · #{c.collector_number}</span>
      )}
    </span>
  );
}

const ownCls = (qty: number, owned?: number) => (owned == null ? 'none' : owned >= qty ? 'all' : 'some');
const ownTitle = (qty: number, owned?: number) => (owned == null ? 'Not in your collection' : `You own ${owned}`);

function OwnSummary({ deck, owned, onClick }: { deck: Deck; owned: Map<string, number>; onClick: () => void }) {
  const size = deckSize(deck);
  const have = deck.entries.reduce((a, e) => a + Math.min(e.qty, owned.get(e.name) ?? 0), 0);
  const value = useMemo(() => stats(deck).value, [deck]);
  return (
    <button class="ownbar" onClick={onClick}>
      <div class="grow col gap4" style={{ textAlign: 'left' }}>
        <div class="small"><b>{have}</b><span class="muted"> of {size} cards in your collection</span>{size - have > 0 && <span class="muted"> · <u>see missing</u></span>}</div>
        <div class="progress"><div style={{ width: `${(have / Math.max(1, size)) * 100}%` }} /></div>
      </div>
      <div class="col" style={{ alignItems: 'flex-end' }}><b>{money(value)}</b><span class="tiny dim">deck value</span></div>
    </button>
  );
}

function DeckCard({ e, badge, scanReady, owned, onClick }: { e: DeckEntry; badge?: string; scanReady: boolean; owned?: number; onClick: () => void }) {
  const c = useEntryCard(e.name, e.cardId);
  const [failed, setFailed] = useState(false);
  return (
    <button class="deckcard" onClick={onClick} aria-label={e.name}>
      <div class="img">
        {c?.image && !failed ? <img src={c.image} alt={e.name} loading="lazy" decoding="async" onError={() => setFailed(true)} /> : <div class="ph"><b>{e.name}</b><span>{c?.type_line ?? ''}</span></div>}
        {e.qty > 1 && <span class="qty">×{e.qty}</span>}
        {badge && <span class="badge">{badge}</span>}
        {!scanReady && <span class="noscan" title="No scan fingerprint yet" />}
        <span class={`own ${ownCls(e.qty, owned)}`} title={ownTitle(e.qty, owned)} />
      </div>
      <SetLine c={c} short />
    </button>
  );
}

function EntryRow({ e, scanReady, owned, onClick }: { e: DeckEntry; scanReady: boolean; owned?: number; onClick: () => void }) {
  const c = useEntryCard(e.name, e.cardId);
  return (
    <button class="result-row" onClick={onClick}>
      <span style={{ width: 18, fontWeight: 800, color: 'var(--gold)' }}>{e.qty}</span>
      <div class="thumb-sm" style={{ backgroundImage: c?.art ? `url(${c.art})` : undefined }} />
      <div class="grow col" style={{ textAlign: 'left', gap: 1, minWidth: 0 }}>
        <div class="ellipsis" style={{ fontWeight: 600 }}>{e.name}</div>
        <SetLine c={c} />
      </div>
      {!scanReady && <span class="chip warn tiny" title="No scan fingerprint yet">•</span>}
      <span class={`own inline ${ownCls(e.qty, owned)}`} title={ownTitle(e.qty, owned)} />
      {c && <ManaCost cost={c.mana_cost} />}
    </button>
  );
}

function EntrySheet({ name, deck, onClose, update, onPrinting }: { name: string; deck: Deck; onClose: () => void; update: (fn: (d: Deck) => void) => Promise<void>; onPrinting: (c: CardData) => void }) {
  const e = deck.entries.find((x) => x.name === name);
  const c = useEntryCard(name, e?.cardId);
  const [printings, setPrintings] = useState(false);
  const isCmd = deck.commanders.includes(name);
  const i = info(name, c);
  if (printings && c) {
    return (
      <PrintingsSheet card={c} onClose={() => setPrintings(false)} onPick={async (p) => {
        await rememberPrinting(p);
        await update((d) => { const x = d.entries.find((y) => y.name === name); if (x) { x.cardId = p.id; x.set = p.set; x.collector = p.collector_number; } });
        onPrinting(p);
        setPrintings(false);
        toast(`Switched to ${p.set_name ?? p.set.toUpperCase()} #${p.collector_number}`, "ok");
      }} />
    );
  }
  return (
    <Sheet title={name} onClose={onClose}>
      <div class="col">
        {c?.image && <img class="big-card" src={c.image} style={{ maxWidth: 240 }} />}
        {c?.set && (
          <div class="setinfo">
            <div><span class="dim tiny">Set</span><b>{c.set_name ?? c.set.toUpperCase()}</b></div>
            <div><span class="dim tiny">Code</span><b>{c.set.toUpperCase()}</b></div>
            <div><span class="dim tiny">Number</span><b>#{c.collector_number}</b></div>
            <div><span class="dim tiny">Rarity</span><b class="row gap4" style={{ alignItems: 'center' }}><span class={`rar ${c.rarity ?? ''}`} />{RARITY[c.rarity ?? ''] ?? c.rarity ?? '—'}</b></div>
            {c.released_at && <div><span class="dim tiny">Released</span><b>{c.released_at.slice(0, 4)}</b></div>}
          </div>
        )}
        {c && <div class="row gap6"><button class="btn sm grow" onClick={() => setPrintings(true)}><Icon name="refresh" size={16} />Change printing</button><button class="btn sm grow" onClick={() => openCardView({ card: c })}><Icon name="info" size={16} />Details & prices</button></div>}
        {c && <div class="tiny dim">Pick the printing you actually own — it makes camera scanning more accurate.</div>}
        <div class="row wrap gap6">{roles(i).map((r) => <span key={r} class="chip on">{r}</span>)}</div>
        {e && (
          <div class="row between">
            <span class="muted">Quantity</span>
            <Stepper value={e.qty} min={0} onChange={(v) => update((d) => { const x = d.entries.find((y) => y.name === name)!; x.qty = v; if (!v) { d.entries = d.entries.filter((y) => y.name !== name); d.commanders = d.commanders.filter((y) => y !== name); } })} />
          </div>
        )}
        <button class="btn" onClick={() => update((d) => { d.commanders = isCmd ? d.commanders.filter((x) => x !== name) : [...d.commanders, name]; }).then(onClose)}><Icon name="crown" size={18} />{isCmd ? 'Remove as commander' : 'Set as commander'}</button>
        {c && <div class="oracle">{c.oracle_text}</div>}
      </div>
    </Sheet>
  );
}

function PrintingsSheet({ card, onClose, onPick }: { card: CardData; onClose: () => void; onPick: (c: CardData) => void }) {
  const [list, setList] = useState<CardData[] | null>(null);
  useEffect(() => { getPrintings(card.name).then(setList); }, [card.name]);
  return (
    <Sheet title="Choose printing" onClose={onClose}>
      <div class="col gap6">
        {!isOnline() && <div class="empty small">Connect to the internet to see other printings.</div>}
        {isOnline() && !list && <div class="small muted">Loading printings…</div>}
        {list && !list.length && isOnline() && <div class="empty small">No other printings found.</div>}
        {list?.map((p) => (
          <button key={p.id} class={`result-row ${p.id === card.id ? 'cur' : ''}`} onClick={() => onPick(p)}>
            <img src={p.image} loading="lazy" alt="" style={{ width: 44, borderRadius: 3, flex: 'none' }} />
            <div class="grow col" style={{ textAlign: 'left', gap: 2, minWidth: 0 }}>
              <div class="ellipsis" style={{ fontWeight: 650 }}>{p.set_name}</div>
              <SetLine c={p} short />
              <div class="tiny dim">{p.released_at?.slice(0, 4)} · {RARITY[p.rarity ?? ''] ?? p.rarity}</div>
            </div>
            {p.id === card.id && <Icon name="check" size={18} />}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

function PasteSheet({ onClose, onImport }: { onClose: () => void; onImport: (t: string, replace: boolean) => void }) {
  const [t, setT] = useState('');
  const [replace, setReplace] = useState(false);
  const preview = useMemo(() => parseDecklist(t), [t]);
  return (
    <Sheet title="Paste deck list" onClose={onClose}>
      <div class="col">
        <div class="small muted">Works with Moxfield, Archidekt, MTGO, EDHREC exports. Mark the commander with a “Commander” header or *CMDR*.</div>
        <textarea rows={10} value={t} onInput={(e) => setT((e.target as HTMLTextAreaElement).value)} placeholder={'Commander\n1 Atraxa, Praetors\' Voice\n\nDeck\n1 Sol Ring\n1 Arcane Signet\n10 Forest\n…'} />
        <div class="row between small">
          <span class="muted">{preview.entries.reduce((s, e) => s + e.qty, 0)} cards{preview.commanders.length ? ` · Commander: ${preview.commanders.join(', ')}` : ''}</span>
          <label class="row gap6"><input type="checkbox" style={{ width: 18 }} checked={replace} onChange={(e) => setReplace((e.target as HTMLInputElement).checked)} />Replace</label>
        </div>
        <button class="btn primary" disabled={!preview.entries.length} onClick={() => onImport(t, replace)}>Import</button>
      </div>
    </Sheet>
  );
}
