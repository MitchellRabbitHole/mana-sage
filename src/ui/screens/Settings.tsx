import { useEffect, useState } from 'preact/hooks';
import type { Route } from '../App';
import { Icon } from '../icons';
import { catalogStatus, getNameCatalog, isOnline } from '../../data/scryfall';
import * as idb from '../../data/db';
import { initOcr } from '../../vision/ocr';
import { toast } from '../../store';

export function Settings({ nav }: { nav: (r: Route) => void }) {
  const [cat, setCat] = useState<{ count: number; at: number } | null>(null);
  const [counts, setCounts] = useState({ cards: 0, sigs: 0, learned: 0 });
  const [ocr, setOcr] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [storage, setStorage] = useState('');
  const refresh = async () => {
    setCat(await catalogStatus());
    const sigs = await idb.allSigs();
    setCounts({ cards: (await idb.all('cards')).length, sigs: sigs.length, learned: sigs.filter((s) => s.source === 'learned').length });
    const est = await navigator.storage?.estimate?.();
    if (est) setStorage(`${((est.usage ?? 0) / 1e6).toFixed(1)} MB used`);
  };
  useEffect(() => { refresh(); }, []);
  return (
    <div class="screen scroll">
      <div class="topbar">
        <button class="icon-btn" onClick={() => nav({ name: 'home' })}><Icon name="back" /></button>
        <h2 class="grow">Offline & scanner</h2>
      </div>
      <div class="pad col" style={{ paddingTop: 0 }}>
        <div class="card col">
          <h3>Offline card name list</h3>
          <div class="small muted">Lets the scanner read ANY card name (e.g. your opponents’ cards) and lets you search cards with no signal.</div>
          <div class="row between">
            <span class={`chip ${cat ? 'ok' : 'warn'}`}>{cat ? `${cat.count.toLocaleString()} names · ${new Date(cat.at).toLocaleDateString()}` : 'Not downloaded'}</span>
            <button class="btn sm" disabled={!isOnline()} onClick={async () => { await idb.del('meta', 'catalog'); await getNameCatalog(); refresh(); toast('Card list updated', 'ok'); }}><Icon name="refresh" size={16} />Update</button>
          </div>
        </div>
        <div class="card col">
          <h3>Text reader (OCR)</h3>
          <div class="small muted">Runs entirely on your phone. Preload it so the first scan is instant.</div>
          <button class="btn sm" onClick={async () => { setOcr('loading'); try { await initOcr(); setOcr('ready'); } catch { setOcr('error'); } }}>{ocr === 'loading' ? 'Loading…' : ocr === 'ready' ? 'Ready ✓' : ocr === 'error' ? 'Failed — retry' : 'Preload text reader'}</button>
        </div>
        <div class="card col">
          <h3>Scan fingerprints</h3>
          <div class="kv"><span class="muted">Cards cached</span><b>{counts.cards}</b><span class="muted">Fingerprints</span><b>{counts.sigs}</b><span class="muted">Learned from your cards</span><b>{counts.learned}</b><span class="muted">Storage</span><b>{storage}</b></div>
          <div class="small muted">Each time you scan and confirm a card, Mana Sage remembers how <i>your</i> copy looks under real light — sleeves, foils and alternate art included.</div>
          <button class="btn sm danger" onClick={async () => { if (!confirm('Forget all learned fingerprints?')) return; for (const s of await idb.allSigs()) if (s.source === 'learned') await idb.del('sigs', s.key); refresh(); }}>Reset learned fingerprints</button>
        </div>
        <div class="card col small">
          <h3>Scanning tips</h3>
          <div class="muted">• Put cards on a plain surface that contrasts with the card border.<br />• Under bright overhead light, tilt the card slightly to remove glare.<br />• In dim rooms use the flashlight button — the scanner corrects colour casts automatically.<br />• Upside-down cards are fine.<br />• If a scan is wrong, tap it in the tray to fix it — the scanner learns from the fix.</div>
        </div>
      </div>
    </div>
  );
}
