// The detail dialog behind each dashboard summary card. It only DISPLAYS what GET /dashboard/details (core/dashdetail.js) returns for the selected
// month; that data comes from the same calculations as the cards, so no figure is computed here. If a section's rows ever failed to add up to its
// card total, a warning is shown rather than the difference being hidden.
import { h, fmt, fdate, fdateShort, monthName, cap } from '../util.js';
import { get, qs } from '../api.js';
import { state } from '../state.js';
import { sheet, chip, empty, fail } from '../ui.js';
import { progress } from '../charts.js';

/** card label (as shown on the dashboard) -> metric */
export const METRIC_OF = {
  'Opening Balance': 'opening', 'Total Income & Credits': 'income', 'Total Expenses': 'expenses', 'Total Refunds': 'refunds', 'Direct Expenses': 'direct', 'Monthly Budget': 'budget',
  'Remaining Budget': 'remaining', 'Actual Cash Balance': 'cash', 'Current Month Card Dues': 'currentDues', 'Next Month Card Dues': 'nextDues', 'Current Available Balance': 'available', 'Estimated Future Balance': 'future',
};
const TITLES = { opening: 'Opening Balance', income: 'Total Income & Credits', expenses: 'Total Expenses', refunds: 'Total Refunds', direct: 'Direct Expenses', budget: 'Monthly Budget', remaining: 'Remaining Budget',
  cash: 'Actual Cash Balance', currentDues: 'Current Month Card Dues', nextDues: 'Next Month Card Dues', available: 'Current Available Balance', future: 'Estimated Future Balance' };

const amt = (p, cls = '') => h('span', { class: 'amt ' + cls + (p < 0 ? ' neg' : '') }, fmt(p));
const item = (main, sub, right, chips) => h('div', { class: 'item dd-item' }, h('div', { class: 'grow' }, h('div', { class: 't dd-wrap' }, main), sub ? h('div', { class: 's dd-wrap' }, sub) : null, chips ? h('div', { class: 'row', style: { gap: '5px', marginTop: '3px' } }, ...chips) : null), right);
const total = (label, paise, strong = true) => h('div', { class: 'row between dd-total' }, h('b', null, label), h('b', { class: 'amt' + (paise < 0 ? ' neg' : '') }, fmt(paise)));
const note = (text) => h('div', { class: 'small muted' }, text);
const group = (title, right, children, open = false) => h('details', { class: 'dd-group', open }, h('summary', null, h('span', { class: 'dd-wrap' }, title), h('span', { class: 'amt' }, right)), h('div', { class: 'list' }, ...children));
const calc = (label, paise, kind = '') => h('div', { class: 'row between dd-calc ' + kind }, h('span', { class: 'dd-wrap' }, label), amt(paise));
const basisChip = (r) => chip(r.confirmed ? 'Confirmed' : 'Estimated', r.confirmed ? 'confirmed' : 'estimated');
const statusChip = (r) => chip(cap(r.status), r.status);

function mismatch(ok) { return ok ? null : h('div', { class: 'alert warn' }, 'These rows do not add up to the figure on the dashboard card. The card figure is the one the app uses; please report this.'); }

const VIEWS = {
  opening: (d) => { const o = d.opening; return [
    o.accounts.length || o.unassignedPaise ? h('div', { class: 'list' }, ...o.accounts.map((a) => item(a.name, a.type + (a.bank ? ' · ' + a.bank : ''), amt(a.openingPaise))),
      o.unassignedPaise ? item('Unassigned opening funds', 'Genuine funds not yet attributed to an account', amt(o.unassignedPaise)) : null) : empty('🏦', 'No bank or cash accounts yet', 'Add an account on the Accounts page.'),
    total('Total opening balance', o.totalPaise), note('Each account’s opening is the balance it started this month with (carried forward from the month before). Only opening balances are listed here.'), mismatch(o.matches)]; },

  income: (d) => { const i = d.income; if (!i.rows.length) return [empty('💰', 'No income or credits this month', 'Income you record appears here. Refunds and transfers are not income.'), total('Total income & credits', 0)];
    return [group('By income source', fmt(i.totalPaise), i.bySource.map((g) => item(g.source, `${g.count} entr${g.count === 1 ? 'y' : 'ies'}`, amt(g.totalPaise))), true),
      group(`Transactions (${i.rows.length})`, fmt(i.totalPaise), i.rows.map((r) => item(r.description || r.source || 'Income', `${fdate(r.date)} · ${r.source || 'Other'} · received in ${r.account}`, amt(r.amountPaise)))),
      total('Total income & credits', i.totalPaise), note('Refunds, opening balances and transfers between your own accounts are not counted as income.'), mismatch(i.matches)]; },

  expenses: (d) => { const e = d.expenses; if (!e.count) return [empty('🧾', 'No expenses this month', 'Expenses you record appear here.'), total('Total expenses', 0)];
    return [...e.categories.map((c) => group(`${c.name} · ${c.count}`, fmt(c.totalPaise), c.subs.map((s) => group(`${s.name} · ${s.count}`, fmt(s.totalPaise),
      s.rows.map((t) => item(t.description || s.name, `${fdate(t.date)} · ${t.paymentChannel}${t.fundingSource && t.fundingSource !== t.paymentChannel ? ' › ' + t.fundingSource : ''}${t.creditCard ? ' · ' + t.creditCard : ''}`, amt(t.amountPaise))))))),
      total(`Total expenses (${e.count})`, e.totalPaise), note('Includes direct expenses and credit card purchases. Credit card bill payments and transfers are not expenses. Refunds are shown separately.'), mismatch(e.matches)]; },

  refunds: (d) => { const r = d.refunds; if (!r.rows.length) return [empty('↩️', 'No refunds this month', 'Refunds linked to an expense appear here. They are not income.'), total('Total refunds', 0)];
    return [h('div', { class: 'list' }, ...r.rows.map((x) => item(x.originalDescription ? 'Refund: ' + x.originalDescription : 'Refund', `${fdate(x.date)} · ${x.category}${x.subCategory ? ' › ' + x.subCategory : ''} · original expense ${fdate(x.originalDate)} (#${x.originalId})`, amt(x.amountPaise), [h('span', { class: 'small muted' }, x.appliedTo)]))),
      total('Total refunds', r.totalPaise), note('Refunds reduce net expenses. They are not counted as income.'), mismatch(r.matches)]; },

  direct: (d) => { const x = d.direct; if (!x.rows.length) return [empty('💸', 'No direct expenses this month', 'Expenses paid from a bank account or cash appear here.'), total('Total direct expenses', 0)];
    return [h('div', { class: 'list' }, ...x.rows.map((t) => item(t.description || t.subCategory || t.category, `${fdate(t.date)} · ${t.category}${t.subCategory ? ' › ' + t.subCategory : ''} · paid from ${t.fundingSource || t.paymentChannel}`, amt(t.amountPaise)))),
      total('Total direct expenses', x.totalPaise), note(`Credit card purchases (${fmt(x.cardPaise)}) are not included: they reduce your cash only when the card bill is paid. UPI and Tap & Pay payments count by the account or card that actually funds them.`), mismatch(x.matches)]; },

  budget: (d, ctl) => { const b = d.budget; if (!b.configured) return [empty('🎯', 'No budget for this month', 'Set a monthly budget to see how much you have used.'), h('button', { class: 'btn primary block', onclick: () => ctl.go('#/budgets') }, 'Set up a budget')];
    const line = (l, indent) => h('div', { class: 'stack sm dd-line', style: indent ? { paddingLeft: '14px' } : null }, h('div', { class: 'row between' }, h('span', { class: 'dd-wrap' }, l.name + (l.parentName ? ` (${l.parentName})` : '')), h('span', { class: 'small' }, `${fmt(l.actualPaise)} of ${fmt(l.budgetPaise)} · ${l.percentUsed}%`)), progress(l.actualPaise, l.budgetPaise, state.meta.settings.warnPercent));
    return [b.overall ? h('div', { class: 'card flat stack sm' }, h('b', null, 'Overall monthly budget'), h('div', { class: 'row between' }, h('span', null, 'Budgeted'), amt(b.overall.budgetPaise)), line(b.overall, false), h('div', { class: 'row between small' }, h('span', null, 'Utilised'), h('span', null, `${fmt(b.overall.actualPaise)} (${b.overall.percentUsed}%)`))) : note('No overall budget is set; only category budgets are configured.'),
      b.categories.length ? group(`Category budgets (${b.categories.length})`, fmt(b.categories.reduce((s, l) => s + l.budgetPaise, 0)), b.categories.map((l) => line(l)), true) : null,
      b.subCategories.length ? group(`Sub-category budgets (${b.subCategories.length})`, fmt(b.subCategories.reduce((s, l) => s + l.budgetPaise, 0)), b.subCategories.map((l) => line(l))) : null,
      note('Category and sub-category budgets are ways of dividing the same spending; they are not added on top of the overall budget, and spending is never counted twice.'), mismatch(b.matches)]; },

  remaining: (d, ctl) => { const b = d.remaining; if (!b.configured) return [empty('🎯', 'No budget for this month', 'Set a monthly budget to see what is left.'), h('button', { class: 'btn primary block', onclick: () => ctl.go('#/budgets') }, 'Set up a budget')];
    const rows = [...(b.overall ? [b.overall] : []), ...b.categories, ...b.subCategories];
    return [b.overall ? total(b.remainingPaise < 0 ? 'Overall: exceeded by' : 'Overall remaining', Math.abs(b.remainingPaise)) : null,
      h('div', { class: 'list' }, ...rows.map((l) => item(l.name + (l.parentName ? ` (${l.parentName})` : ''), `Budget ${fmt(l.budgetPaise)} · spent ${fmt(l.actualPaise)}`,
        l.exceededPaise ? h('span', { class: 'amt neg' }, 'Over by ' + fmt(l.exceededPaise)) : amt(l.remainingPaise), [chip(l.level === 'over' ? 'Exceeded' : l.level === 'warn' ? 'Near limit' : 'On track', l.level)]))),
      note('Remaining = budget − spending for the month (refunds reduce spending).'), mismatch(b.matches)]; },

  cash: (d, ctl) => { const c = d.cash; return [
    c.accounts.length || c.hasUnassigned ? h('div', { class: 'list' }, ...c.accounts.map((a) => item(a.name, a.type + (a.bank ? ' · ' + a.bank : ''), amt(a.balancePaise))),
      c.hasUnassigned ? item('Unassigned', 'Genuine records not attributed to an account', amt(c.unassignedPaise)) : null) : empty('🏦', 'No bank or cash accounts yet', 'Add an account on the Accounts page.'),
    total('Total actual cash balance', c.totalPaise),
    group('How this is calculated', fmt(c.totalPaise), c.lines.map((l) => calc(l.label, l.paise, l.kind))), note('Unpaid credit card bills are not deducted here. They are reserved in Current Available Balance.'), mismatch(c.matches)]; },

  currentDues: (d) => { const c = d.currentDues; const row = (r) => item(r.cardName, `Statement ${fdate(r.statementDate)} · due ${fdate(r.dueDate)}`, h('div', { class: 'right' }, amt(r.outstandingPaise), h('div', { class: 's' }, `of ${fmt(r.amountPaise)} · paid ${fmt(r.paidPaise)}`)), [statusChip(r), basisChip(r)]);
    if (!c.rows.length && !c.overdue.length) return [empty('💳', 'No card payments due this month', 'Statements due this month appear here.'), total('Total remaining current-month dues', 0)];
    return [c.overdue.length ? group(`Overdue from earlier months (${c.overdue.length})`, fmt(c.overduePaise), c.overdue.map(row), true) : null,
      c.rows.length ? h('div', { class: 'list' }, ...c.rows.map(row)) : note('No statements fall due this month.'), total('Total remaining current-month dues', c.totalPaise),
      c.overdue.length ? note('Overdue amounts are shown above and are not part of this total; they are reserved separately in Current Available Balance. Next month’s obligations are not included.') : note('Next month’s obligations are not included.'), mismatch(c.matches)]; },

  nextDues: (d) => { const n = d.nextDues; if (!n.rows.length) return [empty('💳', 'No card payments due next month', 'Statements and unbilled purchases payable next month appear here.'), total('Total next-month obligations', 0)];
    return [h('div', { class: 'list' }, ...n.rows.map((r) => item(r.cardName, `Cycle ${fdateShort(r.cycleStart)} – ${fdate(r.cycleEnd)} · statement ${fdate(r.statementDate)} · due ${fdate(r.dueDate)}`,
      h('div', { class: 'right' }, amt(r.outstandingPaise), h('div', { class: 's' }, r.confirmed ? 'confirmed billed amount' : 'estimated unbilled amount')), [basisChip(r), statusChip(r)]))),
      h('div', { class: 'row between small' }, h('span', null, 'Confirmed (billed)'), amt(n.confirmedPaise)), h('div', { class: 'row between small' }, h('span', null, 'Estimated (not yet billed)'), amt(n.estimatedPaise)), total('Total next-month obligations', n.totalPaise),
      note('A purchase is counted once: either in a billed statement or in the estimate for the next one, never both.'), mismatch(n.matches)]; },

  available: (d) => { const a = d.available; return [calc('Actual cash balance', a.actualCashPaise, 'base'),
    ...(a.overdue.length ? [h('div', { class: 'small muted' }, 'Overdue obligations'), ...a.overdue.map((r) => calc(`− ${r.cardName} · was due ${fdate(r.dueDate)}`, -r.outstandingPaise, 'minus'))] : []),
    ...(a.current.length ? [h('div', { class: 'small muted' }, 'Due this month'), ...a.current.map((r) => calc(`− ${r.cardName} · due ${fdate(r.dueDate)}${r.confirmed ? '' : ' (estimated)'}`, -r.outstandingPaise, 'minus'))] : []),
    !a.overdue.length && !a.current.length ? note('No card obligations are reserved: nothing is overdue or still unpaid for this month.') : null,
    calc('Total reserved for card obligations', -a.reservedPaise, 'minus'), total('Current available balance', a.totalPaise), note('Obligations that are already paid are not deducted again.'), mismatch(a.matches)]; },

  future: (d) => { const f = d.future; return [calc('Current available balance', f.currentAvailablePaise, 'base'),
    ...(f.next.length ? [h('div', { class: 'small muted' }, 'Due next month'), ...f.next.map((r) => calc(`− ${r.cardName} · due ${fdate(r.dueDate)}${r.confirmed ? '' : ' (estimated)'}`, -r.outstandingPaise, 'minus'))] : [note('No card obligations fall due next month.')]),
    calc('Total reserved for next month', -f.reservedPaise, 'minus'), total('Estimated future balance', f.totalPaise), note('No future income and no unknown future spending is assumed.'), mismatch(f.matches)]; },
};

/** Opens the detail dialog for one summary card. `month` is the dashboard's selected month (YYYY-MM). */
export async function openSummaryDetail(metric, { month = state.month, go = (hash) => { location.hash = hash; } } = {}) {
  if (!VIEWS[metric]) return;
  let d; try { d = await get('/dashboard/details' + qs({ month })); } catch (e) { return fail(e); }
  const amountFor = { opening: d.opening.totalPaise, income: d.income.totalPaise, expenses: d.expenses.totalPaise, refunds: d.refunds.totalPaise, direct: d.direct.totalPaise, budget: d.budget.budgetedPaise, remaining: d.budget.remainingPaise,
    cash: d.cash.totalPaise, currentDues: d.currentDues.totalPaise, nextDues: d.nextDues.totalPaise, available: d.available.totalPaise, future: d.future.totalPaise }[metric];
  sheet(TITLES[metric], (close) => {
    const ctl = { go: (hash) => { close(); go(hash); } };
    return h('div', { class: 'stack' },
      h('div', { class: 'card flat dd-head' }, h('div', { class: 'small muted' }, monthName(month)), h('div', { class: 'dd-big amt' + (amountFor != null && amountFor < 0 ? ' neg' : '') }, amountFor == null ? 'Not set' : fmt(amountFor))),
      ...VIEWS[metric](d, ctl).filter(Boolean), h('div', { class: 'row' }, h('button', { class: 'btn grow', onclick: close }, 'Close')));
  }, { wide: true });
}
