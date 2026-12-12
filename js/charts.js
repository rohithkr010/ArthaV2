// Dependency-free interactive SVG charts (hover tooltips, click handlers, keyboard focus).
import { h, fmt, fmt0 } from './util.js';

export const PALETTE = ['#4f46e5', '#f97316', '#16a34a', '#ec4899', '#0ea5e9', '#eab308', '#a855f7', '#14b8a6', '#ef4444', '#64748b', '#84cc16', '#f43f5e'];
let tip;
function tooltip(e, text) {
  if (!tip) { tip = h('div', { style: { position: 'fixed', zIndex: 400, pointerEvents: 'none', background: '#0f172a', color: '#fff', padding: '6px 10px', borderRadius: '9px', fontSize: '12.5px', maxWidth: '240px', display: 'none' } }); document.body.append(tip); }
  if (text === null) { tip.style.display = 'none'; return; }
  tip.textContent = text; tip.style.display = 'block';
  const x = Math.min(e.clientX + 12, innerWidth - 250); tip.style.left = Math.max(6, x) + 'px'; tip.style.top = (e.clientY + 14) + 'px';
}
const hover = (el, text) => { el.addEventListener('pointermove', (e) => tooltip(e, text)); el.addEventListener('pointerleave', () => tooltip(null)); el.addEventListener('focus', () => { const r = el.getBoundingClientRect(); tooltip({ clientX: r.left, clientY: r.top }, text); }); el.addEventListener('blur', () => tooltip(null)); };
const S = (tag, a) => h('svg:' + tag, a);
const f2 = (n) => Math.round(n * 100) / 100;

/** items: [{label, value(paise), color, onClick}] */
export function donut(items, { size = 180, center = '' } = {}) {
  const data = items.filter((i) => i.value > 0), total = data.reduce((s, i) => s + i.value, 0);
  const svg = S('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, role: 'img', 'aria-label': 'Donut chart' });
  const c = size / 2, ro = size / 2 - 4, ri = ro * 0.62;
  if (!total) svg.append(S('circle', { cx: c, cy: c, r: (ro + ri) / 2, fill: 'none', stroke: 'var(--surface2)', 'stroke-width': ro - ri }));
  let a0 = -Math.PI / 2;
  for (const it of data) {
    const frac = it.value / total, tipText = `${it.label}: ${fmt0(it.value)} (${(frac * 100).toFixed(1)}%)`;
    let el;
    if (frac > 0.9999) el = S('circle', { cx: c, cy: c, r: (ro + ri) / 2, fill: 'none', stroke: it.color, 'stroke-width': ro - ri });
    else {
      const a1 = a0 + frac * 2 * Math.PI, big = frac > 0.5 ? 1 : 0, P = (r, a) => `${f2(c + r * Math.cos(a))} ${f2(c + r * Math.sin(a))}`;
      el = S('path', { d: `M ${P(ro, a0)} A ${ro} ${ro} 0 ${big} 1 ${P(ro, a1)} L ${P(ri, a1)} A ${ri} ${ri} 0 ${big} 0 ${P(ri, a0)} Z`, fill: it.color }); a0 = a1;
    }
    el.setAttribute('tabindex', '0'); el.setAttribute('role', 'button'); el.setAttribute('aria-label', tipText); el.style.cursor = it.onClick ? 'pointer' : 'default';
    el.addEventListener('mouseenter', () => { el.style.opacity = '.8'; }); el.addEventListener('mouseleave', () => { el.style.opacity = '1'; });
    hover(el, tipText);
    if (it.onClick) { el.addEventListener('click', it.onClick); el.addEventListener('keydown', (e) => { if (e.key === 'Enter') it.onClick(); }); }
    svg.append(el);
  }
  if (center) { svg.append(S('text', { x: c, y: c - 2, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--muted)' }, ...[])); svg.lastChild.textContent = center.label || ''; const t2 = S('text', { x: c, y: c + 16, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 700, fill: 'var(--text)' }); t2.textContent = center.value || ''; svg.append(t2); }
  return svg;
}

export function legend(items, { onClick } = {}) {
  const total = items.reduce((s, i) => s + Math.max(0, i.value), 0);
  return h('div', { class: 'legend' }, items.filter((i) => i.value > 0).map((i) =>
    h('div', { class: 'lg', onclick: () => (i.onClick || onClick)?.(i), tabindex: 0 }, h('i', { style: { background: i.color } }), h('span', { class: 'grow' }, i.label),
      h('span', { class: 'amt' }, fmt0(i.value)), h('span', { class: 'muted small', style: { width: '48px', textAlign: 'right' } }, total ? (i.value * 100 / total).toFixed(1) + '%' : ''))));
}

/** data: [{label, value, onClick}] */
export function bars(data, { height = 170, color = 'var(--primary)', yFmt = fmt0, labelEvery } = {}) {
  const W = Math.max(280, data.length * 26), H = height, pl = 4, pb = 22, pt = 8;
  const max = Math.max(1, ...data.map((d) => d.value)), slot = (W - pl) / Math.max(1, data.length), bw = Math.max(3, Math.min(34, slot * 0.66));
  const svg = S('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', preserveAspectRatio: 'xMidYMid meet', role: 'img', 'aria-label': 'Bar chart' });
  svg.style.minWidth = Math.min(W, 560) + 'px';
  svg.append(S('line', { x1: pl, x2: W, y1: H - pb, y2: H - pb, stroke: 'var(--border)' }));
  const every = labelEvery || Math.ceil(data.length / 12);
  data.forEach((d, i) => {
    const bh = d.value > 0 ? Math.max(2, (d.value / max) * (H - pb - pt)) : 0, x = pl + i * slot + (slot - bw) / 2;
    const r = S('rect', { x, y: H - pb - bh, width: bw, height: bh, rx: 3, fill: d.color || color, tabindex: 0, role: 'img', 'aria-label': `${d.label}: ${yFmt(d.value)}` });
    r.style.cursor = d.onClick ? 'pointer' : 'default'; hover(r, `${d.label}: ${fmt(d.value)}`);
    if (d.onClick) r.addEventListener('click', d.onClick);
    svg.append(r);
    if (i % every === 0) { const t = S('text', { x: x + bw / 2, y: H - 6, 'text-anchor': 'middle', 'font-size': 9.5, fill: 'var(--muted)' }); t.textContent = d.short || d.label.slice(0, 6); svg.append(t); }
  });
  return h('div', { class: 'scroll-x' }, svg);
}

/** series: [{label, color, points:[{label, value}]}] — values may be negative (balance lines). */
export function line(series, { height = 190, area = true } = {}) {
  const W = 560, H = height, pl = 6, pr = 6, pb = 22, pt = 12;
  const all = series.flatMap((s) => s.points.map((p) => p.value)); if (!all.length) return h('div', { class: 'muted small' }, 'No data');
  const lo = Math.min(0, ...all), hi = Math.max(1, ...all), n = Math.max(2, series[0].points.length);
  const X = (i) => pl + (i / (n - 1)) * (W - pl - pr), Y = (v) => pt + (1 - (v - lo) / (hi - lo)) * (H - pt - pb);
  const svg = S('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Line chart' });
  svg.append(S('line', { x1: pl, x2: W - pr, y1: Y(0), y2: Y(0), stroke: 'var(--border)', 'stroke-dasharray': '3 3' }));
  for (const s of series) {
    const pts = s.points.map((p, i) => `${f2(X(i))},${f2(Y(p.value))}`);
    if (area && series.length === 1 && s.points.length > 1) svg.append(S('polygon', { points: `${f2(X(0))},${f2(Y(0))} ${pts.join(' ')} ${f2(X(s.points.length - 1))},${f2(Y(0))}`, fill: s.color, opacity: 0.12 }));
    svg.append(S('polyline', { points: pts.join(' '), fill: 'none', stroke: s.color, 'stroke-width': 2.4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    s.points.forEach((p, i) => { const c = S('circle', { cx: X(i), cy: Y(p.value), r: s.points.length > 40 ? 2.2 : 3.6, fill: s.color, tabindex: 0, role: 'img', 'aria-label': `${s.label} ${p.label}: ${fmt0(p.value)}` }); hover(c, `${s.label} · ${p.label}: ${fmt(p.value)}`); svg.append(c); });
  }
  const pts = series[0].points, every = Math.ceil(pts.length / 8);
  pts.forEach((p, i) => { if (i % every === 0) { const t = S('text', { x: X(i), y: H - 6, 'text-anchor': 'middle', 'font-size': 9.5, fill: 'var(--muted)' }); t.textContent = p.short || p.label.slice(0, 6); svg.append(t); } });
  return h('div', { class: 'scroll-x' }, svg);
}

/** Progress bar with warning thresholds. */
export function progress(used, total, warnPercent = 80) {
  const pct = total > 0 ? (used * 100) / total : 0;
  const level = used > total ? 'over' : pct >= warnPercent ? 'warn' : 'ok';
  return h('div', { class: 'bar ' + level, role: 'progressbar', 'aria-valuenow': Math.round(pct), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: { width: Math.min(100, pct) + '%' } }));
}
