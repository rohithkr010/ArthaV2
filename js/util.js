// Small DOM and formatting helpers. No innerHTML with data anywhere: text is always set as text (XSS-safe).
export function h(tag, attrs, ...kids) {
  const svg = tag.startsWith('svg:');
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag.slice(4)) : document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') {
      // event.currentTarget becomes null once dispatch has finished, so an async handler that does `await ...; e.currentTarget.disabled = false` in its catch block
      // used to throw and leave its button disabled forever after a failed save. Pin it to this element for the lifetime of the event object.
      el.addEventListener(k.slice(2).toLowerCase(), function (e) { try { Object.defineProperty(e, 'currentTarget', { value: el, configurable: true }); } catch { /* read-only event */ } return v.call(this, e); });
    }
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export const $ = (sel, root = document) => root.querySelector(sel);
export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

// ---- money: integer paise only, never floats ----
export function fmt(paise, { sign = false, symbol = true } = {}) {
  const neg = paise < 0, abs = Math.abs(Math.trunc(paise));
  const r = String(Math.trunc(abs / 100)), f = String(abs % 100).padStart(2, '0');
  let g = r;
  if (r.length > 3) { let rest = r.slice(0, -3); const parts = []; while (rest.length > 2) { parts.unshift(rest.slice(-2)); rest = rest.slice(0, -2); } if (rest) parts.unshift(rest); g = parts.join(',') + ',' + r.slice(-3); }
  return (neg ? '-' : sign ? '+' : '') + (symbol ? '₹' : '') + g + '.' + f;
}
export const fmt0 = (p) => fmt(p).replace(/\.00$/, '');
/** Parses "1,234.50" into integer paise or null. */
export function toPaise(s) {
  const t = String(s ?? '').replace(/[₹,\s]/g, '');
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
}
export const rupeesStr = (p) => (p / 100).toFixed(2);

// ---- dates (strings yyyy-MM-dd; no timezone surprises) ----
export const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
export const monthOf = (s) => s.slice(0, 7);
export const addMonths = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
export const monthStart = (m) => m + '-01';
export const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return ymd(new Date(y, mo, 0)); };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (m) => { const [y, mo] = m.split('-').map(Number); return `${MON[mo - 1]} ${y}`; };
export const fdate = (s) => { if (!s) return ''; const [y, m, d] = s.split('-').map(Number); return `${pad(d)}/${MON[m - 1]}/${y}`; };
export const fdateShort = (s) => { if (!s) return ''; const [, m, d] = s.split('-').map(Number); return `${pad(d)}/${MON[m - 1]}`; };
export const weekday = (s) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][parseYmd(s).getDay()];
export const weekStartOf = (s) => { const d = parseYmd(s); d.setDate(d.getDate() - d.getDay()); return ymd(d); };   // Sunday (same rule as core/dates.js)
export const weekEndOf = (s) => addDays(weekStartOf(s), 6);
export const cap = (s) => s ? s[0].toUpperCase() + s.slice(1) : s;
export const uuid = () => crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2);

export function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);

// DOM insertion helpers stringify null/false ("null", "false" would show on screen), so make them skip empty values.
for (const m of ['replaceChildren', 'append', 'prepend']) {
  const native = Element.prototype[m];
  Element.prototype[m] = function (...nodes) { return native.apply(this, nodes.flat().filter((n) => n != null && n !== false)); };
}

/** 12-hour display of "HH:mm". */
export const ftime = (t) => { if (!t) return ''; const [hh, mm] = t.split(':').map(Number); return `${hh % 12 || 12}:${pad(mm)} ${hh < 12 ? 'AM' : 'PM'}`; };

/**
 * A date field that always DISPLAYS dd/MMM/yyyy (e.g. 22/Jul/2026) whatever the device's language settings are, while still opening the
 * device's native date picker. Behaves like an <input>: .value (yyyy-MM-dd or ''), 'change' events, min / max.
 * { clearable: true } adds a clear (x) button for optional dates.
 */
export function dateInput({ value = '', clearable = false, style, ...attrs } = {}) {
  const input = h('input', { type: 'date', value, ...attrs });
  const text = h('span', { class: 'date-text' });
  const sync = () => { text.textContent = input.value ? fdate(input.value) : 'Select date'; text.classList.toggle('placeholder', !input.value); clear?.classList.toggle('hidden', !input.value); };
  const clear = clearable ? h('button', { type: 'button', class: 'date-clear', 'aria-label': 'Clear date', onclick: (e) => { e.stopPropagation(); input.value = ''; sync(); input.dispatchEvent(new Event('change', { bubbles: true })); } }, '✕') : null;
  const wrap = h('div', { class: 'date-field', style }, text, clear, h('span', { class: 'date-ico', 'aria-hidden': 'true' }, '\u{1F4C5}'), input);
  input.addEventListener('input', sync); input.addEventListener('change', sync);
  input.addEventListener('click', () => { try { input.showPicker?.(); } catch { /* the picker opens on its own where unsupported */ } });
  Object.defineProperty(wrap, 'value', { get: () => input.value, set: (v) => { input.value = v || ''; sync(); } });
  Object.defineProperty(wrap, 'id', { get: () => input.id, set: (v) => { input.id = v; } });
  wrap.focus = (o) => input.focus(o);
  sync();
  return wrap;
}

/** An ISO timestamp (UTC) shown in India time as dd/MMM/yyyy h:mm AM/PM. */
export function fdatetime(iso) {
  if (!iso) return '';
  const t = new Date(Date.parse(iso) + 330 * 60000); if (Number.isNaN(t.getTime())) return '';
  const day = `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  return `${fdate(day)} ${ftime(pad(t.getUTCHours()) + ':' + pad(t.getUTCMinutes()))}`;
}