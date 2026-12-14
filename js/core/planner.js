// What-if planner (pure calculations). A draft is NOT part of the ledger: nothing here reads or writes transactions, budgets, dues or reports.
// Its starting amount is one of the two dashboard outputs, taken once when the draft is created and then frozen with its source and as-of time.
import * as D from './dates.js';
import { balances } from './ledger.js';
import { sumBy } from './util.js';

export const PLAN_SOURCES = { available: 'Current Available Balance', future: 'Estimated Future Balance' };

/** The two dashboard outputs for the current month, exactly as the dashboard shows them (Estimated Future = Current Available - card obligations due next month). */
export function startingBalances(s, today) {
  const b = balances(s, D.monthKey(today), today);
  return { month: b.month, availablePaise: b.currentAvailablePaise, futurePaise: b.estimatedFuturePaise, nextMonthDuesPaise: b.nextMonthDuesPaise, currentMonthDuesPaise: b.currentMonthDuesPaise, overdueDuesPaise: b.overdueDuesPaise };
}

/** Totals of a draft: planned income and expenses count whether or not they have a date. */
export function planTotals(plan) {
  const income = sumBy(plan.items.filter((x) => x.type === 'income'), (x) => x.amountPaise), expenses = sumBy(plan.items.filter((x) => x.type === 'expense'), (x) => x.amountPaise);
  return { startingPaise: plan.startingPaise, incomePaise: income, expensesPaise: expenses, projectedPaise: plan.startingPaise + income - expenses };
}
