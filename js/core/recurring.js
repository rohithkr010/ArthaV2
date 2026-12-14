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

// ---- installments: which scheduled occurrences are paid, pending, skipped ----------------------------------------------------------------------------
// An occurrence is PAID when a transaction (not deleted) carries its key `<series id>|<scheduled date>`. The key is the stable occurrence-to-transaction link: it
// names the SCHEDULED date, so a late payment still belongs to its own installment, and deleting the transaction simply makes the occurrence unpaid again.
// A skipped occurrence is NOT paid (it stays pending until paid). Nothing here guesses: a transaction whose key date is not on the schedule is "unlinked".
const CAP = 20000;
/** Every scheduled date of a finite series, including one on the end date; null for an open-ended series. */
export function scheduleDates(t) {
  if (!t.endDate) return null;
  const out = [];
  for (let n = 0; n < CAP; n++) { const d = occurrenceDate(t.startDate, t.frequency, n); if (d > t.endDate) break; out.push(d); }
  return out;
}
/** The 0-based index of a scheduled date, or -1 when the date is not on the schedule. */
export function indexOfDate(t, date) {
  if (date < t.startDate) return -1;
  for (let n = 0; n < CAP; n++) { const d = occurrenceDate(t.startDate, t.frequency, n); if (d === date) return n; if (d > date) return -1; }
  return -1;
}
/** Scheduled dates within [from, to] (open-ended series included). */
export function datesBetween(t, from, to) {
  const out = []; for (let n = 0; n < CAP; n++) { const d = occurrenceDate(t.startDate, t.frequency, n); if (d > to || (t.endDate && d > t.endDate)) break; if (d >= from) out.push(d); }
  return out;
}
/** scheduled date -> the transaction recorded for it (deleted transactions are simply absent from `txns`). */
export function paidByDate(t, txns) {
  const prefix = `${t.id}|`, m = new Map();
  for (const x of txns) if (x.recurringKey && x.recurringKey.startsWith(prefix)) m.set(x.recurringKey.slice(prefix.length), x);
  return m;
}
export function seriesStatus(t, txns) {
  const paid = paidByDate(t, txns), skipped = new Set((t.skipped || []).map((s) => s.date)), dates = scheduleDates(t), occurrences = [];
  let paidCount = 0; const unlinked = [];
  if (dates) dates.forEach((date, index) => { const tx = paid.get(date); if (tx) paidCount++; occurrences.push({ index, date, status: tx ? 'paid' : skipped.has(date) ? 'skipped' : 'pending', txnId: tx ? tx.id : null }); });
  else for (const [date, tx] of paid) { const index = indexOfDate(t, date); if (index >= 0) { paidCount++; occurrences.push({ index, date, status: 'paid', txnId: tx.id }); } }
  for (const [date, tx] of paid) if (indexOfDate(t, date) < 0) unlinked.push({ date, txnId: tx.id });
  occurrences.sort((a, b) => a.index - b.index);
  const total = dates ? dates.length : null;
  return { total, paid: paidCount, pending: total == null ? null : total - paidCount, completed: total != null && total > 0 && paidCount === total, openEnded: total == null, occurrences, unlinked };
}
/** The first occurrence that is neither paid nor skipped (what a reminder waits for); past the end when the series is finished. */
export function firstOpenIndex(t, txns) {
  const paid = paidByDate(t, txns), skipped = new Set((t.skipped || []).map((s) => s.date));
  for (let n = 0; n < CAP; n++) { const d = occurrenceDate(t.startDate, t.frequency, n); if (t.endDate && d > t.endDate) return n; if (!paid.has(d) && !skipped.has(d)) return n; }
  return CAP;
}
/** "EMI 2/4" for a recorded installment of a finite EMI series (the number is the SCHEDULED occurrence, so filtering a report never renumbers it); '' otherwise. */
export function installmentLabel(t, tx, total) {
  if (!t || !t.isEmi || !tx || !tx.recurringKey) return '';
  const tot = total !== undefined ? total : (t.endDate ? scheduleDates(t).length : null); if (tot == null) return '';
  const idx = typeof tx.recurringIndex === 'number' ? tx.recurringIndex : indexOfDate(t, tx.recurringKey.slice(String(t.id).length + 1));
  return idx >= 0 ? `EMI ${idx + 1}/${tot}` : '';
}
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

const totals = new WeakMap();
/** The number of scheduled installments of a finite series (cached per schedule). */
export function totalOf(t) {
  if (!t.endDate) return null; const sig = `${t.startDate}|${t.frequency}|${t.endDate}`, c = totals.get(t);
  if (c && c.sig === sig) return c.total; const total = scheduleDates(t).length; totals.set(t, { sig, total }); return total;
}
/** Which recurring series (if any) a posted transaction belongs to, with its installment label. */
export function recurringInfo(templates, tx) {
  if (!tx.recurringKey) return null;
  const tpl = templates.find((r) => tx.recurringKey.startsWith(r.id + '|'));
  return tpl ? { seriesId: tpl.id, series: tpl.name, label: installmentLabel(tpl, tx, totalOf(tpl)) } : { seriesId: null, series: '', label: '' };
}