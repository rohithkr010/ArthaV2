// The credit card billing cycle engine. Pure functions: no I/O, no clock access (today is always passed in).
import * as D from './dates.js';
import { PM, TX, ST } from './snapshot.js';
import { sumBy, sortBy } from './util.js';

export const statementDate = (c, y, m) => D.clamp(y, m, c.statementDay);
/** First statement date on or after d. */
export function nextStatementOnOrAfter(c, d) {
  const { y, m } = D.parse(d); const s = statementDate(c, y, m);
  if (s >= d) return s;
  const n = D.addMonths(D.firstOfMonth(d), 1), p = D.parse(n); return statementDate(c, p.y, p.m);
}
/** Last statement date strictly before d. */
export function prevStatementBefore(c, d) {
  const { y, m } = D.parse(d); const s = statementDate(c, y, m);
  if (s < d) return s;
  const n = D.addMonths(D.firstOfMonth(d), -1), p = D.parse(n); return statementDate(c, p.y, p.m);
}
/** Payment due date: the due day in the same (offset 0) or following (offset 1) month; missing days use the last valid day. */
export function dueDate(c, stmtDate) {
  const { y, m } = D.parse(D.addMonths(D.firstOfMonth(stmtDate), c.dueMonthOffset));
  return D.clamp(y, m, c.dueDay);
}
export function cycleFor(c, d) {
  const end = nextStatementOnOrAfter(c, d);
  return { start: D.addDays(prevStatementBefore(c, end), 1), end, due: dueDate(c, end) };
}
const virt = (card, start, end) => ({ rowId: null, cardId: card.id, start, end, due: dueDate(card, end), amountOverride: null, confirmed: false, manual: false });
const fromRow = (r) => ({ rowId: r.id, cardId: r.cardId, start: r.cycleStart, end: r.cycleEnd, due: r.dueDate, amountOverride: r.amountOverridePaise ?? null, confirmed: !!r.confirmed, manual: !!r.manualOverride });

/** A contiguous chain of cycles covering [from, to]. Persisted rows keep their frozen boundaries; gaps and the ends are generated. */
export function buildCycles(card, persisted, from, to) {
  const rows = sortBy(persisted.filter((r) => r.cardId === card.id), (r) => r.cycleStart);
  const res = [];
  if (rows.length === 0) {
    let s = D.addDays(prevStatementBefore(card, from), 1);
    for (;;) { const e = nextStatementOnOrAfter(card, s); res.push(virt(card, s, e)); if (e >= to) break; s = D.addDays(e, 1); }
    return res;
  }
  const back = []; let curStart = rows[0].cycleStart;
  while (from < curStart) {
    const e = D.addDays(curStart, -1), s = D.addDays(prevStatementBefore(card, e), 1);
    back.push(virt(card, s, e)); curStart = s;
  }
  back.reverse(); res.push(...back);
  for (let i = 0; i < rows.length; i++) {
    res.push(fromRow(rows[i]));
    let cur = D.addDays(rows[i].cycleEnd, 1);
    if (i + 1 < rows.length) {
      const nextStart = rows[i + 1].cycleStart;
      while (cur < nextStart) {
        let e = nextStatementOnOrAfter(card, cur);
        if (e >= nextStart) e = D.addDays(nextStart, -1);
        res.push(virt(card, cur, e)); cur = D.addDays(e, 1);
      }
    } else {
      while (res[res.length - 1].end < to) { const e = nextStatementOnOrAfter(card, cur); res.push(virt(card, cur, e)); cur = D.addDays(e, 1); }
    }
  }
  return res;
}

export function validateConfig(statementDay, dueDay, dueMonthOffset) {
  if (!Number.isInteger(statementDay) || statementDay < 1 || statementDay > 31) return 'Statement day must be between 1 and 31.';
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) return 'Payment due day must be between 1 and 31.';
  if (dueMonthOffset !== 0 && dueMonthOffset !== 1) return 'Due month offset must be 0 (same month) or 1 (following month).';
  if (dueMonthOffset === 0 && dueDay <= statementDay) return 'For same-month payment the due day must be after the statement day.';
  return null;
}

export class StatementView {
  constructor(o) {
    Object.assign(this, o);
    this.dueMonth = D.monthKey(this.dueDate);
    this.amountPaise = this.overridePaise ?? this.calculatedPaise;
    this.basis = this.bankConfirmed ? 'confirmed' : this.billed ? 'billed' : 'estimated';
    this.paidPaise = sumBy(this.payments, (p) => p.amountPaise);
    this.outstandingPaise = this.outstandingAsOf('9999-12-31');
    this.status = !this.billed ? ST.unbilled : this.outstandingPaise <= 0 ? ST.paid : this.dueDate < this.today ? ST.overdue
      : this.dueDate <= D.addDays(this.today, this.dueSoonDays) ? ST.due : ST.upcoming;
  }
  outstandingAsOf(asOf) { return Math.max(0, this.amountPaise - sumBy(this.payments.filter((p) => p.paymentDate <= asOf), (p) => p.amountPaise)); }
}

/**
 * Statements for every card. Purchases go to the cycle containing their transaction date. A refund of a card purchase credits the cycle
 * containing its posting date; if that statement is already fully paid the credit is carried into the next cycle instead, so historical
 * payments are never rewritten. Credit larger than a statement carries forward too.
 */
export function buildStatements(s, today, horizon) {
  const all = [];
  for (const card of s.cards) {
    const pmIds = new Set(s.paymentMethods.filter((p) => p.cardId === card.id && p.type === PM.credit).map((p) => p.id));
    const purchases = s.txns.filter((t) => t.type === TX.expense && t.paymentMethodId != null && pmIds.has(t.paymentMethodId));
    const refunds = s.txns.filter((t) => { if (t.type !== TX.refund || t.linkedTxnId == null) return false; const o = s.txById.get(t.linkedTxnId); return o && o.paymentMethodId != null && pmIds.has(o.paymentMethodId); });
    const persisted = s.statementRows.filter((r) => r.cardId === card.id);
    if (!purchases.length && !refunds.length && !persisted.length) continue;

    const dates = [...purchases.map((t) => t.date), ...refunds.map((t) => t.date), ...persisted.map((r) => r.cycleStart)];
    const from = dates.reduce((a, b) => (a < b ? a : b)), maxd = dates.reduce((a, b) => (a > b ? a : b));
    const to = horizon > maxd ? horizon : maxd;
    const cycles = buildCycles(card, s.statementRows, from, to);

    let carry = 0, carryIds = [];
    for (const c of cycles) {
      const pur = purchases.filter((t) => t.date >= c.start && t.date <= c.end);
      const refs = refunds.filter((t) => t.date >= c.start && t.date <= c.end);
      const pays = c.rowId != null ? sortBy(s.payments.filter((p) => p.statementId === c.rowId), (p) => p.paymentDate) : [];
      const purSum = sumBy(pur, (t) => t.amountPaise), refSum = sumBy(refs, (t) => t.amountPaise), paid = sumBy(pays, (p) => p.amountPaise);
      const billed = c.end <= today;
      const carryIn = carry, carryInIds = carryIds;
      const late = billed && paid > 0 && paid >= purSum - carryIn;
      const applied = late ? 0 : refSum;
      const net = purSum - carryIn - applied;
      const calc = Math.max(0, net);
      carry = Math.max(0, -net) + (late ? refSum : 0);
      carryIds = carry > 0 ? [...new Set([...carryInIds, ...refs.map((t) => t.id)])] : [];

      const active = pur.length || refs.length || pays.length || carryIn > 0 || c.amountOverride != null || c.manual;
      if (!active) continue;
      all.push(new StatementView({
        id: c.rowId, key: c.rowId != null ? `s${c.rowId}` : `v${card.id}-${c.end.replaceAll('-', '')}`,
        cardId: card.id, cardName: card.name, cycleStart: c.start, statementDate: c.end, dueDate: c.due,
        purchasesPaise: purSum, refundCreditsPaise: purSum - calc, calculatedPaise: calc, overridePaise: c.amountOverride,
        creditCarriedOutPaise: carry, billed, bankConfirmed: c.confirmed, manualOverride: c.manual, payments: pays,
        purchaseTxnIds: pur.map((t) => t.id), refundTxnIds: [...new Set([...(late ? [] : refs.map((t) => t.id)), ...carryInIds])],
        today, dueSoonDays: s.settings.dueSoonDays,
      }));
    }
  }
  return sortBy(all, (v) => v.dueDate, (v) => v.cardName);
}

/** Closed cycles (statement date passed) not yet persisted. Persisting them freezes their boundaries. */
export function materializableCycles(s, today) {
  const res = [];
  for (const card of s.cards) {
    const pmIds = new Set(s.paymentMethods.filter((p) => p.cardId === card.id).map((p) => p.id));
    const dates = s.txns.filter((t) => (t.type === TX.expense && t.paymentMethodId != null && pmIds.has(t.paymentMethodId))
      || (t.type === TX.refund && t.linkedTxnId != null && (() => { const o = s.txById.get(t.linkedTxnId); return o && o.paymentMethodId != null && pmIds.has(o.paymentMethodId); })())).map((t) => t.date);
    if (!dates.length) continue;
    const cycles = buildCycles(card, s.statementRows, dates.reduce((a, b) => (a < b ? a : b)), today);
    res.push(...cycles.filter((c) => c.rowId == null && c.end <= today));
  }
  return res;
}
