// All state-changing business operations (a port of the validated server-side service layer). Each function receives the store's
// data object and throws ApiException on invalid input; Store.mutate() makes the whole call atomic.
import * as D from '../core/dates.js';
import * as Money from '../core/money.js';
import { Snapshot, PM, PM_ALL, TX, NO_OPENING, FUNDING_TYPES, CHANNEL_TYPES } from '../core/snapshot.js';
import { buildStatements, materializableCycles, validateConfig } from '../core/billing.js';
import { fail, bad } from '../core/errors.js';
import { sumBy, sortBy } from '../core/util.js';
import { minBalanceFrom } from '../core/accounts.js';

export const MAX_PAISE = 100_000_000_000_00; // ₹1,000 crore sanity cap
const now = () => new Date().toISOString();
const COLOR = /^#[0-9a-fA-F]{6}$/;

export const snap = (d) => new Snapshot({
  categories: sortBy(d.categories, (c) => c.sortOrder, (c) => c.name), subCategories: sortBy(d.subCategories, (c) => c.name),
  paymentMethods: sortBy(d.paymentMethods, (p) => p.name), cards: sortBy(d.cards, (c) => c.name), txns: sortBy(d.txns, (t) => t.date, (t) => t.id),
  statementRows: sortBy(d.statementRows, (r) => r.cardId, (r) => r.cycleStart), payments: sortBy(d.payments, (p) => p.paymentDate, (p) => p.id),
  budgets: d.budgets, opening: d.opening || NO_OPENING, recurring: d.recurring,
  settings: { warnPercent: d.settings.warnPercent ?? 80, dueSoonDays: d.settings.dueSoonDays ?? 7 },
});

// ---------- helpers ----------
function parseDate(s, field) {
  if (!D.isDate(s)) throw bad(`${field} must be a valid date (YYYY-MM-DD).`);
  const y = D.parse(s).y; if (y < 2000 || y > 2100) throw bad(`${field} must be a valid date (YYYY-MM-DD).`);
  return s;
}
function text(s, field, max, required = false) {
  s = (s ?? '').toString().trim();
  if (required && s.length === 0) throw bad(`${field} is required.`);
  if (s.length > max) throw bad(`${field} must be at most ${max} characters.`);
  return s;
}
function amountOf(a, field = 'Amount') {
  if (!Number.isInteger(a) || a <= 0) throw bad(`${field} must be greater than zero.`);
  if (a > MAX_PAISE) throw bad(`${field} is too large.`);
  return a;
}
const color = (c) => (!c || !String(c).trim() ? null : COLOR.test(String(c).trim()) ? String(c).trim() : (() => { throw bad('Colour must be like #1a2b3c.'); })());
const icon = (i) => (!i || !String(i).trim() ? null : String(i).trim().length <= 16 ? String(i).trim() : (() => { throw bad('Icon is too long.'); })());
const idOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

// ---------- audit trail ----------
const plain = (o) => (o ? JSON.parse(JSON.stringify(o)) : null);
/** Every create / change / delete of a transaction is recorded with the original and updated values. History never feeds a calculation. */
export function audit(store, d, action, txnId, before, after, note) {
  d.audit.push({ id: store.nextId('audit'), txnId, action, at: now(), before: plain(before), after: plain(after), ...(note ? { note } : {}) });
}
const isAcct = (m) => m.type === PM.bank || m.type === PM.cash;

// ---------- transactions ----------
/**
 * Balance guard. An expense (or the sending side of a transfer) is judged against the ONE account it is paid from; every account stands alone, so
 * money in another account never covers it. The change is refused when it would make that account's end-of-day balance negative on any day from the
 * entry's date onward, or make an already negative balance deeper. An account that is exactly at zero therefore accepts no expense, a negative
 * account accepts none until income or an incoming transfer lifts it, and an edit that does not make things worse (a description, a lower amount)
 * is always accepted. Credit card purchases are liabilities, not account debits, so they are never checked here. Opening balances are
 * configuration and may be negative; they are not checked. Nothing is written before this passes.
 */
function guardBalance(s, d, store, probe, existing, opts) {
  if (opts?.skipBalanceCheck || store?.enforceBalance === false) return;
  const pay = probe.type === 'payment';                                   // a credit card bill paid from an account
  if (!pay && probe.type !== TX.expense && probe.type !== TX.transfer) return;
  if (probe.type === TX.expense && s.isCardTxn(probe)) return;
  const acct = pay ? s.accountOfPm(probe.fromPaymentMethodId) : probe.type === TX.transfer ? s.accountOfPm(probe.paymentMethodId) : s.accountOfTxn(probe);
  if (acct == null) return;
  const list = pay ? d.payments : d.txns, id = existing ? existing.id : -1;
  const next = pay ? { id, paymentDate: probe.date, amountPaise: probe.amountPaise, fromPaymentMethodId: probe.fromPaymentMethodId } : { ...probe, id };
  const withNext = (rows) => (existing ? rows.map((x) => (x.id === existing.id ? { ...x, ...next } : x)) : [...rows, next]);
  const key = pay ? 'payments' : 'txns';
  const before = minBalanceFrom(s, acct, probe.date);
  const after = minBalanceFrom(snap({ ...d, [key]: withNext(list) }), acct, probe.date);
  if (after >= 0 || after >= before) return;
  const available = existing ? minBalanceFrom(snap({ ...d, [key]: list.filter((x) => x.id !== existing.id) }), acct, probe.date) : before;   // what the account has without this entry
  throw bad(`Insufficient balance in ${s.pmName(acct)}. Available: ${Money.format(available)}. ${pay ? 'Payment' : probe.type === TX.transfer ? 'Transfer' : 'Expense'}: ${Money.format(probe.amountPaise)}.`, 'insufficient_balance');
}export function saveTxn(store, d, id, i, opts = {}) {
  const s = snap(d);
  let existing = null;
  if (id != null) { existing = s.txById.get(id); if (!existing) throw fail(404, 'not_found', 'Transaction not found.'); }
  if (!existing && i.clientRequestId && String(i.clientRequestId).trim()) {
    const dup = d.txns.find((t) => t.clientRequestId === String(i.clientRequestId).trim());
    if (dup) return { id: dup.id, duplicate: true };
  }
  const type = existing?.type ?? i.type ?? '';
  if (existing && i.type != null && i.type !== existing.type) throw bad("A transaction's type cannot be changed.");
  if (![TX.income, TX.expense, TX.refund, TX.transfer].includes(type)) throw bad('Unknown transaction type.');

  const date = parseDate(i.date, 'Date'), amount = amountOf(i.amountPaise);
  const desc = text(i.description, 'Description', 200), notes = text(i.notes, 'Notes', 1000);
  let cat = null, sub = null, pm = idOrNull(i.paymentMethodId), toPm = null, link = null, source = null, billDue = null, funding = null;

  /** A payment method used by a NEW or CHANGED entry must exist and be active. An unchanged historical method may stay even if it was deactivated since. */
  const method = (pid, allowCard, changed, label) => {
    const m = pid != null ? s.pmById.get(pid) : null;
    if (!m) throw bad(`${label} is required.`);
    if (!allowCard && m.type === PM.credit) throw bad(`${label} cannot be a credit card.`);
    if (!m.active && changed) throw bad(`${label} "${m.name}" is inactive. Reactivate it in Master Settings or choose another.`, 'inactive_method');
    return m;
  };

  if (type === TX.expense) {
    const c = idOrNull(i.categoryId), category = c != null ? s.catById.get(c) : null;
    if (!category) throw bad('Category is required.');
    if (!category.active && existing?.categoryId !== c) throw bad(`Category "${category.name}" is inactive.`);
    cat = c;
    const sc = idOrNull(i.subCategoryId);
    if (sc != null) {
      const subcat = s.subById.get(sc);
      if (!subcat || subcat.categoryId !== c) throw bad('The sub-category does not belong to the selected category.', 'invalid_subcategory');
      if (!subcat.active && existing?.subCategoryId !== sc) throw bad(`Sub-category "${subcat.name}" is inactive.`);
      sub = sc;
    }
    const methodUnchanged = existing?.paymentMethodId === pm;
    const m = method(pm, true, !methodUnchanged, 'Payment method');
    if (s.isChannelType(m.type)) {
      // UPI / Tap & Pay only initiate the payment; the money comes from a funding source (bank account, debit card or credit card)
      const fid = idOrNull(i.fundingSourceId);
      if (fid == null) {
        if (!(existing && methodUnchanged && existing.fundingSourceId == null)) throw bad(`Choose the funding source for this ${m.type === PM.upi ? 'UPI' : 'Tap & Pay'} payment (the bank account or card that pays for it).`, 'funding_required');
      } else {
        const fm = s.pmById.get(fid);
        if (!fm) throw bad('The funding source does not exist.', 'invalid_funding');
        if (!FUNDING_TYPES.includes(fm.type)) throw bad(`"${fm.name}" cannot be a funding source. Use an active bank account, debit card or credit card.`, 'invalid_funding');
        if (!fm.active && !(existing && methodUnchanged && existing.fundingSourceId === fid)) throw bad(`Funding source "${fm.name}" is inactive. Reactivate it or choose another.`, 'inactive_method');
        funding = fid;
      }
    }
    if (i.billDueDate) billDue = parseDate(i.billDueDate, 'Next due date');
    if (existing) {
      const refs = s.txns.filter((t) => t.type === TX.refund && t.linkedTxnId === existing.id);
      if (amount < sumBy(refs, (r) => r.amountPaise)) throw bad('Amount cannot be less than the refunds already recorded against this expense.');
      if (refs.some((r) => r.date < date)) throw bad('Date cannot be after a refund recorded against this expense.');
    }
  } else if (type === TX.income) {
    source = text(i.source, 'Income source', 100, true);
    const unchanged = existing?.paymentMethodId === pm;
    const m = method(pm, false, !unchanged, 'Receiving account');
    if (!isAcct(m) && !unchanged) throw bad('Income must be received into a bank account or cash.', 'not_account');
  } else if (type === TX.transfer) {
    const to = idOrNull(i.toPaymentMethodId);
    // transfers move money between BANK ACCOUNTS only (cash, UPI, cards, debit cards, Tap & Pay and "other" are not accounts); enforced here, not just in the UI
    const fromM = method(pm, false, existing?.paymentMethodId !== pm, 'From account'), toM = method(to, false, existing?.toPaymentMethodId !== to, 'To account');
    if (fromM.type !== PM.bank && (!existing || existing.paymentMethodId !== pm)) throw bad('Transfers can only be made from a bank account.', 'not_bank_account');
    if (toM.type !== PM.bank && (!existing || existing.toPaymentMethodId !== to)) throw bad('Transfers can only be made to a bank account.', 'not_bank_account');
    if (pm === to) throw bad('Transfer source and destination accounts must be different.');
    toPm = to;
  } else { // refund
    const lid = existing?.linkedTxnId ?? idOrNull(i.linkedTxnId);
    const orig = lid != null ? s.txById.get(lid) : null;
    if (!orig || orig.type !== TX.expense) throw bad('A refund must be linked to an existing expense.');
    link = lid;
    const already = sumBy(s.txns.filter((t) => t.type === TX.refund && t.linkedTxnId === lid && t.id !== existing?.id), (t) => t.amountPaise);
    if (amount + already > orig.amountPaise) throw bad(`Total refunds (${Money.format(amount + already)}) cannot exceed the original expense (${Money.format(orig.amountPaise)}).`, 'refund_exceeds');
    if (date < orig.date) throw bad('A refund cannot be dated before the original expense.');
    if (s.isCardTxn(orig)) pm = null;                       // a card refund is a credit on the card statement, not cash
    else {
      pm ??= s.accountOfTxn(orig) ?? orig.paymentMethodId;  // default: the account that paid for the expense
      const unchanged = existing?.paymentMethodId === pm, m = method(pm, false, !unchanged, 'Refund received in');
      if (!isAcct(m) && !unchanged) throw bad('A refund must be received into a bank account or cash.', 'not_account');
    }
  }

  guardBalance(s, d, store, { type, date, amountPaise: amount, paymentMethodId: pm, fundingSourceId: funding, toPaymentMethodId: toPm }, existing, opts);
  const cr = i.clientRequestId && String(i.clientRequestId).trim() ? String(i.clientRequestId).trim() : null;
  if (!existing) {
    const nid = store.nextId('txns');
    const row = { id: nid, type, date, amountPaise: amount, categoryId: cat, subCategoryId: sub, paymentMethodId: pm, fundingSourceId: funding, toPaymentMethodId: toPm, source, description: desc, notes: notes || null,
      linkedTxnId: link, billDueDate: billDue, clientRequestId: cr, recurringKey: i.recurringKey || null, recurringIndex: Number.isInteger(i.recurringIndex) ? i.recurringIndex : null, createdAt: now(), updatedAt: now() };
    d.txns.push(row); audit(store, d, 'create', nid, null, row);
    return { id: nid, duplicate: false };
  }
  const t = d.txns.find((x) => x.id === existing.id), before = plain(t);
  Object.assign(t, { date, amountPaise: amount, categoryId: cat, subCategoryId: sub, paymentMethodId: pm, fundingSourceId: funding, toPaymentMethodId: toPm, source, description: desc, notes: notes || null, billDueDate: billDue, updatedAt: now() });
  if (type === TX.expense) {
    const nowCard = s.cardIdOfMethod(funding ?? pm) != null;
    if (!nowCard) for (const r of d.txns) if (r.linkedTxnId === t.id && (r.paymentMethodId == null || s.isCardMethod(r.paymentMethodId))) r.paymentMethodId = s.accountOfPm(funding ?? pm) ?? pm;
  }
  audit(store, d, 'update', t.id, before, t);
  return { id: t.id, duplicate: false };
}

export function deleteTxn(store, d, id) {
  const t = d.txns.find((x) => x.id === id);
  if (!t) throw fail(404, 'not_found', 'Transaction not found.');
  if (t.type === TX.expense && d.txns.some((x) => x.linkedTxnId === id)) throw fail(409, 'has_refunds', 'This expense has refunds. Delete the refunds first.');
  audit(store, d, 'delete', id, t, null);     // the audit trail keeps the deleted values; the transaction itself leaves every calculation
  d.txns = d.txns.filter((x) => x.id !== id);
  if (t.recurringKey) { const tpl = d.recurring.find((r) => t.recurringKey.startsWith(r.id + '|')); if (tpl) resyncRecurring(d, tpl); }   // reversal: the installment is unpaid (and due) again
}

/** Historical UPI / Tap & Pay payments have no funding source. This lets the user resolve one manually; nothing is ever assigned automatically. */
export function setFundingSource(store, d, id, fundingId) {
  const s = snap(d), t = s.txById.get(id);
  if (!t) throw fail(404, 'not_found', 'Transaction not found.');
  if (t.type !== TX.expense || !s.isUnresolvedChannel(t)) throw bad('This transaction does not need a funding source.');
  const fm = fundingId != null ? s.pmById.get(Number(fundingId)) : null;
  if (!fm || !FUNDING_TYPES.includes(fm.type)) throw bad('Choose an active bank account, debit card or credit card.', 'invalid_funding');
  if (!fm.active) throw bad(`Funding source "${fm.name}" is inactive.`, 'inactive_method');
  const row = d.txns.find((x) => x.id === id), before = plain(row);
  row.fundingSourceId = fm.id; row.updatedAt = now();
  if (fm.type !== PM.credit) for (const r of d.txns) if (r.linkedTxnId === id && r.paymentMethodId == null) r.paymentMethodId = s.accountOfPm(fm.id);
  audit(store, d, 'reconcile', id, before, row, 'Funding source assigned');
  return id;
}

// ---------- master data ----------
const dupName = (arr, name, exceptId, pred = () => true) => arr.some((x) => x.name === name && x.id !== exceptId && pred(x));

export function saveCategory(store, d, id, i) {
  const name = text(i.name, 'Category name', 60, id == null);
  if (id == null) {
    if (dupName(d.categories, name, null)) throw fail(409, 'duplicate', 'A category with this name already exists.');
    const nid = store.nextId('categories');
    d.categories.push({ id: nid, name, icon: icon(i.icon), color: color(i.color), active: true, sortOrder: i.sortOrder ?? 0, trackDue: !!i.trackDue });
    return nid;
  }
  const cur = d.categories.find((c) => c.id === id); if (!cur) throw fail(404, 'not_found', 'Category not found.');
  const nn = name || cur.name;
  if (dupName(d.categories, nn, id)) throw fail(409, 'duplicate', 'A category with this name already exists.');
  Object.assign(cur, { name: nn, icon: i.icon != null ? icon(i.icon) : cur.icon, color: i.color != null ? color(i.color) : cur.color, active: i.active ?? cur.active, sortOrder: i.sortOrder ?? cur.sortOrder, trackDue: i.trackDue ?? !!cur.trackDue });
  return id;
}

export function saveSubCategory(store, d, id, i) {
  const name = text(i.name, 'Sub-category name', 60, id == null);
  if (id == null) {
    const cid = idOrNull(i.categoryId);
    if (!d.categories.some((c) => c.id === cid && c.active)) throw bad('Choose an active parent category.');
    if (dupName(d.subCategories, name, null, (x) => x.categoryId === cid)) throw fail(409, 'duplicate', 'This category already has a sub-category with that name.');
    const nid = store.nextId('subCategories');
    d.subCategories.push({ id: nid, categoryId: cid, name, icon: icon(i.icon), color: color(i.color), active: true, trackDue: !!i.trackDue });
    return nid;
  }
  const cur = d.subCategories.find((c) => c.id === id); if (!cur) throw fail(404, 'not_found', 'Sub-category not found.');
  if (i.categoryId != null && i.categoryId !== cur.categoryId) throw bad('A sub-category cannot be moved to another category; create a new one instead.');
  const nn = name || cur.name;
  if (dupName(d.subCategories, nn, id, (x) => x.categoryId === cur.categoryId)) throw fail(409, 'duplicate', 'This category already has a sub-category with that name.');
  Object.assign(cur, { name: nn, icon: i.icon != null ? icon(i.icon) : cur.icon, color: i.color != null ? color(i.color) : cur.color, active: i.active ?? cur.active, trackDue: i.trackDue ?? !!cur.trackDue });
  return id;
}

/** How many records reference a payment method (as method, destination, funding source, payer, debit-card link or recurring template). */
export function methodUsage(d, id) {
  return d.txns.filter((t) => t.paymentMethodId === id || t.toPaymentMethodId === id || t.fundingSourceId === id).length
    + d.payments.filter((p) => p.fromPaymentMethodId === id).length + d.paymentMethods.filter((p) => p.linkedAccountId === id).length
    + (d.recurring || []).filter((r) => r.paymentMethodId === id || r.fundingSourceId === id || r.toPaymentMethodId === id).length;
}
const money0 = (v, label) => { if (v == null || v === '') return 0; if (!Number.isInteger(v) || Math.abs(v) > MAX_PAISE) throw bad(`${label} is not a valid amount.`); return v; };

export function savePaymentMethod(store, d, id, i) {
  const name = text(i.name, 'Payment method name', 60, id == null);
  const checkLink = (type, link) => {
    if (link == null) return null;
    const a = d.paymentMethods.find((p) => p.id === Number(link));
    if (type !== PM.debit) throw bad('Only a debit card can be linked to a bank account.');
    if (!a || a.type !== PM.bank) throw bad('A debit card can only be linked to a bank account.', 'invalid_link');
    return a.id;
  };
  if (id == null) {
    if (!i.type || !PM_ALL.includes(i.type)) throw bad('Choose a payment method type.');
    if (i.type === PM.credit) throw bad('Add credit cards under Master Settings > Credit Cards; they create their payment method automatically.');
    if (dupName(d.paymentMethods, name, null)) throw fail(409, 'duplicate', 'A payment method with this name already exists.');
    const nid = store.nextId('paymentMethods');
    d.paymentMethods.push({ id: nid, name, type: i.type, active: true, cardId: null, bank: text(i.bank, 'Bank name', 60), description: text(i.description, 'Description', 200),
      linkedAccountId: checkLink(i.type, idOrNull(i.linkedAccountId)), openingPaise: (i.type === PM.bank || i.type === PM.cash) ? money0(i.openingPaise, 'Opening balance') : 0 });
    return nid;
  }
  const cur = d.paymentMethods.find((p) => p.id === id); if (!cur) throw fail(404, 'not_found', 'Payment method not found.');
  const nn = name || cur.name;
  if (dupName(d.paymentMethods, nn, id)) throw fail(409, 'duplicate', 'A payment method with this name already exists.');
  // changing the TYPE would silently change how existing transactions are calculated, so it is only allowed while nothing uses the method
  let type = cur.type;
  if (i.type != null && i.type !== cur.type) {
    if (!PM_ALL.includes(i.type)) throw bad('Choose a payment method type.');
    if (cur.cardId != null || i.type === PM.credit) throw bad('Credit cards are managed under Credit cards; their type cannot be changed here.', 'unsafe_type_change');
    const n = methodUsage(d, id);
    if (n > 0) throw bad(`The type cannot be changed because "${cur.name}" is already used by ${n} record${n === 1 ? '' : 's'}. Create a new payment method instead (or edit its name and details).`, 'unsafe_type_change');
    type = i.type;
  }
  // deactivation never removes history or liabilities; a deactivated method simply stops being offered for NEW entries
  const link = type === PM.debit ? (i.linkedAccountId !== undefined ? checkLink(type, idOrNull(i.linkedAccountId)) : cur.linkedAccountId) : null;
  const opening = (type === PM.bank || type === PM.cash) ? (i.openingPaise !== undefined ? money0(i.openingPaise, 'Opening balance') : cur.openingPaise || 0) : 0;
  Object.assign(cur, { name: nn, type, active: i.active ?? cur.active, bank: i.bank !== undefined ? text(i.bank, 'Bank name', 60) : cur.bank || '',
    description: i.description !== undefined ? text(i.description, 'Description', 200) : cur.description || '', linkedAccountId: link, openingPaise: opening });
  if (cur.cardId != null) { const card = d.cards.find((c) => c.id === cur.cardId); if (card) { card.name = nn; card.active = cur.active; if (i.bank !== undefined && i.bank.trim()) card.bank = i.bank.trim(); } }
  return id;
}

/**
 * Sets what ONE bank / cash account started with. It is independent: no other account and no "Unassigned" amount changes, and it is not a
 * transaction (not income, expense or a transfer). The consolidated opening balance is recalculated from the accounts (see Snapshot).
 */
export function setAccountOpening(d, id, paise) {
  const m = d.paymentMethods.find((p) => p.id === id);
  if (!m || (m.type !== PM.bank && m.type !== PM.cash)) throw bad('Opening balances can be set for bank accounts and cash only.');
  m.openingPaise = money0(paise, 'Opening balance');
}
/** Moves genuine legacy opening funds (not yet attributed to any account) into one account's opening balance. The consolidated total does not change. */
export function allocateLegacyOpening(d, accountId, paise) {
  const m = d.paymentMethods.find((p) => p.id === accountId);
  if (!m || !m.active || (m.type !== PM.bank && m.type !== PM.cash)) throw bad('Choose an active bank account or cash.');
  const legacy = d.opening?.legacyPaise || 0;
  if (!Number.isInteger(paise) || paise <= 0) throw bad('Enter an amount greater than zero.');
  if (paise > legacy) throw bad('Only the unallocated legacy opening funds can be moved. You can move up to ' + (legacy / 100).toFixed(2) + ' rupees.', 'too_much');
  d.opening = { ...d.opening, legacyPaise: legacy - paise };
  m.openingPaise = (m.openingPaise || 0) + paise;
}
/**
 * One-time review that appears after an upgrade when the old single "overall opening balance" was SMALLER than the accounts' own opening
 * balances (the old rule then showed a negative Unassigned amount). choice 'accounts': the accounts are right (nothing changes).
 * choice 'keep_old': the old overall figure was real, additional money: it is kept as unallocated legacy funds.
 */
export function resolveOpeningReview(d, choice) {
  const m = d.opening?.migration;
  if (!m || m.status !== 'review') throw bad('There is nothing to review.');
  if (choice === 'keep_old') d.opening = { ...d.opening, legacyPaise: (d.opening.legacyPaise || 0) + m.oldGlobalPaise, migration: { ...m, status: 'confirmed', resolution: 'old_overall_kept_as_unallocated', resolvedAt: new Date().toISOString() } };
  else if (choice === 'accounts') d.opening = { ...d.opening, migration: { ...m, status: 'confirmed', resolution: 'accounts_are_correct', resolvedAt: new Date().toISOString() } };
  else throw bad('Choose how to resolve the opening balance.');
}
export function saveCard(store, d, id, i, today) {
  if (id == null) {
    const name = text(i.name, 'Card name', 60, true), bank = text(i.bank, 'Bank name', 60, true), last4 = text(i.last4, 'Last four digits', 4);
    if (last4.length && !/^[0-9]{4}$/.test(last4)) throw bad('Last four digits must be exactly 4 digits. Never enter the full card number.');
    const sd = i.statementDay ?? 0, dd = i.dueDay ?? 0, off = i.dueMonthOffset ?? 0;
    const err = validateConfig(sd, dd, off); if (err) throw bad(err);
    if (i.limitPaise != null && i.limitPaise < 0) throw bad('Credit limit cannot be negative.');
    if (dupName(d.paymentMethods, name, null)) throw fail(409, 'duplicate', 'A payment method or card with this name already exists.');
    const cid = store.nextId('cards');
    d.cards.push({ id: cid, name, bank, last4: last4 || null, statementDay: sd, dueDay: dd, dueMonthOffset: off, limitPaise: i.limitPaise ?? null, active: true });
    d.paymentMethods.push({ id: store.nextId('paymentMethods'), name, type: PM.credit, active: true, cardId: cid });
    return cid;
  }
  syncStatements(store, d, today); // freeze every billed statement with the OLD configuration first
  const cur = d.cards.find((c) => c.id === id); if (!cur) throw fail(404, 'not_found', 'Credit card not found.');
  const nm = !i.name || !String(i.name).trim() ? cur.name : text(i.name, 'Card name', 60);
  const bk = !i.bank || !String(i.bank).trim() ? cur.bank : text(i.bank, 'Bank name', 60);
  const l4 = i.last4 == null ? cur.last4 : text(i.last4, 'Last four digits', 4);
  if (l4 && !/^[0-9]{4}$/.test(l4)) throw bad('Last four digits must be exactly 4 digits.');
  const s2 = i.statementDay ?? cur.statementDay, d2 = i.dueDay ?? cur.dueDay, o2 = i.dueMonthOffset ?? cur.dueMonthOffset;
  const e2 = validateConfig(s2, d2, o2); if (e2) throw bad(e2);
  if (d.paymentMethods.some((p) => p.name === nm && p.cardId !== id)) throw fail(409, 'duplicate', 'A payment method or card with this name already exists.');
  if (i.rebuildUnpaid === true) {
    const paid = new Set(d.payments.map((p) => p.statementId));
    d.statementRows = d.statementRows.filter((r) => !(r.cardId === id && !r.manualOverride && !r.confirmed && !paid.has(r.id)));
  }
  const active = i.active ?? cur.active;
  Object.assign(cur, { name: nm, bank: bk, last4: l4 || null, statementDay: s2, dueDay: d2, dueMonthOffset: o2, limitPaise: i.limitPaise ?? cur.limitPaise, active });
  for (const p of d.paymentMethods) if (p.cardId === id) { p.name = nm; p.active = active; }
  return id;
}

// ---------- credit card statements & payments ----------
/** Persists every billed cycle so later configuration changes cannot rewrite history. Idempotent. */
export function syncStatements(store, d, today) {
  for (const c of materializableCycles(snap(d), today)) insertRow(store, d, c.cardId, c.start, c.end, c.due);
}
function insertRow(store, d, cardId, start, end, due) {
  let r = d.statementRows.find((x) => x.cardId === cardId && x.cycleEnd === end);
  if (!r) { r = { id: store.nextId('statementRows'), cardId, cycleStart: start, cycleEnd: end, dueDate: due, amountOverridePaise: null, confirmed: false, manualOverride: false, notes: null }; d.statementRows.push(r); }
  return r;
}

export function findStatement(s, key, today) {
  const views = buildStatements(s, today, D.addDays(today, 120));
  let hit = views.find((v) => v.key === key);
  // A closed cycle listed as a computed "v{card}-{yyyyMMdd}" key becomes a stored "s{id}" row once materialised, so a computed key keeps resolving by card + statement date.
  if (!hit && key.startsWith('v')) {
    const m = /^v(\d+)-(\d{4})(\d{2})(\d{2})$/.exec(key);
    if (m) hit = views.find((v) => v.cardId === Number(m[1]) && v.statementDate === `${m[2]}-${m[3]}-${m[4]}`);
  }
  if (!hit) throw fail(404, 'not_found', 'Statement not found.');
  return hit;
}
const persistView = (store, d, v) => (v.id != null ? v.id : insertRow(store, d, v.cardId, v.cycleStart, v.statementDate, v.dueDate).id);

export function payStatement(store, d, key, i, today, opts = {}) {
  if (i.clientRequestId && String(i.clientRequestId).trim()) { const dup = d.payments.find((p) => p.clientRequestId === String(i.clientRequestId).trim()); if (dup) return dup.id; }
  syncStatements(store, d, today);
  const s = snap(d), v = findStatement(s, key, today);
  if (!v.billed) throw bad('This statement has not been generated yet; it can be paid after ' + D.fmt(v.statementDate) + '.', 'not_billed');
  const outstanding = v.outstandingPaise;
  if (outstanding <= 0) throw bad('This statement has no outstanding amount.', 'nothing_due');
  const amount = i.amountPaise ?? outstanding;
  if (!Number.isInteger(amount) || amount <= 0) throw bad('Payment amount must be greater than zero.');
  if (amount > outstanding) throw bad(`Payment cannot exceed the outstanding amount of ${Money.format(outstanding)}.`, 'overpay');
  const date = parseDate(i.date ?? today, 'Payment date');
  if (date > today) throw bad('Payment date cannot be in the future; record the actual payment date.');
  if (date < v.statementDate) throw bad('Payment date cannot be before the statement date.');
  const pid = idOrNull(i.fromPaymentMethodId), pm = pid != null ? s.pmById.get(pid) : null;
  if (!pm || !pm.active || (pm.type !== PM.bank && pm.type !== PM.cash)) throw bad('Choose the active bank account (or cash) the bill is paid from.');
  guardBalance(s, d, store, { type: 'payment', date, amountPaise: amount, fromPaymentMethodId: pid }, null, opts);   // the paying account must hold the amount (checked before anything is written)
  const sid = persistView(store, d, v);
  const nid = store.nextId('payments');
  d.payments.push({ id: nid, cardId: v.cardId, statementId: sid, amountPaise: amount, paymentDate: date, fromPaymentMethodId: pid, notes: text(i.notes, 'Notes', 500) || null,
    clientRequestId: i.clientRequestId && String(i.clientRequestId).trim() ? String(i.clientRequestId).trim() : null, createdAt: now() });
  return nid;
}

export function editPayment(d, id, i, today, store = null) {
  const s = snap(d), p = s.payments.find((x) => x.id === id);
  if (!p) throw fail(404, 'not_found', 'Payment not found.');
  const v = buildStatements(s, today, D.addDays(today, 120)).find((x) => x.id === p.statementId);
  const others = sumBy(v.payments.filter((x) => x.id !== id), (x) => x.amountPaise);
  const amount = amountOf(i.amountPaise ?? p.amountPaise, 'Payment amount');
  if (others + amount > v.amountPaise) throw bad(`Payments cannot exceed the statement amount of ${Money.format(v.amountPaise)}.`, 'overpay');
  const date = parseDate(i.date ?? p.paymentDate, 'Payment date');
  if (date > today) throw bad('Payment date cannot be in the future.');
  if (date < v.statementDate) throw bad('Payment date cannot be before the statement date.');
  const from = idOrNull(i.fromPaymentMethodId) ?? p.fromPaymentMethodId, pm = from != null ? s.pmById.get(from) : null;
  if (!pm || pm.type === PM.credit || (from !== p.fromPaymentMethodId && (!pm.active || (pm.type !== PM.bank && pm.type !== PM.cash)))) throw bad('Choose an active bank account (or cash) for the payment.');
  const row = d.payments.find((x) => x.id === id);
  guardBalance(s, d, store, { type: 'payment', date, amountPaise: amount, fromPaymentMethodId: from }, row, {});   // an edit may not take the paying account (or make it) deeper below zero
  Object.assign(row, { amountPaise: amount, paymentDate: date, fromPaymentMethodId: from, notes: i.notes ?? p.notes });
}

export function deletePayment(d, id) {
  const n = d.payments.length; d.payments = d.payments.filter((p) => p.id !== id);
  if (d.payments.length === n) throw fail(404, 'not_found', 'Payment not found.');
}

/** Manual correction when the bank's real statement differs from the calculated one. */
export function overrideStatement(store, d, key, i, today) {
  syncStatements(store, d, today);
  const v = findStatement(snap(d), key, today), sid = persistView(store, d, v);
  const row = d.statementRows.find((r) => r.id === sid);
  const end = i.statementDate != null ? parseDate(i.statementDate, 'Statement date') : row.cycleEnd;
  const due = i.dueDate != null ? parseDate(i.dueDate, 'Due date') : row.dueDate;
  if (end < row.cycleStart) throw bad('Statement date cannot be before the cycle start (' + D.fmt(row.cycleStart) + ').');
  if (due < end) throw bad('Due date cannot be before the statement date.');
  if (end !== row.cycleEnd) {
    const next = sortBy(d.statementRows.filter((r) => r.cardId === v.cardId && r.cycleStart > row.cycleEnd), (r) => r.cycleStart)[0];
    if (next) {
      if (D.addDays(end, 1) > next.cycleEnd) throw bad('The new statement date would swallow the following cycle.');
      next.cycleStart = D.addDays(end, 1);
    }
    if (d.statementRows.some((r) => r.cardId === v.cardId && r.cycleEnd === end && r.id !== sid)) throw fail(409, 'duplicate', 'Another statement already ends on that date.');
  }
  let ov = row.amountOverridePaise;
  if (i.clearAmount === true) ov = null;
  else if (i.amountPaise != null) { if (!(Number.isInteger(i.amountPaise) && i.amountPaise >= 0 && i.amountPaise <= MAX_PAISE)) throw bad('Invalid statement amount.'); ov = i.amountPaise; }
  Object.assign(row, { cycleEnd: end, dueDate: due, amountOverridePaise: ov, confirmed: i.confirmed ?? row.confirmed, manualOverride: true, notes: i.notes ?? row.notes });
}

// ---------- budgets ----------
export function saveBudget(store, d, i) {
  if (!D.isMonth(i.month)) throw bad('Month must be YYYY-MM.');
  const scope = i.scope ?? '';
  if (!Number.isInteger(i.amountPaise) || i.amountPaise < 0 || i.amountPaise > MAX_PAISE) throw bad('Budget amount is invalid.');
  const s = snap(d); let cat = null, sub = null;
  if (scope === 'overall') { /* nothing */ }
  else if (scope === 'category') { cat = idOrNull(i.categoryId); if (cat == null || !s.catById.has(cat)) throw bad('Choose a category.'); }
  else if (scope === 'subcategory') { sub = idOrNull(i.subCategoryId); if (sub == null || !s.subById.has(sub)) throw bad('Choose a sub-category.'); }
  else throw bad('Unknown budget scope.');
  const existing = d.budgets.find((b) => b.month === i.month && b.scope === scope && (b.categoryId ?? 0) === (scope === 'category' ? cat : 0) && (b.subCategoryId ?? 0) === (sub ?? 0));
  if (existing) { existing.amountPaise = i.amountPaise; return existing.id; }
  const nid = store.nextId('budgets');
  d.budgets.push({ id: nid, month: i.month, scope, categoryId: scope === 'category' ? cat : null, subCategoryId: sub, amountPaise: i.amountPaise });
  return nid;
}
export function deleteBudget(d, id) { const n = d.budgets.length; d.budgets = d.budgets.filter((b) => b.id !== id); if (d.budgets.length === n) throw fail(404, 'not_found', 'Budget not found.'); }
export function copyBudgets(store, d, from, to) {
  if (!D.isMonth(from) || !D.isMonth(to)) throw bad('Months must be YYYY-MM.');
  let n = 0;
  for (const b of d.budgets.filter((x) => x.month === from)) {
    if (d.budgets.some((x) => x.month === to && x.scope === b.scope && (x.categoryId ?? 0) === (b.categoryId ?? 0) && (x.subCategoryId ?? 0) === (b.subCategoryId ?? 0))) continue;
    d.budgets.push({ id: store.nextId('budgets'), month: to, scope: b.scope, categoryId: b.categoryId, subCategoryId: b.subCategoryId, amountPaise: b.amountPaise }); n++;
  }
  return n;
}

/** The month from which the opening balances apply. (The opening AMOUNT is not set here: it is the sum of the accounts' opening balances.) */
export function setOpeningMonth(d, month) {
  if (!D.isMonth(month)) throw bad('Effective month must be YYYY-MM.');
  d.opening = { legacyPaise: 0, ...d.opening, effectiveMonth: month };
  delete d.opening.amountPaise;
}

// ---------- to-do (independent of finance calculations) ----------
const timeOf = (t) => { t = (t ?? '').toString().trim(); if (t && !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw bad('Time must look like 14:30.'); return t; };
export function saveTodo(store, d, id, i) {
  if (id == null) {
    const date = parseDate(i.date, 'Date'), nid = store.nextId('todos');
    d.todos.push({ id: nid, date, time: timeOf(i.time), title: text(i.title, 'Task', 200, true), description: text(i.description, 'Description', 1000), priority: [1, 2, 3].includes(i.priority) ? i.priority : 2, done: false, doneAt: null });
    return nid;
  }
  const cur = d.todos.find((t) => t.id === id); if (!cur) throw fail(404, 'not_found', 'Task not found.');
  const done = i.done ?? cur.done;
  Object.assign(cur, { time: i.time !== undefined ? timeOf(i.time) : (cur.time ?? ''), date: i.date != null ? parseDate(i.date, 'Date') : cur.date, title: i.title != null ? text(i.title, 'Task', 200, true) : cur.title,
    description: i.description != null ? text(i.description, 'Description', 1000) : cur.description, priority: [1, 2, 3].includes(i.priority) ? i.priority : cur.priority, done, doneAt: done ? (cur.done ? cur.doneAt : now()) : null });
  return id;
}
export function deleteTodo(d, id) { const n = d.todos.length; d.todos = d.todos.filter((t) => t.id !== id); if (d.todos.length === n) throw fail(404, 'not_found', 'Task not found.'); }

// ---------- defaults ----------
/** Initial sample masters for a new account. These are ordinary editable records, not business logic. */
const DUE_TRACKED = new Set(['Electricity', 'Water', 'Internet', 'Mobile Recharge', 'EMI', 'Insurance', 'Investments']);
export function seedDefaults(store, d) {
  const sample = [
    ['Food', '🍔', '#f97316', ['Swiggy', 'Zomato', 'Restaurants', 'Snacks']],
    ['Transport', '🚌', '#0ea5e9', ['Metro', 'Bus', 'Auto', 'Taxi', 'Train', 'Fuel']],
    ['Shopping', '🛍️', '#a855f7', ['Clothing', 'Electronics', 'Amazon', 'Flipkart']],
    ['Entertainment', '🎬', '#ec4899', ['Movies', 'Gaming', 'OTT']],
    ['Utilities', '💡', '#eab308', ['Electricity', 'Water', 'Internet', 'Mobile Recharge']],
    ['Groceries', '🥦', '#22c55e', ['Vegetables', 'Fruits', 'Supermarket']],
    ['Healthcare', '💊', '#ef4444', ['Medicines', 'Consultation', 'Lab Tests']],
    ['Financial', '🏦', '#6366f1', ['EMI', 'Insurance', 'Investments']],
    ['Others', '📦', '#64748b', ['Miscellaneous']],
  ];
  let order = 0;
  for (const [cat, ic, col, subs] of sample) {
    const cid = saveCategory(store, d, null, { name: cat, icon: ic, color: col, sortOrder: order++ });
    // bills that recur on a due date get an optional "next due date" field (editable per category / sub-category in Master Settings)
    for (const sname of subs) saveSubCategory(store, d, null, { categoryId: cid, name: sname, trackDue: DUE_TRACKED.has(sname) });
  }
  savePaymentMethod(store, d, null, { name: 'Cash', type: PM.cash });
  savePaymentMethod(store, d, null, { name: 'Google Pay', type: PM.upi });
  savePaymentMethod(store, d, null, { name: 'Personal Bank Account', type: PM.bank });
}

// ---------- notes (independent of every financial calculation) ----------
export function saveNote(store, d, id, i) {
  const title = text(i.title, 'Title', 120, true), content = text(i.content, 'Note', 20000);
  if (id == null) {
    const nid = store.nextId('notes');
    d.notes.push({ id: nid, title, content, pinned: !!i.pinned, createdAt: now(), updatedAt: now() });
    return nid;
  }
  const n = d.notes.find((x) => x.id === id); if (!n) throw fail(404, 'not_found', 'Note not found.');
  Object.assign(n, { title, content, pinned: i.pinned ?? n.pinned, updatedAt: now() });
  return id;
}
export function setNotePinned(d, id, pinned) {
  const n = d.notes.find((x) => x.id === id); if (!n) throw fail(404, 'not_found', 'Note not found.');
  n.pinned = !!pinned;     // pinning is a display choice: the modified time is not touched
}
export function deleteNote(d, id) { const k = d.notes.length; d.notes = d.notes.filter((n) => n.id !== id); if (d.notes.length === k) throw fail(404, 'not_found', 'Note not found.'); }

// ---------- recurring transaction templates ----------
import { FREQUENCIES, occurrenceDate, nextDateOf, occurrenceKey, indexOfDate, paidByDate, seriesStatus, firstOpenIndex, installmentLabel } from '../core/recurring.js';

const templateTxn = (t, date, over = {}) => ({
  type: t.type, date, amountPaise: t.amountPaise, categoryId: t.categoryId, subCategoryId: t.subCategoryId, paymentMethodId: t.paymentMethodId, fundingSourceId: t.fundingSourceId,
  toPaymentMethodId: t.toPaymentMethodId, source: t.source, description: t.description || t.name, notes: t.notes, ...over,
});
/** Runs every real transaction rule against a throw-away copy of the data, so a template can never describe an entry that could not be recorded. */
function dryRun(d, input) {
  const copy = JSON.parse(JSON.stringify(d)); let n = 1_000_000_000;
  saveTxn({ nextId: () => ++n }, copy, null, { ...input, clientRequestId: undefined, recurringKey: undefined }, { skipBalanceCheck: true });   // a template is valid whatever the balance is today; the balance is checked when an occurrence is recorded
}
/** Moves the reminder to the first occurrence that is neither paid nor skipped, derived from the transactions that exist NOW (so a deleted payment makes its installment due again). */
export function resyncRecurring(d, t) {
  t.nextIndex = firstOpenIndex(t, d.txns);
  const st = seriesStatus(t, d.txns);
  if (!nextDateOf(t)) { if (t.active) { t.active = false; t.endedAuto = true; } } else if (t.endedAuto) { t.active = true; t.endedAuto = false; }
  if (t.endDate && !st.completed) t.completionNotified = false;       // a payment was reversed or the schedule grew: finishing it again will be announced again
  return st;
}
export function saveRecurring(store, d, id, i) {
  const name = text(i.name, 'Name', 80, true);
  if (!['income', 'expense', 'transfer'].includes(i.type)) throw bad('Choose income, expense or transfer.');
  if (!FREQUENCIES.includes(i.frequency)) throw bad('Choose daily, weekly, monthly or yearly.');
  const start = parseDate(i.startDate, 'Start date'), end = i.endDate ? parseDate(i.endDate, 'End date') : null;
  if (end && end < start) throw bad('The end date cannot be before the start date.');
  const t = { name, type: i.type, amountPaise: amountOf(i.amountPaise), categoryId: idOrNull(i.categoryId), subCategoryId: idOrNull(i.subCategoryId), paymentMethodId: idOrNull(i.paymentMethodId),
    fundingSourceId: idOrNull(i.fundingSourceId), toPaymentMethodId: idOrNull(i.toPaymentMethodId), source: i.type === 'income' ? text(i.source || name, 'Income source', 100, true) : null,
    description: text(i.description, 'Description', 200), notes: text(i.notes, 'Notes', 1000), frequency: i.frequency, startDate: start, endDate: end, reminder: i.reminder !== false, active: i.active !== false,
    isEmi: i.type === 'expense' && !!i.isEmi };
  dryRun(d, templateTxn(t, start));
  if (id == null) {
    const nid = store.nextId('recurring');
    d.recurring.push({ id: nid, ...t, nextIndex: 0, lastRecordedDate: null, skipped: [], completionNotified: false, endedAuto: false, createdAt: now(), updatedAt: now() });
    return nid;
  }
  const cur = d.recurring.find((x) => x.id === id); if (!cur) throw fail(404, 'not_found', 'Recurring transaction not found.');
  const recorded = [...paidByDate(cur, d.txns).keys()];
  if (recorded.length && (cur.startDate !== start || cur.frequency !== t.frequency)) throw bad('This series already has recorded payments, so its start date and repeat cannot be changed (they would no longer match the payments). You can still change the end date, amount and details; to use a different schedule, create a new series.', 'schedule_locked');
  if (end && recorded.some((x) => x > end)) throw bad(`The end date cannot be before the last recorded installment (${D.fmt(recorded.sort().pop())}).`, 'end_before_paid');
  Object.assign(cur, t, { updatedAt: now() });
  resyncRecurring(d, cur);
  return id;
}
export function deleteRecurring(d, id) { const k = d.recurring.length; d.recurring = d.recurring.filter((r) => r.id !== id); if (d.recurring.length === k) throw fail(404, 'not_found', 'Recurring transaction not found.'); }

/**
 * Records one scheduled occurrence as a real transaction (explicitly requested by the user), optionally with changes. By default the next unpaid occurrence; `occurrenceDate`
 * names any scheduled occurrence (a skipped or late one). The transaction is linked to its SCHEDULED date, not the day it was recorded. Recording the same occurrence twice is refused.
 * Returns { id, completion } where completion is set only when THIS save paid the last unpaid occurrence of a finite series (and only once).
 */
export function recordRecurring(store, d, id, over = {}) {
  const t = d.recurring.find((x) => x.id === id); if (!t) throw fail(404, 'not_found', 'Recurring transaction not found.');
  const occurrence = over.occurrenceDate || nextDateOf(t); if (!occurrence) throw bad('This recurring transaction has ended.');
  const index = indexOfDate(t, occurrence); if (index < 0 || (t.endDate && occurrence > t.endDate)) throw bad('That date is not one of this series\u2019 scheduled dates.');
  const key = occurrenceKey(t, occurrence);
  if (d.txns.some((x) => x.recurringKey === key)) throw fail(409, 'duplicate', `The occurrence on ${D.fmt(occurrence)} has already been recorded.`);   // duplicate protection
  const input = templateTxn(t, over.date || occurrence, Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'date' && k !== 'occurrenceDate' && over[k] !== undefined)));
  const res = saveTxn(store, d, null, { ...input, recurringKey: key, recurringIndex: index });
  t.skipped = (t.skipped || []).filter((x) => x.date !== occurrence); t.lastRecordedDate = !t.lastRecordedDate || occurrence > t.lastRecordedDate ? occurrence : t.lastRecordedDate; t.updatedAt = now();
  const st = resyncRecurring(d, t); let completion = null;
  if (st.completed && !t.completionNotified) { t.completionNotified = true; completion = { id: t.id, name: t.name, paid: st.paid, total: st.total }; }
  return { ...res, completion, label: installmentLabel(t, { recurringKey: key, recurringIndex: index }, st.total) };
}
export function skipRecurring(d, id, i = {}) {
  const t = d.recurring.find((x) => x.id === id); if (!t) throw fail(404, 'not_found', 'Recurring transaction not found.');
  const occurrence = i.occurrenceDate || nextDateOf(t); if (!occurrence) throw bad('This recurring transaction has ended.');
  if (indexOfDate(t, occurrence) < 0) throw bad('That date is not one of this series\u2019 scheduled dates.');
  if (d.txns.some((x) => x.recurringKey === occurrenceKey(t, occurrence))) throw bad('That occurrence has already been paid.');
  if (!(t.skipped || []).some((x) => x.date === occurrence)) t.skipped = [...(t.skipped || []), { date: occurrence, at: now() }];
  t.updatedAt = now(); resyncRecurring(d, t);
}
// ---------- dashboard layout ----------
export const DASH_SECTIONS = ['quick', 'reminders', 'todoReminders', 'recurring', 'backup', 'summary', 'accounts', 'breakdown', 'spend', 'daily', 'budget', 'cards', 'todos', 'notes', 'recent'];
export function saveDashboardPrefs(d, prefs) {
  const known = new Set(DASH_SECTIONS), clean = (a) => [...new Set((Array.isArray(a) ? a : []).filter((x) => known.has(x)))];
  if (prefs == null) { delete d.settings.dashboard; return; }                         // restore defaults
  d.settings.dashboard = { order: clean(prefs.order), hidden: clean(prefs.hidden) };
}

// ---------- what-if planner (drafts live apart from the ledger: they never post, and nothing in the ledger reads them) ----------
import { startingBalances, planTotals, PLAN_SOURCES } from '../core/planner.js';
const planOf = (d, id) => { const p = d.plans.find((x) => x.id === id); if (!p) throw fail(404, 'not_found', 'Draft not found.'); return p; };
export const planOut = (p) => ({ ...p, totals: planTotals(p), sourceLabel: PLAN_SOURCES[p.source] });
/** Creates a draft. The starting balance must be chosen explicitly (no default) and is frozen here with its source and the time it was read. */
export function createPlan(store, d, i, today, nowIso) {
  const name = text(i.name, 'Draft name', 80, true);
  if (!PLAN_SOURCES[i.source]) throw bad('Choose the starting balance: Current Available Balance or Estimated Future Balance.', 'choose_source');
  const b = startingBalances(snap(d), today), startingPaise = i.source === 'future' ? b.futurePaise : b.availablePaise;
  const id = store.nextId('plans');
  d.plans.push({ id, name, source: i.source, startingPaise, asOf: nowIso, month: b.month, items: [], nextItemId: 1, createdAt: nowIso, updatedAt: nowIso });
  return id;
}
export function renamePlan(d, id, i, nowIso) { const p = planOf(d, id); p.name = text(i.name, 'Draft name', 80, true); p.updatedAt = nowIso; }
export function deletePlan(d, id) { planOf(d, id); d.plans = d.plans.filter((p) => p.id !== id); }
/** A planned item: label, a positive amount, an optional date. Undated items count in the totals too. */
export function savePlanItem(d, planId, itemId, i, nowIso) {
  const p = planOf(d, planId);
  if (!['income', 'expense'].includes(i.type)) throw bad('Choose planned income or planned expense.');
  const label = text(i.label, 'Label', 100, true), amount = amountOf(i.amountPaise, 'Amount'), date = i.date ? parseDate(i.date, 'Date') : null;
  if (itemId == null) { const id = p.nextItemId++; p.items.push({ id, type: i.type, label, amountPaise: amount, date }); p.updatedAt = nowIso; return id; }
  const it = p.items.find((x) => x.id === itemId); if (!it) throw fail(404, 'not_found', 'Planned item not found.');
  Object.assign(it, { type: i.type, label, amountPaise: amount, date }); p.updatedAt = nowIso; return itemId;
}
export function deletePlanItem(d, planId, itemId, nowIso) { const p = planOf(d, planId); const n = p.items.length; p.items = p.items.filter((x) => x.id !== itemId); if (p.items.length === n) throw fail(404, 'not_found', 'Planned item not found.'); p.updatedAt = nowIso; }
export const planDraft = (d, id) => planOut(planOf(d, id));

// ---------- automatic monthly budget split: the preview is pure; applying writes ordinary category / sub-category budgets, all or nothing ----------
import { previewSplit } from '../core/budgetsplit.js';
/** Applies a previewed split. Existing budgets that would change are never overwritten silently: the caller must pass confirmOverwrite. */
export function applyBudgetSplit(store, d, input, today) {
  const p = previewSplit(snap(d), input.month, today, input);
  if (p.status !== 'ok') throw bad(p.errors[0] || 'This split cannot be applied.', 'split_' + p.status);
  if (p.conflicts.length && !input.confirmOverwrite) throw bad(`This would change ${p.conflicts.length} existing budget${p.conflicts.length === 1 ? '' : 's'} (${p.conflicts.map((c) => c.name).join(', ')}). Confirm to replace ${p.conflicts.length === 1 ? 'it' : 'them'}.`, 'confirm_overwrite');
  const r = { created: 0, updated: 0, unchanged: 0, skippedZero: 0 };
  for (const b of p.buckets) for (const it of b.items) {
    if (it.skip) { r.skippedZero++; continue; }
    if (it.change === 'same') { r.unchanged++; continue; }
    saveBudget(store, d, { month: p.month, scope: it.scope, categoryId: it.scope === 'category' ? it.id : null, subCategoryId: it.scope === 'subcategory' ? it.id : null, amountPaise: it.targetPaise });
    if (it.change === 'new') r.created++; else r.updated++;
  }
  return r;
}
