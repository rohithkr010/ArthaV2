// Recurring transaction templates (salary, EMI, insurance, subscriptions, rent, bills, investments...). A template only SCHEDULES and REMINDS:
// every occurrence is recorded (or modified, or skipped) by the user. Nothing is ever added automatically.
import { h, fmt, toPaise, rupeesStr, fdate, dateInput, cap } from '../util.js';
import { get, post, put, del } from '../api.js';
import { state, cats, subsOf, pms, accountsOf, fundingChoices, isChannel, typeLabel } from '../state.js';
import { sheet, field, options, chip, empty, skeletons, confirmDialog, toast, fail } from '../ui.js';
import { openTxnForm } from '../forms.js';
import { announceCompletion } from '../notify.js';

const FREQ = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };

/** Opens the normal transaction form prefilled from the template so the user can change anything before recording it. `occ` = a specific scheduled date (a skipped or late installment); default: the next unpaid one. */
export function modifyAndRecord(r, onDone, occ) {
  const date = occ || r.nextDate;
  openTxnForm({ type: r.type, lockType: true, title: 'Record \u201C' + r.name + '\u201D', onSaved: onDone,
    defaults: { amount: rupeesStr(r.amountPaise), date, categoryId: r.categoryId, subCategoryId: r.subCategoryId, paymentMethodId: r.paymentMethodId, fundingSourceId: r.fundingSourceId, toPaymentMethodId: r.toPaymentMethodId, source: r.source, description: r.description || r.name },
    submit: async (body) => {
      const res = await post(`/recurring/${r.id}/record`, { occurrenceDate: occ || undefined, date: body.date, amountPaise: body.amountPaise, categoryId: body.categoryId, subCategoryId: body.subCategoryId, paymentMethodId: body.paymentMethodId, fundingSourceId: body.fundingSourceId,
        toPaymentMethodId: body.toPaymentMethodId, source: body.source, description: body.description, notes: body.notes, billDueDate: body.billDueDate, clientRequestId: body.clientRequestId });
      announceCompletion(res.completion); return res;
    } });
}
export async function recordAsScheduled(r, onDone, occ) {
  const date = occ || r.nextDate;
  if (!(await confirmDialog(`Record ${r.name} (${fmt(r.amountPaise)}) scheduled for ${fdate(date)}?`, { okLabel: 'Record', title: 'Confirm recurring transaction' }))) return;
  try { const res = await post(`/recurring/${r.id}/record`, { occurrenceDate: occ || undefined }); if (!(await announceCompletion(res.completion))) toast(res.label ? `Recorded \u00B7 ${res.label}` : 'Recorded', 'ok'); onDone?.(); } catch (e) { fail(e); }
}
export async function skipOccurrence(r, onDone, occ) {
  const date = occ || r.nextDate;
  if (!(await confirmDialog(`Skip the ${fdate(date)} occurrence of ${r.name}? Nothing will be recorded. It stays unpaid and can still be recorded later.`, { okLabel: 'Skip', title: 'Skip this occurrence' }))) return;
  try { await post(`/recurring/${r.id}/skip`, { occurrenceDate: occ || undefined }); toast('Skipped'); onDone?.(); } catch (e) { fail(e); }
}

/** Progress of a series: paid / pending counts for a finite one, only the paid count for an open-ended one (no total is guessed). */
export function seriesProgress(r) {
  const s = r.series; if (!s) return null;
  const word = r.isEmi ? 'installment' : 'payment';
  if (s.openEnded) return h('div', { class: 'row wrap small' }, chip(`${s.paid} paid`, s.paid ? 'paid' : ''), h('span', { class: 'muted' }, 'No end date, so no total'));
  return h('div', { class: 'row wrap small' }, chip(`${s.paid} paid`, 'paid'), chip(`${s.pending} pending`, s.pending ? 'due' : ''), h('span', { class: 'muted' }, `of ${s.total} ${word}${s.total === 1 ? '' : 's'}`), s.completed ? chip('Completed', 'confirmed') : null,
    s.unlinked?.length ? chip(`${s.unlinked.length} not on schedule`, 'warn') : null);
}
/** Finite series: every scheduled installment with its state, and Record / Skip for any unpaid one (late payments keep their own number). */
function installmentList(r, load) {
  const s = r.series; if (!s || s.openEnded || !s.occurrences.length) return null;
  return h('details', { class: 'dd-group' }, h('summary', null, h('span', null, 'Installments'), h('span', { class: 'amt' }, `${s.paid}/${s.total}`)),
    h('div', { class: 'list' }, ...s.occurrences.map((o) => h('div', { class: 'item', style: { cursor: 'default', flexWrap: 'wrap' } },
      h('div', { class: 'grow' }, h('div', { class: 't' }, `${r.isEmi ? 'EMI' : 'Payment'} ${o.index + 1}/${s.total}`), h('div', { class: 's' }, `Scheduled ${fdate(o.date)}`)),
      chip(o.status === 'paid' ? 'Paid' : o.status === 'skipped' ? 'Skipped' : 'Pending', o.status === 'paid' ? 'paid' : o.status === 'skipped' ? 'warn' : 'due'),
      o.status !== 'paid' ? h('div', { class: 'row wrap', style: { width: '100%' } }, h('button', { class: 'btn sm primary', onclick: () => recordAsScheduled(r, load, o.date) }, 'Record'), h('button', { class: 'btn sm', onclick: () => modifyAndRecord(r, load, o.date) }, 'Modify'),
        o.status === 'pending' ? h('button', { class: 'btn sm', onclick: () => skipOccurrence(r, load, o.date) }, 'Skip') : null) : null))));
}
export function openRecurringForm({ tpl, onSaved } = {}) {
  sheet(tpl ? 'Edit recurring transaction' : 'New recurring transaction', (close) => {
    const host = h('div', { class: 'stack' }), refs = {}; let type = tpl?.type || 'expense', keep = {};
    const typeSel = h('select'); options(typeSel, [{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfer' }], { value: type });
    typeSel.disabled = !!tpl; typeSel.addEventListener('change', () => { keep = snap(); type = typeSel.value; draw(); });
    const snap = () => Object.fromEntries(Object.entries(refs).map(([k, el]) => [k, el?.value]));
    const v = (k, fallback) => keep[k] ?? fallback;
    function draw() {
      host.replaceChildren(); const grid = h('div', { class: 'form-grid' });
      refs.name = h('input', { type: 'text', maxlength: 80, value: v('name', tpl?.name || ''), placeholder: 'e.g. Home loan EMI' });
      refs.amount = h('input', { type: 'text', inputmode: 'decimal', value: v('amount', tpl ? rupeesStr(tpl.amountPaise) : ''), placeholder: '0.00' });
      refs.freq = h('select'); options(refs.freq, Object.entries(FREQ).map(([value, label]) => ({ value, label })), { value: v('freq', tpl?.frequency || 'monthly') });
      refs.start = dateInput({ value: v('start', tpl?.startDate || state.today) }); refs.end = dateInput({ value: v('end', tpl?.endDate || ''), clearable: true });
      refs.reminder = h('input', { type: 'checkbox', checked: tpl ? tpl.reminder : true }); refs.active = h('input', { type: 'checkbox', checked: tpl ? tpl.active : true });
      refs.desc = h('input', { type: 'text', maxlength: 200, value: v('desc', tpl?.description || ''), placeholder: 'Optional' });
      const parts = [field('Name', refs.name), field('Amount (₹)', refs.amount)];
      if (type === 'expense') {
        refs.cat = h('select'); refs.sub = h('select'); refs.pm = h('select'); refs.fund = h('select');
        options(refs.cat, cats(true, tpl?.categoryId).map((c) => ({ value: c.id, label: `${c.icon || ''} ${c.name}`.trim() })), { placeholder: 'Select category', value: v('cat', tpl?.categoryId) });
        const fillSub = (sel) => options(refs.sub, subsOf(refs.cat.value || 0, true, sel).map((s) => ({ value: s.id, label: s.name })), { placeholder: refs.cat.value ? 'No sub-category' : 'Select a category first', value: sel });
        refs.cat.addEventListener('change', () => fillSub(null)); fillSub(v('sub', tpl?.subCategoryId));
        options(refs.pm, pms({ keep: tpl?.paymentMethodId }).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'Select payment method', value: v('pm', tpl?.paymentMethodId) });
        const fFund = field('Funding source', refs.fund), sync = () => { options(refs.fund, fundingChoices(tpl?.fundingSourceId).map((p) => ({ value: p.id, label: typeLabel(p) })), { placeholder: 'Select funding source', value: refs.fund.value || v('fund', tpl?.fundingSourceId) }); fFund.classList.toggle('hidden', !isChannel(refs.pm.value)); };
        refs.pm.addEventListener('change', sync); sync();
        parts.push(field('Category', refs.cat), field('Sub-category', refs.sub), field('Payment method', refs.pm), fFund);
      } else if (type === 'income') {
        refs.source = h('input', { type: 'text', maxlength: 100, value: v('source', tpl?.source || ''), placeholder: 'Salary, Rent received…' }); refs.pm = h('select');
        options(refs.pm, accountsOf(['bank', 'cash'], tpl?.paymentMethodId).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'Select bank account / cash', value: v('pm', tpl?.paymentMethodId) });
        parts.push(field('Income source', refs.source), field('Receiving account', refs.pm));
      } else {
        refs.pm = h('select'); refs.to = h('select'); const banks = accountsOf(['bank'], tpl?.paymentMethodId).map((p) => ({ value: p.id, label: p.name }));
        options(refs.pm, banks, { placeholder: 'From bank account', value: v('pm', tpl?.paymentMethodId) }); options(refs.to, accountsOf(['bank'], tpl?.toPaymentMethodId).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'To bank account', value: v('to', tpl?.toPaymentMethodId) });
        parts.push(field('From', refs.pm), field('To', refs.to));
      }
      parts.push(field('Repeats', refs.freq), field('Starts on', refs.start), field('Ends on (optional)', refs.end), field('Description', refs.desc));
      refs.emi = h('input', { type: 'checkbox', checked: tpl ? !!tpl.isEmi : !!keep.emi });
      grid.append(...parts); host.append(grid,
        h('label', { class: 'check' }, refs.reminder, 'Remind me on the dashboard when an occurrence is due'), h('label', { class: 'check' }, refs.active, 'Active'),
        type === 'expense' ? h('label', { class: 'check' }, refs.emi, h('span', null, h('b', null, 'This is an EMI / installment plan'), h('span', { class: 'small muted', style: { display: 'block' } }, 'Each payment is labelled by its scheduled installment (EMI 2/4). Set an end date to show paid and pending counts.'))) : null);
    }
    draw();
    const msg = h('div', { class: 'alert err hidden', role: 'alert' });
    return h('div', { class: 'stack' }, tpl ? null : field('Type', typeSel), host, msg, h('div', { class: 'small muted' }, 'Artha never records a recurring transaction by itself: you confirm, change or skip each one.'),
      h('button', { class: 'btn primary block', onclick: async (e) => {
        const paise = toPaise(refs.amount.value); if (!paise) { msg.textContent = 'Enter a valid amount.'; msg.classList.remove('hidden'); return; }
        e.currentTarget.disabled = true;
        const body = { name: refs.name.value, type, amountPaise: paise, frequency: refs.freq.value, startDate: refs.start.value, endDate: refs.end.value || null, reminder: refs.reminder.checked, active: refs.active.checked, description: refs.desc.value,
          categoryId: +refs.cat?.value || null, subCategoryId: +refs.sub?.value || null, paymentMethodId: +refs.pm?.value || null, fundingSourceId: refs.fund && isChannel(refs.pm.value) ? +refs.fund.value || null : null,
          toPaymentMethodId: +refs.to?.value || null, source: refs.source?.value, isEmi: type === 'expense' && !!refs.emi?.checked };
        try { tpl ? await put('/recurring/' + tpl.id, body) : await post('/recurring', body); toast('Saved', 'ok'); close(); onSaved?.(); }
        catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; }
      } }, 'Save'));
  });
}

export async function render(root) {
  const list = h('div', { class: 'stack' });
  const load = async () => {
    list.replaceChildren(skeletons(3));
    try {
      const rows = await get('/recurring');
      list.replaceChildren(...(rows.length ? rows.map((r) => h('div', { class: 'card stack sm', style: { opacity: r.active ? 1 : .65 } },
        h('div', { class: 'row between' }, h('div', null, h('b', null, r.name), h('div', { class: 'small muted' }, `${cap(r.type)} · ${FREQ[r.frequency]} · from ${fdate(r.startDate)}${r.endDate ? ' to ' + fdate(r.endDate) : ''}`)), h('b', { class: 'amt' }, fmt(r.amountPaise))),
        seriesProgress(r), installmentList(r, load),
        r.nextDate ? h('div', { class: 'row wrap small' }, chip(`Next: ${fdate(r.nextDate)}`, r.overdue ? 'overdue' : 'billed'), r.reminder ? chip('Reminder on') : chip('No reminder'), r.active ? null : chip('Inactive')) : h('div', { class: 'row small' }, chip('Completed')),
        h('div', { class: 'row wrap' }, r.nextDate && r.active ? [h('button', { class: 'btn sm primary', onclick: () => recordAsScheduled(r, load) }, 'Record'), h('button', { class: 'btn sm', onclick: () => modifyAndRecord(r, load) }, 'Modify & record'), h('button', { class: 'btn sm', onclick: () => skipOccurrence(r, load) }, 'Skip')] : null,
          h('button', { class: 'btn sm ghost', onclick: () => openRecurringForm({ tpl: r, onSaved: load }) }, '✎ Edit'),
          h('button', { class: 'btn sm ghost', onclick: async () => { if (await confirmDialog(`Delete “${r.name}”? Transactions already recorded from it are kept.`, { danger: true, okLabel: 'Delete' })) { try { await del('/recurring/' + r.id); load(); } catch (e) { fail(e); } } } }, '🗑'))))
        : [empty('🔁', 'No recurring transactions', 'Add salary, EMIs, insurance, rent or subscriptions to get reminders when they are due.')]));
    } catch (e) { fail(e); }
  };
  root.append(h('div', { class: 'row between' }, h('h1', null, 'Recurring'), h('button', { class: 'btn primary', onclick: () => openRecurringForm({ onSaved: load }) }, '+ New')), list,
    h('div', { class: 'small muted' }, 'Recurring templates only remind you. Each occurrence becomes a transaction only when you record it, so duplicates cannot happen.'));
  await load();
}
