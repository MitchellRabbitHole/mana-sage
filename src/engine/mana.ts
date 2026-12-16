/** Mana cost parsing & payment solving (with colour constraints). */
export type Color = 'W' | 'U' | 'B' | 'R' | 'G' | 'C';
export const COLORS: Color[] = ['W', 'U', 'B', 'R', 'G'];

export interface Cost {
  generic: number;
  pips: Color[][]; // each pip lists acceptable colours (hybrid = 2 options); 'C' = colourless-only
  x: number;
  phyrexian: number;
}

export function parseCost(cost: string | undefined): Cost {
  const out: Cost = { generic: 0, pips: [], x: 0, phyrexian: 0 };
  if (!cost) return out;
  const half = cost.split(' // ')[0];
  for (const m of half.matchAll(/\{([^}]+)\}/g)) {
    const s = m[1];
    if (/^\d+$/.test(s)) out.generic += +s;
    else if (s === 'X') out.x++;
    else if (s.includes('/P')) out.phyrexian++; // assume paid with life when short
    else if (s.includes('/')) {
      const parts = s.split('/');
      if (parts.some((p) => /^\d$/.test(p))) out.pips.push(parts.filter((p) => !/^\d$/.test(p)) as Color[]);
      else out.pips.push(parts as Color[]);
    } else if ('WUBRGC'.includes(s)) out.pips.push([s as Color]);
  }
  return out;
}

export function costTotal(c: Cost) {
  return c.generic + c.pips.length;
}

export interface ManaSource {
  id: string; // permanent iid
  name: string;
  colors: Color[]; // colours it can produce (any one)
  amount: number; // mana produced per activation
  isLand: boolean;
}

/**
 * Can these sources pay `cost` (with X = xValue)? Returns the sources used,
 * or null. Backtracking assignment: most-constrained pips first.
 */
export function pay(cost: Cost, sources: ManaSource[], xValue = 0): ManaSource[] | null {
  const need = cost.generic + cost.x * xValue;
  const pips = [...cost.pips].sort((a, b) => a.length - b.length);
  // expand multi-mana sources into units (Sol Ring = 2 colourless units, must stay together - approximation ok)
  const units: { src: ManaSource; colors: Color[] }[] = [];
  for (const s of sources) for (let i = 0; i < s.amount; i++) units.push({ src: s, colors: s.colors });
  if (units.length < need + pips.length) return null;
  const used = new Array(units.length).fill(false);
  // order units: least flexible first so flexible sources stay for generic
  const order = units.map((_, i) => i).sort((a, b) => units[a].colors.length - units[b].colors.length);
  const assign = (k: number): boolean => {
    if (k === pips.length) return true;
    for (const i of order) {
      if (used[i]) continue;
      if (!pips[k].some((c) => units[i].colors.includes(c) || (c === 'C' && units[i].colors.length > 0))) continue;
      used[i] = true;
      if (assign(k + 1)) return true;
      used[i] = false;
    }
    return false;
  };
  if (!assign(0)) return null;
  const free = order.filter((i) => !used[i]);
  if (free.length < need) return null;
  // prefer to spend the least flexible remaining units on generic
  for (let i = 0; i < need; i++) used[free[i]] = true;
  const srcs = new Set<ManaSource>();
  units.forEach((u, i) => used[i] && srcs.add(u.src));
  return [...srcs];
}

export function colorsOfCost(cost: Cost): Set<Color> {
  const s = new Set<Color>();
  for (const p of cost.pips) if (p.length === 1 && p[0] !== 'C') s.add(p[0]);
  return s;
}

export function manaSymbols(cost: string): string[] {
  return [...(cost || '').matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
}
