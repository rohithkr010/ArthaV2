// Individual account balances (bank accounts and cash). Balances follow the ACTUAL FUNDING SOURCE, never the payment channel:
//   * a UPI / Tap & Pay payment hits the bank account (or debit card's linked bank) that funds it; a credit-card-funded one is a card liability
//   * a credit card purchase does not touch any account until the card BILL is paid; the bill payment reduces the account it was paid from
//   * transfers move money between accounts and are neither income nor expense
//
// OPENING BALANCES. Every bank / cash account has its own, independent opening balance. The consolidated opening balance is always
//   (sum of the accounts' opening balances) + (genuine legacy opening funds that were never allocated to an account)
// and is computed once, in Snapshot (openingTotalPaise). Setting one account's opening never changes another account.
//
// "UNASSIGNED" holds ONLY genuine records that cannot be attributed to an account: legacy opening funds not yet allocated, and historical
// UPI / Tap & Pay payments (or other records) with no identifiable funding source. It is never produced by comparing totals, so entering
// account openings that add up to more than some earlier figure cannot create a negative Unassigned amount. Genuine negative amounts stay visible.
//
// MONTH VIEW. With { from } the rows describe one period: Opening = the balance carried forward from the previous period (the account's initial
// opening plus everything that happened between the opening's effective month and `from`); the other columns cover from..asOf.
import { PM, TX } from './snapshot.js';
import { sumBy } from './util.js';

export const isAccountType = (t) => t === PM.bank || t === PM.cash;

/** Every dated cash movement and the account it belongs to (null = cannot be attributed). kind: credits | debits | tin | tout. */
function forEachMovement(s, fn) {
  for (const t of s.txns) {
    if (t.type === TX.income) fn(t.date, s.accountOfPm(t.paymentMethodId), 'credits', t.amountPaise);
    else if (t.type === TX.expense) { if (!s.isCardTxn(t)) fn(t.date, s.accountOfTxn(t), 'debits', t.amountPaise); }
    else if (t.type === TX.refund) { const o = t.linkedTxnId != null ? s.txById.get(t.linkedTxnId) : null; if (o && !s.isCardTxn(o)) fn(t.date, s.accountOfPm(t.paymentMethodId), 'credits', t.amountPaise); }
    else if (t.type === TX.transfer) { fn(t.date, s.accountOfPm(t.paymentMethodId), 'tout', t.amountPaise); fn(t.date, s.accountOfPm(t.toPaymentMethodId), 'tin', t.amountPaise); }
  }
  for (const p of s.payments) fn(p.paymentDate, s.accountOfPm(p.fromPaymentMethodId), 'debits', p.amountPaise);   // card bill settlements
}

/**
 * The lowest END-OF-DAY balance one account reaches from `from` onward (what can still be spent from that date without ever going below zero).
 * Each account is judged on its own: other accounts' money never covers it. Its opening balance counts from the opening month and may itself be negative.
 */
export function minBalanceFrom(s, accountId, from) {
  const start = s.openingFrom(), acct = s.pmById.get(accountId); if (!acct) return 0;
  const at = from > start ? from : start, byDay = new Map();
  forEachMovement(s, (date, id, kind, paise) => { if (id === accountId && date >= start) byDay.set(date, (byDay.get(date) ?? 0) + (kind === 'credits' || kind === 'tin' ? paise : -paise)); });
  let running = acct.openingPaise || 0, lowest = null;
  for (const day of [...byDay.keys()].sort()) { if (day > at) break; running += byDay.get(day); }          // the balance at the end of `at`
  lowest = running;
  for (const day of [...byDay.keys()].sort()) if (day > at) { running += byDay.get(day); if (running < lowest) lowest = running; }
  return lowest;
}

export function accountBalances(s, asOf, { from = null } = {}) {
  const start = s.openingFrom();
  const accounts = s.paymentMethods.filter((p) => isAccountType(p.type));
  const rangeFrom = from && from > start ? from : start;
  const blank = () => ({ credits: 0, debits: 0, tin: 0, tout: 0 });
  const acc = new Map(accounts.map((a) => [a.id, { pre: blank(), cur: blank() }])); const un = { pre: blank(), cur: blank() };
  // every movement lands in exactly one bucket: an account's, or Unassigned when it cannot be attributed
  const bucket = (id, date) => { const b = id != null && acc.has(id) ? acc.get(id) : un; return date < rangeFrom ? b.pre : b.cur; };
  const inRange = (d) => d >= start && d <= asOf;

  const field = { credits: 'credits', debits: 'debits', tin: 'tin', tout: 'tout' };
  forEachMovement(s, (date, id, kind, paise) => { if (inRange(date)) bucket(id, date)[field[kind]] += paise; });

  const net = (o) => o.credits - o.debits + o.tin - o.tout;
  // a period that ends before the opening balances take effect has no opening (the ledger agrees: cash before the opening month is 0)
  const live = asOf >= start;
  const row = (name, b, initial, extra = {}) => {
    const opening = live ? initial + net(b.pre) : 0, o = b.cur;
    return { ...extra, name, initialOpeningPaise: initial, openingPaise: opening, creditsPaise: o.credits, debitsPaise: o.debits, transfersInPaise: o.tin, transfersOutPaise: o.tout, balancePaise: opening + net(o) };
  };
  const rows = accounts.map((a) => row(a.name, acc.get(a.id), a.openingPaise || 0, { id: a.id, type: a.type, bank: a.bank || '', active: a.active }))
    .filter((r) => r.active || r.balancePaise !== 0 || r.openingPaise !== 0 || r.creditsPaise || r.debitsPaise || r.transfersInPaise || r.transfersOutPaise);
  const unassigned = row('Unassigned', un, s.legacyOpeningPaise, { id: null, type: 'unassigned', unassigned: true });
  const total = sumBy(rows, (r) => r.balancePaise) + unassigned.balancePaise;
  const hasUnassigned = ['balancePaise', 'openingPaise', 'creditsPaise', 'debitsPaise', 'transfersInPaise', 'transfersOutPaise'].some((k) => unassigned[k] !== 0);
  return { asOf, from: rangeFrom, rows, unassigned, totalPaise: total, hasUnassigned,
    openingTotalPaise: sumBy(rows, (r) => r.openingPaise) + unassigned.openingPaise, legacyOpeningPaise: s.legacyOpeningPaise };
}
