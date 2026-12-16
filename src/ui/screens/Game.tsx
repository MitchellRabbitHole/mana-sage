import { useMemo, useState } from 'preact/hooks';
import type { Route } from '../App';
import type { Game, Phase, Player } from '../../types';
import { Icon } from '../icons';
import { CardTile, PlayerDot, Sheet } from '../components';
import { act, canRedo, canUndo, redo, undo, useGame, toast, setGame, getGame } from '../../store';
import { draw, me, nextPhase, isMyTurn, active, isCreaturePerm, playFromHand, commanderTax } from '../../engine/game';
import { info } from '../../engine/cardinfo';
import { coach } from '../../engine/coach';
import { openScanner } from '../Scanner';
import { CardSheet, PlayerSheet, RecordPlaySheet, CombatSheet, BlockSheet, ZoneSheet } from './GameSheets';
import { CoachTab } from './CoachTab';
import * as idb from '../../data/db';

type Tab = 'me' | 'table' | 'coach' | 'log';
const PHASES: { id: Phase; label: string }[] = [
  { id: 'upkeep', label: 'Upk' }, { id: 'draw', label: 'Draw' }, { id: 'main1', label: 'Main' },
  { id: 'combat', label: 'Combat' }, { id: 'main2', label: 'Main 2' }, { id: 'end', label: 'End' },
];

export function GameScreen({ nav }: { nav: (r: Route) => void }) {
  const g = useGame()!;
  const [tab, setTab] = useState<Tab>('me');
  const [playerSheet, setPlayerSheet] = useState<string | null>(null);
  const [cardSheet, setCardSheet] = useState<string | null>(null);
  const [record, setRecord] = useState<string | null>(null);
  const [scanMenu, setScanMenu] = useState(false);
  const [combat, setCombat] = useState(false);
  const [blocks, setBlocks] = useState(false);
  const [zone, setZone] = useState<{ pid: string; zone: 'graveyard' | 'exile' | 'command' } | null>(null);
  const [menu, setMenu] = useState(false);
  const my = me(g);
  const report = useMemo(() => coach(g), [g]);
  const highlight = new Set(report.advice.flatMap((a) => a.cardIids ?? []));

  const scanDraw = async (count = 1, title = 'Scan your draw') => {
    const lib = [...new Set(g.myLibrary)];
    const limits: Record<string, number> = {};
    g.myLibrary.forEach((n) => (limits[n] = (limits[n] ?? 0) + 1));
    const res = await openScanner({ title, subtitle: g.myLibrary.length ? 'Matching against your library' : undefined, candidates: lib, expected: count, learn: true, limits: lib.length ? limits : undefined });
    if (res?.length) {
      act((d) => { draw(d, res.map((r) => r.name)); if (d.phase === 'draw' || d.phase === 'upkeep') d.phase = 'main1'; });
      toast(`Added to hand: ${res.map((r) => r.name).join(', ')}`, 'ok');
    }
  };

  const advance = () => {
    const wasMine = isMyTurn(g);
    act(nextPhase);
    const gg = getGame();
    if (gg && isMyTurn(gg) && !wasMine) {
      toast('Your turn — draw a card', 'info', { label: 'Scan draw', fn: () => scanDraw() });
    }
  };

  const scanAction = () => {
    if (g.phase === 'mulligan' && my.hand.length < 7) return scanDraw(7 - my.hand.length, 'Opening hand');
    if (isMyTurn(g) && (g.phase === 'draw' || g.phase === 'upkeep')) return scanDraw();
    setScanMenu(true);
  };

  const a = active(g);
  return (
    <div class="screen" style={{ height: '100%' }}>
      <div class="topbar" style={{ paddingBottom: 8 }}>
        <button class="icon-btn" onClick={() => nav({ name: 'home' })} aria-label="Home"><Icon name="back" /></button>
        <div class="grow">
          <div class="tiny dim" style={{ fontWeight: 700, letterSpacing: '.06em' }}>TURN {g.turn}</div>
          <div class="row gap6" style={{ fontWeight: 750 }}><PlayerDot color={a.color} />{a.isMe ? 'Your turn' : `${a.name}'s turn`}</div>
        </div>
        <button class="icon-btn" disabled={!canUndo()} style={{ opacity: canUndo() ? 1 : 0.35 }} onClick={undo} aria-label="Undo"><Icon name="undo" /></button>
        <button class="icon-btn" disabled={!canRedo()} style={{ opacity: canRedo() ? 1 : 0.35 }} onClick={redo} aria-label="Redo"><Icon name="redo" /></button>
        <button class="icon-btn" onClick={() => setMenu(true)} aria-label="Menu"><Icon name="list" /></button>
      </div>

      <div class="players">
        {g.players.map((p, i) => <PChip key={p.id} p={p} g={g} active={i === g.activeIdx} onClick={() => setPlayerSheet(p.id)} />)}
      </div>

      {g.phase === 'mulligan' ? (
        <div class="phasebar">
          <div class="grow small muted">Opening hand · {my.hand.length}/7 scanned{g.mulligans ? ` · mulligan ${g.mulligans}` : ''}</div>
          <button class="btn sm primary" onClick={() => setTab('coach')}><Icon name="brain" size={16} />Keep or mull?</button>
        </div>
      ) : (
        <div class="phasebar">
          <div class="phases">{PHASES.map((ph) => <div key={ph.id} class={`phase ${g.phase === ph.id ? 'on' : ''}`}>{ph.label}</div>)}</div>
          <button class="btn sm primary" onClick={advance} style={{ padding: '0 12px' }}>{g.phase === 'end' ? 'Pass' : 'Next'}<Icon name="next" size={16} /></button>
        </div>
      )}

      <div class="scroll grow" style={{ paddingBottom: 20 }}>
        {tab === 'me' && <MyBoard g={g} highlight={highlight} openCard={setCardSheet} openZone={(z) => setZone({ pid: my.id, zone: z })} onCombat={() => (isMyTurn(g) ? setCombat(true) : setBlocks(true))} headline={report.headline} goCoach={() => setTab('coach')} />}
        {tab === 'table' && <Table g={g} openCard={setCardSheet} record={setRecord} openZone={(pid, z) => setZone({ pid, zone: z })} />}
        {tab === 'coach' && <CoachTab g={g} report={report} openCard={setCardSheet} onAttack={() => setCombat(true)} onBlocks={() => setBlocks(true)} />}
        {tab === 'log' && (
          <div class="pad col gap6" style={{ paddingTop: 0 }}>
            {g.log.map((l, i) => { const p = g.players.find((x) => x.id === l.pid); return (
              <div key={i} class="row small" style={{ alignItems: 'flex-start' }}>
                <span class="tiny dim" style={{ width: 30, flex: 'none' }}>T{l.turn}</span>
                {p && <PlayerDot color={p.color} />}
                <span class="grow">{l.text}</span>
              </div>
            ); })}
          </div>
        )}
      </div>

      <nav class="tabbar">
        <TabBtn icon="hand" label="Me" on={tab === 'me'} onClick={() => setTab('me')} />
        <TabBtn icon="users" label="Table" on={tab === 'table'} onClick={() => setTab('table')} />
        <div class="fab-wrap"><button class="fab" onClick={scanAction} aria-label="Scan"><Icon name="scan" size={28} stroke={2.4} /></button></div>
        <TabBtn icon="brain" label="Coach" on={tab === 'coach'} onClick={() => setTab('coach')} badge={report.advice.some((x) => x.kind === 'win' || x.kind === 'warn') ? '!' : undefined} />
        <TabBtn icon="list" label="Log" on={tab === 'log'} onClick={() => setTab('log')} />
      </nav>

      {scanMenu && (
        <Sheet title="What are you scanning?" onClose={() => setScanMenu(false)}>
          <div class="col">
            <button class="list-item" onClick={() => { setScanMenu(false); scanDraw(); }}><Icon name="hand" /><div class="grow" style={{ textAlign: 'left' }}><b>Card I drew</b><div class="tiny dim">Adds to your hand</div></div></button>
            {g.players.filter((p) => !p.isMe && !p.eliminated).map((p) => (
              <button key={p.id} class="list-item" onClick={() => { setScanMenu(false); setRecord(p.id); }}><PlayerDot color={p.color} /><div class="grow" style={{ textAlign: 'left' }}><b>{p.name} played…</b><div class="tiny dim">Spell, permanent, token or commander</div></div></button>
            ))}
            <button class="list-item" onClick={() => { setScanMenu(false); setRecord(my.id); }}><Icon name="board" /><div class="grow" style={{ textAlign: 'left' }}><b>Card onto my battlefield / graveyard</b><div class="tiny dim">From outside your hand (reanimate, tutor to play…)</div></div></button>
          </div>
        </Sheet>
      )}
      {playerSheet && <PlayerSheet g={g} pid={playerSheet} onClose={() => setPlayerSheet(null)} onRecord={() => { setRecord(playerSheet); setPlayerSheet(null); }} openZone={(z) => { setZone({ pid: playerSheet, zone: z }); setPlayerSheet(null); }} />}
      {cardSheet && <CardSheet g={g} iid={cardSheet} onClose={() => setCardSheet(null)} />}
      {record && <RecordPlaySheet g={g} pid={record} onClose={() => setRecord(null)} />}
      {combat && <CombatSheet g={g} report={report} onClose={() => setCombat(false)} />}
      {blocks && <BlockSheet g={g} onClose={() => setBlocks(false)} />}
      {zone && <ZoneSheet g={g} pid={zone.pid} zone={zone.zone} onClose={() => setZone(null)} openCard={(iid) => { setZone(null); setCardSheet(iid); }} />}
      {menu && (
        <Sheet title="Game" onClose={() => setMenu(false)}>
          <div class="col">
            <button class="btn" onClick={() => { setMenu(false); scanDraw(); }}><Icon name="scan" size={18} />Scan extra draws</button>
            <button class="btn" onClick={() => { if (confirm('Destroy ALL creatures on the battlefield?')) act((d) => { for (const p of d.players) { const dead = p.battlefield.filter(isCreaturePerm); p.battlefield = p.battlefield.filter((x) => !isCreaturePerm(x)); p.graveyard.push(...dead.filter((x) => !x.token).map((x) => ({ iid: x.iid, name: x.name }))); for (const x of p.battlefield) if (x.attachedTo && dead.some((dd) => dd.iid === x.attachedTo)) x.attachedTo = undefined; } d.log.unshift({ t: Date.now(), turn: d.turn, text: 'Board wipe: all creatures destroyed' }); }); setMenu(false); }}><Icon name="skull" size={18} />Board wipe (all creatures)</button>
            <button class="btn danger" onClick={async () => { if (!confirm('End this game?')) return; const gg = structuredClone(g); gg.ended = true; await idb.put('games', gg.id, gg); setGame(null); nav({ name: 'home' }); }}><Icon name="close" size={18} />End game</button>
          </div>
        </Sheet>
      )}
    </div>
  );
}


function TabBtn({ icon, label, on, onClick, badge }: { icon: string; label: string; on: boolean; onClick: () => void; badge?: string }) {
  return (
    <button class={`tab ${on ? 'on' : ''}`} onClick={onClick}>
      <Icon name={icon} size={22} />
      {badge && <span class="badge">{badge}</span>}
      {label}
    </button>
  );
}

function PChip({ p, g, active, onClick }: { p: Player; g: Game; active: boolean; onClick: () => void }) {
  const maxCmd = Math.max(0, ...Object.values(p.cmdDamage));
  return (
    <button class={`pchip ${active ? 'active' : ''} ${p.eliminated ? 'dead' : ''}`} style={{ ['--pc' as any]: p.color, textAlign: 'left' }} onClick={onClick}>
      <div class="pname"><PlayerDot color={p.color} /><span class="ellipsis" style={{ maxWidth: 80 }}>{p.isMe ? 'You' : p.name}</span></div>
      <div class="life" style={{ color: p.life <= 10 ? 'var(--bad)' : undefined }}>{p.eliminated ? '☠' : p.life}</div>
      <div class="sub">
        {!p.isMe && <span>✋{p.handCount}</span>}
        {p.isMe && <span>✋{p.hand.length}</span>}
        {p.poison > 0 && <span style={{ color: 'var(--G)' }}>☣{p.poison}</span>}
        {maxCmd > 0 && <span style={{ color: 'var(--warn)' }}>⚔{maxCmd}</span>}
        <span>🃏{p.battlefield.filter((x) => !info(x.name).isLand).length}</span>
      </div>
    </button>
  );
  void g;
}

function MyBoard({ g, highlight, openCard, openZone, onCombat, headline, goCoach }: { g: Game; highlight: Set<string>; openCard: (iid: string) => void; openZone: (z: 'graveyard' | 'exile' | 'command') => void; onCombat: () => void; headline: string; goCoach: () => void }) {
  const my = me(g);
  const creatures = my.battlefield.filter((x) => isCreaturePerm(x));
  const lands = my.battlefield.filter((x) => !isCreaturePerm(x) && info(x.name).isLand);
  const other = my.battlefield.filter((x) => !isCreaturePerm(x) && !info(x.name).isLand);
  return (
    <div>
      <button class="hero row" style={{ margin: '0 16px 6px', width: 'calc(100% - 32px)', textAlign: 'left', padding: 12 }} onClick={goCoach}>
        <div class="icon-btn" style={{ background: 'rgba(231,191,98,.15)', color: 'var(--gold)' }}><Icon name="brain" /></div>
        <div class="grow"><div class="tiny" style={{ color: 'var(--gold)', fontWeight: 800 }}>COACH</div><div style={{ fontWeight: 650 }}>{headline}</div></div>
        <Icon name="chev" size={18} class="dim" />
      </button>

      <div class="section-title" style={{ margin: '12px 20px 6px' }}>Hand · {my.hand.length}</div>
      {my.hand.length ? (
        <div class="handrow">{my.hand.map((c) => <CardTile key={c.iid} name={c.name} onClick={() => openCard(c.iid)} highlight={highlight.has(c.iid)} />)}</div>
      ) : <div class="empty small" style={{ margin: '0 16px' }}>Tap the scan button to add cards to your hand.</div>}

      {my.command.length > 0 && (
        <>
          <div class="section-title" style={{ margin: '12px 20px 6px' }}>Command zone</div>
          <div class="handrow">{my.command.map((c) => (
            <CardTile key={c.iid} name={c.name} onClick={() => openCard(c.iid)} highlight={highlight.has(c.iid)} badge={commanderTax(my, c.name) ? `+${commanderTax(my, c.name)}` : 'CMDR'} />
          ))}</div>
        </>
      )}

      <div class="pad col" style={{ paddingTop: 0 }}>
        <div class="section-title">
          <span>Creatures · {creatures.length}</span>
          {creatures.length > 0 && <button class="btn xs" onClick={onCombat}><Icon name={isMyTurn(g) ? 'sword' : 'shield'} size={14} />{isMyTurn(g) ? 'Attack' : 'Blocks'}</button>}
        </div>
        {creatures.length ? <div class="cardgrid">{creatures.map((x) => <CardTile key={x.iid} name={x.name} perm={x} onClick={() => openCard(x.iid)} highlight={highlight.has(x.iid)} />)}</div> : <div class="empty small">No creatures</div>}
        {other.length > 0 && <><div class="section-title">Artifacts, enchantments & more · {other.length}</div><div class="cardgrid">{other.map((x) => <CardTile key={x.iid} name={x.name} perm={x} onClick={() => openCard(x.iid)} />)}</div></>}
        <div class="section-title">
          <span>Lands · {lands.length}</span>
          {lands.some((l) => l.tapped) && <button class="btn xs" onClick={() => act((d) => me(d).battlefield.forEach((x) => info(x.name).isLand && (x.tapped = false)))}>Untap all</button>}
        </div>
        {lands.length ? <div class="cardgrid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(76px, 1fr))' }}>{lands.map((x) => <CardTile key={x.iid} name={x.name} perm={x} onClick={() => act((d) => { const p = me(d).battlefield.find((y) => y.iid === x.iid); if (p) p.tapped = !p.tapped; })} />)}</div> : <div class="empty small">No lands yet</div>}
        <div class="row" style={{ marginTop: 14 }}>
          <button class="btn sm grow" onClick={() => openZone('graveyard')}><Icon name="grave" size={16} />Graveyard {my.graveyard.length}</button>
          <button class="btn sm grow" onClick={() => openZone('exile')}><Icon name="exile" size={16} />Exile {my.exile.length}</button>
        </div>
        <div class="tiny dim" style={{ textAlign: 'center', marginTop: 8 }}>Library: {g.myLibrary.length} cards · tap a land to tap/untap it</div>
      </div>
    </div>
  );
  void playFromHand; void draw;
}

function Table({ g, openCard, record, openZone }: { g: Game; openCard: (iid: string) => void; record: (pid: string) => void; openZone: (pid: string, z: 'graveyard' | 'exile' | 'command') => void }) {
  const ops = g.players.filter((p) => !p.isMe);
  return (
    <div class="pad col gap16" style={{ paddingTop: 0 }}>
      {ops.map((p) => {
        const creatures = p.battlefield.filter(isCreaturePerm);
        const lands = p.battlefield.filter((x) => !isCreaturePerm(x) && info(x.name).isLand);
        const other = p.battlefield.filter((x) => !isCreaturePerm(x) && !info(x.name).isLand);
        return (
          <div key={p.id} class="card col" style={{ borderTop: `3px solid ${p.color}`, opacity: p.eliminated ? 0.5 : 1 }}>
            <div class="row">
              <div class="grow">
                <h3>{p.name}{p.eliminated ? ' (out)' : ''}</h3>
                <div class="tiny dim">{p.life} life · {p.handCount} in hand · {lands.length} lands{p.commanders.length ? ` · ${p.commanders.join(', ')}` : ''}</div>
              </div>
              <button class="btn sm primary" onClick={() => record(p.id)}><Icon name="plus" size={16} />Play</button>
            </div>
            {creatures.length > 0 && <div class="cardgrid">{creatures.map((x) => <CardTile key={x.iid} name={x.name} perm={x} onClick={() => openCard(x.iid)} />)}</div>}
            {other.length > 0 && <div class="cardgrid">{other.map((x) => <CardTile key={x.iid} name={x.name} perm={x} onClick={() => openCard(x.iid)} />)}</div>}
            {lands.length > 0 && <div class="row wrap gap4">{lands.map((x) => <button key={x.iid} class="chip" style={x.tapped ? { opacity: 0.5 } : {}} onClick={() => openCard(x.iid)}>{x.name}</button>)}</div>}
            {!p.battlefield.length && <div class="tiny dim">Nothing on the battlefield yet.</div>}
            <div class="row">
              <button class="btn xs grow" onClick={() => openZone(p.id, 'graveyard')}>Graveyard {p.graveyard.length}</button>
              <button class="btn xs grow" onClick={() => openZone(p.id, 'exile')}>Exile {p.exile.length}</button>
              <button class="btn xs grow" onClick={() => openZone(p.id, 'command')}>Command {p.command.length}</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
