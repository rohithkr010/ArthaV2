// One report model used by the screens, PDF and Excel exports so all totals reconcile.
import * as D from './dates.js';
import { TX } from './snapshot.js';
import { spendEntries, cashEvents, openingCashAt, statements, balances, budgetLines, filterMatches, filterIsEmpty, NO_FILTER } from './ledger.js';
import { accountBalances } from './accounts.js';
import { sumBy, sortBy, groupBy, round1 } from './util.js';
import { recurringInfo, seriesStatus, datesBetween, paidByDate, indexOfDate, totalOf, installmentLabel } from './recurring.js';

export function buckets(from, to, granularity) {
  const res = []; let cur = from;
  while (cur <= to) {
    let end, label;
    switch (granularity) {
      case 'day': end = cur; label = D.fmt(cur, 'dd/MMM/yyyy'); break;
      case 'week': end = D.weekEndOf(cur); label = 'Week of ' + D.fmt(D.weekStartOf(cur), 'dd/MMM'); break;
      case 'year': end = D.iso(D.parse(cur).y, 12, 31); label = String(D.parse(cur).y); break;
      default: end = D.endOfMonth(cur); label = D.fmt(cur, 'MMM yyyy');
    }
    if (end > to) end = to;
    res.push({ label, from: cur, to: end }); cur = D.addDays(end, 1);
  }
  return res;
}

/**
 * Filters (category, sub-category, payment method, card) scope spending, refunds and transactions. Balances, income and card
 * obligations are account-level and are not filtered. Balances are measured at the end of the range's last month.
 */
export function buildReport(s, from, to, filter = NO_FILTER, today, granularity = 'month') {
  if (to < from) throw new Error('End date is before start date.');
  const month = D.monthKey(to);
  const stmts = statements(s, today, D.addDays(D.addMonths(D.endOfMonth(to), 1), 45));
  const bal = balances(s, month, today, stmts);
  const ev = cashEvents(s);

  const allSpend = spendEntries(s);
  const spend = allSpend.filter((e) => e.date >= from && e.date <= to && filterMatches(filter, e));
  const expenses = spend.filter((e) => !e.isRefund), refundEntries = spend.filter((e) => e.isRefund);
  const gross = sumBy(expenses, (e) => e.amountPaise), refunds = sumBy(refundEntries, (e) => e.amountPaise);
  const cardGross = sumBy(expenses.filter((e) => e.cardId != null), (e) => e.amountPaise);

  const incomeTx = s.txns.filter((t) => t.type === TX.income && t.date >= from && t.date <= to);
  const income = sumBy(incomeTx, (t) => t.amountPaise);
  const openingAtFrom = openingCashAt(s, from, ev);
  const rangeEvents = ev.filter((e) => e.date >= from && e.date <= to && e.date >= s.openingFrom());
  let closingAtTo = openingAtFrom + sumBy(rangeEvents, (e) => e.signedPaise);

  const monthFrom = D.parseMonth(month), monthTo = D.endOfMonth(monthFrom);
  const overallB = s.budgets.find((b) => b.month === month && b.scope === 'overall');
  const budgetMonth = overallB ? overallB.amountPaise : null;
  // BUDGET CUTOFF. A budget is a monthly figure, so a short report (a day, a week, a custom range up to a month) measures it MONTH-TO-DATE as of the report's last day:
  // spending after that day is excluded, and spending earlier in the month counts too (not only the report's own days). A week that crosses a month gets one period per
  // month (budgetPeriods). Longer ranges and whole months are unchanged (the whole month of the last day). Live budgets and the dashboard are never affected.
  const shortRange = D.diffDays(to, from) <= 30, budgetCutoff = shortRange && to < monthTo ? to : monthTo;
  const monthSpend = allSpend.filter((e) => e.date >= monthFrom && e.date <= budgetCutoff);
  const overallActual = budgetMonth == null ? null : sumBy(monthSpend, (e) => (e.isRefund ? -e.amountPaise : e.amountPaise));

  let availAtTo = closingAtTo - bal.currentMonthDuesPaise - bal.overdueDuesPaise;
  let futureAtTo = availAtTo - bal.nextMonthDuesPaise;
  if (to === monthTo && from === monthFrom) { closingAtTo = bal.actualCashPaise; availAtTo = bal.currentAvailablePaise; futureAtTo = bal.estimatedFuturePaise; }

  const summary = {
    openingBalance: openingAtFrom, income, grossExpenses: gross, refunds, netExpenses: gross - refunds, directExpenses: gross - cardGross, cardExpenses: cardGross,
    actualCashBalance: closingAtTo, currentMonthDues: bal.currentMonthDuesPaise, overdueDues: bal.overdueDuesPaise, nextMonthDues: bal.nextMonthDuesPaise,
    currentAvailable: availAtTo, estimatedFuture: futureAtTo, budgetedAmount: budgetMonth, remainingBudget: budgetMonth == null ? null : budgetMonth - overallActual,
    transactionCount: expenses.length + refundEntries.length,
  };

  // ---- category / sub-category / payment method groupings ----
  const catBudgets = new Map(s.budgets.filter((b) => b.month === month && b.scope === 'category').map((b) => [b.categoryId ?? 0, b.amountPaise]));
  const monthSpendByCat = new Map(); for (const e of monthSpend) monthSpendByCat.set(e.categoryId ?? 0, (monthSpendByCat.get(e.categoryId ?? 0) ?? 0) + (e.isRefund ? -e.amountPaise : e.amountPaise));
  const pct = (part, whole) => (whole === 0 ? 0 : round1(part * 100 / whole));
  const totalNet = gross - refunds;
  const split = (g) => { const gr = sumBy(g.filter((e) => !e.isRefund), (e) => e.amountPaise), rf = sumBy(g.filter((e) => e.isRefund), (e) => e.amountPaise); return [gr, rf]; };
  const cats = sortBy([...groupBy(spend, (e) => e.categoryId ?? 0)].map(([key, g]) => {
    const [gr, rf] = split(g); const bud = catBudgets.has(key) ? catBudgets.get(key) : null;
    return { categoryId: key, name: key === 0 ? 'Uncategorised' : s.catName(key), count: g.length, gross: gr, refund: rf, net: gr - rf, pctOfTotal: pct(gr - rf, totalNet), budget: bud, remaining: bud == null ? null : bud - (monthSpendByCat.get(key) ?? 0) };
  }), [(c) => c.net, 'desc'], (c) => c.name);

  const catNet = new Map(cats.map((c) => [c.categoryId, c.net]));
  const subs = sortBy([...groupBy(spend, (e) => `${e.categoryId ?? 0}|${e.subCategoryId ?? 0}`)].map(([, g]) => {
    const cat = g[0].categoryId ?? 0, sub = g[0].subCategoryId ?? 0, [gr, rf] = split(g);
    return { categoryId: cat, category: cat === 0 ? 'Uncategorised' : s.catName(cat), subCategoryId: sub, subCategory: sub === 0 ? '(No sub-category)' : s.subName(sub), count: g.length, gross: gr, refund: rf, net: gr - rf, pctOfCategory: pct(gr - rf, catNet.get(cat) ?? 0) };
  }), (r) => r.category, [(r) => r.net, 'desc'], (r) => r.subCategory);

  const fundingSources = sortBy([...groupBy(spend, (e) => e.fundingId ?? 'none')].map(([key, g]) => {
    const [gr, rf] = split(g); const pm = key !== 'none' ? s.pmById.get(key) : null;
    return { fundingSourceId: key === 'none' ? null : key, name: pm?.name ?? 'Unresolved funding source', type: pm?.type ?? '', count: g.length, gross: gr, refund: rf, net: gr - rf };
  }), [(m) => m.net, 'desc']);
  const methods = sortBy([...groupBy(spend, (e) => e.paymentMethodId ?? 'none')].map(([key, g]) => {
    const [gr, rf] = split(g); const pm = key !== 'none' ? s.pmById.get(key) : null;
    return { paymentMethodId: key === 'none' ? null : key, name: pm?.name ?? 'Unknown', type: pm?.type ?? '', count: g.length, gross: gr, refund: rf, net: gr - rf };
  }), [(m) => m.net, 'desc']);

  // ---- statement lookup for traceability ----
  const stmtOfTxn = new Map();
  for (const v of stmts) { for (const id of v.purchaseTxnIds) stmtOfTxn.set(id, v); for (const id of v.refundTxnIds) stmtOfTxn.set(id, v); }

  // ---- transactions: one row per transaction ----
  const spendIds = new Set(spend.map((e) => e.txnId));
  const txRows = [];
  for (const t of sortBy(s.txns.filter((t) => t.date >= from && t.date <= to), (t) => t.date, (t) => t.id)) {
    if ((t.type === TX.expense || t.type === TX.refund) && !spendIds.has(t.id)) continue;
    if ((t.type === TX.income || t.type === TX.transfer) && !filterIsEmpty(filter)) continue;
    const origin = t.type === TX.refund && t.linkedTxnId != null && s.txById.has(t.linkedTxnId) ? s.txById.get(t.linkedTxnId) : t;
    const pmId = t.type === TX.refund ? origin.paymentMethodId : t.paymentMethodId;
    const cid = s.cardIdOfTxn(origin); const card = cid != null && s.cardById.has(cid) ? s.cardById.get(cid).name : '';
    const fid = t.type === TX.income || t.type === TX.transfer ? t.paymentMethodId : s.fundingOf(origin);
    const fundingSource = t.type === TX.income || t.type === TX.transfer ? s.pmName(fid) : fid != null ? s.pmName(fid) : s.isUnresolvedChannel(origin) ? 'Unresolved' : '';
    const sv = stmtOfTxn.get(t.id);
    const status = t.type === TX.income ? 'Received' : t.type === TX.transfer ? 'Transferred' : (t.type === TX.expense && !sv) ? 'Paid' : (t.type === TX.refund && !sv) ? 'Refunded'
      : sv.status[0].toUpperCase() + sv.status.slice(1) + (sv.basis === 'estimated' ? ' (estimated)' : '');
    const rinfo = recurringInfo(s.recurring, t);
    txRows.push({ recurringSeries: rinfo?.series ?? '', recurringLabel: rinfo?.label ?? '', id: t.id, date: t.date, type: t.type, category: s.catName(origin.categoryId), subCategory: s.subName(origin.subCategoryId), description: t.description,
      paymentMethod: t.type === TX.income ? s.pmName(t.paymentMethodId) : s.pmName(pmId), paymentChannel: t.type === TX.income ? s.pmName(t.paymentMethodId) : s.pmName(pmId), fundingSource, creditCard: card, amountPaise: t.amountPaise, linkedTxnId: t.linkedTxnId ?? null,
      statementDate: sv?.statementDate ?? null, dueDate: sv?.dueDate ?? null, paymentStatus: status, notes: t.notes ?? '' });
  }

  const incomes = sortBy(incomeTx, (t) => t.date, (t) => t.id).map((t) => ({ id: t.id, date: t.date, source: t.source ?? '', account: s.pmName(t.paymentMethodId), description: t.description, amountPaise: t.amountPaise, notes: t.notes ?? '' }));

  const refundRows = [];
  for (const t of sortBy(s.txns.filter((t) => t.type === TX.refund && spendIds.has(t.id)), (t) => t.date)) {
    const o = s.txById.get(t.linkedTxnId);
    const cid = s.cardIdOfTxn(o); const cardName = cid != null && s.cardById.has(cid) ? s.cardById.get(cid).name : '';
    const sv = stmtOfTxn.get(t.id);
    refundRows.push({ id: t.id, date: t.date, originalId: o.id, originalDate: o.date, originalDescription: o.description, category: s.catName(o.categoryId), subCategory: s.subName(o.subCategoryId),
      paymentMethod: s.pmName(o.paymentMethodId), creditCard: cardName, amountPaise: t.amountPaise,
      appliedTo: cardName === '' ? `Cash received into ${s.pmName(t.paymentMethodId)}` : `Credit to ${cardName} statement ${sv ? D.fmt(sv.statementDate, 'dd-MMM-yyyy') : ''}`, notes: t.notes ?? '' });
  }

  const payRows = sortBy(s.payments.filter((p) => p.paymentDate >= from && p.paymentDate <= to && (filter.cardId == null || p.cardId === filter.cardId)), (p) => p.paymentDate).map((p) => {
    const v = stmts.find((x) => x.id === p.statementId);
    return { id: p.id, date: p.paymentDate, card: s.cardById.get(p.cardId)?.name ?? '', statementDate: v?.statementDate ?? null, dueDate: v?.dueDate ?? null, amountPaise: p.amountPaise, fromAccount: s.pmName(p.fromPaymentMethodId), notes: p.notes ?? '' };
  });

  // ---- recurring series: what was paid in this period, what is still scheduled but unpaid in it, and (for a finite series) the overall paid / pending count.
  //      Purely informational: posted payments are already ordinary transactions in every total above, and unpaid occurrences are never counted as expenses. ----
  const wantsSeries = (t) => (filter.categoryId == null || t.categoryId === filter.categoryId) && (filter.subCategoryId == null || t.subCategoryId === filter.subCategoryId) && (filter.paymentMethodId == null || t.paymentMethodId === filter.paymentMethodId);
  const recurring = [];
  for (const t of s.recurring.filter(wantsSeries)) {
    const st = seriesStatus(t, s.txns), byDate = paidByDate(t, s.txns), total = totalOf(t), skipped = new Set((t.skipped || []).map((x) => x.date));
    const paidRows = []; for (const [date, tx] of byDate) { if (tx.date >= from && tx.date <= to) paidRows.push({ txnId: tx.id, date: tx.date, scheduledDate: date, amountPaise: tx.amountPaise, label: installmentLabel(t, tx, total), linked: indexOfDate(t, date) >= 0 }); }
    const pendingRows = datesBetween(t, from, to).filter((date) => !byDate.has(date)).map((date) => ({ date, status: skipped.has(date) ? 'skipped' : 'pending', amountPaise: t.amountPaise, index: indexOfDate(t, date), label: t.isEmi && total != null ? ('EMI ' + (indexOfDate(t, date) + 1) + '/' + total) : '' }));
    if (!paidRows.length && !pendingRows.length) continue;
    recurring.push({ id: t.id, name: t.name, type: t.type, isEmi: !!t.isEmi, frequency: t.frequency, amountPaise: t.amountPaise, startDate: t.startDate, endDate: t.endDate ?? null, active: t.active,
      paid: sortBy(paidRows, (x) => x.date), pending: sortBy(pendingRows, (x) => x.date), summary: { total: st.total, paid: st.paid, pending: st.pending, completed: st.completed, openEnded: st.openEnded, unlinked: st.unlinked.length } });
  }

  const budgetPeriods = () => {
    const first = D.monthKey(from), periods = [];
    if (shortRange && first !== month) periods.push({ month: first, from: D.parseMonth(first), asOf: to < D.endOfMonth(D.parseMonth(first)) ? to : D.endOfMonth(D.parseMonth(first)), lines: budgetLines(s, first, D.endOfMonth(D.parseMonth(first))) });
    periods.push({ month, from: monthFrom, asOf: budgetCutoff, lines: budgetLines(s, month, budgetCutoff) }); return periods;
  };
  const nextEnd = D.endOfMonth(D.addMonths(monthFrom, 1));
  const relevant = stmts.filter((v) => (filter.cardId == null || v.cardId === filter.cardId)
    && ((v.statementDate >= from && v.statementDate <= to) || (v.dueDate >= from && v.dueDate <= nextEnd) || (v.outstandingAsOf(D.endOfMonth(to)) > 0 && v.dueDate < from)));

  // ---- time series ----
  const bks = buckets(from, to, granularity);
  const trend = bks.map((b) => {
    const es = spend.filter((e) => e.date >= b.from && e.date <= b.to); const [g, r] = split(es);
    return { period: b.label, from: b.from, to: b.to, gross: g, refund: r, net: g - r, count: es.length };
  });
  let running = openingAtFrom; const cash = [];
  for (const b of bks) {
    const es = rangeEvents.filter((e) => e.date >= b.from && e.date <= b.to);
    const inflow = sumBy(es.filter((e) => e.signedPaise > 0), (e) => e.signedPaise), outflow = -sumBy(es.filter((e) => e.signedPaise < 0), (e) => e.signedPaise);
    const cp = -sumBy(es.filter((e) => e.kind === 'card_payment'), (e) => e.signedPaise);
    running += inflow - outflow;
    cash.push({ period: b.label, from: b.from, to: b.to, inflow, outflow, cardPayments: cp, net: inflow - outflow, closingBalance: running });
  }

  const ft = [];
  if (filter.categoryId != null) ft.push('Category: ' + s.catName(filter.categoryId));
  if (filter.subCategoryId != null) ft.push('Sub-category: ' + s.subName(filter.subCategoryId));
  if (filter.paymentMethodId != null) ft.push('Payment method: ' + s.pmName(filter.paymentMethodId));
  if (filter.fundingSourceId != null) ft.push('Funding source: ' + s.pmName(filter.fundingSourceId));
  if (filter.paymentType) ft.push('Payment type: ' + filter.paymentType);
  if (filter.cardId != null) ft.push('Credit card: ' + (s.cardById.get(filter.cardId)?.name ?? '?'));

  return { from, to, generatedOn: today, filter, filterText: ft.length ? ft.join('; ') : 'None', granularity, summary, balance: bal, categories: cats, subCategories: subs, methods, fundingSources, accounts: accountBalances(s, to > today ? today : to, { from }),
    transactions: txRows, recurring: sortBy(recurring, (r) => r.name), incomes, refunds: refundRows, cardPayments: payRows, statements: relevant, budgets: budgetLines(s, month, budgetCutoff), budgetAsOf: budgetCutoff, budgetPeriods: budgetPeriods(), cashFlow: cash, trend };
}
