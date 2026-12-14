import { h, fmt, fmt0, fdate, fdateShort, ymd, parseYmd, addDays, weekStartOf, weekEndOf, monthStart, monthEnd, addMonths, monthName, cap, weekday, dateInput } from '../util.js';
import { get, qs, download } from '../api.js';
import { state, cats, subsOf, pms, PM_TYPES, onMetaWhileMounted } from '../state.js';
import { options, skeletons, empty, chip, toast, fail, segmented, field } from '../ui.js';
import { donut, legend, bars, line, progress, PALETTE } from '../charts.js';
import { txnRow } from './dashboard.js';
import { openTxnDetail } from '../forms.js';
import { openStatementDetail } from './cards.js';

const TABS = [['overview', 'Overview'], ['income', 'Income'], ['expense', 'Expenses'], ['category', 'Categories'], ['sub', 'Sub-categories'], ['method', 'Payment methods'], ['recurring', 'Recurring'], ['budget', 'Budget vs actual'],
  ['stmts', 'Card statements'], ['current', 'Card dues · this month'], ['next', 'Card dues · next month'], ['upcoming', 'Upcoming payments'], ['refunds', 'Refunds'], ['cash', 'Cash flow'], ['avail', 'Available balance']];

const P = { preset: 'month', anchor: null, from: '', to: '', categoryId: '', subCategoryId: '', paymentMethodId: '', cardId: '', fundingSourceId: '', paymentType: '', tab: 'overview' };

function range() {
  const a = P.anchor || (P.anchor = state.today);
  if (P.preset === 'day') return [a, a];
  if (P.preset === 'week') return [weekStartOf(a), weekEndOf(a)];
  if (P.preset === 'month') return [monthStart(a.slice(0, 7)), monthEnd(a.slice(0, 7))];
  if (P.preset === 'year') return [a.slice(0, 4) + '-01-01', a.slice(0, 4) + '-12-31'];
  return [P.from || monthStart(state.today.slice(0, 7)), P.to || state.today];
}
const label = ([f, t]) => P.preset === 'day' ? fdate(f) : P.preset === 'week' ? `${f === weekStartOf(state.today) ? 'This week · ' : f === addDays(weekStartOf(state.today), -7) ? 'Previous week · ' : ''}${fdate(f)} – ${fdate(t)}` : P.preset === 'month' ? monthName(f.slice(0, 7)) : P.preset === 'year' ? f.slice(0, 4) : `${fdate(f)} – ${fdate(t)}`;
const step = (n) => { const a = P.anchor; P.anchor = P.preset === 'day' ? addDays(a, n) : P.preset === 'week' ? addDays(a, 7 * n) : P.preset === 'month' ? addMonths(a.slice(0, 7), n) + '-01' : `${Number(a.slice(0, 4)) + n}-01-01`; };
const gran = () => ({ day: 'day', week: 'day', month: 'day', year: 'month' })[P.preset] || '';
const params = () => { const [from, to] = range(); return { from, to, granularity: gran(), categoryId: P.categoryId, subCategoryId: P.subCategoryId, paymentMethodId: P.paymentMethodId, cardId: P.cardId, fundingSourceId: P.fundingSourceId, paymentType: P.paymentType }; };

export async function render(root) {
  const out = h('div', { class: 'stack lg' }), head = h('div', { class: 'stack' }), exportBar = h('div', { class: 'rpt-export' });
  let rep = null, drill = null;
  const periodLbl = h('div', { style: { fontWeight: 700, minWidth: '170px', textAlign: 'center' } });

  async function load() {
    periodLbl.textContent = label(range()); drill = null;
    out.replaceChildren(skeletons(4));
    try { rep = await get('/reports' + qs(params())); drawExports(); drawTab(); } catch (e) { fail(e); }
  }
  const drawTab = () => { out.replaceChildren(TAB[P.tab](rep, { drill, setDrill: (d) => { drill = d; drawTab(); }, reload: load })); };

  // ----- controls -----
  const presets = segmented([['day', 'Daily'], ['week', 'Weekly'], ['month', 'Monthly'], ['year', 'Yearly'], ['custom', 'Custom']].map(([value, label]) => ({ value, label })), P.preset, (v) => { P.preset = v; if (!P.anchor) P.anchor = state.today; drawNav(); load(); });
  const nav = h('div', { class: 'rpt-nav' });
  function drawNav() {
    nav.replaceChildren();
    if (P.preset === 'custom') {
      const [f, t] = range(); const fi = dateInput({ value: f }), ti = dateInput({ value: t });
      fi.addEventListener('change', () => { P.from = fi.value; load(); }); ti.addEventListener('change', () => { P.to = ti.value; load(); });
      nav.append(h('div', { class: 'rpt-range' }, field('Start date', fi), field('End date', ti)));   // labelled, side by side where there is room, stacked on a phone
    } else nav.append(h('button', { class: 'btn sm', 'aria-label': 'Previous period', onclick: () => { step(-1); load(); } }, '‹'), periodLbl, h('button', { class: 'btn sm', 'aria-label': 'Next period', onclick: () => { step(1); load(); } }, '›'), h('button', { class: 'btn sm', onclick: () => { P.anchor = state.today; load(); } }, 'Today'));
  }
  const cat = h('select', { 'aria-label': 'Category' }), sub = h('select', { 'aria-label': 'Sub-category' }), pm = h('select', { 'aria-label': 'Payment channel / method' }), card = h('select', { 'aria-label': 'Credit card' }), fund = h('select', { 'aria-label': 'Funding source' }), ptype = h('select', { 'aria-label': 'Payment type' });
  const fillSub = () => options(sub, P.categoryId ? subsOf(P.categoryId, false).map((s) => ({ value: s.id, label: s.name })) : [], { placeholder: 'All', value: P.subCategoryId });
  options(cat, cats(false).map((c) => ({ value: c.id, label: c.name })), { placeholder: 'All', value: P.categoryId }); fillSub();
  const fillMeta = (keep) => {
  options(pm, pms({ activeOnly: false }).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'All', value: keep ? pm.value : P.paymentMethodId });
  options(fund, state.meta.paymentMethods.filter((p) => ['bank', 'cash', 'debit_card', 'credit_card'].includes(p.type)).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'All', value: keep ? fund.value : P.fundingSourceId });
  options(ptype, Object.entries(PM_TYPES).map(([value, label]) => ({ value, label })), { placeholder: 'All', value: P.paymentType });
  options(card, state.meta.cards.map((c) => ({ value: c.id, label: c.name })), { placeholder: 'All', value: keep ? card.value : P.cardId });
  };
  fillMeta(false); onMetaWhileMounted(card, () => fillMeta(true));   // new cards / accounts appear in these filters while the page is open; the chosen filters stay
  cat.addEventListener('change', () => { P.categoryId = cat.value; P.subCategoryId = ''; fillSub(); load(); }); sub.addEventListener('change', () => { P.subCategoryId = sub.value; load(); });
  pm.addEventListener('change', () => { P.paymentMethodId = pm.value; load(); }); fund.addEventListener('change', () => { P.fundingSourceId = fund.value; load(); }); ptype.addEventListener('change', () => { P.paymentType = ptype.value; load(); }); card.addEventListener('change', () => { P.cardId = card.value; load(); });
  // a long selected name is cut short inside the box, so the full text is also the tooltip (and the dropdown list always shows it in full)
  for (const el of [cat, sub, pm, fund, ptype, card]) el.addEventListener('change', () => { el.title = el.selectedIndex > 0 ? el.options[el.selectedIndex].text : ''; });
  const clearF = h('button', { class: 'btn sm ghost', onclick: () => { Object.assign(P, { categoryId: '', subCategoryId: '', paymentMethodId: '', cardId: '', fundingSourceId: '', paymentType: '' }); cat.value = pm.value = card.value = fund.value = ptype.value = ''; fillSub(); load(); } }, 'Clear filters');

  const tabs = h('div', { class: 'seg rpt-tabs', role: 'tablist' }, TABS.map(([k, l]) => h('button', { role: 'tab', class: P.tab === k ? 'on' : '', dataset: { k }, onclick: (e) => { P.tab = k; tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.k === k)); drill = null; if (rep) drawTab(); } }, l)));

  function exportBtn(text, path, params2, fallback) { return h('button', { class: 'btn sm', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await download(path + qs(params2), fallback); toast('Download ready', 'ok'); } catch (er) { fail(er); } b.disabled = false; } }, text); }
  function drawExports() {
    const p = params(), name = P.subCategoryId ? 'sub-category' : P.categoryId ? 'category' : P.cardId ? 'credit card' : '';
    exportBar.replaceChildren(h('span', { class: 'lbl' }, 'Export'), exportBtn('📄 PDF', '/export/pdf', p, 'report.pdf'), exportBtn('📗 Excel summary', '/export/xlsx', { ...p, kind: 'summary' }, 'summary.xlsx'),
      exportBtn('📗 Excel detailed', '/export/xlsx', { ...p, kind: 'detailed' }, 'detailed.xlsx'), exportBtn('📗 Excel complete', '/export/xlsx', { ...p, kind: 'complete' }, 'complete.xlsx'),
      name ? h('span', { class: 'chip billed' }, `Downloads above are limited to the selected ${name}`) : null);
  }

  head.append(h('div', { class: 'row between wrap' }, h('h1', null, 'Reports'), h('div', { class: 'rpt-presets' }, presets)), h('div', { class: 'card stack sm' }, nav,
    h('div', { class: 'rpt-filters' }, ...[['Category', cat], ['Sub-category', sub], ['Payment channel / method', pm], ['Funding source', fund], ['Payment type', ptype], ['Credit card', card]].map(([l, el]) => field(l, el))), h('div', { class: 'rpt-foot' }, h('span', { class: 'small muted' }, 'Filters apply to spending, refunds and transactions.'), clearF), exportBar), h('div', { class: 'scroll-x' }, tabs));
  root.append(head, out); drawNav(); await load();
}

// ============================================================ shared bits
const tbl = (cols, rows, { totals, onRow } = {}) => h('div', { class: 'scroll-x' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, cols.map((c) => h('th', { class: c.r ? 'r' : '' }, c.t)))),
  h('tbody', null, rows.map((r) => h('tr', { class: onRow ? 'click' : '', onclick: onRow ? () => onRow(r) : null, tabindex: onRow ? 0 : null }, cols.map((c, i) => h('td', { class: (c.r ? 'r amt' : '') }, c.f(r, i))))),
    totals ? h('tr', { class: 'total' }, cols.map((c, i) => h('td', { class: c.r ? 'r amt' : '' }, totals[i] ?? ''))) : null)));
const card = (title, ...kids) => h('div', { class: 'card' }, title && h('h2', null, title), ...kids);
const colorOf = (id, i) => state.meta.categories.find((c) => c.id === id)?.color || PALETTE[i % PALETTE.length];
const none = (t = 'No data for this period and filters.') => empty('📭', t);
const note = (t) => h('div', { class: 'alert' }, t);
const stat = (l, v, tone) => h('div', { class: 'stat' }, h('div', { class: 'lbl' }, l), h('div', { class: 'val amt ' + (tone && v < 0 ? 'neg' : '') }, v == null ? '—' : fmt(v)));
const stRows = (list) => tbl([{ t: 'Card', f: (v) => v.cardName }, { t: 'Cycle', f: (v) => `${fdateShort(v.cycleStart)} – ${fdate(v.statementDate)}` }, { t: 'Due', f: (v) => fdate(v.dueDate) }, { t: 'Amount', r: 1, f: (v) => fmt(v.amountPaise) },
  { t: 'Refund adj.', r: 1, f: (v) => fmt(v.refundCreditsPaise) }, { t: 'Paid', r: 1, f: (v) => fmt(v.paidPaise) }, { t: 'Outstanding', r: 1, f: (v) => fmt(v.outstandingPaise) }, { t: 'Status', f: (v) => chip(cap(v.status), v.status) },
  { t: 'Basis', f: (v) => chip(v.basis === 'estimated' ? 'Estimated' : v.basis === 'confirmed' ? 'Bank-confirmed' : 'Billed', v.basis) }], list,
  { totals: ['Total', '', '', fmt(list.reduce((s, v) => s + v.amountPaise, 0)), fmt(list.reduce((s, v) => s + v.refundCreditsPaise, 0)), fmt(list.reduce((s, v) => s + v.paidPaise, 0)), fmt(list.reduce((s, v) => s + v.outstandingPaise, 0)), '', ''], onRow: (v) => openStatementDetail(v.key, () => {}) });

// ============================================================ report tabs
const TAB = {
  overview(r) {
    const s = r.summary, items = r.categories.map((c, i) => ({ label: c.name, value: c.net, color: colorOf(c.categoryId, i) }));
    return h('div', { class: 'stack lg' }, note('Spending reports use the transaction date. Cash-flow and balance reports use the date money actually moved (e.g. the card bill payment date).'),
      h('div', { class: 'grid cards' }, stat('Income', s.income), stat('Expenses (gross)', s.grossExpenses), stat('Refunds', s.refunds), stat('Net expenses', s.netExpenses), stat('Actual cash balance', s.actualCashBalance, 1), stat('Current available', s.currentAvailable, 1), stat('Estimated future', s.estimatedFuture, 1)),
      h('div', { class: 'grid two' }, card('Spending by category', items.some((i) => i.value > 0) ? h('div', { class: 'donut-wrap' }, donut(items, { size: 180 }), h('div', { class: 'grow', style: { minWidth: '200px' } }, legend(items.slice(0, 8)))) : none()),
        card('Spending trend', r.trend.some((t) => t.net > 0) ? bars(r.trend.map((t) => ({ label: `${t.period} — ${fmt0(t.net)}`, short: t.period.replace('Week of ', '').slice(0, 6), value: t.net }))) : none())),
      card('Cash balance over the period (by payment date)', r.cashFlow.length ? line([{ label: 'Closing balance', color: '#4f46e5', points: r.cashFlow.map((c) => ({ label: c.period, short: c.period.slice(0, 6), value: c.closingBalance })) }]) : none()));
  },
  income(r) {
    const by = {}; r.incomes.forEach((i) => { by[i.source] = (by[i.source] || 0) + i.amountPaise; });
    const items = Object.entries(by).map(([k, v], i) => ({ label: k || 'Other', value: v, color: PALETTE[i % PALETTE.length] }));
    return card('Income and credits', r.incomes.length ? h('div', { class: 'stack lg' }, h('div', { class: 'donut-wrap' }, donut(items, { size: 170, center: { label: 'Total', value: fmt0(r.summary.income) } }), h('div', { class: 'grow', style: { minWidth: '200px' } }, legend(items))),
      tbl([{ t: 'Date', f: (i) => fdate(i.date) }, { t: 'Source', f: (i) => i.source }, { t: 'Account', f: (i) => i.account }, { t: 'Description', f: (i) => i.description }, { t: 'Amount', r: 1, f: (i) => fmt(i.amountPaise) }], r.incomes, { totals: ['Total', '', '', '', fmt(r.summary.income)] }),
      note('Refunds and transfers between your own accounts are not income and are excluded here.')) : none());
  },
  expense(r, c) {
    const rows = r.transactions.filter((t) => t.type === 'expense' || t.type === 'refund');
    return card('Expense report', rows.length ? tbl([{ t: 'Date', f: (t) => fdate(t.date) }, { t: 'Type', f: (t) => cap(t.type) }, { t: 'Category', f: (t) => t.category + (t.subCategory ? ' › ' + t.subCategory : '') }, { t: 'Description', f: (t) => t.description },
      { t: 'Method', f: (t) => t.creditCard || t.paymentMethod }, { t: 'Status', f: (t) => t.paymentStatus }, { t: 'Amount', r: 1, f: (t) => (t.type === 'refund' ? '−' : '') + fmt(t.amountPaise) }], rows,
      { totals: ['Net', '', '', '', '', '', fmt(r.summary.netExpenses)], onRow: (t) => openTxnDetail(t.id, c.reload) }) : none());
  },
  category(r, c) {
    const d = c.drill;
    if (d?.sub) return drillTxns(r, d, c);
    if (d?.cat) {
      const rows = r.subCategories.filter((s) => s.categoryId === d.cat.categoryId);
      const items = rows.map((s, i) => ({ label: s.subCategory, value: s.net, color: PALETTE[i % PALETTE.length] }));
      return card(null, crumbs([['Categories', () => c.setDrill(null)], [d.cat.name]]), h('div', { class: 'donut-wrap', style: { margin: '10px 0' } }, donut(items, { size: 170, center: { label: d.cat.name, value: fmt0(d.cat.net) } }), h('div', { class: 'grow', style: { minWidth: '200px' } }, legend(items))),
        tbl([{ t: 'Sub-category', f: (s) => s.subCategory }, { t: 'Txns', r: 1, f: (s) => s.count }, { t: 'Gross', r: 1, f: (s) => fmt(s.gross) }, { t: 'Refunds', r: 1, f: (s) => fmt(s.refund) }, { t: 'Net', r: 1, f: (s) => fmt(s.net) }, { t: '% of category', r: 1, f: (s) => s.pctOfCategory + '%' }], rows,
          { totals: ['Total', rows.reduce((a, s) => a + s.count, 0), fmt(rows.reduce((a, s) => a + s.gross, 0)), fmt(rows.reduce((a, s) => a + s.refund, 0)), fmt(rows.reduce((a, s) => a + s.net, 0)), ''], onRow: (s) => c.setDrill({ cat: d.cat, sub: s }) }), h('div', { class: 'small muted' }, 'Tap a sub-category to see its transactions.'));
    }
    const items = r.categories.map((x, i) => ({ label: x.name, value: x.net, color: colorOf(x.categoryId, i), onClick: () => c.setDrill({ cat: x }) }));
    return card('Category-wise spending', r.categories.length ? h('div', { class: 'stack lg' }, h('div', { class: 'donut-wrap' }, donut(items, { size: 190, center: { label: 'Net spend', value: fmt0(r.summary.netExpenses) } }), h('div', { class: 'grow', style: { minWidth: '220px' } }, legend(items))),
      tbl([{ t: 'Category', f: (x) => x.name }, { t: 'Txns', r: 1, f: (x) => x.count }, { t: 'Gross', r: 1, f: (x) => fmt(x.gross) }, { t: 'Refunds', r: 1, f: (x) => fmt(x.refund) }, { t: 'Net', r: 1, f: (x) => fmt(x.net) }, { t: '% of total', r: 1, f: (x) => x.pctOfTotal + '%' }], r.categories,
        { totals: ['Total', r.categories.reduce((a, x) => a + x.count, 0), fmt(r.summary.grossExpenses), fmt(r.summary.refunds), fmt(r.summary.netExpenses), ''], onRow: (x) => c.setDrill({ cat: x }) }), h('div', { class: 'small muted' }, 'Tap a category to drill into its sub-categories and transactions (e.g. Food → Swiggy → each order).')) : none());
  },
  sub(r, c) {
    if (c.drill?.sub) return drillTxns(r, c.drill, c);
    return card('Sub-category-wise spending', r.subCategories.length ? tbl([{ t: 'Category', f: (s) => s.category }, { t: 'Sub-category', f: (s) => s.subCategory }, { t: 'Txns', r: 1, f: (s) => s.count }, { t: 'Gross', r: 1, f: (s) => fmt(s.gross) }, { t: 'Refunds', r: 1, f: (s) => fmt(s.refund) }, { t: 'Net', r: 1, f: (s) => fmt(s.net) }, { t: '% of category', r: 1, f: (s) => s.pctOfCategory + '%' }], r.subCategories,
      { totals: ['Total', '', r.subCategories.reduce((a, s) => a + s.count, 0), fmt(r.subCategories.reduce((a, s) => a + s.gross, 0)), fmt(r.subCategories.reduce((a, s) => a + s.refund, 0)), fmt(r.summary.netExpenses), ''],
        onRow: (s) => c.setDrill({ cat: { categoryId: s.categoryId, name: s.category }, sub: s }) }) : none());
  },
  method(r) {
    const items = r.methods.map((m, i) => ({ label: m.name, value: m.net, color: PALETTE[i % PALETTE.length] }));
    return card('Payment method-wise spending', r.methods.length ? h('div', { class: 'stack lg' }, h('div', { class: 'donut-wrap' }, donut(items, { size: 170 }), h('div', { class: 'grow', style: { minWidth: '200px' } }, legend(items))),
      tbl([{ t: 'Payment method', f: (m) => m.name }, { t: 'Txns', r: 1, f: (m) => m.count }, { t: 'Gross', r: 1, f: (m) => fmt(m.gross) }, { t: 'Refunds', r: 1, f: (m) => fmt(m.refund) }, { t: 'Net', r: 1, f: (m) => fmt(m.net) }], r.methods, { totals: ['Total', r.methods.reduce((a, m) => a + m.count, 0), fmt(r.summary.grossExpenses), fmt(r.summary.refunds), fmt(r.summary.netExpenses)] })) : none());
  },
  budget(r) {
    const warn = state.meta.settings.warnPercent;
    // month-to-date as of the report's last day (a week that crosses a month shows one period per month)
    const periods = r.budgetPeriods?.length ? r.budgetPeriods : [{ month: r.to.slice(0, 7), asOf: r.budgetAsOf, lines: r.budgets }];
    const line = (b) => h('div', { class: 'stack sm', style: { padding: '8px 0', borderBottom: '1px solid var(--border)' } }, h('div', { class: 'row between' }, h('b', null, (b.parentName ? b.parentName + ' \u203A ' : '') + b.name), chip(b.level === 'over' ? 'Exceeded' : b.level === 'warn' ? 'Warning' : 'On track', b.level)), progress(b.actualPaise, b.budgetPaise, warn),
      h('div', { class: 'row between small' }, h('span', { class: 'amt' }, `${fmt(b.actualPaise)} of ${fmt(b.budgetPaise)} (${b.percentUsed}%)`), b.exceededPaise ? h('b', { class: 'neg amt' }, 'Over by ' + fmt(b.exceededPaise)) : h('span', { class: 'amt muted' }, fmt(b.remainingPaise) + ' left')));
    return h('div', { class: 'stack' }, ...periods.map((p) => card(`Budget versus actual \u00B7 ${monthName(p.month)}${p.asOf && p.asOf < monthEnd(p.month) ? ' \u00B7 month-to-date as of ' + fdate(p.asOf) : ''}`, p.lines.length ? h('div', { class: 'stack' }, p.lines.map(line)) : empty('\uD83C\uDFAF', 'No budgets set for this month', null, h('a', { class: 'btn sm', href: '#/budgets' }, 'Set budgets')))));
  },
  stmts(r) { return card('Credit card statement report', r.statements.length ? stRows(r.statements) : none('No credit card statements for this selection.')); },
  current(r) {
    const b = r.balance, list = [...b.overdueStatements, ...b.currentMonthStatements];
    return card(`Obligations due in ${monthName(r.to.slice(0, 7))}`, note('Grouped by actual payment due month, not by purchase or statement month. Overdue statements stay here until paid and are counted once.'), list.length ? stRows(list) : empty('🎉', 'Nothing due this month'));
  },
  next(r) { const list = r.balance.nextMonthStatements; return card(`Obligations due in ${monthName(addMonths(r.to.slice(0, 7), 1))}`, note('Includes estimated amounts for open (unbilled) cycles that fall due next month. Only purchases already recorded are included.'), list.length ? stRows(list) : empty('🎉', 'Nothing due next month')); },
  upcoming(r) {
    const all = new Map(); [...r.balance.overdueStatements, ...r.balance.currentMonthStatements, ...r.balance.nextMonthStatements, ...r.statements.filter((v) => v.outstandingPaise > 0)].forEach((v) => all.set(v.key, v));
    const list = [...all.values()].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    return card('Upcoming payment schedule (by due date)', list.length ? h('div', { class: 'list' }, list.map((v) => h('button', { class: 'item', onclick: () => openStatementDetail(v.key, () => {}) }, h('span', { class: 'avatar' }, v.status === 'overdue' ? '⚠️' : '📅'),
      h('div', { class: 'grow' }, h('div', { class: 't' }, `${fdate(v.dueDate)} · ${v.cardName}`), h('div', { class: 's' }, `Statement ${fdate(v.statementDate)} · ${v.basis === 'estimated' ? 'estimated' : 'billed'}`)), h('div', { class: 'right' }, h('div', { class: 'amt t' }, fmt(v.outstandingPaise)), chip(cap(v.status), v.status))))) : empty('🎉', 'No upcoming payments'));
  },
  recurring(r) {
    const list = r.recurring || [];
    if (!list.length) return card('Recurring transactions', none('No recurring payments are paid or scheduled in this period.'), h('div', { class: 'small muted' }, 'Posted payments are ordinary transactions and are already in every total; unpaid scheduled items are never counted as expenses.'));
    return h('div', { class: 'stack' }, h('div', { class: 'alert' }, 'Informational. Posted payments are already in your expense totals; scheduled but unpaid occurrences are not expenses and are not added to any total. An installment keeps its own number (EMI 2/4) whatever period you view.'),
      ...list.map((s) => card(`${s.name}${s.isEmi ? ' \u00B7 EMI' : ''}`,
        h('div', { class: 'row wrap small' }, s.summary.openEnded ? [chip(`${s.summary.paid} paid`, s.summary.paid ? 'paid' : ''), h('span', { class: 'muted' }, 'No end date, so no total is shown')] : [chip(`${s.summary.paid} paid`, 'paid'), chip(`${s.summary.pending} pending`, s.summary.pending ? 'due' : ''), h('span', { class: 'muted' }, `of ${s.summary.total} across the whole schedule`), s.summary.completed ? chip('Completed', 'confirmed') : null]),
        tbl([{ t: 'Scheduled', f: (x) => fdate(x.scheduledDate || x.date) }, { t: 'Recorded', f: (x) => (x.kind === 'paid' ? fdate(x.date) : '') }, { t: 'Installment', f: (x) => x.label || '' }, { t: 'Status', f: (x) => (x.kind === 'paid' ? 'Paid' : x.status === 'skipped' ? 'Skipped (unpaid)' : 'Pending') }, { t: 'Amount', r: true, f: (x) => fmt(x.amountPaise) }],
          [...s.paid.map((p) => ({ ...p, kind: 'paid' })), ...s.pending.map((p) => ({ ...p, kind: 'pending' }))].sort((a, b) => (a.scheduledDate || a.date).localeCompare(b.scheduledDate || b.date))))));
  },
  refunds(r) {
    return card('Refund history', r.refunds.length ? tbl([{ t: 'Refund date', f: (x) => fdate(x.date) }, { t: 'Original expense', f: (x) => `${x.originalDescription || x.subCategory || x.category} (${fdate(x.originalDate)})` }, { t: 'Category', f: (x) => x.category + (x.subCategory ? ' › ' + x.subCategory : '') },
      { t: 'Applied to', f: (x) => x.appliedTo }, { t: 'Amount', r: 1, f: (x) => fmt(x.amountPaise) }], r.refunds, { totals: ['Total refunds', '', '', '', fmt(r.summary.refunds)] }) : none('No refunds in this period.'));
  },
  cash(r) {
    return card('Cash flow (by actual payment date)', note('Credit card purchases do not appear here when they happen — only the later bill payment does.'), r.cashFlow.length ? h('div', { class: 'stack lg' },
      bars(r.cashFlow.map((c) => ({ label: `${c.period} · out ${fmt0(c.outflow)}`, short: c.period.replace('Week of ', '').slice(0, 6), value: c.outflow, color: '#ef4444' })), { height: 150 }),
      line([{ label: 'Closing balance', color: '#4f46e5', points: r.cashFlow.map((c) => ({ label: c.period, short: c.period.slice(0, 6), value: c.closingBalance })) }]),
      tbl([{ t: 'Period', f: (c) => c.period }, { t: 'Inflow', r: 1, f: (c) => fmt(c.inflow) }, { t: 'Outflow', r: 1, f: (c) => fmt(c.outflow) }, { t: 'of which card payments', r: 1, f: (c) => fmt(c.cardPayments) }, { t: 'Net', r: 1, f: (c) => fmt(c.net) }, { t: 'Closing balance', r: 1, f: (c) => fmt(c.closingBalance) }], r.cashFlow)) : none());
  },
  avail(r) {
    const b = r.balance;
    return card(`Available balance · ${monthName(r.to.slice(0, 7))}`, h('div', { class: 'grid cards' }, stat('Actual cash balance', b.actualCashPaise, 1), stat('Current available', b.currentAvailablePaise, 1), stat('Estimated future', b.estimatedFuturePaise, 1)),
      h('div', { style: { marginTop: '12px' } }, b.lines.map((l) => h('div', { class: 'row between', style: { padding: '6px 0', borderBottom: '1px solid var(--border)', fontWeight: l.kind === 'total' ? 700 : 400 } }, h('span', null, l.label), h('span', { class: 'amt ' + (l.paise < 0 ? 'neg' : '') }, fmt(l.paise))))),
      note('Month-end view. Cash is what you really have; available balance also reserves card bills that are due; future balance also reserves next month’s bills. No future income or unknown spending is assumed.'));
  },
};

const crumbs = (parts) => h('div', { class: 'row wrap', style: { fontWeight: 600 } }, parts.flatMap(([t, fn], i) => [i ? h('span', { class: 'muted' }, '›') : null, fn ? h('button', { class: 'btn sm ghost', onclick: fn }, t) : h('span', null, t)]));

function drillTxns(r, d, c) {
  const host = h('div', { class: 'stack' });
  const [from, to] = [r.from, r.to];
  get('/transactions' + qs({ from, to, categoryId: d.cat.categoryId, subCategoryId: d.sub.subCategoryId || undefined, paymentMethodId: P.paymentMethodId, cardId: P.cardId, pageSize: 200 })).then((res) => {
    host.replaceChildren(res.items.length ? h('div', { class: 'list' }, res.items.map((t) => txnRow(t, () => openTxnDetail(t.id, c.reload)))) : none());
  }).catch(fail);
  return card(null, crumbs([['Categories', () => c.setDrill(null)], [d.cat.name, () => c.setDrill({ cat: d.cat })], [d.sub.subCategory]]), h('div', { class: 'row between', style: { margin: '8px 0' } }, h('b', null, `${d.sub.subCategory} transactions`), h('b', { class: 'amt' }, fmt(d.sub.net))), host);
}
