// Individual bank / cash account balances for a month (by ACTUAL funding source) and the reconciliation of historical UPI payments.
// The cards, dialogs and reconciliation live in accountpanel.js (shared with the dashboard); this page only lays them out.
import { h, fmt, fdate, monthName } from '../util.js';
import { get, qs } from '../api.js';
import { state } from '../state.js';
import { empty, skeletons, fail } from '../ui.js';
import { monthPicker } from './dashboard.js';
import { accountCard, openOpeningForm, openReconcile, openingReviewCard, openUnassignedDetails, openAccountForm } from './accountpanel.js';

export { openReconcile };

export async function render(root) {
  const body = h('div', { class: 'stack lg' });
  const load = async () => {
    body.replaceChildren(skeletons(3));
    try { const [acc, un] = await Promise.all([get('/accounts' + qs({ month: state.month })), get('/funding/unresolved')]); draw(acc, un.length); } catch (e) { fail(e); }
  };
  function draw(a, unresolved) {
    const review = state.meta.opening?.review;
    const rows = a.rows.map((r) => accountCard(r, { onSetOpening: (row) => openOpeningForm(row, load) }));
    body.replaceChildren(...[
      review ? openingReviewCard(review, load) : null,
      h('div', { class: 'card flat stack sm' }, h('div', { class: 'row between' }, h('b', null, 'Total across all accounts'), h('b', { class: 'amt' }, fmt(a.totalPaise))),
        h('div', { class: 'small muted' }, `${monthName(state.month)}, as at ${fdate(a.asOf)}. This equals your Actual Cash Balance. Each account's Opening is carried forward from the previous month. Credit card purchases only reduce an account when the card bill is paid; UPI and Tap & Pay payments reduce the bank account that funds them.`)),
      unresolved ? h('div', { class: 'alert warn' }, h('div', null, `${unresolved} UPI / Tap & Pay payment${unresolved === 1 ? ' has' : 's have'} no funding source yet.`), h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => openReconcile(load) }, 'Reconcile now')) : null,
      rows.length ? h('div', { class: 'grid two' }, rows) : empty('🏦', 'No bank or cash accounts', 'Add a bank account in Master Settings › Payment methods.'),
      a.hasUnassigned ? h('div', { class: 'stack sm' }, h('h2', null, 'Unassigned'), accountCard(a.unassigned, { onOpenUnassigned: () => openUnassignedDetails({ month: state.month, onChanged: load }) }),
        h('div', { class: 'small muted' }, 'Only records that cannot be attributed to an account appear here: legacy opening funds not yet allocated, and historical payments with no funding source.')) : null,
    ].filter(Boolean));
  }
  root.append(h('div', { class: 'row between wrap' }, h('h1', null, 'Accounts'), monthPicker(load)), h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, h('button', { class: 'btn primary sm', onclick: () => openAccountForm({ onSaved: load }) }, '+ Add account')), body);
  await load();
}