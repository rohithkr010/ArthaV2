// Recurring transaction templates (pure date logic). Nothing here ever creates a transaction: a template only says WHEN something is expected;
// the user confirms, modifies, skips or records each occurrence.
import * as D from './dates.js';

export const FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'];
/** The date of the n-th occurrence (n = 0 is the start date). Monthly / yearly occurrences are computed from the START date, so a 31st never drifts to the 28th. */
export function occurrenceDate(start, frequency, n) {
  switch (frequency) {
    case 'daily': return D.addDays(start, n);
    case 'weekly': return D.addDays(start, 7 * n);
    case 'monthly': return D.addMonths(start, n);
    case 'yearly': return D.addMonths(start, 12 * n);
    default: throw new Error('Unknown frequency');
  }
}
/** The template's next scheduled date, or null when it has ended. */
export function nextDateOf(t) {
  const d = occurrenceDate(t.startDate, t.frequency, t.nextIndex ?? 0);
  return t.endDate && d > t.endDate ? null : d;
}
export const occurrenceKey = (t, date) => `${t.id}|${date}`;
/** Active templates whose next occurrence is overdue or falls within the reminder window (reminders only; nothing is recorded). */
export function dueTemplates(templates, today, soonDays) {
  const horizon = D.addDays(today, soonDays), out = [];
  for (const t of templates) {
    if (!t.active || !t.reminder) continue;
    const next = nextDateOf(t); if (!next || next > horizon) continue;
    out.push({ template: t, date: next, level: next < today ? 'overdue' : 'soon', daysLeft: D.diffDays(next, today) });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.template.id - b.template.id));
}
