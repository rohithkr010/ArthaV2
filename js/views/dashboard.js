import { h, fmt, fmt0, addMonths, monthName, fdate, fdateShort, monthStart, monthEnd, cap, sum, ftime } from '../util.js';
import { get, put, qs } from '../api.js';
import { state, cats } from '../state.js';
import { donut, legend, bars, progress, PALETTE } from '../charts.js';
import { skeletons, chip, empty, toast, fail, sheet, chevronRight } from '../ui.js';
import { openTxnForm, openRefundForm, pickStatementToPay, openTxnDetail } from '../forms.js';
import { openStatementDetail } from './cards.js';
import { openTodoForm } from './todos.js';
import * as DC from '../core/dates.js';
import { openNoteView, openNoteForm } from './notes.js';
import { openAccountDetails, openUnassignedDetails, openingReviewCard } from './accountpanel.js';
import { openSummaryDetail, METRIC_OF } from './summarydetails.js';
import { recordAsScheduled, modifyAndRecord, skipOccurrence } from './recurring.js';
import { loadMeta } from '../state.js';
import { put as putApi } from '../api.js';
import { backupDue, backupSkippedToday, skipBackupToday, backupNow, getFolder, folderSupported } from '../backup.js';

export function monthPicker(onChange) {
  const sel = h('select', { 'aria-label': 'Month', class: 'm' }), yr = h('select', { 'aria-label': 'Year', class: 'y' });
  const MN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  MN.forEach((m, i) => sel.append(h('option', { value: String(i + 1).padStart(2, '0') }, m)));
  const y0 = Number(state.today.slice(0, 4));
  for (let y = y0 - 6; y <= y0 + 3; y++) yr.append(h('option', { value: String(y) }, String(y)));
  const sync = () => { sel.value = state.month.slice(5); yr.value = state.month.slice(0, 4); };
  const set = (m) => { state.month = m; sync(); onChange(m); };
  sel.addEventListener('change', () => set(`${yr.value}-${sel.value}`)); yr.addEventListener('change', () => set(`${yr.value}-${sel.value}`));
  sync();
  return h('div', { class: 'monthpick' }, h('button', { class: 'btn sm', 'aria-label': 'Previous month', onclick: () => set(addMonths(state.month, -1)) }, '‹'), sel, yr,
    h('button', { class: 'btn sm', 'aria-label': 'Next month', onclick: () => set(addMonths(state.month, 1)) }, '›'));
}

export async function render(root, ctx) {
  const body = h('div', { class: 'stack lg' });
  const load = async (quiet) => {                                  // load(true) refreshes in place (no skeleton), keeping the scroll position; anything else shows the skeleton
    const soft = quiet === true, y = window.scrollY, view = document.getElementById('view'), vy = view?.scrollTop ?? 0;
    if (!soft) body.replaceChildren(skeletons(4));
    try { draw(body, await get('/dashboard' + qs({ month: state.month })), load, ctx); if (soft) { window.scrollTo(0, y); if (view) view.scrollTop = vy; } } catch (e) { if (!e.handled) body.replaceChildren(empty('⚠️', 'Could not load the dashboard', e.message)); }
  };
  load.soft = () => load(true);
  root.append(h('div', { class: 'row between wrap' }, h('div', null, h('h1', null, 'Hello, ' + (state.user?.displayName || '').split(' ')[0]), h('div', { class: 'muted small' }, 'Here is your money at a glance')), monthPicker(load)), h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, h('button', { class: 'btn sm ghost', onclick: () => openCustomize(load) }, '\u2699 Customize dashboard')), body);
  await load();
}

let openMetric = null;   // set by draw(): opens a summary card's detail dialog for the selected month
function stat(label, paise, { sub, accent, hero, tone } = {}) {
  const metric = METRIC_OF[label], kids = [h('div', { class: 'lbl' }, label), h('div', { class: 'val amt ' + (tone && paise < 0 ? 'neg' : '') }, paise == null ? '—' : fmt(paise)), sub && h('div', { class: 'sub' }, sub)];
  const cls = 'stat' + (hero ? ' hero' : ''), style = accent ? { '--accent': accent } : null;
  // the whole card is one button: it opens the records and the calculation behind the amount (see views/summarydetails.js)
  return metric && openMetric ? h('button', { type: 'button', class: cls + ' stat-btn', style, 'aria-label': `${label}: ${paise == null ? 'not set' : fmt(paise)}. Show details`, title: 'Show details', onclick: () => openMetric(metric) }, ...kids) : h('div', { class: cls, style }, ...kids);
}

function draw(host, d, reload, ctx) {
  const s = d.summary, b = d.balance, month = d.month;
  openMetric = (metric) => openSummaryDetail(metric, { month });
  const quick = h('div', { class: 'quick' },
    qbtn('💸', 'Add Income / Expense', () => openTxnForm({ type: 'expense', onSaved: reload })), qbtn('⇄', 'Transfer Amount', () => openTxnForm({ type: 'transfer', onSaved: reload })),
    qbtn('↩️', 'Add Refund', () => openRefundForm({ onSaved: reload })), qbtn('💳', 'Record Card Payment', () => pickStatementToPay(reload)), qbtn('✅', 'Add To-Do', () => openTodoForm({ date: state.today, onSaved: reload })), qbtn('📝', 'Add Note', () => openNoteForm({ onSaved: reload })));

  const grid = h('div', { class: 'grid cards' },
    stat('Opening Balance', s.openingBalance, { accent: '#64748b', sub: 'Carried forward' }),
    stat('Total Income & Credits', s.income, { accent: '#16a34a' }),
    stat('Total Expenses', s.grossExpenses, { accent: '#ef4444', sub: 'All payment methods' }),
    stat('Total Refunds', s.refunds, { accent: '#0ea5e9', sub: 'Not counted as income' }),
    stat('Direct Expenses', s.directExpenses, { accent: '#f97316', sub: `Card: ${fmt0(s.cardExpenses)}` }),
    stat('Monthly Budget', s.budgetedAmount, { accent: '#a855f7', sub: s.budgetedAmount == null ? 'Not set · see Budgets' : undefined }),
    stat('Remaining Budget', s.remainingBudget, { accent: '#14b8a6', tone: true }),
    stat('Actual Cash Balance', s.actualCashBalance, { accent: '#4f46e5', tone: true, sub: 'Money actually in hand' }),
    stat('Current Month Card Dues', s.currentMonthDues, { accent: '#eab308', sub: s.overdueDues ? `+ ${fmt0(s.overdueDues)} overdue` : 'Unpaid, due this month' }),
    stat('Next Month Card Dues', s.nextMonthDues, { accent: '#f59e0b', sub: 'Incl. unbilled estimates' }),
    stat('Current Available Balance', s.currentAvailable, { hero: true, sub: 'After reserving dues' }),
    stat('Estimated Future Balance', s.estimatedFuture, { hero: true, sub: 'After next month’s dues' }));

  const breakdown = h('details', { class: 'card' }, h('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, 'How these balances are calculated'),
    h('div', { class: 'stack sm', style: { marginTop: '10px' } }, b.lines.map((l) => h('div', { class: 'row between', style: { padding: '4px 0', borderBottom: l.kind === 'total' ? '2px solid var(--border)' : '1px solid var(--border)' } },
      h('span', { style: { fontWeight: l.kind === 'total' ? 700 : 400 } }, l.label), h('span', { class: 'amt ' + (l.paise < 0 ? 'neg' : ''), style: { fontWeight: l.kind === 'total' ? 700 : 400 } }, fmt(l.paise)))),
      h('div', { class: 'small muted' }, 'Credit card purchases appear in spending on their transaction date, but reduce your available balance only through the bill that is due. Paying a bill moves money from "reserved" to "paid" — it never counts twice.')));

  // category donut
  const colors = (c, i) => state.meta.categories.find((x) => x.id === c.categoryId)?.color || PALETTE[i % PALETTE.length];
  const items = d.categories.map((c, i) => ({ label: c.name, value: c.net, color: colors(c, i), onClick: () => ctx.navigate('#/reports') }));
  const spend = h('div', { class: 'card' }, h('h2', null, 'Spending by category'), items.some((i) => i.value > 0)
    ? h('div', { class: 'donut-wrap' }, donut(items, { size: 190, center: { label: 'Net spend', value: fmt0(s.netExpenses) } }), h('div', { class: 'grow', style: { minWidth: '220px' } }, legend(items.slice(0, 8))))
    : empty('📭', 'No spending in ' + monthName(month), 'Add an expense to see the breakdown.'));

  const daily = h('div', { class: 'card' }, h('h2', null, 'Daily spending'), d.trend.some((t) => t.net > 0) ? bars(d.trend.map((t) => ({ label: fdate(t.from) + ' — ' + fmt0(t.net), short: String(Number(t.from.slice(8))), value: t.net })), { height: 170 }) : empty('📉', 'No daily data yet'));

  // budgets
  const overall = d.budgets.find((x) => x.scope === 'overall');
  const bud = h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', null, 'Budget progress'), h('a', { href: '#/budgets', class: 'small' }, 'Manage')),
    d.budgets.length ? h('div', { class: 'stack' }, d.budgets.slice(0, 5).map((l) => h('div', { class: 'stack sm' }, h('div', { class: 'row between' }, h('span', null, (l.parentName ? l.parentName + ' › ' : '') + l.name), h('span', { class: 'small amt' }, `${fmt0(l.actualPaise)} / ${fmt0(l.budgetPaise)}`)),
      progress(l.actualPaise, l.budgetPaise, state.meta.settings.warnPercent), l.level === 'over' ? h('div', { class: 'small neg' }, `Exceeded by ${fmt0(l.exceededPaise)}`) : h('div', { class: 'small muted' }, `${l.percentUsed}% used · ${fmt0(l.remainingPaise)} left`))))
      : empty('🎯', 'No budget for this month', null, h('a', { class: 'btn sm', href: '#/budgets' }, 'Set a budget')));

  // upcoming payments
  const up = h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', null, 'Upcoming card payments'), d.overdueCount ? chip(`${d.overdueCount} overdue`, 'overdue') : null),
    d.upcoming.length ? h('div', { class: 'list' }, d.upcoming.map((v) => h('button', { class: 'item', onclick: () => openStatementDetail(v.key, reload) },
      h('span', { class: 'avatar' }, v.status === 'overdue' ? '⚠️' : '💳'), h('div', { class: 'grow' }, h('div', { class: 't' }, v.cardName), h('div', { class: 's' }, `Due ${fdate(v.dueDate)} · ${v.basis === 'estimated' ? 'estimated' : 'billed ' + fdateShort(v.statementDate)}`)),
      h('div', { class: 'right' }, h('div', { class: 'amt t' }, fmt(v.outstandingPaise || v.amountPaise)), chip(cap(v.status), v.status))))) : empty('🎉', 'No card payments pending'));

  const todos = h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', null, "Today's pending tasks"), h('a', { href: '#/todos', class: 'small' }, 'Open list')),
    d.todosToday.length ? h('div', { class: 'list' }, d.todosToday.map((t) => h('label', { class: 'item' }, h('input', { type: 'checkbox', style: { width: '20px', height: '20px' }, 'aria-label': 'Mark done', onchange: async () => { try { await put('/todos/' + t.id, { done: true }); toast('Task completed', 'ok'); reload(); } catch (e) { fail(e); } } }),
      h('div', { class: 'grow' }, h('div', { class: 't' }, t.title), t.date < state.today || t.time ? h('div', { class: 's ' + (t.date < state.today ? 'warn' : '') }, (t.date < state.today ? 'From ' + fdate(t.date) : '') + (t.time ? (t.date < state.today ? ' · ' : '') + ftime(t.time) : '')) : null), chip(['', 'High', 'Medium', 'Low'][t.priority], t.priority === 1 ? 'overdue' : t.priority === 2 ? 'due' : '')))) : empty('✨', 'Nothing pending today'));

  const ago = (r) => { const n = Math.abs(r.daysLeft); return r.level === 'overdue' ? (r.daysLeft === 0 ? 'Overdue today' : `Overdue by ${n} day${n === 1 ? '' : 's'}`) : r.daysLeft === 0 ? 'Due today' : r.daysLeft === 1 ? 'Due tomorrow' : `Due in ${n} days`; };
  const open = (r) => { if (r.kind === 'card') openStatementDetail(r.key, reload); else if (r.kind === 'todo') ctx.navigate('#/todos');
    else { get('/transactions/' + r.txnId).then((res) => { const t = res.transaction; openTxnForm({ type: 'expense', onSaved: reload, defaults: { amount: (t.amountPaise / 100).toFixed(2), categoryId: t.categoryId, subCategoryId: t.subCategoryId, paymentMethodId: t.paymentMethodId, description: t.description, billDueDate: DC.addMonths(t.billDueDate, 1) } }); }).catch(fail); } };
  const remindCard = (list, title, hint) => list.length ? h('div', { class: 'card remind' }, h('div', { class: 'row between' }, h('h2', null, title), chip(list.length + (list.length === 1 ? ' item' : ' items'), list.some((r) => r.level === 'overdue') ? 'overdue' : 'due')),
    h('div', { class: 'list' }, list.map((r) => h('button', { class: 'item lvl-' + r.level, onclick: () => open(r) },
      h('span', { class: 'avatar' }, r.kind === 'card' ? '💳' : r.kind === 'todo' ? '✅' : '🧾'),
      h('div', { class: 'grow' }, h('div', { class: 't' }, r.title), h('div', { class: 's' }, [r.kind === 'bill' ? r.sub : r.kind === 'todo' ? 'Task' : 'Credit card', fdate(r.date) + (r.time ? ' · ' + ftime(r.time) : '')].filter(Boolean).join(' · ')), h('div', { style: { marginTop: '4px' } }, chip(ago(r), r.level === 'overdue' ? 'overdue' : 'due'))),
      r.amountPaise != null ? h('div', { class: 'right' }, h('div', { class: 'amt t' }, fmt(r.amountPaise))) : null)),
    hint ? h('div', { class: 'small muted' }, hint) : null)) : null;
  const rems = (d.reminders || []).filter((r) => r.kind !== 'todo'), todoRems = (d.reminders || []).filter((r) => r.kind === 'todo');
  const rem = remindCard(rems, '🔔 Reminders', 'Tap a bill reminder to record this month’s payment (the next due date is suggested).');
  const todoRem = remindCard(todoRems, '⏰ Task reminders', null);

  // recurring transactions that are due (reminders only: the user records, modifies or skips each one)
  const recurring = d.recurringDue?.length ? h('div', { class: 'card remind' }, h('div', { class: 'row between' }, h('h2', null, '🔁 Upcoming recurring'), h('a', { href: '#/recurring', class: 'small' }, 'Manage')),
    h('div', { class: 'list' }, d.recurringDue.map((r) => h('div', { class: 'item lvl-' + r.level, style: { cursor: 'default', flexWrap: 'wrap' } },
      h('div', { class: 'grow' }, h('div', { class: 't' }, r.name), h('div', { class: 's' }, `${cap(r.type)} · ${fdate(r.nextDate)}`), h('div', { style: { marginTop: '4px' } }, chip(ago({ level: r.level, daysLeft: DC.diffDays(r.nextDate, state.today) }), r.level === 'overdue' ? 'overdue' : 'due'))),
      h('div', { class: 'right' }, h('div', { class: 'amt t' }, fmt(r.amountPaise))),
      h('div', { class: 'row wrap', style: { width: '100%' } }, h('button', { class: 'btn sm primary', onclick: () => recordAsScheduled(r, reload) }, 'Record'), h('button', { class: 'btn sm', onclick: () => modifyAndRecord(r, reload) }, 'Modify'), h('button', { class: 'btn sm', onclick: () => skipOccurrence(r, reload) }, 'Skip')))))) : null;

  const notes = d.pinnedNotes?.length ? h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', null, '📌 Pinned notes'), h('a', { href: '#/notes', class: 'icon-link', 'aria-label': 'View all notes', title: 'View all notes' }, chevronRight())),
    h('div', { class: 'stack sm' }, d.pinnedNotes.map((n) => h('div', { class: 'card flat stack sm' }, h('b', null, n.title), h('div', { class: 'small', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '4.5em', overflow: 'hidden' } }, n.content),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn sm', onclick: () => openNoteView(n, { onChanged: reload }) }, 'Open'), h('button', { class: 'btn sm', onclick: () => openNoteForm({ note: n, onSaved: reload }) }, '✎ Edit'),
        h('button', { class: 'btn sm', onclick: async () => { try { await put(`/notes/${n.id}/pin`, { pinned: false }); toast('Unpinned'); reload(); } catch (e) { fail(e); } } }, 'Unpin')))))) : null;

  // Account balances: every row (accounts and, only while genuine unassigned records exist, "Unassigned") opens its card in a dialog without leaving the dashboard
  const soft = reload.soft ?? reload;
  const openRow = (r) => (r.unassigned ? openUnassignedDetails({ month, onChanged: soft }) : openAccountDetails(r.id, { month, onChanged: soft }));
  const accountRow = (r) => h('button', { type: 'button', class: 'acct-row', 'aria-label': `${r.name}, balance ${fmt(r.balancePaise)}. Open details`, onclick: () => openRow(r) },
    h('span', null, r.name), h('span', { class: 'row', style: { gap: '8px' } }, h('b', { class: 'amt ' + (r.balancePaise < 0 ? 'neg' : '') }, fmt(r.balancePaise)), h('span', { class: 'muted', 'aria-hidden': 'true' }, '\u203A')));
  const accountsCard = d.accounts && (d.accounts.rows.length || d.accounts.hasUnassigned) ? h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', null, '🏦 Account balances'), h('a', { href: '#/accounts', class: 'small' }, 'Details')),
    h('div', { class: 'list' }, [...d.accounts.rows.filter((r) => r.active !== false || r.balancePaise), ...(d.accounts.hasUnassigned ? [d.accounts.unassigned] : [])].map(accountRow)),
    h('div', { class: 'row between', style: { padding: '8px 6px 0' } }, h('b', null, 'Total'), h('b', { class: 'amt' }, fmt(d.accounts.totalPaise)))) : null;

  const bk = backupDue() && !backupSkippedToday() ? h('div', { class: 'card remind' }, h('div', { class: 'row between' }, h('h2', null, '\uD83D\uDCBE Back up today\u2019s data'), chip('Not backed up today', 'due')),
    h('div', { class: 'small muted' }, folderSupported() ? 'Your data lives only on this device. Save a fresh backup to your Artha Backups folder (set it up once in App Settings).' : 'Your data lives only on this device. Save today\u2019s backup to Files / Drive or your Downloads folder.'),
    h('div', { class: 'row' }, h('button', { class: 'btn primary grow', onclick: async (e) => { e.currentTarget.disabled = true; try { await backupNow(); } catch (er) { fail(er); } reload(); } }, 'Back up now'),
      h('button', { class: 'btn grow', onclick: () => { skipBackupToday(); reload(); } }, 'Later'))) : null;

  const recent = h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', null, 'Recent transactions'), h('a', { href: '#/transactions', class: 'small' }, 'See all')),
    d.recent.length ? h('div', { class: 'list' }, d.recent.map((t) => txnRow(t, () => openTxnDetail(t.id, reload)))) : empty('🧾', 'No transactions yet', 'Tap + to add your first expense.'));

  // ---- layout: every block is a section the user can show, hide and reorder (layout only: calculations are untouched) ----
  const sections = { quick, reminders: rem, todoReminders: todoRem, recurring, notes, backup: bk, summary: grid, accounts: accountsCard, breakdown, spend, daily, budget: bud, cards: up, todos, recent };
  const prefs = state.meta.settings.dashboard, hidden = new Set(prefs?.hidden || []);
  const order = [...(prefs?.order || []), ...DEFAULT_ORDER.filter((id) => !(prefs?.order || []).includes(id))].filter((id) => DEFAULT_ORDER.includes(id));
  const wide = new Set(['quick', 'reminders', 'todoReminders', 'recurring', 'backup', 'summary', 'breakdown']);
  const reviewEl = d.openingReview ? (() => { const el = openingReviewCard(d.openingReview, soft); el.classList.add('dash-wide'); return el; })() : null;
  host.replaceChildren(h('div', { class: 'dash' }, ...[reviewEl].filter(Boolean), ...order.filter((id) => !hidden.has(id) && sections[id]).map((id) => { const el = sections[id]; el.classList.add(wide.has(id) ? 'dash-wide' : 'dash-half'); return el; })));
}

export const DEFAULT_ORDER = ['quick', 'reminders', 'todoReminders', 'recurring', 'notes', 'backup', 'summary', 'accounts', 'breakdown', 'spend', 'daily', 'budget', 'cards', 'todos', 'recent'];
export const SECTION_LABELS = { quick: 'Quick actions', reminders: 'Bill & card reminders', todoReminders: 'To-do reminders', recurring: 'Recurring transaction reminders', notes: 'Pinned notes', backup: 'Backup reminder', summary: 'Financial summary cards',
  accounts: 'Account balances', breakdown: 'How balances are calculated', spend: 'Spending by category', daily: 'Daily spending', budget: 'Budget progress', cards: 'Upcoming card payments', todos: 'Today\u2019s pending tasks', recent: 'Recent transactions' };

/** Show / hide / reorder dashboard sections. Layout only: balances and reports are never affected. */
export function openCustomize(onDone) {
  const prefs = state.meta.settings.dashboard;
  let order = [...(prefs?.order || []), ...DEFAULT_ORDER.filter((id) => !(prefs?.order || []).includes(id))].filter((id) => DEFAULT_ORDER.includes(id)); const hidden = new Set(prefs?.hidden || []);
  sheet('Customize dashboard', (close) => {
    const list = h('div', { class: 'list' });
    const draw = () => list.replaceChildren(...order.map((id, i) => h('div', { class: 'item', style: { cursor: 'default' } },
      h('input', { type: 'checkbox', checked: !hidden.has(id), 'aria-label': 'Show ' + SECTION_LABELS[id], style: { width: '22px', height: '22px' }, onchange: (e) => { e.target.checked ? hidden.delete(id) : hidden.add(id); } }),
      h('div', { class: 'grow' }, SECTION_LABELS[id]),
      h('button', { class: 'btn sm ghost', 'aria-label': 'Move up', disabled: i === 0, onclick: () => { [order[i - 1], order[i]] = [order[i], order[i - 1]]; draw(); } }, '\u2191'),
      h('button', { class: 'btn sm ghost', 'aria-label': 'Move down', disabled: i === order.length - 1, onclick: () => { [order[i + 1], order[i]] = [order[i], order[i + 1]]; draw(); } }, '\u2193'))));
    draw();
    const save = async (prefsBody) => { try { await putApi('/settings', { dashboard: prefsBody }); await loadMeta(); toast('Dashboard saved', 'ok'); close(); onDone?.(); } catch (e) { fail(e); } };
    return h('div', { class: 'stack' }, h('div', { class: 'small muted' }, 'Tick the sections you want to see and use the arrows to reorder them. Sections with nothing to show stay hidden automatically.'), list,
      h('div', { class: 'row' }, h('button', { class: 'btn primary grow', onclick: () => save({ order, hidden: [...hidden] }) }, 'Save'), h('button', { class: 'btn grow', onclick: () => save(null) }, 'Restore default')));
  });
}

const qbtn = (ico, label, fn) => h('button', { class: 'btn', onclick: fn }, h('span', { class: 'ico' }, ico), label);

/** "Google Pay › Axis Neo Credit Card" for a channel payment, otherwise just the method; flags historical payments with no funding source. */
export function payLabel(t) {
  if (t.cardName && t.paymentChannel && t.paymentChannel !== t.cardName) return t.paymentChannel + ' \u203A ' + t.cardName;
  if (t.fundingSource && t.paymentChannel && t.fundingSource !== t.paymentChannel) return t.paymentChannel + ' \u203A ' + t.fundingSource;
  return (t.cardName || t.paymentMethod) + (t.fundingUnresolved ? ' \u00B7 \u26A0 funding source?' : '');
}
export function txnRow(t, onclick) {
  const sign = t.type === 'income' || t.type === 'refund' ? '+' : t.type === 'expense' ? '−' : '';
  const color = t.type === 'income' || t.type === 'refund' ? 'pos' : '';
  const icon = t.type === 'income' ? '💰' : t.type === 'transfer' ? '⇄' : t.type === 'refund' ? '↩️' : t.categoryIcon || '🧾';
  const title = t.description || (t.type === 'income' ? t.source : t.subCategory || t.category) || cap(t.type);
  const sub = t.type === 'income' ? `${t.source || 'Income'} · ${t.paymentMethod}` : t.type === 'transfer' ? `${t.paymentMethod} → ${t.toPaymentMethod}` : t.type === 'refund' ? `Refund · ${t.category}${t.subCategory ? ' › ' + t.subCategory : ''}` : `${t.category}${t.subCategory ? ' › ' + t.subCategory : ''} · ${payLabel(t)}`;
  return h('button', { class: 'item', onclick },
    h('span', { class: 'avatar', style: t.categoryColor ? { background: t.categoryColor + '26' } : null }, icon),
    h('div', { class: 'grow' }, h('div', { class: 't' }, title, t.recurring?.label ? h('span', { class: 'chip billed', style: { marginLeft: '6px' } }, t.recurring.label) : null), h('div', { class: 's' }, `${fdateShort(t.date)} · ${sub}`)),
    h('div', { class: 'right' }, h('div', { class: 'amt t ' + color }, sign + fmt(t.amountPaise)), t.status && t.cardName ? chip(cap(t.status), t.status) : null));
}
