// Notes: free-form notes, independent of every financial calculation. Pin a note to show it on the dashboard.
import { h, fdatetime, debounce } from '../util.js';
import { get, post, put, del, qs } from '../api.js';
import { sheet, field, empty, skeletons, confirmDialog, toast, fail, chip } from '../ui.js';

export function openNoteView(note, { onChanged } = {}) {
  sheet(note.title, (close) => h('div', { class: 'stack' },
    h('div', { class: 'small muted' }, `Created ${fdatetime(note.createdAt)}${note.updatedAt !== note.createdAt ? ' \u00B7 Modified ' + fdatetime(note.updatedAt) : ''}`),
    h('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, note.content || '(empty note)'),
    h('div', { class: 'row' }, h('button', { class: 'btn grow', onclick: () => { close(); openNoteForm({ note, onSaved: onChanged }); } }, '\u270E Edit'),
      h('button', { class: 'btn grow', onclick: async () => { try { await put(`/notes/${note.id}/pin`, { pinned: !note.pinned }); toast(note.pinned ? 'Unpinned' : 'Pinned to the dashboard', 'ok'); close(); onChanged?.(); } catch (e) { fail(e); } } }, note.pinned ? 'Unpin' : '\uD83D\uDCCC Pin'))));
}

export function openNoteForm({ note, onSaved } = {}) {
  sheet(note ? 'Edit note' : 'New note', (close) => {
    const title = h('input', { type: 'text', maxlength: 120, value: note?.title || '', placeholder: 'Title' }), content = h('textarea', { rows: 8, maxlength: 20000, placeholder: 'Write your note\u2026' }, note?.content || '');
    const pinned = h('input', { type: 'checkbox', checked: !!note?.pinned }), msg = h('div', { class: 'alert err hidden', role: 'alert' });
    return h('div', { class: 'stack' }, field('Title', title), field('Note', content), h('label', { class: 'check' }, pinned, 'Pin to the dashboard'), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        e.currentTarget.disabled = true;
        try { const body = { title: title.value, content: content.value, pinned: pinned.checked }; note ? await put('/notes/' + note.id, body) : await post('/notes', body); toast('Note saved', 'ok'); close(); onSaved?.(); }
        catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; }
      } }, 'Save note'));
  });
}

export async function render(root) {
  let q = '';
  const list = h('div', { class: 'stack' });
  const load = async () => {
    list.replaceChildren(skeletons(3));
    try {
      const rows = await get('/notes' + qs({ q }));
      list.replaceChildren(...(rows.length ? rows.map((n) => h('div', { class: 'card stack sm' },
        h('div', { class: 'row between' }, h('b', null, n.title), n.pinned ? chip('\uD83D\uDCCC Pinned', 'billed') : null),
        h('div', { class: 'small', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '5.5em', overflow: 'hidden' } }, n.content),
        h('div', { class: 'small muted' }, 'Modified ' + fdatetime(n.updatedAt)),
        h('div', { class: 'row wrap' }, h('button', { class: 'btn sm', onclick: () => openNoteView(n, { onChanged: load }) }, 'Open'), h('button', { class: 'btn sm', onclick: () => openNoteForm({ note: n, onSaved: load }) }, '\u270E Edit'),
          h('button', { class: 'btn sm', onclick: async () => { try { await put(`/notes/${n.id}/pin`, { pinned: !n.pinned }); load(); } catch (e) { fail(e); } } }, n.pinned ? 'Unpin' : '\uD83D\uDCCC Pin'),
          h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDialog(`Delete \u201C${n.title}\u201D? This cannot be undone.`, { danger: true, okLabel: 'Delete' })) { try { await del('/notes/' + n.id); toast('Note deleted'); load(); } catch (e) { fail(e); } } } }, 'Delete'))))
        : [empty('\uD83D\uDCDD', q ? 'No notes match your search' : 'No notes yet', q ? null : 'Create a note and pin it to keep it on your dashboard.')]));
    } catch (e) { fail(e); }
  };
  const search = h('input', { type: 'search', placeholder: 'Search notes\u2026', 'aria-label': 'Search notes' }); search.addEventListener('input', debounce(() => { q = search.value.trim(); load(); }, 250));
  root.append(h('div', { class: 'row between' }, h('h1', null, 'Notes'), h('button', { class: 'btn primary', onclick: () => openNoteForm({ onSaved: load }) }, '+ New note')), search,
    list, h('div', { class: 'small muted' }, 'Notes are separate from your finances and never affect balances. They are included in backups.'));
  await load();
}