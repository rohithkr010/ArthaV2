// What-if planner: save named drafts of planned income and expenses against a FROZEN starting balance. Drafts are separate from the ledger: nothing here
// posts a transaction or changes any balance, budget, due or report.
import { h, fmt, fdate, fdatetime, toPaise, rupeesStr, dateInput } from '../util.js';
import { get, post, put, del } from '../api.js';
import { sheet, field, chip, empty, skeletons, confirmDialog, toast, fail } from '../ui.js';

const SOURCES = [['available', 'Current Available Balance', 'After reserving card bills due this month and anything overdue.'], ['future', 'Estimated Future Balance', 'Also after the card bills due next month (billed and estimated).']];

function newDraftForm(onCreated) {
  get('/planner/starting').then((b) => sheet('New draft', (close) => {
    let source = ''; const name = h('input', { type: 'text', maxlength: 80, placeholder: 'e.g. New laptop in January', 'aria-label': 'Draft name' }), msg = h('div', { class: 'alert err hidden', role: 'alert' });
    const amounts = { available: b.availablePaise, future: b.futurePaise };
    const create = h('button', { class: 'btn primary block', disabled: true, onclick: async (e) => {
      const btn = e.currentTarget; if (!name.value.trim()) { msg.textContent = 'Give the draft a name.'; msg.classList.remove('hidden'); return; } btn.disabled = true;
      try { const r = await post('/plans', { name: name.value, source }); toast('Draft created', 'ok'); close(); onCreated(r.id); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } btn.disabled = false; }
    } }, 'Create draft');
    const options = SOURCES.map(([key, label, hint]) => h('label', { class: 'check card flat', style: { alignItems: 'flex-start' } }, h('input', { type: 'radio', name: 'planner-source', value: key, onchange: () => { source = key; create.disabled = false; } }),
      h('span', { class: 'grow' }, h('b', null, label), h('span', { class: 'small muted', style: { display: 'block' } }, hint), h('span', { class: 'amt' + (amounts[key] < 0 ? ' neg' : ''), style: { fontWeight: 800 } }, fmt(amounts[key])))));
    return h('div', { class: 'stack' }, field('Draft name', name), h('div', { class: 'stack sm' }, h('b', null, 'Starting balance (choose one)'), ...options),
      h('div', { class: 'small muted' }, `Read ${fdatetime(b.asOf)}. Once the draft is created this starting amount is kept fixed, even when your live balances change. Each draft chooses its own.`), msg, create);
  })).catch(fail);
}

async function openDraft(id, onChanged) {
  let plan; try { plan = await get('/plans/' + id); } catch (e) { return fail(e); }
  sheet('Draft', (close, body) => {
    const holder = h('div', { class: 'stack' });
    const refresh = async () => { try { plan = await get('/plans/' + id); } catch (e) { return fail(e); } draw(); onChanged?.(); };
    const itemForm = (type, it) => sheet(`${it ? 'Edit' : 'Add'} planned ${type}`, (c2) => {
      const label = h('input', { type: 'text', maxlength: 100, value: it?.label || '', placeholder: type === 'income' ? 'e.g. Bonus' : 'e.g. Laptop', 'aria-label': 'Label' }), amount = h('input', { type: 'text', inputmode: 'decimal', value: it ? rupeesStr(it.amountPaise) : '', placeholder: '0.00', 'aria-label': 'Amount' }), date = dateInput({ value: it?.date || '', clearable: true }), msg = h('div', { class: 'alert err hidden', role: 'alert' });
      return h('div', { class: 'stack' }, field('Label', label), field('Amount (₹)', amount), field('Date (optional)', date, { hint: 'Leave blank if you are not sure; undated items still count in the totals.' }), msg,
        h('button', { class: 'btn primary block', onclick: async (e) => {
          const btn = e.currentTarget, paise = toPaise(amount.value); if (!paise || paise <= 0) { msg.textContent = 'Enter an amount greater than zero.'; msg.classList.remove('hidden'); return; } btn.disabled = true;
          try { const body2 = { type, label: label.value, amountPaise: paise, date: date.value || null }; it ? await put(`/plans/${id}/items/${it.id}`, body2) : await post(`/plans/${id}/items`, body2); c2(); await refresh(); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } btn.disabled = false; }
        } }, 'Save'));
    });
    const list = (type) => { const items = plan.items.filter((x) => x.type === type); return items.length ? h('div', { class: 'list' }, ...items.map((x) => h('div', { class: 'item', style: { cursor: 'default' } }, h('div', { class: 'grow' }, h('div', { class: 't' }, x.label), h('div', { class: 's' }, x.date ? fdate(x.date) : 'No date')),
      h('div', { class: 'amt t' }, fmt(x.amountPaise)), h('button', { class: 'btn sm ghost', 'aria-label': 'Edit ' + x.label, onclick: () => itemForm(type, x) }, '✎'),
      h('button', { class: 'btn sm ghost', 'aria-label': 'Remove ' + x.label, onclick: async () => { try { await del(`/plans/${id}/items/${x.id}`); await refresh(); } catch (e) { fail(e); } } }, '✕')))) : h('div', { class: 'small muted' }, `No planned ${type} yet.`); };
    const draw = () => {
      const t = plan.totals, row = (label, paise, strong) => h('div', { class: 'row between', style: { padding: '6px 0', borderBottom: '1px solid var(--border)' } }, h('span', { class: strong ? '' : 'muted' }, label), h('span', { class: 'amt' + (paise < 0 ? ' neg' : ''), style: { fontWeight: strong ? 800 : 500 } }, fmt(paise)));
      const nameInput = h('input', { type: 'text', value: plan.name, maxlength: 80, 'aria-label': 'Draft name', onchange: async (e) => { try { await put('/plans/' + id, { name: e.currentTarget.value }); await refresh(); } catch (er) { fail(er); } } });
      holder.replaceChildren(field('Draft name', nameInput),
        h('div', { class: 'card flat stack sm' }, h('b', null, `Starting balance · ${plan.sourceLabel}`), row('Starting amount (fixed)', t.startingPaise), h('div', { class: 'small muted' }, `Read ${fdatetime(plan.asOf)}. It does not change when your live balances do.`),
          row('+ Planned income', t.incomePaise), row('− Planned expenses', -t.expensesPaise), row('= Projected balance', t.projectedPaise, true)),
        h('div', { class: 'row between' }, h('h3', { style: { margin: 0 } }, 'Planned income'), h('button', { class: 'btn sm', onclick: () => itemForm('income') }, '+ Add income')), list('income'),
        h('div', { class: 'row between' }, h('h3', { style: { margin: 0 } }, 'Planned expenses'), h('button', { class: 'btn sm', onclick: () => itemForm('expense') }, '+ Add expense')), list('expense'),
        h('div', { class: 'alert' }, 'A draft is only a plan. It never posts a transaction or changes your balances, budgets, dues or reports.'),
        h('div', { class: 'row' }, h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog(`Delete the draft “${plan.name}”? This cannot be undone.`, { danger: true, okLabel: 'Delete' })) { try { await del('/plans/' + id); toast('Draft deleted'); close(); onChanged?.(); } catch (e) { fail(e); } } } }, 'Delete draft'), h('button', { class: 'btn grow', onclick: close }, 'Close')));
    };
    draw(); return holder;
  }, { wide: true });
}

export async function render(root) {
  const body = h('div', { class: 'stack' });
  const load = async () => {
    body.replaceChildren(skeletons(3));
    try {
      const plans = await get('/plans');
      body.replaceChildren(...(plans.length ? plans.map((p) => h('button', { class: 'card stack sm', style: { textAlign: 'left', cursor: 'pointer', width: '100%' }, onclick: () => openDraft(p.id, load) },
        h('div', { class: 'row between' }, h('b', null, p.name), chip(p.sourceLabel, p.source === 'future' ? 'billed' : 'confirmed')),
        h('div', { class: 'row between small' }, h('span', { class: 'muted' }, `Starting ${fmt(p.totals.startingPaise)} · ${p.itemCount} item${p.itemCount === 1 ? '' : 's'}`), h('b', { class: 'amt' + (p.totals.projectedPaise < 0 ? ' neg' : '') }, 'Projected ' + fmt(p.totals.projectedPaise))),
        h('div', { class: 'small muted' }, `Started from ${fdatetime(p.asOf)}`)))
        : [empty('🧮', 'No drafts yet', 'Try out planned income and expenses before you commit to them. Drafts never change your real balances.')]));
    } catch (e) { fail(e); }
  };
  root.append(h('div', { class: 'row between' }, h('h1', null, 'Planner'), h('button', { class: 'btn primary', onclick: () => newDraftForm(async (id) => { await load(); openDraft(id, load); }) }, '+ New draft')), body,
    h('div', { class: 'small muted' }, 'What-if drafts are kept apart from your ledger: they never post transactions or change balances, budgets, dues or reports.'));
  await load();
}
