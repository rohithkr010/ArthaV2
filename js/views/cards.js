import { h, fmt, fmt0, fdate, fdateShort, cap, toPaise, rupeesStr, monthName, dateInput } from '../util.js';
import { get, put, del } from '../api.js';
import { state, loadMeta, onMetaWhileMounted } from '../state.js';
import { cardForm } from './master.js';
import { sheet, field, chip, empty, skeletons, confirmDialog, toast, fail, segmented } from '../ui.js';
import { openPaymentForm, openTxnDetail } from '../forms.js';
import { txnRow } from './dashboard.js';

const BASIS = { estimated: 'Estimated · unbilled', billed: 'Billed', confirmed: 'Bank-confirmed' };

export async function render(root) {
  let cardFilter = '';
  const body = h('div', { class: 'stack lg' });
  const load = async () => {
    body.replaceChildren(skeletons(3));
    try { const r = await get('/statements'); draw(r); } catch (e) { fail(e); }
  };
  function draw(r) {
    const view = (list) => cardFilter ? list.filter((v) => String(v.cardId) === cardFilter) : list;
    const sec = r.sections;
    const cardTiles = r.cards.filter((c) => c.card.active || c.billedOutstandingPaise > 0 || c.unbilledPaise > 0).map((c) => h('div', { class: 'card stack sm', style: { opacity: c.card.active ? 1 : .6 } },
      h('div', { class: 'row between' }, h('b', null, c.card.name), c.card.active ? null : chip('Inactive')),
      h('div', { class: 'small muted' }, `${c.card.bank}${c.card.last4 ? ' ••' + c.card.last4 : ''} · statement day ${c.card.statementDay}, due day ${c.card.dueDay} ${c.card.dueMonthOffset ? 'next month' : 'same month'}`),
      h('div', { class: 'grid', style: { gridTemplateColumns: '1fr 1fr' } }, mini('Billed amount (unpaid, confirmed)', c.billedOutstandingPaise), mini('Unbilled amount (estimated)', c.unbilledPaise))));
    const sections = [
      ['Overdue payments', 'overdue', view(sec.overdue), 'Unpaid statements past their due date. They stay here until you record the payment.'],
      [`Current month payments (${monthName(r.month)})`, 'due', view(sec.currentMonth), null],
      [`Next month payments (${monthName(r.nextMonth)})`, 'upcoming', view(sec.nextMonth), 'Includes unbilled estimates for cycles that will close this month.'],
      ['Future payments', 'billed', view(sec.future), null],
      ['Completed payments', 'paid', view(sec.completed).slice(0, 30), null],
    ];
    const total = (l) => l.reduce((s, v) => s + (v.status === 'paid' ? v.paidPaise : v.outstandingPaise), 0);
    body.replaceChildren(
      r.cards.length ? h('div', { class: 'grid two' }, cardTiles) : empty('💳', 'No credit cards yet', 'Add a card with its statement and due days in Master Settings.', h('a', { class: 'btn primary', href: '#/master?tab=cards' }, 'Add a credit card')),
      ...sections.map(([title, kind, list, note]) => h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', null, title), list.length ? h('b', { class: 'amt' }, fmt(total(list))) : null),
        note && list.length ? h('div', { class: 'small muted', style: { marginBottom: '6px' } }, note) : null,
        list.length ? h('div', { class: 'list' }, list.map((v) => stmtRow(v, load))) : h('div', { class: 'muted small', style: { padding: '8px 0' } }, kind === 'overdue' ? '✅ Nothing overdue.' : 'Nothing here.'))));
  }
  const mini = (l, p) => h('div', null, h('div', { class: 'small muted' }, l), h('div', { class: 'amt', style: { fontWeight: 700 } }, fmt(p)));
  const filt = h('select', { 'aria-label': 'Filter by card' }, h('option', { value: '' }, 'All cards'), ...state.meta.cards.map((c) => h('option', { value: c.id }, c.name)));
  filt.addEventListener('change', () => { cardFilter = filt.value; load(); });
  // a card saved while this page is open appears in the dropdown at once (selection kept; nothing is auto-selected)
  onMetaWhileMounted(filt, () => { const keep = filt.value; filt.replaceChildren(h('option', { value: '' }, 'All cards'), ...state.meta.cards.map((c) => h('option', { value: c.id }, c.name))); filt.value = [...filt.options].some((o) => o.value === keep) ? keep : ''; if (filt.value !== keep) { cardFilter = filt.value; load(); } });
  root.append(h('div', { class: 'row between wrap' }, h('h1', null, 'Credit Cards'), h('div', { class: 'row wrap' }, h('div', { style: { minWidth: '180px' } }, filt), h('button', { class: 'btn primary sm', onclick: () => cardForm(null, async () => { await loadMeta(); await load(); }) }, '+ Add credit card'))),
    h('div', { class: 'alert' }, 'Each purchase is assigned to a billing cycle by its date and counted in the month the bill is actually due. Statements marked “Estimated” are still open and may change.'), body);
  await load();
}

export function stmtRow(v, reload) {
  return h('button', { class: 'item', onclick: () => openStatementDetail(v.key, reload) },
    h('span', { class: 'avatar' }, v.status === 'overdue' ? '⚠️' : v.status === 'paid' ? '✅' : '💳'),
    h('div', { class: 'grow' }, h('div', { class: 't' }, v.cardName), h('div', { class: 's' }, `${fdateShort(v.cycleStart)} – ${fdate(v.statementDate)} · due ${fdate(v.dueDate)}`), h('div', { class: 'row', style: { gap: '5px', marginTop: '3px' } }, chip(BASIS[v.basis], v.basis === 'confirmed' ? 'confirmed' : v.basis), v.manualOverride ? chip('Corrected') : null)),
    h('div', { class: 'right' }, h('div', { class: 'amt t' }, fmt(v.status === 'paid' ? v.amountPaise : v.outstandingPaise || v.amountPaise)), chip(cap(v.status), v.status), v.paidPaise && v.status !== 'paid' ? h('div', { class: 's' }, 'paid ' + fmt0(v.paidPaise)) : null));
}

export async function openStatementDetail(key, onChange) {
  let r; try { r = await get('/statements/' + encodeURIComponent(key)); } catch (e) { return fail(e); }
  const v = r.statement;
  sheet('Statement details', (close) => {
    const refresh = () => { close(); onChange?.(); openStatementDetail(v.key.startsWith('v') ? v.key : v.key, onChange); };
    const reopenAfter = async () => { close(); onChange?.(); };
    const row = (k, val, strong) => h('div', { class: 'row between', style: { padding: '5px 0', borderBottom: '1px solid var(--border)' } }, h('span', { class: 'muted' }, k), h('span', { class: 'amt', style: { fontWeight: strong ? 700 : 400 } }, val));
    return h('div', { class: 'stack' },
      h('div', { class: 'row between' }, h('div', null, h('h3', null, v.cardName), h('div', { class: 'small muted' }, `Cycle ${fdate(v.cycleStart)} – ${fdate(v.statementDate)}`)), h('div', { class: 'right' }, chip(cap(v.status), v.status), h('div', { style: { marginTop: '4px' } }, chip(BASIS[v.basis], v.basis)))),
      v.basis === 'estimated' ? h('div', { class: 'alert' }, 'This cycle is still open. The amount is an estimate of purchases so far and will change until the statement date.') : null,
      h('div', null, row('Purchases in cycle', fmt(v.purchasesPaise)), row('Refund credits', '− ' + fmt(v.refundCreditsPaise)), row('Calculated statement amount', fmt(v.calculatedPaise)),
        v.overridePaise != null ? row('Bank statement amount (corrected)', fmt(v.overridePaise), true) : null, row('Statement amount', fmt(v.amountPaise), true), row('Paid', fmt(v.paidPaise)), row('Outstanding', fmt(v.outstandingPaise), true),
        row('Statement date', fdate(v.statementDate)), row('Payment due date', fdate(v.dueDate)), v.creditCarriedOutPaise ? row('Credit carried to next statement', fmt(v.creditCarriedOutPaise)) : null),
      v.payments.length ? h('div', null, h('h3', { style: { margin: '6px 0' } }, 'Payment history'), ...v.payments.map((p) => h('div', { class: 'row between', style: { padding: '6px 0', borderBottom: '1px solid var(--border)' } },
        h('div', null, h('div', { class: 'amt' }, fmt(p.amountPaise)), h('div', { class: 'small muted' }, `${fdate(p.paymentDate)}${p.notes ? ' · ' + p.notes : ''}`)),
        h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => { close(); editPayment(p, v, onChange); } }, 'Correct'),
          h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDialog(`Delete the ${fmt(p.amountPaise)} payment made on ${fdate(p.paymentDate)}? Your cash balance and dues will be recalculated.`, { danger: true, okLabel: 'Delete payment', title: 'Delete payment' })) { try { await del('/payments/' + p.id); toast('Payment deleted'); reopenAfter(); } catch (e) { fail(e); } } } }, 'Delete'))))) : null,
      h('div', { class: 'row wrap' },
        v.billed && v.outstandingPaise > 0 ? h('button', { class: 'btn primary grow', onclick: () => { close(); openPaymentForm(v, onChange); } }, 'Record payment') : null,
        h('button', { class: 'btn grow', onclick: () => { close(); openOverride(v, onChange); } }, '✎ Correct statement')),
      r.purchases.length ? h('div', null, h('h3', { style: { margin: '6px 0' } }, `Purchases (${r.purchases.length})`), h('div', { class: 'list' }, r.purchases.map((t) => txnRow(t, () => { close(); openTxnDetail(t.id, onChange); })))) : null,
      r.refundCredits.length ? h('div', null, h('h3', { style: { margin: '6px 0' } }, 'Refund credits'), h('div', { class: 'list' }, r.refundCredits.map((t) => txnRow(t, () => { close(); openTxnDetail(t.id, onChange); })))) : null);
  }, { wide: true });
}

function editPayment(p, v, onChange) {
  sheet('Correct payment', (close) => {
    const amount = h('input', { type: 'text', inputmode: 'decimal', value: rupeesStr(p.amountPaise), class: 'amount-input' }), date = dateInput({ value: p.paymentDate, max: state.today });
    const from = h('select', null, ...state.meta.paymentMethods.filter((m) => m.type !== 'credit_card' && (m.active || m.id === p.fromPaymentMethodId)).map((m) => h('option', { value: m.id, selected: m.id === p.fromPaymentMethodId }, m.name)));
    const msg = h('div', { class: 'alert err hidden' });
    return h('div', { class: 'stack' }, field('Amount (₹)', amount), field('Payment date', date), field('Paid from', from), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => { const paise = toPaise(amount.value); if (!paise) { msg.textContent = 'Enter a valid amount.'; msg.classList.remove('hidden'); return; } e.currentTarget.disabled = true;
        try { await put('/payments/' + p.id, { amountPaise: paise, date: date.value, fromPaymentMethodId: +from.value }); toast('Payment corrected', 'ok'); close(); onChange?.(); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; } } }, 'Save correction'));
  });
}

function openOverride(v, onChange) {
  sheet('Correct statement to match the bank', (close) => {
    const sd = dateInput({ value: v.statementDate }), dd = dateInput({ value: v.dueDate });
    const amt = h('input', { type: 'text', inputmode: 'decimal', value: v.overridePaise != null ? rupeesStr(v.overridePaise) : '', placeholder: 'Leave blank to use ' + fmt(v.calculatedPaise) });
    const conf = h('input', { type: 'checkbox', checked: v.bankConfirmed }); const msg = h('div', { class: 'alert err hidden' });
    const send = async (body, e) => { e.currentTarget.disabled = true; try { await put('/statements/' + encodeURIComponent(v.key), body); toast('Statement updated', 'ok'); close(); onChange?.(); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; } };
    return h('div', { class: 'stack' }, h('div', { class: 'alert' }, 'Use this when your bank’s actual statement date, due date or total differs from the calculated one. The calculated amount is kept for reference.'),
      field('Statement date', sd), field('Payment due date', dd), field('Bank statement amount (₹)', amt), h('label', { class: 'check' }, conf, 'Verified against the bank statement'), msg,
      h('button', { class: 'btn primary block', onclick: (e) => { const t = amt.value.trim(); const paise = t ? toPaise(t) : null; if (t && paise == null) { msg.textContent = 'Enter a valid amount.'; msg.classList.remove('hidden'); return; }
        send({ statementDate: sd.value, dueDate: dd.value, amountPaise: paise, clearAmount: !t, confirmed: conf.checked }, e); } }, 'Save correction'));
  });
}
