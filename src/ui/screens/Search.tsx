/**
 * Card search backed by Scryfall: free text (full Scryfall syntax accepted)
 * plus filters for formats, colours/identity, types, rarity, mana value, set,
 * price, oracle text, keywords and artist; every Scryfall sort order;
 * printings / artworks grouping; language; and a Sets browser.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Route } from '../App';
import type { CardData } from '../../types';
import { Icon } from '../icons';
import { getSets, isOnline, nextPage, searchCards, type SetInfo } from '../../data/scryfall';
import { openCardView, money } from '../CardView';
import { toast } from '../../store';

const FORMATS = ['standard', 'pioneer', 'modern', 'legacy', 'vintage', 'commander', 'oathbreaker', 'brawl', 'timeless', 'historic', 'pauper'];
const MORE_FORMATS = ['paupercommander', 'penny', 'duel', 'predh', 'premodern', 'oldschool', 'alchemy', 'explorer', 'gladiator', 'standardbrawl'];
const TYPES = ['Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Planeswalker', 'Land', 'Battle', 'Legendary'];
const RARITIES: [string, string][] = [['c', 'Common'], ['u', 'Uncommon'], ['r', 'Rare'], ['m', 'Mythic'], ['s', 'Special']];
const ORDERS: [string, string][] = [['name', 'Name'], ['released', 'Release date'], ['set', 'Set / number'], ['rarity', 'Rarity'], ['color', 'Color'], ['cmc', 'Mana value'], ['usd', 'Price (USD)'], ['eur', 'Price (EUR)'], ['tix', 'Price (MTGO)'], ['power', 'Power'], ['toughness', 'Toughness'], ['edhrec', 'EDHREC rank'], ['penny', 'Penny rank'], ['artist', 'Artist'], ['review', 'Set review']];
const LANGS: [string, string][] = [['', 'Any language'], ['en', 'English'], ['ja', 'Japanese'], ['de', 'German'], ['fr', 'French'], ['it', 'Italian'], ['es', 'Spanish'], ['pt', 'Portuguese'], ['ru', 'Russian'], ['ko', 'Korean'], ['zhs', 'Chinese (S)'], ['zht', 'Chinese (T)']];

interface Filters {
  formats: string[];
  colors: string[];
  colorMode: '=' | '>=' | '<=';
  identity: boolean;
  types: string[];
  rarity: string[];
  mvMin: string; mvMax: string;
  priceMin: string; priceMax: string;
  oracle: string; keyword: string; artist: string; set: string;
  lang: string;
}
const EMPTY: Filters = { formats: [], colors: [], colorMode: '>=', identity: false, types: [], rarity: [], mvMin: '', mvMax: '', priceMin: '', priceMax: '', oracle: '', keyword: '', artist: '', set: '', lang: 'en' };

export function buildQuery(text: string, f: Filters): string {
  const q: string[] = [];
  if (text.trim()) q.push(text.trim());
  f.formats.forEach((x) => q.push(`f:${x}`));
  if (f.colors.length) {
    const key = f.identity ? 'id' : 'c';
    const cs = f.colors.includes('C') ? 'c' : f.colors.join('').toLowerCase();
    q.push(`${key}${f.colorMode}${cs}`);
  }
  f.types.forEach((t) => q.push(`t:${t.toLowerCase()}`));
  if (f.rarity.length) q.push(f.rarity.length === 1 ? `r:${f.rarity[0]}` : `(${f.rarity.map((r) => `r:${r}`).join(' OR ')})`);
  if (f.mvMin) q.push(`mv>=${f.mvMin}`);
  if (f.mvMax) q.push(`mv<=${f.mvMax}`);
  if (f.priceMin) q.push(`usd>=${f.priceMin}`);
  if (f.priceMax) q.push(`usd<=${f.priceMax}`);
  const quote = (s: string) => (/\s/.test(s) ? `"${s.replace(/"/g, '')}"` : s);
  if (f.oracle.trim()) q.push(`o:${quote(f.oracle.trim())}`);
  if (f.keyword.trim()) q.push(`keyword:${quote(f.keyword.trim())}`);
  if (f.artist.trim()) q.push(`a:${quote(f.artist.trim())}`);
  if (f.set.trim()) q.push(`e:${f.set.trim().toLowerCase()}`);
  if (f.lang) q.push(`lang:${f.lang}`);
  return q.join(' ');
}

export function Search({ nav, initial }: { nav: (r: Route) => void; initial?: string }) {
  const [tab, setTab] = useState<'cards' | 'sets'>('cards');
  const [text, setText] = useState(initial ?? '');
  const [f, setF] = useState<Filters>(() => ({ ...EMPTY, ...JSON.parse(localStorage.getItem('searchFilters') ?? '{}') }));
  const [order, setOrder] = useState(() => localStorage.getItem('searchOrder') ?? 'name');
  const [dir, setDir] = useState<'asc' | 'desc'>(() => (localStorage.getItem('searchDir') as 'desc') ?? 'asc');
  const [prints, setPrints] = useState(false);
  const [extras, setExtras] = useState(false);
  const [showFilters, setShowFilters] = useState(!initial);
  const [moreFormats, setMoreFormats] = useState(false);
  const [res, setRes] = useState<{ cards: CardData[]; total: number; next?: string; q: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const q = buildQuery(text, f);
  const active = q !== buildQuery('', EMPTY) || !!text.trim();
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setF((x) => { const n = { ...x, [k]: v }; localStorage.setItem('searchFilters', JSON.stringify(n)); return n; });
  const toggle = (k: 'formats' | 'colors' | 'types' | 'rarity', v: string) => set(k, f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v]);

  async function run(query = q) {
    if (!query.trim() || query.trim() === 'lang:en') { toast('Type a name or choose a filter', 'info'); return; }
    if (!isOnline()) { toast('Search needs an internet connection', 'warn'); return; }
    setBusy(true);
    localStorage.setItem('searchOrder', order); localStorage.setItem('searchDir', dir);
    try {
      const r = await searchCards(query, { order, dir, unique: prints ? 'prints' : 'cards', includeExtras: extras });
      setRes({ ...r, q: query });
      setShowFilters(false);
      if (!r.cards.length) toast(r.warnings?.[0] ?? 'No cards found', 'info');
    } catch (e: any) {
      toast(e?.message || 'Search failed', 'warn');
    } finally { setBusy(false); }
  }
  useEffect(() => { if (initial) run(initial); }, [initial]);
  useEffect(() => { if (res) run(res.q); }, [order, dir, prints, extras]);

  // infinite scroll
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !res?.next) return;
    const io = new IntersectionObserver(async (es) => {
      if (!es[0].isIntersecting || busy || !res.next) return;
      setBusy(true);
      try { const p = await nextPage(res.next); setRes((r) => r && { ...r, cards: [...r.cards, ...p.cards], next: p.next }); } finally { setBusy(false); }
    }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [res?.next, busy]);

  return (
    <div class="screen scroll">
      <div class="topbar col" style={{ alignItems: 'stretch', gap: 10 }}>
        <form class="searchbar" onSubmit={(e) => { e.preventDefault(); run(); }}>
          <Icon name="search" size={20} />
          <input value={text} onInput={(e) => setText((e.target as HTMLInputElement).value)} placeholder="Search cards" autocapitalize="off" enterKeyHint="search" />
          {text && <button type="button" class="dim" onClick={() => setText('')} aria-label="Clear"><Icon name="close" size={18} /></button>}
        </form>
        <div class="seg">
          <button class={tab === 'cards' ? 'on' : ''} onClick={() => setTab('cards')}>Cards</button>
          <button class={tab === 'sets' ? 'on' : ''} onClick={() => setTab('sets')}>Sets</button>
        </div>
      </div>

      {tab === 'sets' ? <Sets onPick={(code, name) => { setTab('cards'); setText(''); setF({ ...EMPTY, lang: f.lang }); setOrder('set'); setDir('asc'); run(`e:${code}${f.lang ? ` lang:${f.lang}` : ''}`); toast(name, 'info'); }} /> : (
        <div class="pad col" style={{ paddingTop: 0, gap: 12 }}>
          <div class="row wrap gap6">
            <select class="select" value={f.lang} onChange={(e) => set('lang', (e.target as HTMLSelectElement).value)}>{LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <select class="select" value={order} onChange={(e) => setOrder((e.target as HTMLSelectElement).value)}>{ORDERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <button class="btn sm" onClick={() => setDir(dir === 'asc' ? 'desc' : 'asc')} aria-label="Sort direction">{dir === 'asc' ? '↑ Asc' : '↓ Desc'}</button>
          </div>
          <label class="toggle"><span>Show every printing</span><input type="checkbox" checked={prints} onChange={(e) => setPrints((e.target as HTMLInputElement).checked)} /></label>
          <label class="toggle"><span>Include tokens, un-cards & extras</span><input type="checkbox" checked={extras} onChange={(e) => setExtras((e.target as HTMLInputElement).checked)} /></label>

          <button class="row between section-title" style={{ margin: '4px 0 0', color: 'var(--gold)' }} onClick={() => setShowFilters(!showFilters)}>
            <span>Filters{active ? ' · on' : ''}</span>
            <span class="row gap6">{active && <span class="chip" onClick={(e) => { e.stopPropagation(); setF({ ...EMPTY }); localStorage.removeItem('searchFilters'); }}>Reset</span>}{showFilters ? '▲' : '▼'}</span>
          </button>
          {showFilters && (
            <div class="col" style={{ gap: 14 }}>
              <Group title="Format">
                <div class="chips">{(moreFormats ? [...FORMATS, ...MORE_FORMATS] : FORMATS).map((x) => <button key={x} class={`chip ${f.formats.includes(x) ? 'on' : ''}`} onClick={() => toggle('formats', x)}>{cap(x)}</button>)}
                  <button class="chip" style={{ color: 'var(--gold)' }} onClick={() => setMoreFormats(!moreFormats)}>{moreFormats ? 'Less' : 'More…'}</button></div>
              </Group>
              <Group title="Colors">
                <div class="row wrap gap6">
                  <select class="select" value={f.colorMode} onChange={(e) => set('colorMode', (e.target as HTMLSelectElement).value as Filters['colorMode'])}>
                    <option value="=">Exactly these</option><option value=">=">Including these</option><option value="<=">At most these</option>
                  </select>
                  <label class="row gap6 small"><input type="checkbox" checked={f.identity} onChange={(e) => set('identity', (e.target as HTMLInputElement).checked)} />Color identity (Commander)</label>
                </div>
                <div class="row gap6" style={{ marginTop: 8 }}>{['W', 'U', 'B', 'R', 'G', 'C'].map((c) => <button key={c} class={`pip ${c} ${f.colors.includes(c) ? 'on' : ''}`} onClick={() => toggle('colors', c)} aria-label={c}>{c}</button>)}</div>
                {f.identity && <div class="tiny dim" style={{ marginTop: 4 }}>To find cards that fit a Commander deck, choose “At most these” with the deck's colours.</div>}
              </Group>
              <Group title="Card type"><div class="chips">{TYPES.map((t) => <button key={t} class={`chip ${f.types.includes(t) ? 'on' : ''}`} onClick={() => toggle('types', t)}>{t}</button>)}</div></Group>
              <Group title="Rarity"><div class="chips">{RARITIES.map(([v, l]) => <button key={v} class={`chip ${f.rarity.includes(v) ? 'on' : ''}`} onClick={() => toggle('rarity', v)}><span class={`rar ${l.toLowerCase()}`} />{l}</button>)}</div></Group>
              <Group title="Mana value"><Range a={f.mvMin} b={f.mvMax} onA={(v) => set('mvMin', v)} onB={(v) => set('mvMax', v)} /></Group>
              <Group title="Price (USD, TCGplayer)"><Range a={f.priceMin} b={f.priceMax} onA={(v) => set('priceMin', v)} onB={(v) => set('priceMax', v)} prefix="$" /></Group>
              <Group title="Rules text contains"><input value={f.oracle} placeholder="e.g. draw a card" onInput={(e) => set('oracle', (e.target as HTMLInputElement).value)} /></Group>
              <Group title="Keyword"><input value={f.keyword} placeholder="e.g. flying, landfall" onInput={(e) => set('keyword', (e.target as HTMLInputElement).value)} /></Group>
              <Group title="Set code"><input value={f.set} placeholder="e.g. mh3 (or use the Sets tab)" onInput={(e) => set('set', (e.target as HTMLInputElement).value)} /></Group>
              <Group title="Artist"><input value={f.artist} placeholder="e.g. Rebecca Guay" onInput={(e) => set('artist', (e.target as HTMLInputElement).value)} /></Group>
              <div class="tiny dim">Tip: the search box accepts full <a href="https://scryfall.com/docs/syntax" target="_blank" rel="noopener">Scryfall syntax</a> too, e.g. <code>t:dragon pow&gt;=5</code>.</div>
            </div>
          )}
          <button class="btn primary" onClick={() => run()} disabled={busy}><Icon name="search" size={18} />{busy && !res ? 'Searching…' : 'Search'}</button>

          {res && (
            <>
              <div class="row between"><span class="small muted">{res.total.toLocaleString()} card{res.total === 1 ? '' : 's'}</span><span class="tiny dim ellipsis" style={{ maxWidth: '60%' }}>{res.q}</span></div>
              <div class="resgrid">{res.cards.map((c) => <ResultCard key={c.id} c={c} order={order} />)}</div>
              <div ref={sentinel} class="tiny dim" style={{ textAlign: 'center', padding: 12 }}>{res.next ? 'Loading more…' : res.cards.length ? 'End of results' : ''}</div>
            </>
          )}
        </div>
      )}
    </div>
  );
  void nav;
}

const cap = (s: string) => s.replace(/^\w/, (c) => c.toUpperCase()).replace('commander', 'commander').replace('Paupercommander', 'Pauper EDH').replace('Predh', 'PreDH').replace('Standardbrawl', 'Std. Brawl').replace('Oldschool', 'Old School');

function Group({ title, children }: { title: string; children: any }) {
  return <div class="col gap6"><div class="small" style={{ fontWeight: 700 }}>{title}</div>{children}</div>;
}

function Range({ a, b, onA, onB, prefix }: { a: string; b: string; onA: (v: string) => void; onB: (v: string) => void; prefix?: string }) {
  return (
    <div class="row gap6" style={{ alignItems: 'center' }}>
      <input inputMode="decimal" value={a} placeholder={`${prefix ?? ''}min`} onInput={(e) => onA((e.target as HTMLInputElement).value.replace(/[^\d.]/g, ''))} style={{ width: 90 }} />
      <span class="dim">to</span>
      <input inputMode="decimal" value={b} placeholder={`${prefix ?? ''}max`} onInput={(e) => onB((e.target as HTMLInputElement).value.replace(/[^\d.]/g, ''))} style={{ width: 90 }} />
    </div>
  );
}

function ResultCard({ c, order }: { c: CardData; order: string }) {
  const [err, setErr] = useState(false);
  const price = c.prices?.usd ?? c.prices?.usd_foil;
  return (
    <button class="rescard" onClick={() => openCardView({ card: c })}>
      {c.image && !err ? <img src={c.image.replace('/normal/', '/small/')} loading="lazy" alt={c.name} onError={() => setErr(true)} /> : <div class="ph"><b>{c.name}</b></div>}
      <div class="tiny row between" style={{ marginTop: 3 }}>
        <span class="dim ellipsis">{c.set.toUpperCase()} #{c.collector_number}</span>
        <b style={{ color: order === 'usd' ? 'var(--gold)' : undefined }}>{price ? money(price) : ''}</b>
      </div>
    </button>
  );
}

function Sets({ onPick }: { onPick: (code: string, name: string) => void }) {
  const [sets, setSets] = useState<SetInfo[] | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('main');
  useEffect(() => { getSets().then(setSets); }, []);
  const MAIN = ['core', 'expansion', 'commander', 'masters', 'draft_innovation', 'funny', 'starter', 'duel_deck', 'from_the_vault', 'spellbook', 'premium_deck', 'arsenal', 'planechase', 'archenemy', 'box'];
  const list = useMemo(() => (sets ?? []).filter((s) => (kind === 'all' || MAIN.includes(s.set_type)) && (!q || s.name.toLowerCase().includes(q.toLowerCase()) || s.code === q.toLowerCase())), [sets, q, kind]);
  if (!sets) return <div class="pad small muted">Loading sets…</div>;
  if (!sets.length) return <div class="pad"><div class="empty">Connect to the internet to load the set list.</div></div>;
  let year = '';
  return (
    <div class="pad col gap6" style={{ paddingTop: 0 }}>
      <div class="row gap6"><input value={q} placeholder="Filter sets" onInput={(e) => setQ((e.target as HTMLInputElement).value)} /><select class="select" value={kind} onChange={(e) => setKind((e.target as HTMLSelectElement).value)}><option value="main">Main sets</option><option value="all">All (promos, tokens…)</option></select></div>
      {list.map((s) => {
        const y = s.released_at?.slice(0, 4) ?? '';
        const head = y !== year ? (year = y) : null;
        return (
          <div key={s.code}>
            {head && <div class="section-title" style={{ margin: '12px 4px 6px' }}>{head}</div>}
            <button class="list-item" style={{ width: '100%' }} onClick={() => onPick(s.code, s.name)}>
              {s.icon_svg_uri ? <img src={s.icon_svg_uri} class="seticon" alt="" loading="lazy" /> : <span class="seticon" />}
              <div class="grow" style={{ textAlign: 'left', minWidth: 0 }}><div class="ellipsis" style={{ fontWeight: 650 }}>{s.name}</div><div class="tiny dim">{s.code.toUpperCase()} · {s.card_count} cards · {s.released_at}</div></div>
              <Icon name="chev" size={16} class="dim" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
