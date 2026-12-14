// The notification bell (top right): ONE list of everything that needs attention, with a count, and each item opens the place where it is dealt with.
//   card bill   -> the Record card payment form for that statement      bill / EMI / insurance -> a new expense prefilled from the last one
//   to-do task  -> that task, ready to edit or complete                  recurring item          -> its Record form (change anything, then save)
//   backup      -> Back up now
// The list comes from GET /notifications (the same rules as the dashboard reminder cards); this file only shows it and routes the taps.
import { h, fmt, fdate, ftime, cap, debounce } from '../util.js';
import { get } from '../api.js';
import { state } from '../state.js';
import { toast, fail } from '../ui.js';
import { backupDue, backupSkippedToday, backupNow, skipBackupToday } from '../backup.js';
import { openPaymentForm, openTxnForm } from '../forms.js';
import { openTodoForm } from './todos.js';
import { modifyAndRecord } from './recurring.js';
import * as DC from '../core/dates.js';
import { pushOverlay } from '../nav.js';

const ICON = { card: '💳', bill: '🧾', todo: '✅', recurring: '🔁', backup: '💾' };
const KIND = { card: 'Credit card payment', bill: 'Bill', todo: 'Task', recurring: 'Recurring', backup: 'Backup' };
const ago = (r) => { const n = Math.abs(r.daysLeft ?? 0); return r.level === 'overdue' ? (n === 0 ? 'Overdue today' : `Overdue by ${n} day${n === 1 ? '' : 's'}`) : n === 0 ? 'Due today' : r.daysLeft === 1 ? 'Due tomorrow' : `Due in ${n} days`; };

/** { button, refresh, close }. `onChanged` re-renders the page behind after an action saved something. */
export function createBell({ onChanged } = {}) {
  let items = [], panel = null, release = () => {};
  const badge = h('span', { class: 'bell-badge hidden', 'aria-hidden': 'true' });
  const button = h('button', { class: 'btn ghost sm bell', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => (panel ? close() : openPanel()) }, h('span', { class: 'bell-ico', 'aria-hidden': 'true' }, '🔔'), badge);

  const paint = () => {
    const n = items.length, text = n === 0 ? 'Notifications: no reminders' : `Notifications: ${n} reminder${n === 1 ? '' : 's'}`;
    badge.textContent = n > 99 ? '99+' : String(n); badge.classList.toggle('hidden', n === 0); button.classList.toggle('has-overdue', items.some((x) => x.level === 'overdue'));
    button.setAttribute('aria-label', text); button.title = text; if (panel) drawPanel();
  };
  async function refresh() {
    let list; try { list = await get('/notifications'); } catch { return; }
    // the backup reminder lives on the device (when this browser last saved a backup), not in the data
    if (backupDue() && !backupSkippedToday()) list = [...list, { kind: 'backup', uid: 'backup', title: 'Back up today’s data', sub: 'Your data lives only on this device', level: 'soon', date: state.today, daysLeft: 0, amountPaise: null }];
    items = list; paint();
  }
  const changed = async () => { await onChanged?.(); await refresh(); };

  async function act(it) {
    close();
    try {
      if (it.kind === 'card') { const r = await get('/statements/' + encodeURIComponent(it.key)); openPaymentForm(r.statement, changed); }
      else if (it.kind === 'bill') {
        const res = await get('/transactions/' + (it.txnId ?? it.id)), t = res.transaction;
        openTxnForm({ type: 'expense', onSaved: changed, defaults: { amount: (t.amountPaise / 100).toFixed(2), categoryId: t.categoryId, subCategoryId: t.subCategoryId, paymentMethodId: t.paymentMethodId, fundingSourceId: t.fundingSourceId, description: t.description, billDueDate: DC.addMonths(t.billDueDate, 1) } });
      } else if (it.kind === 'todo') {
        const found = (await get(`/todos?from=${it.date}&to=${it.date}`)).find((x) => x.id === (it.taskId ?? it.id)); if (!found) return toast('That task no longer exists.', 'err');
        openTodoForm({ todo: found, onSaved: changed });
      } else if (it.kind === 'recurring') modifyAndRecord(it.recurring, changed);
      else if (it.kind === 'backup') { await backupNow(); toast('Backup saved', 'ok'); await changed(); }
    } catch (e) { fail(e); }
  }

  const row = (it) => h('button', { type: 'button', class: 'item lvl-' + it.level, onclick: () => act(it) },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, ICON[it.kind] || '🔔'),
    h('div', { class: 'grow', style: { minWidth: 0 } }, h('div', { class: 't' }, it.title),
      h('div', { class: 's' }, [KIND[it.kind], it.kind === 'bill' ? it.sub : it.kind === 'recurring' ? cap(it.recurring?.type || '') : '', it.kind === 'backup' ? '' : fdate(it.date) + (it.time ? ' · ' + ftime(it.time) : '')].filter(Boolean).join(' · ')),
      h('div', { style: { marginTop: '4px' } }, it.kind === 'backup' ? h('span', { class: 'chip due' }, 'Not backed up today') : h('span', { class: 'chip ' + (it.level === 'overdue' ? 'overdue' : 'due') }, ago(it)))),
    it.amountPaise != null ? h('div', { class: 'right' }, h('div', { class: 'amt t' }, fmt(it.amountPaise))) : null);

  function drawPanel() {
    const od = items.filter((x) => x.level === 'overdue'), soon = items.filter((x) => x.level !== 'overdue');
    const section = (title, list) => list.length ? [h('div', { class: 'bell-sec' }, `${title} (${list.length})`), h('div', { class: 'list' }, ...list.map(row))] : [];
    panel.replaceChildren(
      h('div', { class: 'bell-head' }, h('b', null, items.length ? `Reminders (${items.length})` : 'Notifications'), h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'Close notifications', onclick: close }, '✕')),
      h('div', { class: 'bell-body' }, ...(items.length ? [...section('Overdue', od), ...section('Coming up', soon)] : [h('div', { class: 'empty' }, h('span', { class: 'ico' }, '✨'), h('div', null, 'You’re all caught up.'), h('div', { class: 'small muted' }, 'Card bills, due dates, tasks and recurring items appear here when they need you.'))]),
        items.some((x) => x.kind === 'backup') ? h('div', { class: 'row', style: { justifyContent: 'flex-end', paddingTop: '6px' } }, h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { skipBackupToday(); refresh(); } }, 'Dismiss backup reminder for today')) : null));
  }
  const onOutside = (e) => { if (panel && !panel.contains(e.target) && !button.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape' && panel && !document.querySelector('.overlay')) { close(); button.focus(); } };
  function openPanel() {
    panel = h('div', { class: 'bell-panel', role: 'dialog', 'aria-label': 'Notifications' }); document.body.append(panel); button.setAttribute('aria-expanded', 'true'); drawPanel(); refresh();
    document.addEventListener('pointerdown', onOutside, true); document.addEventListener('keydown', onKey); release = pushOverlay(hide);   // Back closes the panel first
    setTimeout(() => (panel?.querySelector('.item') || panel?.querySelector('button'))?.focus?.({ preventScroll: true }), 30);
  }
  function hide() { if (!panel) return; panel.remove(); panel = null; button.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', onOutside, true); document.removeEventListener('keydown', onKey); }
  function close() { release(); release = () => {}; hide(); }

  // keep the count current: after any change to the data, when the app comes back to the front, and as the clock passes due times
  const soon = debounce(refresh, 350);
  addEventListener('artha-data-changed', soon); document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); }); setInterval(() => { if (!document.hidden) refresh(); }, 60000);
  addEventListener('hashchange', close);
  return { button, refresh, close, items: () => items };
}
