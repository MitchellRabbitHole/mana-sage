import { useEffect, useState } from 'preact/hooks';
import type { Route } from '../App';
import { Icon } from '../icons';
import { useGame } from '../../store';
import { listDecks } from '../../data/decks';
import type { Deck } from '../../types';
import { catalogStatus } from '../../data/scryfall';

export function Home({ nav }: { nav: (r: Route) => void }) {
  const game = useGame();
  const [decks, setDecks] = useState<Deck[]>([]);
  const [cat, setCat] = useState<{ count: number } | null>(null);
  useEffect(() => { listDecks().then(setDecks); catalogStatus().then(setCat); }, []);
  return (
    <div class="screen scroll">
      <div class="pad col gap16" style={{ paddingTop: 'calc(var(--safe-t) + 28px)' }}>
        <div class="row">
          <img src="icons/icon.svg" class="logo" />
          <div class="grow">
            <h1>Mana Sage</h1>
            <div class="muted small">Commander tracker & offline coach</div>
          </div>
          <button class="icon-btn" onClick={() => nav({ name: 'settings' })} aria-label="Settings"><Icon name="settings" /></button>
        </div>

        {game && !game.ended && (
          <button class="hero col" style={{ textAlign: 'left', gap: 6 }} onClick={() => nav({ name: 'game' })}>
            <div class="tiny" style={{ color: 'var(--gold)', fontWeight: 800, letterSpacing: '.08em' }}>GAME IN PROGRESS</div>
            <h2>Turn {game.turn} · {game.players[game.activeIdx].name}</h2>
            <div class="row small muted gap6 wrap">{game.players.map((p) => <span key={p.id} class="chip" style={p.eliminated ? { opacity: 0.4 } : {}}>{p.name} {p.life}</span>)}</div>
            <div class="btn primary" style={{ marginTop: 8 }}><Icon name="play" size={18} />Continue</div>
          </button>
        )}

        <div class="col">
          <button class="btn primary block" style={{ height: 56, fontSize: 17 }} onClick={() => nav({ name: 'setup' })}><Icon name="play" />New game</button>
          <button class="btn block" onClick={() => nav({ name: 'decks' })}><Icon name="deck" />My decks {decks.length ? `(${decks.length})` : ''}</button>
        </div>

        {!decks.length && (
          <div class="card col">
            <h3>Get started in 3 steps</h3>
            <div class="feature"><div class="ic">1</div><div><b>Add your deck.</b> <span class="muted">Paste a list from Moxfield/Archidekt or scan your 99+1 card by card.</span></div></div>
            <div class="feature"><div class="ic">2</div><div><b>Prepare offline.</b> <span class="muted">Mana Sage downloads card data & builds a visual fingerprint of every card so scanning works with no signal.</span></div></div>
            <div class="feature"><div class="ic">3</div><div><b>Play.</b> <span class="muted">Scan your opening 7 and each draw. Record opponents' plays. The coach tells you what to play, attack and hold.</span></div></div>
          </div>
        )}

        <div class="card col small">
          <div class="feature"><div class="ic"><Icon name="scan" size={18} /></div><div><b>No-AI card recognition.</b> <span class="muted">Visual fingerprints + on-device text reading, cross-checked over several frames. Handles dim light, glare and sleeves.</span></div></div>
          <div class="feature"><div class="ic"><Icon name="brain" size={18} /></div><div><b>Rules-based coach.</b> <span class="muted">Mulligans, land drops, mana-optimal casting, threat assessment, attacks & blocks — all explained.</span></div></div>
          <div class="feature"><div class="ic"><Icon name="wifiOff" size={18} /></div><div><b>Works offline.</b> <span class="muted">{cat ? `${cat.count.toLocaleString()} card names stored for offline lookup.` : 'Connect once to download the card name list.'}</span></div></div>
        </div>
        <div class="tiny dim" style={{ textAlign: 'center' }}>Card data © Scryfall. Magic: The Gathering is © Wizards of the Coast. Unofficial fan tool.<br />Version {__BUILD__}</div>
      </div>
    </div>
  );
}
