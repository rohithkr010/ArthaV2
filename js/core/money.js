// Money is always integer paise (1 INR = 100 paise); floating point is never used for balances.
/** Parses "1234.5" or "₹1,234.50" into paise. Returns null when invalid or more than 2 decimals. */
export function tryParseRupees(s) {
  if (s == null) return null;
  s = String(s).replace(/₹/g, '').replace(/,/g, '').trim();
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  const neg = s.startsWith('-'); s = s.replace(/^[+-]/, '');
  const [i, f = ''] = s.split('.');
  if (f.length > 2 && /[1-9]/.test(f.slice(2))) return null;
  const p = Number(i || '0') * 100 + Number((f + '00').slice(0, 2));
  return neg ? -p : p;
}
/** Indian digit grouping: ₹1,23,456.78 or -₹500.00. */
export function format(paise, withSymbol = true) {
  const neg = paise < 0, abs = Math.abs(paise);
  const rupees = String(Math.floor(abs / 100)), frac = String(abs % 100).padStart(2, '0');
  let grouped = rupees;
  if (rupees.length > 3) {
    let rest = rupees.slice(0, -3); const parts = [];
    while (rest.length > 2) { parts.unshift(rest.slice(-2)); rest = rest.slice(0, -2); }
    if (rest.length) parts.unshift(rest);
    grouped = parts.join(',') + ',' + rupees.slice(-3);
  }
  return (neg ? '-' : '') + (withSymbol ? '₹' : '') + grouped + '.' + frac;
}
export const sum = (arr, f = (x) => x) => arr.reduce((a, x) => a + f(x), 0);
