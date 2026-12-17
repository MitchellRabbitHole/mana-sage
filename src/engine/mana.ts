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
  /** filter ability (e.g. Ferrous Lake "{1}, {T}: Add {U}{R}"): used instead of the plain one */
  filter?: { cost: Cost; out: Color[][] };
}

/**
 * Can these sources pay `cost` (with X = xValue)? Returns the sources used,
 * or null. Each filter source may be used in its filter mode, which yields its
 * filtered mana but adds the filter's own cost to what the other sources must pay.
 */
export function pay(cost: Cost, sources: ManaSource[], xValue = 0): ManaSource[] | null {
  const filters = sources.filter((s) => s.filter).slice(0, 6);
  for (let mask = 0; mask < 1 << filters.length; mask++) {
    const basic: Unit[] = [];
    const outs: Unit[] = [];
    let fcost: Cost = { generic: 0, pips: [], x: 0, phyrexian: 0 };
    for (const s of sources) {
      const k = filters.indexOf(s);
      if (k >= 0 && mask & (1 << k)) {
        for (const o of s.filter!.out) outs.push({ src: s, colors: o });
        fcost = { ...fcost, generic: fcost.generic + s.filter!.cost.generic, pips: [...fcost.pips, ...s.filter!.cost.pips] };
      } else for (let i = 0; i < s.amount; i++) if (s.colors.length) basic.push({ src: s, colors: s.colors });
    }
    // the filters' own costs are paid first, by other sources (a land can't pay for itself)
    const pre = fcost.generic + fcost.pips.length ? payUnits(fcost, basic, 0) : [];
    if (!pre) continue;
    const rest = [...basic.filter((_, i) => !pre.includes(i)), ...outs];
    const r = payUnits(cost, rest, xValue);
    if (r) return [...new Set([...pre.map((i) => basic[i].src), ...r.map((i) => rest[i].src)])];
  }
  return null;
}

interface Unit { src: ManaSource; colors: Color[] }

/** Indices of the units used to pay, or null. Backtracking: most-constrained pips first. */
function payUnits(cost: Cost, units: Unit[], xValue: number): number[] | null {
  const need = cost.generic + cost.x * xValue;
  const pips = [...cost.pips].sort((a, b) => a.length - b.length);
  if (units.length < need + pips.length) return null;
  const used = new Array(units.length).fill(false);
  // order units: least flexible first so flexible sources stay for generic
  const order = units.map((_, i) => i).sort((a, b) => units[a].colors.length - units[b].colors.length);
  const assign = (k: number): boolean => {
    if (k === pips.length) return true;
    for (const i of order) {
      if (used[i]) continue;
      if (!pips[k].some((c) => units[i].colors.includes(c))) continue;
      used[i] = true;
      if (assign(k + 1)) return true;
      used[i] = false;
    }
    return false;
  };
  if (!assign(0)) return null;
  const free = order.filter((i) => !used[i]);
  if (free.length < need) return null;
  for (let i = 0; i < need; i++) used[free[i]] = true;
  return units.map((_, i) => i).filter((i) => used[i]);
}

/** Most mana these sources can make in total, and per colour (exact, via the solver). */
export function manaSummary(sources: ManaSource[]): { total: number; colors: Record<string, number> } {
  const empty = (): Cost => ({ generic: 0, pips: [], x: 0, phyrexian: 0 });
  let total = 0;
  while (total < 60 && pay({ ...empty(), generic: total + 1 }, sources)) total++;
  const colors: Record<string, number> = {};
  for (const col of [...COLORS, 'C' as Color]) {
    let k = 0;
    while (k < total && pay({ ...empty(), pips: Array.from({ length: k + 1 }, () => [col]) }, sources)) k++;
    if (k) colors[col] = k;
  }
  return { total, colors };
}

export function colorsOfCost(cost: Cost): Set<Color> {
  const s = new Set<Color>();
  for (const p of cost.pips) if (p.length === 1 && p[0] !== 'C') s.add(p[0]);
  return s;
}

export function manaSymbols(cost: string): string[] {
  return [...(cost || '').matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
}
