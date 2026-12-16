/**
 * Virtual battlefield: every player's permanents laid out like the real table
 * (opponents on top with lands at the far edge, you at the bottom with your
 * hand), using real card images. Tapped permanents are drawn sideways.
 */
import { useState } from 'preact/hooks';
import type { Game, Permanent, Player } from '../../types';
import { Icon } from '../icons';
import { PlayerDot, useCard } from '../components';
import { isCreaturePerm, stats, commanderTax, me } from '../../engine/game';
import { info } from '../../engine/cardinfo';

interface Props {
  g: Game;
  highlight: Set<string>;
  openCard: (iid: string) => void;
  openPlayer: (pid: string) => void;
  record: (pid: string) => void;
  photo: (pid: string) => void;
  openZone: (pid: string, z: 'graveyard' | 'exile' | 'command') => void;
}

export function Battlefield(p: Props) {
  const ops = p.g.players.filter((x) => !x.isMe);
  const my = me(p.g);
  return (
    <div class="bf">
      {ops.map((o) => <Area key={o.id} {...p} pl={o} far />)}
      <div class="bf-center"><span>TABLE</span></div>
      <Area {...p} pl={my} />
      <Hand {...p} pl={my} />
    </div>
  );
}

function Area({ g, pl, far, highlight, openCard, openPlayer, record, photo, openZone }: Props & { pl: Player; far?: boolean }) {
  const [open, setOpen] = useState(true);
  const creatures = pl.battlefield.filter((x) => isCreaturePerm(x));
  const lands = pl.battlefield.filter((x) => !isCreaturePerm(x) && info(x.name).isLand);
  const other = pl.battlefield.filter((x) => !isCreaturePerm(x) && !info(x.name).isLand);
  const w = pl.isMe ? 58 : 50;
  const rows = [
    { key: 'lands', list: groupLands(lands), small: true },
    { key: 'other', list: other.map((x) => ({ perm: x, n: 1 })), small: false },
    { key: 'creatures', list: creatures.map((x) => ({ perm: x, n: 1 })), small: false },
  ];
  if (!far) rows.reverse(); // your creatures face the middle of the table
  const tappedN = pl.battlefield.filter((x) => x.tapped).length;
  return (
    <section class={`bf-area ${pl.isMe ? 'mine' : ''}`} style={{ ['--pc' as any]: pl.color, opacity: pl.eliminated ? 0.45 : 1 }}>
      <header class="bf-head">
        <button class="row gap6 grow" style={{ minWidth: 0 }} onClick={() => openPlayer(pl.id)}>
          <PlayerDot color={pl.color} />
          <b class="ellipsis">{pl.isMe ? 'You' : pl.name}</b>
          <span class="bf-life" style={{ color: pl.life <= 10 ? 'var(--bad)' : undefined }}>{pl.eliminated ? '☠' : pl.life}</span>
        </button>
        <span class="tiny dim">✋{pl.isMe ? pl.hand.length : pl.handCount}</span>
        <button class="bf-zone" onClick={() => openZone(pl.id, 'graveyard')} title="Graveyard"><Icon name="grave" size={13} />{pl.graveyard.length}</button>
        <button class="bf-zone" onClick={() => openZone(pl.id, 'exile')} title="Exile"><Icon name="exile" size={13} />{pl.exile.length}</button>
        <button class="icon-btn sm" onClick={() => photo(pl.id)} aria-label={`Update ${pl.name} from a photo`}><Icon name="camera" size={18} /></button>
        {!pl.isMe && <button class="icon-btn sm" onClick={() => record(pl.id)} aria-label={`${pl.name} played a card`}><Icon name="plus" size={18} /></button>}
        <button class="icon-btn sm" onClick={() => setOpen(!open)} aria-label={open ? 'Collapse' : 'Expand'}><span style={{ display: 'inline-flex', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }}><Icon name="chev" size={16} /></span></button>
      </header>
      {open && (
        <div class="bf-rows">
          {pl.command.length > 0 && (
            <div class="bf-row cmd">
              {pl.command.map((c) => <Mini key={c.iid} name={c.name} w={w * 0.8} onClick={() => openCard(c.iid)} badge={commanderTax(pl, c.name) ? `CMDR +${commanderTax(pl, c.name)}` : 'CMDR'} />)}
            </div>
          )}
          {rows.map((r) => r.list.length ? (
            <div key={r.key} class={`bf-row ${r.key}`}>
              {r.list.map(({ perm, n }) => <Mini key={perm.iid} name={perm.name} perm={perm} n={n} w={r.small ? w * 0.86 : w} hl={highlight.has(perm.iid)} onClick={() => openCard(perm.iid)} />)}
            </div>
          ) : null)}
          {!pl.battlefield.length && !pl.command.length && <div class="tiny dim" style={{ padding: '6px 2px' }}>Nothing on the battlefield yet.</div>}
          {pl.battlefield.length > 0 && <div class="tiny dim bf-foot">{creatures.length} creatures · {lands.length} lands · {tappedN} tapped</div>}
        </div>
      )}
    </section>
  );
  void g;
}

function Hand({ pl, openCard, highlight }: Props & { pl: Player }) {
  return (
    <section class="bf-hand">
      <div class="section-title" style={{ margin: '4px 4px 6px' }}><span>Your hand · {pl.hand.length}</span></div>
      {pl.hand.length ? (
        <div class="bf-handrow">{pl.hand.map((c) => <Mini key={c.iid} name={c.name} w={84} hl={highlight.has(c.iid)} onClick={() => openCard(c.iid)} />)}</div>
      ) : <div class="empty small">No cards in hand. Use the scan button to add draws.</div>}
    </section>
  );
}

/** Identical lands with the same tapped state collapse into one tile ×N. */
function groupLands(lands: Permanent[]): { perm: Permanent; n: number }[] {
  const m = new Map<string, { perm: Permanent; n: number }>();
  for (const l of lands) {
    const k = `${l.name}|${l.tapped}|${Object.keys(l.counters).length}|${l.attachedTo ?? ''}`;
    const e = m.get(k);
    if (e) e.n++; else m.set(k, { perm: l, n: 1 });
  }
  return [...m.values()];
}

const small = (u?: string) => u?.replace('/normal/', '/small/');

export function Mini({ name, perm, w, n = 1, hl, badge, onClick }: { name: string; perm?: Permanent; w: number; n?: number; hl?: boolean; badge?: string; onClick?: () => void }) {
  const c = useCard(perm?.tokenDef ? undefined : name);
  const [err, setErr] = useState(false);
  const h = Math.round(w * 88 / 63);
  const tapped = !!perm?.tapped;
  const st = perm && isCreaturePerm(perm) ? stats(perm) : null;
  const ctrs = perm ? Object.entries(perm.counters).filter(([, v]) => v) : [];
  const src = small(c?.image);
  return (
    <button
      class={`mini ${tapped ? 'tapped' : ''} ${hl ? 'hl' : ''} ${perm?.summoningSick && st ? 'sick' : ''}`}
      style={{ width: tapped ? h : w, height: tapped ? w : h }}
      onClick={onClick}
      aria-label={`${name}${tapped ? ' (tapped)' : ''}${n > 1 ? ` ×${n}` : ''}`}
    >
      <div class="face" style={{ width: w, height: h }}>
        {src && !err ? <img src={src} alt="" loading="lazy" decoding="async" onError={() => setErr(true)} draggable={false} /> : (
          <div class="txt">
            <b>{name}</b>
            <span>{perm?.tokenDef?.types ?? c?.type_line ?? ''}</span>
          </div>
        )}
      </div>
      {n > 1 && <span class="n">×{n}</span>}
      {st && <span class="pt">{st.p}/{st.t}</span>}
      {ctrs.length > 0 && <span class="ctr">{ctrs.map(([k, v]) => (k === '+1/+1' || k === '-1/-1' ? `${v}×${k}` : `${k} ${v}`)).join(' ')}</span>}
      {(badge || perm?.token || perm?.isCommander) && <span class="tag">{badge ?? (perm?.isCommander ? 'CMDR' : 'TOKEN')}</span>}
      {perm?.attachedTo && <span class="att" title="Attached">🔗</span>}
    </button>
  );
}
