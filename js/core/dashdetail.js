// The records and calculations behind every dashboard summary card, for one calendar month.
// It does NOT contain its own formulas: totals come from the same functions the cards use (buildReport -> summary / balance, accountBalances,
// statements) and the detail rows are the report's own rows, so a popup can only ever show what its card shows. Each section also reports
// whether its rows add up to its card total (`matches`), so a mismatch would be visible instead of hidden.
import * as D from './dates.js';
import { TX } from './snapshot.js';
import { NO_FILTER, statements } from './ledger.js';
import { buildReport } from './reports.js';
import { accountBalances } from './accounts.js';
import { sumBy, sortBy } from './util.js';

const stmtRow = (v, asOf) => ({
  key: v.key, cardId: v.cardId, cardName: v.cardName, cycleStart: v.cycleStart, cycleEnd: v.statementDate, statementDate: v.statementDate, dueDate: v.dueDate, status: v.status, basis: v.basis,
  confirmed: v.basis !== 'estimated', amountPaise: v.amountPaise, paidPaise: Math.max(0, v.amountPaise - v.outstandingAsOf(asOf)), outstandingPaise: v.outstandingAsOf(asOf),
});

export function monthDetails(s, month, today) {
  const first = D.parseMonth(month), last = D.endOfMonth(first), nextMonth = D.monthKey(D.addMonths(first, 1));
  const rep = buildReport(s, first, last, NO_FILTER, today, 'day');           // exactly what the dashboard itself calls
  const sm = rep.summary, bal = rep.balance, acc = accountBalances(s, last, { from: first });
  const ok = (rowsTotal, cardTotal) => rowsTotal === cardTotal;
  const typeName = (r) => (r.type === 'cash' ? 'Cash' : 'Bank account');

  // ---- opening balance: the opening of every account (carried forward into this month) + genuine unassigned opening ----
  const accountsOpening = acc.rows.filter((r) => r.active !== false || r.openingPaise !== 0).map((r) => ({ id: r.id, name: r.name, type: typeName(r), bank: r.bank, openingPaise: r.openingPaise }));
  const opening = { accounts: accountsOpening, unassignedPaise: acc.unassigned.openingPaise, totalPaise: sm.openingBalance, matches: ok(sumBy(accountsOpening, (r) => r.openingPaise) + acc.unassigned.openingPaise, sm.openingBalance) };

  // ---- income and credits (no refunds, no opening balances, no transfers) ----
  const bySource = new Map(); for (const r of rep.incomes) { const k = r.source || 'Other'; const g = bySource.get(k) ?? { source: k, count: 0, totalPaise: 0 }; g.count++; g.totalPaise += r.amountPaise; bySource.set(k, g); }
  const income = { rows: rep.incomes, bySource: sortBy([...bySource.values()], [(g) => g.totalPaise, 'desc']), totalPaise: sm.income, matches: ok(sumBy(rep.incomes, (r) => r.amountPaise), sm.income) };

  // ---- expenses: gross, direct + card purchases, grouped category -> sub-category -> transactions ----
  const expRows = rep.transactions.filter((t) => t.type === TX.expense);
  const cats = new Map();
  for (const t of expRows) {
    const c = cats.get(t.category || 'Uncategorised') ?? { name: t.category || 'Uncategorised', count: 0, totalPaise: 0, subs: new Map() }; c.count++; c.totalPaise += t.amountPaise; cats.set(c.name, c);
    const sn = t.subCategory || '(No sub-category)'; const sg = c.subs.get(sn) ?? { name: sn, count: 0, totalPaise: 0, rows: [] }; sg.count++; sg.totalPaise += t.amountPaise; sg.rows.push(t); c.subs.set(sn, sg);
  }
  const expenses = { categories: sortBy([...cats.values()].map((c) => ({ ...c, subs: sortBy([...c.subs.values()], [(x) => x.totalPaise, 'desc']) })), [(c) => c.totalPaise, 'desc']),
    count: expRows.length, totalPaise: sm.grossExpenses, matches: ok(sumBy(expRows, (t) => t.amountPaise), sm.grossExpenses) };

  // ---- refunds ----
  const refunds = { rows: rep.refunds, totalPaise: sm.refunds, matches: ok(sumBy(rep.refunds, (r) => r.amountPaise), sm.refunds) };

  // ---- direct expenses: those that really leave a bank / cash account (card purchases and transfers excluded; channels follow their funding source) ----
  const directRows = expRows.filter((t) => !t.creditCard);
  const direct = { rows: directRows, cardPaise: sm.cardExpenses, totalPaise: sm.directExpenses, matches: ok(sumBy(directRows, (t) => t.amountPaise), sm.directExpenses) };

  // ---- budget ----
  const lines = rep.budgets, overall = lines.find((l) => l.scope === 'overall') ?? null;
  const budget = { month, configured: lines.length > 0, overall, categories: lines.filter((l) => l.scope === 'category'), subCategories: lines.filter((l) => l.scope === 'subcategory'),
    budgetedPaise: sm.budgetedAmount, remainingPaise: sm.remainingBudget, actualPaise: overall ? overall.actualPaise : null, matches: overall ? ok(overall.budgetPaise, sm.budgetedAmount) && ok(overall.remainingPaise, sm.remainingBudget) : sm.budgetedAmount == null };

  // ---- actual cash: every account's balance + genuine unassigned, with the calculation that produced the card ----
  const accountsCash = acc.rows.filter((r) => r.active !== false || r.balancePaise !== 0).map((r) => ({ id: r.id, name: r.name, type: typeName(r), bank: r.bank, balancePaise: r.balancePaise }));
  const cash = { accounts: accountsCash, unassignedPaise: acc.unassigned.balancePaise, hasUnassigned: acc.hasUnassigned, totalPaise: sm.actualCashBalance, lines: bal.lines.slice(0, 6),
    matches: ok(sumBy(accountsCash, (r) => r.balancePaise) + acc.unassigned.balancePaise, sm.actualCashBalance) };

  // ---- card obligations ----
  const stmts = statements(s, today, D.addDays(D.addMonths(last, 1), 45));
  const dueThis = sortBy(stmts.filter((v) => v.dueMonth === month && (v.billed || v.amountPaise !== 0)), (v) => v.dueDate).map((v) => stmtRow(v, last));
  const overdue = sortBy(bal.overdueStatements, (v) => v.dueDate).map((v) => stmtRow(v, last));
  const nextRows = sortBy(bal.nextMonthStatements, (v) => v.dueDate).map((v) => stmtRow(v, last));
  const currentDues = { rows: dueThis, overdue, totalPaise: sm.currentMonthDues, overduePaise: sm.overdueDues, matches: ok(sumBy(dueThis, (r) => r.outstandingPaise), sm.currentMonthDues) && ok(sumBy(overdue, (r) => r.outstandingPaise), sm.overdueDues) };
  const nextDues = { rows: nextRows, totalPaise: sm.nextMonthDues, confirmedPaise: sumBy(nextRows.filter((r) => r.confirmed), (r) => r.outstandingPaise), estimatedPaise: sumBy(nextRows.filter((r) => !r.confirmed), (r) => r.outstandingPaise),
    matches: ok(sumBy(nextRows, (r) => r.outstandingPaise), sm.nextMonthDues) };

  // ---- available / future ----
  const current = bal.currentMonthStatements.map((v) => stmtRow(v, last));
  const available = { actualCashPaise: sm.actualCashBalance, current: sortBy(current, (r) => r.dueDate), overdue, currentPaise: sm.currentMonthDues, overduePaise: sm.overdueDues, reservedPaise: sm.currentMonthDues + sm.overdueDues, totalPaise: sm.currentAvailable,
    matches: ok(sm.actualCashBalance - sm.currentMonthDues - sm.overdueDues, sm.currentAvailable) && ok(sumBy(current, (r) => r.outstandingPaise), sm.currentMonthDues) };
  const future = { currentAvailablePaise: sm.currentAvailable, next: nextRows, reservedPaise: sm.nextMonthDues, totalPaise: sm.estimatedFuture, matches: ok(sm.currentAvailable - sm.nextMonthDues, sm.estimatedFuture) };

  return { month, nextMonth, from: first, to: last, summary: sm, opening, income, expenses, refunds, direct, budget, remaining: budget, cash, currentDues, nextDues, available, future };
}
