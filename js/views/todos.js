import { h, fdate, addDays, weekday, cap, dateInput, ftime } from '../util.js';
import { get, post, put, del, qs } from '../api.js';
import { state } from '../state.js';
import { sheet, field, chip, empty, skeletons, confirmDialog, toast, fail, options } from '../ui.js';

const PRI = ['', 'High', 'Medium', 'Low'];

export function openTodoForm({ todo, date, onSaved } = {}) {
  sheet(todo ? 'Edit task' : 'Add task', (close) => {
    const title = h('input', { type: 'text', maxlength: 200, value: todo?.title || '', placeholder: 'What needs doing?' }), desc = h('textarea', { maxlength: 1000, placeholder: 'Optional details' }, todo?.description || '');
    const d = dateInput({ value: todo?.date || date || state.today }), pr = h('select'); options(pr, [{ value: 1, label: 'High' }, { value: 2, label: 'Medium' }, { value: 3, label: 'Low' }], { value: todo?.priority || 2 });
    const msg = h('div', { class: 'alert err hidden' });
    const tm = h('input', { type: 'time', value: todo?.time || '' });
    return h('div', { class: 'stack' }, field('Task', title), h('div', { class: 'form-grid' }, field('Date', d), field('Time (optional)', tm, { hint: 'Set a time to get a reminder on the dashboard.' })), field('Priority', pr), field('Description', desc), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        if (!title.value.trim()) { msg.textContent = 'Please enter a task.'; msg.classList.remove('hidden'); return; } e.currentTarget.disabled = true;
        const body = { title: title.value.trim(), description: desc.value.trim(), date: d.value, time: tm.value || '', priority: +pr.value };
        try { todo ? await put('/todos/' + todo.id, body) : await post('/todos', body); toast('Task saved', 'ok'); close(); onSaved?.(); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; } } }, 'Save task'));
  });
}

export async function render(root) {
  let date = state.today, tab = 'pending';
  const list = h('div', { class: 'card' }), head = h('div', { class: 'stack sm' });
  const load = async () => {
    list.replaceChildren(skeletons(3));
    try {
      const rows = await get('/todos' + qs({ from: date, to: date }));
      const pending = rows.filter((t) => !t.done), done = rows.filter((t) => t.done);
      const show = tab === 'pending' ? pending : done;
      list.replaceChildren(
        h('div', { class: 'todo-tabs' }, ...['pending', 'completed'].map((k) => h('button', { class: 'btn ' + (tab === k ? 'primary' : ''), onclick: () => { tab = k; load(); } }, cap(k), h('span', { class: 'cnt' + ((k === 'pending' ? pending.length : done.length) ? '' : ' zero') }, String(k === 'pending' ? pending.length : done.length))))),
        show.length ? h('div', { class: 'list' }, show.map(item)) : empty(tab === 'pending' ? '🎉' : '📋', tab === 'pending' ? 'All clear for this day' : 'Nothing completed yet', tab === 'pending' ? 'Add a task to plan your day.' : null));
    } catch (e) { fail(e); }
  };
  const item = (t) => h('div', { class: 'item', style: { cursor: 'default' } },
    h('input', { type: 'checkbox', style: { width: '22px', height: '22px' }, checked: t.done, 'aria-label': t.done ? 'Mark as pending' : 'Mark as done', onchange: async (e) => { try { await put('/todos/' + t.id, { done: e.target.checked }); load(); } catch (er) { fail(er); } } }),
    h('div', { class: 'grow' }, h('div', { class: 't', style: { textDecoration: t.done ? 'line-through' : 'none', opacity: t.done ? .6 : 1, whiteSpace: 'normal' } }, t.title), t.time ? h('div', { class: 's' }, '⏰ ' + ftime(t.time)) : null, t.description ? h('div', { class: 's', style: { whiteSpace: 'normal' } }, t.description) : null),
    chip(PRI[t.priority], t.priority === 1 ? 'overdue' : t.priority === 2 ? 'due' : ''),
    h('button', { class: 'btn sm ghost', 'aria-label': 'Edit task', onclick: () => openTodoForm({ todo: t, onSaved: load }) }, '✎'),
    h('button', { class: 'btn sm ghost', 'aria-label': 'Delete task', onclick: async () => { if (await confirmDialog(`Delete “${t.title}”?`, { danger: true, okLabel: 'Delete' })) { try { await del('/todos/' + t.id); toast('Task deleted'); load(); } catch (e) { fail(e); } } } }, '🗑'));
  const di = dateInput({ value: date, 'aria-label': 'Date', style: { maxWidth: '170px' } });
  const label = h('div', { class: 'muted small' });
  const go = (d) => { date = d; di.value = d; label.textContent = `${weekday(d)} · ${d === state.today ? 'Today' : d === addDays(state.today, 1) ? 'Tomorrow' : d === addDays(state.today, -1) ? 'Yesterday' : d < state.today ? 'Past' : 'Upcoming'}`; load(); };
  di.addEventListener('change', () => di.value && go(di.value));
  root.append(h('div', { class: 'row between' }, h('h1', null, 'To-Do List'), h('button', { class: 'btn primary', onclick: () => openTodoForm({ date, onSaved: load }) }, '+ Add task')),
    h('div', { class: 'card row wrap' }, h('button', { class: 'btn sm', 'aria-label': 'Previous day', onclick: () => go(addDays(date, -1)) }, '‹ Previous'), di, h('button', { class: 'btn sm', onclick: () => go(state.today) }, 'Today'), h('button', { class: 'btn sm', 'aria-label': 'Next day', onclick: () => go(addDays(date, 1)) }, 'Next ›'), label),
    list, h('div', { class: 'small muted' }, 'To-do tasks are separate from your finances and never affect balances.'));
  go(date);
}
