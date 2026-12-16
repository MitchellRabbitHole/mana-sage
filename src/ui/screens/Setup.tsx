import { useEffect, useState } from 'preact/hooks';
import type { Route } from '../App';
import { Icon } from '../icons';
import { listDecks, deckSize } from '../../data/decks';
import type { Deck } from '../../types';
import { newGame, PLAYER_COLORS, draw } from '../../engine/game';
import { setGame, act, toast } from '../../store';
import { openScanner } from '../Scanner';
import { hasRefs, loadAllRefs } from '../../vision/references';
import { PlayerDot } from '../components';

export function Setup({ nav }: { nav: (r: Route) => void }) {
  const [decks, setDecks] = useState<Deck[]>([]);
  const [deckId, setDeckId] = useState<string>('');
  const [count, setCount] = useState(4);
  const [names, setNames] = useState<string[]>(['You', 'Player 2', 'Player 3', 'Player 4', 'Player 5', 'Player 6']);
  const [mySeat, setMySeat] = useState(0);
  const [life, setLife] = useState(40);
  const [first, setFirst] = useState(0);
  useEffect(() => { listDecks().then((d) => { setDecks(d); if (d[0]) setDeckId(d[0].id); }); loadAllRefs(); }, []);
  const deck = decks.find((d) => d.id === deckId);
  const ready = deck ? deck.entries.filter((e) => hasRefs(e.name)).length / Math.max(1, deck.entries.length) : 0;

  const start = async () => {
    const players = Array.from({ length: count }, (_, i) => ({ name: names[i] || `Player ${i + 1}`, isMe: i === mySeat }));
    const g = newGame({ players, deck, startingLife: life, firstIdx: first });
    setGame(g);
    nav({ name: 'game' });
    if (deck) {
      const lib = [...new Set(g.myLibrary)];
      const limits: Record<string, number> = {};
      g.myLibrary.forEach((n) => (limits[n] = (limits[n] ?? 0) + 1));
      const res = await openScanner({ title: 'Opening hand', subtitle: 'Scan your 7 cards one at a time', candidates: lib, expected: 7, learn: true, limits });
      if (res?.length) { act((gg) => draw(gg, res.map((r) => r.name))); toast('Opening hand recorded — check the Coach tab', 'ok'); }
    }
  };

  return (
    <div class="screen scroll">
      <div class="topbar">
        <button class="icon-btn" onClick={() => nav({ name: 'home' })}><Icon name="back" /></button>
        <h2 class="grow">New game</h2>
      </div>
      <div class="pad col gap16" style={{ paddingTop: 0 }}>
        <div class="col">
          <div class="section-title" style={{ marginTop: 0 }}>Your deck</div>
          {decks.length ? (
            <select value={deckId} onChange={(e) => setDeckId((e.target as HTMLSelectElement).value)}>
              {decks.map((d) => <option key={d.id} value={d.id}>{d.name} — {d.commanders[0] ?? 'no commander'} ({deckSize(d)})</option>)}
              <option value="">No deck (track only)</option>
            </select>
          ) : (
            <button class="btn ghost" onClick={() => nav({ name: 'decks' })}><Icon name="deck" />Add a deck first (recommended)</button>
          )}
          {deck && ready < 0.9 && <div class="tiny" style={{ color: 'var(--warn)' }}>Only {Math.round(ready * 100)}% of this deck is scan-ready. Open the deck and tap “Prepare for offline play” for best recognition.</div>}
        </div>

        <div class="col">
          <div class="section-title" style={{ marginTop: 0 }}>Players</div>
          <div class="seg">{[2, 3, 4, 5, 6].map((n) => <button key={n} class={count === n ? 'on' : ''} onClick={() => { setCount(n); if (mySeat >= n) setMySeat(0); if (first >= n) setFirst(0); }}>{n}</button>)}</div>
          {Array.from({ length: count }, (_, i) => (
            <div key={i} class="row">
              <PlayerDot color={PLAYER_COLORS[i]} />
              <input value={names[i]} onInput={(e) => { const n = [...names]; n[i] = (e.target as HTMLInputElement).value; setNames(n); }} />
              <button class={`chip ${mySeat === i ? 'on' : ''}`} style={{ height: 40 }} onClick={() => setMySeat(i)}>{mySeat === i ? 'Me ✓' : 'Me?'}</button>
            </div>
          ))}
          <div class="tiny dim">Seat order = turn order. Tap “Me?” to mark your seat.</div>
        </div>

        <div class="col">
          <div class="section-title" style={{ marginTop: 0 }}>Starting life</div>
          <div class="seg">{[20, 25, 30, 40].map((n) => <button key={n} class={life === n ? 'on' : ''} onClick={() => setLife(n)}>{n}</button>)}</div>
        </div>

        <div class="col">
          <div class="section-title" style={{ marginTop: 0 }}>Who goes first</div>
          <div class="row wrap gap6">
            {Array.from({ length: count }, (_, i) => <button key={i} class={`chip ${first === i ? 'on' : ''}`} style={{ height: 36 }} onClick={() => setFirst(i)}>{names[i]}</button>)}
            <button class="chip" style={{ height: 36 }} onClick={() => { const r = Math.floor(Math.random() * count); setFirst(r); toast(`${names[r]} goes first!`, 'info'); }}>🎲 Random</button>
          </div>
        </div>

        <button class="btn primary block" style={{ height: 56, fontSize: 17 }} onClick={start}><Icon name="play" />{deck ? 'Start & scan opening hand' : 'Start game'}</button>
      </div>
    </div>
  );
}
