// Transaction import (CSV / Excel): column mapping, validation with row- and field-level messages, duplicate detection, unmatched master resolution and an
// atomic commit. Every row is validated with the SAME rules as manual entry (it is dry-run through saveTxn on a throw-away copy of the data), so
// inactive methods, invalid sub-categories, missing funding sources etc. are caught per row. Unknown masters are never created silently, and a name is never
// "guessed": an ambiguous, inactive, ineligible or mismatched value is reported against its row and field instead.
import * as D from '../core/dates.js';
import * as Money from '../core/money.js';
import { PM, FUNDING_TYPES } from '../core/snapshot.js';
import { saveTxn } from '../local/finance.js';
import { MAX_ROWS, unquote, describeType } from './schema.js';

export { MAX_ROWS, templateCsv, templateXlsx, referenceCsv, HEAD, COLUMNS } from './schema.js';
export const FIELDS = [
  { key: 'date', label: 'Transaction date', required: true, aliases: ['date', 'transaction date', 'txn date', 'value date', 'posting date'] },
  { key: 'type', label: 'Transaction type', required: true, aliases: ['type', 'transaction type', 'txn type', 'kind'] },
  { key: 'amount', label: 'Amount', required: true, aliases: ['amount', 'amt', 'value', 'amount (inr)', 'amount (₹)', 'transaction amount'] },
  { key: 'category', label: 'Category', aliases: ['category', 'head'] },
  { key: 'subCategory', label: 'Sub-category', aliases: ['sub-category', 'sub category', 'subcategory'] },
  { key: 'channel', label: 'Payment channel / account', required: true, aliases: ['payment channel', 'payment method', 'channel', 'method', 'mode', 'account', 'from account', 'paid via'] },
  { key: 'funding', label: 'Funding source / to account', aliases: ['funding source', 'funding', 'funded by', 'paid from', 'to account', 'source account'] },
  { key: 'description', label: 'Description', aliases: ['description', 'details', 'narration', 'payee', 'particulars', 'memo'] },
  { key: 'notes', label: 'Notes', aliases: ['notes', 'note', 'remarks', 'comment', 'comments'] },
];
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const FUNDING = new Set(FUNDING_TYPES);

export function autoMap(headers) {
  const used = new Set(), map = {};
  for (const f of FIELDS) {
    const i = headers.findIndex((h, idx) => !used.has(idx) && f.aliases.includes(norm(h)));
    map[f.key] = i; if (i >= 0) used.add(i);
  }
  return map;
}

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** Accepts 2026-07-22, 22/07/2026, 22-07-2026, 22/Jul/2026, 22 Jul 2026 and Excel serial numbers. Day-first for numeric dd/mm/yyyy (Indian convention). An impossible date (31-02-2026) is null, never adjusted. */
export function parseDateLoose(s) {
  s = String(s ?? '').trim(); if (!s) return null;
  let m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s))) return ok(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{2}|\d{4})$/.exec(s))) return ok(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  if ((m = /^(\d{1,2})[/.\- ]([A-Za-z]{3,9})[/.\- ,]+(\d{2}|\d{4})$/.exec(s))) { const mon = MON[m[2].slice(0, 3).toLowerCase()]; if (mon) return ok(m[3].length === 2 ? 2000 + +m[3] : +m[3], mon, +m[1]); }
  if (/^\d{5}(\.\d+)?$/.test(s) && +s > 20000 && +s < 80000) return D.fromDayNum(Math.floor(+s) - 25569);   // Excel serial date (25569 = 1970-01-01)
  return null;
}
function ok(y, m, d) { const iso = D.iso(y, m, d); return D.isDate(iso) && y >= 2000 && y <= 2100 ? iso : null; }

const TYPES = { income: 'income', expense: 'expense', transfer: 'transfer' };
const byName = (list, key = (x) => norm(x.name)) => { const m = new Map(); for (const x of list) { const k = key(x); (m.get(k) ?? m.set(k, []).get(k)).push(x); } return m; };
/** Looks one name up. Never guesses: more than one active record with that name is 'ambiguous'. */
function look(map, key) {
  const all = map.get(key) || [], active = all.filter((x) => x.active);
  if (active.length === 1) return { found: active[0] };
  if (active.length > 1) return { ambiguous: active };
  if (all.length) return { inactive: all[0] };
  return {};
}

/**
 * Validates every row. Returns { items, unmatched, summary }. items[i].status: ready | duplicate | error | unmatched | skipped; item.fields lists { field, message }.
 * resolutions: { 'category:food': 12 | 'skip', 'method:gpay': 3, 'funding:hdfc': 4, 'subCategory:12|swiggy': 8 }.
 */
export function previewImport(rows, mapping, data, { resolutions = {}, includeDuplicates = false, enforceBalance = true } = {}) {
  if (rows.length > MAX_ROWS) throw new Error(`A file can have at most ${MAX_ROWS} rows. Split it into smaller files.`);
  const cats = byName(data.categories), pms = byName(data.paymentMethods), subs = byName(data.subCategories, (s) => `${s.categoryId}|${norm(s.name)}`), subsByName = byName(data.subCategories);
  const pmById = new Map(data.paymentMethods.map((p) => [p.id, p])), catById = new Map(data.categories.map((c) => [c.id, c]));
  const sigOf = (t) => [t.date, t.type, t.amountPaise, t.paymentMethodId, (t.type === 'transfer' ? t.toPaymentMethodId : t.fundingSourceId) || 0, norm(t.description)].join('|');
  const seen = new Set(data.txns.map(sigOf)), unmatched = new Map(), items = [];
  const work = JSON.parse(JSON.stringify(data)); let counter = 2_000_000_000; const shim = { nextId: () => ++counter, enforceBalance };
  const get = (row, key) => (mapping[key] >= 0 ? unquote(String(row[mapping[key]] ?? '').trim()) : '');
  const need = (kind, value, extra = '') => { const k = `${kind}:${extra}${norm(value)}`; const r = unmatched.get(k) || { key: k, kind, value, count: 0, context: extra }; r.count++; unmatched.set(k, r); };

  const pending = [];   // rows that passed the checks above; they are tried against the balances in DATE order below, whatever order the file lists them in
  rows.forEach((row, i) => {
    const line = i + 2, msgs = [], item = { line, row, status: 'ready', messages: msgs, fields: [], tx: null };
    items.push(item);
    const fail = (field, message) => { msgs.push(`${field}: ${message}`); item.fields.push({ field, message }); };
    const date = parseDateLoose(get(row, 'date')), type = TYPES[norm(get(row, 'type'))], amount = Money.tryParseRupees(get(row, 'amount')), desc = get(row, 'description'), notes = get(row, 'notes');
    if (!date) fail('Date', get(row, 'date') ? `"${get(row, 'date')}" is not a valid calendar date (use dd/MMM/yyyy, dd-mm-yyyy or yyyy-mm-dd; nothing is adjusted for you).` : 'is required (use dd/MMM/yyyy, dd-mm-yyyy or yyyy-mm-dd).');
    if (!type) fail('Type', get(row, 'type') ? `"${get(row, 'type')}" is not allowed. Use income, expense or transfer.` : 'is required: income, expense or transfer.');
    if (amount == null || amount <= 0) fail('Amount', 'must be a number greater than zero (at most 2 decimals).');
    if (msgs.length) { item.status = 'error'; return; }

    let skip = false, missing = false;
    const settle = (kind, label, value, map, key, extra = '') => {      // -> record id | null (reported against its field)
      const hit = look(map, key), res = resolutions[`${kind}:${extra}${norm(value)}`];
      if (hit.found) return hit.found.id;
      if (hit.ambiguous) { fail(label, `"${value}" matches ${hit.ambiguous.length} active records in Master Settings (${hit.ambiguous.map((x) => x.name).join(', ')}). Rename one of them so the name is unique, then import again.`); return null; }
      if (hit.inactive) { fail(label, `"${value}" is inactive in Master Settings. Reactivate it there, or use an active one.`); return null; }
      if (res === 'skip') { skip = true; return null; }
      if (res != null) return Number(res);
      missing = true; need(kind, value, extra); return null;
    };
    const method = (name, kind, label) => { if (!name) { fail(label, 'is required.'); return null; } return settle(kind, label, name, pms, norm(name)); };
    const tx = { type, date, amountPaise: amount, description: desc, notes, clientRequestId: undefined };
    const channelName = get(row, 'channel'), fundingName = get(row, 'funding');
    const typeOf = (id) => pmById.get(id)?.type;

    if (type === 'expense') {
      const cName = get(row, 'category'), sName = get(row, 'subCategory');
      if (!cName) fail('Category', 'is required for an expense.');
      else tx.categoryId = settle('category', 'Category', cName, cats, norm(cName));
      if (sName && tx.categoryId != null) {
        const hit = look(subs, `${tx.categoryId}|${norm(sName)}`);
        if (hit.found) tx.subCategoryId = hit.found.id;
        else if (hit.ambiguous) fail('Sub-category', `"${sName}" matches more than one active sub-category of ${catById.get(tx.categoryId)?.name}. Rename one so the name is unique.`);
        else if (hit.inactive) fail('Sub-category', `"${sName}" is inactive in Master Settings.`);
        else {
          const elsewhere = (subsByName.get(norm(sName)) || []).filter((s) => s.categoryId !== tx.categoryId);
          const res = resolutions[`subCategory:${tx.categoryId}|${norm(sName)}`];
          if (res === 'skip') skip = true; else if (res != null) tx.subCategoryId = Number(res);
          else if (elsewhere.length) fail('Sub-category', `"${sName}" belongs to ${elsewhere.map((s) => catById.get(s.categoryId)?.name).join(' / ')}, not to ${catById.get(tx.categoryId)?.name}. Fix the Category or the Sub-category.`);
          else { missing = true; need('subCategory', sName, tx.categoryId + '|'); }
        }
      }
      tx.paymentMethodId = method(channelName, 'method', 'Payment channel');
      const t = tx.paymentMethodId != null ? typeOf(tx.paymentMethodId) : null;
      if (t === PM.upi || t === PM.tapPay) {
        tx.fundingSourceId = method(fundingName, 'funding', 'Funding source');
        if (tx.fundingSourceId != null && !FUNDING.has(typeOf(tx.fundingSourceId))) fail('Funding source', `"${pmById.get(tx.fundingSourceId)?.name}" is a ${describeType(typeOf(tx.fundingSourceId))} and cannot fund a ${describeType(t)} payment. Use a bank account, debit card or credit card.`);
      } else if (t && fundingName) fail('Funding source', `is only used with UPI and Tap & Pay payments. "${pmById.get(tx.paymentMethodId)?.name}" is a ${describeType(t)}: leave Funding source blank.`);
    } else if (type === 'income') {
      tx.source = get(row, 'category') || desc || 'Imported income'; tx.paymentMethodId = method(channelName, 'method', 'Payment channel');
      const t = tx.paymentMethodId != null ? typeOf(tx.paymentMethodId) : null;
      if (t && t !== PM.bank && t !== PM.cash) fail('Payment channel', `income is received into a bank account or cash, not a ${describeType(t)}.`);
    } else {
      tx.paymentMethodId = method(channelName, 'method', 'Payment channel'); tx.toPaymentMethodId = method(fundingName, 'funding', 'Funding source');
      for (const [label, id] of [['Payment channel', tx.paymentMethodId], ['Funding source', tx.toPaymentMethodId]]) if (id != null && typeOf(id) !== PM.bank) fail(label, `a transfer is between bank accounts; "${pmById.get(id)?.name}" is a ${describeType(typeOf(id))}.`);
      if (tx.paymentMethodId != null && tx.paymentMethodId === tx.toPaymentMethodId) fail('Funding source', 'a transfer needs two different accounts.');
    }
    if (msgs.length) { item.status = 'error'; return; }
    if (missing) { item.status = 'unmatched'; msgs.push('Some names do not exist in your Master Settings. Match them below or skip these rows.'); return; }
    if (skip) { item.status = 'skipped'; msgs.push('Skipped as chosen.'); return; }
    const sig = sigOf(tx); item.sig = sig; item.tx = tx;
    if (seen.has(sig) && !includeDuplicates) { item.status = 'duplicate'; msgs.push('Looks like a duplicate of an existing or earlier transaction.'); return; }
    seen.add(sig); pending.push(item);
  });
  // every real transaction rule (including the per-account balance rule) is applied to a throw-away copy, oldest first and income before spending on the same day
  const rank = (t) => (t.type === 'income' ? 0 : t.type === 'transfer' ? 1 : 2);
  for (const it of [...pending].sort((a, b) => (a.tx.date < b.tx.date ? -1 : a.tx.date > b.tx.date ? 1 : rank(a.tx) - rank(b.tx)))) {
    try { saveTxn(shim, work, null, { ...it.tx, clientRequestId: undefined }); }
    catch (e) { it.status = 'error'; it.messages.push(e.message); it.fields.push({ field: '', message: e.message }); }
  }

  const count = (s) => items.filter((x) => x.status === s).length;
  return { items, unmatched: [...unmatched.values()], summary: { total: items.length, ready: count('ready'), duplicate: count('duplicate'), error: count('error'), unmatched: count('unmatched'), skipped: count('skipped') } };
}

/** Records every ready row inside the caller's atomic mutation: one failure rolls the whole import back. Returns { imported, duplicates }. */
export function commitImport(store, d, items) {
  let imported = 0, duplicates = 0;
  const rank = (t) => (t.type === 'income' ? 0 : t.type === 'transfer' ? 1 : 2);   // oldest first, income before spending on the same day: the same order the preview checked
  for (const it of items.filter((x) => x.status === 'ready').sort((a, b) => (a.tx.date < b.tx.date ? -1 : a.tx.date > b.tx.date ? 1 : rank(a.tx) - rank(b.tx)))) {
    const res = saveTxn(store, d, null, { ...it.tx, clientRequestId: 'imp:' + it.sig });
    if (res.duplicate) duplicates++; else imported++;
  }
  return { imported, duplicates };
}
