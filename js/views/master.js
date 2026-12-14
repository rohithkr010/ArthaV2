import { h, fmt0, toPaise, rupeesStr } from '../util.js';
import { get, post, put } from '../api.js';
import { state, loadMeta, PM_TYPES } from '../state.js';
import { sheet, field, options, chip, empty, toast, fail, segmented } from '../ui.js';
import { PALETTE } from '../charts.js';

const ICONS = ['🍔', '🚌', '🛍️', '🎬', '💡', '🥦', '💊', '🏦', '📦', '🏠', '🎓', '✈️', '🐶', '🎁', '💼', '📱', '⚽', '🧴', '🔧', '☕'];
let tab = 'categories';
const expanded = new Set();

export async function render(root) {
  const wanted = new URLSearchParams(location.hash.split('?')[1] || '').get('tab');   // e.g. #/master?tab=cards
  if (['categories', 'methods', 'cards'].includes(wanted)) tab = wanted;
  const body = h('div', { class: 'stack' });
  const redraw = async () => { await loadMeta(); drawTab(); };
  const drawTab = () => body.replaceChildren(tab === 'categories' ? categoriesTab(redraw) : tab === 'methods' ? methodsTab(redraw) : cardsTab(redraw));
  root.append(h('h1', null, 'Master Settings'), segmented([{ value: 'categories', label: 'Categories' }, { value: 'methods', label: 'Payment methods' }, { value: 'cards', label: 'Credit cards' }], tab, (t) => { tab = t; drawTab(); }),
    h('div', { class: 'small muted' }, 'Deactivating a record hides it from new entries but keeps every historical transaction intact.'), body);
  drawTab();
}

const dot = (c) => h('span', { style: { display: 'inline-block', width: '12px', height: '12px', borderRadius: '4px', background: c || '#94a3b8' } });
const toggleBtn = (rec, url, redraw) => h('button', { class: 'btn sm ' + (rec.active ? '' : 'primary'), onclick: async () => { try { await put(url, { active: !rec.active }); toast(rec.active ? 'Deactivated' : 'Activated'); redraw(); } catch (e) { fail(e); } } }, rec.active ? 'Deactivate' : 'Activate');

const dueSwitch = (on, set, text) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!on, onchange: (e) => set(e.target.checked) }), h('span', null, h('b', null, 'Track a due date'), h('span', { class: 'small muted', style: { display: 'block' } }, text)));

// ------------------------------------------------------------------ categories
function categoriesTab(redraw) {
  const m = state.meta;
  return h('div', { class: 'stack' }, h('div', { class: 'row between' }, h('h2', null, 'Categories & sub-categories'), h('button', { class: 'btn primary sm', onclick: () => catForm(null, redraw) }, '+ Category')),
    ...m.categories.map((c) => {
      const subs = m.subCategories.filter((s) => s.categoryId === c.id), open = expanded.has(c.id);
      return h('div', { class: 'card', style: { opacity: c.active ? 1 : .65 } },
        h('div', { class: 'row' }, h('span', { class: 'avatar', style: { background: (c.color || '#64748b') + '26' } }, c.icon || '📁'), h('div', { class: 'grow' }, h('b', null, c.name), h('div', { class: 'small muted' }, `${subs.length} sub-categories${c.active ? '' : ' · inactive'}`, c.trackDue ? h('span', { class: 'chip due', style: { marginLeft: '6px' } }, 'due date') : null)),
          h('button', { class: 'btn sm ghost', 'aria-label': 'Edit category', onclick: () => catForm(c, redraw) }, '✎'), h('button', { class: 'btn sm', onclick: () => { open ? expanded.delete(c.id) : expanded.add(c.id); redraw(); } }, open ? '▲' : '▼')),
        open ? h('div', { class: 'stack sm', style: { marginTop: '10px' } },
          ...subs.map((s) => h('div', { class: 'row', style: { padding: '6px 4px', borderTop: '1px solid var(--border)', opacity: s.active ? 1 : .6 } }, h('span', { class: 'grow' }, `${s.icon || ''} ${s.name}`.trim(), s.active ? '' : ' (inactive)', s.trackDue ? h('span', { class: 'chip due', style: { marginLeft: '6px' } }, 'due date') : null),
            h('button', { class: 'btn sm ghost', onclick: () => subForm(c, s, redraw) }, '✎'), toggleBtn(s, '/subcategories/' + s.id, redraw))),
          h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => subForm(c, null, redraw) }, '+ Sub-category'), h('span', { class: 'grow' }), toggleBtn(c, '/categories/' + c.id, redraw))) : null);
    }));
}

function catForm(c, done) {
  sheet(c ? 'Edit category' : 'New category', (close) => {
    const name = h('input', { type: 'text', maxlength: 60, value: c?.name || '' }), icon = h('input', { type: 'text', maxlength: 8, value: c?.icon || '📁' }), color = h('input', { type: 'color', value: c?.color || PALETTE[state.meta.categories.length % PALETTE.length], style: { height: '44px', padding: '2px' } });
    const msg = h('div', { class: 'alert err hidden' }); let track = !!c?.trackDue;
    return h('div', { class: 'stack' }, field('Name', name), field('Icon', icon), h('div', { class: 'row wrap' }, ICONS.map((i) => h('button', { class: 'btn sm', type: 'button', onclick: () => { icon.value = i; } }, i))), field('Colour', color), dueSwitch(c?.trackDue, (v) => { track = v; }, 'Ask for a next due date when adding expenses in this category (for EMIs, insurance, investments, bills…)'), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => { e.currentTarget.disabled = true; try { const body = { name: name.value, icon: icon.value, color: color.value, trackDue: track }; c ? await put('/categories/' + c.id, body) : await post('/categories', body); toast('Category saved', 'ok'); close(); done(); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; } } }, 'Save'));
  });
}
function subForm(cat, s, done) {
  sheet(s ? 'Edit sub-category' : `New sub-category in ${cat.name}`, (close) => {
    const name = h('input', { type: 'text', maxlength: 60, value: s?.name || '' }), icon = h('input', { type: 'text', maxlength: 8, value: s?.icon || '' }); const msg = h('div', { class: 'alert err hidden' }); let track = !!s?.trackDue;
    return h('div', { class: 'stack' }, field('Name', name), field('Icon (optional)', icon), dueSwitch(s?.trackDue, (v) => { track = v; }, cat.trackDue ? 'The category already asks for a due date, so this applies to every sub-category in it.' : 'Ask for a next due date when adding expenses in this sub-category (e.g. EMI, Insurance, Electricity)'), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => { e.currentTarget.disabled = true; try { s ? await put('/subcategories/' + s.id, { name: name.value, icon: icon.value, trackDue: track }) : await post('/subcategories', { categoryId: cat.id, name: name.value, icon: icon.value, trackDue: track }); toast('Sub-category saved', 'ok'); close(); done(); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; } } }, 'Save'));
  });
}

// ------------------------------------------------------------------ payment methods
const KIND_NOTE = { upi: 'Payment channel · paid from a funding source', tap_pay: 'Payment channel · paid from a funding source' };
function methodsTab(redraw) {
  const list = state.meta.paymentMethods, byId = (id) => list.find((p) => p.id === id);
  return h('div', { class: 'stack' }, h('div', { class: 'row between' }, h('h2', null, 'Payment methods'), h('button', { class: 'btn primary sm', onclick: () => methodForm(null, redraw) }, '+ Payment method')),
    h('div', { class: 'alert' }, 'Bank accounts and cash hold your money. UPI apps and Tap & Pay are only payment channels: each payment is funded by a bank account, debit card or credit card that you choose when you record it.'),
    h('div', { class: 'card' }, list.length ? h('div', { class: 'list' }, list.map((p) => {
      const sub = [PM_TYPES[p.type], KIND_NOTE[p.type], p.bank, p.type === 'debit_card' && p.linkedAccountId ? 'linked to ' + (byId(p.linkedAccountId)?.name || '?') : null,
        p.type === 'credit_card' ? 'managed under Credit cards' : null, p.description, p.active ? null : 'inactive'].filter(Boolean).join(' · ');
      return h('div', { class: 'item', style: { cursor: 'default', opacity: p.active ? 1 : .6 } },
        h('span', { class: 'avatar' }, { cash: '💵', upi: '📲', tap_pay: '📶', bank: '🏦', debit_card: '💳', credit_card: '💳', other: '🧾' }[p.type]),
        h('div', { class: 'grow' }, h('div', { class: 't' }, p.name), h('div', { class: 's', style: { whiteSpace: 'normal' } }, sub)),
        h('button', { class: 'btn sm ghost', 'aria-label': 'Edit ' + p.name, onclick: () => (p.type === 'credit_card' && p.cardId ? cardForm(state.meta.cards.find((c) => c.id === p.cardId), redraw) : methodForm(p, redraw)) }, '✎'),
        p.type === 'credit_card' ? null : toggleBtn(p, '/payment-methods/' + p.id, redraw));
    })) : empty('💳', 'No payment methods')));
}
/**
 * The payment method form. Used by Master Settings (all types) and by "Add account" on the Accounts page (types: ['bank', 'cash'] only, so a payment
 * channel such as UPI or Tap & Pay, a card or a debit card can never be created there as a cash-holding account).
 */
export async function methodForm(p, done, { types = null, title = null } = {}) {
  let used = 0; if (p) { try { used = (await get('/payment-methods/' + p.id + '/usage')).count; } catch { /* ignore */ } }
  sheet(title || (p ? 'Edit payment method' : 'New payment method'), (close) => {
    const name = h('input', { type: 'text', maxlength: 60, value: p?.name || '', placeholder: 'e.g. Google Pay, HDFC Savings, Google Wallet Tap & Pay' });
    const type = h('select', { disabled: !!p && used > 0 });
    // a credit card is added once, from Credit Cards > Add credit card (its billing cycle needs its own form); it is no longer a type offered for NEW payment methods
    options(type, Object.entries(PM_TYPES).filter(([value]) => (!types || types.includes(value)) && (p || value !== 'credit_card')).map(([value, label]) => ({ value, label })), { value: p?.type || (types ? types[0] : 'bank') });
    const bank = h('input', { type: 'text', maxlength: 60, value: p?.bank || '', placeholder: 'e.g. HDFC Bank (optional)' });
    const desc = h('input', { type: 'text', maxlength: 200, value: p?.description || '', placeholder: 'Optional' });
    const link = h('select'); options(link, state.meta.paymentMethods.filter((x) => x.type === 'bank' && (x.active || x.id === p?.linkedAccountId)).map((x) => ({ value: x.id, label: x.name })), { placeholder: 'Not linked', value: p?.linkedAccountId });
    const opening = h('input', { type: 'text', inputmode: 'decimal', value: p?.openingPaise ? rupeesStr(p.openingPaise) : '', placeholder: '0.00' });
    const active = h('input', { type: 'checkbox', checked: p ? p.active : true });
    const msg = h('div', { class: 'alert err hidden' });
    const fLink = field('Linked bank account', link, { hint: 'A debit card spends from this bank account (counted once, never twice).' }), fOpen = field('Opening balance (₹)', opening, { hint: 'What this account held when you started using Artha. It is independent of your other accounts and is not income.' }), fBank = field('Bank name', bank);
    const note = h('div', { class: 'alert' });
    const sync = () => {
      const t = type.value;
      fLink.classList.toggle('hidden', t !== 'debit_card'); fOpen.classList.toggle('hidden', !['bank', 'cash'].includes(t));
      note.textContent = t === 'upi' || t === 'tap_pay' ? 'This is a payment CHANNEL. It keeps no balance and no liability: when you pay with it you choose the funding source (bank account, debit card or credit card).'
        : t === 'bank' ? 'Bank accounts can be used for transfers, income and paying credit card bills.' : '';
      note.classList.toggle('hidden', !note.textContent);
    };
    type.addEventListener('change', sync); sync();
    const cardLink = !p && !types ? h('div', { class: 'small muted' }, 'To add a credit card use ', h('a', { href: '#/cards', onclick: () => { close(); setTimeout(() => cardForm(null, done), 0); } }, 'Credit Cards \u203A Add credit card'), '.') : null;
    return h('div', { class: 'stack' }, cardLink, field('Name', name), field('Type', type, { hint: p && used > 0 ? `The type is locked because ${used} record${used === 1 ? ' uses' : 's use'} this method. Edit its details, or create a new method.` : 'The type can be changed only while nothing uses this method.' }), note, fBank, fLink, fOpen, field('Description', desc),
      h('label', { class: 'check' }, active, h('span', null, h('b', null, 'Active'), h('span', { class: 'small muted', style: { display: 'block' } }, 'Inactive methods are hidden from new entries. All historical transactions keep working.'))), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        const op = ['bank', 'cash'].includes(type.value) && opening.value.trim() ? toPaise(opening.value.replace('-', '')) : 0, neg = opening.value.trim().startsWith('-');
        if (op == null) { msg.textContent = 'Enter a valid opening balance.'; msg.classList.remove('hidden'); return; }
        e.currentTarget.disabled = true;
        const body = { name: name.value, type: type.value, bank: bank.value, description: desc.value, active: active.checked, linkedAccountId: type.value === 'debit_card' ? (+link.value || null) : null, openingPaise: neg ? -op : op };
        try { p ? await put('/payment-methods/' + p.id, body) : await post('/payment-methods', body); toast('Saved', 'ok'); close(); done(); }
        catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; } } }, 'Save'));
  });
}

// ------------------------------------------------------------------ credit cards
function cardsTab(redraw) {
  const cards = state.meta.cards;
  return h('div', { class: 'stack' }, h('div', { class: 'row between' }, h('h2', null, 'Credit cards'), h('button', { class: 'btn primary sm', onclick: () => cardForm(null, redraw) }, '+ Credit card')),
    cards.length ? cards.map((c) => h('div', { class: 'card stack sm', style: { opacity: c.active ? 1 : .65 } },
      h('div', { class: 'row' }, h('span', { class: 'avatar' }, '💳'), h('div', { class: 'grow' }, h('b', null, c.name), h('div', { class: 'small muted' }, `${c.bank}${c.last4 ? ' ••' + c.last4 : ''}${c.active ? '' : ' · inactive'}`)), h('button', { class: 'btn sm ghost', onclick: () => cardForm(c, redraw) }, '✎'), toggleBtn(c, '/cards/' + c.id, redraw)),
      h('div', { class: 'row wrap small' }, chip(`Statement day ${c.statementDay}`), chip(`Due day ${c.dueDay}`), chip(c.dueMonthOffset ? 'Due next month' : 'Due same month'), c.limitPaise ? chip('Limit ' + fmt0(c.limitPaise)) : null))) : empty('💳', 'No credit cards yet', 'Add your first card to start tracking billing cycles.'));
}
export function cardForm(c, done) {
  sheet(c ? 'Edit credit card' : 'New credit card', (close) => {
    const name = h('input', { type: 'text', maxlength: 60, value: c?.name || '', placeholder: 'e.g. HDFC Millennia Credit Card' }), bank = h('input', { type: 'text', maxlength: 60, value: c?.bank || '', placeholder: 'e.g. HDFC Bank' });
    const l4 = h('input', { type: 'text', inputmode: 'numeric', maxlength: 4, value: c?.last4 || '', placeholder: 'Optional', autocomplete: 'off' });
    const sd = h('input', { type: 'number', min: 1, max: 31, value: c?.statementDay ?? '', placeholder: '1–31' }), dd = h('input', { type: 'number', min: 1, max: 31, value: c?.dueDay ?? '', placeholder: '1–31' });
    const off = h('select'); options(off, [{ value: 0, label: 'Same month as the statement' }, { value: 1, label: 'Following month' }], { value: c?.dueMonthOffset ?? 1 });
    const lim = h('input', { type: 'text', inputmode: 'decimal', value: c?.limitPaise ? rupeesStr(c.limitPaise) : '', placeholder: 'Optional (₹)' });
    const rebuild = h('input', { type: 'checkbox' }); const ex = h('div', { class: 'alert' }), msg = h('div', { class: 'alert err hidden' });
    const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const preview = () => {
      const s = +sd.value, d = +dd.value, o = +off.value; if (!(s >= 1 && s <= 31 && d >= 1 && d <= 31)) { ex.textContent = 'Enter the statement day and due day to see an example.'; return; }
      const y = 2026, mo = 11, cl = (yy, mm, dd2) => Math.min(dd2, new Date(yy, mm + 1, 0).getDate());
      const stmt = cl(y, mo, s), dueM = mo + o, dueY = y + Math.floor(dueM / 12), dm = dueM % 12, due = cl(dueY, dm, d);
      ex.textContent = (o === 0 && d <= s) ? 'For same-month payment the due day must be after the statement day.' : `Example: the cycle ending ${stmt} ${MN[mo]} ${y} is payable on ${due} ${MN[dm]} ${dueY}. (Days that don’t exist in a month use its last day.)`;
    };
    [sd, dd, off].forEach((e) => e.addEventListener('input', preview)); preview();
    return h('div', { class: 'stack' }, field('Card name', name), field('Bank name', bank), field('Last four digits', l4, { hint: 'Optional. Never enter the full card number, CVV or any banking credentials.' }),
      h('div', { class: 'form-grid' }, field('Statement generation day', sd), field('Payment due day', dd)), field('Payment due month', off), ex, field('Credit limit (₹)', lim),
      c ? h('label', { class: 'check' }, rebuild, 'Also apply these billing settings to existing unpaid statements (paid or manually corrected statements are always kept)') : null,
      c ? h('div', { class: 'small muted' }, 'Already generated statements keep their dates. New settings apply to cycles after them.') : null, msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        const lp = lim.value.trim() ? toPaise(lim.value) : null; if (lim.value.trim() && lp == null) { msg.textContent = 'Enter a valid credit limit.'; msg.classList.remove('hidden'); return; }
        e.currentTarget.disabled = true;
        const body = { name: name.value, bank: bank.value, last4: l4.value, statementDay: +sd.value, dueDay: +dd.value, dueMonthOffset: +off.value, limitPaise: lp, rebuildUnpaid: rebuild.checked };
        try { c ? await put('/cards/' + c.id, body) : await post('/cards', body); toast('Credit card saved', 'ok'); close(); done(); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; } } }, 'Save card'));
  });
}
