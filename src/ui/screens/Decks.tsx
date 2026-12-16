import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Route } from '../App';
import { Icon } from '../icons';
import { CardSearch, CardTile, ManaCost, Sheet, Stepper, useCard } from '../components';
import { addToDeck, deckSize, deckText, emptyDeck, listDecks, parseDecklist, saveDeck } from '../../data/decks';
import type { CardData, Deck } from '../../types';
import * as idb from '../../data/db';
import { cachedCard, getCollection, getCard, isOnline, getNameCatalog } from '../../data/scryfall';
import { buildRefs, hasRefs, loadAllRefs } from '../../vision/references';
import { openScanner } from '../Scanner';
import { toast } from '../../store';
import { info, roles } from '../../engine/cardinfo';

export function Decks({ nav }: { nav: (r: Route) => void }) {
  const [decks, setDecks] = useState<Deck[]>([]);
  useEffect(() => { listDecks().then(setDecks); }, []);
  const create = async () => {
    const d = emptyDeck(`Deck ${decks.length + 1}`);
    await saveDeck(d);
    nav({ name: 'deck', id: d.id });
  };
  return (
    <div class="screen scroll">
      <div class="topbar">
        <button class="icon-btn" onClick={() => nav({ name: 'home' })}><Icon name="back" /></button>
        <h2 class="grow">My decks</h2>
        <button class="btn sm primary" onClick={create}><Icon name="plus" size={18} />New</button>
      </div>
      <div class="pad col" style={{ paddingTop: 0 }}>
        {!decks.length && <div class="empty">No decks yet. Create one, then paste a list or scan your cards.</div>}
        {decks.map((d) => <DeckRow key={d.id} d={d} onClick={() => nav({ name: 'deck', id: d.id })} />)}
      </div>
    </div>
  );
}

function DeckRow({ d, onClick }: { d: Deck; onClick: () => void }) {
  const cmd = useCard(d.commanders[0]);
  return (
    <button class="list-item" onClick={onClick}>
      <div class="thumb-sm" style={{ width: 56, height: 42, backgroundImage: cmd?.art ? `url(${cmd.art})` : undefined }} />
      <div class="grow" style={{ textAlign: 'left' }}>
        <div style={{ fontWeight: 700 }}>{d.name}</div>
        <div class="tiny dim">{d.commanders.join(' & ') || 'No commander set'} · {deckSize(d)} cards</div>
      </div>
      <Icon name="chev" class="dim" size={18} />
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
  useEffect(() => { idb.get<Deck>('decks', id).then((d) => d && setDeck(d)); loadAllRefs().then(() => force((x) => x + 1)); }, [id]);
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

  const prepare = async (d: Deck = deckRef.current!) => {
    if (!isOnline()) { toast('Connect to the internet once to download card data', 'warn'); return; }
    setPrep({ label: 'Downloading card list', done: 0, total: 1 });
    await getNameCatalog();
    setPrep({ label: 'Downloading card data', done: 0, total: d.entries.length });
    const { found, missing, byRequest } = await getCollection(d.entries.map((e) => ({ name: e.name, set: e.set })), (done, total) => setPrep({ label: 'Downloading card data', done, total }));
    // normalise names to Scryfall canonical names (incl. fuzzy-matched ones)
    const canon = new Map(found.map((c) => [c.name.toLowerCase(), c.name]));
    found.forEach((c) => c.faces?.forEach((f) => canon.set(f.name.toLowerCase(), c.name)));
    byRequest.forEach((c, req) => canon.set(req.toLowerCase(), c.name));
    await update((x) => {
      x.entries.forEach((e) => { const n = canon.get(e.name.toLowerCase()); if (n) e.name = n; });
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

        <DeckStats deck={deck} />

        <div class="section-title">Commander</div>
        {deck.commanders.length ? (
          <div class="cardgrid">{deck.commanders.map((c) => <CardTile key={c} name={c} badge="CMDR" onClick={() => setSel(c)} />)}</div>
        ) : (
          <div class="empty small">Tap any card below and choose “Set as commander”.</div>
        )}

        {GROUPS.map(([g]) => grouped.get(g)).map((list, i) => list?.length ? (
          <div key={i}>
            <div class="section-title">{GROUPS[i][0]} <span>{list.reduce((s, e) => s + e.qty, 0)}</span></div>
            <div class="col gap6">
              {list.sort((a, b) => (cachedCard(a.name)?.cmc ?? 0) - (cachedCard(b.name)?.cmc ?? 0)).map((e) => <EntryRow key={e.name} name={e.name} qty={e.qty} scanReady={hasRefs(e.name)} onClick={() => setSel(e.name)} />)}
            </div>
          </div>
        ) : null)}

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

      {sel && (
        <EntrySheet name={sel} deck={deck} onClose={() => setSel(null)} update={update} />
      )}
    </div>
  );
}

function EntryRow({ name, qty, scanReady, onClick }: { name: string; qty: number; scanReady: boolean; onClick: () => void }) {
  const c = useCard(name);
  return (
    <button class="result-row" onClick={onClick}>
      <span style={{ width: 22, fontWeight: 800, color: 'var(--gold)' }}>{qty}</span>
      <div class="grow ellipsis" style={{ textAlign: 'left', fontWeight: 600 }}>{name}</div>
      {!scanReady && <span class="chip warn tiny" title="No scan fingerprint yet">•</span>}
      {c ? <ManaCost cost={c.mana_cost} /> : <span class="tiny dim">no data</span>}
    </button>
  );
}

function EntrySheet({ name, deck, onClose, update }: { name: string; deck: Deck; onClose: () => void; update: (fn: (d: Deck) => void) => Promise<void> }) {
  const c = useCard(name);
  const e = deck.entries.find((x) => x.name === name);
  const isCmd = deck.commanders.includes(name);
  const i = info(name, c);
  return (
    <Sheet title={name} onClose={onClose}>
      <div class="col">
        {c?.image && <img class="big-card" src={c.image} style={{ maxWidth: 220 }} />}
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

function DeckStats({ deck }: { deck: Deck }) {
  const s = useMemo(() => {
    let lands = 0, ramp = 0, draw = 0, removal = 0, wipes = 0, total = 0, cmcSum = 0, nonland = 0;
    const curve = new Array(8).fill(0);
    for (const e of deck.entries) {
      const c = cachedCard(e.name);
      if (!c) continue;
      const i = info(e.name, c);
      total += e.qty;
      if (i.isLand) { lands += e.qty; continue; }
      nonland += e.qty; cmcSum += i.cmc * e.qty;
      curve[Math.min(7, Math.floor(i.cmc))] += e.qty;
      if (i.isRamp) ramp += e.qty;
      if (i.isDraw || i.activatedDraw) draw += e.qty;
      if (i.isRemoval) removal += e.qty;
      if (i.isWipe) wipes += e.qty;
    }
    return { lands, ramp, draw, removal, wipes, total, avg: nonland ? cmcSum / nonland : 0, curve };
  }, [deck]);
  if (!s.total) return null;
  const max = Math.max(1, ...s.curve);
  const tip = (v: number, lo: number, label: string) => (v < lo ? `Consider more ${label} (${v}, aim ${lo}+)` : null);
  const tips = [tip(s.lands, 34, 'lands'), tip(s.ramp, 9, 'ramp'), tip(s.draw, 9, 'card draw'), tip(s.removal, 7, 'removal'), tip(s.wipes, 2, 'board wipes')].filter(Boolean);
  return (
    <div class="card col">
      <div class="row between">
        <h3>Deck analysis</h3>
        <span class="chip">Avg MV {s.avg.toFixed(2)}</span>
      </div>
      <div class="row" style={{ alignItems: 'flex-end', height: 60, gap: 6 }}>
        {s.curve.map((v, i) => (
          <div key={i} class="col gap4 grow" style={{ alignItems: 'center' }}>
            <div style={{ width: '100%', height: (v / max) * 44, background: 'linear-gradient(180deg, var(--gold), var(--gold2))', borderRadius: 4, minHeight: v ? 3 : 0 }} />
            <span class="tiny dim">{i === 7 ? '7+' : i}</span>
          </div>
        ))}
      </div>
      <div class="row wrap gap6">
        <span class="chip">Lands {s.lands}</span><span class="chip">Ramp {s.ramp}</span><span class="chip">Draw {s.draw}</span><span class="chip">Removal {s.removal}</span><span class="chip">Wipes {s.wipes}</span>
      </div>
      {tips.map((t) => <div key={t} class="tiny" style={{ color: 'var(--warn)' }}>• {t}</div>)}
    </div>
  );
}
