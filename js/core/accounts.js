// Individual account balances (bank accounts and cash). Balances follow the ACTUAL FUNDING SOURCE, never the payment channel:
//   * a UPI / Tap & Pay payment hits the bank account (or debit card's linked bank) that funds it; a credit-card-funded one is a card liability
//   * a credit card purchase does not touch any account until the card BILL is paid; the bill payment reduces the account it was paid from
//   * transfers move money between accounts and are neither income nor expense
// Historical channel payments with no funding source cannot be attributed to an account; they (and the part of the original opening balance
// that has not been allocated to an account) are shown in an explicit "Unassigned" line so that everything reconciles with the overall actual cash balance.
import { PM, TX } from './snapshot.js';
import { sumBy } from './util.js';

export const isAccountType = (t) => t === PM.bank || t === PM.cash;

export function accountBalances(s, asOf) {
  const start = s.openingFrom();
  const accounts = s.paymentMethods.filter((p) => isAccountType(p.type));
  const blank = () => ({ credits: 0, debits: 0, tin: 0, tout: 0 });
  const acc = new Map(accounts.map((a) => [a.id, blank()])); const un = blank();
  const bucket = (id) => (id != null && acc.has(id) ? acc.get(id) : un);
  const inRange = (d) => d >= start && d <= asOf;

  for (const t of s.txns) {
    if (!inRange(t.date)) continue;
    if (t.type === TX.income) bucket(s.accountOfPm(t.paymentMethodId)).credits += t.amountPaise;
    else if (t.type === TX.expense) { if (!s.isCardTxn(t)) bucket(s.accountOfTxn(t)).debits += t.amountPaise; }
    else if (t.type === TX.refund) { const o = t.linkedTxnId != null ? s.txById.get(t.linkedTxnId) : null; if (o && !s.isCardTxn(o)) bucket(s.accountOfPm(t.paymentMethodId)).credits += t.amountPaise; }
    else if (t.type === TX.transfer) { bucket(s.accountOfPm(t.paymentMethodId)).tout += t.amountPaise; bucket(s.accountOfPm(t.toPaymentMethodId)).tin += t.amountPaise; }
  }
  for (const p of s.payments) if (inRange(p.paymentDate)) bucket(s.accountOfPm(p.fromPaymentMethodId)).debits += p.amountPaise;   // card bill settlements

  const row = (name, o, opening, extra = {}) => ({ ...extra, name, openingPaise: opening, creditsPaise: o.credits, debitsPaise: o.debits, transfersInPaise: o.tin, transfersOutPaise: o.tout,
    balancePaise: opening + o.credits - o.debits + o.tin - o.tout });
  const rows = accounts.map((a) => row(a.name, acc.get(a.id), a.openingPaise || 0, { id: a.id, type: a.type, bank: a.bank || '', active: a.active }))
    .filter((r) => r.active || r.balancePaise !== 0 || r.creditsPaise || r.debitsPaise || r.transfersInPaise || r.transfersOutPaise);
  const allocated = sumBy(accounts, (a) => a.openingPaise || 0);
  const unassigned = row('Unassigned', un, s.opening.amountPaise - allocated, { id: null, type: 'unassigned', unassigned: true });
  const total = sumBy(rows, (r) => r.balancePaise) + unassigned.balancePaise;
  return { asOf, rows, unassigned, totalPaise: total, unallocatedOpeningPaise: unassigned.openingPaise,
    hasUnassigned: unassigned.balancePaise !== 0 || unassigned.creditsPaise !== 0 || unassigned.debitsPaise !== 0 || unassigned.transfersInPaise !== 0 || unassigned.transfersOutPaise !== 0 || unassigned.openingPaise !== 0 };
}