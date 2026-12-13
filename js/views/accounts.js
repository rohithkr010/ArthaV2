// Individual bank / cash account balances (by ACTUAL funding source) and the reconciliation of historical UPI payments.
import { h, fmt, fdate, toPaise, rupeesStr } from '../util.js';
import { get, put } from '../api.js';
import { state, fundingChoices, typeLabel, loadMeta } from '../state.js';
import { sheet, field, options, chip, empty, skeletons, toast, fail } from '../ui.js';

/** Lists historical UPI / Tap & Pay payments that have no funding source and lets the user assign one to each (nothing is guessed). */
export async function openReconcile(onDone) {
  let rows; try { rows = await get('/funding/unresolved'); } catch (e) { return fail(e); }
  if (!rows.length) return toast('Every UPI / Tap & Pay payment has a funding source.', 'ok');
  sheet(`Funding sources to reconcile (${rows.length})`, (close, body) => {
    const list = h('div', { class: 'list' });
    const draw = () => {
      list.replaceChildren(...rows.map((t) => {
        const sel = h('select', { 'aria-label': 'Funding source for ' + (t.description || t.category) }); options(sel, fundingChoices().map((p) => ({ value: p.id, label: typeLabel(p) })), { placeholder: 'Choose funding source' });
        const btn = h('button', { class: 'btn sm primary', onclick: async () => {
          if (!sel.value) return toast('Choose the bank account or card that paid.', 'err');
          btn.disabled = true;
          try { await put(`/transactions/${t.id}/funding`, { fundingSourceId: +sel.value }); rows = rows.filter((x) => x.id !== t.id); toast('Funding source saved', 'ok'); onDone?.(); if (!rows.length) { close(); } else draw(); } catch (e) { fail(e); btn.disabled = false; }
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

export async function render(root) {
  const body = h('div', { class: 'stack lg' });
  const load = async () => {
    body.replaceChildren(skeletons(3));
    try { const [acc, un] = await Promise.all([get('/accounts'), get('/funding/unresolved')]); draw(acc, un.length); } catch (e) { fail(e); }
  };
  function draw(a, unresolved) {
    const row = (r) => h('div', { class: 'card stack sm', style: { opacity: r.active === false ? .65 : 1 } },
      h('div', { class: 'row between' }, h('div', null, h('b', null, r.name), h('div', { class: 'small muted' }, r.unassigned ? 'Not attributed to an account' : `${r.type === 'cash' ? 'Cash' : 'Bank account'}${r.bank ? ' · ' + r.bank : ''}${r.active === false ? ' · inactive' : ''}`)),
        h('div', { class: 'amt', style: { fontWeight: 800, fontSize: '19px' }, class2: '' }, fmt(r.balancePaise))),
      h('div', { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit,minmax(110px,1fr))', gap: '6px' } },
        mini('Opening', r.openingPaise), mini('Credits', r.creditsPaise), mini('Debits', r.debitsPaise), mini('Transfers in', r.transfersInPaise), mini('Transfers out', r.transfersOutPaise)),
      r.unassigned ? null : h('div', null, h('button', { class: 'btn sm', onclick: () => openOpening(r) }, 'Set opening balance')));
    const mini = (l, p) => h('div', null, h('div', { class: 'small muted' }, l), h('div', { class: 'amt' }, fmt(p)));
    const rows = a.rows.map(row);
    body.replaceChildren(
      h('div', { class: 'card flat stack sm' }, h('div', { class: 'row between' }, h('b', null, 'Total across all accounts'), h('b', { class: 'amt' }, fmt(a.totalPaise))),
        h('div', { class: 'small muted' }, `As of ${fdate(a.asOf)}. This equals your Actual Cash Balance. Credit card purchases only reduce an account when the card bill is paid; UPI and Tap & Pay payments reduce the bank account that funds them.`)),
      unresolved ? h('div', { class: 'alert warn' }, h('div', null, `${unresolved} UPI / Tap & Pay payment${unresolved === 1 ? ' has' : 's have'} no funding source yet.`), h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => openReconcile(load) }, 'Reconcile now')) : null,
      rows.length ? h('div', { class: 'grid two' }, rows) : empty('🏦', 'No bank or cash accounts', 'Add a bank account in Master Settings › Payment methods.'),
      a.hasUnassigned ? h('div', { class: 'stack sm' }, h('h2', null, 'Unassigned'), row(a.unassigned),
        h('div', { class: 'small muted' }, 'Opening balance not yet allocated to an account, plus historical payments with no funding source. Allocate opening balances above and reconcile funding sources to clear this.')) : null);
  }
  function openOpening(r) {
    sheet(`Opening balance — ${r.name}`, (close) => {
      const amt = h('input', { type: 'text', inputmode: 'decimal', value: r.openingPaise ? rupeesStr(r.openingPaise) : '', placeholder: '0.00' }), msg = h('div', { class: 'alert err hidden' });
      return h('div', { class: 'stack' }, h('div', { class: 'small muted' }, 'The part of your overall opening balance that is in this account. Your overall opening balance does not change: the remainder stays in “Unassigned”.'),
        field('Opening balance (₹)', amt), msg, h('button', { class: 'btn primary block', onclick: async (e) => {
          const neg = amt.value.trim().startsWith('-'), p = amt.value.trim() ? toPaise(amt.value.replace('-', '')) : 0;
          if (p == null) { msg.textContent = 'Enter a valid amount.'; msg.classList.remove('hidden'); return; }
          e.currentTarget.disabled = true;
          try { await put(`/accounts/${r.id}/opening`, { amountPaise: neg ? -p : p }); await loadMeta(); toast('Opening balance saved', 'ok'); close(); load(); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; }
        } }, 'Save'));
    });
  }
  root.append(h('h1', null, 'Accounts'), body);
  await load();
}
