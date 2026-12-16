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

export type Route = { name: 'home' } | { name: 'decks' } | { name: 'deck'; id: string } | { name: 'setup' } | { name: 'game' } | { name: 'settings' };

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const game = useGame();
  useEffect(() => {
    restore();
    const on = () => resolveUnknownCards();
    addEventListener('online', on);
    on();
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
    default: screen = <Home nav={nav} />;
  }
  return (
    <>
      {screen}
      <ScannerHost />
      <Toasts />
    </>
  );
}
