// Calendar helpers. Dates are plain 'yyyy-MM-dd' strings (so they sort and compare correctly as text) and the app works in
// calendar months and Asia/Kolkata (UTC+05:30, no DST). Month keys are 'yyyy-MM'.
const pad = (n, l = 2) => String(n).padStart(l, '0');
export const iso = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
export const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return { y, m, d }; };
export const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** The requested day of the month, or the last valid day when the month is shorter (31 in February, 29 in a non-leap year). */
export const clamp = (y, m, d) => iso(y, m, Math.min(d, dim(y, m)));
export const dayNum = (s) => { const { y, m, d } = parse(s); const dt = new Date(0); dt.setUTCFullYear(y, m - 1, d); return Math.floor(dt.getTime() / 86400000); };
export const fromDayNum = (n) => { const dt = new Date(n * 86400000); return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()); };
export const addDays = (s, n) => fromDayNum(dayNum(s) + n);
export const addMonths = (s, n) => { const { y, m, d } = parse(s); const t = y * 12 + (m - 1) + n; return clamp(Math.floor(t / 12), (t % 12 + 12) % 12 + 1, d); };
export const firstOfMonth = (s) => s.slice(0, 8) + '01';
export const endOfMonth = (s) => { const { y, m } = parse(s); return iso(y, m, dim(y, m)); };
export const monthKey = (s) => s.slice(0, 7);
export const isMonth = (s) => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export const parseMonth = (k) => { if (!isMonth(k)) throw new Error('Invalid month: ' + k); return k + '-01'; };
export const isDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const { y, m, d } = parse(s); return m >= 1 && m <= 12 && d >= 1 && d <= dim(y, m);
};
export const dow = (s) => { const { y, m, d } = parse(s); const dt = new Date(0); dt.setUTCFullYear(y, m - 1, d); return dt.getUTCDay(); }; // 0 = Sunday
/** Weeks run Sunday through Saturday everywhere in the app (reports, weekly filters, charts, labels, exports). This is the only place that rule lives. */
export const weekStartOf = (s) => addDays(s, -dow(s));
export const weekEndOf = (s) => addDays(weekStartOf(s), 6);
export const todayIst = (nowMs = Date.now()) => fromDayNum(Math.floor((nowMs + 330 * 60000) / 86400000));
export const diffDays = (a, b) => dayNum(a) - dayNum(b);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Formats with a small subset of .NET tokens: dd, MMMM, MMM, yyyy. */
export function fmt(s, pattern = 'dd/MMM/yyyy') {
  if (!s) return '';
  const { y, m, d } = parse(s);
  return pattern.replace('yyyy', pad(y, 4)).replace('MMMM', MONTH[m - 1]).replace('MMM', MON[m - 1]).replace('dd', pad(d));
}
