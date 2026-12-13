// Transaction import (CSV / Excel): column mapping, validation with row-level messages, duplicate detection, unmatched master resolution and an
// atomic commit. Every row is validated with the SAME rules as manual entry (it is dry-run through saveTxn on a throw-away copy of the data), so
// inactive methods, invalid sub-categories, missing funding sources etc. are caught per row. Unknown masters are never created silently.
import * as D from '../core/dates.js';
import * as Money from '../core/money.js';
import { PM } from '../core/snapshot.js';
import { saveTxn } from '../local/finance.js';
import { Workbook } from '../export/xlsxwriter.js';

export const MAX_ROWS = 5000;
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

export function autoMap(headers) {
  const used = new Set(), map = {};
  for (const f of FIELDS) {
    const i = headers.findIndex((h, idx) => !used.has(idx) && f.aliases.includes(norm(h)));
    map[f.key] = i; if (i >= 0) used.add(i);
  }
  return map;
}

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** Accepts 2026-07-22, 22/07/2026, 22-07-2026, 22/Jul/2026, 22 Jul 2026 and Excel serial numbers. Day-first for numeric dd/mm/yyyy (Indian convention). */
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

/**
 * Validates every row. Returns { items, unmatched, summary }. items[i].status: ready | duplicate | error | unmatched | skipped.
 * resolutions: { 'category:food': 12 | 'skip', 'method:gpay': 3, 'funding:hdfc': 4, 'subCategory:12|swiggy': 8 }.
 */
export function previewImport(rows, mapping, data, { resolutions = {}, includeDuplicates = false, enforceBalance = true } = {}) {
  if (rows.length > MAX_ROWS) throw new Error(`A file can have at most ${MAX_ROWS} rows. Split it into smaller files.`);
  const cats = new Map(data.categories.map((c) => [norm(c.name), c])), pms = new Map(data.paymentMethods.map((p) => [norm(p.name), p]));
  const subs = new Map(data.subCategories.map((s) => [`${s.categoryId}|${norm(s.name)}`, s]));
  const sigOf = (t) => [t.date, t.type, t.amountPaise, t.paymentMethodId, (t.type === 'transfer' ? t.toPaymentMethodId : t.fundingSourceId) || 0, norm(t.description)].join('|');
  const seen = new Set(data.txns.map(sigOf)), unmatched = new Map(), items = [];
  const work = JSON.parse(JSON.stringify(data)); let counter = 2_000_000_000; const shim = { nextId: () => ++counter, enforceBalance };
  const get = (row, key) => (mapping[key] >= 0 ? String(row[mapping[key]] ?? '').trim() : '');
  const need = (kind, value, extra = '') => { const k = `${kind}:${extra}${norm(value)}`; const r = unmatched.get(k) || { key: k, kind, value, count: 0, context: extra }; r.count++; unmatched.set(k, r); };
  const resolve = (kind, value, found, extra = '') => {
    if (found) return { id: found.id };
    const res = resolutions[`${kind}:${extra}${norm(value)}`];
    if (res === 'skip') return { skip: true }; if (res != null) return { id: Number(res) };
    return { missing: true };
  };

  const pending = [];   // rows that passed the checks above; they are tried against the balances in DATE order below, whatever order the file lists them in
  rows.forEach((row, i) => {
    const line = i + 2, msgs = [], item = { line, row, status: 'ready', messages: msgs, tx: null };
    items.push(item);
    const date = parseDateLoose(get(row, 'date')), type = TYPES[norm(get(row, 'type'))], amount = Money.tryParseRupees(get(row, 'amount')), desc = get(row, 'description'), notes = get(row, 'notes');
    if (!date) msgs.push('Date is missing or not a valid date (use dd/mm/yyyy, dd/MMM/yyyy or yyyy-mm-dd).');
    if (!type) msgs.push('Type must be income, expense or transfer.');
    if (amount == null || amount <= 0) msgs.push('Amount must be a number greater than zero (max 2 decimals).');
    if (msgs.length) { item.status = 'error'; return; }
    const channelName = get(row, 'channel'), fundingName = get(row, 'funding'); let skip = false, missing = false;
    const method = (name, kind) => { const found = pms.get(norm(name)); if (!name) { msgs.push(kind === 'funding' ? 'Funding source / to account is required.' : 'Payment channel / account is required.'); return null; } const r = resolve(kind, name, found); if (r.missing) { missing = true; need(kind, name); return null; } if (r.skip) { skip = true; return null; } return r.id; };
    const tx = { type, date, amountPaise: amount, description: desc, notes, clientRequestId: undefined };
    if (type === 'expense') {
      const cName = get(row, 'category'), sName = get(row, 'subCategory');
      if (!cName) msgs.push('Category is required for an expense.');
      else { const found = cats.get(norm(cName)); const r = resolve('category', cName, found); if (r.missing) { missing = true; need('category', cName); } else if (r.skip) skip = true; else tx.categoryId = r.id; }
      if (sName && tx.categoryId != null) { const found = subs.get(`${tx.categoryId}|${norm(sName)}`); const r = resolve('subCategory', sName, found, tx.categoryId + '|'); if (r.missing) { missing = true; need('subCategory', sName, tx.categoryId + '|'); } else if (r.skip) skip = true; else tx.subCategoryId = r.id; }
      tx.paymentMethodId = method(channelName, 'method');
      const pm = tx.paymentMethodId != null ? data.paymentMethods.find((p) => p.id === tx.paymentMethodId) : null;
      if (pm && (pm.type === PM.upi || pm.type === PM.tapPay)) { tx.fundingSourceId = method(fundingName, 'funding'); }
    } else if (type === 'income') { tx.source = get(row, 'category') || desc || 'Imported income'; tx.paymentMethodId = method(channelName, 'method'); }
    else { tx.paymentMethodId = method(channelName, 'method'); tx.toPaymentMethodId = method(fundingName, 'funding'); }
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
    catch (e) { it.status = 'error'; it.messages.push(e.message); }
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

// ---------------------------------------------------------------- templates
const HEAD = ['Date', 'Type', 'Amount', 'Category', 'Sub-category', 'Payment channel', 'Funding source', 'Description', 'Notes'];
function examples(data) {
  const cat = data.categories.find((c) => c.active) || { name: 'Food' }, sub = data.subCategories.find((s) => s.categoryId === cat.id && s.active)?.name || '';
  const upi = data.paymentMethods.find((p) => p.type === 'upi' && p.active)?.name || 'Google Pay', bank = data.paymentMethods.find((p) => p.type === 'bank' && p.active)?.name || 'Personal Bank Account';
  const bank2 = data.paymentMethods.find((p) => p.type === 'bank' && p.active && p.name !== bank)?.name || 'Savings Account';
  return [['22/Jul/2026', 'expense', '450.00', cat.name, sub, upi, bank, 'Lunch', ''], ['01/Jul/2026', 'income', '60000', 'Salary', '', bank, '', 'July salary', ''], ['05/Jul/2026', 'transfer', '5000', '', '', bank, bank2, 'Move to savings', '']];
}
export function templateCsv(data) {
  const q = (v) => (/[",\n;]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);
  return [HEAD, ...examples(data)].map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}
export function templateXlsx(data) {
  const wb = new Workbook(), ws = wb.add('Transactions');
  HEAD.forEach((h, i) => { ws.set(1, i + 1, h, { bold: true, color: '#FFFFFF', fill: '#1e3a8a' }); ws.width(i + 1, i === 7 ? 30 : 18); });
  examples(data).forEach((r, ri) => r.forEach((v, ci) => { if (v !== '') ws.set(ri + 2, ci + 1, v); })); ws.freeze = 1;
  const li = wb.add('Valid values'); li.set(1, 1, 'Categories', { bold: true }); li.set(1, 2, 'Sub-categories', { bold: true }); li.set(1, 4, 'Payment methods', { bold: true }); li.set(1, 5, 'Type', { bold: true });
  let r = 2; for (const c of data.categories) { li.set(r, 1, c.name); li.set(r, 2, data.subCategories.filter((s) => s.categoryId === c.id).map((s) => s.name).join(', ')); r++; }
  r = 2; for (const p of data.paymentMethods) { li.set(r, 4, p.name); li.set(r, 5, p.type + (p.active ? '' : ' (inactive)')); r++; }
  li.width(1, 24); li.width(2, 50); li.width(4, 28); li.width(5, 18);
  const hp = wb.add('How to fill'); ['Type: income, expense or transfer.', 'Date: dd/MM/yyyy, dd/MMM/yyyy (e.g. 22/Jul/2026) or yyyy-mm-dd.', 'Amount: rupees, up to 2 decimals.', 'Expense: Category is required; Sub-category must belong to it.',
    'Payment channel: the method used. For UPI and Tap & Pay, Funding source must be a bank account, debit card or credit card.', 'Income: Category column is used as the income source; Payment channel is the receiving bank account / cash.',
    'Transfer: Payment channel = from bank account, Funding source = to bank account.', 'Names must already exist in Master Settings (see the Valid values sheet). Artha never creates them silently.'].forEach((t, i) => hp.set(i + 1, 1, t)); hp.width(1, 120);
  return wb.save();
}
