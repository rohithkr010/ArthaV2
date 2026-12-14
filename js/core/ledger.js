// Spending, cash-flow and balance calculations. Every number shown anywhere is derived from these functions.
import * as D from './dates.js';
import { TX } from './snapshot.js';
import { buildStatements } from './billing.js';
import { sumBy, sortBy, round1 } from './util.js';

export const NO_FILTER = { categoryId: null, subCategoryId: null, paymentMethodId: null, cardId: null, fundingSourceId: null, paymentType: null };
export const filterIsEmpty = (f) => f.categoryId == null && f.subCategoryId == null && f.paymentMethodId == null && f.cardId == null && f.fundingSourceId == null && !f.paymentType;
/** Filters: payment CHANNEL / method, actual FUNDING SOURCE (any bank account, card...), payment TYPE (upi, cash, bank, ...) and individual credit card. */
export const filterMatches = (f, e) => (f.categoryId == null || e.categoryId === f.categoryId) && (f.subCategoryId == null || e.subCategoryId === f.subCategoryId)
  && (f.paymentMethodId == null || e.paymentMethodId === f.paymentMethodId) && (f.cardId == null || e.cardId === f.cardId)
  && (f.fundingSourceId == null || e.fundingId === f.fundingSourceId) && (!f.paymentType || e.paymentType === f.paymentType);

/** Expenses and refunds as spending lines. A refund inherits category, sub-category and payment method from its original expense. */
export function spendEntries(s) {
  const res = [];
  for (const t of s.txns) {
    if (t.type === TX.expense) res.push({ txnId: t.id, date: t.date, isRefund: false, categoryId: t.categoryId, subCategoryId: t.subCategoryId, paymentMethodId: t.paymentMethodId, fundingId: s.fundingOf(t), paymentType: s.pmById.get(t.paymentMethodId)?.type ?? '', cardId: s.cardIdOfTxn(t), amountPaise: t.amountPaise });
    else if (t.type === TX.refund && t.linkedTxnId != null && s.txById.has(t.linkedTxnId)) {
      const o = s.txById.get(t.linkedTxnId);
      res.push({ txnId: t.id, date: t.date, isRefund: true, categoryId: o.categoryId, subCategoryId: o.subCategoryId, paymentMethodId: o.paymentMethodId, fundingId: s.fundingOf(o), paymentType: s.pmById.get(o.paymentMethodId)?.type ?? '', cardId: s.cardIdOfTxn(o), amountPaise: t.amountPaise });
    }
  }
  return res;
}

/** Real cash movements. Credit card purchases are NOT cash events; only the later card payment is. Transfers and card refunds are neutral. */
export function cashEvents(s) {
  const ev = [];
  for (const t of s.txns) {
    if (t.type === TX.income) ev.push({ date: t.date, kind: 'income', signedPaise: t.amountPaise, refId: t.id, description: t.description });
    else if (t.type === TX.expense && !s.isCardTxn(t)) ev.push({ date: t.date, kind: 'direct_expense', signedPaise: -t.amountPaise, refId: t.id, description: t.description });
    else if (t.type === TX.refund && t.linkedTxnId != null && s.txById.has(t.linkedTxnId) && !s.isCardTxn(s.txById.get(t.linkedTxnId)))
      ev.push({ date: t.date, kind: 'direct_refund', signedPaise: t.amountPaise, refId: t.id, description: t.description });
  }
  for (const p of s.payments) ev.push({ date: p.paymentDate, kind: 'card_payment', signedPaise: -p.amountPaise, refId: p.id, description: 'Credit card payment' });
  return ev;
}

/** Opening cash for a date: the opening balance plus every cash movement from its effective month up to (not including) that date. */
export function openingCashAt(s, date, events) {
  const start = s.openingFrom();
  if (date < start) return 0;
  events ??= cashEvents(s);
  return s.openingTotalPaise + sumBy(events.filter((e) => e.date >= start && e.date < date), (e) => e.signedPaise);
}

export const statements = (s, today, horizon) => buildStatements(s, today, horizon ?? D.addDays(today, 75));

/** Opening, actual cash, current available and estimated future balances for a calendar month, with a transparent breakdown. */
export function balances(s, month, today, stmts) {
  const from = D.parseMonth(month), to = D.endOfMonth(from), nextMonth = D.monthKey(D.addMonths(from, 1));
  const ev = cashEvents(s);
  stmts ??= statements(s, today, D.addDays(D.addMonths(to, 1), 45));
  const opening = openingCashAt(s, from, ev), start = s.openingFrom();
  const inMonth = ev.filter((e) => e.date >= from && e.date <= to && e.date >= start);
  const sum = (k) => sumBy(inMonth.filter((e) => e.kind === k), (e) => e.signedPaise);
  const income = sum('income'), refunds = sum('direct_refund'), direct = -sum('direct_expense'), cardPay = -sum('card_payment');
  const actual = opening + income + refunds - direct - cardPay;

  // Obligations are grouped by their real payment due month and measured as outstanding at the end of the selected month.
  const current = stmts.filter((v) => v.dueMonth === month && v.outstandingAsOf(to) > 0);
  const overdue = stmts.filter((v) => v.dueDate < from && v.outstandingAsOf(to) > 0);
  const next = stmts.filter((v) => v.dueMonth === nextMonth && v.outstandingAsOf(to) > 0);
  const cur = sumBy(current, (v) => v.outstandingAsOf(to)), od = sumBy(overdue, (v) => v.outstandingAsOf(to)), nx = sumBy(next, (v) => v.outstandingAsOf(to));
  const avail = actual - cur - od, future = avail - nx;
  return {
    month, openingCashPaise: opening, incomePaise: income, directRefundsPaise: refunds, directExpensesPaise: direct, cardPaymentsPaise: cardPay,
    actualCashPaise: actual, currentMonthDuesPaise: cur, overdueDuesPaise: od, nextMonthDuesPaise: nx, currentAvailablePaise: avail, estimatedFuturePaise: future,
    currentMonthStatements: current, overdueStatements: overdue, nextMonthStatements: next,
    lines: [
      { label: 'Opening cash balance (carried forward)', paise: opening, kind: 'base' },
      { label: '+ Income and credits', paise: income, kind: 'plus' },
      { label: '+ Refunds received on direct expenses', paise: refunds, kind: 'plus' },
      { label: '− Direct expenses', paise: -direct, kind: 'minus' },
      { label: '− Credit card payments made', paise: -cardPay, kind: 'minus' },
      { label: '= Actual cash balance', paise: actual, kind: 'total' },
      { label: '− Overdue card obligations (unpaid)', paise: -od, kind: 'minus' },
      { label: '− Card obligations due this month (unpaid)', paise: -cur, kind: 'minus' },
      { label: '= Current available balance', paise: avail, kind: 'total' },
      { label: '− Card obligations due next month', paise: -nx, kind: 'minus' },
      { label: '= Estimated future balance', paise: future, kind: 'total' },
    ],
  };
}

/** Budget usage for a month. cutoff (optional, inclusive) measures month-to-date: only spending up to that day counts. Without it the whole month counts (the live budget screens). */
export function budgetLines(s, month, cutoff = null) {
  const from = D.parseMonth(month), full = D.endOfMonth(from), to = cutoff && cutoff < full ? cutoff : full;
  const spend = spendEntries(s).filter((e) => e.date >= from && e.date <= to);
  const net = (es) => sumBy(es, (e) => (e.isRefund ? -e.amountPaise : e.amountPaise));
  const lines = [];
  for (const b of s.budgets.filter((x) => x.month === month)) {
    let actual, name, parent = null;
    if (b.scope === 'overall') { actual = net(spend); name = 'Overall'; }
    else if (b.scope === 'category') { actual = net(spend.filter((e) => e.categoryId === b.categoryId)); name = s.catName(b.categoryId); }
    else { actual = net(spend.filter((e) => e.subCategoryId === b.subCategoryId)); name = s.subName(b.subCategoryId); const sc = s.subById.get(b.subCategoryId ?? 0); parent = sc ? s.catName(sc.categoryId) : null; }
    const pct = b.amountPaise > 0 ? round1(actual * 100 / b.amountPaise) : 0;
    const level = actual > b.amountPaise ? 'over' : pct >= s.settings.warnPercent ? 'warn' : 'ok';
    lines.push({ scope: b.scope, categoryId: b.categoryId ?? null, subCategoryId: b.subCategoryId ?? null, name, parentName: parent, budgetPaise: b.amountPaise, actualPaise: actual,
      remainingPaise: b.amountPaise - actual, percentUsed: pct, exceededPaise: Math.max(0, actual - b.amountPaise), level });
  }
  return sortBy(lines, (l) => (l.scope === 'overall' ? 0 : l.scope === 'category' ? 1 : 2), (l) => l.parentName ?? '', (l) => l.name);
}
