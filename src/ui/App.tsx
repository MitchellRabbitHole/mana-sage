import { useEffect, useState } from 'preact/hooks';
import { ScannerHost } from './Scanner';
import { Toasts } from './components';
import { Home } from './screens/Home';
import { Decks, DeckEditor } from './screens/Decks';
import { Setup } from './screens/Setup';
import { GameScreen } from './screens/Game';
import { Settings } from './screens/Settings';
import { restore, useGame } from '../store';
import { resolveUnknownCards } from './resolve';
import { Search } from './screens/Search';
import { Collection, BinderView } from './screens/Collection';
import { CardViewHost } from './CardView';
import { Icon } from './icons';
import { isOnline } from '../data/scryfall';
import { lastPriceRefresh, refreshCollectionPrices } from '../data/collection';

export type Route = { name: 'home' } | { name: 'decks' } | { name: 'deck'; id: string } | { name: 'setup' } | { name: 'game' } | { name: 'settings' }
  | { name: 'search'; q?: string } | { name: 'collection' } | { name: 'binder'; id: string };

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const game = useGame();
  useEffect(() => {
    restore();
    const on = () => resolveUnknownCards();
    addEventListener('online', on);
    on();
    // Keep collection prices fresh: once a day, quietly, when online.
    setTimeout(async () => {
      const last = await lastPriceRefresh();
      if (isOnline() && (!last || Date.now() - last > 24 * 3600e3)) refreshCollectionPrices().catch(() => {});
    }, 4000);
    return () => removeEventListener('online', on);
  }, []);
  const nav = (r: Route) => { setRoute(r); scrollTo(0, 0); };
  let screen;
  switch (route.name) {
    case 'decks': screen = <Decks nav={nav} />; break;
    case 'deck': screen = <DeckEditor id={route.id} nav={nav} />; break;
    case 'setup': screen = <Setup nav={nav} />; break;
    case 'game': screen = game ? <GameScreen nav={nav} /> : <Home nav={nav} />; break;
    case 'settings': screen = <Settings nav={nav} />; break;
    case 'search': screen = <Search key={route.q ?? ''} nav={nav} initial={route.q} />; break;
    case 'collection': screen = <Collection nav={nav} />; break;
    case 'binder': screen = <BinderView id={route.id} nav={nav} />; break;
    default: screen = <Home nav={nav} />;
  }
  return (
    <>
      {screen}
      {route.name !== 'game' && route.name !== 'setup' && <NavBar route={route} nav={nav} inGame={!!game && !game.ended} />}
      <CardViewHost />
      <ScannerHost />
      <Toasts />
    </>
  );
}

const TABS: { key: string; label: string; icon: string; to: Route; match: string[] }[] = [
  { key: 'home', label: 'Home', icon: 'home', to: { name: 'home' }, match: ['home', 'settings'] },
  { key: 'search', label: 'Search', icon: 'search', to: { name: 'search' }, match: ['search'] },
  { key: 'play', label: 'Play', icon: 'play', to: { name: 'setup' }, match: [] },
  { key: 'collection', label: 'Collection', icon: 'box', to: { name: 'collection' }, match: ['collection', 'binder'] },
  { key: 'decks', label: 'Decks', icon: 'deck', to: { name: 'decks' }, match: ['decks', 'deck'] },
];

function NavBar({ route, nav, inGame }: { route: Route; nav: (r: Route) => void; inGame: boolean }) {
  return (
    <nav class="navbar">
      {TABS.map((t) => (
        <button key={t.key} class={`${t.match.includes(route.name) ? 'on' : ''} ${t.key === 'play' ? 'play' : ''}`} onClick={() => nav(t.key === 'play' && inGame ? { name: 'game' } : t.to)}>
          <span class="ic"><Icon name={t.icon} size={t.key === 'play' ? 24 : 22} fill={t.key === 'play' ? 'currentColor' : 'none'} /></span>
          <span>{t.key === 'play' && inGame ? 'Resume' : t.label}</span>
        </button>
      ))}
    </nav>
  );
}
