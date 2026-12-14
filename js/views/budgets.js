import { h, fmt, fmt0, toPaise, rupeesStr, addMonths, monthName } from '../util.js';
import { get, put, del, post, qs } from '../api.js';
import { state, cats, subsOf } from '../state.js';
import { sheet, field, options, chip, empty, skeletons, confirmDialog, toast, fail } from '../ui.js';
import { progress } from '../charts.js';
import { monthPicker } from './dashboard.js';

export async function render(root) {
  const body = h('div', { class: 'stack lg' });
  const load = async () => {
    body.replaceChildren(skeletons(3));
    try { draw(await get('/budgets' + qs({ month: state.month }))); } catch (e) { fail(e); }
  };
  function line(l) {
    const title = (l.parentName ? l.parentName + ' › ' : '') + l.name;
    return h('div', { class: 'stack sm', style: { padding: '10px 0', borderBottom: '1px solid var(--border)' } },
      h('div', { class: 'row between' }, h('b', null, title), h('div', { class: 'row' }, l.level === 'over' ? chip('Exceeded', 'over') : l.level === 'warn' ? chip('Warning', 'warn') : chip('On track', 'ok'),
        h('button', { class: 'btn sm ghost', 'aria-label': 'Edit budget', onclick: () => budgetForm(l, load) }, '✎'), h('button', { class: 'btn sm ghost', 'aria-label': 'Delete budget', onclick: async () => { if (await confirmDialog(`Remove the budget for ${title}?`, { danger: true, okLabel: 'Remove' })) { try { await del('/budgets/' + l.id); toast('Budget removed'); load(); } catch (e) { fail(e); } } } }, '🗑'))),
      progress(l.actualPaise, l.budgetPaise, state.meta.settings.warnPercent),
      h('div', { class: 'row between small' }, h('span', { class: 'amt' }, `${fmt(l.actualPaise)} of ${fmt(l.budgetPaise)} · ${l.percentUsed}%`),
        l.exceededPaise > 0 ? h('b', { class: 'neg amt' }, `Exceeded by ${fmt(l.exceededPaise)}`) : h('span', { class: 'amt muted' }, `${fmt(l.remainingPaise)} remaining`)));
  }
  function draw(r) {
    const by = (s) => r.lines.filter((l) => l.scope === s);
    const overall = by('overall')[0];
    body.replaceChildren(
      h('div', { class: 'card' }, h('h2', null, 'Overall monthly budget'), overall ? line(overall) : empty('🎯', 'No overall budget for ' + monthName(r.month), 'Set a total you want to stay within this month.', h('button', { class: 'btn primary', onclick: () => budgetForm({ scope: 'overall' }, load) }, 'Set overall budget'))),
      h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', null, 'Category budgets'), h('button', { class: 'btn sm', onclick: () => budgetForm({ scope: 'category' }, load) }, '+ Add')), by('category').length ? by('category').map(line) : h('div', { class: 'muted small' }, 'No category budgets.')),
      h('div', { class: 'card' }, h('div', { class: 'row between' }, h('h2', null, 'Sub-category budgets'), h('button', { class: 'btn sm', onclick: () => budgetForm({ scope: 'subcategory' }, load) }, '+ Add')), by('subcategory').length ? by('subcategory').map(line) : h('div', { class: 'muted small' }, 'No sub-category budgets.')),
      h('div', { class: 'alert' }, 'Spending is measured by transaction date for every payment method (cash, UPI, cards). Refunds reduce spending. Credit card bill payments are never counted as spending, and a sub-category’s spending is part of — not added to — its category total.'));
  }
  const prev = h('button', { class: 'btn', onclick: async (e) => { const from = addMonths(state.month, -1); try { const r = await post('/budgets/copy', { fromMonth: from, toMonth: state.month }); toast(r.copied ? `Copied ${r.copied} budget(s) from ${monthName(from)}` : 'Nothing new to copy', r.copied ? 'ok' : ''); load(); } catch (er) { fail(er); } } }, '⎘ Copy from previous month');
  root.append(h('div', { class: 'row between wrap' }, h('h1', null, 'Budgets'), monthPicker(load)), h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', onclick: () => budgetForm({}, load) }, '+ New budget'), prev,
    h('button', { class: 'btn', onclick: () => import('./budgetsplit.js').then((m) => m.openBudgetSplit(state.month, load)).catch(fail) }, '➗ Monthly budget split')), body);
  await load();
}

function budgetForm(l, onSaved) {
  const editing = !!l.id;
  sheet(editing ? 'Edit budget' : 'New budget', (close) => {
    let scope = l.scope || 'category';
    const month = state.month;
    const sc = h('select', { disabled: editing }), cat = h('select', { disabled: editing }), sub = h('select', { disabled: editing });
    options(sc, [{ value: 'overall', label: 'Overall (whole month)' }, { value: 'category', label: 'Category' }, { value: 'subcategory', label: 'Sub-category' }], { value: scope });
    options(cat, cats(true, l.categoryId).map((c) => ({ value: c.id, label: c.name })), { placeholder: 'Select category', value: l.categoryId });
    const subs = () => { const allSubs = state.meta.subCategories.filter((s) => s.active || s.id === l.subCategoryId); options(sub, allSubs.map((s) => ({ value: s.id, label: `${state.meta.categories.find((c) => c.id === s.categoryId)?.name} › ${s.name}` })), { placeholder: 'Select sub-category', value: l.subCategoryId }); };
    subs();
    const amount = h('input', { type: 'text', inputmode: 'decimal', class: 'amount-input', value: l.budgetPaise ? rupeesStr(l.budgetPaise) : '', placeholder: '0.00' });
    const catF = field('Category', cat), subF = field('Sub-category', sub);
    const vis = () => { scope = sc.value; catF.classList.toggle('hidden', scope !== 'category'); subF.classList.toggle('hidden', scope !== 'subcategory'); };
    sc.addEventListener('change', vis); vis();
    const msg = h('div', { class: 'alert err hidden' });
    return h('div', { class: 'stack' }, h('div', { class: 'muted small' }, 'For ' + monthName(month)), field('Budget type', sc), catF, subF, field('Budget amount (₹)', amount), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        const paise = toPaise(amount.value); if (paise == null) { msg.textContent = 'Enter a valid amount.'; msg.classList.remove('hidden'); return; }
        e.currentTarget.disabled = true;
        try { await put('/budgets', { month, scope, categoryId: scope === 'category' ? +cat.value || null : null, subCategoryId: scope === 'subcategory' ? +sub.value || null : null, amountPaise: paise }); toast('Budget saved', 'ok'); close(); onSaved?.(); }
        catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; } } }, 'Save budget'));
  });
}
