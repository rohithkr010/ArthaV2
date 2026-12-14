// Shared entry forms: expense / income / transfer / refund / card payment / transaction detail.
import { h, fmt, toPaise, rupeesStr, ymd, fdate, uuid, cap, debounce, dateInput, addMonths, monthStart } from './util.js';
import { get, post, put, del, qs } from './api.js';
import { sheet, field, options, busy, toast, fail, confirmDialog, segmented, chip, empty, spinner } from './ui.js';
import { state, cats, subsOf, pms, loadMeta, accountsOf, fundingChoices, isChannel, typeLabel, PM_TYPES } from './state.js';
import { cardForm } from './views/master.js';
import { openHistory } from './views/audit.js';

const today = () => state.today;
const amountInput = (v) => h('input', { type: 'text', inputmode: 'decimal', class: 'amount-input num', placeholder: '0.00', autocomplete: 'off', value: v ?? '' });

/** Opens the add/edit form for expense, income or transfer. */
export function openTxnForm({ type = 'expense', txn = null, onSaved, defaults = {}, submit: customSave = null, lockType = false, title = null } = {}) {
  const editing = !!txn;
  const transferOnly = !editing && type === 'transfer';   // Transfer has its own button; Income / Expense share one form
  sheet(title || (editing ? `Edit ${txn.type}` : transferOnly ? 'Transfer between my accounts' : 'Add income / expense'), (close) => {
    let ridv = uuid();
    let cur = txn?.type || type;
    const host = h('div', { class: 'stack' });
    const typeSel = editing || transferOnly || lockType ? null : segmented([{ value: 'expense', label: '− Expense' }, { value: 'income', label: '+ Income' }], cur, (v) => { keep = snapshot(); cur = v; draw(); });
    let keep = {};
    const refs = {};
    const snapshot = () => ({ fund: refs.fund?.value, amount: refs.amount?.value, date: refs.date?.value, desc: refs.desc?.value, notes: refs.notes?.value, due: refs.due?.value });
    const isTracked = (catId, subId) => { const c = state.meta.categories.find((x) => x.id === +catId), s = state.meta.subCategories.find((x) => x.id === +subId); return !!(c?.trackDue || s?.trackDue); };

    function draw() {
      host.replaceChildren();
      const amount = refs.amount = amountInput(keep.amount ?? (txn ? rupeesStr(txn.amountPaise) : defaults.amount ?? ''));
      const date = refs.date = dateInput({ value: keep.date ?? txn?.date ?? defaults.date ?? today(), max: '2100-12-31' });
      const desc = refs.desc = h('input', { type: 'text', autocomplete: 'off', maxlength: 200, value: keep.desc ?? txn?.description ?? defaults.description ?? '', placeholder: 'e.g. Lunch with team' });
      const notes = refs.notes = h('textarea', { maxlength: 1000, placeholder: 'Optional notes' }, keep.notes ?? txn?.notes ?? '');
      const fAmount = field('Amount (₹)', amount);
      const fDate = field('Date', date);
      const grid = h('div', { class: 'form-grid' });
      host.append(fAmount);
      let extra = [];
      if (cur === 'expense') {
        const cat = refs.cat = h('select'), sub = refs.sub = h('select'), pm = refs.pm = h('select');
        options(cat, cats(true, txn?.categoryId).map((c) => ({ value: c.id, label: `${c.icon || ''} ${c.name}`.trim() })), { placeholder: 'Select category', value: txn?.categoryId ?? defaults.categoryId });
        const fillSubs = (keepSub) => options(sub, subsOf(cat.value || 0, true, keepSub).map((s) => ({ value: s.id, label: s.name })), { placeholder: cat.value ? 'No sub-category' : 'Select a category first', value: keepSub });
        const due = refs.due = dateInput({ value: keep.due ?? txn?.billDueDate ?? defaults.billDueDate ?? '', clearable: true });
        const fDue = refs.fDue = field('Next due date (optional)', due, { hint: 'For EMIs, insurance, investments and bills: when the next payment is due. Artha reminds you on the dashboard.' });
        const syncDue = () => fDue.classList.toggle('hidden', !(isTracked(cat.value, sub.value) || txn?.billDueDate));
        const pmOptions = (sel) => options(pm, [...pms({ keep: txn?.paymentMethodId }).map((p) => ({ value: p.id, label: p.name })), { value: '__card', label: '＋ Add a credit card…' }], { placeholder: 'Select payment method', value: sel });
        let lastGood = txn?.paymentMethodId ?? defaults.paymentMethodId ?? lastPm();
        // UPI / Tap & Pay are only payment CHANNELS: the money comes from a funding source (bank account, debit card or credit card)
        const fund = refs.fund = h('select');
        const fFund = refs.fFund = field('Funding source', fund, { hint: 'The bank account or card that actually pays. A UPI / Tap & Pay app holds no money of its own.' });
        const fillFund = () => {
          options(fund, fundingChoices(txn?.fundingSourceId).map((p) => ({ value: p.id, label: typeLabel(p) })), { placeholder: txn?.fundingUnresolved && String(txn.paymentMethodId) === String(pm.value) ? 'Not set (historical entry)' : 'Select funding source', value: fund.value || keep.fund || txn?.fundingSourceId || defaults.fundingSourceId });
          fFund.classList.toggle('hidden', !isChannel(pm.value));
        };
        pmOptions(lastGood); pm.addEventListener('change', fillFund); fillFund();
        pm.addEventListener('change', () => {
          if (pm.value !== '__card') { lastGood = pm.value; return; }
          pm.value = lastGood || ''; // the credit card is created in its own form (it needs billing-cycle settings), then selected here
          cardForm(null, async () => { const before = new Set(state.meta.cards.map((c) => c.id)); await loadMeta(); const added = state.meta.cards.find((c) => !before.has(c.id)); const pmId = added && state.meta.paymentMethods.find((p) => p.cardId === added.id)?.id; lastGood = pmId ?? lastGood; pmOptions(lastGood); fillFund(); });
        });
        cat.addEventListener('change', () => { fillSubs(null); syncDue(); }); sub.addEventListener('change', syncDue); fillSubs(txn?.subCategoryId ?? defaults.subCategoryId); syncDue();
        extra = [field('Category', cat), field('Sub-category', sub, { hint: 'Only sub-categories of the chosen category are shown.' }), field('Payment method', pm), fFund, fDate, fDue, field('Description', desc), field('Notes', notes)];
      } else if (cur === 'income') {
        const src = refs.src = h('input', { type: 'text', list: 'sources', maxlength: 100, value: txn?.source ?? defaults.source ?? '', placeholder: 'Salary, Freelance…' });
        const acct = refs.acct = h('select');
        options(acct, accountsOf(['bank', 'cash'], txn?.paymentMethodId).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'Select bank account / cash', value: txn?.paymentMethodId ?? defaults.paymentMethodId });
        extra = [field('Income source', src), h('datalist', { id: 'sources' }, ['Salary', 'Freelance', 'Business', 'Interest', 'Dividend', 'Gift', 'Rent received'].map((s) => h('option', { value: s }))), field('Receiving account', acct), fDate, field('Description', desc), field('Notes', notes)];
      } else {
        const from = refs.from = h('select'), to = refs.to = h('select');
        // bank accounts only (an old transfer that used cash keeps showing its original account so it can still be edited)
        const bankOpts = (keep) => accountsOf(['bank'], keep).concat(keep != null && !accountsOf(['bank'], keep).some((p) => p.id === keep) ? accountsOf(['bank', 'cash'], keep).filter((p) => p.id === keep) : []).map((p) => ({ value: p.id, label: p.name }));
        options(from, bankOpts(txn?.paymentMethodId), { placeholder: 'From bank account', value: txn?.paymentMethodId ?? defaults.paymentMethodId }); options(to, bankOpts(txn?.toPaymentMethodId), { placeholder: 'To bank account', value: txn?.toPaymentMethodId ?? defaults.toPaymentMethodId });
        const same = () => { if (from.value && from.value === to.value) { to.value = ''; toast('Source and destination must be different accounts', 'err'); } }; from.addEventListener('change', same); to.addEventListener('change', same);
        extra = [field('From', from), field('To', to), fDate, field('Description', desc), field('Notes', notes),
          h('div', { class: 'alert full' }, 'Transfers move money between your own bank accounts. They are not income or expense and do not change your overall balance.')];
      }
      extra.forEach((e, i) => { if (['Description', 'Notes'].includes(e.querySelector?.('label')?.textContent) || e.className === 'alert full' || e.tagName === 'DATALIST') e.classList?.add('full'); });
      grid.append(...extra); host.append(grid);
      setTimeout(() => amount.focus(), 30);
    }
    draw();

    const msg = h('div', { class: 'alert err hidden', role: 'alert' });
    const showError = (text) => { msg.textContent = text; msg.classList.remove('hidden'); msg.scrollIntoView?.({ block: 'nearest' }); };
    const rid2 = () => { ridv = uuid(); };
    let saving = false;                                              // one save at a time: both buttons are locked while it runs
    const buttons = [];
    const setBusy = (on, active, label) => { saving = on; for (const b of buttons) { b.disabled = on; } if (active) active.textContent = on ? 'Saving\u2026' : label; };

    /** Checks only the fields that exist for the CURRENT type (an income or a transfer never needs expense fields). Returns { paise } or { error, focus }. */
    const validate = () => {
      const paise = toPaise(refs.amount.value);
      if (!paise || paise <= 0) return { error: 'Enter a valid amount greater than zero (max 2 decimals).', focus: refs.amount };
      if (!refs.date.value) return { error: 'Choose a date.', focus: refs.date };
      if (cur === 'expense') {
        if (!refs.pm.value || refs.pm.value === '__card') return { error: 'Choose a payment method.', focus: refs.pm };
        if (!refs.fFund.classList.contains('hidden') && !refs.fund.value) return { error: 'Choose the funding source: the bank account or card that actually pays.', focus: refs.fund };
      } else if (cur === 'income') {
        if (!refs.acct.value) return { error: 'Choose the bank account or cash that receives this income.', focus: refs.acct };
      } else {
        if (!refs.from.value) return { error: 'Choose the bank account the money comes from.', focus: refs.from };
        if (!refs.to.value) return { error: 'Choose the bank account the money goes to.', focus: refs.to };
        if (refs.from.value === refs.to.value) return { error: 'Source and destination must be different accounts.', focus: refs.to };
      }
      return { paise };
    };
    /** Reads the form into the request body using the stable record ids (never text taken from the screen). */
    const collect = (paise) => {
      const body = { type: cur, date: refs.date.value, amountPaise: paise, description: refs.desc.value.trim(), notes: refs.notes.value.trim(), clientRequestId: editing ? undefined : ridv };
      if (cur === 'expense') Object.assign(body, { categoryId: +refs.cat.value || null, subCategoryId: +refs.sub.value || null, paymentMethodId: +refs.pm.value || null, billDueDate: refs.fDue.classList.contains('hidden') ? null : (refs.due.value || null), fundingSourceId: refs.fFund.classList.contains('hidden') ? null : (+refs.fund.value || null) });
      else if (cur === 'income') Object.assign(body, { source: refs.src.value.trim(), paymentMethodId: +refs.acct.value || null });
      else Object.assign(body, { paymentMethodId: +refs.from.value || null, toPaymentMethodId: +refs.to.value || null });
      return body;
    };
    const save = async (again, btn) => {
      if (saving) return;                                            // a second tap while the first is running is ignored
      msg.classList.add('hidden');
      const v = validate(); if (v.error) { showError(v.error); v.focus?.focus?.(); return; }
      const body = collect(v.paise), label = btn.textContent;
      setBusy(true, btn, label);
      // 1) the save itself: only a failure HERE is reported as "not saved" (the database change is one atomic write, so nothing is half-saved)
      try { editing ? await put('/transactions/' + txn.id, body) : customSave ? await customSave(body) : await post('/transactions', body); }
      catch (e) { setBusy(false, btn, label); if (!e.handled) showError(e.message || 'The transaction could not be saved.'); return; }
      // 2) the record is stored. Anything below is screen work; it can never turn a saved transaction into an error message.
      try { if (cur === 'expense' && body.paymentMethodId) localStorage.setItem('artha.lastPm', body.paymentMethodId); } catch { /* private mode */ }
      toast(editing ? 'Changes saved' : cur === 'expense' ? 'Expense added' : cur === 'income' ? 'Income added' : 'Transfer recorded', 'ok');
      Promise.resolve().then(() => onSaved?.()).catch((e) => { console.error('Refresh after save failed', e); toast('Saved. The list could not refresh; reload to see it.', 'err'); });
      if (again && !customSave) { keep = {}; rid2(); draw(); setBusy(false, btn, label); } else close();   // a new entry gets a new request id; the closed form is never reused
    };
    const b1 = h('button', { class: 'btn primary grow', type: 'button', onclick: (e) => save(false, e.currentTarget) }, editing ? 'Save changes' : 'Save');
    const b2 = editing || customSave ? null : h('button', { class: 'btn grow', type: 'button', onclick: (e) => save(true, e.currentTarget) }, 'Save & add another');
    buttons.push(b1); if (b2) buttons.push(b2);    return h('div', { class: 'stack' }, typeSel, host, msg, h('div', { class: 'row' }, b1, b2));
  });
}
const lastPm = () => { const v = localStorage.getItem('artha.lastPm'); return v && pms().some((p) => String(p.id) === v) ? v : undefined; };

/** Refund form for a specific expense (or with a picker when none is given). */
export async function openRefundForm({ expenseId, onSaved } = {}) {
  if (!expenseId) return pickExpenseForRefund(onSaved);
  let data;
  try { data = await get('/transactions/' + expenseId); } catch (e) { return fail(e); }
  const e = data.transaction, remaining = e.amountPaise - e.refundedPaise;
  if (remaining <= 0) return toast('This expense is already fully refunded.', 'err');
  const isCard = !!e.cardId;
  sheet('Record refund', (close) => {
    const rid = uuid();
    const amount = amountInput(rupeesStr(remaining)), date = dateInput({ value: today() < e.date ? e.date : today(), min: e.date });
    const acct = h('select'); options(acct, accountsOf(['bank', 'cash']).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'Select account', value: (e.fundingId && accountsOf(['bank', 'cash']).some((p) => p.id === e.fundingId) ? e.fundingId : null) ?? accountsOf(['bank', 'cash'])[0]?.id });
    const notes = h('textarea', { maxlength: 1000, placeholder: 'Reason / reference (optional)' });
    const msg = h('div', { class: 'alert err hidden' });
    const save = h('button', { class: 'btn primary block', onclick: async (ev) => {
      msg.classList.add('hidden'); const paise = toPaise(amount.value);
      if (!paise) { msg.textContent = 'Enter a valid refund amount.'; msg.classList.remove('hidden'); return; }
      const btn = ev.currentTarget; btn.disabled = true;
      try {
        await post('/transactions', { type: 'refund', linkedTxnId: e.id, date: date.value, amountPaise: paise, paymentMethodId: isCard ? null : +acct.value || null, notes: notes.value.trim(), description: 'Refund: ' + (e.description || e.subCategory || e.category), clientRequestId: rid });
        toast('Refund recorded', 'ok'); onSaved?.(); close();
      } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } } finally { btn.disabled = false; }
    } }, 'Save refund');
    return h('div', { class: 'stack' },
      h('div', { class: 'card flat' }, h('div', { class: 'row between' }, h('b', null, e.description || e.subCategory || e.category), h('b', { class: 'amt' }, fmt(e.amountPaise))),
        h('div', { class: 'small muted' }, `${fdate(e.date)} · ${e.category}${e.subCategory ? ' › ' + e.subCategory : ''} · ${e.cardName || e.paymentMethod}`),
        h('div', { class: 'small' }, `Already refunded ${fmt(e.refundedPaise)} · refundable ${fmt(remaining)}`)),
      field('Refund amount (₹)', amount, { hint: 'Partial refunds are allowed; total refunds can never exceed the original amount.' }), field('Refund date', date),
      isCard ? h('div', { class: 'alert' }, `This was a credit card purchase. The refund reduces the ${e.cardName} statement for the cycle containing the refund date; it does not add cash and is not income. If that statement is already paid, it is carried forward as a credit.`)
        : [field('Refund received in', acct), h('div', { class: 'alert' }, 'The refund reduces net expenses and increases your cash balance on the refund date. It is not counted as income.')],
      field('Notes', notes), msg, save);
  });
}

async function pickExpenseForRefund(onSaved) {
  sheet('Choose the expense to refund', (close, body) => {
    const list = h('div', { class: 'list' }, spinner());
    const q = h('input', { type: 'search', placeholder: 'Search expenses (description, category, amount)…' });
    const load = async () => {
      try {
        const r = await get('/transactions' + qs({ type: 'expense', q: q.value, pageSize: 100 }));
        const rows = r.items.filter((t) => t.refundedPaise < t.amountPaise);
        list.replaceChildren(...(rows.length ? rows.map((t) => h('button', { class: 'item', onclick: () => { close(); openRefundForm({ expenseId: t.id, onSaved }); } },
          h('div', { class: 'grow' }, h('div', { class: 't' }, t.description || t.subCategory || t.category), h('div', { class: 's' }, `${fdate(t.date)} · ${t.category} · ${t.cardName || t.paymentMethod}`)),
          h('div', { class: 'right' }, h('div', { class: 'amt t' }, fmt(t.amountPaise)), t.refundedPaise ? h('div', { class: 's' }, 'refunded ' + fmt(t.refundedPaise)) : null))) : [empty('🔍', 'No refundable expenses found')]));
      } catch (e) { fail(e); }
    };
    q.addEventListener('input', debounce(load, 250)); load();
    return h('div', { class: 'stack' }, q, list);
  });
}

/** Full transaction detail with refund history and actions. */
export async function openTxnDetail(id, onChange) {
  let data;
  try { data = await get('/transactions/' + id); } catch (e) { return fail(e); }
  const t = data.transaction;
  sheet('Transaction details', (close) => {
    const row = (k, v) => v ? h('div', { class: 'row between', style: { padding: '6px 0', borderBottom: '1px solid var(--border)' } }, h('span', { class: 'muted' }, k), h('span', { style: { textAlign: 'right', maxWidth: '65%' } }, v)) : null;
    const sign = t.type === 'income' ? '+' : t.type === 'refund' ? '+' : t.type === 'expense' ? '−' : '';
    const refunds = data.refunds;
    return h('div', { class: 'stack' },
      h('div', { class: 'center' }, h('div', { class: 'muted small' }, cap(t.type)), h('div', { class: 'amt', style: { fontSize: '30px', fontWeight: 800 } }, sign + fmt(t.amountPaise)), t.status ? chip(cap(t.status) , t.status) : null),
      h('div', null,
        row('Date', fdate(t.date)), row('Description', t.description), row('Recurring', t.recurring?.series ? t.recurring.series + (t.recurring.label ? ' · ' + t.recurring.label : '') : ''), row('Category', t.category ? `${t.category}${t.subCategory ? ' › ' + t.subCategory : ''}` : ''),
        row(t.type === 'income' ? 'Received in' : t.type === 'transfer' ? 'From' : 'Payment method', t.paymentMethod || (t.type === 'refund' ? '' : '')), row('To', t.toPaymentMethod), row('Credit card', t.cardName),
        row('Income source', t.source), row('Statement date', t.statementDate && fdate(t.statementDate)), row('Payment due', t.dueDate && fdate(t.dueDate)),
        row('Notes', t.notes), row('Transaction ID', '#' + t.id), row('Linked to', t.linkedTxnId ? '#' + t.linkedTxnId : ''),
        t.type === 'expense' && t.refundedPaise ? row('Refunded so far', fmt(t.refundedPaise)) : null),
      refunds.length ? h('div', null, h('h3', { style: { margin: '8px 0' } }, 'Refund history'), ...refunds.map((r) => h('div', { class: 'row between', style: { padding: '6px 0' } },
        h('div', null, h('div', null, fmt(r.amountPaise)), h('div', { class: 'small muted' }, `${fdate(r.date)}${r.notes ? ' · ' + r.notes : ''}`)),
        h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDialog(`Delete this ${fmt(r.amountPaise)} refund?`, { danger: true, okLabel: 'Delete refund' })) { try { await del('/transactions/' + r.id); toast('Refund deleted'); close(); onChange?.(); } catch (e) { fail(e); } } } }, 'Delete')))) : null,
      h('div', { class: 'row wrap' },
        t.type !== 'refund' ? h('button', { class: 'btn grow', onclick: () => { close(); openTxnForm({ txn: t, onSaved: onChange }); } }, '✎ Edit') : null,
        h('button', { class: 'btn grow', onclick: () => openHistory(t.id) }, '\uD83D\uDD52 History'),
        t.type === 'expense' && t.refundedPaise < t.amountPaise ? h('button', { class: 'btn grow', onclick: () => { close(); openRefundForm({ expenseId: t.id, onSaved: onChange }); } }, '↩ Refund') : null,
        h('button', { class: 'btn danger grow', onclick: async () => {
          const ok = await confirmDialog(`Delete this ${t.type} of ${fmt(t.amountPaise)}${t.description ? ' ("' + t.description + '")' : ''}? Balances, budgets and statements will be recalculated.`, { title: 'Delete transaction', danger: true, okLabel: 'Delete' });
          if (!ok) return;
          try { await del('/transactions/' + t.id); toast('Transaction deleted'); close(); onChange?.(); } catch (e) { fail(e); }
        } }, '🗑 Delete')));
  });
}

/** Records a (normally full) payment for a billed statement. */
export function openPaymentForm(st, onSaved) {
  sheet('Record card payment', (close) => {
    const rid = uuid(), out = st.outstandingPaise;
    const amount = amountInput(rupeesStr(out)), date = dateInput({ value: state.today < st.statementDate ? st.statementDate : state.today, min: st.statementDate, max: state.today });
    const from = h('select'); options(from, accountsOf(['bank', 'cash']).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'Pay from bank account / cash', value: lastPay() });
    const notes = h('input', { type: 'text', maxlength: 500, placeholder: 'Optional note' });
    const msg = h('div', { class: 'alert err hidden' });
    const save = h('button', { class: 'btn primary block', onclick: async (ev) => {
      msg.classList.add('hidden'); const paise = toPaise(amount.value);
      if (!paise) { msg.textContent = 'Enter a valid amount.'; msg.classList.remove('hidden'); return; }
      const btn = ev.currentTarget; btn.disabled = true;
      try { await post(`/statements/${st.key}/payments`, { amountPaise: paise, date: date.value, fromPaymentMethodId: +from.value || null, notes: notes.value.trim(), clientRequestId: rid }); localStorage.setItem('artha.lastPay', from.value); toast('Payment recorded', 'ok'); onSaved?.(); close(); }
      catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } } finally { btn.disabled = false; }
    } }, 'Record payment');
    return h('div', { class: 'stack' },
      h('div', { class: 'card flat' }, h('b', null, st.cardName), h('div', { class: 'small muted' }, `Statement ${fdate(st.statementDate)} · due ${fdate(st.dueDate)}`), h('div', { class: 'row between', style: { marginTop: '6px' } }, h('span', null, 'Outstanding'), h('b', { class: 'amt' }, fmt(out)))),
      field('Amount paid (₹)', amount, { hint: 'Normally the full statement amount.' }), field('Actual payment date', date), field('Paid from', from), field('Note', notes),
      h('div', { class: 'alert' }, 'A card payment is not a new expense: the purchases were already counted when they happened, and this amount was already reserved in your available balance.'), msg, save);
  });
}
const lastPay = () => { const v = localStorage.getItem('artha.lastPay'); return v && accountsOf(['bank', 'cash']).some((p) => String(p.id) === v) ? v : undefined; };

/** Quick action: choose a billed, unpaid statement and pay it. */
export async function pickStatementToPay(onSaved) {
  let r; try { r = await get('/statements'); } catch (e) { return fail(e); }
  const s = r.sections, list = [...s.overdue, ...s.currentMonth, ...s.nextMonth, ...s.future].filter((v) => v.billed && v.outstandingPaise > 0);
  if (!list.length) return toast('No billed statements are waiting for payment.', '');
  sheet('Record credit card payment', (close) => h('div', { class: 'list' }, list.map((v) => h('button', { class: 'item', onclick: () => { close(); openPaymentForm(v, onSaved); } },
    h('div', { class: 'grow' }, h('div', { class: 't' }, v.cardName), h('div', { class: 's' }, `Statement ${fdate(v.statementDate)} · due ${fdate(v.dueDate)}`)),
    h('div', { class: 'right' }, h('div', { class: 'amt t' }, fmt(v.outstandingPaise)), chip(cap(v.status), v.status))))));
}

export async function refreshMeta() { await loadMeta(); }
