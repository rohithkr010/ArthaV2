// Transaction audit history: creation, modification and deletion with the original and updated values. Read-only; never feeds a calculation.
import { h, fmt, fdate, fdatetime, debounce } from '../util.js';
import { get } from '../api.js';
import { sheet, empty, skeletons, fail, chip } from '../ui.js';

const LABEL = { create: 'Created', update: 'Modified', delete: 'Deleted', reconcile: 'Funding source assigned' }, KIND = { create: 'ok', update: 'due', delete: 'overdue', reconcile: 'billed' };

function entry(e, showTxn) {
  return h('div', { class: 'card flat stack sm' },
    h('div', { class: 'row between' }, h('div', { class: 'row' }, chip(LABEL[e.action] || e.action, KIND[e.action] || ''), showTxn ? h('span', { class: 'small muted' }, `#${e.txnId}${e.exists ? '' : ' (deleted)'}`) : null), h('span', { class: 'small muted' }, fdatetime(e.at))),
    e.summary ? h('div', { class: 'small' }, `${e.summary.type} \u00B7 ${fdate(e.summary.date)} \u00B7 ${fmt(e.summary.amountPaise)}${e.summary.description ? ' \u00B7 ' + e.summary.description : ''}${e.summary.category ? ' \u00B7 ' + e.summary.category : ''}`) : null,
    ...e.changes.map((c) => h('div', { class: 'small' }, h('b', null, c.field + ': '), h('span', { class: 'muted', style: { textDecoration: 'line-through' } }, c.from), ' \u2192 ', h('span', null, c.to))),
    e.note ? h('div', { class: 'small muted' }, e.note) : null);
}

/** History of one transaction (also works after it was deleted). */
export async function openHistory(txnId) {
  let rows; try { rows = await get(`/transactions/${txnId}/history`); } catch (e) { return fail(e); }
  sheet(`History \u00B7 transaction #${txnId}`, () => h('div', { class: 'stack' },
    rows.length ? rows.map((e) => entry(e, false)) : [empty('\uD83D\uDDC2\uFE0F', 'No history recorded', 'This transaction was created before change tracking existed. Future changes will be recorded.')],
    h('div', { class: 'small muted' }, 'History is for your reference only. It never changes balances, reports or credit card statements.')), { wide: true });
}

/** Recent changes across all transactions, including deleted ones. */
export function openAuditLog() {
  sheet('Audit history', (close, body) => {
    const list = h('div', { class: 'stack' }), q = h('input', { type: 'search', placeholder: 'Search description, category, #id\u2026', 'aria-label': 'Search audit history' });
    const load = async () => { list.replaceChildren(skeletons(2)); try { const rows = await get('/audit?limit=150&q=' + encodeURIComponent(q.value.trim())); list.replaceChildren(...(rows.length ? rows.map((e) => entry(e, true)) : [empty('\uD83D\uDDC2\uFE0F', 'Nothing recorded yet')])); } catch (e) { fail(e); } };
    q.addEventListener('input', debounce(load, 250)); load();
    return h('div', { class: 'stack' }, q, list);
  }, { wide: true });
}