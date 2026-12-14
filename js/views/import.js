// Import transactions from Excel (.xlsx) or CSV: choose file -> map columns -> preview & fix -> confirm -> result summary.
import { h, fmt, fdate } from '../util.js';
import { toast, fail, chip, empty, field, options } from '../ui.js';
import { state, loadMeta } from '../state.js';
import { ctx } from '../local/app.js';
import { parseCsv, readXlsx } from '../import/readers.js';
import { FIELDS, autoMap, previewImport, commitImport, templateCsv, templateXlsx, referenceCsv, MAX_ROWS } from '../import/importer.js';
import { exportForImport, exportXlsx, exportCsv, notesCsv } from '../import/schema.js';
import { saveBlob } from '../api.js';

const STATUS = { ready: ['Ready', 'ok'], duplicate: ['Duplicate', 'due'], error: ['Error', 'overdue'], unmatched: ['Needs matching', 'due'], skipped: ['Skipped', ''] };

export async function render(root) {
  const body = h('div', { class: 'stack lg' });
  let rows = [], headers = [], mapping = {}, resolutions = {}, includeDup = false, fileName = '', preview = null;

  function stepChoose() {
    body.replaceChildren(
      h('div', { class: 'card stack' }, h('h2', null, '1. Choose a file'),
        h('div', { class: 'small muted' }, `Excel (.xlsx) or CSV, up to ${MAX_ROWS} rows. Names of categories, payment methods and funding sources must already exist in Master Settings: Artha never creates them silently.`),
        h('div', { class: 'row wrap' }, h('button', { class: 'btn', onclick: async () => saveBlob(await templateXlsx(ctx.store.data), 'artha-import-template.xlsx') }, '⬇ Excel template (with dropdowns)'),
          h('button', { class: 'btn', onclick: () => saveBlob(new Blob([templateCsv()], { type: 'text/csv' }), 'artha-import-template.csv') }, '⬇ CSV template'),
          h('button', { class: 'btn', onclick: () => saveBlob(new Blob([referenceCsv(ctx.store.data)], { type: 'text/csv' }), 'artha-import-reference-values.csv') }, '⬇ CSV reference values')),
        h('div', { class: 'small muted' }, 'The Excel template has dropdowns filled from your Master Settings (the Sub-category list follows the Category). A CSV cannot hold dropdowns, so its accepted values are in the separate reference file.'),
        h('button', { class: 'btn primary', onclick: pick }, '📂 Choose file…')),
      exportCard(),
      h('div', { class: 'card stack sm' }, h('b', null, 'What can be imported'), h('div', { class: 'small muted' }, 'Income, expense and transfer rows. Credit card expenses are placed in the correct billing cycle automatically. Rows that look like transactions you already have are flagged as duplicates and skipped, so importing the same file twice is safe. Refunds are linked to an expense, so record them in the app.')));
  }
  // Export your own transactions in exactly the import format (same sheet, headings and column order), to edit and import again. Nothing is imported or changed.
  function exportCard() {
    const from = h('input', { type: 'date', 'aria-label': 'From date' }), to = h('input', { type: 'date', 'aria-label': 'To date' }), out = h('div', { class: 'stack sm' });
    const run = async (kind) => {
      const ex = exportForImport(ctx.store.data, { from: from.value, to: to.value });
      if (!ex.rows.length) return toast('There are no income, expense or transfer transactions in that range.', 'err');
      if (kind === 'xlsx') saveBlob(await exportXlsx(ctx.store.data, ex), 'artha-transactions-for-import.xlsx');
      else { saveBlob(new Blob([exportCsv(ex)], { type: 'text/csv' }), 'artha-transactions-for-import.csv'); if (ex.notes.length) setTimeout(() => saveBlob(new Blob([notesCsv(ex)], { type: 'text/csv' }), 'artha-transactions-for-import-notes.csv'), 400); }
      const flagged = new Set(ex.notes.map((n) => n.ref)).size;
      out.replaceChildren(h('div', { class: 'alert' }, `${ex.rows.length} transaction${ex.rows.length === 1 ? '' : 's'} exported. Nothing was imported or changed.`),
        ex.notes.length ? h('div', { class: 'alert warn' }, h('b', null, `${flagged} item${flagged === 1 ? '' : 's'} cannot round-trip completely`), h('ul', { style: { margin: '6px 0 0', paddingLeft: '18px' } }, ...ex.notes.slice(0, 8).map((n) => h('li', { class: 'small' }, `${n.ref}: ${n.issue}`)), ex.notes.length > 8 ? h('li', { class: 'small' }, `…and ${ex.notes.length - 8} more (listed in the ${kind === 'xlsx' ? '“Round-trip notes” sheet' : 'notes file'}).`) : null)) : null,
        h('div', { class: 'small muted' }, 'Importing this file straight back will flag every row as a duplicate of the transaction it came from. That is expected: edit or add rows, then import.'));
    };
    return h('div', { class: 'card stack' }, h('h2', null, 'Export for import'),
      h('div', { class: 'small muted' }, 'Download your transactions in the same format as the template, ready to edit and import again. This is separate from reports and backups.'),
      h('div', { class: 'form-grid' }, field('From (optional)', from), field('To (optional)', to)),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn', onclick: () => run('xlsx') }, '⬇ Excel (.xlsx)'), h('button', { class: 'btn', onclick: () => run('csv') }, '⬇ CSV')), out);
  }
  function pick() {
    const input = h('input', { type: 'file', accept: '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', style: { display: 'none' } });
    input.addEventListener('change', async () => {
      const f = input.files[0]; input.remove(); if (!f) return;
      try {
        fileName = f.name; const all = /\.xlsx$/i.test(f.name) ? (await readXlsx(await f.arrayBuffer())).rows : parseCsv(await f.text());
        if (all.length < 2) throw new Error('The file needs a header row and at least one transaction row.');
        headers = all[0]; rows = all.slice(1); mapping = autoMap(headers); resolutions = {}; includeDup = false; stepMap();
      } catch (e) { toast(e.message || 'Could not read that file', 'err'); }
    });
    document.body.append(input); input.click();
  }
  function stepMap() {
    const selects = FIELDS.map((f) => { const s = h('select', { 'aria-label': f.label }); options(s, headers.map((hd, i) => ({ value: i, label: hd || `Column ${i + 1}` })), { placeholder: f.required ? '— choose column —' : '— not in file —', value: mapping[f.key] >= 0 ? mapping[f.key] : '' }); s.addEventListener('change', () => { mapping[f.key] = s.value === '' ? -1 : +s.value; }); return [f, s]; });
    body.replaceChildren(h('div', { class: 'card stack' }, h('h2', null, '2. Match the columns'), h('div', { class: 'small muted' }, `${fileName} · ${rows.length} data row${rows.length === 1 ? '' : 's'}`),
      h('div', { class: 'form-grid' }, selects.map(([f, s]) => field(f.label + (f.required ? ' *' : ''), s))),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: stepChoose }, 'Back'), h('button', { class: 'btn primary grow', onclick: () => {
        const missing = FIELDS.filter((f) => f.required && !(mapping[f.key] >= 0)); if (missing.length) return toast('Choose a column for: ' + missing.map((m) => m.label).join(', '), 'err');
        runPreview();
      } }, 'Preview import'))));
  }
  function runPreview() {
    try { preview = previewImport(rows, mapping, ctx.store.data, { resolutions, includeDuplicates: includeDup }); } catch (e) { return toast(e.message, 'err'); }
    stepPreview();
  }
  function stepPreview() {
    const s = preview.summary;
    const masterOptions = (u) => {
      const sel = h('select', { 'aria-label': 'Match ' + u.value }); const m = state.meta;
      const opts = u.kind === 'category' ? m.categories.map((c) => ({ value: c.id, label: c.name }))
        : u.kind === 'subCategory' ? m.subCategories.filter((x) => x.categoryId === Number(u.context.split('|')[0])).map((x) => ({ value: x.id, label: x.name }))
          : m.paymentMethods.map((p) => ({ value: p.id, label: p.name }));
      options(sel, [...opts, { value: 'skip', label: '— skip these rows —' }], { placeholder: 'Choose…', value: resolutions[u.key] ?? '' });
      sel.addEventListener('change', () => { if (sel.value) resolutions[u.key] = sel.value; else delete resolutions[u.key]; }); return sel;
    };
    const kindLabel = { category: 'Category', subCategory: 'Sub-category', method: 'Payment channel / account', funding: 'Funding source / account' };
    body.replaceChildren(
      h('div', { class: 'card stack' }, h('h2', null, '3. Check the preview'), h('div', { class: 'row wrap' }, chip(`${s.ready} ready`, 'ok'), s.duplicate ? chip(`${s.duplicate} duplicate`, 'due') : null, s.error ? chip(`${s.error} with errors`, 'overdue') : null, s.unmatched ? chip(`${s.unmatched} need matching`, 'due') : null, s.skipped ? chip(`${s.skipped} skipped`) : null),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: includeDup, onchange: (e) => { includeDup = e.target.checked; runPreview(); } }), 'Also import rows flagged as duplicates')),
      preview.unmatched.length ? h('div', { class: 'card stack' }, h('h2', null, 'Names that do not exist yet'), h('div', { class: 'small muted' }, 'Match each name to an existing master record or skip its rows. To add a new category or payment method, do it in Master Settings first, then re-open this preview.'),
        ...preview.unmatched.map((u) => h('div', { class: 'row between wrap' }, h('div', null, h('b', null, `“${u.value}”`), h('div', { class: 'small muted' }, `${kindLabel[u.kind]} · ${u.count} row${u.count === 1 ? '' : 's'}`)), masterOptions(u))),
        h('button', { class: 'btn', onclick: runPreview }, 'Apply matches')) : null,
      h('div', { class: 'card' }, h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'table', style: { width: '100%', minWidth: '560px' } }, h('thead', null, h('tr', null, ['Line', 'Date', 'Type', 'Amount', 'Description', 'Status'].map((x, i) => h('th', { class: i === 3 ? 'n' : '' }, x)))),
        h('tbody', null, preview.items.slice(0, 300).map((it) => { const [label, kind] = STATUS[it.status];
          return h('tr', null, h('td', null, String(it.line)), h('td', null, it.tx?.date ? fdate(it.tx.date) : it.row[mapping.date] || ''), h('td', null, it.tx?.type || it.row[mapping.type] || ''), h('td', { class: 'n' }, it.tx ? fmt(it.tx.amountPaise) : it.row[mapping.amount] || ''), h('td', null, it.tx?.description || it.row[mapping.description] || ''),
            h('td', null, chip(label, kind), it.messages.length ? h('div', { class: 'small muted', style: { whiteSpace: 'normal', marginTop: '2px' } }, it.messages.join(' ')) : null)); })))),
        preview.items.length > 300 ? h('div', { class: 'small muted', style: { padding: '8px' } }, `Showing the first 300 of ${preview.items.length} rows. All rows are validated and imported.`) : null),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: stepMap }, 'Back'),
        h('button', { class: 'btn primary grow', disabled: !s.ready, onclick: confirmImport }, s.ready ? `Import ${s.ready} transaction${s.ready === 1 ? '' : 's'}` : 'Nothing to import')),
      h('div', { class: 'small muted' }, 'The import is all-or-nothing: if anything fails, nothing is added.'));
  }
  async function confirmImport(e) {
    e.currentTarget.disabled = true;
    try {
      const res = await ctx.store.mutate((d) => commitImport(ctx.store, d, preview.items)); await loadMeta();
      const s = preview.summary;
      body.replaceChildren(h('div', { class: 'card stack' }, h('h2', null, '✅ Import finished'),
        h('div', null, `${res.imported} transaction${res.imported === 1 ? '' : 's'} imported.`), res.duplicates ? h('div', null, `${res.duplicates} already existed and were not added again.`) : null,
        s.duplicate && !includeDup ? h('div', { class: 'small muted' }, `${s.duplicate} duplicate row${s.duplicate === 1 ? '' : 's'} skipped.`) : null, s.error ? h('div', { class: 'small muted' }, `${s.error} row${s.error === 1 ? '' : 's'} with errors were not imported.`) : null,
        s.unmatched || s.skipped ? h('div', { class: 'small muted' }, `${s.unmatched + s.skipped} row${s.unmatched + s.skipped === 1 ? '' : 's'} skipped (unmatched names).`) : null,
        h('div', { class: 'row wrap' }, h('a', { class: 'btn primary', href: '#/transactions' }, 'View transactions'), h('button', { class: 'btn', onclick: stepChoose }, 'Import another file'))));
      toast('Import complete', 'ok');
    } catch (er) { toast(er.message || 'Import failed; nothing was added.', 'err'); e.currentTarget.disabled = false; }
  }
  root.append(h('h1', null, 'Import transactions'), body); stepChoose();
}
