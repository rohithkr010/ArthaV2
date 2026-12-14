// Builds the Excel workbooks from the same report model the screens use, so totals always reconcile.
import { Workbook, colLetter, excelDate } from './xlsxwriter.js';
import * as D from '../core/dates.js';
import { TX } from '../core/snapshot.js';
import { sortBy, groupBy, sumBy } from '../core/util.js';

const CUR = '"₹"#,##0.00;[Red]-"₹"#,##0.00', DATE = 'dd/mmm/yyyy', PCT = '0.0%';
const HEADER = '#1e3a8a', BAND = '#e0e7ff', TOTAL = '#f1f5f9';
const R = (p) => p / 100;

export function safeSheetName(name, used) {
  let n = String(name).replace(/[\[\]:*?/\\]/g, '').trim().replace(/^'+|'+$/g, '');
  if (!n) n = 'Sheet';
  if (n.toLowerCase() === 'history') n = 'History 2';
  n = n.slice(0, 31);
  let cand = n, k = 2;
  while (used.has(cand.toLowerCase())) { const suffix = ` (${k++})`; cand = (n.length + suffix.length > 31 ? n.slice(0, 31 - suffix.length) : n) + suffix; }
  used.add(cand.toLowerCase()); return cand;
}

function newSheet(wb, used, name, title, r, cols) {
  const ws = wb.add(safeSheetName(name, used));
  ws.set(1, 1, title, { bold: true, size: 15 });
  ws.set(2, 1, `Period: ${D.fmt(r.from, 'dd/MMM/yyyy')} to ${D.fmt(r.to, 'dd/MMM/yyyy')}   |   Filters: ${r.filterText}   |   Generated: ${D.fmt(r.generatedOn, 'dd/MMM/yyyy')}`, { color: '#475569' });
  cols.forEach(([label, w], i) => { ws.set(4, i + 1, label, { bold: true, color: '#FFFFFF', fill: HEADER, wrap: true, valign: 'center' }); ws.width(i + 1, w); });
  ws.freeze = 4; ws.hdrCols = cols.length; ws.row = 5;
  return ws;
}
const cur = (ws, r, c, p) => ws.set(r, c, R(p), { numFmt: CUR });
const dat = (ws, r, c, d) => { if (d) ws.set(r, c, excelDate(d), { numFmt: DATE }); };
const money = (ws, r, c, f, v) => ws.formula(r, c, f, v, { numFmt: CUR });
const totalRow = (ws, row, cols) => ws.style(row, 1, row, cols, { bold: true, fill: TOTAL, borderTop: true });
const filter = (ws, cols) => { if (ws.row - 1 >= 4) ws.filter = `A4:${colLetter(cols)}${Math.max(ws.row - 1, 5)}`; };
const cfRed = (wb) => wb.dxf('#fee2e2', '#991b1b'), cfAmber = (wb) => wb.dxf('#fef3c7', '#92400e');

export async function buildXlsx(r, s, kind = 'complete') {
  const wb = new Workbook(), used = new Set();
  kind = (kind || 'complete').toLowerCase();
  summarySheet(wb, used, r);
  if (kind === 'detailed' || kind === 'complete') { transactionSheet(wb, used, r); refundSheet(wb, used, r); cardPaymentSheet(wb, used, r); recurringSheet(wb, used, r); }
  if (kind === 'complete') {
    categorySheet(wb, used, r); subCategorySheet(wb, used, r); cardDuesSheet(wb, used, r); incomeSheet(wb, used, r); methodSheet(wb, used, r); fundingSheet(wb, used, r); accountSheet(wb, used, r); budgetSheet(wb, used, r); cashFlowSheet(wb, used, r);
    // one worksheet per category, generated dynamically from the category master (categories that have transactions in range)
    for (const c of sortBy(s.categories, (x) => x.sortOrder, (x) => x.name)) categoryDetailSheet(wb, used, r, c);
  }
  return wb.save();
}

function summarySheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Financial Summary', 'Financial Summary', r, [['Metric', 46], ['Amount', 20], ['Note', 62]]), m = r.summary;
  let row = 5;
  const add = (label, paise, note = '', bold = false) => {
    ws.set(row, 1, label); if (paise != null) cur(ws, row, 2, paise); else ws.set(row, 2, 'Not set'); ws.set(row, 3, note);
    if (bold) ws.style(row, 1, row, 3, { bold: true }); return row++;
  };
  add('Opening balance', m.openingBalance, 'Carried forward from earlier periods');
  add('Total income and credits', m.income, 'Refunds and internal transfers are not income');
  const gross = add('Total expenses (gross)', m.grossExpenses, 'By transaction date, all payment methods');
  const refs = add('Total refunds', m.refunds);
  ws.set(row, 1, 'Net expenses'); money(ws, row, 2, `B${gross}-B${refs}`, R(m.grossExpenses - m.refunds)); ws.set(row, 3, 'Gross expenses minus refunds'); row++;
  add('   of which direct expenses', m.directExpenses, 'Cash / UPI / bank / debit');
  add('   of which credit card expenses', m.cardExpenses, 'Paid later via card statements');
  const cash = add('Actual cash balance', m.actualCashBalance, `At ${D.fmt(r.to, 'dd/MMM/yyyy')}: opening + income + direct refunds − direct expenses − card payments`, true);
  const cu = add('Current month credit card dues', m.currentMonthDues, `Unpaid, due in ${D.fmt(r.to, 'MMM yyyy')}`);
  const od = add('Overdue credit card dues', m.overdueDues, 'Unpaid, due before this month');
  const nx = add('Next month credit card dues', m.nextMonthDues, `Unpaid, due in ${D.fmt(D.addMonths(r.to, 1), 'MMM yyyy')} (includes unbilled estimates)`);
  const av = row; ws.set(row, 1, 'Current available balance'); money(ws, row, 2, `B${cash}-B${cu}-B${od}`, R(m.actualCashBalance - m.currentMonthDues - m.overdueDues));
  ws.set(row, 3, 'Actual cash − current month dues − overdue dues'); ws.style(row, 1, row, 3, { bold: true }); row++;
  ws.set(row, 1, 'Estimated future balance'); money(ws, row, 2, `B${av}-B${nx}`, R(m.actualCashBalance - m.currentMonthDues - m.overdueDues - m.nextMonthDues));
  ws.set(row, 3, 'Current available − next month dues (no assumed income or spending)'); ws.style(row, 1, row, 3, { bold: true }); row++;
  add('Budgeted amount (overall)', m.budgetedAmount, `Overall monthly budget for ${D.fmt(r.to, 'MMM yyyy')}`);
  add('Remaining budget', m.remainingBudget, 'Budget − net spending in the month');
  ws.set(row + 1, 1, 'Transactions in period (expenses + refunds)'); ws.set(row + 1, 2, m.transactionCount);
  ws.set(row + 3, 1, 'Notes', { bold: true });
  ws.set(row + 4, 1, 'Filters scope spending, refunds and transactions. Balances, income and card obligations are account-level and are not filtered.');
  ws.set(row + 5, 1, 'Credit card purchases are reported on their transaction date; their cash impact occurs on the actual payment date.');
  ws.style(5, 3, row, 3, { color: '#64748b' });
  ws.cf.push({ sqref: `B5:B${row}`, type: 'cellIs', operator: 'lessThan', formula: '0', dxf: cfRed(wb) });
}

function categorySheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Category Summary', 'Category Summary', r, [['Category', 28], ['Transactions', 14], ['Gross Expense', 18], ['Refund Amount', 18], ['Net Expense', 18], ['% of Total Net', 14], ['Budgeted Amount', 18], ['Remaining Budget', 18]]);
  let row = ws.row; const first = row;
  for (const c of r.categories) {
    ws.set(row, 1, c.name); ws.set(row, 2, c.count); cur(ws, row, 3, c.gross); cur(ws, row, 4, c.refund); money(ws, row, 5, `C${row}-D${row}`, R(c.gross - c.refund));
    ws.set(row, 6, c.pctOfTotal / 100, { numFmt: PCT });
    if (c.budget != null) { cur(ws, row, 7, c.budget); cur(ws, row, 8, c.remaining ?? 0); }
    row++;
  }
  const last = row - 1; ws.row = row + 1; ws.set(row, 1, 'Grand Total');
  if (last >= first) {
    ws.formula(row, 2, `SUM(B${first}:B${last})`, sumBy(r.categories, (c) => c.count));
    money(ws, row, 3, `SUM(C${first}:C${last})`, R(sumBy(r.categories, (c) => c.gross))); money(ws, row, 4, `SUM(D${first}:D${last})`, R(sumBy(r.categories, (c) => c.refund))); money(ws, row, 5, `SUM(E${first}:E${last})`, R(sumBy(r.categories, (c) => c.net)));
  }
  totalRow(ws, row, 8);
  if (last >= first) ws.cf.push({ sqref: `H${first}:H${last}`, type: 'cellIs', operator: 'lessThan', formula: '0', dxf: cfRed(wb) });
  ws.row = row + 1; filter(ws, 8); ws.filter = last >= first ? `A4:H${last}` : null;
}

function subCategorySheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Sub-category Summary', 'Sub-category Summary', r, [['Category', 26], ['Sub-category', 26], ['Transactions', 14], ['Gross Expense', 18], ['Refund Amount', 18], ['Net Amount', 18], ['% of Parent Category', 18]]);
  let row = ws.row; const subtotals = [];
  const cc = { 3: 0, 4: 0, 5: 0, 6: 0 };
  for (const [cat, g] of groupBy(r.subCategories, (x) => x.category)) {
    const first = row;
    for (const x of g) {
      ws.set(row, 1, x.category); ws.set(row, 2, x.subCategory); ws.set(row, 3, x.count); cur(ws, row, 4, x.gross); cur(ws, row, 5, x.refund); money(ws, row, 6, `D${row}-E${row}`, R(x.gross - x.refund));
      ws.set(row, 7, x.pctOfCategory / 100, { numFmt: PCT }); row++;
    }
    const last = row - 1; ws.set(row, 1, cat + ' Total');
    const sums = [sumBy(g, (x) => x.count), sumBy(g, (x) => x.gross), sumBy(g, (x) => x.refund), sumBy(g, (x) => x.net)];
    ws.formula(row, 3, `SUM(C${first}:C${last})`, sums[0]);
    [4, 5, 6].forEach((c, i) => { const l = colLetter(c); money(ws, row, c, `SUM(${l}${first}:${l}${last})`, R(sums[i + 1])); });
    totalRow(ws, row, 7); ws.style(row, 1, row, 7, { fill: BAND });
    subtotals.push({ row, sums }); row++;
  }
  ws.set(row, 1, 'Grand Total');
  if (subtotals.length) {
    // the grand total adds ONLY the subtotal rows, so nothing is counted twice
    ws.formula(row, 3, subtotals.map((x) => `C${x.row}`).join('+'), sumBy(subtotals, (x) => x.sums[0]));
    [4, 5, 6].forEach((c, i) => { const l = colLetter(c); money(ws, row, c, subtotals.map((x) => `${l}${x.row}`).join('+'), R(sumBy(subtotals, (x) => x.sums[i + 1]))); });
  }
  totalRow(ws, row, 7); ws.row = row + 1; ws.filter = `A4:G${Math.max(row - 1, 5)}`;
}

function categoryDetailSheet(wb, used, r, cat) {
  const rows = r.transactions.filter((t) => t.category === cat.name && (t.type === TX.expense || t.type === TX.refund));
  if (!rows.length) return;
  const ws = newSheet(wb, used, cat.name, cat.name + ' - Transactions', r, [['Sub-category', 22], ['Transaction ID', 14], ['Date', 14], ['Type', 10], ['Description', 36], ['Payment Method', 22], ['Credit Card', 20], ['Amount', 16], ['Net Effect', 16], ['Statement Date', 15], ['Due Date', 15], ['Status', 18], ['Linked ID', 11], ['Notes', 30]]);
  let row = ws.row; const subtotalRows = [];
  for (const [sub, g] of [...groupBy(rows, (x) => x.subCategory || '(No sub-category)')].sort((a, b) => a[0].localeCompare(b[0]))) {
    const first = row; let net = 0;
    for (const t of sortBy(g, (x) => x.date, (x) => x.id)) {
      const signed = t.type === TX.refund ? -t.amountPaise : t.amountPaise; net += signed;
      ws.set(row, 1, sub); ws.set(row, 2, t.id); dat(ws, row, 3, t.date); ws.set(row, 4, t.type); ws.set(row, 5, t.description); ws.set(row, 6, t.paymentMethod); ws.set(row, 7, t.creditCard);
      cur(ws, row, 8, t.amountPaise); money(ws, row, 9, t.type === TX.refund ? `-H${row}` : `H${row}`, R(signed)); dat(ws, row, 10, t.statementDate); dat(ws, row, 11, t.dueDate);
      ws.set(row, 12, t.paymentStatus); if (t.linkedTxnId != null) ws.set(row, 13, t.linkedTxnId); ws.set(row, 14, t.notes); row++;
    }
    ws.set(row, 1, sub + ' subtotal'); money(ws, row, 9, `SUM(I${first}:I${row - 1})`, R(net)); totalRow(ws, row, 14); ws.style(row, 1, row, 14, { fill: BAND });
    subtotalRows.push({ row, net }); row++;
  }
  ws.set(row, 1, cat.name + ' total (net)'); money(ws, row, 9, subtotalRows.map((x) => `I${x.row}`).join('+'), R(sumBy(subtotalRows, (x) => x.net))); totalRow(ws, row, 14);
  ws.row = row + 1; ws.filter = `A4:N${row - 1}`;
}

function transactionSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Transaction Details', 'Transaction Details', r, [['Transaction ID', 14], ['Transaction Date', 15], ['Transaction Type', 14], ['Category', 18], ['Sub-category', 18], ['Description', 36], ['Payment Channel', 22], ['Funding Source', 24], ['Credit Card Name', 20], ['Transaction Amount', 18], ['Linked Transaction ID', 14], ['Credit Card Statement Date', 16], ['Credit Card Payment Due Date', 16], ['Payment Status', 20], ['Notes', 30], ['Recurring Series / Installment', 28]]);
  let row = ws.row; const first = row;
  for (const t of r.transactions) {
    ws.set(row, 1, t.id); dat(ws, row, 2, t.date); ws.set(row, 3, t.type); ws.set(row, 4, t.category); ws.set(row, 5, t.subCategory); ws.set(row, 6, t.description); ws.set(row, 7, t.paymentChannel ?? t.paymentMethod); ws.set(row, 8, t.fundingSource ?? ''); ws.set(row, 9, t.creditCard);
    cur(ws, row, 10, t.amountPaise); if (t.linkedTxnId != null) ws.set(row, 11, t.linkedTxnId); dat(ws, row, 12, t.statementDate); dat(ws, row, 13, t.dueDate); ws.set(row, 14, t.paymentStatus); ws.set(row, 15, t.notes); if (t.recurringSeries) ws.set(row, 16, t.recurringSeries + (t.recurringLabel ? ' \u00B7 ' + t.recurringLabel : '')); row++;
  }
  const last = row - 1; ws.row = row;
  if (last >= first) {
    ws.cf.push({ sqref: `N${first}:N${last}`, type: 'containsText', operator: 'containsText', text: 'Overdue', formula: `NOT(ISERROR(SEARCH("Overdue",N${first})))`, dxf: cfRed(wb) });
    ws.cf.push({ sqref: `H${first}:H${last}`, type: 'containsText', operator: 'containsText', text: 'Unresolved', formula: `NOT(ISERROR(SEARCH("Unresolved",H${first})))`, dxf: cfAmber(wb) });
    row++; const by = (type) => sumBy(r.transactions.filter((t) => t.type === type), (t) => t.amountPaise);
    for (const [label, type] of [['Total expenses (gross)', 'expense'], ['Total refunds', 'refund'], ['Total income', 'income']]) {
      ws.set(row, 9, label); money(ws, row, 10, `SUMIF(C${first}:C${last},"${type}",J${first}:J${last})`, R(by(type))); totalRow(ws, row, 15); row++;
    }
    ws.set(row, 9, 'Net expenses'); money(ws, row, 10, `J${row - 3}-J${row - 2}`, R(by('expense') - by('refund'))); totalRow(ws, row, 15);
    ws.filter = `A4:O${last}`;
  }
}

function fundingSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Funding Source Summary', 'Spending by actual funding source', r, [['Funding Source', 30], ['Type', 14], ['Transactions', 14], ['Gross Expense', 18], ['Refund Amount', 18], ['Net Expense', 18]]);
  let row = ws.row; const first = row;
  for (const m of r.fundingSources || []) { ws.set(row, 1, m.name); ws.set(row, 2, m.type); ws.set(row, 3, m.count); cur(ws, row, 4, m.gross); cur(ws, row, 5, m.refund); money(ws, row, 6, `D${row}-E${row}`, R(m.gross - m.refund)); row++; }
  ws.set(row, 1, 'Total');
  if (row > first) { ws.formula(row, 3, `SUM(C${first}:C${row - 1})`, sumBy(r.fundingSources, (m) => m.count)); [[4, 'gross'], [5, 'refund'], [6, 'net']].forEach(([c, k]) => { const l = colLetter(c); money(ws, row, c, `SUM(${l}${first}:${l}${row - 1})`, R(sumBy(r.fundingSources, (m) => m[k]))); }); }
  totalRow(ws, row, 6); ws.row = row + 1; filter(ws, 6);
}

function accountSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Account Balances', `Account balances as of ${D.fmt(r.accounts?.asOf ?? r.to, 'dd/MMM/yyyy')}`, r, [['Account', 28], ['Type', 12], ['Opening Balance', 18], ['Total Credits', 18], ['Total Debits', 18], ['Transfers Received', 18], ['Transfers Sent', 18], ['Current Balance', 18]]);
  let row = ws.row; const first = row; const a = r.accounts; if (!a) return;
  for (const x of [...a.rows, ...(a.hasUnassigned ? [a.unassigned] : [])]) {
    ws.set(row, 1, x.name); ws.set(row, 2, x.type); cur(ws, row, 3, x.openingPaise); cur(ws, row, 4, x.creditsPaise); cur(ws, row, 5, x.debitsPaise); cur(ws, row, 6, x.transfersInPaise); cur(ws, row, 7, x.transfersOutPaise);
    money(ws, row, 8, `C${row}+D${row}-E${row}+F${row}-G${row}`, R(x.balancePaise)); row++;
  }
  ws.set(row, 1, 'Total (equals Actual Cash Balance)');
  if (row > first) [3, 4, 5, 6, 7, 8].forEach((c) => { const l = colLetter(c); const key = ['openingPaise', 'creditsPaise', 'debitsPaise', 'transfersInPaise', 'transfersOutPaise', 'balancePaise'][c - 3]; const all = [...a.rows, ...(a.hasUnassigned ? [a.unassigned] : [])]; money(ws, row, c, `SUM(${l}${first}:${l}${row - 1})`, R(sumBy(all, (x) => x[key]))); });
  totalRow(ws, row, 8); ws.row = row + 1; filter(ws, 8);
  ws.cf.push({ sqref: `H${first}:H${Math.max(first, row - 1)}`, type: 'cellIs', operator: 'lessThan', formula: '0', dxf: cfRed(wb) });
}
/** Recurring series: paid entries and still-unpaid scheduled occurrences for the period, with the overall paid / pending count of finite series. Informational only: no totals here feed any other sheet. */
function recurringSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Recurring Transactions', 'Recurring Transactions (informational; not added to any total)', r, [['Series', 26], ['Kind', 12], ['Entry', 14], ['Scheduled Date', 15], ['Recorded Date', 15], ['Amount', 16], ['Status', 14], ['Installment', 14], ['Overall Paid', 12], ['Overall Pending', 14], ['Schedule Total', 14]]);
  let row = ws.row;
  for (const s of r.recurring || []) {
    const entries = [...s.paid.map((p) => ({ ...p, status: 'Paid' })), ...s.pending.map((p) => ({ ...p, status: p.status === 'skipped' ? 'Skipped (unpaid)' : 'Pending' }))].sort((a, b) => (a.scheduledDate || a.date).localeCompare(b.scheduledDate || b.date));
    entries.forEach((e, i) => {
      ws.set(row, 1, s.name); ws.set(row, 2, s.isEmi ? 'EMI' : 'Recurring'); ws.set(row, 3, e.status === 'Paid' ? 'Posted' : 'Scheduled'); dat(ws, row, 4, e.scheduledDate || e.date); if (e.status === 'Paid') dat(ws, row, 5, e.date);
      cur(ws, row, 6, e.amountPaise); ws.set(row, 7, e.status); if (e.label) ws.set(row, 8, e.label);
      if (i === 0) { ws.set(row, 9, s.summary.paid); if (s.summary.total != null) { ws.set(row, 10, s.summary.pending); ws.set(row, 11, s.summary.total); } }
      row++;
    });
  }
  ws.row = row; filter(ws, 11);
}
function refundSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Refund Details', 'Refund Details (not income)', r, [['Refund ID', 11], ['Refund Date', 14], ['Original Expense ID', 14], ['Original Date', 14], ['Original Description', 34], ['Category', 18], ['Sub-category', 18], ['Payment Method', 22], ['Credit Card', 20], ['Refund Amount', 16], ['Applied To', 40], ['Notes', 28]]);
  let row = ws.row; const first = row;
  for (const x of r.refunds) {
    ws.set(row, 1, x.id); dat(ws, row, 2, x.date); ws.set(row, 3, x.originalId); dat(ws, row, 4, x.originalDate); ws.set(row, 5, x.originalDescription); ws.set(row, 6, x.category); ws.set(row, 7, x.subCategory);
    ws.set(row, 8, x.paymentMethod); ws.set(row, 9, x.creditCard); cur(ws, row, 10, x.amountPaise); ws.set(row, 11, x.appliedTo); ws.set(row, 12, x.notes); row++;
  }
  ws.set(row, 9, 'Total refunds'); if (row > first) money(ws, row, 10, `SUM(J${first}:J${row - 1})`, R(sumBy(r.refunds, (x) => x.amountPaise))); else cur(ws, row, 10, 0);
  totalRow(ws, row, 12); ws.row = row + 1; filter(ws, 12);
}

function cardPaymentSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Credit Card Payments', 'Credit Card Payments (settlements - not expenses)', r, [['Payment ID', 11], ['Payment Date', 14], ['Credit Card', 24], ['Statement Date', 15], ['Due Date', 15], ['Amount Paid', 16], ['Paid From', 24], ['Notes', 30]]);
  let row = ws.row; const first = row;
  for (const p of r.cardPayments) { ws.set(row, 1, p.id); dat(ws, row, 2, p.date); ws.set(row, 3, p.card); dat(ws, row, 4, p.statementDate); dat(ws, row, 5, p.dueDate); cur(ws, row, 6, p.amountPaise); ws.set(row, 7, p.fromAccount); ws.set(row, 8, p.notes); row++; }
  ws.set(row, 5, 'Total paid'); if (row > first) money(ws, row, 6, `SUM(F${first}:F${row - 1})`, R(sumBy(r.cardPayments, (x) => x.amountPaise))); else cur(ws, row, 6, 0);
  totalRow(ws, row, 8); ws.row = row + 1; filter(ws, 8);
}

function incomeSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Income Details', 'Income and Credits', r, [['Transaction ID', 14], ['Date', 14], ['Income Source', 26], ['Receiving Account', 24], ['Description', 36], ['Amount', 16], ['Notes', 30]]);
  let row = ws.row; const first = row;
  for (const x of r.incomes) { ws.set(row, 1, x.id); dat(ws, row, 2, x.date); ws.set(row, 3, x.source); ws.set(row, 4, x.account); ws.set(row, 5, x.description); cur(ws, row, 6, x.amountPaise); ws.set(row, 7, x.notes); row++; }
  ws.set(row, 5, 'Total income'); if (row > first) money(ws, row, 6, `SUM(F${first}:F${row - 1})`, R(sumBy(r.incomes, (x) => x.amountPaise))); else cur(ws, row, 6, 0);
  totalRow(ws, row, 7); ws.row = row + 1; filter(ws, 7);
}

function methodSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Payment Method Summary', 'Payment Method Summary', r, [['Payment Method', 30], ['Type', 14], ['Transactions', 14], ['Gross Expense', 18], ['Refund Amount', 18], ['Net Expense', 18]]);
  let row = ws.row; const first = row;
  for (const m of r.methods) { ws.set(row, 1, m.name); ws.set(row, 2, m.type); ws.set(row, 3, m.count); cur(ws, row, 4, m.gross); cur(ws, row, 5, m.refund); money(ws, row, 6, `D${row}-E${row}`, R(m.gross - m.refund)); row++; }
  ws.set(row, 1, 'Total');
  if (row > first) { ws.formula(row, 3, `SUM(C${first}:C${row - 1})`, sumBy(r.methods, (m) => m.count)); [[4, 'gross'], [5, 'refund'], [6, 'net']].forEach(([c, k]) => { const l = colLetter(c); money(ws, row, c, `SUM(${l}${first}:${l}${row - 1})`, R(sumBy(r.methods, (m) => m[k]))); }); }
  totalRow(ws, row, 6); ws.row = row + 1; filter(ws, 6);
}

function budgetSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Budget Summary', `Budget vs Actual - ${D.fmt(r.to, 'MMMM yyyy')}`, r, [['Scope', 14], ['Name', 28], ['Parent Category', 22], ['Budgeted Amount', 18], ['Actual Spending', 18], ['Remaining Budget', 18], ['% Consumed', 13], ['Exceeded By', 16], ['Status', 12]]);
  let row = ws.row; const first = row;
  for (const b of r.budgets) {
    ws.set(row, 1, b.scope); ws.set(row, 2, b.name); ws.set(row, 3, b.parentName); cur(ws, row, 4, b.budgetPaise); cur(ws, row, 5, b.actualPaise);
    money(ws, row, 6, `D${row}-E${row}`, R(b.budgetPaise - b.actualPaise)); ws.formula(row, 7, `IF(D${row}=0,0,E${row}/D${row})`, b.budgetPaise ? b.actualPaise / b.budgetPaise : 0, { numFmt: PCT });
    money(ws, row, 8, `MAX(0,E${row}-D${row})`, R(Math.max(0, b.actualPaise - b.budgetPaise))); ws.set(row, 9, b.level === 'over' ? 'Exceeded' : b.level === 'warn' ? 'Warning' : 'On track'); row++;
  }
  ws.row = row;
  if (row > first) {
    const rg = `A${first}:I${row - 1}`;
    ws.cf.push({ sqref: rg, type: 'expression', formula: `$E${first}>$D${first}`, dxf: cfRed(wb) });                                  // exceeded budgets
    ws.cf.push({ sqref: rg, type: 'expression', formula: `AND($E${first}<=$D${first},$G${first}>=0.8)`, dxf: cfAmber(wb) });
  }
  filter(ws, 9);
}

function cardDuesSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Credit Card Dues', 'Credit Card Dues', r, [['Obligation Group', 20], ['Credit Card', 24], ['Cycle Start', 14], ['Cycle End', 14], ['Statement Date', 15], ['Payment Due Date', 16], ['Statement Amount', 17], ['Refund Adjustments', 17], ['Paid Amount', 16], ['Outstanding', 16], ['Payment Status', 14], ['Due Month', 11], ['Confirmed / Estimated', 20]]);
  let row = ws.row;
  const cur_ = new Set(r.balance.currentMonthStatements.map((x) => x.key)), nxt = new Set(r.balance.nextMonthStatements.map((x) => x.key)), od = new Set(r.balance.overdueStatements.map((x) => x.key));
  const group = (v) => (cur_.has(v.key) ? '1 Current month' : nxt.has(v.key) ? '2 Next month' : od.has(v.key) ? '0 Overdue' : '3 Other');
  for (const [key, g] of [...groupBy(r.statements, group)].sort((a, b) => a[0].localeCompare(b[0]))) {
    const label = key.slice(2);
    ws.set(row, 1, label.toUpperCase() + (key[0] === '1' ? ` OBLIGATIONS (${D.fmt(r.to, 'MMM yyyy')})` : key[0] === '2' ? ` OBLIGATIONS (${D.fmt(D.addMonths(r.to, 1), 'MMM yyyy')})` : ''));
    ws.style(row, 1, row, 13, { bold: true, fill: BAND }); row++;
    const first = row; const sums = [0, 0, 0, 0];
    for (const v of sortBy(g, (x) => x.dueDate, (x) => x.cardName)) {
      const outstanding = Math.max(0, v.amountPaise - v.paidPaise);
      ws.set(row, 1, label); ws.set(row, 2, v.cardName); dat(ws, row, 3, v.cycleStart); dat(ws, row, 4, v.statementDate); dat(ws, row, 5, v.statementDate); dat(ws, row, 6, v.dueDate);
      cur(ws, row, 7, v.amountPaise); cur(ws, row, 8, v.refundCreditsPaise); cur(ws, row, 9, v.paidPaise); money(ws, row, 10, `MAX(0,G${row}-I${row})`, R(outstanding));
      ws.set(row, 11, v.status[0].toUpperCase() + v.status.slice(1)); ws.set(row, 12, v.dueMonth);
      ws.set(row, 13, v.basis === 'estimated' ? 'Estimated (unbilled)' : v.basis === 'confirmed' ? 'Confirmed (bank statement)' : 'Confirmed (billed)');
      sums[0] += v.amountPaise; sums[1] += v.refundCreditsPaise; sums[2] += v.paidPaise; sums[3] += outstanding; row++;
    }
    ws.set(row, 6, 'Subtotal');
    [7, 8, 9, 10].forEach((c, i) => { const l = colLetter(c); money(ws, row, c, `SUM(${l}${first}:${l}${row - 1})`, R(sums[i])); });
    totalRow(ws, row, 13); row += 2;
  }
  ws.row = row;
  if (row > 6) {
    ws.cf.push({ sqref: `A5:M${row}`, type: 'expression', formula: '$K5="Overdue"', dxf: cfRed(wb) });                       // overdue payments
    ws.cf.push({ sqref: `A5:M${row}`, type: 'expression', formula: '$K5="Due"', dxf: cfAmber(wb) });
  }
  ws.filter = `A4:M${Math.max(row, 5)}`;
}

function cashFlowSheet(wb, used, r) {
  const ws = newSheet(wb, used, 'Cash Flow', 'Cash Flow (by actual payment date)', r, [['Period', 20], ['From', 14], ['To', 14], ['Inflow', 18], ['Outflow', 18], ['of which Card Payments', 20], ['Net', 18], ['Closing Balance', 18]]);
  let row = ws.row;
  for (const c of r.cashFlow) { ws.set(row, 1, c.period); dat(ws, row, 2, c.from); dat(ws, row, 3, c.to); cur(ws, row, 4, c.inflow); cur(ws, row, 5, c.outflow); cur(ws, row, 6, c.cardPayments); money(ws, row, 7, `D${row}-E${row}`, R(c.inflow - c.outflow)); cur(ws, row, 8, c.closingBalance); row++; }
  ws.row = row; filter(ws, 8);
}
