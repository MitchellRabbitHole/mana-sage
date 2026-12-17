/**
 * Full-screen card scanner.
 * UX principles:
 *  - Zero taps per card in Auto mode: hold a card in the frame, it locks in
 *    (green flash + haptic + chime), swap to the next card.
 *  - Live coaching pill (too dark / glare / hold steady) with a flashlight toggle.
 *  - Every result lands in a review tray; tap to fix with ranked alternatives.
 *    Corrections teach the scanner your physical card.
 *  - Manual shutter and "type it" fallbacks are always one tap away.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { ScanSession, type FrameResult, type Lock } from '../vision/scanner';
import { initOcr, readName } from '../vision/ocr';
import { learn, loadAllRefs, allRefNames } from '../vision/references';
import { getNameCatalog } from '../data/scryfall';
import type { Signature } from '../types';
import { Icon } from './icons';
import { CardSearch, Sheet, useArt, useCard } from './components';
import { CARD_RATIO, type Quad, type Rect } from '../vision/geometry';

export interface ScanConfig {
  title: string;
  subtitle?: string;
  candidates: string[]; // [] = any Magic card
  expected?: number;
  learn: boolean;
  /** quantity left per name — prevents scanning more copies than exist */
  limits?: Record<string, number>;
}

export interface ScanItem {
  id: string;
  name: string;
  thumb?: string;
  confidence: number;
  method: Lock['method'];
  alternatives: string[];
  sig?: Signature;
  corrected?: boolean;
}

// ── global opener ──
let openFn: ((cfg: ScanConfig) => Promise<ScanItem[] | null>) | null = null;
export function openScanner(cfg: ScanConfig): Promise<ScanItem[] | null> {
  if (!openFn) return Promise.resolve(null);
  return openFn(cfg);
}

export function ScannerHost() {
  const [state, setState] = useState<{ cfg: ScanConfig; resolve: (r: ScanItem[] | null) => void } | null>(null);
  useEffect(() => {
    openFn = (cfg) => new Promise((resolve) => setState({ cfg, resolve }));
    return () => void (openFn = null);
  }, []);
  if (!state) return null;
  return (
    <Scanner
      cfg={state.cfg}
      onDone={(items) => {
        state.resolve(items);
        setState(null);
      }}
    />
  );
}

let audioCtx: AudioContext | null = null;
function chime(ok = true) {
  try {
    audioCtx ??= new AudioContext();
    const t = audioCtx.currentTime;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(ok ? 880 : 330, t);
    if (ok) o.frequency.setValueAtTime(1320, t + 0.07);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.18, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g).connect(audioCtx.destination);
    o.start(t);
    o.stop(t + 0.25);
  } catch { /* no audio */ }
}

/** Target width (px) of the card inside the processing image. */
const PROC_CARD_W = 500;
const HI_CARD_W = 1000;
const ROI_PAD = 0.2;

interface Layout {
  scale: number; ox: number; oy: number; // video px -> screen px
  G: Rect; // guide on screen
  roi: Rect; // region of interest in video px
}

/** Card-shaped guide placed between the top bar and the bottom controls. */
function computeLayout(v: HTMLVideoElement, W: number, H: number): Layout {
  const vw = v.videoWidth, vh = v.videoHeight;
  const scale = Math.max(W / vw, H / vh);
  const ox = (W - vw * scale) / 2, oy = (H - vh * scale) / 2;
  const top = 112, bottom = H - 228;
  let gh = Math.max(200, bottom - top - 20);
  let gw = gh * CARD_RATIO;
  if (gw > W * 0.82) { gw = W * 0.82; gh = gw / CARD_RATIO; }
  const G = { x: (W - gw) / 2, y: top + (bottom - top - gh) / 2, w: gw, h: gh };
  const gv = { x: (G.x - ox) / scale, y: (G.y - oy) / scale, w: G.w / scale, h: G.h / scale };
  const x0 = Math.max(0, gv.x - gv.w * ROI_PAD), y0 = Math.max(0, gv.y - gv.h * ROI_PAD);
  const x1 = Math.min(vw, gv.x + gv.w * (1 + ROI_PAD)), y1 = Math.min(vh, gv.y + gv.h * (1 + ROI_PAD));
  return { scale, ox, oy, G, roi: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } };
}

function Scanner({ cfg, onDone }: { cfg: ScanConfig; onDone: (items: ScanItem[] | null) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const sessionRef = useRef<ScanSession | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const procCanvas = useRef(document.createElement('canvas'));
  const hiCanvas = useRef(document.createElement('canvas'));
  const lastFrame = useRef<FrameResult | null>(null);
  const layoutRef = useRef<Layout | null>(null);
  const frameK = useRef(1);
  const smoothQuad = useRef<Quad | null>(null);
  const [items, setItems] = useState<ScanItem[]>([]);
  const itemsRef = useRef<ScanItem[]>([]);
  const [hint, setHint] = useState<FrameResult['hint']>({ level: 'ok', code: 'start', text: 'Starting camera…' });
  const [guess, setGuess] = useState('');
  const [auto, setAuto] = useState(true);
  const autoRef = useRef(true);
  const [torch, setTorch] = useState(false);
  const [torchAvail, setTorchAvail] = useState(false);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState(0);
  const [locked, setLocked] = useState(false);
  const [edit, setEdit] = useState<ScanItem | null>(null);
  const [typing, setTyping] = useState(false);
  const [manual, setManual] = useState<{ thumb: string; sig: Signature; options: { name: string; score: number; src: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = !!edit || typing || !!manual;
  itemsRef.current = items;
  autoRef.current = auto;

  const remaining = (name: string) => {
    if (!cfg.limits) return Infinity;
    return (cfg.limits[name] ?? 0) - itemsRef.current.filter((i) => i.name === name).length;
  };

  const candidates = () => (cfg.limits ? cfg.candidates.filter((n) => remaining(n) > 0) : cfg.candidates);

  // camera + session setup
  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    let lastT = 0;
    (async () => {
      await loadAllRefs();
      const catalog = await getNameCatalog();
      sessionRef.current = new ScanSession({
        candidates: candidates(),
        catalog,
        useOcr: true,
        visualCandidates: cfg.candidates.length ? undefined : allRefNames(),
        visualThreshold: cfg.candidates.length ? 0.55 : 0.78,
      });
      initOcr().catch(() => setHint({ level: 'warn', code: 'ocr', text: 'Text reader unavailable — using visual matching' }));
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
      } catch (e: any) {
        setError(e?.name === 'NotAllowedError' ? 'Camera permission was denied. Allow camera access in your browser settings, or type card names instead.' : 'No camera available. You can type card names instead.');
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
      if (caps.exposureMode?.includes('continuous')) adv.push({ exposureMode: 'continuous' });
      if (adv.length) track.applyConstraints({ advanced: adv } as any).catch(() => {});
      setHint({ level: 'ok', code: 'nocard', text: 'Fit the card inside the frame' });

      const loop = (t: number) => {
        if (stopped) return;
        raf = requestAnimationFrame(loop);
        draw();
        if (t - lastT < 110 || !v.videoWidth || pausedRef.current || !autoRef.current) return;
        lastT = t;
        const ov = overlayRef.current!;
        const L = computeLayout(v, ov.clientWidth, ov.clientHeight);
        layoutRef.current = L;
        const g = grabRoi(v, L, PROC_CARD_W);
        if (!g || !sessionRef.current) return;
        frameK.current = g.k;
        const res = sessionRef.current.process(g.img, g.guide, caps.torch, torchRef.current, () => grabRoi(v, L, HI_CARD_W, hiCanvas.current)?.img ?? null);
        lastFrame.current = res;
        if (import.meta.env.DEV) ((window as any).__scanLog ??= []).push(`${res.hint.code} found=${res.detection.found} top=${res.top[0]?.name}:${res.top[0]?.score.toFixed(2)} p=${res.progress.toFixed(2)} wait=${res.waitingForRemoval} ocr=${res.ocrText ?? ''}`);
        setHint(res.hint);
        setLocked(res.waitingForRemoval || !!res.lock);
        const tg = res.top[0];
        setGuess(res.ocrText && res.progress > 0.2 ? `Reading: “${res.ocrText.slice(0, 32)}”` : tg && tg.score > 0.5 && res.progress > 0.15 ? `Looks like ${tg.name}…` : '');
        if (res.lock) accept(res.lock);
      };
      raf = requestAnimationFrame(loop);
    })();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const torchRef = useRef(false);
  torchRef.current = torch;

  /** Grab the region around the guide so the card is ~cardW px wide (native res, no waste). */
  function grabRoi(v: HTMLVideoElement, L: Layout, cardW: number, c = procCanvas.current): { img: ImageData; guide: Rect; k: number } | null {
    const gvW = L.G.w / L.scale;
    const k = Math.min(2, cardW / gvW);
    const w = Math.round(L.roi.w * k), h = Math.round(L.roi.h * k);
    if (w < 16 || h < 16) return null;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(v, L.roi.x, L.roi.y, L.roi.w, L.roi.h, 0, 0, w, h);
    const guide = { x: ((L.G.x - L.ox) / L.scale - L.roi.x) * k, y: ((L.G.y - L.oy) / L.scale - L.roi.y) * k, w: gvW * k, h: (L.G.h / L.scale) * k };
    return { img: ctx.getImageData(0, 0, w, h), guide, k };
  }

  function accept(lock: Lock) {
    if (remaining(lock.name) <= 0) {
      setHint({ level: 'warn', code: 'dup', text: `All copies of ${lock.name} already scanned` });
      return;
    }
    const it: ScanItem = { id: Math.random().toString(36).slice(2), name: lock.name, thumb: lock.thumb, confidence: lock.confidence, method: lock.method, alternatives: lock.alternatives, sig: lock.sig };
    setItems((x) => [...x, it]);
    setFlash((f) => f + 1);
    navigator.vibrate?.(35);
    chime(true);
    sessionRef.current?.setCandidates(candidates());
  }

  // overlay drawing: dimmed surround, card-shaped guide, detected outline, progress
  function draw() {
    const v = videoRef.current, cv = overlayRef.current;
    if (!v || !cv || !v.videoWidth) return;
    const W = cv.clientWidth, H = cv.clientHeight, dpr = devicePixelRatio || 1;
    if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const L = computeLayout(v, W, H);
    const G = L.G;
    // frame (ROI) coords -> screen coords
    const toS = (p: { x: number; y: number }) => ({ x: (p.x / frameK.current + L.roi.x) * L.scale + L.ox, y: (p.y / frameK.current + L.roi.y) * L.scale + L.oy });
    const r = 16;
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.roundRect(G.x, G.y, G.w, G.h, r);
    ctx.fill('evenodd');
    const res = lastFrame.current;
    const isLocked = res?.waitingForRemoval || res?.lock;
    const col = isLocked ? '#4cc38a' : res?.hint.level === 'bad' ? '#ef5a5a' : res?.detection.found ? '#e7bf62' : 'rgba(255,255,255,0.9)';
    // corner brackets
    ctx.strokeStyle = col;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    const BL = Math.min(G.w, G.h) * 0.14;
    const corners: [number, number, number, number][] = [
      [G.x, G.y, 1, 1], [G.x + G.w, G.y, -1, 1], [G.x + G.w, G.y + G.h, -1, -1], [G.x, G.y + G.h, 1, -1],
    ];
    for (const [x, y, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(x, y + sy * BL);
      ctx.lineTo(x, y + sy * r);
      ctx.quadraticCurveTo(x, y, x + sx * r, y);
      ctx.lineTo(x + sx * BL, y);
      ctx.stroke();
    }
    // detected card outline (smoothed)
    if (res?.detection.found && !isLocked) {
      const q = res.detection.quad;
      const sq = smoothQuad.current;
      const lerp = (a: number, b: number) => a + (b - a) * 0.5;
      const m = sq
        ? { tl: { x: lerp(sq.tl.x, q.tl.x), y: lerp(sq.tl.y, q.tl.y) }, tr: { x: lerp(sq.tr.x, q.tr.x), y: lerp(sq.tr.y, q.tr.y) }, br: { x: lerp(sq.br.x, q.br.x), y: lerp(sq.br.y, q.br.y) }, bl: { x: lerp(sq.bl.x, q.bl.x), y: lerp(sq.bl.y, q.bl.y) } }
        : q;
      smoothQuad.current = m;
      ctx.strokeStyle = 'rgba(231,191,98,0.65)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      [m.tl, m.tr, m.br, m.bl].map(toS).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
    } else smoothQuad.current = null;
    // evidence progress bar under the guide
    const prog = isLocked ? 1 : res?.progress ?? 0;
    if (prog > 0.02) {
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath(); ctx.roundRect(G.x + G.w * 0.2, G.y + G.h + 14, G.w * 0.6, 5, 3); ctx.fill();
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.roundRect(G.x + G.w * 0.2, G.y + G.h + 14, G.w * 0.6 * prog, 5, 3); ctx.fill();
    }
  }

  async function toggleTorch() {
    const t = trackRef.current;
    if (!t) return;
    const next = !torch;
    try {
      await t.applyConstraints({ advanced: [{ torch: next } as any] });
      setTorch(next);
    } catch { setTorchAvail(false); }
  }

  async function shutter() {
    const v = videoRef.current;
    if (!v || !sessionRef.current || busy) return;
    setBusy(true);
    navigator.vibrate?.(15);
    const L = computeLayout(v, overlayRef.current!.clientWidth, overlayRef.current!.clientHeight);
    const lo = grabRoi(v, L, PROC_CARD_W)!;
    const snap = sessionRef.current.snapshot(lo.img, lo.guide);
    const hi = grabRoi(v, L, HI_CARD_W, hiCanvas.current)!;
    const hs = sessionRef.current.snapshot(hi.img, hi.guide);
    // read the name both ways up (card may be upside down); keep the reading that matches a real name best
    let ocr = await readName(hs.strip);
    const best = (r: typeof ocr) => (r?.text ? sessionRef.current!.matchOcr(r.text, 1)[0]?.score ?? 0 : 0);
    if (best(ocr) < 0.85) { const o2 = await readName(hs.stripFlipped); if (best(o2) > best(ocr)) ocr = o2; }
    const options = new Map<string, { score: number; src: string }>();
    snap.top.filter((t) => t.score > 0.4).forEach((t) => options.set(t.name, { score: t.score, src: 'visual' }));
    if (ocr?.text) sessionRef.current.matchOcr(ocr.text, 4).forEach((m) => {
      const prev = options.get(m.name);
      if (!prev || prev.score < m.score) options.set(m.name, { score: m.score + (prev ? 0.2 : 0), src: prev ? 'visual+text' : 'text' });
    });
    const list = [...options.entries()].map(([name, o]) => ({ name, ...o })).filter((o) => remaining(o.name) > 0).sort((a, b) => b.score - a.score).slice(0, 5);
    setManual({ thumb: snap.thumb, sig: snap.sig, options: list });
    setBusy(false);
  }

  function addManual(name: string, thumb?: string, sig?: Signature) {
    if (remaining(name) <= 0) return;
    setItems((x) => [...x, { id: Math.random().toString(36).slice(2), name, thumb, confidence: 1, method: 'manual', alternatives: [], sig, corrected: true }]);
    navigator.vibrate?.(35);
    chime(true);
    setFlash((f) => f + 1);
    sessionRef.current?.setCandidates(candidates());
  }

  async function finish() {
    if (cfg.learn) {
      for (const it of items) if (it.sig && (it.corrected || it.confidence > 0.6)) await learn(it.name, it.sig);
    }
    onDone(items);
  }

  const n = items.length;
  const expected = cfg.expected;
  const lowConf = (it: ScanItem) => it.confidence < 0.6 && it.method !== 'manual';

  return (
    <div class="scanner">
      <video ref={videoRef} playsInline muted autoPlay />
      <canvas class="overlay" ref={overlayRef} />
      {flash > 0 && <div class="flash" key={flash} />}

      <div class="scan-top">
        <button class="icon-btn glass" style={{ color: '#fff' }} onClick={() => (n ? finish() : onDone(null))} aria-label="Close"><Icon name="close" /></button>
        <div class="scan-title">
          <div>{cfg.title}</div>
          {cfg.subtitle && <div class="tiny">{cfg.subtitle}</div>}
        </div>
        <div class="counter-pill glass" style={{ color: expected && n >= expected ? '#4cc38a' : '#fff' }}>{expected ? `${n}/${expected}` : n}</div>
      </div>

      {!error && (
        <div class={`scan-hint glass ${locked ? 'locked' : hint.level}`}>
          {locked ? <Icon name="check" size={18} stroke={3} /> : hint.code === 'dark' ? <Icon name="flash" size={16} /> : null}
          {locked ? `Added ${items[items.length - 1]?.name ?? ''}` : hint.text}
        </div>
      )}
      {guess && !locked && <div class="scan-guess glass" style={{ bottom: 'calc(var(--safe-b) + 210px)' }}>{guess}</div>}

      {error && (
        <div class="splash" style={{ position: 'relative', zIndex: 3, padding: 24, textAlign: 'center' }}>
          <Icon name="camera" size={44} />
          <div>{error}</div>
          <button class="btn primary" onClick={() => setTyping(true)}><Icon name="type" />Type card name</button>
        </div>
      )}

      <div class="scan-bottom">
        <div class="tray">
          {!items.length && <div class="tray-empty">{cfg.candidates.length ? 'Scanned cards appear here — tap one to fix it' : 'Scanned cards appear here'}</div>}
          {items.map((it) => <TrayItem key={it.id} it={it} low={lowConf(it)} onClick={() => setEdit(it)} />)}
        </div>
        <div class="scan-controls">
          <div class="ctl">
            <button class={`icon-btn ${torch ? 'on' : ''}`} disabled={!torchAvail} style={{ opacity: torchAvail ? 1 : 0.35 }} onClick={toggleTorch} aria-label="Flashlight"><Icon name={torch ? 'flash' : 'flashOff'} /></button>
            Light
          </div>
          <div class="ctl">
            <button class="icon-btn" onClick={() => setTyping(true)} aria-label="Type name"><Icon name="type" /></button>
            Type
          </div>
          <div class="ctl">
            {auto ? (
              <button class="shutter auto" onClick={() => setAuto(false)} aria-label="Auto scanning (tap for manual)"><div><span class="tiny" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--gold)', fontWeight: 800 }}>AUTO</span></div></button>
            ) : (
              <button class="shutter" onClick={shutter} disabled={busy} aria-label="Capture"><div style={{ opacity: busy ? 0.5 : 1 }} /></button>
            )}
            <span>{auto ? 'Auto' : 'Tap to capture'}</span>
          </div>
          <div class="ctl">
            <button class="icon-btn" onClick={() => { setAuto((a) => !a); sessionRef.current?.reset(); }} aria-label="Mode"><Icon name={auto ? 'camera' : 'refresh'} /></button>
            {auto ? 'Manual' : 'Auto'}
          </div>
          <div class="ctl">
            <button class="icon-btn on" onClick={finish} aria-label="Done" style={expected && n >= expected ? { boxShadow: '0 0 0 6px rgba(231,191,98,.3)' } : {}}><Icon name="check" stroke={3} /></button>
            Done
          </div>
        </div>
      </div>

      {edit && (
        <Sheet title="Fix scan" onClose={() => setEdit(null)}>
          <div class="col">
            <div class="row" style={{ alignItems: 'flex-start' }}>
              {edit.thumb && <img src={edit.thumb} style={{ width: 96, borderRadius: 8 }} />}
              <div class="col gap4 grow">
                <h3>{edit.name}</h3>
                <div class="tiny dim">Matched by {edit.method} · {Math.round(edit.confidence * 100)}% confidence</div>
                <button class="btn sm danger" style={{ alignSelf: 'flex-start', marginTop: 6 }} onClick={() => { setItems((x) => x.filter((i) => i.id !== edit.id)); setEdit(null); sessionRef.current?.setCandidates(candidates()); }}><Icon name="trash" size={16} />Remove</button>
              </div>
            </div>
            {edit.alternatives.length > 0 && <div class="section-title">Did you mean</div>}
            <div class="row wrap gap6">
              {edit.alternatives.filter((a) => remaining(a) > 0).map((a) => (
                <button key={a} class="chip on" style={{ height: 34, fontSize: 13 }} onClick={() => { setItems((x) => x.map((i) => (i.id === edit.id ? { ...i, name: a, corrected: true, confidence: 1, method: 'manual' as const } : i))); setEdit(null); sessionRef.current?.setCandidates(candidates()); }}>{a}</button>
              ))}
            </div>
            <div class="section-title">Search</div>
            <CardSearch prefer={cfg.candidates.filter((c) => remaining(c) > 0)} onPick={(name) => { setItems((x) => x.map((i) => (i.id === edit.id ? { ...i, name, corrected: true, confidence: 1, method: 'manual' as const } : i))); setEdit(null); sessionRef.current?.setCandidates(candidates()); }} />
          </div>
        </Sheet>
      )}

      {typing && (
        <Sheet title="Add by name" onClose={() => setTyping(false)}>
          <CardSearch autoFocus prefer={cfg.candidates.filter((c) => remaining(c) > 0)} onPick={(name) => { addManual(name); setTyping(false); }} />
        </Sheet>
      )}

      {manual && (
        <Sheet title="Which card is this?" onClose={() => setManual(null)}>
          <div class="col">
            <div class="row" style={{ alignItems: 'flex-start' }}>
              <img src={manual.thumb} style={{ width: 90, borderRadius: 8 }} />
              <div class="col gap6 grow">
                {manual.options.length === 0 && <div class="muted small">No confident match. Try better light, or search below.</div>}
                {manual.options.map((o, i) => (
                  <button key={o.name} class={`btn ${i === 0 ? 'primary' : ''} sm`} style={{ justifyContent: 'space-between' }} onClick={() => { addManual(o.name, manual.thumb, manual.sig); setManual(null); }}>
                    <span class="ellipsis">{o.name}</span><span class="tiny">{Math.round(Math.min(1, o.score) * 100)}%</span>
                  </button>
                ))}
              </div>
            </div>
            <div class="section-title">Search</div>
            <CardSearch prefer={cfg.candidates.filter((c) => remaining(c) > 0)} onPick={(name) => { addManual(name, manual.thumb, manual.sig); setManual(null); }} />
          </div>
        </Sheet>
      )}
    </div>
  );
}

function TrayItem({ it, low, onClick }: { it: ScanItem; low: boolean; onClick: () => void }) {
  const c = useCard(it.thumb ? undefined : it.name);
  const art = useArt(c?.image);
  const bg = it.thumb ?? art;
  return (
    <button class={`tray-item ${low ? 'low' : ''}`} style={{ backgroundImage: bg ? `url(${bg})` : undefined, backgroundColor: '#2a3045' }} onClick={onClick}>
      <div class="conf">{low ? '⚠ ' : ''}{it.name}</div>
    </button>
  );
}
