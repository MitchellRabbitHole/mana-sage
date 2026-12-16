import { useMemo, useState } from 'preact/hooks';
import type { Game, ZoneId } from '../../types';
import { Icon } from '../icons';
import { CardSearch, CardTile, ManaCost, PlayerDot, Sheet, Stepper, useCard } from '../components';
import { act, toast } from '../../store';
import {
  findCard, me, player, playFromHand, moveCard, opponentPlay, createToken, stats, isCreaturePerm, keywordsOf,
  resolveCombat, changeLife, checkElim, commanderTax, ZONE_LABEL, type Attack,
} from '../../engine/game';
import { info, roles } from '../../engine/cardinfo';
import { planBlocks, LABEL, type CoachReport } from '../../engine/coach';
import { getCard, getNameCatalog } from '../../data/scryfall';
import { buildRefs } from '../../vision/references';
import { openScanner } from '../Scanner';

// ───────────────────────── Card sheet ─────────────────────────
const COUNTERS = ['+1/+1', '-1/-1', 'loyalty', 'charge', 'shield', 'stun', 'lore', 'oil', 'time'];

export function CardSheet({ g, iid, onClose }: { g: Game; iid: string; onClose: () => void }) {
  const f = findCard(g, iid);
  const c = useCard(f?.card.name);
  const [showCounters, setShowCounters] = useState(false);
  const [attach, setAttach] = useState(false);
  if (!f) return null;
  const { p, zone, card } = f;
  const i = info(card.name, c);
  const permanent = zone === 'battlefield' ? p.battlefield.find((x) => x.iid === iid)! : null;
  const mutate = (fn: (x: NonNullable<typeof permanent>) => void) => act((d) => { const x = findCard(d, iid); if (x && x.zone === 'battlefield') fn(x.card as any); });
  const move = (to: ZoneId) => { act((d) => moveCard(d, iid, to)); toast(`${card.name} → ${ZONE_LABEL[to]}`, 'ok'); onClose(); };
  const st = permanent && isCreaturePerm(permanent) ? stats(permanent) : null;
  const tax = zone === 'command' ? commanderTax(p, card.name) : 0;

  return (
    <Sheet title={card.name} onClose={onClose} right={c && <ManaCost cost={c.mana_cost} />}>
      <div class="col">
        <div class="row" style={{ alignItems: 'flex-start' }}>
          {c?.image ? <img src={c.image} style={{ width: 130, borderRadius: 10 }} /> : <div style={{ width: 130 }}><CardTile name={card.name} perm={permanent ?? undefined} /></div>}
          <div class="col gap6 grow">
            <div class="small muted">{permanent?.tokenDef?.types ?? c?.type_line ?? 'Unknown card'}</div>
            <div class="row wrap gap4">{roles(i).map((r) => <span key={r} class="chip on">{r}</span>)}</div>
            {st && <div style={{ fontSize: 22, fontWeight: 800 }}>{st.p}/{st.t}</div>}
            <div class="row wrap gap4">{[...(permanent ? keywordsOf(permanent) : i.keywords)].slice(0, 6).map((k) => <span key={k} class="chip">{k}</span>)}</div>
            <div class="tiny dim">{p.name} · {ZONE_LABEL[zone]}{permanent?.tapped ? ' · tapped' : ''}{permanent?.summoningSick && st ? ' · summoning sick' : ''}</div>
          </div>
        </div>

        {zone === 'hand' && (
          <>
            <button class="btn primary" onClick={() => { act((d) => playFromHand(d, iid)); toast(`${i.isLand ? 'Played' : 'Cast'} ${card.name}`, 'ok'); onClose(); }}><Icon name="play" size={18} />{i.isLand ? 'Play land' : 'Cast'}</button>
            <div class="row"><button class="btn sm grow" onClick={() => move('graveyard')}>Discard</button><button class="btn sm grow" onClick={() => move('exile')}>Exile</button><button class="btn sm grow" onClick={() => move('library')}>To library</button></div>
            <button class="btn sm ghost" onClick={() => move('battlefield')}>Put onto battlefield (no cast)</button>
          </>
        )}
        {zone === 'command' && p.isMe && (
          <button class="btn primary" onClick={() => { act((d) => playFromHand(d, iid)); toast(`Cast ${card.name}`, 'ok'); onClose(); }}><Icon name="crown" size={18} />Cast commander{tax ? ` (+${tax} tax)` : ''}</button>
        )}
        {zone === 'command' && !p.isMe && (
          <button class="btn primary" onClick={() => { act((d) => opponentPlay(d, p.id, card.name, 'battlefield', { fromCommand: true })); onClose(); }}><Icon name="crown" size={18} />They cast it{tax ? ` (+${tax} tax)` : ''}</button>
        )}
        {permanent && (
          <>
            <div class="row">
              <button class="btn grow" onClick={() => mutate((x) => (x.tapped = !x.tapped))}><Icon name="tap" size={18} />{permanent.tapped ? 'Untap' : 'Tap'}</button>
              <button class="btn grow" onClick={() => setShowCounters((s) => !s)}><Icon name="plus" size={18} />Counters</button>
            </div>
            {showCounters && (
              <div class="card col gap6" style={{ padding: 12 }}>
                {COUNTERS.map((k) => (
                  <div key={k} class="row between">
                    <span class="small">{k}</span>
                    <Stepper value={permanent.counters[k] ?? 0} min={0} onChange={(v) => mutate((x) => { x.counters[k] = v; if (!v) delete x.counters[k]; })} />
                  </div>
                ))}
                {st && (
                  <div class="row between">
                    <span class="small">P/T until end of turn</span>
                    <div class="row gap4">
                      <button class="btn xs" onClick={() => mutate((x) => (x.ptMod = { p: (x.ptMod?.p ?? 0) - 1, t: (x.ptMod?.t ?? 0) - 1, eot: true }))}>−1/−1</button>
                      <button class="btn xs" onClick={() => mutate((x) => (x.ptMod = { p: (x.ptMod?.p ?? 0) + 1, t: (x.ptMod?.t ?? 0) + 1, eot: true }))}>+1/+1</button>
                    </div>
                  </div>
                )}
              </div>
            )}
            <div class="row">
              <button class="btn sm grow" onClick={() => move('graveyard')}><Icon name="grave" size={16} />Dies</button>
              <button class="btn sm grow" onClick={() => move('exile')}><Icon name="exile" size={16} />Exile</button>
              <button class="btn sm grow" onClick={() => move(p.isMe ? 'hand' : 'hand')}>Bounce</button>
            </div>
            <div class="row">
              <button class="btn sm grow" onClick={() => setAttach(true)}>{permanent.attachedTo ? 'Re-attach' : 'Attach to…'}</button>
              <button class="btn sm grow" onClick={() => move(permanent.isCommander ? 'command' : 'library')}>{permanent.isCommander ? 'To command zone' : 'To library'}</button>
              <button class="btn sm grow" onClick={() => mutate((x) => (x.isCommander = !x.isCommander))}>{permanent.isCommander ? 'Not cmdr' : 'Is cmdr'}</button>
            </div>
            {permanent.attachedTo && <div class="tiny dim">Attached to {findCard(g, permanent.attachedTo)?.card.name}</div>}
          </>
        )}
        {(zone === 'graveyard' || zone === 'exile') && (
          <div class="row">
            <button class="btn sm grow" onClick={() => move('hand')}>To hand</button>
            <button class="btn sm grow" onClick={() => move('battlefield')}>To battlefield</button>
            {zone === 'graveyard' ? <button class="btn sm grow" onClick={() => move('exile')}>Exile</button> : <button class="btn sm grow" onClick={() => move('graveyard')}>To graveyard</button>}
          </div>
        )}
        {(c?.oracle_text || permanent?.tokenDef?.abilities) && <div class="oracle">{c?.oracle_text ?? permanent?.tokenDef?.abilities}</div>}
      </div>
      {attach && permanent && (
        <Sheet title={`Attach ${card.name} to…`} onClose={() => setAttach(false)}>
          <div class="cardgrid">
            {g.players.flatMap((pp) => pp.battlefield.filter((x) => x.iid !== iid && !info(x.name).isLand).map((x) => (
              <CardTile key={x.iid} name={x.name} perm={x} onClick={() => { mutate((y) => (y.attachedTo = x.iid)); setAttach(false); }} />
            )))}
          </div>
        </Sheet>
      )}
    </Sheet>
  );
}

// ───────────────────────── Player sheet ─────────────────────────
export function PlayerSheet({ g, pid, onClose, onRecord, openZone }: { g: Game; pid: string; onClose: () => void; onRecord: () => void; openZone: (z: 'graveyard' | 'exile' | 'command') => void }) {
  const p = player(g, pid);
  const [setCmd, setSetCmd] = useState(false);
  const set = (fn: (d: Game) => void) => act(fn);
  return (
    <Sheet title={<span class="row gap6"><PlayerDot color={p.color} />{p.isMe ? 'You' : p.name}</span>} onClose={onClose}>
      <div class="col">
        <div class="card col" style={{ alignItems: 'center' }}>
          <div class="tiny dim" style={{ fontWeight: 700, letterSpacing: '.08em' }}>LIFE</div>
          <div style={{ fontSize: 64, fontWeight: 850, lineHeight: 1, fontVariantNumeric: 'tabular-nums', color: p.life <= 10 ? 'var(--bad)' : undefined }}>{p.life}</div>
          <div class="row">
            {[-5, -1].map((v) => <button key={v} class="btn" style={{ width: 64 }} onClick={() => set((d) => changeLife(d, pid, v))}>{v}</button>)}
            {[1, 5].map((v) => <button key={v} class="btn" style={{ width: 64 }} onClick={() => set((d) => changeLife(d, pid, v))}>+{v}</button>)}
          </div>
        </div>
        <div class="row between"><span>Poison counters</span><Stepper value={p.poison} min={0} onChange={(v) => set((d) => { const x = player(d, pid); x.poison = v; checkElim(d, x); })} /></div>
        {!p.isMe && <div class="row between"><span>Cards in hand</span><Stepper value={p.handCount} min={0} onChange={(v) => set((d) => (player(d, pid).handCount = v))} /></div>}
        <div class="section-title">Commander damage taken</div>
        {g.players.filter((o) => o.id !== pid).map((o) => (
          <div key={o.id} class="row between">
            <span class="row gap6"><PlayerDot color={o.color} />{o.isMe ? 'From you' : `From ${o.name}`}</span>
            <Stepper value={p.cmdDamage[o.id] ?? 0} min={0} onChange={(v) => set((d) => { const x = player(d, pid); const old = x.cmdDamage[o.id] ?? 0; x.cmdDamage[o.id] = v; x.life -= v - old; checkElim(d, x); })} />
          </div>
        ))}
        <div class="tiny dim">Changing commander damage also adjusts life.</div>
        <div class="section-title">Commander</div>
        <div class="row wrap gap6">
          {p.commanders.map((c) => <span key={c} class="chip on">{c}{p.commanderCasts[c] ? ` · tax ${commanderTax(p, c)}` : ''}</span>)}
          <button class="chip" onClick={() => setSetCmd(true)}>+ Set commander</button>
        </div>
        <div class="row">
          <button class="btn sm grow" onClick={() => openZone('graveyard')}>Graveyard {p.graveyard.length}</button>
          <button class="btn sm grow" onClick={() => openZone('exile')}>Exile {p.exile.length}</button>
          <button class="btn sm grow" onClick={() => openZone('command')}>Command {p.command.length}</button>
        </div>
        {!p.isMe && <button class="btn primary" onClick={onRecord}><Icon name="plus" size={18} />Record a play</button>}
        <button class={`btn ${p.eliminated ? '' : 'danger'} sm`} onClick={() => set((d) => { const x = player(d, pid); x.eliminated = !x.eliminated; })}>{p.eliminated ? 'Bring back into game' : 'Mark as eliminated'}</button>
      </div>
      {setCmd && (
        <Sheet title={`${p.name}'s commander`} onClose={() => setSetCmd(false)}>
          <CardSearch autoFocus onPick={async (n) => {
            act((d) => { const x = player(d, pid); if (!x.commanders.includes(n)) x.commanders.push(n); if (!x.command.some((c) => c.name === n) && !x.battlefield.some((b) => b.name === n)) x.command.push({ iid: Math.random().toString(36).slice(2), name: n }); });
            setSetCmd(false);
            const c = await getCard(n); if (c) buildRefs([c]);
          }} />
        </Sheet>
      )}
    </Sheet>
  );
}

// ───────────────────────── Record play ─────────────────────────
const TOKENS = [
  { name: 'Treasure', types: 'Artifact — Treasure', abilities: '{T}, Sacrifice: Add one mana of any color.' },
  { name: 'Soldier', power: 1, toughness: 1, types: 'Creature — Soldier' },
  { name: 'Zombie', power: 2, toughness: 2, types: 'Creature — Zombie' },
  { name: 'Spirit', power: 1, toughness: 1, types: 'Creature — Spirit', abilities: 'flying' },
  { name: 'Goblin', power: 1, toughness: 1, types: 'Creature — Goblin' },
  { name: 'Saproling', power: 1, toughness: 1, types: 'Creature — Saproling' },
  { name: 'Beast', power: 3, toughness: 3, types: 'Creature — Beast' },
  { name: 'Angel', power: 4, toughness: 4, types: 'Creature — Angel', abilities: 'flying' },
  { name: 'Food', types: 'Artifact — Food' },
  { name: 'Clue', types: 'Artifact — Clue' },
];

export function RecordPlaySheet({ g, pid, onClose }: { g: Game; pid: string; onClose: () => void }) {
  const p = player(g, pid);
  const [mode, setMode] = useState<'pick' | 'search' | 'token'>('pick');
  const [custom, setCustom] = useState({ name: '', power: 1, toughness: 1, abilities: '', count: 1 });

  const record = async (names: string[], forceDest?: ZoneId) => {
    const resolved: { name: string; dest: ZoneId }[] = [];
    for (const n of names) {
      const c = await getCard(n);
      const name = c?.name ?? n;
      if (c) buildRefs([c]);
      const i = info(name, c);
      resolved.push({ name, dest: forceDest ?? (c ? (i.isPermanent ? 'battlefield' : 'graveyard') : 'battlefield') });
    }
    act((d) => resolved.forEach((r) => opponentPlay(d, pid, r.name, r.dest === 'graveyard' ? 'graveyard' : r.dest)));
    toast(`${p.isMe ? 'You' : p.name}: ${resolved.map((r) => r.name).join(', ')}`, 'ok');
    onClose();
  };

  const scan = async () => {
    await getNameCatalog();
    const res = await openScanner({ title: p.isMe ? 'Scan card' : `${p.name}'s play`, subtitle: 'Any Magic card — reads the name on-device', candidates: [], learn: false });
    if (res?.length) record(res.map((r) => r.name));
  };

  return (
    <Sheet title={<span class="row gap6"><PlayerDot color={p.color} />{p.isMe ? 'Add to battlefield' : `${p.name} played…`}</span>} onClose={onClose}>
      {mode === 'pick' && (
        <div class="col">
          <button class="list-item" onClick={scan}><div class="icon-btn" style={{ background: 'rgba(231,191,98,.15)', color: 'var(--gold)' }}><Icon name="scan" /></div><div class="grow" style={{ textAlign: 'left' }}><b>Scan the card</b><div class="tiny dim">Point the camera at their card</div></div></button>
          <button class="list-item" onClick={() => setMode('search')}><div class="icon-btn"><Icon name="search" /></div><div class="grow" style={{ textAlign: 'left' }}><b>Search by name</b><div class="tiny dim">Works offline</div></div></button>
          <button class="list-item" onClick={() => setMode('token')}><div class="icon-btn"><Icon name="token" /></div><div class="grow" style={{ textAlign: 'left' }}><b>Create tokens</b><div class="tiny dim">Treasure, Soldiers, Zombies, custom…</div></div></button>
          {p.command.map((c) => (
            <button key={c.iid} class="list-item" onClick={() => { act((d) => opponentPlay(d, pid, c.name, 'battlefield', { fromCommand: true })); onClose(); }}><div class="icon-btn"><Icon name="crown" /></div><div class="grow" style={{ textAlign: 'left' }}><b>Cast {c.name}</b><div class="tiny dim">From command zone · tax {commanderTax(p, c.name)}</div></div></button>
          ))}
          {!p.isMe && <div class="row">
            <button class="btn sm grow" onClick={() => act((d) => { const x = player(d, pid); x.landsPlayedThisTurn++; x.handCount = Math.max(0, x.handCount - 1); })}>Played an unknown land</button>
            <button class="btn sm grow" onClick={() => act((d) => (player(d, pid).handCount += 1))}>Drew a card</button>
          </div>}
        </div>
      )}
      {mode === 'search' && <CardSearch autoFocus prefer={p.seen} onPick={(n) => record([n])} />}
      {mode === 'token' && (
        <div class="col">
          <div class="cardgrid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(90px, 1fr))' }}>
            {TOKENS.map((t) => (
              <button key={t.name} class="card col gap4" style={{ padding: 10, alignItems: 'center' }} onClick={() => { act((d) => createToken(d, pid, t, custom.count)); toast(`${custom.count}× ${t.name}`, 'ok'); onClose(); }}>
                <b class="small">{t.name}</b><span class="tiny dim">{t.power != null ? `${t.power}/${t.toughness}` : t.types.split('—')[0]}</span>
              </button>
            ))}
          </div>
          <div class="row between"><span>How many</span><Stepper value={custom.count} min={1} onChange={(v) => setCustom({ ...custom, count: v })} /></div>
          <div class="section-title">Custom creature token</div>
          <input placeholder="Name (e.g. Elemental)" value={custom.name} onInput={(e) => setCustom({ ...custom, name: (e.target as HTMLInputElement).value })} />
          <div class="row between"><span class="small">Power</span><Stepper value={custom.power} min={0} onChange={(v) => setCustom({ ...custom, power: v })} /></div>
          <div class="row between"><span class="small">Toughness</span><Stepper value={custom.toughness} min={0} onChange={(v) => setCustom({ ...custom, toughness: v })} /></div>
          <input placeholder="Abilities (e.g. flying, haste)" value={custom.abilities} onInput={(e) => setCustom({ ...custom, abilities: (e.target as HTMLInputElement).value })} />
          <button class="btn primary" disabled={!custom.name} onClick={() => { act((d) => createToken(d, pid, { name: custom.name, power: custom.power, toughness: custom.toughness, types: `Creature — ${custom.name}`, abilities: custom.abilities }, custom.count)); onClose(); }}>Create</button>
        </div>
      )}
    </Sheet>
  );
}

// ───────────────────────── Zones ─────────────────────────
export function ZoneSheet({ g, pid, zone, onClose, openCard }: { g: Game; pid: string; zone: 'graveyard' | 'exile' | 'command'; onClose: () => void; openCard: (iid: string) => void }) {
  const p = player(g, pid);
  const list = p[zone];
  return (
    <Sheet title={`${p.isMe ? 'Your' : `${p.name}'s`} ${ZONE_LABEL[zone].toLowerCase()} · ${list.length}`} onClose={onClose}>
      {list.length ? <div class="cardgrid">{list.slice().reverse().map((c) => <CardTile key={c.iid} name={c.name} onClick={() => openCard(c.iid)} />)}</div> : <div class="empty">Empty</div>}
    </Sheet>
  );
}

// ───────────────────────── Combat (my attack) ─────────────────────────
export function CombatSheet({ g, report, onClose }: { g: Game; report: CoachReport; onClose: () => void }) {
  const my = me(g);
  const eligible = my.battlefield.filter((x) => isCreaturePerm(x) && !x.tapped && (!x.summoningSick || keywordsOf(x).has('haste')) && !keywordsOf(x).has('defender'));
  const opps = g.players.filter((p) => !p.isMe && !p.eliminated);
  const initial = useMemo(() => {
    const m: Record<string, Attack> = {};
    for (const a of report.attack?.assignments ?? []) m[a.iid] = { iid: a.iid, target: a.target };
    return m;
  }, []);
  const [atk, setAtk] = useState<Record<string, Attack>>(initial);
  const total = Object.values(atk).reduce((s, a) => { const x = eligible.find((e) => e.iid === a.iid); return s + (x && !a.blocked ? stats(x).p : 0); }, 0);
  const plan = report.attack;
  return (
    <Sheet title="Declare attackers" onClose={onClose}>
      <div class="col">
        {plan && <div class={`advice ${plan.lethalOn ? 'k-win' : 'k-attack'}`}><div class="grow"><b>{plan.summary}</b>{plan.held.length > 0 && <ul class="why">{plan.held.map((h) => <li key={h.iid}>Hold {h.name}: {h.reason}</li>)}</ul>}</div></div>}
        {!eligible.length && <div class="empty">No untapped creatures can attack (summoning sickness?).</div>}
        {eligible.map((x) => {
          const a = atk[x.iid];
          const sug = plan?.assignments.find((s) => s.iid === x.iid);
          return (
            <div key={x.iid} class="card col gap6" style={{ padding: 12 }}>
              <div class="row">
                <div style={{ width: 60 }}><CardTile name={x.name} perm={x} /></div>
                <div class="grow">
                  <b>{x.name}</b>
                  <div class="tiny dim">{stats(x).p}/{stats(x).t} {[...keywordsOf(x)].slice(0, 3).join(', ')}</div>
                  {sug && <div class="tiny" style={{ color: 'var(--gold)' }}>Coach: → {sug.targetName} ({LABEL[sug.label]})</div>}
                </div>
              </div>
              <div class="row wrap gap6">
                <button class={`chip ${!a ? 'on' : ''}`} onClick={() => { const n = { ...atk }; delete n[x.iid]; setAtk(n); }}>Stay home</button>
                {opps.map((o) => <button key={o.id} class={`chip ${a?.target === o.id ? 'on' : ''}`} onClick={() => setAtk({ ...atk, [x.iid]: { iid: x.iid, target: o.id, blocked: a?.blocked } })}><PlayerDot color={o.color} />{o.name}</button>)}
              </div>
              {a && <label class="row small gap6"><input type="checkbox" style={{ width: 18 }} checked={!!a.blocked} onChange={(e) => setAtk({ ...atk, [x.iid]: { ...a, blocked: (e.target as HTMLInputElement).checked } })} />Was blocked</label>}
            </div>
          );
        })}
        <button class="btn primary" disabled={!Object.keys(atk).length} onClick={() => { act((d) => { resolveCombat(d, my.id, Object.values(atk)); if (d.phase === 'main1' || d.phase === 'combat') d.phase = 'main2'; }); toast(`Combat resolved — ${total} unblocked damage`, 'ok'); onClose(); }}>
          <Icon name="sword" size={18} />Resolve combat ({total} dmg)
        </button>
        <div class="tiny dim">Creature deaths from blocks: tap the creature afterwards and choose “Dies”.</div>
      </div>
    </Sheet>
  );
}

// ───────────────────────── Blocks (their attack) ─────────────────────────
export function BlockSheet({ g, onClose }: { g: Game; onClose: () => void }) {
  const my = me(g);
  const attackersOwner = g.players[g.activeIdx].isMe ? g.players.find((p) => !p.isMe && !p.eliminated)! : g.players[g.activeIdx];
  const [ownerId, setOwnerId] = useState(attackersOwner?.id);
  const owner = player(g, ownerId);
  const [sel, setSel] = useState<string[]>([]);
  const [blockedOverride, setBlockedOverride] = useState<Record<string, boolean>>({});
  const plan = useMemo(() => planBlocks(g, sel), [sel, g]);
  return (
    <Sheet title="Incoming attack" onClose={onClose}>
      <div class="col">
        <div class="row wrap gap6">{g.players.filter((p) => !p.isMe && !p.eliminated).map((p) => <button key={p.id} class={`chip ${p.id === ownerId ? 'on' : ''}`} onClick={() => { setOwnerId(p.id); setSel([]); }}><PlayerDot color={p.color} />{p.name}</button>)}</div>
        <div class="small muted">Tap {owner.name}'s creatures that are attacking you:</div>
        <div class="cardgrid">{owner.battlefield.filter(isCreaturePerm).map((x) => <CardTile key={x.iid} name={x.name} perm={x} selected={sel.includes(x.iid)} onClick={() => setSel((s) => (s.includes(x.iid) ? s.filter((y) => y !== x.iid) : [...s, x.iid]))} />)}</div>
        {sel.length > 0 && (
          <>
            <div class="section-title">Coach's blocks</div>
            {plan.blocks.map((b) => {
              const blocked = blockedOverride[b.attackerIid] ?? !!b.blockerIid;
              return (
                <div key={b.attackerIid} class={`advice ${b.blockerIid ? 'k-block' : 'k-warn'}`}>
                  <div class="grow">
                    <b>{b.attackerName}</b> {b.blockerName ? <>← block with <b>{b.blockerName}</b></> : <span class="muted">unblocked</span>}
                    <div class="tiny dim">{b.reason}</div>
                    <label class="row small gap6" style={{ marginTop: 6 }}><input type="checkbox" style={{ width: 18 }} checked={blocked} onChange={(e) => setBlockedOverride({ ...blockedOverride, [b.attackerIid]: (e.target as HTMLInputElement).checked })} />Blocked</label>
                  </div>
                </div>
              );
            })}
            <div class="small">Expected damage to you: <b style={{ color: plan.damageTaken >= my.life ? 'var(--bad)' : undefined }}>{plan.damageTaken}</b> (life {my.life})</div>
            <button class="btn primary" onClick={() => { act((d) => { d.players.find((p) => p.id === ownerId)!.battlefield.forEach((x) => { if (sel.includes(x.iid) && !keywordsOf(x).has('vigilance')) x.tapped = true; }); resolveCombat(d, ownerId, plan.blocks.map((b) => ({ iid: b.attackerIid, target: my.id, blocked: blockedOverride[b.attackerIid] ?? !!b.blockerIid, blockerIids: b.blockerIid ? [b.blockerIid] : [] }))); }); onClose(); }}><Icon name="shield" size={18} />Apply combat damage</button>
          </>
        )}
      </div>
    </Sheet>
  );
}
