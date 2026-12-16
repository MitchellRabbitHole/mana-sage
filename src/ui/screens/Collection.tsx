/**
 * Collection: binders of owned cards, total value with daily change
 * (TCGplayer market prices via Scryfall, refreshed automatically once a day),
 * scanning / searching / importing cards, and CSV export.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Route } from '../App';
import type { Binder, CardData, Finish, OwnedCard } from '../../types';
import { Icon } from '../icons';
import { CardSearch, Sheet, Stepper } from '../components';
import {
  BINDER_COLORS, CONDITIONS, deleteBinder, deleteOwned, exportCsv, importRows, lastPriceRefresh, listBinders, listOwned,
  parseCollectionText, refreshCollectionPrices, saveBinder, uid, unitPrice, updateOwned, valuate, addOwned, type Valuation,
} from '../../data/collection';
import { cachedById, getCachedById, getCard, getPrintings, isOnline } from '../../data/scryfall';
import { openCardView, money } from '../CardView';
import { openScanner } from '../Scanner';
import { toast } from '../../store';

export function Collection({ nav }: { nav: (r: Route) => void }) {
  const [binders, setBinders] = useState<Binder[]>([]);
  const [owned, setOwned] = useState<OwnedCard[]>([]);
  const [val, setVal] = useState<Record<string, Valuation>>({});
  const [total, setTotal] = useState<Valuation | null>(null);
  const [menu, setMenu] = useState(false);
  const [edit, setEdit] = useState<Binder | null>(null);
  const [importing, setImporting] = useState(false);
  const [refreshing, setRefreshing] = useState('');

  async function load() {
    const b = await listBinders();
    const o = await listOwned();
    setBinders(b); setOwned(o);
    const v: Record<string, Valuation> = {};
    for (const x of b) v[x.id] = await valuate(o.filter((y) => y.binderId === x.id));
    setVal(v);
    setTotal(await valuate(o));
  }
  async function refresh(force = false) {
    if (!isOnline()) { if (force) toast('Prices update when you are online', 'warn'); return; }
    const last = await lastPriceRefresh();
    if (!force && last && Date.now() - last < 20 * 3600e3) return;
    setRefreshing('Updating prices…');
    await refreshCollectionPrices((d, t) => setRefreshing(`Updating prices ${d}/${t}`));
    setRefreshing('');
    load();
  }
  useEffect(() => { load().then(() => refresh()); }, []);

  return (
    <div class="screen scroll">
      <div class="topbar">
        <h2 class="grow" style={{ paddingLeft: 4 }}>Collection</h2>
        <button class="icon-btn" onClick={() => setMenu(true)} aria-label="More"><Icon name="list" /></button>
      </div>
      <div class="pad col" style={{ paddingTop: 0 }}>
        <div class="card col" style={{ alignItems: 'center', gap: 4 }}>
          <Donut parts={binders.map((b) => ({ color: b.color, v: val[b.id]?.value ?? 0 }))}>
            {total && total.change !== 0 && <div class="tiny" style={{ color: total.change < 0 ? 'var(--bad)' : 'var(--ok)', fontWeight: 700 }}>{fmtChange(total)}</div>}
            <div style={{ fontSize: 28, fontWeight: 800 }}>{money(total?.value ?? 0)}</div>
            <div class="tiny muted">{(total?.count ?? 0).toLocaleString()} cards</div>
          </Donut>
          <div class="tiny dim">{refreshing || 'TCGplayer market prices · updated daily'}</div>
        </div>

        <div class="row gap6">
          <button class="btn sm primary grow" onClick={async () => {
            const res = await openScanner({ title: 'Scan to collection', subtitle: 'Each card is added as you scan it', candidates: [], learn: true });
            if (!res?.length) return;
            let n = 0;
            for (const r of res) { const c = await getCard(r.name); if (c) { await addOwned(c, { binderId: binders[0]?.id ?? 'main' }); n++; } }
            toast(`Added ${n} card${n === 1 ? '' : 's'} to ${binders[0]?.name ?? 'your collection'}`, 'ok');
            load();
          }}><Icon name="scan" size={18} />Scan</button>
          <button class="btn sm grow" onClick={() => setImporting(true)}><Icon name="list" size={18} />Import</button>
        </div>

        <button class="list-item" onClick={() => nav({ name: 'binder', id: 'all' })}>
          <Icon name="board" />
          <div class="grow" style={{ textAlign: 'left' }}><b>All cards</b><div class="tiny dim">{owned.length} stacks · {(total?.count ?? 0)} cards</div></div>
          <Icon name="chev" size={16} class="dim" />
        </button>
        <div class="section-title">Binders & lists</div>
        {binders.map((b) => (
          <button key={b.id} class="binder" style={{ ['--bc' as any]: b.color }} onClick={() => nav({ name: 'binder', id: b.id })}>
            <div class="grow" style={{ textAlign: 'left' }}><div style={{ fontWeight: 700, fontSize: 17 }}>{b.name}</div><div class="small muted">{val[b.id]?.count ?? 0} cards</div></div>
            <div class="col" style={{ alignItems: 'flex-end', gap: 2 }}>
              <b style={{ fontSize: 17 }}>{money(val[b.id]?.value ?? 0)}</b>
              {val[b.id] && val[b.id].change !== 0 && <span class="tiny" style={{ color: val[b.id].change < 0 ? 'var(--bad)' : 'var(--ok)' }}>{fmtChange(val[b.id])}</span>}
            </div>
          </button>
        ))}
        <button class="btn sm ghost" onClick={() => setEdit({ id: uid(), name: '', color: BINDER_COLORS[binders.length % BINDER_COLORS.length], createdAt: Date.now() })}><Icon name="plus" size={16} />New binder or list</button>
      </div>

      {menu && (
        <Sheet title="Collection" onClose={() => setMenu(false)}>
          <div class="col">
            <button class="btn" onClick={() => { setMenu(false); refresh(true); }}><Icon name="refresh" size={18} />Update prices now</button>
            <button class="btn" onClick={() => { setMenu(false); setImporting(true); }}><Icon name="list" size={18} />Import (CSV or list)</button>
            <button class="btn" onClick={async () => { setMenu(false); download('collection.csv', await exportCsv(owned)); }}><Icon name="deck" size={18} />Export CSV</button>
            <div class="tiny dim">Prices are TCGplayer market prices supplied by Scryfall, refreshed once a day when you open the app online.</div>
          </div>
        </Sheet>
      )}
      {edit && <BinderEditor b={edit} isNew={!binders.some((x) => x.id === edit.id)} binders={binders} onClose={() => { setEdit(null); load(); }} />}
      {importing && <ImportSheet binders={binders} onClose={(n) => { setImporting(false); if (n) load(); }} />}
    </div>
  );
}

export const fmtChange = (v: Valuation) => `${v.change < 0 ? '−' : '+'}${Math.abs(v.change).toFixed(2)} (${v.value - v.change ? ((v.change / (v.value - v.change)) * 100).toFixed(2) : '0.00'}%)`;

function Donut({ parts, children }: { parts: { color: string; v: number }[]; children: any }) {
  const sum = parts.reduce((a, p) => a + p.v, 0);
  const R = 70, C = 2 * Math.PI * R;
  let off = 0;
  return (
    <div style={{ position: 'relative', width: 180, height: 180 }}>
      <svg viewBox="0 0 180 180" width="180" height="180">
        <circle cx="90" cy="90" r={R} fill="none" stroke="var(--panel2)" stroke-width="12" />
        {sum > 0 && parts.filter((p) => p.v > 0).map((p, i) => {
          const len = (p.v / sum) * C;
          const el = <circle key={i} cx="90" cy="90" r={R} fill="none" stroke={p.color} stroke-width="12" stroke-dasharray={`${Math.max(0, len - 2)} ${C}`} stroke-dashoffset={-off} transform="rotate(-90 90 90)" />;
          off += len;
          return el;
        })}
      </svg>
      <div class="col" style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', gap: 0 }}>{children}</div>
    </div>
  );
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function BinderEditor({ b, isNew, binders, onClose }: { b: Binder; isNew: boolean; binders: Binder[]; onClose: () => void }) {
  const [name, setName] = useState(b.name);
  const [color, setColor] = useState(b.color);
  return (
    <Sheet title={isNew ? 'New binder or list' : 'Edit binder'} onClose={onClose}>
      <div class="col">
        <input value={name} placeholder="e.g. Trade binder, Foils, Wishlist" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <div class="row gap6">{BINDER_COLORS.map((c) => <button key={c} class="swatch" style={{ background: c, outline: c === color ? '2px solid #fff' : 'none' }} onClick={() => setColor(c)} aria-label={c} />)}</div>
        <button class="btn primary" disabled={!name.trim()} onClick={async () => { await saveBinder({ ...b, name: name.trim(), color }); onClose(); }}><Icon name="check" size={18} />Save</button>
        {!isNew && binders.length > 1 && (
          <button class="btn sm danger" onClick={async () => {
            const other = binders.find((x) => x.id !== b.id)!;
            const move = confirm(`Move this binder's cards to “${other.name}”? (Cancel deletes them)`);
            if (!move && !confirm('Delete the binder AND its cards?')) return;
            await deleteBinder(b.id, move ? other.id : undefined);
            onClose();
          }}><Icon name="trash" size={16} />Delete binder</button>
        )}
      </div>
    </Sheet>
  );
}

function ImportSheet({ binders, onClose }: { binders: Binder[]; onClose: (n: number) => void }) {
  const [text, setText] = useState('');
  const [binder, setBinder] = useState(binders[0]?.id ?? 'main');
  const [busy, setBusy] = useState('');
  const rows = useMemo(() => parseCollectionText(text), [text]);
  return (
    <Sheet title="Import cards" onClose={() => onClose(0)}>
      <div class="col">
        <div class="small muted">Paste a list (<code>4 Sol Ring (C21) 263 *F*</code>) or a CSV export from ManaBox, Moxfield, Deckbox, Archidekt, TCGplayer and others — or pick the file.</div>
        <input type="file" accept=".csv,.txt,text/csv,text/plain" onChange={async (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) setText(await f.text()); }} />
        <textarea rows={8} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} placeholder={'1 Sol Ring (C21) 263\n4 Island\n1 Smothering Tithe *F*'} />
        <label class="col gap4"><span class="tiny dim">Into binder</span><select class="select" value={binder} onChange={(e) => setBinder((e.target as HTMLSelectElement).value)}>{binders.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <div class="tiny dim">{rows.length ? `${rows.reduce((a, r) => a + r.qty, 0)} cards in ${rows.length} lines` : ''}</div>
        <button class="btn primary" disabled={!rows.length || !!busy} onClick={async () => {
          if (!isOnline()) { toast('Importing needs an internet connection once', 'warn'); return; }
          setBusy('Looking up cards…');
          const r = await importRows(rows, binder, (d, t) => setBusy(`Looking up cards ${d}/${t}`));
          setBusy('');
          toast(`Imported ${r.added} cards${r.missing.length ? ` · ${r.missing.length} not found: ${r.missing.slice(0, 3).join(', ')}` : ''}`, r.missing.length ? 'warn' : 'ok');
          onClose(r.added);
        }}>{busy || 'Import'}</button>
      </div>
    </Sheet>
  );
}

// ───────────────────────── binder / all cards ─────────────────────────
type Sort = 'value' | 'name' | 'set' | 'added' | 'mv';

export function BinderView({ id, nav }: { id: string; nav: (r: Route) => void }) {
  const [binders, setBinders] = useState<Binder[]>([]);
  const [owned, setOwned] = useState<OwnedCard[] | null>(null);
  const [, force] = useState(0);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem('binderSort') as Sort) ?? 'value');
  const [grid, setGrid] = useState(() => localStorage.getItem('binderGrid') === '1');
  const [sel, setSel] = useState<OwnedCard | null>(null);
  const [adding, setAdding] = useState(false);
  const [editB, setEditB] = useState(false);
  const binder = binders.find((b) => b.id === id);
  async function load() {
    setBinders(await listBinders());
    const o = await listOwned(id === 'all' ? undefined : id);
    await Promise.all(o.map((x) => getCachedById(x.cardId)));
    setOwned(o);
  }
  useEffect(() => { load(); }, [id]);
  const list = useMemo(() => {
    if (!owned) return [];
    const n = q.toLowerCase();
    const f = owned.filter((o) => !n || o.name.toLowerCase().includes(n) || o.set === n);
    const price = (o: OwnedCard) => unitPrice(o, cachedById(o.cardId));
    const cmp: Record<Sort, (a: OwnedCard, b: OwnedCard) => number> = {
      value: (a, b) => price(b) * b.qty - price(a) * a.qty,
      name: (a, b) => a.name.localeCompare(b.name),
      set: (a, b) => a.set.localeCompare(b.set) || (parseInt(a.collector) || 0) - (parseInt(b.collector) || 0),
      added: (a, b) => b.addedAt - a.addedAt,
      mv: (a, b) => (cachedById(a.cardId)?.cmc ?? 0) - (cachedById(b.cardId)?.cmc ?? 0) || a.name.localeCompare(b.name),
    };
    return f.sort(cmp[sort]);
  }, [owned, q, sort]);
  const totalV = list.reduce((a, o) => a + unitPrice(o, cachedById(o.cardId)) * o.qty, 0);
  const count = list.reduce((a, o) => a + o.qty, 0);
  return (
    <div class="screen scroll">
      <div class="topbar">
        <button class="icon-btn" onClick={() => nav({ name: 'collection' })}><Icon name="back" /></button>
        <div class="grow" style={{ minWidth: 0 }}>
          <h2 class="ellipsis">{id === 'all' ? 'All cards' : binder?.name ?? ''}</h2>
          <div class="tiny dim">{count} cards · {money(totalV)}</div>
        </div>
        {binder && <button class="icon-btn" onClick={() => setEditB(true)} aria-label="Edit binder"><Icon name="edit" /></button>}
        <button class="icon-btn" onClick={() => setAdding(true)} aria-label="Add cards"><Icon name="plus" /></button>
      </div>
      <div class="pad col" style={{ paddingTop: 0, gap: 10 }}>
        <div class="row gap6">
          <input value={q} placeholder="Filter by name or set code" onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
          <select class="select" value={sort} onChange={(e) => { const v = (e.target as HTMLSelectElement).value as Sort; setSort(v); localStorage.setItem('binderSort', v); }}>
            <option value="value">Value</option><option value="name">Name</option><option value="set">Set</option><option value="added">Recently added</option><option value="mv">Mana value</option>
          </select>
          <button class="icon-btn" onClick={() => { setGrid(!grid); localStorage.setItem('binderGrid', grid ? '0' : '1'); }} aria-label="Toggle view"><Icon name={grid ? 'list' : 'grid'} /></button>
        </div>
        {owned && !owned.length && <div class="empty">No cards here yet. Tap + to scan, search or import.</div>}
        {grid ? (
          <div class="deckgrid">{list.map((o) => <OwnedTile key={o.id} o={o} onClick={() => setSel(o)} />)}</div>
        ) : (
          <div class="col gap6">{list.map((o) => <OwnedRow key={o.id} o={o} onClick={() => setSel(o)} />)}</div>
        )}
      </div>
      {sel && <OwnedEditor o={sel} binders={binders} onClose={() => { setSel(null); load(); }} />}
      {adding && <AddCards binderId={id === 'all' ? binders[0]?.id ?? 'main' : id} onClose={(n) => { setAdding(false); if (n) load(); force((x) => x + 1); }} />}
      {editB && binder && <BinderEditor b={binder} isNew={false} binders={binders} onClose={() => { setEditB(false); load(); listBinders().then((b) => { if (!b.some((x) => x.id === id)) nav({ name: 'collection' }); }); }} />}
    </div>
  );
}

function OwnedRow({ o, onClick }: { o: OwnedCard; onClick: () => void }) {
  const c = cachedById(o.cardId);
  const p = unitPrice(o, c);
  return (
    <button class="result-row" onClick={onClick}>
      <span style={{ width: 22, fontWeight: 800, color: 'var(--gold)' }}>{o.qty}</span>
      <div class="thumb-sm" style={{ backgroundImage: c?.art ? `url(${c.art})` : undefined }} />
      <div class="grow col" style={{ textAlign: 'left', gap: 1, minWidth: 0 }}>
        <div class="ellipsis" style={{ fontWeight: 600 }}>{o.name}{o.finish !== 'nonfoil' && <span class="foil">{o.finish === 'foil' ? ' ✦ Foil' : ' ✦ Etched'}</span>}</div>
        <span class="setline"><span class={`rar ${c?.rarity ?? ''}`} /><span class="ellipsis"><b>{o.set.toUpperCase()}</b> #{o.collector} · {o.condition}{o.lang !== 'en' ? ` · ${o.lang.toUpperCase()}` : ''}</span></span>
      </div>
      <div class="col" style={{ alignItems: 'flex-end', gap: 1 }}><b class="small">{money(p * o.qty)}</b>{o.qty > 1 && <span class="tiny dim">{money(p)} ea</span>}</div>
    </button>
  );
}

function OwnedTile({ o, onClick }: { o: OwnedCard; onClick: () => void }) {
  const c = cachedById(o.cardId);
  return (
    <button class="deckcard" onClick={onClick}>
      <div class={`img ${o.finish !== 'nonfoil' ? 'foilfx' : ''}`}>
        {c?.image ? <img src={c.image.replace('/normal/', '/small/')} alt={o.name} loading="lazy" /> : <div class="ph"><b>{o.name}</b></div>}
        {o.qty > 1 && <span class="qty">×{o.qty}</span>}
      </div>
      <span class="setline"><span class={`rar ${c?.rarity ?? ''}`} /><b>{o.set.toUpperCase()}</b> <span class="grow" /> {money(unitPrice(o, c))}</span>
    </button>
  );
}

function OwnedEditor({ o: o0, binders, onClose }: { o: OwnedCard; binders: Binder[]; onClose: () => void }) {
  const [o, setO] = useState(o0);
  const [prints, setPrints] = useState<CardData[] | null>(null);
  const c = cachedById(o.cardId);
  const save = async () => { await updateOwned(o); onClose(); };
  return (
    <Sheet title={o.name} onClose={save}>
      <div class="col">
        <div class="row" style={{ alignItems: 'flex-start' }}>
          {c?.image && <img src={c.image} style={{ width: 120, borderRadius: 8 }} onClick={() => openCardView({ card: c })} />}
          <div class="col gap6 grow">
            <div class="small muted">{c?.set_name ?? o.set.toUpperCase()} #{o.collector}</div>
            <div style={{ fontSize: 22, fontWeight: 800 }}>{money(unitPrice(o, c))}<span class="tiny dim"> each</span></div>
            <button class="btn xs" onClick={() => c && openCardView({ card: c })}>Card details</button>
            <button class="btn xs" onClick={async () => setPrints(isOnline() ? await getPrintings(o.name) : [])}>Change printing</button>
          </div>
        </div>
        {prints && (
          <div class="col gap6" style={{ maxHeight: 260, overflowY: 'auto' }}>
            {!prints.length && <div class="tiny dim">Connect to the internet to see printings.</div>}
            {prints.map((x) => (
              <button key={x.id} class={`result-row ${x.id === o.cardId ? 'cur' : ''}`} onClick={async () => { const { storePrinting } = await import('../../data/scryfall'); await storePrinting(x); setO({ ...o, cardId: x.id, set: x.set, collector: x.collector_number }); setPrints(null); }}>
                <img src={x.image?.replace('/normal/', '/small/')} style={{ width: 36, borderRadius: 3 }} loading="lazy" alt="" />
                <div class="grow" style={{ textAlign: 'left' }}><div class="small" style={{ fontWeight: 650 }}>{x.set_name}</div><div class="tiny dim">{x.set.toUpperCase()} #{x.collector_number} · {x.released_at?.slice(0, 4)}</div></div>
                <b class="small">{money(x.prices?.usd ?? x.prices?.usd_foil)}</b>
              </button>
            ))}
          </div>
        )}
        <div class="row between"><span>Quantity</span><Stepper value={o.qty} min={0} onChange={(v) => setO({ ...o, qty: v })} /></div>
        <div class="seg">{(['nonfoil', 'foil', 'etched'] as Finish[]).map((x) => <button key={x} class={o.finish === x ? 'on' : ''} onClick={() => setO({ ...o, finish: x })}>{x === 'nonfoil' ? 'Normal' : x === 'foil' ? 'Foil' : 'Etched'}</button>)}</div>
        <div class="seg">{CONDITIONS.map((x) => <button key={x} class={o.condition === x ? 'on' : ''} onClick={() => setO({ ...o, condition: x })}>{x}</button>)}</div>
        <div class="row gap6">
          <label class="col gap4 grow"><span class="tiny dim">Binder</span><select class="select" value={o.binderId} onChange={(e) => setO({ ...o, binderId: (e.target as HTMLSelectElement).value })}>{binders.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          <label class="col gap4" style={{ width: 90 }}><span class="tiny dim">Language</span><input value={o.lang} onInput={(e) => setO({ ...o, lang: (e.target as HTMLInputElement).value.toLowerCase() })} /></label>
          <label class="col gap4" style={{ width: 100 }}><span class="tiny dim">Paid ($)</span><input inputMode="decimal" value={o.purchasePrice ?? ''} onInput={(e) => setO({ ...o, purchasePrice: parseFloat((e.target as HTMLInputElement).value) || undefined })} /></label>
        </div>
        <button class="btn primary" onClick={save}><Icon name="check" size={18} />Save</button>
        <button class="btn sm danger" onClick={async () => { if (confirm(`Remove ${o.qty}× ${o.name}?`)) { await deleteOwned(o.id); onClose(); } }}><Icon name="trash" size={16} />Remove from collection</button>
      </div>
    </Sheet>
  );
}

function AddCards({ binderId, onClose }: { binderId: string; onClose: (n: number) => void }) {
  return (
    <Sheet title="Add cards" onClose={() => onClose(0)}>
      <div class="col">
        <button class="btn primary" onClick={async () => {
          const res = await openScanner({ title: 'Scan to collection', subtitle: 'Each card is added as you scan it', candidates: [], learn: true });
          let n = 0;
          for (const r of res ?? []) { const c = await getCard(r.name); if (c) { await addOwned(c, { binderId }); n++; } }
          if (n) toast(`Added ${n} card${n === 1 ? '' : 's'}`, 'ok');
          onClose(n);
        }}><Icon name="scan" size={18} />Scan cards</button>
        <CardSearch placeholder="Or search by name…" onPick={async (name) => { const c = await getCard(name); if (!c) return toast('Card data unavailable offline', 'warn'); await addOwned(c, { binderId }); toast(`Added ${name}`, 'ok'); onClose(1); }} />
      </div>
    </Sheet>
  );
}
