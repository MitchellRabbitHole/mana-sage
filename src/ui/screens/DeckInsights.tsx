/** Deck “Stats” and “Guide” tabs: mana curve by colour, pips, production, roles, value; generated play guide + notes. */
import { useMemo, useState } from 'preact/hooks';
import type { CardData, Deck } from '../../types';
import { COLORS, COLOR_HEX, COLOR_NAME, guide, rows, stats } from '../../engine/deckanalysis';
import { Icon } from '../icons';
import { Sheet } from '../components';
import { money, openCardView } from '../CardView';
import { cachedById, cachedCard } from '../../data/scryfall';

const KEYS = ['W', 'U', 'B', 'R', 'G', 'M', 'C'];

export function DeckStatsView({ deck }: { deck: Deck }) {
  const s = useMemo(() => stats(deck), [deck]);
  const [generic, setGeneric] = useState(false);
  if (!s.total) return <div class="empty">Add cards (and prepare card data) to see statistics.</div>;
  const maxCol = Math.max(1, ...s.curve.map((c) => Object.values(c).reduce((a, b) => a + b, 0)));
  const used = KEYS.filter((k) => s.curve.some((c) => c[k]));
  const pipParts = [...COLORS.map((c) => ({ k: c, v: s.pips[c] ?? 0 })), { k: 'C', v: (s.pips.C ?? 0) + (generic ? s.generic : 0) }].filter((p) => p.v > 0);
  const prodParts = [...COLORS.map((c) => ({ k: c, v: s.production[c] ?? 0 })), { k: 'C', v: s.production.C ?? 0 }].filter((p) => p.v > 0);
  const typeMax = Math.max(1, ...Object.values(s.types));
  return (
    <div class="col gap12">
      <div class="statgrid">
        <div><b>{s.total}</b><span>cards</span></div>
        <div><b>{s.lands}</b><span>lands</span></div>
        <div><b>{s.avgMv.toFixed(2)}</b><span>avg. mana value</span></div>
        <div><b>{money(s.value)}</b><span>{s.priced < s.total ? `value (${s.priced} priced)` : 'deck value'}</span></div>
      </div>

      <div class="card col">
        <div class="row between"><h3>Mana value</h3><span class="tiny dim">non-land cards</span></div>
        <div class="bars">
          {s.curve.map((c, i) => {
            const tot = Object.values(c).reduce((a, b) => a + b, 0);
            return (
              <div key={i} class="bar">
                <span class="tiny">{tot || ''}</span>
                <div class="stack" style={{ height: `${(tot / maxCol) * 100}%` }}>
                  {KEYS.filter((k) => c[k]).map((k) => <i key={k} style={{ flex: c[k], background: COLOR_HEX[k] }} />)}
                </div>
                <span class="tiny dim">{i === 7 ? '7+' : i}</span>
              </div>
            );
          })}
        </div>
        <div class="legend">{used.map((k) => <span key={k}><i style={{ background: COLOR_HEX[k] }} />{COLOR_NAME[k]}</span>)}</div>
      </div>

      <div class="card col">
        <div class="row between"><h3>Mana costs</h3><label class="row gap6 tiny"><input type="checkbox" style={{ width: 16 }} checked={generic} onChange={(e) => setGeneric((e.target as HTMLInputElement).checked)} />Include generic</label></div>
        <Pie parts={pipParts} unit="symbols" />
      </div>

      <div class="card col">
        <div class="row between"><h3>Mana production</h3><span class="tiny dim">sources per colour</span></div>
        <Pie parts={prodParts} unit="sources" />
        {COLORS.filter((c) => (s.pips[c] ?? 0) > 0).map((c) => {
          const share = (s.pips[c] ?? 0) / Math.max(1, COLORS.reduce((a, x) => a + (s.pips[x] ?? 0), 0));
          const srcShare = (s.production[c] ?? 0) / Math.max(1, COLORS.reduce((a, x) => a + (s.production[x] ?? 0), 0));
          return (
            <div key={c} class="row tiny gap6">
              <i class={`pip ${c}`} /><span class="grow">{COLOR_NAME[c]}: {Math.round(share * 100)}% of costs · {Math.round(srcShare * 100)}% of sources</span>
              {srcShare + 0.08 < share && <span style={{ color: 'var(--warn)' }}>low</span>}
            </div>
          );
        })}
      </div>

      <div class="card col">
        <h3>Card types</h3>
        {Object.entries(s.types).sort((a, b) => b[1] - a[1]).map(([t, n]) => (
          <div key={t} class="hbar"><span>{t}</span><div><i style={{ width: `${(n / typeMax) * 100}%` }} /></div><b>{n}</b></div>
        ))}
      </div>

      <div class="card col">
        <h3>Roles</h3>
        <div class="rolegrid">
          {([['ramp', 'Ramp', 10], ['draw', 'Card draw', 10], ['removal', 'Removal', 8], ['wipes', 'Board wipes', 3], ['counters', 'Counterspells', 0], ['tutors', 'Tutors', 0], ['protection', 'Protection', 0], ['recursion', 'Recursion', 0]] as const).map(([k, label, aim]) => (
            <div key={k} class={aim && s.roles[k] < aim - 1 ? 'low' : ''}><b>{s.roles[k]}</b><span>{label}</span>{aim ? <em>aim {aim}</em> : null}</div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Pie({ parts, unit }: { parts: { k: string; v: number }[]; unit: string }) {
  const sum = parts.reduce((a, p) => a + p.v, 0);
  if (!sum) return <div class="tiny dim">No data</div>;
  let a0 = -Math.PI / 2;
  const arcs = parts.map((p) => {
    const a1 = a0 + (p.v / sum) * Math.PI * 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const P = (a: number, r: number) => `${60 + r * Math.cos(a)} ${60 + r * Math.sin(a)}`;
    const d = parts.length === 1 ? 'M60 6 A54 54 0 1 1 59.99 6 Z' : `M60 60 L${P(a0, 54)} A54 54 0 ${large} 1 ${P(a1, 54)} Z`;
    a0 = a1;
    return <path key={p.k} d={d} fill={COLOR_HEX[p.k]} stroke="var(--panel)" stroke-width="1.5" />;
  });
  return (
    <div class="row gap12" style={{ alignItems: 'center' }}>
      <svg viewBox="0 0 120 120" width="120" height="120">{arcs}<circle cx="60" cy="60" r="26" fill="var(--panel)" /><text x="60" y="64" text-anchor="middle" fill="currentColor" font-size="14" font-weight="800">{sum}</text></svg>
      <div class="col gap4 grow">
        {parts.map((p) => <div key={p.k} class="row small gap6"><i class="dot" style={{ background: COLOR_HEX[p.k] }} /><span class="grow">{COLOR_NAME[p.k]}</span><b>{p.v}</b><span class="tiny dim" style={{ width: 36, textAlign: 'right' }}>{Math.round((p.v / sum) * 100)}%</span></div>)}
        <div class="tiny dim">{unit}</div>
      </div>
    </div>
  );
}

export function DeckGuideView({ deck, onNotes }: { deck: Deck; onNotes: (t: string) => void }) {
  const g = useMemo(() => guide(deck), [deck]);
  const [notes, setNotes] = useState(deck.notes ?? '');
  const [hand, setHand] = useState<string[] | null>(null);
  const draw = () => {
    const pool: string[] = [];
    rows(deck).filter((r) => !r.commander).forEach((r) => { for (let i = 0; i < r.qty; i++) pool.push(r.name); });
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    setHand(pool.slice(0, 7));
  };
  const nameBtn = (n: string) => <button class="link" onClick={() => openCardView({ name: n })}>{n}</button>;
  if (!deck.entries.length) return <div class="empty">Add cards to get a play guide.</div>;
  return (
    <div class="col gap12">
      <div class="card col">
        <div class="row gap6"><Icon name="brain" size={18} /><h3>How this deck plays</h3></div>
        {g.summary.map((t, i) => <p key={i} class="small" style={{ margin: 0 }}>{t}</p>)}
      </div>
      {g.themes.length > 0 && (
        <div class="card col">
          <h3>Themes</h3>
          {g.themes.map((t) => (
            <div key={t.label} class="col gap4">
              <div class="row between"><b>{t.label}</b><span class="chip">{t.count} cards</span></div>
              <div class="tiny muted">{t.examples.join(' · ')}</div>
              <div class="small">{t.tip}</div>
            </div>
          ))}
        </div>
      )}
      <div class="card col">
        <h3>Game plan</h3>
        {g.plan.map((p) => <div key={p.phase} class="feature"><div class="ic small" style={{ width: 'auto', padding: '0 8px' }}>{p.phase}</div><div class="small">{p.text}</div></div>)}
      </div>
      {g.wincons.length > 0 && (
        <div class="card col">
          <h3>Ways to win</h3>
          {g.wincons.map((w) => <div key={w.name} class="small">{nameBtn(w.name)} <span class="muted">— {w.why}</span></div>)}
        </div>
      )}
      {g.keyCards.length > 0 && (
        <div class="card col">
          <h3>Key cards</h3>
          {g.keyCards.map((w) => <div key={w.name} class="small">{nameBtn(w.name)} <span class="muted">— {w.why}</span></div>)}
        </div>
      )}
      <div class="card col">
        <h3>Mulligans</h3>
        {g.mulligan.map((t, i) => <div key={i} class="small">• {t}</div>)}
        <button class="btn sm" onClick={draw}><Icon name="hand" size={16} />{hand ? 'Draw another sample hand' : 'Draw a sample opening hand'}</button>
        {hand && (
          <div class="carousel">{hand.map((n, i) => { const c = cachedCard(n); return <button key={i} class="thumbcard" onClick={() => openCardView({ name: n })}>{c?.image ? <img src={c.image.replace('/normal/', '/small/')} alt={n} /> : <div class="ph"><b>{n}</b></div>}</button>; })}</div>
        )}
      </div>
      {g.warnings.length > 0 && (
        <div class="card col">
          <h3>Things to improve</h3>
          {g.warnings.map((t, i) => <div key={i} class="small" style={{ color: 'var(--warn)' }}>• {t}</div>)}
        </div>
      )}
      {g.tips.length > 0 && (
        <div class="card col">
          <h3>Tips</h3>
          {g.tips.map((t, i) => <div key={i} class="small">• {t}</div>)}
        </div>
      )}
      <div class="card col">
        <div class="row gap6"><Icon name="note" size={18} /><h3>My notes</h3></div>
        <textarea rows={5} value={notes} placeholder="Your own notes: combos, play patterns, cards to swap…" onInput={(e) => setNotes((e.target as HTMLTextAreaElement).value)} onBlur={() => notes !== (deck.notes ?? '') && onNotes(notes)} />
      </div>
      <div class="tiny dim" style={{ textAlign: 'center' }}>The guide is generated on your phone from the cards' rules text — no AI service involved.</div>
    </div>
  );
}

/** Cards the deck needs that aren't in your collection, with what they'd cost. */
export function MissingSheet({ deck, owned, onClose }: { deck: Deck; owned: Map<string, number>; onClose: () => void }) {
  const list = deck.entries.map((e) => ({ e, need: e.qty - (owned.get(e.name) ?? 0), c: (cachedById(e.cardId) ?? cachedCard(e.name)) as CardData | undefined })).filter((x) => x.need > 0);
  const cost = list.reduce((a, x) => a + (x.c?.prices?.usd ?? x.c?.prices?.usd_foil ?? 0) * x.need, 0);
  return (
    <Sheet title={`Missing cards (${list.reduce((a, x) => a + x.need, 0)})`} onClose={onClose}>
      <div class="col gap6">
        {!list.length && <div class="empty">You own every card in this deck. 🎉</div>}
        {list.length > 0 && <div class="small muted">About <b>{money(cost)}</b> at TCGplayer market prices.</div>}
        {list.sort((a, b) => (b.c?.prices?.usd ?? 0) - (a.c?.prices?.usd ?? 0)).map((x) => (
          <button key={x.e.name} class="result-row" onClick={() => openCardView({ card: x.c, name: x.e.name })}>
            <span style={{ width: 18, fontWeight: 800, color: 'var(--gold)' }}>{x.need}</span>
            <div class="thumb-sm" style={{ backgroundImage: x.c?.art ? `url(${x.c.art})` : undefined }} />
            <span class="grow ellipsis" style={{ textAlign: 'left' }}>{x.e.name}</span>
            <b class="small">{money(x.c?.prices?.usd ?? x.c?.prices?.usd_foil)}</b>
          </button>
        ))}
        {list.length > 0 && <button class="btn sm" onClick={() => { navigator.clipboard?.writeText(list.map((x) => `${x.need} ${x.e.name}`).join('\n')); }}>Copy shopping list</button>}
      </div>
    </Sheet>
  );
}
