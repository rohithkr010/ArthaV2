// The on-device "server": a tiny router that implements the same endpoints the UI already uses, on top of the local store and engine.
import * as D from '../core/dates.js';
import { TX, PM } from '../core/snapshot.js';
import { buildStatements } from '../core/billing.js';
import { balances, budgetLines } from '../core/ledger.js';
import { buildReport } from '../core/reports.js';
import { NO_FILTER } from '../core/ledger.js';
import { ApiException, fail, bad } from '../core/errors.js';
import { sumBy, sortBy } from '../core/util.js';
import { Store } from './store.js';
import { Auth, TIMEOUT_CHOICES, DEFAULT_TIMEOUT, newRecoveryCode } from './auth.js';
import * as F from './finance.js';

export const ctx = { store: null, auth: null, demo: false, clock: { now: () => Date.now(), today: () => D.todayIst() } };

export async function init({ demo = false, dbName } = {}) {
  ctx.demo = demo;
  ctx.store = await Store.open(dbName || (demo ? 'artha-demo' : 'artha'));
  ctx.auth = new Auth(ctx.store, ctx.clock, { demo });
  try { await navigator.storage?.persist?.(); } catch { /* best effort: ask the browser not to evict our data */ }
  if (demo && !ctx.auth.hasProfile()) { const { seedDemo } = await import('./demo.js'); await seedDemo(ctx); }
  return ctx;
}

const today = () => ctx.clock.today();
const snapshot = () => F.snap(ctx.store.data);
const L = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const mutate = (fn) => ctx.store.mutate((d) => fn(d));

// ---------- DTOs ----------
function statementIndex(s, t) {
  const all = buildStatements(s, t, D.addDays(t, 75)), map = new Map();
  for (const v of all) { for (const id of v.purchaseTxnIds) map.set(id, v); for (const id of v.refundTxnIds) map.set(id, v); }
  return { map, all };
}
function refundsByOrig(s) { const m = new Map(); for (const t of s.txns) if (t.type === TX.refund && t.linkedTxnId != null) (m.get(t.linkedTxnId) ?? m.set(t.linkedTxnId, []).get(t.linkedTxnId)).push(t); return m; }
function toDto(s, t, map, refunds) {
  const origin = t.type === TX.refund && t.linkedTxnId != null && s.txById.has(t.linkedTxnId) ? s.txById.get(t.linkedTxnId) : t;
  const pmId = t.type === TX.refund ? origin.paymentMethodId : t.paymentMethodId;
  const cardId = s.cardIdOfMethod(pmId), sv = map.get(t.id), cat = origin.categoryId != null ? s.catById.get(origin.categoryId) : null;
  return {
    id: t.id, type: t.type, date: t.date, amountPaise: t.amountPaise, categoryId: origin.categoryId ?? null, category: cat?.name ?? '', categoryIcon: cat?.icon ?? null, categoryColor: cat?.color ?? null,
    subCategoryId: origin.subCategoryId ?? null, subCategory: s.subName(origin.subCategoryId), paymentMethodId: t.paymentMethodId ?? null, paymentMethod: s.pmName(t.paymentMethodId),
    toPaymentMethodId: t.toPaymentMethodId ?? null, toPaymentMethod: s.pmName(t.toPaymentMethodId), cardId: cardId ?? null, cardName: cardId != null ? s.cardById.get(cardId)?.name ?? null : null,
    source: t.source ?? null, description: t.description, notes: t.notes ?? null, linkedTxnId: t.linkedTxnId ?? null, billDueDate: t.billDueDate ?? null,
    refundedPaise: t.type === TX.expense ? sumBy(refunds.get(t.id) ?? [], (r) => r.amountPaise) : 0, status: sv?.status ?? null, statementDate: sv?.statementDate ?? null, dueDate: sv?.dueDate ?? null,
  };
}

function reportParams(q, t) {
  const from = D.isDate(q.get('from')) ? q.get('from') : D.firstOfMonth(t);
  const to = D.isDate(q.get('to')) ? q.get('to') : D.endOfMonth(from);
  if (to < from) throw bad('The end date is before the start date.');
  const days = D.diffDays(to, from);
  if (days > 366 * 5) throw bad('Choose a range of 5 years or less.');
  let gran = q.get('granularity') || '';
  if (!['day', 'week', 'month', 'year'].includes(gran)) gran = days <= 45 ? 'day' : days <= 200 ? 'week' : days <= 800 ? 'month' : 'year';
  return { from, to, gran, filter: { categoryId: L(q.get('categoryId')), subCategoryId: L(q.get('subCategoryId')), paymentMethodId: L(q.get('paymentMethodId')), cardId: L(q.get('cardId')) } };
}

// ---------- reminders: card statements, recurring bills / EMIs, and timed tasks that are overdue or due soon ----------
const minutesNowIst = () => Math.floor(((ctx.clock.now() + 330 * 60000) % 86400000) / 60000);
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export function buildReminders(s, todos, t) {
  const out = [], soonDays = s.settings.dueSoonDays, nowM = D.dayNum(t) * 1440 + minutesNowIst();
  for (const v of buildStatements(s, t, D.addDays(t, 60))) {
    if (!v.billed || v.outstandingPaise <= 0 || (v.status !== 'overdue' && v.status !== 'due')) continue;
    out.push({ kind: 'card', id: v.key, title: v.cardName + ' bill', date: v.dueDate, time: '', amountPaise: v.outstandingPaise, level: v.status === 'overdue' ? 'overdue' : 'soon', key: v.key });
  }
  // bills / EMIs / insurance: the most recent expense in each tracked category decides whether another payment is awaited
  const latest = new Map();
  for (const x of sortBy(s.txns.filter((y) => y.type === TX.expense), (y) => y.date, (y) => y.id)) {
    const cat = s.catById.get(x.categoryId), sub = x.subCategoryId != null ? s.subById.get(x.subCategoryId) : null;
    if (!(cat?.trackDue || sub?.trackDue)) continue;
    latest.set(x.subCategoryId != null ? 's' + x.subCategoryId : 'c' + x.categoryId, x);
  }
  for (const x of latest.values()) {
    if (!x.billDueDate || x.billDueDate > D.addDays(t, soonDays)) continue;
    out.push({ kind: 'bill', id: x.id, title: x.description || s.subName(x.subCategoryId) || s.catName(x.categoryId), sub: [s.catName(x.categoryId), s.subName(x.subCategoryId)].filter(Boolean).join(' › '), date: x.billDueDate, time: '', amountPaise: x.amountPaise, level: x.billDueDate < t ? 'overdue' : 'soon', txnId: x.id });
  }
  for (const k of todos) {
    if (k.done) continue;
    const dueM = D.dayNum(k.date) * 1440 + (k.time ? toMin(k.time) : 1439);
    const overdue = k.time ? dueM < nowM : k.date < t, soon = !overdue && (k.time ? dueM - nowM <= 1440 : k.date === t);
    if (overdue || soon) out.push({ kind: 'todo', id: k.id, title: k.title, date: k.date, time: k.time ?? '', amountPaise: null, level: overdue ? 'overdue' : 'soon', taskId: k.id });
  }
  return sortBy(out.map((r) => ({ ...r, daysLeft: D.diffDays(r.date, t) })), (r) => (r.level === 'overdue' ? 0 : 1), (r) => r.date, (r) => r.time || '99:99');
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler, ...opts });
const idp = (p) => Number(p.id);

// auth (usable while locked / signed out)
route('GET', '/auth/status', () => ctx.auth.status(), { open: true, noTouch: true });
route('POST', '/auth/prepare-register', () => { if (ctx.auth.hasProfile()) throw fail(403, 'registration_closed', 'An account already exists on this device.'); return { recoveryCode: newRecoveryCode() }; }, { open: true });
route('POST', '/auth/register', async ({ body }) => {
  const r = await ctx.auth.register(body.username, body.displayName, body.pin, body.recoveryCode);
  await mutate((d) => { if (!d.categories.length) F.seedDefaults(ctx.store, d); });   // safe to repeat (e.g. a double tap)
  await ctx.auth.login(body.username, body.pin);
  return { user: ctx.auth.user(), recoveryCode: r.recoveryCode };
}, { open: true });
route('POST', '/auth/login', async ({ body }) => ctx.auth.login(body.username, body.pin), { open: true });
route('POST', '/auth/unlock', async ({ body }) => { await ctx.auth.unlock(body.pin); return { ok: true }; }, { open: true });
route('POST', '/auth/lock', () => { ctx.auth.lock(); return { ok: true }; }, { open: true, noTouch: true });
route('POST', '/auth/logout', () => { ctx.auth.logout(); return { ok: true }; }, { open: true });
route('POST', '/auth/ping', () => ({ state: ctx.auth.resolve(false) }), { open: true });
route('POST', '/auth/recover', async ({ body }) => ctx.auth.recover(body.username, body.recoveryCode, body.newPin), { open: true });
route('POST', '/auth/settings', async ({ body }) => {
  if (!TIMEOUT_CHOICES.includes(body.lockTimeoutSeconds)) throw bad('Choose one of the offered timeouts.');
  await mutate((d) => { d.settings.lockTimeoutSeconds = body.lockTimeoutSeconds; }); return { ok: true };
});
route('POST', '/auth/pin/change', async ({ body }) => { await ctx.auth.changePin(body.currentPin, body.newPin); return { ok: true }; });
route('GET', '/auth/webauthn', () => ctx.auth.listCredentials());
route('DELETE', '/auth/webauthn/:id', async ({ params }) => { await ctx.auth.removeCredential(idp(params)); return { ok: true }; });

route('GET', '/bootstrap', () => {
  const d = ctx.store.data, s = snapshot(), st = d.settings;
  return { today: today(), user: ctx.auth.user(), categories: s.categories, subCategories: s.subCategories, paymentMethods: s.paymentMethods, cards: s.cards,
    opening: { amountPaise: s.opening.amountPaise, effectiveMonth: s.opening.effectiveMonth, set: !!d.opening },
    settings: { warnPercent: s.settings.warnPercent, dueSoonDays: s.settings.dueSoonDays, theme: st.theme ?? 'system', lockTimeoutSeconds: st.lockTimeoutSeconds ?? DEFAULT_TIMEOUT,
      lockTimeoutChoices: TIMEOUT_CHOICES, currency: 'INR', timezone: 'Asia/Kolkata' } };
});

// master data
route('POST', '/categories', async ({ body }) => ({ id: await mutate((d) => F.saveCategory(ctx.store, d, null, body)) }));
route('PUT', '/categories/:id', async ({ body, params }) => ({ id: await mutate((d) => F.saveCategory(ctx.store, d, idp(params), body)) }));
route('POST', '/subcategories', async ({ body }) => ({ id: await mutate((d) => F.saveSubCategory(ctx.store, d, null, body)) }));
route('PUT', '/subcategories/:id', async ({ body, params }) => ({ id: await mutate((d) => F.saveSubCategory(ctx.store, d, idp(params), body)) }));
route('POST', '/payment-methods', async ({ body }) => ({ id: await mutate((d) => F.savePaymentMethod(ctx.store, d, null, body)) }));
route('PUT', '/payment-methods/:id', async ({ body, params }) => ({ id: await mutate((d) => F.savePaymentMethod(ctx.store, d, idp(params), body)) }));
route('POST', '/cards', async ({ body }) => ({ id: await mutate((d) => F.saveCard(ctx.store, d, null, body, today())) }));
route('PUT', '/cards/:id', async ({ body, params }) => ({ id: await mutate((d) => F.saveCard(ctx.store, d, idp(params), body, today())) }));

route('PUT', '/settings', async ({ body }) => {
  await mutate((d) => {
    if (body.warnPercent != null) { if (!(body.warnPercent >= 1 && body.warnPercent <= 100)) throw bad('Warning threshold must be 1-100%.'); d.settings.warnPercent = body.warnPercent; }
    if (body.dueSoonDays != null) { if (!(body.dueSoonDays >= 0 && body.dueSoonDays <= 30)) throw bad("'Due soon' window must be 0-30 days."); d.settings.dueSoonDays = body.dueSoonDays; }
    if (body.theme != null) { if (!['light', 'dark', 'system'].includes(body.theme)) throw bad('Unknown theme.'); d.settings.theme = body.theme; }
  }); return { ok: true };
});
route('PUT', '/opening-balance', async ({ body }) => { await mutate((d) => F.setOpeningBalance(d, body.amountPaise ?? 0, body.effectiveMonth ?? '')); return { ok: true }; });

// transactions
route('GET', '/transactions', ({ q }) => {
  const s = snapshot(), t = today(), { map } = statementIndex(s, t), refunds = refundsByOrig(s);
  let rows = s.txns.map((x) => toDto(s, x, map, refunds));
  if (D.isDate(q.get('from'))) rows = rows.filter((x) => x.date >= q.get('from'));
  if (D.isDate(q.get('to'))) rows = rows.filter((x) => x.date <= q.get('to'));
  if (q.get('type')) rows = rows.filter((x) => x.type === q.get('type'));
  if (L(q.get('categoryId')) != null) rows = rows.filter((x) => x.categoryId === L(q.get('categoryId')));
  if (L(q.get('subCategoryId')) != null) rows = rows.filter((x) => x.subCategoryId === L(q.get('subCategoryId')));
  if (L(q.get('paymentMethodId')) != null) { const pm = L(q.get('paymentMethodId')); rows = rows.filter((x) => x.paymentMethodId === pm || x.toPaymentMethodId === pm || (x.type === TX.refund && s.txById.get(x.linkedTxnId)?.paymentMethodId === pm)); }
  if (L(q.get('cardId')) != null) rows = rows.filter((x) => x.cardId === L(q.get('cardId')));
  const needle = (q.get('q') || '').trim().toLowerCase();
  if (needle) rows = rows.filter((x) => [x.description, x.notes, x.source, x.category, x.subCategory, x.paymentMethod, x.cardName, String(x.id), String(Number((x.amountPaise / 100).toFixed(2)))].some((v) => v && String(v).toLowerCase().includes(needle)));
  const asc = q.get('dir') === 'asc', sort = q.get('sort');
  rows = sort === 'amount' ? sortBy(rows, [(x) => x.amountPaise, asc ? 'asc' : 'desc']) : sort === 'category' ? sortBy(rows, [(x) => x.category, asc ? 'asc' : 'desc'])
    : sortBy(rows, [(x) => x.date, asc ? 'asc' : 'desc'], [(x) => x.id, asc ? 'asc' : 'desc']);
  const page = Math.max(1, parseInt(q.get('page')) || 1), size = Math.min(500, Math.max(1, parseInt(q.get('pageSize')) || 50));
  const tot = (type) => sumBy(rows.filter((x) => x.type === type), (x) => x.amountPaise);
  return { total: rows.length, page, pageSize: size, totals: { income: tot('income'), expense: tot('expense'), refund: tot('refund') }, items: rows.slice((page - 1) * size, page * size) };
});
route('GET', '/transactions/:id', ({ params }) => {
  const s = snapshot(), id = idp(params), t = s.txById.get(id);
  if (!t) throw fail(404, 'not_found', 'Transaction not found.');
  const { map } = statementIndex(s, today()), refunds = refundsByOrig(s);
  return { transaction: toDto(s, t, map, refunds), refunds: (refunds.get(id) ?? []).map((r) => toDto(s, r, map, refunds)) };
});
route('POST', '/transactions', async ({ body }) => mutate((d) => F.saveTxn(ctx.store, d, null, body)));
route('PUT', '/transactions/:id', async ({ body, params }) => mutate((d) => ({ id: F.saveTxn(ctx.store, d, idp(params), body).id })));
route('DELETE', '/transactions/:id', async ({ params }) => { await mutate((d) => F.deleteTxn(d, idp(params))); return { ok: true }; });

// credit cards
route('GET', '/statements', ({ q }) => {
  const s = snapshot(), t = today(), month = D.monthKey(t), next = D.monthKey(D.addMonths(t, 1));
  let all = buildStatements(s, t, D.addMonths(t, 3));
  const everyone = all;
  if (L(q.get('cardId')) != null) all = all.filter((v) => v.cardId === L(q.get('cardId')));
  const open = all.filter((v) => v.status !== 'paid');
  const cards = s.cards.map((card) => {
    const mine = everyone.filter((v) => v.cardId === card.id);
    const billedOut = sumBy(mine.filter((v) => v.billed), (v) => v.outstandingPaise), unbilled = sumBy(mine.filter((v) => !v.billed), (v) => v.amountPaise);
    return { card, billedOutstandingPaise: billedOut, unbilledPaise: unbilled, usedPaise: billedOut + unbilled, availableCreditPaise: card.limitPaise == null ? null : card.limitPaise - billedOut - unbilled };
  });
  const byDue = (a) => sortBy(a, (v) => v.dueDate);
  return { today: t, month, nextMonth: next, cards, sections: {
    overdue: byDue(open.filter((v) => v.status === 'overdue')), currentMonth: byDue(open.filter((v) => v.dueMonth === month && v.status !== 'overdue')),
    nextMonth: byDue(open.filter((v) => v.dueMonth === next)), future: byDue(open.filter((v) => v.dueMonth > next)),
    completed: sortBy(all.filter((v) => v.status === 'paid' && (v.amountPaise > 0 || v.paidPaise > 0)), [(v) => v.dueDate, 'desc']) } };
});
route('GET', '/statements/:key', ({ params }) => {
  const s = snapshot(), t = today(), v = F.findStatement(s, params.key, t), { map } = statementIndex(s, t), refunds = refundsByOrig(s);
  const dto = (id) => toDto(s, s.txById.get(id), map, refunds);
  return { statement: v, purchases: sortBy(v.purchaseTxnIds.map(dto), (x) => x.date), refundCredits: sortBy(v.refundTxnIds.map(dto), (x) => x.date) };
});
route('POST', '/statements/:key/payments', async ({ params, body }) => ({ id: await mutate((d) => F.payStatement(ctx.store, d, params.key, body, today())) }));
route('PUT', '/statements/:key', async ({ params, body }) => { await mutate((d) => F.overrideStatement(ctx.store, d, params.key, body, today())); return { ok: true }; });
route('PUT', '/payments/:id', async ({ params, body }) => { await mutate((d) => F.editPayment(d, idp(params), body, today())); return { ok: true }; });
route('DELETE', '/payments/:id', async ({ params }) => { await mutate((d) => F.deletePayment(d, idp(params))); return { ok: true }; });
route('GET', '/payments', () => {
  const s = snapshot(), views = buildStatements(s, today(), D.addMonths(today(), 1));
  return sortBy(s.payments, [(p) => p.paymentDate, 'desc'], [(p) => p.id, 'desc']).map((p) => { const v = views.find((x) => x.id === p.statementId);
    return { id: p.id, cardId: p.cardId, card: s.cardById.get(p.cardId)?.name ?? '', statementId: p.statementId, statementDate: v?.statementDate ?? null, dueDate: v?.dueDate ?? null, amountPaise: p.amountPaise,
      date: p.paymentDate, from: s.pmName(p.fromPaymentMethodId), fromId: p.fromPaymentMethodId, notes: p.notes ?? null, statementKey: v?.key ?? null }; });
});

// budgets
route('GET', '/budgets', ({ q }) => {
  const s = snapshot(), month = q.get('month') || D.monthKey(today());
  if (!D.isMonth(month)) throw bad('Month must be YYYY-MM.');
  const ids = new Map(s.budgets.filter((b) => b.month === month).map((b) => [`${b.scope}|${b.categoryId ?? 0}|${b.subCategoryId ?? 0}`, b.id]));
  return { month, warnPercent: s.settings.warnPercent, lines: budgetLines(s, month).map((l) => ({ ...l, id: ids.get(`${l.scope}|${l.categoryId ?? 0}|${l.subCategoryId ?? 0}`) ?? 0 })) };
});
route('PUT', '/budgets', async ({ body }) => ({ id: await mutate((d) => F.saveBudget(ctx.store, d, body)) }));
route('DELETE', '/budgets/:id', async ({ params }) => { await mutate((d) => F.deleteBudget(d, idp(params))); return { ok: true }; });
route('POST', '/budgets/copy', async ({ body }) => ({ copied: await mutate((d) => F.copyBudgets(ctx.store, d, body.fromMonth ?? '', body.toMonth ?? '')) }));

// to-do (independent of financial calculations)
const todoOut = (t) => ({ id: t.id, date: t.date, time: t.time ?? '', title: t.title, description: t.description ?? '', priority: t.priority, done: !!t.done, doneAt: t.doneAt ?? null });
route('GET', '/todos', ({ q }) => {
  const from = q.get('from') || '0001-01-01', to = q.get('to') || '9999-12-31';
  return sortBy(ctx.store.data.todos.filter((t) => t.date >= from && t.date <= to), (t) => t.date, (t) => (t.done ? 1 : 0), (t) => t.time || '99:99', (t) => t.priority, (t) => t.id).map(todoOut);
});
route('POST', '/todos', async ({ body }) => ({ id: await mutate((d) => F.saveTodo(ctx.store, d, null, body)) }));
route('PUT', '/todos/:id', async ({ params, body }) => ({ id: await mutate((d) => F.saveTodo(ctx.store, d, idp(params), body)) }));
route('DELETE', '/todos/:id', async ({ params }) => { await mutate((d) => F.deleteTodo(d, idp(params))); return { ok: true }; });

// dashboard & reports
route('GET', '/dashboard', ({ q }) => {
  const s = snapshot(), t = today(), month = q.get('month') || D.monthKey(t);
  if (!D.isMonth(month)) throw bad('Month must be YYYY-MM.');
  const first = D.parseMonth(month), rep = buildReport(s, first, D.endOfMonth(first), NO_FILTER, t, 'day');
  const stmts = buildStatements(s, t, D.addMonths(D.endOfMonth(first), 2));
  const upcoming = sortBy(stmts.filter((v) => v.status !== 'paid' && v.amountPaise > 0), (v) => v.dueDate).slice(0, 12);
  const pending = sortBy(ctx.store.data.todos.filter((x) => x.date <= t && !x.done), (x) => x.date, (x) => x.time || '99:99', (x) => x.priority, (x) => x.id).slice(0, 10).map((x) => ({ id: x.id, date: x.date, time: x.time ?? '', title: x.title, priority: x.priority }));
  const recent = sortBy(s.txns, [(x) => x.date, 'desc'], [(x) => x.id, 'desc']).slice(0, 6), { map } = statementIndex(s, t), refunds = refundsByOrig(s);
  return { month, today: t, summary: rep.summary, balance: rep.balance, categories: rep.categories, subCategories: rep.subCategories, trend: rep.trend, methods: rep.methods, upcoming,
    overdueCount: stmts.filter((v) => v.status === 'overdue').length, reminders: buildReminders(s, ctx.store.data.todos, t), budgets: rep.budgets, todosToday: pending, recent: recent.map((x) => toDto(s, x, map, refunds)) };
});
route('GET', '/reports', ({ q }) => { const p = reportParams(q, today()); return buildReport(snapshot(), p.from, p.to, p.filter, today(), p.gran); });

/** Used by the export modules. */
export function reportFor(query) { const q = new URLSearchParams(query), p = reportParams(q, today()); return { report: buildReport(snapshot(), p.from, p.to, p.filter, today(), p.gran), snapshot: snapshot(), kind: (q.get('kind') || 'complete').toLowerCase() }; }

// ---------- dispatcher ----------
export async function handle(method, fullPath, body) {
  const [path, query = ''] = fullPath.split('?'); const q = new URLSearchParams(query);
  try {
    const r = routes.find((x) => x.method === method && x.re.test(path));
    if (!r) throw fail(404, 'not_found', 'Unknown endpoint.');
    const state = ctx.auth.resolve(!r.noTouch);
    if (!r.open) {
      if (state === 'none') throw fail(401, 'auth_required', 'Please sign in.');
      if (state === 'locked') throw fail(423, 'locked', 'The app is locked. Enter your PIN.');
    }
    const params = r.re.exec(path).groups || {};
    const out = await r.handler({ q, params, body: body ?? {} });
    return out === undefined ? { ok: true } : JSON.parse(JSON.stringify(out));
  } catch (e) {
    if (e instanceof ApiException) throw e;
    console.error(e);
    throw new ApiException(500, 'server_error', 'Something went wrong: ' + (e?.message || e));
  }
}
