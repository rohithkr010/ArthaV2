// Automatic monthly budget split (pure calculations; nothing here writes).
//
//   starting amount            one explicit source: the month's RECORDED income, OR a planned-income figure you type, OR a budget amount you type. Never mixed, never carryover.
//   - fixed obligations        scheduled fixed recurring expenses in the month + credit-card statements DUE in the month. Each obligation is counted ONCE.
//   = allocatable              what is left after fixed bills (a card bill is cash to set aside here, not a new ledger expense).
//   split by percentage        50/30/20-style or custom buckets applied to the ALLOCATABLE amount (not to total income), in whole paise that add up exactly.
//
// Counting rules that prevent double deduction:
//   * a recurring occurrence is counted by its SCHEDULED date. Paid -> its posted amount (once; the posted copy is not deducted again). Pending -> the template amount.
//     Skipped -> not counted.
//   * a recurring item funded by a credit card is NOT deducted separately when it is already part of a card statement due in the month. A not-yet-posted one whose
//     estimated card bill falls in the month is counted as an ESTIMATE and flagged (once posted it joins the bill, and the preview stops counting it separately).
//   * variable spending already recorded is shown NEXT TO each target (spent / remaining); it is never subtracted from the allocatable amount.
//   * savings / reserve buckets are allocations only: not expenses, not transactions, not budgets.
import * as D from './dates.js';
import { sumBy } from './util.js';
import { TX } from './snapshot.js';
import { statements, spendEntries } from './ledger.js';
import { cycleFor } from './billing.js';
import { datesBetween, paidByDate } from './recurring.js';

export const SOURCES = { recorded: 'Recorded income', planned: 'Planned income (your estimate)', manual: 'Manual budget amount' };
export const PRESETS = {
  '50-30-20': { label: '50 / 30 / 20 (essentials / wants / savings)', buckets: [
    { id: 'essentials', name: 'Variable essentials', percent: 50, kind: 'spend' }, { id: 'wants', name: 'Wants', percent: 30, kind: 'spend' }, { id: 'savings', name: 'Savings & goals', percent: 20, kind: 'reserve' }] },
  custom: { label: 'Custom percentages', buckets: [{ id: 'b1', name: 'Bucket 1', percent: 60, kind: 'spend' }, { id: 'b2', name: 'Reserve', percent: 40, kind: 'reserve' }] },
};

/** Splits `total` paise by basis points (10,000 = 100%) with the largest-remainder method, so the parts always add up to `total` exactly. */
export function splitPaise(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0); if (!weights.length || sum <= 0 || total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => total * w), base = exact.map((x) => Math.floor(x / sum)), rem = exact.map((x, i) => x - base[i] * sum);
  let left = total - base.reduce((a, b) => a + b, 0);
  const order = weights.map((_, i) => i).sort((a, b) => rem[b] - rem[a] || a - b);
  for (const i of order) { if (left <= 0) break; base[i]++; left--; }
  return base;
}
const bpOf = (p) => Math.round(Number(p) * 100);

/** The starting amount, with its source stated. */
export function startingAmount(s, month, { source = 'recorded', amountPaise = null } = {}) {
  if (!SOURCES[source]) return { error: 'Choose where the starting amount comes from.' };
  if (source === 'recorded') {
    const inc = s.txns.filter((t) => t.type === TX.income && D.monthKey(t.date) === month);
    return { source, label: `Recorded income in ${D.fmt(D.parseMonth(month), 'MMMM yyyy')} (${inc.length} entr${inc.length === 1 ? 'y' : 'ies'})`, amountPaise: sumBy(inc, (t) => t.amountPaise), estimate: false };
  }
  if (!Number.isInteger(amountPaise) || amountPaise < 0) return { error: `Enter the ${source === 'planned' ? 'planned income' : 'budget amount'}.` };
  return { source, label: source === 'planned' ? 'Planned income: an estimate you entered (recorded income is not used)' : 'Manual budget amount you entered (income is not used)', amountPaise, estimate: true };
}

/** Everything fixed for the month, each item counted once and labelled. */
export function fixedObligations(s, month, today, { excludeRecurring = [] } = {}) {
  const from = D.parseMonth(month), to = D.endOfMonth(from), skipIds = new Set(excludeRecurring.map(Number));
  const stmts = statements(s, today, D.addDays(to, 120)), due = stmts.filter((v) => v.dueMonth === month);
  const flags = [], recurring = [];
  const cardName = (id) => s.cards.find((c) => c.id === id)?.name ?? 'card';
  for (const t of s.recurring.filter((x) => x.type === 'expense')) {
    const paid = paidByDate(t, s.txns), skipped = new Set((t.skipped || []).map((x) => x.date));
    for (const date of datesBetween(t, from, to)) {
      const base = { id: t.id, name: t.name, date, excluded: skipIds.has(t.id) };
      const tx = paid.get(date);
      if (base.excluded) { recurring.push({ ...base, status: 'excluded', amountPaise: tx ? tx.amountPaise : t.amountPaise, counted: false, note: 'You left this item out of the fixed bills.' }); continue; }
      if (tx) {
        const cardId = s.cardIdOfTxn(tx);
        if (cardId == null) { recurring.push({ ...base, status: 'paid', amountPaise: tx.amountPaise, counted: true, kind: 'paid', note: 'Already paid this month. Counted once, as this payment.' }); continue; }
        const stmt = due.find((v) => v.purchaseTxnIds.includes(tx.id));
        recurring.push({ ...base, status: 'covered', amountPaise: tx.amountPaise, counted: false, cardName: cardName(cardId), note: stmt ? `Charged to ${cardName(cardId)}; already inside the card bill due ${D.fmt(stmt.dueDate, 'dd/MMM/yyyy')}, so it is not deducted twice.` : `Charged to ${cardName(cardId)}; that bill is due in another month, so it is not a fixed bill of this month.` });
        continue;
      }
      if (skipped.has(date)) { recurring.push({ ...base, status: 'skipped', amountPaise: 0, counted: false, note: 'Skipped: not counted.' }); continue; }
      if (!t.active) continue;                                   // a paused or finished series has no pending bills
      const cardId = s.cardIdOfMethod(t.fundingSourceId ?? t.paymentMethodId);
      if (cardId == null) { recurring.push({ ...base, status: 'pending', amountPaise: t.amountPaise, counted: true, kind: 'pending', note: 'Scheduled and not yet paid.' }); continue; }
      const card = s.cards.find((c) => c.id === cardId), cyc = cycleFor(card, date);
      if (D.monthKey(cyc.due) === month) {
        recurring.push({ ...base, status: 'pending', amountPaise: t.amountPaise, counted: true, kind: 'estimated', cardName: card.name, note: `Not posted yet. When it is, it joins the ${card.name} bill due ${D.fmt(cyc.due, 'dd/MMM/yyyy')} and stops being counted separately.` });
        flags.push(`${t.name} (${D.fmt(date, 'dd/MMM/yyyy')}) is charged to ${card.name}: counted as an estimate until it is posted, then it is part of that card's bill.`);
      } else recurring.push({ ...base, status: 'later', amountPaise: t.amountPaise, counted: false, cardName: card.name, note: `Will be on the ${card.name} bill due ${D.fmt(cyc.due, 'dd/MMM/yyyy')}, a later month.` });
    }
  }
  const cards = due.map((v) => {
    const paid = Math.min(v.paidPaise, v.amountPaise), outstanding = Math.max(0, v.amountPaise - paid), estimated = v.basis === 'estimated';
    const includesRecurring = sumBy(v.purchaseTxnIds.map((id) => s.txById.get(id)).filter((x) => x && x.recurringKey), (x) => x.amountPaise);
    if (estimated && v.amountPaise > 0) flags.push(`${v.cardName} bill due ${D.fmt(v.dueDate, 'dd/MMM/yyyy')} is an estimate: the statement is not generated yet, so purchases up to the statement date can still change it.`);
    return { cardName: v.cardName, statementDate: v.statementDate, dueDate: v.dueDate, amountPaise: v.amountPaise, paidPaise: paid, outstandingPaise: outstanding, basis: v.basis, estimated, includesRecurringPaise: includesRecurring, counted: true };
  });
  const counted = recurring.filter((r) => r.counted);
  const paidPart = sumBy(counted.filter((r) => r.kind === 'paid'), (r) => r.amountPaise) + sumBy(cards, (c) => c.paidPaise);
  const pendingPart = sumBy(counted.filter((r) => r.kind === 'pending'), (r) => r.amountPaise) + sumBy(cards.filter((c) => !c.estimated), (c) => c.outstandingPaise);
  const estimatedPart = sumBy(counted.filter((r) => r.kind === 'estimated'), (r) => r.amountPaise) + sumBy(cards.filter((c) => c.estimated), (c) => c.outstandingPaise);
  const recurringTotal = sumBy(counted, (r) => r.amountPaise), cardsTotal = sumBy(cards, (c) => c.amountPaise);
  return { recurring, cards, flags, recurringTotalPaise: recurringTotal, cardsTotalPaise: cardsTotal, totalPaise: recurringTotal + cardsTotal, paidPaise: paidPart, pendingPaise: pendingPart, estimatedPaise: estimatedPart };
}

/** Bucket rules: percentages total exactly 100%, no overlap between a category and its sub-categories (or any item twice), reserve buckets map nothing. */
export function validateBuckets(s, buckets) {
  const errors = [];
  if (!Array.isArray(buckets) || buckets.length < 1) return ['Add at least one bucket.'];
  const names = new Set(); let total = 0;
  const catUse = new Map(), subUse = new Map();
  for (const b of buckets) {
    const name = String(b.name ?? '').trim();
    if (!name) errors.push('Every bucket needs a name.'); else if (names.has(name.toLowerCase())) errors.push(`Two buckets are named "${name}".`); names.add(name.toLowerCase());
    const pct = Number(b.percent);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100 || Math.abs(pct * 100 - Math.round(pct * 100)) > 1e-6) errors.push(`${name || 'A bucket'}: the percentage must be between 0 and 100 with at most 2 decimals.`); else total += bpOf(pct);
    if (!['spend', 'reserve'].includes(b.kind)) errors.push(`${name || 'A bucket'}: choose spending or savings / reserve.`);
    const cats = b.categoryIds || [], subs = b.subCategoryIds || [];
    if (b.kind === 'reserve' && (cats.length || subs.length)) errors.push(`${name}: a savings / reserve bucket is an allocation, not a budget. Remove its categories.`);
    if (b.kind === 'spend' && !cats.length && !subs.length && bpOf(b.percent) > 0) errors.push(`${name}: choose at least one category or sub-category for this bucket.`);
    for (const id of cats) { const c = s.catById.get(Number(id)); if (!c) errors.push(`${name}: a chosen category no longer exists.`); else if (!c.active) errors.push(`${name}: category "${c.name}" is inactive.`); if (catUse.has(Number(id))) errors.push(`Category "${c?.name}" is used in more than one place (${catUse.get(Number(id))} and ${name}).`); catUse.set(Number(id), name); }
    for (const id of subs) { const x = s.subById.get(Number(id)); if (!x) errors.push(`${name}: a chosen sub-category no longer exists.`); else if (!x.active) errors.push(`${name}: sub-category "${x.name}" is inactive.`); if (subUse.has(Number(id))) errors.push(`Sub-category "${x?.name}" is used in more than one place (${subUse.get(Number(id))} and ${name}).`); subUse.set(Number(id), name); }
  }
  for (const [id, where] of subUse) { const x = s.subById.get(id); if (x && catUse.has(x.categoryId)) errors.push(`Sub-category "${x.name}" (${where}) overlaps its category "${s.catById.get(x.categoryId)?.name}" (${catUse.get(x.categoryId)}). Choose the category or its sub-categories, not both.`); }
  if (total !== 10000) errors.push(`The percentages add up to ${(total / 100).toFixed(2)}%. They must total exactly 100%.`);
  return [...new Set(errors)];
}

/** The full preview. Pure: never writes. */
export function previewSplit(s, month, today, input = {}) {
  const out = { month, errors: [], status: 'ok', flags: [], conflicts: [], buckets: [] };
  if (!D.isMonth(month)) { out.errors.push('Choose a month.'); out.status = 'invalid'; return out; }
  const start = startingAmount(s, month, input); if (start.error) { out.errors.push(start.error); out.status = 'invalid'; return out; }
  const fixed = fixedObligations(s, month, today, input); out.starting = start; out.fixed = fixed; out.flags = [...fixed.flags];
  if (start.source === 'manual' && fixed.totalPaise > 0) out.flags.push('A manual budget amount is used as given. Fixed bills are still subtracted so the split is of what is left.');
  const allocatable = start.amountPaise - fixed.totalPaise; out.allocatablePaise = Math.max(0, allocatable);
  if (allocatable < 0) { out.shortfallPaise = -allocatable; out.status = 'shortfall'; out.errors.push(`Fixed bills (${fixed.totalPaise / 100}) are more than the starting amount (${start.amountPaise / 100}). No split is proposed.`); }
  const bucketErrors = validateBuckets(s, input.buckets); if (bucketErrors.length) { out.errors.push(...bucketErrors); if (out.status === 'ok') out.status = 'invalid'; }
  if (out.status !== 'ok') return out;
  if (allocatable === 0) { out.status = 'nothing_left'; out.errors.push('Nothing is left after the fixed bills, so there is nothing to split.'); return out; }

  const targets = splitPaise(allocatable, input.buckets.map((b) => bpOf(b.percent)));
  const prev = D.monthKey(D.addMonths(D.parseMonth(month), -1)), spend = spendEntries(s);
  const net = (es) => sumBy(es, (e) => (e.isRefund ? -e.amountPaise : e.amountPaise));
  const inMonth = (m) => spend.filter((e) => D.monthKey(e.date) === m);
  const recurringTx = new Set(s.txns.filter((t) => t.recurringKey).map((t) => t.id));
  const variable = inMonth(month).filter((e) => !recurringTx.has(e.txnId)), last = inMonth(prev);
  const itemSpend = (it, es) => net(es.filter((e) => (it.scope === 'category' ? e.categoryId === it.id : e.subCategoryId === it.id)));
  const existing = (scope, id) => s.budgets.find((b) => b.month === month && b.scope === scope && (scope === 'category' ? b.categoryId === id : b.subCategoryId === id));

  input.buckets.forEach((b, i) => {
    const items = [...(b.categoryIds || []).map((id) => ({ scope: 'category', id: Number(id), name: s.catById.get(Number(id))?.name })), ...(b.subCategoryIds || []).map((id) => ({ scope: 'subcategory', id: Number(id), name: `${s.catById.get(s.subById.get(Number(id))?.categoryId)?.name} › ${s.subById.get(Number(id))?.name}` }))];
    const weights = items.map((it) => Math.max(0, itemSpend(it, last))), parts = splitPaise(targets[i], weights.some((w) => w > 0) ? weights : items.map(() => 1));
    const rows = items.map((it, k) => { const ex = existing(it.scope, it.id), tp = parts[k];
      return { ...it, targetPaise: tp, spentPaise: itemSpend(it, variable), existingPaise: ex ? ex.amountPaise : null, change: !ex ? 'new' : ex.amountPaise === tp ? 'same' : 'update', skip: tp === 0 }; });
    const spent = sumBy(rows, (r) => r.spentPaise);
    out.buckets.push({ id: b.id ?? 'b' + i, name: String(b.name).trim(), kind: b.kind, percent: Number(b.percent), targetPaise: targets[i], spentPaise: b.kind === 'reserve' ? 0 : spent, remainingPaise: b.kind === 'reserve' ? targets[i] : targets[i] - spent, items: b.kind === 'reserve' ? [] : rows, weightBasis: items.length > 1 ? (weights.some((w) => w > 0) ? `${D.fmt(D.parseMonth(prev), 'MMMM')} spending` : 'equal shares') : null });
    for (const r of rows) if (r.change === 'update') out.conflicts.push({ scope: r.scope, id: r.id, name: r.name, existingPaise: r.existingPaise, newPaise: r.targetPaise });
  });
  out.sumTargetsPaise = sumBy(out.buckets, (b) => b.targetPaise);
  return out;
}
