// ONE schema for the import template, the template's dropdowns, the CSV reference and "Export for import". The importer, the template and the
// exporter all read this file, so a file the app writes is always a file the app reads (same sheet, headers, column order and field conventions).
import { Workbook, excelDate } from '../export/xlsxwriter.js';
import { FUNDING_TYPES, PM } from '../core/snapshot.js';

export const MAX_ROWS = 5000;
export const SHEET = 'Transactions';                       // the importer reads the FIRST sheet; the transactions sheet always comes first
export const TYPES = ['income', 'expense', 'transfer'];
export const COLUMNS = [                                   // order matters: it is the column order of every template and export
  { key: 'date', header: 'Date', width: 14 },
  { key: 'type', header: 'Type', width: 12 },
  { key: 'amount', header: 'Amount', width: 14 },
  { key: 'category', header: 'Category', width: 22 },
  { key: 'subCategory', header: 'Sub-category', width: 22 },
  { key: 'channel', header: 'Payment channel', width: 26 },
  { key: 'funding', header: 'Funding source', width: 26 },
  { key: 'description', header: 'Description', width: 34 },
  { key: 'notes', header: 'Notes', width: 30 },
];
export const HEAD = COLUMNS.map((c) => c.header);
const FUNDING_SET = new Set(FUNDING_TYPES);
const typeLabel = { cash: 'cash', upi: 'UPI', tap_pay: 'Tap & Pay', bank: 'bank account', debit_card: 'debit card', credit_card: 'credit card', other: 'other' };
export const describeType = (t) => typeLabel[t] || t;

/** Names that can be chosen for NEW rows, straight from the current Master Settings (nothing is hard-coded). */
export function masterLists(data) {
  const cats = data.categories.filter((c) => c.active), pms = data.paymentMethods.filter((p) => p.active);
  return {
    types: TYPES,
    categories: cats.map((c) => c.name),
    subsByCategory: cats.map((c) => ({ category: c.name, subs: data.subCategories.filter((s) => s.categoryId === c.id && s.active).map((s) => s.name) })),
    channels: pms.map((p) => p.name),
    fundings: pms.filter((p) => FUNDING_SET.has(p.type)).map((p) => p.name),
    channelInfo: pms.map((p) => ({ name: p.name, type: p.type })),
  };
}

// ---------------------------------------------------------------- values as files write them
/** dd/MMM/yyyy (the app's own display format; the importer reads it back). */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dateText = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${MON[Number(m) - 1]}/${y}`; };
export const amountText = (paise) => `${Math.trunc(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;
const dangerous = /^[=+\-@\t\r]/;
/** CSV cells that a spreadsheet would run as a formula get a leading apostrophe; the importer removes it again (see unquote). */
export const csvSafe = (v) => { const s = String(v ?? ''); return dangerous.test(s) ? "'" + s : s; };
export const unquote = (s) => (/^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s);
export function csvLine(cells) { return cells.map((v) => { const s = String(v ?? ''); return /[",\r\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(','); }
export const csvFile = (rows) => rows.map(csvLine).join('\r\n') + '\r\n';

// ---------------------------------------------------------------- the workbook
const HOW = [
  'Fill one transaction per row on the Transactions sheet. Keep the headings exactly as they are.',
  'Type: income, expense or transfer.',
  'Date: type 22/Jul/2026, 22-07-2026, 22/07/2026 or 2026-07-22 (day first), or use a real Excel date. An impossible date such as 31-02-2026 is rejected, never adjusted.',
  'Amount: rupees, up to 2 decimals, greater than zero.',
  'Expense: Category is required; Sub-category must belong to that Category (pick the Category first, then the Sub-category list follows it).',
  'Payment channel: how you paid. For UPI and Tap & Pay, Funding source is required: the bank account, debit card or credit card that really paid. For other methods leave Funding source blank.',
  'Income: the Category column holds the income source (for example Salary); Payment channel is the account that received it.',
  'Transfer: Payment channel = the bank account sent from; Funding source = the bank account received into. Transfers are not income or expenses.',
  'Dropdowns come from your current Master Settings. Pasting a value that is not in them is still checked when you import: Artha never creates master records and never guesses a match.',
];
const EXAMPLES = [['22/Jul/2026', 'expense', '450.00', 'Food', 'Swiggy', 'Google Pay', 'Personal Bank Account', 'Lunch', ''], ['01/Jul/2026', 'income', '60000', 'Salary', '', 'Personal Bank Account', '', 'July salary', ''], ['05/Jul/2026', 'transfer', '5000', '', '', 'Personal Bank Account', 'Savings Account', 'Move to savings', '']];

const q = (name) => `'${name.replace(/'/g, "''")}'`;
/**
 * Builds the workbook. `rows` are already in column order (strings and numbers; a date is {date:'yyyy-mm-dd'} so it becomes a real Excel date).
 * Dropdowns: Type, Category, dependent Sub-category (follows the Category in the same row), Payment channel, Funding source.
 */
export function buildWorkbook(data, rows = [], { notes = [] } = {}) {
  const L = masterLists(data), wb = new Workbook(), ws = wb.add(SHEET), lists = wb.add('Lists');
  COLUMNS.forEach((c, i) => { ws.set(1, i + 1, c.header, { bold: true, color: '#FFFFFF', fill: '#1e3a8a' }); ws.width(i + 1, c.width); });
  rows.forEach((row, ri) => row.forEach((v, ci) => {
    if (v == null || v === '') return;
    if (ci === 0 && v.date) ws.set(ri + 2, 1, excelDate(v.date), { numFmt: 'dd/mmm/yyyy' });
    else if (ci === 2 && typeof v === 'number') ws.set(ri + 2, 3, v, { numFmt: '#,##0.00' });
    else ws.set(ri + 2, ci + 1, v);
  }));
  ws.freeze = 1; ws.filter = `A1:${String.fromCharCode(64 + COLUMNS.length)}${Math.max(2, rows.length + 1)}`;

  // Lists sheet: A Type | B Category | C Payment channel | D Funding source | (E blank) | F... one column per category holding its sub-categories (header = category name)
  const H = { bold: true, fill: '#e2e8f0' };
  [['Type', L.types], ['Category', L.categories], ['Payment channel', L.channels], ['Funding source', L.fundings]].forEach(([title, values], ci) => { lists.set(1, ci + 1, title, H); values.forEach((v, ri) => lists.set(ri + 2, ci + 1, v)); lists.width(ci + 1, 28); });
  const SUB0 = 6; L.subsByCategory.forEach((c, i) => { lists.set(1, SUB0 + i, c.category, H); c.subs.forEach((s, ri) => lists.set(ri + 2, SUB0 + i, s)); lists.width(SUB0 + i, 22); });
  const col = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
  const range = (c, n) => `Lists!$${c}$2:$${c}$${Math.max(2, n + 1)}`;
  const lastSub = col(SUB0 + Math.max(0, L.subsByCategory.length - 1)), end = MAX_ROWS + 1;
  const head = `Lists!$F$1:$${lastSub}$1`, at = `MATCH($D2,${head},0)-1`;
  const dependent = `OFFSET(Lists!$F$2,0,${at},MAX(1,COUNTA(OFFSET(Lists!$F$2,0,${at},200,1))),1)`;   // the sub-categories of the category in this row
  ws.validations.push(
    { sqref: `B2:B${end}`, formula: range('A', L.types.length), title: 'Type', error: 'Type must be income, expense or transfer.' },
    { sqref: `D2:D${end}`, formula: range('B', L.categories.length), style: 'warning', title: 'Category', error: 'This Category is not in your Master Settings. For income this column is the income source, so other text is allowed; for expenses the import will ask you to match it.' },
    { sqref: `E2:E${end}`, formula: dependent, style: 'warning', title: 'Sub-category', error: 'Pick the Category first. This Sub-category is not one of that Category’s sub-categories, so the import will flag it.' },
    { sqref: `F2:F${end}`, formula: range('C', L.channels.length), title: 'Payment channel', error: 'This Payment channel is not an active record in your Master Settings.' },
    { sqref: `G2:G${end}`, formula: range('D', L.fundings.length), title: 'Funding source', error: 'Funding source must be an active bank account, debit card or credit card from Master Settings.' });

  const hp = wb.add('How to fill'); HOW.forEach((t, i) => hp.set(i + 1, 1, t)); hp.width(1, 130);
  hp.set(HOW.length + 2, 1, 'Examples (type your own rows on the Transactions sheet, not here)', { bold: true });
  EXAMPLES.forEach((r, i) => hp.set(HOW.length + 3 + i, 1, r.join('  |  ')));
  if (notes.length) {
    const nt = wb.add('Round-trip notes'); ['Reference', 'Date', 'Amount', 'What cannot round-trip'].forEach((t, i) => nt.set(1, i + 1, t, { bold: true, color: '#FFFFFF', fill: '#b45309' }));
    notes.forEach((n, i) => { nt.set(i + 2, 1, n.ref || ''); nt.set(i + 2, 2, n.date || ''); nt.set(i + 2, 3, n.amount || ''); nt.set(i + 2, 4, n.issue); });
    nt.width(1, 18); nt.width(2, 14); nt.width(3, 14); nt.width(4, 100); nt.freeze = 1;
  }
  return wb;
}

/** Header only: no sample rows, so an untouched template can never be imported as real data. */
export const templateCsv = () => '﻿' + csvFile([HEAD]);
export const templateXlsx = (data) => buildWorkbook(data).save();

/** The accepted values as a SEPARATE csv (a csv cannot hold dropdowns, and help rows must never sit inside the transaction data). */
export function referenceCsv(data) {
  const L = masterLists(data), out = [['List', 'Value', 'Belongs to / detail']];
  L.types.forEach((t) => out.push(['Type', t, t === 'transfer' ? 'Payment channel = from bank account, Funding source = to bank account' : '']));
  L.categories.forEach((c) => out.push(['Category', c, 'For income rows this column is the income source (any text)']));
  L.subsByCategory.forEach((c) => c.subs.forEach((s) => out.push(['Sub-category', s, c.category])));
  L.channelInfo.forEach((p) => out.push(['Payment channel', p.name, describeType(p.type)]));
  L.fundings.forEach((f) => out.push(['Funding source', f, 'Only for UPI / Tap & Pay rows (and the receiving account of a transfer)']));
  ['22/Jul/2026', '22-07-2026', '22/07/2026', '2026-07-22'].forEach((d) => out.push(['Date format', d, 'All read as 22 July 2026 (day first)']));
  out.push(['Amount', '450.00', 'Rupees, up to 2 decimals, greater than zero']);
  return '﻿' + csvFile(out);
}

// ---------------------------------------------------------------- export in this format
/** One transaction -> one row in COLUMNS order, plus anything about it that this format cannot carry. */
export function toRow(t, data) {
  const pm = (id) => data.paymentMethods.find((p) => p.id === id), name = (id) => (id == null ? '' : pm(id)?.name ?? ''), issues = [];
  const cat = data.categories.find((c) => c.id === t.categoryId)?.name || '', sub = data.subCategories.find((s) => s.id === t.subCategoryId)?.name || '';
  const channel = pm(t.paymentMethodId); let funding = '', category = cat, subCategory = sub;
  if (t.type === 'income') { category = t.source || ''; subCategory = ''; }
  else if (t.type === 'transfer') { funding = name(t.toPaymentMethodId); category = ''; subCategory = ''; }
  else if (t.type === 'expense') {
    if (channel && (channel.type === PM.upi || channel.type === PM.tapPay)) { funding = name(t.fundingSourceId); if (!t.fundingSourceId) issues.push('The funding source of this UPI / Tap & Pay payment is not reconciled yet. Fill in "Funding source" before importing it again.'); }
    else if (t.fundingSourceId) issues.push('Funding source is only used with UPI / Tap & Pay, so it is not written.');
  }
  if (t.billDueDate) issues.push('Its next due date (' + dateText(t.billDueDate) + ') has no column in this format and is not exported.');
  if (t.recurringKey) issues.push('Its recurring-series link and installment label (for example EMI 2/4) are not part of this format; the row imports as a plain transaction.');
  if (t.linkedTxnId) issues.push('Its link to another transaction is not part of this format.');
  for (const [label, id] of [['Payment channel', t.paymentMethodId], ['Funding source', t.fundingSourceId], ['Receiving account', t.toPaymentMethodId]]) if (id != null && pm(id) && !pm(id).active) issues.push(`${label} "${pm(id).name}" is inactive in Master Settings, so importing this row again will be refused until it is reactivated.`);
  if (t.categoryId != null && data.categories.find((c) => c.id === t.categoryId && !c.active)) issues.push(`Category "${cat}" is inactive in Master Settings.`);
  return { cells: [{ date: t.date, text: dateText(t.date) }, t.type, { paise: t.amountPaise }, category, subCategory, channel?.name || '', funding, t.description || '', t.notes || ''], issues };
}

/**
 * Builds the export: rows for every income / expense / transfer in the range, and a list of everything that cannot round-trip (refunds, card-bill payments,
 * fields without a column). Nothing is imported or changed.
 */
export function exportForImport(data, { from = '', to = '' } = {}) {
  const inRange = (d) => (!from || d >= from) && (!to || d <= to), rows = [], notes = [], skipped = { refunds: 0, payments: 0 };
  for (const t of [...data.txns].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))) {
    if (!inRange(t.date)) continue;
    if (t.type === 'refund') { skipped.refunds++; notes.push({ ref: 'Refund #' + t.id, date: dateText(t.date), amount: amountText(t.amountPaise), issue: 'Refunds are not part of this format (they are linked to the expense they refund, and are not income). Not exported.' }); continue; }
    if (!['income', 'expense', 'transfer'].includes(t.type)) continue;
    const r = toRow(t, data); rows.push({ id: t.id, cells: r.cells, issues: r.issues });
    for (const issue of r.issues) notes.push({ ref: 'Row ' + (rows.length + 1) + ' (#' + t.id + ')', date: dateText(t.date), amount: amountText(t.amountPaise), issue });
  }
  for (const p of data.payments || []) if (p.paymentDate && inRange(p.paymentDate)) { skipped.payments++; notes.push({ ref: 'Card payment #' + p.id, date: dateText(p.paymentDate), amount: amountText(p.amountPaise), issue: 'Credit-card bill payments are settlements, not expenses, and are not part of this format. Not exported.' }); }
  return { rows, notes, skipped };
}
export const xlsxRows = (rows) => rows.map((r) => [{ date: r.cells[0].date }, r.cells[1], r.cells[2].paise / 100, ...r.cells.slice(3)]);
export const csvRows = (rows) => rows.map((r) => [r.cells[0].text, r.cells[1], amountText(r.cells[2].paise), ...r.cells.slice(3).map(csvSafe)]);
export const exportXlsx = (data, ex) => buildWorkbook(data, xlsxRows(ex.rows), { notes: ex.notes }).save();
export const exportCsv = (ex) => '﻿' + csvFile([HEAD, ...csvRows(ex.rows)]);
export const notesCsv = (ex) => '﻿' + csvFile([['Reference', 'Date', 'Amount', 'What cannot round-trip'], ...ex.notes.map((n) => [n.ref, n.date, n.amount, n.issue])]);
