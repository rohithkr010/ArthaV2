// Account cards and the dialogs around them. Used by BOTH the Accounts page and the dashboard, so an account looks and behaves the same
// everywhere and every number comes from the one engine (GET /accounts -> core/accounts.js). Nothing here calculates money.
import { h, fmt, fdate, toPaise, rupeesStr, monthName } from '../util.js';
import { get, put, post, qs } from '../api.js';
import { state, fundingChoices, typeLabel, loadMeta } from '../state.js';
import { sheet, field, options, toast, fail } from '../ui.js';
import { methodForm } from './master.js';

const mini = (label, paise) => h('div', null, h('div', { class: 'small muted' }, label), h('div', { class: 'amt' }, fmt(paise)));
const kindLine = (r) => r.unassigned ? 'Not attributed to an account' : `${r.type === 'cash' ? 'Cash' : 'Bank account'}${r.bank ? ' · ' + r.bank : ''}${r.active === false ? ' · inactive' : ''}`;

/**
 * "Add account": the Payment Method Master's own form, limited to bank accounts and cash (a UPI / Tap & Pay channel, a card or a debit card is not a
 * cash-holding account and cannot be created here). It saves through the same endpoint and validation as Master Settings, then refreshes meta and the caller.
 */
export function openAccountForm({ onSaved } = {}) {
  return methodForm(null, async () => { await loadMeta(); await onSaved?.(); }, { types: ['bank', 'cash'], title: 'Add account' });
}

/** The account card (name, balance, opening, credits, debits, transfers in / out). onSetOpening adds the "Set opening balance" action. */
export function accountCard(r, { onSetOpening, onOpenUnassigned } = {}) {
  return h('div', { class: 'card stack sm', style: { opacity: r.active === false ? .65 : 1 } },
    h('div', { class: 'row between' }, h('div', null, h('b', null, r.name), h('div', { class: 'small muted' }, kindLine(r))),
      h('div', { class: 'amt' + (r.balancePaise < 0 ? ' neg' : ''), style: { fontWeight: 800, fontSize: '19px' } }, fmt(r.balancePaise))),
    h('div', { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit,minmax(110px,1fr))', gap: '6px' } },
      mini('Opening', r.openingPaise), mini('Credits', r.creditsPaise), mini('Debits', r.debitsPaise), mini('Transfers in', r.transfersInPaise), mini('Transfers out', r.transfersOutPaise)),
    !r.unassigned && onSetOpening ? h('div', null, h('button', { class: 'btn sm', onclick: () => onSetOpening(r) }, 'Set opening balance')) : null,
    r.unassigned && onOpenUnassigned ? h('div', null, h('button', { class: 'btn sm', onclick: onOpenUnassigned }, 'Review and reconcile')) : null);
}

/**
 * Sets the INITIAL opening balance of one account (what it held when you started using Artha, applied from the opening month).
 * It is not a transaction, does not touch any other account, and every later month's opening follows from it automatically.
 */
export function openOpeningForm(r, onDone) {
  sheet(`Opening balance — ${r.name}`, (close) => {
    const amt = h('input', { type: 'text', inputmode: 'decimal', value: r.initialOpeningPaise ? rupeesStr(r.initialOpeningPaise) : '', placeholder: '0.00', 'aria-label': 'Opening balance in rupees' }), msg = h('div', { class: 'alert err hidden', role: 'alert' });
    return h('div', { class: 'stack' },
      h('div', { class: 'small muted' }, `What ${r.name} held when you started. It applies from your opening month and each later month then starts from the previous month's closing balance. It is not income and not a transaction, and it does not change any other account.`),
      r.initialOpeningPaise !== r.openingPaise ? h('div', { class: 'small muted' }, `This month starts with ${fmt(r.openingPaise)} (carried forward). That figure follows automatically; only the initial opening can be edited here.`) : null,
      field('Initial opening balance (₹)', amt), msg, h('button', { class: 'btn primary block', onclick: async (e) => {
        const neg = amt.value.trim().startsWith('-'), p = amt.value.trim() ? toPaise(amt.value.replace('-', '')) : 0;
        if (p == null) { msg.textContent = 'Enter a valid amount.'; msg.classList.remove('hidden'); return; }
        e.currentTarget.disabled = true;
        try { await put(`/accounts/${r.id}/opening`, { amountPaise: neg ? -p : p }); await loadMeta(); toast('Opening balance saved', 'ok'); close(); await onDone?.(); }
        catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; }
      } }, 'Save'));
  });
}

/** Dialog with one account's card for a month. Everything shown is re-read from the engine after any change, and onChanged refreshes the page behind it. */
export async function openAccountDetails(id, { month = state.month, onChanged } = {}) {
  let acc; try { acc = await get('/accounts' + qs({ month })); } catch (e) { return fail(e); }
  if (!acc.rows.some((x) => x.id === id)) return toast('That account is no longer available.', 'err');
  sheet('Account details', (close, body) => {
    const holder = h('div', { class: 'stack' });
    const draw = () => { const r = acc.rows.find((x) => x.id === id); if (!r) return close(); holder.replaceChildren(accountCard(r, { onSetOpening: (row) => openOpeningForm(row, refresh) }), h('div', { class: 'small muted' }, `${monthName(month)}. Opening is what this account started the month with; the other figures cover the month.`)); };
    const refresh = async () => { try { acc = await get('/accounts' + qs({ month })); } catch (e) { return fail(e); } draw(); await onChanged?.(); };
    draw();
    return h('div', { class: 'stack' }, holder, h('div', { class: 'row' }, h('button', { class: 'btn grow', onclick: close }, 'Close')));
  });
}

/** Lists historical UPI / Tap & Pay payments that have no funding source and lets the user assign one to each (nothing is guessed). */
export async function openReconcile(onDone) {
  let rows; try { rows = await get('/funding/unresolved'); } catch (e) { return fail(e); }
  if (!rows.length) return toast('Every UPI / Tap & Pay payment has a funding source.', 'ok');
  sheet(`Funding sources to reconcile (${rows.length})`, (close) => {
    const list = h('div', { class: 'list' });
    const draw = () => {
      list.replaceChildren(...rows.map((t) => {
        const sel = h('select', { 'aria-label': 'Funding source for ' + (t.description || t.category) }); options(sel, fundingChoices().map((p) => ({ value: p.id, label: typeLabel(p) })), { placeholder: 'Choose funding source' });
        const btn = h('button', { class: 'btn sm primary', onclick: async () => {
          if (!sel.value) return toast('Choose the bank account or card that paid.', 'err');
          btn.disabled = true;
          try { await put(`/transactions/${t.id}/funding`, { fundingSourceId: +sel.value }); rows = rows.filter((x) => x.id !== t.id); toast('Funding source saved', 'ok'); await onDone?.(); if (!rows.length) { close(); } else draw(); } catch (e) { fail(e); btn.disabled = false; }
        } }, 'Assign');
        return h('div', { class: 'item', style: { cursor: 'default', flexWrap: 'wrap' } },
          h('div', { class: 'grow' }, h('div', { class: 't' }, t.description || t.subCategory || t.category), h('div', { class: 's' }, `${fdate(t.date)} · ${t.category} · via ${t.paymentChannel}`)),
          h('div', { class: 'amt t' }, fmt(t.amountPaise)), h('div', { class: 'row', style: { width: '100%' } }, sel, btn));
      }));
    };
    draw();
    return h('div', { class: 'stack' }, h('div', { class: 'alert' }, 'These payments were recorded through UPI before Artha tracked the funding source. Choose the account or card that really paid. Until you do, they are counted as money leaving your overall cash, but they are not attributed to any account.'), list);
  }, { wide: true });
}

/** The one-time question after an upgrade when the accounts' own opening balances add up to MORE than the old single overall figure. */
export function openingReviewCard(review, onDone) {
  const act = async (choice) => { try { await post('/opening/review', { choice }); await loadMeta(); toast('Saved', 'ok'); await onDone?.(); } catch (e) { fail(e); } };
  return h('div', { class: 'alert warn stack sm', role: 'region', 'aria-label': 'Opening balance review' },
    h('b', null, 'Please confirm your opening balance'),
    h('div', null, `Before this update Artha stored one overall opening balance of ${fmt(review.oldGlobalPaise)}, but your accounts' own opening balances add up to ${fmt(review.accountsPaise)}. Opening balances of accounts are independent, so the opening balance is now ${fmt(review.accountsPaise)} (the total of your accounts) and nothing negative is shown as Unassigned.`),
    h('div', { class: 'small' }, `If the old ${fmt(review.oldGlobalPaise)} was real, additional money that is not in any account yet, keep it as unallocated funds instead.`),
    h('div', { class: 'row wrap' }, h('button', { class: 'btn sm primary', onclick: () => act('accounts') }, 'My accounts are correct'), h('button', { class: 'btn sm', onclick: () => act('keep_old') }, `Keep the old ${fmt(review.oldGlobalPaise)} as unallocated funds`)));
}

/** Everything that is Unassigned, why, and the only ways to clear it: allocate legacy funds to an account, or give historical payments their funding source. */
export async function openUnassignedDetails({ month = state.month, onChanged } = {}) {
  let acc, unresolved, review;
  const read = async () => { [acc, unresolved] = await Promise.all([get('/accounts' + qs({ month })), get('/funding/unresolved')]); review = state.meta.opening?.review || null; };
  try { await loadMeta(); await read(); } catch (e) { return fail(e); }
  sheet('Unassigned balance', (close) => {
    const holder = h('div', { class: 'stack' });
    const refresh = async () => { try { await loadMeta(); await read(); } catch (e) { return fail(e); } draw(); await onChanged?.(); };
    const draw = () => {
      if (!acc.hasUnassigned && !review) { toast('Nothing is unassigned any more.', 'ok'); close(); return; }
      const u = acc.unassigned, legacy = acc.legacyOpeningPaise;
      const targets = acc.rows.filter((r) => r.active !== false);
      const sel = h('select', { 'aria-label': 'Account to move the funds into' }); options(sel, targets.map((r) => ({ value: r.id, label: r.name })), { placeholder: 'Choose account' });
      const amt = h('input', { type: 'text', inputmode: 'decimal', value: rupeesStr(legacy), 'aria-label': 'Amount to move in rupees' });
      const move = h('button', { class: 'btn sm primary', onclick: async (e) => {
        const p = toPaise(amt.value); if (!sel.value) return toast('Choose the account these funds belong to.', 'err'); if (!p || p <= 0) return toast('Enter an amount greater than zero.', 'err');
        e.currentTarget.disabled = true; try { await post('/opening/allocate', { accountId: +sel.value, amountPaise: p }); toast('Funds moved into the account', 'ok'); await refresh(); } catch (er) { fail(er); e.currentTarget.disabled = false; }
      } }, 'Move to account');
      holder.replaceChildren(...[
        review ? openingReviewCard(review, refresh) : null,
        accountCard(u),
        h('div', { class: 'alert' }, h('b', null, 'Why is this unassigned?'),
          h('ul', { style: { margin: '6px 0 0 18px', padding: 0 } },
            legacy ? h('li', null, `${fmt(legacy)} of opening funds were recorded before accounts had their own opening balances and have not been allocated to an account.`) : null,
            unresolved.length ? h('li', null, `${unresolved.length} UPI / Tap & Pay payment${unresolved.length === 1 ? ' has' : 's have'} no recorded funding source, so ${unresolved.length === 1 ? 'it cannot' : 'they cannot'} be attributed to an account.`) : null,
            !legacy && !unresolved.length ? h('li', null, 'Records from earlier months that could not be attributed to an account are carried forward here until they are reconciled.') : null)),
        legacy ? h('div', { class: 'card flat stack sm' }, h('b', null, 'Allocate legacy opening funds'), h('div', { class: 'small muted' }, 'Moves money that was never assigned into the account that really holds it. Your total balance does not change. You can only move funds that exist here; this is not a way to remove them.'),
          h('div', { class: 'row wrap' }, sel, amt, move)) : null,
        unresolved.length ? h('div', { class: 'card flat stack sm' }, h('b', null, 'Reconcile payments'), h('div', { class: 'small muted' }, 'Choose the bank account or card that actually paid for each historical UPI / Tap & Pay payment.'),
          h('button', { class: 'btn sm', onclick: () => openReconcile(refresh) }, `Reconcile ${unresolved.length} payment${unresolved.length === 1 ? '' : 's'}`)) : null,
        h('div', { class: 'row' }, h('button', { class: 'btn grow', onclick: close }, 'Close'))].filter(Boolean));
    };
    draw();
    return holder;
  });
}
