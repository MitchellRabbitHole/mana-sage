import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { CardData, Permanent } from '../types';
import { cachedCard, getCachedByName, getNameCatalog, imageBlob, getCard } from '../data/scryfall';
import { manaSymbols } from '../engine/mana';
import { stats, isCreaturePerm } from '../engine/game';
import { Icon } from './icons';
import { useToasts } from '../store';
import { normName } from '../vision/fuzzy';

// ── card art with offline blob cache ──
const urlCache = new Map<string, string>();
export function useCard(name?: string): CardData | undefined {
  const [c, setC] = useState<CardData | undefined>(() => (name ? cachedCard(name) : undefined));
  useEffect(() => {
    if (!name) return;
    const m = cachedCard(name);
    if (m) { setC(m); return; }
    let live = true;
    getCachedByName(name).then((x) => live && x && setC(x));
    return () => void (live = false);
  }, [name]);
  return c;
}

export function useArt(url?: string): string | undefined {
  const [u, setU] = useState<string | undefined>(() => (url ? urlCache.get(url) : undefined));
  useEffect(() => {
    if (!url) return;
    if (urlCache.has(url)) { setU(urlCache.get(url)); return; }
    let live = true;
    imageBlob(url).then((b) => {
      if (!live) return;
      const o = b ? URL.createObjectURL(b) : navigator.onLine ? url : undefined;
      if (o) urlCache.set(url, o);
      setU(o);
    });
    return () => void (live = false);
  }, [url]);
  return u;
}

export function ManaCost({ cost }: { cost?: string }) {
  if (!cost) return null;
  return (
    <span class="mana">
      {manaSymbols(cost).map((s, i) => {
        const cls = s.length === 1 && 'WUBRGC'.includes(s) ? s : s.includes('/') ? s.split('/')[0] : '';
        return <span key={i} class={`ms ${cls}`}>{/^[WUBRG]$/.test(s) ? '' : s.replace('/P', 'ᵖ').replace(/^([WUBRG])\/([WUBRG])$/, '')}</span>;
      })}
    </span>
  );
}

export function CardTile(props: {
  name: string;
  perm?: Permanent;
  onClick?: () => void;
  highlight?: boolean;
  selected?: boolean;
  badge?: string;
}) {
  const card = useCard(props.perm?.tokenDef ? undefined : props.name);
  const art = useArt(card?.art);
  const p = props.perm;
  const st = p && isCreaturePerm(p) ? stats(p) : null;
  const ctrs = p ? Object.entries(p.counters).filter(([, v]) => v) : [];
  return (
    <button
      class={`mtg ${p?.tapped ? 'tapped' : ''} ${p?.summoningSick && st ? 'sick' : ''} ${props.highlight ? 'highlight' : ''} ${props.selected ? 'sel' : ''}`}
      onClick={props.onClick}
    >
      {art ? <div class="art" style={{ backgroundImage: `url(${art})` }} /> : <div class="fallback">{p?.tokenDef ? `${p.tokenDef.types}` : card ? card.type_line : 'Card'}</div>}
      <div class="nm">{props.name}</div>
      {st && <div class="pt">{st.p}/{st.t}</div>}
      {ctrs.length > 0 && (
        <div class="ctrs">{ctrs.map(([k, v]) => <span key={k} class="ctr">{k === '+1/+1' || k === '-1/-1' ? `${v}× ${k}` : `${k} ${v}`}</span>)}</div>
      )}
      {(props.badge || p?.isCommander || p?.token) && <span class="tag">{props.badge ?? (p?.isCommander ? 'CMDR' : 'TOKEN')}</span>}
    </button>
  );
}

export function Sheet(props: { title?: ComponentChildren; onClose: () => void; children: ComponentChildren; right?: ComponentChildren }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, []);
  return (
    <>
      <div class="backdrop" onClick={props.onClose} />
      <div class="sheet" role="dialog">
        <div class="grab" />
        {props.title && (
          <div class="sheet-head">
            <div class="grow"><h2>{props.title}</h2></div>
            {props.right}
            <button class="icon-btn" onClick={props.onClose} aria-label="Close"><Icon name="close" /></button>
          </div>
        )}
        <div class="sheet-body">{props.children}</div>
      </div>
    </>
  );
}

export function Toasts() {
  const ts = useToasts();
  return (
    <div class="toasts">
      {ts.map((t) => (
        <div key={t.id} class={`toast ${t.kind}`}>
          <span>{t.text}</span>
          {t.action && <button class="btn xs" onClick={t.action.fn}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  );
}

export function Stepper({ value, onChange, min = -999 }: { value: number; onChange: (v: number) => void; min?: number }) {
  return (
    <div class="stepper">
      <button onClick={() => onChange(Math.max(min, value - 1))}>−</button>
      <div class="v">{value}</div>
      <button onClick={() => onChange(value + 1)}>+</button>
    </div>
  );
}

/** Offline-capable card name search (catalog + cache), Scryfall fallback when online. */
export function CardSearch(props: { onPick: (name: string) => void; prefer?: string[]; placeholder?: string; autoFocus?: boolean }) {
  const [q, setQ] = useState('');
  const [catalog, setCatalog] = useState<string[]>([]);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { getNameCatalog().then(setCatalog); if (props.autoFocus) setTimeout(() => ref.current?.focus(), 250); }, []);
  const results = useMemo(() => {
    const n = normName(q);
    if (n.length < 2) return props.prefer?.slice(0, 12) ?? [];
    const pref = (props.prefer ?? []).filter((x) => normName(x).includes(n));
    const starts: string[] = [];
    const contains: string[] = [];
    for (const name of catalog) {
      const nn = normName(name);
      if (nn.startsWith(n)) starts.push(name);
      else if (contains.length < 30 && nn.includes(n)) contains.push(name);
      if (starts.length > 30) break;
    }
    return [...new Set([...pref, ...starts, ...contains])].slice(0, 30);
  }, [q, catalog]);
  const submit = async () => {
    if (results[0]) return props.onPick(results[0]);
    const c = await getCard(q, { fuzzy: true });
    if (c) props.onPick(c.name);
  };
  return (
    <div class="col">
      <div class="row">
        <input ref={ref} value={q} placeholder={props.placeholder ?? 'Type a card name…'} onInput={(e) => setQ((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && submit()} autocomplete="off" autocapitalize="words" />
      </div>
      {!catalog.length && <div class="tiny dim">Card name list not downloaded yet — connect once to enable offline search.</div>}
      <div class="col gap6">
        {results.map((r) => <SearchRow key={r} name={r} onClick={() => props.onPick(r)} />)}
      </div>
    </div>
  );
}

function SearchRow({ name, onClick }: { name: string; onClick: () => void }) {
  const c = useCard(name);
  const art = useArt(c?.art);
  return (
    <button class="result-row" onClick={onClick}>
      <div class="thumb-sm" style={art ? { backgroundImage: `url(${art})` } : {}} />
      <div class="grow" style={{ textAlign: 'left' }}>
        <div class="ellipsis" style={{ fontWeight: 600 }}>{name}</div>
        {c && <div class="tiny dim ellipsis">{c.type_line}</div>}
      </div>
      {c && <ManaCost cost={c.mana_cost} />}
    </button>
  );
}

export function PlayerDot({ color }: { color: string }) {
  return <span class="dot" style={{ ['--pc' as any]: color }} />;
}
