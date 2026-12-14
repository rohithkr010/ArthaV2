import { h, fmt, fdate, weekday, debounce, monthStart, monthEnd, cap, dateInput } from '../util.js';
import { openReconcile } from './accounts.js';
import { openAuditLog } from './audit.js';
import { get, qs } from '../api.js';
import { state, cats, subsOf, pms, onMetaWhileMounted } from '../state.js';
import { options, skeletons, empty, fail } from '../ui.js';
import { openTxnForm, openTxnDetail } from '../forms.js';
import { txnRow } from './dashboard.js';

const saved = JSON.parse(sessionStorage.getItem('artha.txfilter') || '{}');

export async function render(root) {
  const f = { q: '', type: '', categoryId: '', subCategoryId: '', paymentMethodId: '', from: '', to: '', sort: 'date', dir: 'desc', page: 1, ...saved };
  const list = h('div', { class: 'card' }), totals = h('div', { class: 'row wrap small' });
  const q = h('input', { type: 'search', placeholder: 'Search description, category, amount…', value: f.q, 'aria-label': 'Search transactions' });
  const type = h('select', { 'aria-label': 'Type' }), cat = h('select', { 'aria-label': 'Category' }), sub = h('select', { 'aria-label': 'Sub-category' }), pm = h('select', { 'aria-label': 'Payment method' });
  const from = dateInput({ value: f.from, 'aria-label': 'From date' }), to = dateInput({ value: f.to, 'aria-label': 'To date' });
  const sort = h('select', { 'aria-label': 'Sort' });
  options(type, [{ value: 'expense', label: 'Expenses' }, { value: 'income', label: 'Income' }, { value: 'refund', label: 'Refunds' }, { value: 'transfer', label: 'Transfers' }], { placeholder: 'All types', value: f.type });
  options(cat, cats(false).map((c) => ({ value: c.id, label: c.name })), { placeholder: 'All categories', value: f.categoryId });
  const fillSub = () => options(sub, f.categoryId ? subsOf(f.categoryId, false).map((s) => ({ value: s.id, label: s.name })) : [], { placeholder: 'All sub-categories', value: f.subCategoryId });
  fillSub();
  options(pm, pms({ activeOnly: false }).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'All methods', value: f.paymentMethodId });
  onMetaWhileMounted(pm, () => options(pm, pms({ activeOnly: false }).map((p) => ({ value: p.id, label: p.name })), { placeholder: 'All methods', value: pm.value }));
  options(sort, [{ value: 'date:desc', label: 'Newest first' }, { value: 'date:asc', label: 'Oldest first' }, { value: 'amount:desc', label: 'Amount: high to low' }, { value: 'amount:asc', label: 'Amount: low to high' }, { value: 'category:asc', label: 'Category A–Z' }], { value: `${f.sort}:${f.dir}` });

  let items = [];
  async function load(append = false) {
    sessionStorage.setItem('artha.txfilter', JSON.stringify({ ...f, page: 1 }));
    if (!append) { f.page = 1; list.replaceChildren(skeletons(4)); }
    try {
      const r = await get('/transactions' + qs({ ...f, pageSize: 40 }));
      items = append ? items.concat(r.items) : r.items;
      totals.replaceChildren(h('span', { class: 'chip' }, `${r.total} found`), h('span', { class: 'chip ok' }, 'Income ' + fmt(r.totals.income)), h('span', { class: 'chip over' }, 'Expenses ' + fmt(r.totals.expense)), h('span', { class: 'chip billed' }, 'Refunds ' + fmt(r.totals.refund)));
      draw(r.total);
    } catch (e) { fail(e); }
  }
  function draw(total) {
    if (!items.length) { list.replaceChildren(empty('🧾', 'No transactions match', 'Try clearing filters, or tap + to add one.', h('button', { class: 'btn', onclick: clearFilters }, 'Clear filters'))); return; }
    const out = []; let day = '';
    for (const t of items) {
      if (t.date !== day) { day = t.date; out.push(h('div', { class: 'dayhead' }, h('span', null, `${weekday(day)}, ${fdate(day)}`))); }
      out.push(txnRow(t, () => openTxnDetail(t.id, () => load())));
    }
    if (items.length < total) out.push(h('button', { class: 'btn block', style: { marginTop: '10px' }, onclick: () => { f.page++; load(true); } }, `Load more (${total - items.length} remaining)`));
    list.replaceChildren(h('div', { class: 'list' }, out));
  }
  function clearFilters() { Object.assign(f, { q: '', type: '', categoryId: '', subCategoryId: '', paymentMethodId: '', from: '', to: '' }); q.value = ''; type.value = cat.value = pm.value = from.value = to.value = ''; fillSub(); load(); }

  q.addEventListener('input', debounce(() => { f.q = q.value; load(); }, 250));
  type.addEventListener('change', () => { f.type = type.value; load(); });
  cat.addEventListener('change', () => { f.categoryId = cat.value; f.subCategoryId = ''; fillSub(); load(); });
  sub.addEventListener('change', () => { f.subCategoryId = sub.value; load(); });
  pm.addEventListener('change', () => { f.paymentMethodId = pm.value; load(); });
  from.addEventListener('change', () => { f.from = from.value; load(); }); to.addEventListener('change', () => { f.to = to.value; load(); });
  sort.addEventListener('change', () => { [f.sort, f.dir] = sort.value.split(':'); load(); });

  const recon = h('div');
  const checkRecon = () => get('/funding/unresolved').then((rows) => recon.replaceChildren(rows.length ? h('div', { class: 'alert warn' }, h('div', null, `\u26A0 ${rows.length} UPI / Tap & Pay payment${rows.length === 1 ? '' : 's'} recorded before funding sources existed ${rows.length === 1 ? 'has' : 'have'} no funding source.`), h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => openReconcile(checkRecon) }, 'Reconcile')) : '')).catch(() => {});
  checkRecon();
  root.append(h('div', { class: 'row between' }, h('h1', null, 'Transactions'), h('div', { class: 'row wrap' }, h('button', { class: 'btn ghost', onclick: openAuditLog }, '\uD83D\uDD52 History'), h('button', { class: 'btn', onclick: () => openTxnForm({ type: 'transfer', onSaved: () => load() }) }, '⇄ Transfer'), h('button', { class: 'btn primary', onclick: () => openTxnForm({ onSaved: () => load() }) }, '+ Income / Expense'))),
    recon, h('div', { class: 'card stack sm' }, q, h('div', { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))' } }, type, cat, sub, pm, from, to, sort), h('div', { class: 'row' }, totals, h('span', { class: 'grow' }), h('button', { class: 'btn sm ghost', onclick: clearFilters }, 'Clear'))), list);
  await load();
}
