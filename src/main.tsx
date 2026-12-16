import { render, options } from 'preact';

// Append "px" to numeric inline style values (React semantics) for dimensional properties.
const NON_DIM = /acit|ex(?:s|g|n|p|$)|rph|grid|ows|mnc|ntw|ine[ch]|zoo|^ord|^--/i;
const prevVnode = options.vnode;
options.vnode = (v: any) => {
  const st = v.props?.style;
  if (st && typeof st === 'object') for (const k in st) if (typeof st[k] === 'number' && st[k] !== 0 && !NON_DIM.test(k)) st[k] = st[k] + 'px';
  prevVnode?.(v);
};
import { registerSW } from 'virtual:pwa-register';
import './styles.css';
import { App } from './ui/App';
import { warmCache } from './data/scryfall';
import { requestPersistence } from './data/db';
import { loadAllRefs } from './vision/references';

registerSW({ immediate: true });
requestPersistence();
Promise.all([warmCache(), loadAllRefs()]).finally(() => render(<App />, document.getElementById('app')!));
