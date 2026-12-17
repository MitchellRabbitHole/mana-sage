/**
 * "Update from a photo": take an overhead picture of one player's area, find
 * and identify every card, read tapped/untapped from each card's orientation,
 * then let the user confirm the changes before they touch the game.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Game } from '../types';
import { Icon } from './icons';
import { CardSearch, PlayerDot, Sheet } from './components';
import { act, toast } from '../store';
import { player } from '../engine/game';
import { applySync, nearestSeat, planSync, seatIsSideways, seatLabel, seatSideways, tableSeats, type MissingItem, type PlanItem } from '../engine/boardsync';
import { analyzePhoto, type Sighting } from '../vision/boardscan';
import { buildRefs, hasRefs, loadAllRefs } from '../vision/references';
import { initOcr } from '../vision/ocr';
import { getCachedByName, getCard, getNameCatalog, isOnline } from '../data/scryfall';

type Step = 'camera' | 'work' | 'review';
const MAX_PHOTO = 3000;

export const WHOLE_TABLE = 'all';

export function BoardPhoto({ g, pid: initialPid, onClose }: { g: Game; pid: string; onClose: () => void }) {
  const [pid, setPid] = useState(initialPid);
  const [sideways, setSideways] = useState(() => initialPid !== WHOLE_TABLE && seatSideways(g, initialPid));
  const [rot, setRot] = useState(() => +(localStorage.getItem('seatRotation') ?? 0) % 4);
  const [step, setStep] = useState<Step>('camera');
  const [progress, setProgress] = useState('');
  const [photo, setPhoto] = useState<{ url: string; w: number; h: number } | null>(null);
  const [sightings, setSightings] = useState<Sighting[]>([]);
  const [tapOv, setTapOv] = useState<Record<number, boolean>>({});
  const [incOv, setIncOv] = useState<Record<number, boolean>>({});
  const [ownOv, setOwnOv] = useState<Record<number, string>>({});
  const [missAct, setMissAct] = useState<Record<string, MissingItem['action']>>({});
  const [sel, setSel] = useState<number | null>(null);
  const [naming, setNaming] = useState<number | null>(null);
  const whole = pid === WHOLE_TABLE;
  const live = g.players.filter((p) => !p.eliminated);

  const choosePlayer = (id: string) => { setPid(id); setSideways(id !== WHOLE_TABLE && seatSideways(g, id)); };
  const rotate = () => { const r = (rot + 1) % 4; setRot(r); localStorage.setItem('seatRotation', String(r)); setOwnOv({}); setTapOv({}); };

  async function analyze(img: ImageData, url: string) {
    setPhoto({ url, w: img.width, h: img.height });
    setStep('work');
    try {
      setProgress('Preparing card fingerprints');
      await loadAllRefs();
      const names: string[] = [];
      for (const p of whole ? live : [player(g, pid)]) {
        if (p.isMe) names.push(...g.myLibrary, ...p.hand.map((c) => c.name));
        names.push(...p.battlefield.map((c) => c.name), ...p.seen, ...p.commanders, ...p.command.map((c) => c.name), ...p.graveyard.map((c) => c.name), ...p.exile.map((c) => c.name));
      }
      const candidates = [...new Set(names)];
      const need = candidates.filter((n) => !hasRefs(n));
      if (need.length) {
        const cards = (await Promise.all(need.map((n) => getCachedByName(n)))).filter((c): c is NonNullable<typeof c> => !!c);
        if (cards.length) await buildRefs(cards, (d, t) => setProgress(`Preparing card fingerprints ${d}/${t}`));
      }
      const catalog = await getNameCatalog();
      await initOcr().catch(() => null);
      const onlyMe = !whole && player(g, pid).isMe;
      const res = await analyzePhoto(img, {
        candidates, catalog, useOcr: true, visualMin: onlyMe ? 0.6 : 0.64,
        onProgress: (label, done, total) => setProgress(total > 1 ? `${label} ${Math.min(done + 1, total)}/${total}` : label),
      });
      setSightings(res);
      setTapOv({}); setIncOv({}); setMissAct({}); setOwnOv({});
      setStep('review');
      if (!res.some((r) => !r.back)) toast('No cards found — try again from directly above, with the cards lying flat and spread out', 'warn');
    } catch (e: any) {
      console.error(e);
      toast('Could not analyse that photo', 'warn');
      setStep('camera');
    }
  }

  // which player each card in the photo belongs to, and how that player's cards look when untapped
  const seats = useMemo(() => tableSeats(g, rot), [g, rot]);
  const cards = sightings.filter((s) => !s.back);
  const ownerOf = (s: Sighting) => {
    if (!whole) return pid;
    if (ownOv[s.id]) return ownOv[s.id];
    const q = s.quad;
    return nearestSeat(seats, (q.tl.x + q.tr.x + q.br.x + q.bl.x) / 4 / (photo?.w || 1), (q.tl.y + q.tr.y + q.br.y + q.bl.y) / 4 / (photo?.h || 1), (photo?.w || 1) / (photo?.h || 1));
  };
  const plans = useMemo(() => {
    const pids = whole ? live.map((p) => p.id) : [pid];
    return pids.map((id) => planSync(g, id, cards.filter((s) => ownerOf(s) === id).map((s) => ({ id: s.id, name: s.name, landscape: s.landscape })), whole ? seatIsSideways(seats[id]) : sideways));
  }, [g, pid, sightings, sideways, seats, ownOv, photo]);
  const ownerByItem = new Map<number, string>();
  plans.forEach((pl) => pl.items.forEach((it) => ownerByItem.set(it.sightingId, pl.pid)));
  const items: (PlanItem & { pid: string })[] = plans.flatMap((pl) => pl.items.map((it) => {
    const owner = player(g, pl.pid);
    const tapped = tapOv[it.sightingId] ?? it.tapped;
    const include = incOv[it.sightingId] ?? it.include;
    let kind = it.kind;
    if (it.iid) { const was = owner.battlefield.find((b) => b.iid === it.iid)?.tapped; kind = was === tapped ? 'same' : tapped ? 'tap' : 'untap'; }
    return { ...it, pid: pl.pid, tapped, include: include && !!it.name, kind };
  })).sort((a, b) => a.sightingId - b.sightingId);
  // in a whole-table photo, a player with no cards seen was probably just out of frame — don't list their whole board as gone
  const missing: (MissingItem & { pid: string })[] = plans.filter((pl) => !whole || pl.items.length).flatMap((pl) => pl.missing.map((m) => ({ ...m, pid: pl.pid, action: missAct[m.iid] ?? m.action })));
  const changes = items.filter((i) => i.include && i.kind !== 'same').length + missing.filter((m) => m.action !== 'keep').length;
  const backs = sightings.filter((s) => s.back).length;

  async function apply() {
    const fresh = items.filter((i) => i.include && i.kind === 'new' && i.name).map((i) => i.name!);
    if (fresh.length && isOnline()) {
      setProgress('Fetching card details');
      await Promise.race([Promise.all(fresh.map((n) => getCard(n))), new Promise((r) => setTimeout(r, 6000))]);
    }
    const parts: string[] = [];
    act((d) => {
      for (const pl of plans) {
        const its = items.filter((i) => i.pid === pl.pid);
        const ms = missing.filter((m) => m.pid === pl.pid);
        if (!its.length && !ms.some((m) => m.action !== 'keep')) continue;
        const sum = applySync(d, { pid: pl.pid, items: its, missing: ms });
        const who = player(d, pl.pid);
        parts.push(`${who.isMe ? 'You' : who.name}: ${sum}`);
      }
    });
    toast(parts.join(' · ') || 'No changes', 'ok');
    onClose();
  }

  if (step === 'camera') return <Camera g={g} pid={pid} sideways={sideways} rot={rot} onRotate={rotate} onPlayer={choosePlayer} onSideways={setSideways} onShot={analyze} onClose={onClose} />;

  if (step === 'work') {
    return (
      <div class="bp-screen">
        <div class="bp-photo">{photo && <img src={photo.url} />}<div class="bp-scan" /></div>
        <div class="col" style={{ alignItems: 'center', padding: 24, gap: 10 }}>
          <div class="spinner" />
          <div style={{ fontWeight: 700 }}>{progress || 'Working…'}</div>
          <div class="tiny dim">Everything runs on your phone — no internet needed.</div>
        </div>
      </div>
    );
  }

  const color = (it?: PlanItem) => !it ? '#6b7489' : !it.include ? '#6b7489' : it.kind === 'new' ? '#5aa9e6' : it.kind === 'tap' || it.kind === 'untap' ? '#f0b44c' : it.kind === 'unknown' ? '#98a2b8' : '#4cc38a';
  const namingOwner = naming !== null ? player(g, ownerByItem.get(naming) ?? live[0].id) : null;
  const single = !whole ? player(g, pid) : null;
  return (
    <div class="bp-screen scroll">
      <div class="topbar" style={{ paddingBottom: 6 }}>
        <button class="icon-btn" onClick={onClose} aria-label="Cancel"><Icon name="close" /></button>
        <div class="grow">
          <div class="tiny dim" style={{ fontWeight: 700, letterSpacing: '.06em' }}>REVIEW PHOTO</div>
          <div class="row gap6" style={{ fontWeight: 750 }}>{single ? <><PlayerDot color={single.color} />{single.isMe ? 'Your battlefield' : `${single.name}'s battlefield`}</> : 'The whole table'}</div>
        </div>
        <button class="btn sm" onClick={() => setStep('camera')}><Icon name="camera" size={16} />Retake</button>
      </div>

      {photo && (
        <div class="bp-photo review">
          <img src={photo.url} />
          <svg viewBox={`0 0 ${photo.w} ${photo.h}`} preserveAspectRatio="none">
            {whole && live.map((p) => {
              const t = (seats[p.id] * Math.PI) / 180;
              const x = (0.5 - 0.46 * Math.sin(t)) * photo.w, y = (0.5 + 0.46 * Math.cos(t)) * photo.h;
              const sw = Math.max(photo.w, photo.h) / 260;
              return <g key={p.id}><circle cx={x} cy={y} r={sw * 9} fill={p.color} stroke="#000" stroke-width={sw} /><text x={x} y={y} dy={sw * 3} text-anchor="middle" font-size={sw * 8} font-weight="800" fill="#10131b">{(p.isMe ? 'Me' : p.name).slice(0, 2)}</text></g>;
            })}
            {sightings.map((s) => {
              const it = items.find((i) => i.sightingId === s.id);
              const q = s.quad;
              const cx = (q.tl.x + q.tr.x + q.br.x + q.bl.x) / 4, cy = (q.tl.y + q.tr.y + q.br.y + q.bl.y) / 4;
              const sw = Math.max(photo.w, photo.h) / 260;
              const owner = it ? player(g, it.pid) : null;
              return (
                <g key={s.id} onClick={() => { if (s.back) return; setSel(s.id); document.getElementById(`bp-${s.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }} style={{ cursor: 'pointer' }}>
                  <polygon points={`${q.tl.x},${q.tl.y} ${q.tr.x},${q.tr.y} ${q.br.x},${q.br.y} ${q.bl.x},${q.bl.y}`} fill={sel === s.id ? 'rgba(255,255,255,.18)' : 'rgba(0,0,0,.01)'} stroke={color(it)} stroke-width={sw * (sel === s.id ? 1.8 : 1)} stroke-dasharray={it?.include ? undefined : `${sw * 3} ${sw * 2}`} />
                  {s.back ? <text x={cx} y={cy} text-anchor="middle" font-size={sw * 6} font-weight="800" fill="#fff" stroke="#000" stroke-width={sw * 0.6}>LIBRARY</text> : <>
                    <circle cx={cx} cy={cy} r={sw * 6} fill={color(it)} stroke={whole && owner ? owner.color : 'none'} stroke-width={sw * 1.6} />
                    <text x={cx} y={cy} dy={sw * 2.2} text-anchor="middle" font-size={sw * 6.5} font-weight="800" fill="#10131b">{s.id + 1}</text>
                  </>}
                </g>
              );
            })}
          </svg>
        </div>
      )}

      <div class="pad col" style={{ paddingTop: 10, gap: 10 }}>
        {whole ? (
          <div class="card col gap6" style={{ padding: 12 }}>
            <div class="row between"><div class="small" style={{ fontWeight: 700 }}>Where everyone sits in this photo</div><button class="btn xs" onClick={rotate}><Icon name="refresh" size={14} />Turn seats</button></div>
            <div class="row wrap gap6">{live.map((p) => <span key={p.id} class="chip"><PlayerDot color={p.color} />{p.isMe ? 'Me' : p.name}: {seatLabel(seats[p.id])}</span>)}</div>
            <div class="tiny dim">Each card is given to the nearest player; tap a card's player chip to change it. Players at the left and right edges see their untapped cards sideways.</div>
          </div>
        ) : (
          <div class="card col gap6" style={{ padding: 12 }}>
            <div class="small" style={{ fontWeight: 700 }}>{single!.isMe ? 'Your' : `${single!.name}'s`} cards are untapped when they look…</div>
            <div class="seg">
              <button class={!sideways ? 'on' : ''} onClick={() => setSideways(false)}>▯ Upright in the photo</button>
              <button class={sideways ? 'on' : ''} onClick={() => setSideways(true)}>▭ Sideways in the photo</button>
            </div>
            <div class="tiny dim">Players to your left and right see their cards sideways in your photo. This was set from the seating order.</div>
          </div>
        )}

        <div class="row wrap gap6">
          <span class="chip ok">{items.filter((i) => i.kind === 'same' && i.include).length} unchanged</span>
          <span class="chip warn">{items.filter((i) => (i.kind === 'tap' || i.kind === 'untap') && i.include).length} tapped/untapped</span>
          <span class="chip" style={{ color: 'var(--info)' }}>{items.filter((i) => i.kind === 'new' && i.include).length} new</span>
          {items.some((i) => i.kind === 'unknown') && <span class="chip">{items.filter((i) => i.kind === 'unknown').length} not recognised</span>}
          {backs > 0 && <span class="chip">{backs} card back{backs > 1 ? 's' : ''} (library) ignored</span>}
        </div>

        <div class="section-title" style={{ margin: '6px 4px 0' }}>Cards in the photo · {cards.length}</div>
        {!cards.length && <div class="empty small">No cards were found. Hold the phone directly above the table, keep the cards flat with a little space between them, and avoid strong reflections.</div>}
        {cards.map((s) => {
          const it = items.find((i) => i.sightingId === s.id)!;
          const owner = player(g, it.pid);
          return (
            <div key={s.id} id={`bp-${s.id}`} class={`bp-item ${sel === s.id ? 'sel' : ''} ${it.include ? '' : 'off'}`} onClick={() => setSel(s.id)}>
              <span class="bp-num" style={{ background: color(it) }}>{s.id + 1}</span>
              <img class="bp-thumb" src={s.thumb} style={{ transform: it.tapped ? 'rotate(90deg) scale(.72)' : 'none' }} />
              <div class="grow col" style={{ gap: 3, minWidth: 0 }}>
                <button class="bp-name ellipsis" onClick={(e) => { e.stopPropagation(); setNaming(s.id); }}>{s.name ?? 'Not recognised — tap to identify'} <Icon name="edit" size={13} /></button>
                <div class="tiny" style={{ color: color(it) }}>{describe(it, owner.isMe)}</div>
                {s.method !== 'none' && <div class="tiny dim">{s.method === 'ocr' ? `Read “${(s.ocrText ?? '').slice(0, 28)}”` : 'Matched by artwork'} · {Math.round(s.confidence * 100)}%</div>}
                {whole && (
                  <button class="chip" style={{ alignSelf: 'flex-start' }} onClick={(e) => { e.stopPropagation(); const i = live.findIndex((p) => p.id === it.pid); setOwnOv({ ...ownOv, [s.id]: live[(i + 1) % live.length].id }); }}>
                    <PlayerDot color={owner.color} />{owner.isMe ? 'Mine' : owner.name} ⇄
                  </button>
                )}
              </div>
              <div class="col gap4" style={{ alignItems: 'flex-end' }}>
                <button class={`chip ${it.tapped ? 'warn' : ''}`} onClick={(e) => { e.stopPropagation(); setTapOv({ ...tapOv, [s.id]: !it.tapped }); }}>{it.tapped ? '↻ Tapped' : 'Untapped'}</button>
                {it.name && <button class={`chip ${it.include ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); setIncOv({ ...incOv, [s.id]: !it.include }); }}>{it.include ? '✓ Use' : 'Ignored'}</button>}
              </div>
            </div>
          );
        })}

        {missing.length > 0 && (
          <>
            <div class="section-title" style={{ margin: '10px 4px 0' }}>Not seen in the photo · {missing.length}</div>
            <div class="tiny dim" style={{ margin: '-4px 4px 2px' }}>They may just be covered by another card, so they stay unless you say otherwise.</div>
            {missing.map((m) => {
              const owner = player(g, m.pid);
              return (
                <div key={m.iid} class="bp-item">
                  <div class="grow ellipsis" style={{ fontWeight: 650 }}>{whole && <PlayerDot color={owner.color} />} {m.name}</div>
                  <select value={m.action} onChange={(e) => setMissAct({ ...missAct, [m.iid]: (e.target as HTMLSelectElement).value as MissingItem['action'] })}>
                    <option value="keep">Keep</option>
                    <option value="graveyard">To graveyard</option>
                    <option value="exile">To exile</option>
                    <option value="hand">To hand</option>
                  </select>
                </div>
              );
            })}
          </>
        )}
        <div style={{ height: 80 }} />
      </div>

      <div class="bp-apply">
        <button class="btn primary grow" onClick={apply} disabled={!cards.length && !missing.some((m) => m.action !== 'keep')}><Icon name="check" size={18} />{changes ? `Apply ${changes} change${changes > 1 ? 's' : ''}` : 'Looks right — done'}</button>
      </div>

      {naming !== null && namingOwner && (
        <Sheet title={`Card ${naming + 1}`} onClose={() => setNaming(null)}>
          <div class="col">
            <img src={sightings[naming].thumb} style={{ width: 110, borderRadius: 8, alignSelf: 'center' }} />
            {(() => {
              const alts = [...new Set([...sightings[naming].alternatives, ...namingOwner.battlefield.map((b) => b.name)])].filter((n) => n !== sightings[naming].name).slice(0, 6);
              return alts.length ? <div class="row wrap gap6">{alts.map((n) => <button key={n} class="chip" onClick={() => rename(naming, n)}>{n}</button>)}</div> : null;
            })()}
            <CardSearch autoFocus onPick={(n) => rename(naming, n)} prefer={namingOwner.isMe ? g.myLibrary : undefined} />
            {sightings[naming].name && <button class="btn sm ghost" onClick={() => rename(naming, undefined)}>Not a card / ignore it</button>}
          </div>
        </Sheet>
      )}
    </div>
  );

  function rename(id: number, name: string | undefined) {
    setSightings(sightings.map((s) => (s.id === id ? { ...s, name, method: name ? s.method : 'none', confidence: name ? 1 : 0 } : s)));
    setIncOv({ ...incOv, [id]: !!name });
    setNaming(null);
  }
}

function describe(it: PlanItem, mine: boolean) {
  switch (it.kind) {
    case 'same': return it.tapped ? 'Already there · tapped' : 'Already there';
    case 'tap': return 'Already there · now TAPPED';
    case 'untap': return 'Already there · now UNTAPPED';
    case 'new': return `New on the battlefield${it.source === 'hand' ? (mine ? ' · from your hand' : ' · cast from hand') : it.source === 'command' ? ' · from command zone' : it.source === 'library' ? ' · from your library' : ''}`;
    default: return 'Tap the name to say which card this is';
  }
}

// ───────────────────────── camera ─────────────────────────
function Camera({ g, pid, sideways, rot, onRotate, onPlayer, onSideways, onShot, onClose }: {
  g: Game; pid: string; sideways: boolean; rot: number; onRotate: () => void; onPlayer: (id: string) => void; onSideways: (v: boolean) => void;
  onShot: (img: ImageData, url: string) => void; onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [torch, setTorch] = useState(false);
  const [torchAvail, setTorchAvail] = useState(false);
  const [busy, setBusy] = useState(false);
  const whole = pid === WHOLE_TABLE;
  const pl = whole ? null : player(g, pid);
  const seats = tableSeats(g, rot);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
      } catch (e: any) {
        setError(e?.name === 'NotAllowedError' ? 'Camera permission was denied. You can still pick a photo you already took.' : 'No camera available. You can pick a photo instead.');
        return;
      }
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      const v = videoRef.current!;
      v.srcObject = stream;
      await v.play().catch(() => {});
      const track = stream.getVideoTracks()[0];
      trackRef.current = track;
      const caps: any = track.getCapabilities?.() ?? {};
      if (caps.torch) setTorchAvail(true);
      const adv: any[] = [];
      if (caps.focusMode?.includes('continuous')) adv.push({ focusMode: 'continuous' });
      if (adv.length) track.applyConstraints({ advanced: adv } as any).catch(() => {});
    })();
    return () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  const toggleTorch = async () => {
    const t = trackRef.current;
    if (!t) return;
    try { await t.applyConstraints({ advanced: [{ torch: !torch } as any] }); setTorch(!torch); } catch { /* unsupported */ }
  };

  async function shoot() {
    const v = videoRef.current, track = trackRef.current;
    if (!v || !v.videoWidth || busy) return;
    setBusy(true);
    navigator.vibrate?.(20);
    let bmp: ImageBitmap | null = null;
    try {
      const IC = (window as any).ImageCapture;
      if (IC && track) bmp = await createImageBitmap(await new IC(track).takePhoto());
    } catch { bmp = null; }
    if (!bmp) bmp = await createImageBitmap(v);
    // the still may come back in sensor orientation: match what the preview showed
    const rotate = bmp.width > bmp.height !== v.videoWidth > v.videoHeight;
    finish(bmp, rotate);
  }

  async function fromFile(f: File) {
    setBusy(true);
    try { finish(await createImageBitmap(f), false); } catch { setBusy(false); toast('Could not open that image', 'warn'); }
  }

  function finish(bmp: ImageBitmap, rotate: boolean) {
    const sw = rotate ? bmp.height : bmp.width, sh = rotate ? bmp.width : bmp.height;
    const k = Math.min(1, MAX_PHOTO / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.round(sw * k); c.height = Math.round(sh * k);
    const x = c.getContext('2d', { willReadFrequently: true })!;
    if (rotate) { x.translate(c.width, 0); x.rotate(Math.PI / 2); x.drawImage(bmp, 0, 0, c.height, c.width); }
    else x.drawImage(bmp, 0, 0, c.width, c.height);
    const img = x.getImageData(0, 0, c.width, c.height);
    c.toBlob((b) => onShot(img, b ? URL.createObjectURL(b) : ''), 'image/jpeg', 0.85);
  }

  return (
    <div class="scanner bp-cam">
      <video ref={videoRef} playsInline muted />
      <div class="bp-cam-top">
        <div class="row" style={{ gap: 8 }}>
          <button class="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
          <div class="grow" style={{ fontWeight: 750, textShadow: '0 1px 4px #000' }}>Board photo</div>
          {torchAvail && <button class="icon-btn" onClick={toggleTorch} aria-label="Light"><Icon name={torch ? 'flash' : 'flashOff'} /></button>}
        </div>
        <div class="bp-players">
          <button class={`chip ${whole ? 'on' : ''}`} onClick={() => onPlayer(WHOLE_TABLE)}><Icon name="board" size={14} />Whole table</button>
          {g.players.filter((p) => !p.eliminated).map((p) => (
            <button key={p.id} class={`chip ${p.id === pid ? 'on' : ''}`} onClick={() => onPlayer(p.id)}><PlayerDot color={p.color} />{p.isMe ? 'Me' : p.name}</button>
          ))}
        </div>
      </div>
      {error && <div class="bp-err">{error}</div>}
      <div class="bp-cam-bottom">
        {pl ? <>
          <div class="bp-hint">Hold the phone above <b>{pl.isMe ? 'your' : `${pl.name}'s`}</b> cards so the whole area fits. Keep a little space between cards.</div>
          <button class="chip" style={{ alignSelf: 'center' }} onClick={() => onSideways(!sideways)}>Their untapped cards look {sideways ? '▭ sideways' : '▯ upright'} from here · change</button>
        </> : <>
          <div class="bp-hint">Hold the phone high above the middle of the table so every player's cards fit. Cards should lie flat with a little space between them.</div>
          <button class="chip" style={{ alignSelf: 'center' }} onClick={onRotate}>{g.players.filter((p) => !p.eliminated).map((p) => `${p.isMe ? 'Me' : p.name}: ${seatLabel(seats[p.id])}`).join(' · ')} · turn ↻</button>
        </>}
        <div class="row" style={{ justifyContent: 'space-around', alignItems: 'center' }}>
          <button class="icon-btn" onClick={() => fileRef.current?.click()} aria-label="Choose a photo"><Icon name="image" /></button>
          <button class="shutter" onClick={shoot} disabled={busy || !!error} aria-label="Take photo"><div /></button>
          <div style={{ width: 42 }} />
        </div>
        <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) fromFile(f); }} />
      </div>
    </div>
  );
}
