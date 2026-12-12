// All state-changing business operations (a port of the validated server-side service layer). Each function receives the store's
// data object and throws ApiException on invalid input; Store.mutate() makes the whole call atomic.
import * as D from '../core/dates.js';
import * as Money from '../core/money.js';
import { Snapshot, PM, PM_ALL, TX, NO_OPENING } from '../core/snapshot.js';
import { buildStatements, materializableCycles, validateConfig } from '../core/billing.js';
import { fail, bad } from '../core/errors.js';
import { sumBy, sortBy } from '../core/util.js';

export const MAX_PAISE = 100_000_000_000_00; // ₹1,000 crore sanity cap
const now = () => new Date().toISOString();
const COLOR = /^#[0-9a-fA-F]{6}$/;

export const snap = (d) => new Snapshot({
  categories: sortBy(d.categories, (c) => c.sortOrder, (c) => c.name), subCategories: sortBy(d.subCategories, (c) => c.name),
  paymentMethods: sortBy(d.paymentMethods, (p) => p.name), cards: sortBy(d.cards, (c) => c.name), txns: sortBy(d.txns, (t) => t.date, (t) => t.id),
  statementRows: sortBy(d.statementRows, (r) => r.cardId, (r) => r.cycleStart), payments: sortBy(d.payments, (p) => p.paymentDate, (p) => p.id),
  budgets: d.budgets, opening: d.opening || NO_OPENING,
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

// ---------- transactions ----------
export function saveTxn(store, d, id, i) {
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
  let cat = null, sub = null, pm = idOrNull(i.paymentMethodId), toPm = null, link = null, source = null, billDue = null;

  const method = (pid, allowCard, changed, label) => {
    const m = pid != null ? s.pmById.get(pid) : null;
    if (!m) throw bad(`${label} is required.`);
    if (!allowCard && m.type === PM.credit) throw bad(`${label} cannot be a credit card.`);
    if (!m.active && changed) throw bad(`${label} "${m.name}" is inactive.`);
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
    method(pm, true, existing?.paymentMethodId !== pm, 'Payment method');
    if (i.billDueDate) billDue = parseDate(i.billDueDate, 'Next due date');
    if (existing) {
      const refs = s.txns.filter((t) => t.type === TX.refund && t.linkedTxnId === existing.id);
      if (amount < sumBy(refs, (r) => r.amountPaise)) throw bad('Amount cannot be less than the refunds already recorded against this expense.');
      if (refs.some((r) => r.date < date)) throw bad('Date cannot be after a refund recorded against this expense.');
    }
  } else if (type === TX.income) {
    source = text(i.source, 'Income source', 100, true);
    method(pm, false, existing?.paymentMethodId !== pm, 'Receiving account');
  } else if (type === TX.transfer) {
    const to = idOrNull(i.toPaymentMethodId);
    method(pm, false, existing?.paymentMethodId !== pm, 'From account');
    method(to, false, existing?.toPaymentMethodId !== to, 'To account');
    if (pm === to) throw bad('Transfer accounts must be different.');
    toPm = to;
  } else { // refund
    const lid = existing?.linkedTxnId ?? idOrNull(i.linkedTxnId);
    const orig = lid != null ? s.txById.get(lid) : null;
    if (!orig || orig.type !== TX.expense) throw bad('A refund must be linked to an existing expense.');
    link = lid;
    const already = sumBy(s.txns.filter((t) => t.type === TX.refund && t.linkedTxnId === lid && t.id !== existing?.id), (t) => t.amountPaise);
    if (amount + already > orig.amountPaise) throw bad(`Total refunds (${Money.format(amount + already)}) cannot exceed the original expense (${Money.format(orig.amountPaise)}).`, 'refund_exceeds');
    if (date < orig.date) throw bad('A refund cannot be dated before the original expense.');
    if (s.isCardMethod(orig.paymentMethodId)) pm = null;
    else { pm ??= orig.paymentMethodId; method(pm, false, existing?.paymentMethodId !== pm, 'Refund received in'); }
  }

  const cr = i.clientRequestId && String(i.clientRequestId).trim() ? String(i.clientRequestId).trim() : null;
  if (!existing) {
    const nid = store.nextId('txns');
    d.txns.push({ id: nid, type, date, amountPaise: amount, categoryId: cat, subCategoryId: sub, paymentMethodId: pm, toPaymentMethodId: toPm, source, description: desc, notes: notes || null, linkedTxnId: link, billDueDate: billDue, clientRequestId: cr, createdAt: now(), updatedAt: now() });
    return { id: nid, duplicate: false };
  }
  const t = d.txns.find((x) => x.id === existing.id);
  Object.assign(t, { date, amountPaise: amount, categoryId: cat, subCategoryId: sub, paymentMethodId: pm, toPaymentMethodId: toPm, source, description: desc, notes: notes || null, billDueDate: billDue, updatedAt: now() });
  if (type === TX.expense && !s.isCardMethod(pm)) {
    for (const r of d.txns) if (r.linkedTxnId === t.id && (r.paymentMethodId == null || s.isCardMethod(r.paymentMethodId))) r.paymentMethodId = pm;
  }
  return { id: t.id, duplicate: false };
}

export function deleteTxn(d, id) {
  const t = d.txns.find((x) => x.id === id);
  if (!t) throw fail(404, 'not_found', 'Transaction not found.');
  if (t.type === TX.expense && d.txns.some((x) => x.linkedTxnId === id)) throw fail(409, 'has_refunds', 'This expense has refunds. Delete the refunds first.');
  d.txns = d.txns.filter((x) => x.id !== id);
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

export function savePaymentMethod(store, d, id, i) {
  const name = text(i.name, 'Payment method name', 60, id == null);
  if (id == null) {
    if (!i.type || !PM_ALL.includes(i.type)) throw bad('Choose a payment method type.');
    if (i.type === PM.credit) throw bad('Add credit cards under Master Settings > Credit Cards; they create their payment method automatically.');
    if (dupName(d.paymentMethods, name, null)) throw fail(409, 'duplicate', 'A payment method with this name already exists.');
    const nid = store.nextId('paymentMethods');
    d.paymentMethods.push({ id: nid, name, type: i.type, active: true, cardId: null });
    return nid;
  }
  const cur = d.paymentMethods.find((p) => p.id === id); if (!cur) throw fail(404, 'not_found', 'Payment method not found.');
  const nn = name || cur.name;
  if (dupName(d.paymentMethods, nn, id)) throw fail(409, 'duplicate', 'A payment method with this name already exists.');
  cur.name = nn; cur.active = i.active ?? cur.active;
  if (cur.cardId != null) { const card = d.cards.find((c) => c.id === cur.cardId); if (card) { card.name = nn; card.active = cur.active; } }
  return id;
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

export function payStatement(store, d, key, i, today) {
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
  if (!pm || !pm.active || pm.type === PM.credit) throw bad('Choose the active account used for payment.');
  const sid = persistView(store, d, v);
  const nid = store.nextId('payments');
  d.payments.push({ id: nid, cardId: v.cardId, statementId: sid, amountPaise: amount, paymentDate: date, fromPaymentMethodId: pid, notes: text(i.notes, 'Notes', 500) || null,
    clientRequestId: i.clientRequestId && String(i.clientRequestId).trim() ? String(i.clientRequestId).trim() : null, createdAt: now() });
  return nid;
}

export function editPayment(d, id, i, today) {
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
  if (!pm || pm.type === PM.credit || (!pm.active && from !== p.fromPaymentMethodId)) throw bad('Choose a valid account used for payment.');
  const row = d.payments.find((x) => x.id === id);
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

export function setOpeningBalance(d, amountPaise, month) {
  if (!D.isMonth(month)) throw bad('Effective month must be YYYY-MM.');
  if (!Number.isInteger(amountPaise) || Math.abs(amountPaise) > MAX_PAISE) throw bad('Opening balance is out of range.');
  d.opening = { amountPaise, effectiveMonth: month };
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
