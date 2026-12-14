import { h, clear } from './util.js';
import { pushOverlay } from './nav.js';

const toastHost = () => document.getElementById('toasts');
export function toast(msg, type = '') {
  const t = h('div', { class: 'toast ' + type, role: 'status' }, msg);
  toastHost().append(t); setTimeout(() => t.remove(), type === 'err' ? 5200 : 2800);
}
/** A right-pointing chevron (inline SVG; takes the surrounding text colour so it works in light and dark themes). */
export function chevronRight() {
  return h('svg:svg', { viewBox: '0 0 24 24', width: 22, height: 22, 'aria-hidden': 'true', focusable: 'false', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, h('svg:path', { d: 'M9 5l7 7-7 7' }));
}
export function errText(e) { return e?.message || 'Something went wrong.'; }
export function fail(e) { if (!e?.handled) toast(errText(e), 'err'); }

export const spinner = () => h('div', { class: 'spinner', role: 'progressbar', 'aria-label': 'Loading' });
export const skeletons = (n = 3) => h('div', { class: 'stack' }, Array.from({ length: n }, () => h('div', { class: 'skeleton' })));
export const empty = (icon, title, text, action) =>
  h('div', { class: 'empty' }, h('span', { class: 'ico' }, icon), h('div', { style: { fontWeight: 700, color: 'var(--text)' } }, title), text && h('div', { class: 'small' }, text), action && h('div', { style: { marginTop: '12px' } }, action));
export const chip = (text, kind = '') => h('span', { class: 'chip ' + kind }, text);

/** Bottom sheet / modal. build(close) returns the body node. */
export function sheet(title, build, { wide = false, cls = '' } = {}) {
  const prevFocus = document.activeElement;
  const overlay = h('div', { class: ('overlay ' + cls).trim(), role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  // dispose() only removes the dialog (used when Back, navigation or lock closes it); close() also gives its history entry back (see nav.js)
  const dispose = () => { overlay.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); };
  let release = () => {};
  const close = () => { release(); dispose(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { if ([...document.querySelectorAll('.overlay')].pop() === overlay) close(); return; }
    // keep keyboard focus inside the topmost dialog
    if (e.key === 'Tab' && [...document.querySelectorAll('.overlay')].pop() === overlay) {
      const f = [...overlay.querySelectorAll('button, [href], input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled && el.offsetParent !== null);
      if (!f.length) { e.preventDefault(); return; }
      const first = f[0], last = f[f.length - 1], at = document.activeElement;
      if (!overlay.contains(at)) { e.preventDefault(); first.focus(); } else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    }
  };
  const body = h('div', { class: 'stack sheet-body' });
  const box = h('div', { class: 'sheet', role: 'document', style: wide ? { maxWidth: '760px' } : null },
    h('div', { class: 'grab' }),
    h('header', null, h('h2', null, title), h('button', { class: 'btn ghost sm', 'aria-label': 'Close', onclick: close }, '✕')), body);
  overlay.append(box);
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  window.dispatchEvent(new Event('artha-modal-open'));   // floating chart labels, if any, are dismissed before the dialog appears
  document.body.append(overlay); release = pushOverlay(dispose);
  body.append(build(close, body));
  box.setAttribute('tabindex', '-1');   // a dialog without a field still receives focus, so keyboard and screen-reader users land inside it
  setTimeout(() => (overlay.querySelector('input:not([type=hidden]),select,textarea,button.primary') || box).focus?.({ preventScroll: true }), 50);
  return { close, body };
}

export function confirmDialog(message, { title = 'Please confirm', okLabel = 'Confirm', danger = false, detail } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const s = sheet(title, (close) => h('div', { class: 'stack' },
      h('div', null, message), detail && h('div', { class: 'small muted' }, detail),
      h('div', { class: 'row' },
        h('button', { class: 'btn grow', onclick: () => { done = true; close(); resolve(false); } }, 'Cancel'),
        h('button', { class: 'btn grow ' + (danger ? 'danger' : 'primary'), onclick: () => { done = true; close(); resolve(true); } }, okLabel))));
    const ov = document.querySelector('.overlay:last-of-type');
    new MutationObserver((_, o) => { if (!document.body.contains(ov) && !done) { done = true; o.disconnect(); resolve(false); } }).observe(document.body, { childList: true });
  });
}

export function field(label, input, { hint, id } = {}) {
  const fid = id || 'f' + Math.random().toString(36).slice(2, 8);
  input.id = input.id || fid;
  const err = h('div', { class: 'err', role: 'alert' });
  const f = h('div', { class: 'field' }, h('label', { for: input.id }, label), input, hint && h('div', { class: 'small muted' }, hint), err);
  f.setError = (m) => { err.textContent = m || ''; };
  return f;
}
export function options(select, items, { placeholder, value } = {}) {
  clear(select);
  if (placeholder !== undefined) select.append(h('option', { value: '' }, placeholder));
  for (const it of items) select.append(h('option', { value: String(it.value), selected: value != null && String(it.value) === String(value) }, it.label));
  if (value != null) select.value = String(value);
  return select;
}
/** Runs an async action on a button with a busy state; shows errors as toasts. */
export async function busy(btn, fn) {
  const label = btn.textContent; btn.disabled = true; btn.textContent = 'Please wait…';
  try { return await fn(); } catch (e) { fail(e); return undefined; } finally { btn.disabled = false; btn.textContent = label; }
}
export const segmented = (items, current, onChange) => {
  const el = h('div', { class: 'seg', role: 'tablist' });
  const draw = (cur) => { clear(el); for (const it of items) el.append(h('button', { role: 'tab', 'aria-selected': it.value === cur, class: it.value === cur ? 'on' : '', onclick: () => { draw(it.value); onChange(it.value); } }, it.label)); };
  draw(current); return el;
};
