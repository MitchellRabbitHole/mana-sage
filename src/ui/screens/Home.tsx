import { useEffect, useState } from 'preact/hooks';
import type { Route } from '../App';
import { Icon } from '../icons';
import { useGame, toast } from '../../store';
import { listDecks } from '../../data/decks';
import type { CardData, Deck } from '../../types';
import { catalogStatus, getCard, getSets, isOnline, randomCard, searchCards, type SetInfo } from '../../data/scryfall';
import { recentCards } from '../../data/recent';
import { addOwned, listBinders, listOwned, valuate, type Valuation } from '../../data/collection';
import { openCardView, money } from '../CardView';
import { openScanner } from '../Scanner';
import { useCard } from '../components';
import { fmtChange } from './Collection';
import * as idb from '../../data/db';

/** Newest main set and a handful of its most valued cards, cached for a day. */
async function newestSet(): Promise<{ set: SetInfo; cards: CardData[] } | null> {
  const cached = await idb.get<{ at: number; set: SetInfo; cards: CardData[] }>('meta', 'newestSet');
  if (cached && (Date.now() - cached.at < 24 * 3600e3 || !isOnline())) return cached;
  if (!isOnline()) return null;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const sets = (await getSets()).filter((s) => ['expansion', 'core', 'commander', 'masters', 'draft_innovation'].includes(s.set_type) && s.released_at && s.released_at <= today && s.card_count > 0);
    sets.sort((a, b) => (b.released_at ?? '').localeCompare(a.released_at ?? ''));
    const set = sets[0];
    if (!set) return null;
    const page = await searchCards(`e:${set.code} -is:reprint`, { order: 'usd', dir: 'desc' });
    const v = { at: Date.now(), set, cards: page.cards.slice(0, 18) };
    await idb.put('meta', 'newestSet', v);
    return v;
  } catch { return cached ?? null; }
}

export function Home({ nav }: { nav: (r: Route) => void }) {
  const game = useGame();
  const [decks, setDecks] = useState<Deck[]>([]);
  const [cat, setCat] = useState<{ count: number } | null>(null);
  const [recent, setRecent] = useState<CardData[]>([]);
  const [fresh, setFresh] = useState<{ set: SetInfo; cards: CardData[] } | null>(null);
  const [coll, setColl] = useState<Valuation | null>(null);
  const loadRecent = () => recentCards(20).then(setRecent);
  useEffect(() => {
    listDecks().then(setDecks);
    catalogStatus().then(setCat);
    loadRecent();
    newestSet().then(setFresh);
    listOwned().then(valuate).then(setColl);
    // card views opened from here should show up in “Recently viewed” when we come back
    const t = setInterval(loadRecent, 3000);
    return () => clearInterval(t);
  }, []);
  return (
    <div class="screen scroll">
      <div class="pad col gap16" style={{ paddingTop: 'calc(var(--safe-t) + 20px)' }}>
        <div class="row">
          <img src="icons/icon.svg" class="logo" />
          <div class="grow">
            <h1>Mana Sage</h1>
            <div class="muted small">Commander tracker, collection & offline coach</div>
          </div>
          <button class="icon-btn" onClick={() => nav({ name: 'settings' })} aria-label="Settings"><Icon name="settings" /></button>
        </div>

        <button class="searchfake" onClick={() => nav({ name: 'search' })}><Icon name="search" size={18} /><span>Search every Magic card…</span></button>

        {game && !game.ended && (
          <button class="hero col" style={{ textAlign: 'left', gap: 6 }} onClick={() => nav({ name: 'game' })}>
            <div class="tiny" style={{ color: 'var(--gold)', fontWeight: 800, letterSpacing: '.08em' }}>GAME IN PROGRESS</div>
            <h2>Turn {game.turn} · {game.players[game.activeIdx].name}</h2>
            <div class="row small muted gap6 wrap">{game.players.map((p) => <span key={p.id} class="chip" style={p.eliminated ? { opacity: 0.4 } : {}}>{p.name} {p.life}</span>)}</div>
            <div class="btn primary" style={{ marginTop: 8 }}><Icon name="play" size={18} />Continue</div>
          </button>
        )}

        <div class="quick">
          <button onClick={() => nav({ name: 'setup' })}><span class="ic gold"><Icon name="play" fill="currentColor" /></span>New game</button>
          <button onClick={async () => {
            const res = await openScanner({ title: 'Scan to collection', subtitle: 'Each card is added as you scan it', candidates: [], learn: true });
            if (!res?.length) return;
            const bid = (await listBinders())[0]?.id;
            let n = 0;
            for (const r of res) { const c = await getCard(r.name); if (c) { await addOwned(c, { binderId: bid }); n++; } }
            toast(`Added ${n} card${n === 1 ? '' : 's'} to your collection`, 'ok');
            listOwned().then(valuate).then(setColl);
          }}><span class="ic"><Icon name="scan" /></span>Scan cards</button>
          <button onClick={async () => {
            if (!isOnline()) return toast('Random cards need a connection', 'warn');
            const c = await randomCard('-is:digital');
            if (c) openCardView({ card: c });
          }}><span class="ic"><Icon name="dice" /></span>Random card</button>
          <button onClick={() => nav({ name: 'search', q: 'is:commander' })}><span class="ic"><Icon name="crown" /></span>Commanders</button>
        </div>

        {coll && coll.count > 0 && (
          <button class="card row" onClick={() => nav({ name: 'collection' })} style={{ textAlign: 'left' }}>
            <span class="ic-circle"><Icon name="box" /></span>
            <div class="grow"><div class="tiny dim">COLLECTION</div><b style={{ fontSize: 20 }}>{money(coll.value)}</b> <span class="tiny muted">{coll.count} cards</span></div>
            {coll.change !== 0 && <span class="small" style={{ color: coll.change < 0 ? 'var(--bad)' : 'var(--ok)', fontWeight: 700 }}>{fmtChange(coll)}</span>}
            <Icon name="chev" size={16} class="dim" />
          </button>
        )}

        {recent.length > 0 && (
          <section class="col gap8">
            <div class="row between"><h3>Recently viewed</h3></div>
            <div class="carousel">{recent.map((c) => <Thumb key={c.id} c={c} />)}</div>
          </section>
        )}

        {fresh && (
          <section class="col gap8">
            <div class="row between">
              <div><h3>New: {fresh.set.name}</h3><div class="tiny dim">Released {fresh.set.released_at} · {fresh.set.card_count} cards</div></div>
              <button class="btn xs" onClick={() => nav({ name: 'search', q: `e:${fresh.set.code}` })}>See all</button>
            </div>
            <div class="carousel">{fresh.cards.map((c) => <Thumb key={c.id} c={c} price />)}</div>
          </section>
        )}

        <section class="col gap8">
          <div class="row between"><h3>My decks</h3><button class="btn xs" onClick={() => nav({ name: 'decks' })}>{decks.length ? 'All decks' : 'Add a deck'}</button></div>
          {decks.length ? (
            <div class="carousel">{decks.slice(0, 8).map((d) => <DeckChip key={d.id} d={d} onClick={() => nav({ name: 'deck', id: d.id })} />)}</div>
          ) : (
            <div class="card col">
              <div class="feature"><div class="ic">1</div><div><b>Add your deck.</b> <span class="muted">Paste a list from Moxfield/Archidekt or scan your 99+1 card by card.</span></div></div>
              <div class="feature"><div class="ic">2</div><div><b>Prepare offline.</b> <span class="muted">Mana Sage downloads card data & builds a visual fingerprint of every card so scanning works with no signal.</span></div></div>
              <div class="feature"><div class="ic">3</div><div><b>Play.</b> <span class="muted">Scan your opening 7 and each draw, photograph the table, and the coach tells you what to play, attack and hold.</span></div></div>
            </div>
          )}
        </section>

        <div class="card col small">
          <div class="feature"><div class="ic"><Icon name="scan" size={18} /></div><div><b>No-AI card recognition.</b> <span class="muted">Visual fingerprints + on-device text reading. Handles dim light, glare and sleeves.</span></div></div>
          <div class="feature"><div class="ic"><Icon name="brain" size={18} /></div><div><b>Rules-based coach.</b> <span class="muted">Mulligans, land drops, casting, threats, attacks & blocks — all explained.</span></div></div>
          <div class="feature"><div class="ic"><Icon name="wifiOff" size={18} /></div><div><b>Works offline.</b> <span class="muted">{cat ? `${cat.count.toLocaleString()} card names stored for offline lookup.` : 'Connect once to download the card name list.'}</span></div></div>
        </div>
        <div class="tiny dim" style={{ textAlign: 'center' }}>Card data & prices © Scryfall (prices from TCGplayer). Magic: The Gathering is © Wizards of the Coast. Unofficial fan tool.<br />Version {__BUILD__}</div>
      </div>
    </div>
  );
}

function Thumb({ c, price }: { c: CardData; price?: boolean }) {
  return (
    <button class="thumbcard" onClick={() => openCardView({ card: c })}>
      {c.image ? <img src={c.image.replace('/normal/', '/small/')} alt={c.name} loading="lazy" /> : <div class="ph"><b>{c.name}</b></div>}
      {price && <span class="tiny">{money(c.prices?.usd ?? c.prices?.usd_foil)}</span>}
    </button>
  );
}

function DeckChip({ d, onClick }: { d: Deck; onClick: () => void }) {
  const cmd = useCard(d.commanders[0]);
  return (
    <button class="deckchip" onClick={onClick} style={{ backgroundImage: cmd?.art ? `linear-gradient(180deg,transparent 30%,rgba(0,0,0,.85)),url(${cmd.art})` : undefined }}>
      <b class="ellipsis">{d.name}</b>
      <span class="pips">{(cmd?.color_identity ?? []).map((x) => <i key={x} class={`pip ${x}`} />)}</span>
    </button>
  );
}
