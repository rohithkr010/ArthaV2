// Monthly Budget Split: a starting amount (one stated source), minus the month's fixed bills, split by percentage into budget buckets you map to categories.
// The screen only PREVIEWS until you confirm. Nothing here changes a transaction, a card due or a historical report; applying writes ordinary budgets.
import { h, fmt, toPaise, rupeesStr, monthName, fdate } from '../util.js';
import { get, post } from '../api.js';
import { state, cats, subsOf } from '../state.js';
import { sheet, field, chip, toast, fail, confirmDialog } from '../ui.js';

const KINDS = { paid: ['Paid', 'ok'], pending: ['Pending', 'due'], estimated: ['Estimated', 'warn'] };

export async function openBudgetSplit(month, onApplied) {
  let presets; try { presets = await get('/budgets/split/presets'); } catch (e) { return fail(e); }
  sheet(`Monthly budget split · ${monthName(month)}`, (close) => {
    const S = { month, source: 'recorded', amount: '', preset: '50-30-20', buckets: JSON.parse(JSON.stringify(presets['50-30-20'].buckets)).map((b) => ({ ...b, categoryIds: [], subCategoryIds: [] })), exclude: new Set() };
    const holder = h('div', { class: 'stack' }), result = h('div', { class: 'stack' }); let timer = 0, last = null;

    const body = () => ({ month: S.month, source: S.source, amountPaise: S.source === 'recorded' ? null : (toPaise(S.amount) ?? null), excludeRecurring: [...S.exclude],
      buckets: S.buckets.map((b) => ({ id: b.id, name: b.name, percent: Number(b.percent), kind: b.kind, categoryIds: b.categoryIds, subCategoryIds: b.subCategoryIds })) });
    const refresh = () => { clearTimeout(timer); timer = setTimeout(async () => { try { last = await post('/budgets/split/preview', body()); } catch (e) { return fail(e); } drawResult(); }, 120); };

    // ---- 1. starting amount ----
    const srcRow = (key, label, hint) => h('label', { class: 'check card flat', style: { alignItems: 'flex-start' } }, h('input', { type: 'radio', name: 'bs-source', value: key, checked: S.source === key, onchange: () => { S.source = key; drawInputs(); refresh(); } }), h('span', { class: 'grow' }, h('b', null, label), h('span', { class: 'small muted', style: { display: 'block' } }, hint)));
    const amountIn = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0.00', 'aria-label': 'Amount', value: S.amount, oninput: (e) => { S.amount = e.currentTarget.value; refresh(); } });
    // ---- 2. presets and buckets ----
    const presetSel = h('select', { 'aria-label': 'Preset', onchange: (e) => { S.preset = e.currentTarget.value; S.buckets = JSON.parse(JSON.stringify(presets[S.preset].buckets)).map((b) => ({ ...b, categoryIds: [], subCategoryIds: [] })); drawInputs(); refresh(); } },
      ...Object.entries(presets).map(([k, p]) => h('option', { value: k, selected: k === S.preset }, p.label)));
    const bucketCard = (b, i) => {
      const toggle = (list, id, on) => { const a = new Set(list); on ? a.add(id) : a.delete(id); return [...a]; };
      const picker = b.kind === 'spend' ? h('details', { class: 'small' }, h('summary', null, `Categories (${b.categoryIds.length + b.subCategoryIds.length} chosen)`),
        h('div', { class: 'stack sm', style: { padding: '6px 0' } }, ...cats(true).map((c) => h('div', null,
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: b.categoryIds.includes(c.id), onchange: (e) => { b.categoryIds = toggle(b.categoryIds, c.id, e.currentTarget.checked); if (e.currentTarget.checked) b.subCategoryIds = b.subCategoryIds.filter((id) => !subsOf(c.id, false).some((s) => s.id === id)); drawInputs(); refresh(); } }), h('b', null, c.name)),
          h('div', { style: { paddingLeft: '22px' } }, ...subsOf(c.id, true).map((s) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: b.subCategoryIds.includes(s.id), disabled: b.categoryIds.includes(c.id), onchange: (e) => { b.subCategoryIds = toggle(b.subCategoryIds, s.id, e.currentTarget.checked); refresh(); } }), s.name))))))) : h('div', { class: 'small muted' }, 'A savings / reserve allocation: it is set aside, not an expense, not a transaction and not a budget.');
      return h('div', { class: 'card flat stack sm' }, h('div', { class: 'row' },
        h('input', { type: 'text', value: b.name, maxlength: 40, 'aria-label': 'Bucket name', class: 'grow', oninput: (e) => { b.name = e.currentTarget.value; refresh(); } }),
        h('input', { type: 'text', inputmode: 'decimal', value: String(b.percent), 'aria-label': `${b.name} percent`, style: { width: '76px' }, oninput: (e) => { b.percent = e.currentTarget.value; refresh(); } }), h('span', null, '%'),
        h('select', { 'aria-label': 'Bucket type', onchange: (e) => { b.kind = e.currentTarget.value; if (b.kind === 'reserve') { b.categoryIds = []; b.subCategoryIds = []; } drawInputs(); refresh(); } }, h('option', { value: 'spend', selected: b.kind === 'spend' }, 'Spending'), h('option', { value: 'reserve', selected: b.kind === 'reserve' }, 'Savings / reserve')),
        S.preset === 'custom' ? h('button', { class: 'btn sm ghost', 'aria-label': 'Remove bucket', onclick: () => { S.buckets.splice(i, 1); drawInputs(); refresh(); } }, '✕') : null), picker);
    };
    const drawInputs = () => holder.replaceChildren(
      field('Month', h('input', { type: 'month', value: S.month, 'aria-label': 'Month', onchange: (e) => { if (/^\d{4}-\d{2}$/.test(e.currentTarget.value)) { S.month = e.currentTarget.value; S.exclude.clear(); refresh(); } } })),
      h('h3', { style: { margin: 0 } }, '1. Starting amount'),
      srcRow('recorded', 'Recorded income', 'The income entries already recorded for this month. Nothing planned is mixed in.'), srcRow('planned', 'Planned income', 'An estimate you type (for example your expected salary). Recorded income is not used.'), srcRow('manual', 'Manual budget amount', 'A figure you decide, whatever your income is.'),
      S.source === 'recorded' ? null : field(S.source === 'planned' ? 'Planned income (₹)' : 'Budget amount (₹)', amountIn),
      h('h3', { style: { margin: '8px 0 0' } }, '2. Split of what is left after fixed bills'), h('div', { class: 'small muted' }, 'Percentages apply to the amount LEFT after fixed bills, not to total income.'),
      field('Preset', presetSel), ...S.buckets.map(bucketCard),
      S.preset === 'custom' ? h('button', { class: 'btn sm', onclick: () => { S.buckets.push({ id: 'b' + Date.now(), name: 'Bucket ' + (S.buckets.length + 1), percent: 0, kind: 'spend', categoryIds: [], subCategoryIds: [] }); drawInputs(); refresh(); } }, '+ Add bucket') : null);

    // ---- 3. preview ----
    const chipOf = (k) => { const [t, c] = KINDS[k]; return chip(t, c); };
    const drawResult = () => {
      const p = last; if (!p) return;
      const parts = [];
      if (p.starting) parts.push(h('div', { class: 'card flat stack sm' }, h('div', { class: 'row between' }, h('b', null, 'Starting amount'), h('b', { class: 'amt' }, fmt(p.starting.amountPaise))), h('div', { class: 'small muted' }, p.starting.label), p.starting.estimate ? chip('Estimate / override', 'warn') : null));
      if (p.fixed) {
        const f = p.fixed;
        parts.push(h('div', { class: 'card flat stack sm' }, h('div', { class: 'row between' }, h('b', null, 'Fixed bills this month'), h('b', { class: 'amt' }, '− ' + fmt(f.totalPaise))),
          h('div', { class: 'row wrap small' }, chip(`Paid ${fmt(f.paidPaise)}`, 'ok'), chip(`Pending ${fmt(f.pendingPaise)}`, 'due'), chip(`Estimated ${fmt(f.estimatedPaise)}`, 'warn')),
          h('details', null, h('summary', null, `Recurring expenses ${fmt(f.recurringTotalPaise)} · Credit-card bills due ${fmt(f.cardsTotalPaise)}`),
            h('div', { class: 'stack sm', style: { padding: '8px 0' } },
              f.recurring.length ? h('div', null, h('b', { class: 'small' }, 'Scheduled recurring expenses'), ...f.recurring.map((r) => h('div', { class: 'row between small', style: { padding: '4px 0', borderBottom: '1px solid var(--border)', opacity: r.counted ? 1 : 0.65 } },
                h('label', { class: 'check grow' }, h('input', { type: 'checkbox', checked: !r.excluded, 'aria-label': 'Include ' + r.name, onchange: (e) => { e.currentTarget.checked ? S.exclude.delete(r.id) : S.exclude.add(r.id); refresh(); } }),
                  h('span', null, h('b', null, r.name), ` · ${fdate(r.date)} `, r.kind ? chipOf(r.kind) : chip(r.status === 'covered' ? 'In a card bill' : r.status === 'later' ? 'Later bill' : r.status === 'skipped' ? 'Skipped' : 'Left out', ''), h('span', { class: 'muted', style: { display: 'block' } }, r.note))),
                h('span', { class: 'amt' }, r.counted ? fmt(r.amountPaise) : '—')))) : h('div', { class: 'small muted' }, 'No recurring expenses are scheduled this month.'),
              f.cards.length ? h('div', null, h('b', { class: 'small' }, 'Credit-card bills due this month (cash to set aside, not new expenses)'), ...f.cards.map((c) => h('div', { class: 'row between small', style: { padding: '4px 0', borderBottom: '1px solid var(--border)' } },
                h('span', null, h('b', null, c.cardName), ` · due ${fdate(c.dueDate)} `, chip(c.estimated ? 'Estimated' : c.basis === 'confirmed' ? 'Confirmed' : 'Billed', c.estimated ? 'warn' : 'ok'), c.paidPaise ? chip(`Paid ${fmt(c.paidPaise)}`, 'ok') : null,
                  c.includesRecurringPaise ? h('span', { class: 'muted', style: { display: 'block' } }, `Includes ${fmt(c.includesRecurringPaise)} of recurring payments (not deducted again).`) : null), h('span', { class: 'amt' }, fmt(c.amountPaise))))) : h('div', { class: 'small muted' }, 'No credit-card bills are due this month.'))),
          f.flags.length ? h('div', { class: 'alert warn' }, h('b', null, 'Check these'), h('ul', { style: { margin: '4px 0 0', paddingLeft: '18px' } }, ...p.flags.map((t) => h('li', { class: 'small' }, t)))) : null));
        parts.push(h('div', { class: 'card flat row between' }, h('b', null, 'Left to allocate'), h('b', { class: 'amt' + (p.shortfallPaise ? ' neg' : '') }, p.shortfallPaise ? '− ' + fmt(p.shortfallPaise) : fmt(p.allocatablePaise ?? 0))));
      }
      if (p.errors.length) parts.push(h('div', { class: 'alert err', role: 'alert' }, h('ul', { style: { margin: 0, paddingLeft: '18px' } }, ...p.errors.map((t) => h('li', null, t)))));
      if (p.status === 'ok') {
        for (const b of p.buckets) parts.push(h('div', { class: 'card flat stack sm' }, h('div', { class: 'row between' }, h('b', null, `${b.name} · ${b.percent}%`), h('b', { class: 'amt' }, fmt(b.targetPaise))),
          b.kind === 'reserve' ? h('div', { class: 'small muted' }, 'Savings / reserve allocation. Not an expense, a transaction or a budget.')
            : h('div', { class: 'stack sm' }, h('div', { class: 'row between small' }, h('span', { class: 'muted' }, 'Already spent (variable)'), h('span', { class: 'amt' }, fmt(b.spentPaise))), h('div', { class: 'row between small' }, h('span', { class: 'muted' }, 'Left in this target'), h('span', { class: 'amt' + (b.remainingPaise < 0 ? ' neg' : '') }, fmt(b.remainingPaise))),
              b.weightBasis ? h('div', { class: 'small muted' }, `Shared between its items by ${b.weightBasis}.`) : null,
              ...b.items.map((it) => h('div', { class: 'row between small', style: { padding: '3px 0', borderTop: '1px solid var(--border)' } }, h('span', null, it.name, ' ', it.skip ? chip('Skipped (₹0)', '') : it.change === 'new' ? chip('New budget', 'ok') : it.change === 'update' ? chip(`Replaces ${fmt(it.existingPaise)}`, 'warn') : chip('Unchanged', '')), h('span', { class: 'amt' }, fmt(it.targetPaise)))))));
        parts.push(h('div', { class: 'small muted' }, 'Targets are budgets for the variable spending in each bucket. Nothing is changed until you apply.'));
        parts.push(h('button', { class: 'btn primary block', onclick: apply }, p.conflicts.length ? `Apply (replaces ${p.conflicts.length} existing budget${p.conflicts.length === 1 ? '' : 's'})` : 'Apply these budgets'));
      }
      result.replaceChildren(h('h3', { style: { margin: '8px 0 0' } }, '3. Preview'), ...parts);
    };
    const apply = async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        let confirmOverwrite = false;
        if (last.conflicts.length) {
          const ok = await confirmDialog('These existing budgets for ' + monthName(S.month) + ' will be replaced:', { title: 'Replace existing budgets?', okLabel: 'Replace and apply', danger: true, detail: last.conflicts.map((c) => `${c.name}: ${fmt(c.existingPaise)} → ${fmt(c.newPaise)}`).join('\n') });
          if (!ok) { btn.disabled = false; return; } confirmOverwrite = true;
        }
        const r = await post('/budgets/split/apply', { ...body(), confirmOverwrite });
        toast(`Budgets applied: ${r.created} new, ${r.updated} replaced`, 'ok'); close(); onApplied?.();
      } catch (er) { fail(er); btn.disabled = false; }
    };
    drawInputs(); refresh();
    return h('div', { class: 'stack' }, holder, result);
  }, { wide: true });
}
