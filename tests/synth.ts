import { guideRect } from '../src/vision/detect';
import { SIG_W, SIG_H } from '../src/vision/signature';
import type { Rect } from '../src/vision/geometry';

// seeded RNG
let seed = 12345;
export const reseed = (s: number) => (seed = s);
export const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
export const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];

export const NAMES = ['Sol Ring', 'Cultivate', 'Counterspell', 'Swords to Plowshares', 'Rhystic Study', 'Serra Angel', 'Llanowar Elves', 'Grizzly Bears', 'Harmonize', 'Beast Within',
  'Kodama\'s Reach', 'Arcane Signet', 'Command Tower', 'Lightning Greaves', 'Swiftfoot Boots', 'Cyclonic Rift', 'Smothering Tithe', 'Demonic Tutor', 'Eternal Witness', 'Sakura-Tribe Elder',
  'Mystic Remora', 'Path to Exile', 'Wrath of God', 'Blasphemous Act', 'Chaos Warp', 'Rampant Growth', 'Farseek', 'Three Visits', 'Nature\'s Lore', 'Birds of Paradise',
  'Craterhoof Behemoth', 'Avenger of Zendikar', 'Doubling Season', 'Anointed Procession', 'Parallel Lives', 'Rhythm of the Wild', 'Heroic Intervention', 'Teferi\'s Protection', 'Esper Sentinel', 'Guardian Project',
  'Beast Whisperer', 'Toski, Bearer of Secrets', 'Ohran Frostfang', 'Return of the Wildspeaker', 'Finale of Devastation', 'Worldly Tutor', 'Vampiric Tutor', 'Mana Crypt', 'Fellwar Stone', 'Mind Stone',
  'Thought Vessel', 'Talisman of Unity', 'Skullclamp', 'Phyrexian Arena', 'Necropotence', 'Bolas\'s Citadel', 'Dockside Extortionist', 'Fierce Guardianship', 'Deflecting Swat', 'Deadly Rollick'];
export const FRAMES = ['#d8cfa8', '#3b78b8', '#3a3340', '#b8453a', '#2f7d4c', '#a8a8b0', '#c9a85a'];

export function makeCard(name: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 488; c.height = 680;
  const x = c.getContext('2d')!;
  x.fillStyle = '#111'; x.beginPath(); x.roundRect(0, 0, 488, 680, 24); x.fill();
  const frame = pick(FRAMES);
  x.fillStyle = frame; x.fillRect(22, 22, 444, 636);
  // name bar
  x.fillStyle = '#e9e2cc'; x.fillRect(30, 30, 428, 40);
  x.fillStyle = '#111'; x.font = 'bold 24px Georgia, serif'; x.textBaseline = 'middle'; x.fillText(name, 42, 51);
  // mana cost circles
  for (let i = 0; i < 1 + Math.floor(rnd() * 3); i++) { x.fillStyle = pick(['#f4ecd0', '#4a90d9', '#7a6b86', '#e0604a', '#3fae6a']); x.beginPath(); x.arc(440 - i * 24, 50, 10, 0, 7); x.fill(); }
  // art: procedural
  const ax = 37, ay = 75, aw = 414, ah = 303;
  const g = x.createLinearGradient(ax, ay, ax + aw * rnd(), ay + ah);
  g.addColorStop(0, `hsl(${rnd() * 360},${30 + rnd() * 50}%,${20 + rnd() * 50}%)`);
  g.addColorStop(1, `hsl(${rnd() * 360},${30 + rnd() * 50}%,${20 + rnd() * 50}%)`);
  x.fillStyle = g; x.fillRect(ax, ay, aw, ah);
  x.save(); x.beginPath(); x.rect(ax, ay, aw, ah); x.clip();
  for (let i = 0; i < 14; i++) {
    x.fillStyle = `hsla(${rnd() * 360},${40 + rnd() * 50}%,${15 + rnd() * 70}%,${0.5 + rnd() * 0.5})`;
    x.beginPath();
    if (rnd() < 0.5) x.arc(ax + rnd() * aw, ay + rnd() * ah, 15 + rnd() * 90, 0, 7);
    else { x.moveTo(ax + rnd() * aw, ay + rnd() * ah); for (let k = 0; k < 4; k++) x.lineTo(ax + rnd() * aw, ay + rnd() * ah); }
    x.fill();
  }
  x.restore();
  // type line
  x.fillStyle = '#e9e2cc'; x.fillRect(30, 385, 428, 36);
  x.fillStyle = '#111'; x.font = 'bold 18px Georgia, serif'; x.fillText(pick(['Creature — Elf', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Legendary Creature — Bear']), 42, 403);
  // text box
  x.fillStyle = '#efe9d8'; x.fillRect(37, 428, 414, 200);
  x.fillStyle = '#333';
  for (let l = 0; l < 6; l++) x.fillRect(48, 445 + l * 26, 140 + rnd() * 240, 9);
  return c;
}

export function toImageData(c: HTMLCanvasElement, w = SIG_W, h = SIG_H) {
  const t = document.createElement('canvas'); t.width = w; t.height = h;
  const x = t.getContext('2d')!; x.drawImage(c, 0, 0, w, h);
  return x.getImageData(0, 0, w, h);
}

export interface Cond { dark: number; cast: [number, number, number]; glare: number; blur: number; rot: number; persp: number; flip: boolean; bg: 'dark' | 'light' | 'wood'; noise: number }

export function photograph(card: HTMLCanvasElement, cond: Cond, place?: Rect): ImageData {
  const W = 720, H = 1280;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d')!;
  // background
  if (cond.bg === 'wood') { for (let i = 0; i < H; i += 4) { x.fillStyle = `hsl(28,45%,${22 + 10 * Math.sin(i / 23) + rnd() * 4}%)`; x.fillRect(0, i, W, 4); } }
  else { x.fillStyle = cond.bg === 'dark' ? '#1c1d22' : '#c9c6bd'; x.fillRect(0, 0, W, H); }
  const g = place ?? guideRect(W, H);
  const s = (g.w / 488) * (0.88 + rnd() * 0.16);
  x.save();
  x.translate(g.x + g.w / 2 + (rnd() - 0.5) * 40, g.y + g.h / 2 + (rnd() - 0.5) * 50);
  x.rotate((cond.rot * Math.PI) / 180 + (cond.flip ? Math.PI : 0));
  x.transform(1, cond.persp * 0.5, cond.persp, 1, 0, 0);
  x.scale(s, s);
  x.filter = cond.blur ? `blur(${cond.blur}px)` : 'none';
  x.drawImage(card, -244, -340);
  x.restore();
  x.filter = 'none';
  if (cond.glare) {
    const gx = g.x + g.w / 2 + (rnd() - 0.5) * g.w * 0.7, gy = g.y + g.h / 2 + (rnd() - 0.5) * g.h * 0.7;
    const rg = x.createRadialGradient(gx, gy, 0, gx, gy, g.w * 0.22 * cond.glare);
    rg.addColorStop(0, 'rgba(255,255,255,1)'); rg.addColorStop(0.5, 'rgba(255,255,255,.85)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = rg; x.fillRect(0, 0, W, H);
  }
  const d = x.getImageData(0, 0, W, H);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const n = (rnd() - 0.5) * cond.noise;
    p[i] = Math.min(255, p[i] * cond.dark * cond.cast[0] + n);
    p[i + 1] = Math.min(255, p[i + 1] * cond.dark * cond.cast[1] + n);
    p[i + 2] = Math.min(255, p[i + 2] * cond.dark * cond.cast[2] + n);
  }
  return d;
}

export const SCEN: Record<string, () => Cond> = {
  ideal: () => ({ dark: 1, cast: [1, 1, 1], glare: 0, blur: 0, rot: (rnd() - 0.5) * 4, persp: 0, flip: false, bg: 'dark', noise: 4 }),
  rotated_perspective: () => ({ dark: 1, cast: [1, 1, 1], glare: 0, blur: 0.5, rot: (rnd() - 0.5) * 14, persp: (rnd() - 0.5) * 0.12, flip: false, bg: 'wood', noise: 6 }),
  dim_warm_light: () => ({ dark: 0.32 + rnd() * 0.1, cast: [1.15, 0.95, 0.65], glare: 0, blur: 0.8, rot: (rnd() - 0.5) * 6, persp: 0, flip: false, bg: 'wood', noise: 14 }),
  specular_glare: () => ({ dark: 1, cast: [1, 1, 1], glare: 0.8 + rnd() * 0.5, blur: 0, rot: (rnd() - 0.5) * 6, persp: 0, flip: false, bg: 'dark', noise: 4 }),
  glare_and_dim: () => ({ dark: 0.5, cast: [0.85, 0.95, 1.2], glare: 0.7, blur: 1, rot: (rnd() - 0.5) * 8, persp: (rnd() - 0.5) * 0.06, flip: false, bg: 'light', noise: 12 }),
  upside_down: () => ({ dark: 0.9, cast: [1, 1, 1], glare: 0, blur: 0.5, rot: (rnd() - 0.5) * 6, persp: 0, flip: true, bg: 'dark', noise: 6 }),
  blurry: () => ({ dark: 0.9, cast: [1, 1, 1], glare: 0, blur: 2.2, rot: (rnd() - 0.5) * 6, persp: 0, flip: false, bg: 'light', noise: 6 }),
};

