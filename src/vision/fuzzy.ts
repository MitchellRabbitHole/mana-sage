/** Fuzzy name matching tuned for OCR errors (l/I/1, rn/m, O/0, dropped letters). */
export function normName(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/0/g, 'o')
    .replace(/[1|!]/g, 'l')
    .replace(/5/g, 's')
    .replace(/[^a-z ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

export function similarityStr(a: string, b: string): number {
  const x = normName(a), y = normName(b);
  if (!x || !y) return 0;
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length);
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

export interface NameIndex { names: string[]; norm: string[]; grams: Set<string>[] }

export function buildIndex(names: string[]): NameIndex {
  const norm = names.map((n) => normName(n.split(' // ')[0]));
  return { names, norm, grams: norm.map(bigrams) };
}

/**
 * Best name matches for an OCR string. Uses bigram Dice to shortlist, then
 * Levenshtein to rank. Also scores prefix matches so a truncated read
 * ("Smothering Tit") still finds "Smothering Tithe".
 */
export function bestMatches(query: string, idx: NameIndex, k = 5): { name: string; score: number }[] {
  const q = normName(query);
  if (q.length < 3) return [];
  const qg = bigrams(q);
  const shortlist: { i: number; d: number }[] = [];
  for (let i = 0; i < idx.norm.length; i++) {
    const n = idx.norm[i];
    if (n.length < q.length * 0.5 || n.length > q.length * 2.2) continue;
    let inter = 0;
    for (const g of qg) if (idx.grams[i].has(g)) inter++;
    const dice = (2 * inter) / (qg.size + idx.grams[i].size || 1);
    if (dice > 0.3) shortlist.push({ i, d: dice });
  }
  shortlist.sort((a, b) => b.d - a.d);
  const top = shortlist.slice(0, 60).map(({ i }) => {
    const n = idx.norm[i];
    const full = 1 - levenshtein(q, n) / Math.max(q.length, n.length);
    const pre = n.startsWith(q.slice(0, Math.max(4, Math.floor(q.length * 0.8))))
      ? 1 - levenshtein(q, n.slice(0, q.length)) / q.length - 0.08
      : 0;
    return { name: idx.names[i], score: Math.max(full, pre) };
  });
  top.sort((a, b) => b.score - a.score);
  return top.slice(0, k);
}
