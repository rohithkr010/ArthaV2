// PDF export: a print-ready report (title, range, filters, summary, balance breakdown, charts, category and sub-category breakdowns,
// card statements, budgets and every transaction) rendered in a hidden frame and sent to the browser's "Save as PDF" / print dialog.
import * as D from '../core/dates.js';
import * as Money from '../core/money.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const m = (p) => Money.format(p);
const PAL = ['#4f46e5', '#f97316', '#16a34a', '#ec4899', '#0ea5e9', '#eab308', '#a855f7', '#14b8a6', '#ef4444', '#64748b'];

function donutSvg(items) {
  const data = items.filter((i) => i.value > 0), total = data.reduce((a, i) => a + i.value, 0);
  if (!total) return '';
  const S = 150, c = S / 2, ro = 70, ri = 44; let a0 = -Math.PI / 2; const arcs = [];
  data.forEach((it, i) => {
    const sweep = (it.value / total) * Math.PI * 2, a1 = a0 + Math.min(sweep, Math.PI * 2 - 0.0001), large = sweep > Math.PI ? 1 : 0;
    const p = (r, a) => `${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`;
    arcs.push(`<path d="M ${p(ro, a0)} A ${ro} ${ro} 0 ${large} 1 ${p(ro, a1)} L ${p(ri, a1)} A ${ri} ${ri} 0 ${large} 0 ${p(ri, a0)} Z" fill="${PAL[i % PAL.length]}"/>`); a0 += sweep;
  });
  const legend = data.map((it, i) => `<div><span class="sw" style="background:${PAL[i % PAL.length]}"></span>${esc(it.label)} <b>${m(it.value)}</b> (${Math.round(it.value * 1000 / total) / 10}%)</div>`).join('');
  return `<div class="row"><svg viewBox="0 0 ${S} ${S}" width="150" height="150">${arcs.join('')}</svg><div class="legend">${legend}</div></div>`;
}
function barsSvg(trend) {
  if (!trend.length) return '';
  const W = 620, H = 150, pad = 24, max = Math.max(1, ...trend.map((t) => t.net)), bw = Math.max(2, Math.min(40, (W - pad) / trend.length - 4));
  const bars = trend.map((t, i) => { const h = Math.round((t.net / max) * (H - 30)); const x = pad + i * ((W - pad) / trend.length); return `<rect x="${x.toFixed(1)}" y="${H - 16 - h}" width="${bw}" height="${h}" fill="#4f46e5" rx="2"/>${trend.length <= 16 ? `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 4}" font-size="8" text-anchor="middle" fill="#475569">${esc(t.period.replace(/ 20\d\d$/, ''))}</text>` : ''}`; }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}">${bars}</svg>`;
}
const table = (head, rows, numCols = []) => `<table><thead><tr>${head.map((x, i) => `<th${numCols.includes(i) ? ' class="n"' : ''}>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x, i) => `<td${numCols.includes(i) ? ' class="n"' : ''}>${esc(x)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${head.length}" class="muted">No data for this selection.</td></tr>`}</tbody></table>`;

export function reportHtml(r) {
  const s = r.summary, b = r.balance, fd = (d) => (d ? D.fmt(d, 'dd/MMM/yyyy') : '');
  const kv = (k, v, bold) => `<tr${bold ? ' class="b"' : ''}><td>${esc(k)}</td><td class="n">${v == null ? 'Not set' : m(v)}</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Artha report ${r.from} to ${r.to}</title><style>
  @page{size:A4;margin:14mm 12mm}*{box-sizing:border-box}body{font:11px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#0f172a;margin:0}
  h1{font-size:20px;margin:0 0 2px}h2{font-size:13px;margin:16px 0 6px;color:#1e3a8a;border-bottom:1px solid #cbd5e1;padding-bottom:3px;break-after:avoid}
  .muted{color:#64748b}.meta{color:#475569;margin-bottom:8px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:0 24px}
  table{width:100%;border-collapse:collapse;margin:2px 0 6px}th{background:#1e3a8a;color:#fff;text-align:left;padding:4px 6px;font-size:10px}td{padding:3px 6px;border-bottom:1px solid #e2e8f0;vertical-align:top}
  .n{text-align:right;white-space:nowrap}tr.b td{font-weight:700;background:#f1f5f9}tr{break-inside:avoid}.row{display:flex;gap:18px;align-items:center}.legend div{margin:2px 0}.sw{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px}
  .foot{margin-top:14px;color:#64748b;font-size:9.5px;border-top:1px solid #cbd5e1;padding-top:4px}</style></head><body>
  <h1>Artha – Financial Report</h1>
  <div class="meta">Period: <b>${fd(r.from)} to ${fd(r.to)}</b> · Filters: ${esc(r.filterText)} · Generated: ${fd(r.generatedOn)} · INR (₹), Asia/Kolkata</div>
  <h2>Financial summary</h2><div class="grid"><table><tbody>
    ${kv('Opening balance', s.openingBalance)}${kv('Total income and credits', s.income)}${kv('Total expenses (gross)', s.grossExpenses)}${kv('Total refunds', s.refunds)}${kv('Net expenses', s.netExpenses, true)}${kv('Direct expenses', s.directExpenses)}${kv('Credit card expenses', s.cardExpenses)}
  </tbody></table><table><tbody>
    ${kv('Actual cash balance', s.actualCashBalance, true)}${kv('Current month card dues', s.currentMonthDues)}${kv('Overdue card dues', s.overdueDues)}${kv('Next month card dues', s.nextMonthDues)}${kv('Current available balance', s.currentAvailable, true)}${kv('Estimated future balance', s.estimatedFuture, true)}${kv('Budgeted amount', s.budgetedAmount)}${kv('Remaining budget', s.remainingBudget)}
  </tbody></table></div>
  <h2>How the balances are calculated (${D.fmt(D.parseMonth(b.month), 'MMMM yyyy')})</h2>${table(['Step', 'Amount'], b.lines.map((l) => [l.label, m(l.paise)]), [1])}
  <h2>Spending by category</h2>${donutSvg(r.categories.map((c) => ({ label: c.name, value: c.net })))}
  <h2>Spending trend (net)</h2>${barsSvg(r.trend)}
  <h2>Category-wise breakdown</h2>${table(['Category', 'Txns', 'Gross', 'Refunds', 'Net', '% of net', 'Budget', 'Remaining'], r.categories.map((c) => [c.name, c.count, m(c.gross), m(c.refund), m(c.net), c.pctOfTotal + '%', c.budget == null ? '' : m(c.budget), c.remaining == null ? '' : m(c.remaining)]), [1, 2, 3, 4, 5, 6, 7])}
  <h2>Sub-category-wise breakdown</h2>${table(['Category', 'Sub-category', 'Txns', 'Gross', 'Refunds', 'Net', '% of category'], r.subCategories.map((x) => [x.category, x.subCategory, x.count, m(x.gross), m(x.refund), m(x.net), x.pctOfCategory + '%']), [2, 3, 4, 5, 6])}
  ${r.accounts ? '<h2>Account balances (as of ' + fd(r.accounts.asOf) + ')</h2>' + table(['Account', 'Opening', 'Credits', 'Debits', 'Transfers in', 'Transfers out', 'Balance'], [...r.accounts.rows, ...(r.accounts.hasUnassigned ? [r.accounts.unassigned] : [])].map((x) => [x.name, m(x.openingPaise), m(x.creditsPaise), m(x.debitsPaise), m(x.transfersInPaise), m(x.transfersOutPaise), m(x.balancePaise)]), [1, 2, 3, 4, 5, 6]) : ''}
  <h2>Payment method-wise spending</h2>${table(['Method', 'Txns', 'Gross', 'Refunds', 'Net'], r.methods.map((x) => [x.name, x.count, m(x.gross), m(x.refund), m(x.net)]), [1, 2, 3, 4])}
  <h2>Credit card statements and obligations</h2>${table(['Card', 'Cycle', 'Statement', 'Due', 'Amount', 'Paid', 'Status', 'Basis'], r.statements.map((v) => [v.cardName, `${fd(v.cycleStart)} – ${fd(v.statementDate)}`, fd(v.statementDate), fd(v.dueDate), m(v.amountPaise), m(v.paidPaise), v.status, v.basis === 'estimated' ? 'Estimated' : 'Confirmed']), [4, 5])}
  <h2>Budget vs actual</h2>${table(['Scope', 'Name', 'Budget', 'Actual', 'Remaining', '% used', 'Status'], r.budgets.map((x) => [x.scope, x.parentName ? `${x.parentName} › ${x.name}` : x.name, m(x.budgetPaise), m(x.actualPaise), m(x.remainingPaise), x.percentUsed + '%', x.level === 'over' ? 'Exceeded' : x.level === 'warn' ? 'Warning' : 'On track']), [2, 3, 4, 5])}
  <h2>Transaction details (${r.transactions.length})</h2>${table(['ID', 'Date', 'Type', 'Category', 'Sub-category', 'Description', 'Channel \u203A Funding source', 'Amount', 'Status'], r.transactions.map((t) => [t.id, fd(t.date), t.type, t.category, t.subCategory, t.description + (t.recurringLabel ? ' · ' + t.recurringLabel : ''), (t.paymentChannel ?? t.paymentMethod) + (t.fundingSource && t.fundingSource !== (t.paymentChannel ?? t.paymentMethod) ? ' \u203A ' + t.fundingSource : ''), m(t.amountPaise), t.paymentStatus]), [0, 7])}
  <div class="foot">Spending figures use transaction dates; cash-flow figures use actual payment dates. Credit card bill payments are settlements, not expenses. Generated by Artha on ${fd(r.generatedOn)}.</div>
  </body></html>`;
}

export async function openPrintReport(report) {
  const html = reportHtml(report);
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true'); frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.append(frame);
  await new Promise((resolve) => { frame.onload = resolve; frame.srcdoc = html; });
  const win = frame.contentWindow; win.focus();
  win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500));
  setTimeout(() => frame.remove(), 5 * 60 * 1000);
  win.print();
}
