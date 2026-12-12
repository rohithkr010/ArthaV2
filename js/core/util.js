// Tiny LINQ-like helpers used by the engine.
export const sumBy = (arr, f) => arr.reduce((a, x) => a + f(x), 0);
const cmp = (a, b) => (typeof a === 'string' && typeof b === 'string') ? a.localeCompare(b, 'en') : (a < b ? -1 : a > b ? 1 : 0);
/** sortBy(arr, [keyFn, 'desc'?], ...) — stable multi-key sort. */
export function sortBy(arr, ...keys) {
  const ks = keys.map((k) => Array.isArray(k) ? { f: k[0], dir: k[1] === 'desc' ? -1 : 1 } : { f: k, dir: 1 });
  return arr.map((x, i) => [x, i]).sort((a, b) => { for (const k of ks) { const c = cmp(k.f(a[0]), k.f(b[0])) * k.dir; if (c) return c; } return a[1] - b[1]; }).map((p) => p[0]);
}
/** groupBy keeping first-occurrence order of keys (like LINQ). Keys may be strings or numbers. */
export function groupBy(arr, f) { const m = new Map(); for (const x of arr) { const k = f(x); (m.get(k) ?? m.set(k, []).get(k)).push(x); } return m; }
export const round1 = (x) => Math.round(x * 10) / 10;
