// The on-device "server": a tiny router that implements the same endpoints the UI already uses, on top of the local store and engine.
import * as D from '../core/dates.js';
import { TX, PM } from '../core/snapshot.js';
import { buildStatements } from '../core/billing.js';
import { balances, budgetLines } from '../core/ledger.js';
import { buildReport } from '../core/reports.js';
import { accountBalances } from '../core/accounts.js';
import { monthDetails } from '../core/dashdetail.js';
import { startingBalances } from '../core/planner.js';
import { previewSplit, PRESETS } from '../core/budgetsplit.js';
import { NO_FILTER } from '../core/ledger.js';
import { ApiException, fail, bad } from '../core/errors.js';
import { sumBy, sortBy } from '../core/util.js';
import { Store } from './store.js';
import * as Money from '../core/money.js';
import { dueTemplates, nextDateOf, FREQUENCIES, seriesStatus, recurringInfo } from '../core/recurring.js';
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
  const cardId = s.cardIdOfTxn(origin), sv = map.get(t.id), cat = origin.categoryId != null ? s.catById.get(origin.categoryId) : null;
  const fid = t.type === TX.expense || t.type === TX.refund ? s.fundingOf(origin) : null;
  return {
    id: t.id, type: t.type, date: t.date, amountPaise: t.amountPaise, categoryId: origin.categoryId ?? null, category: cat?.name ?? '', categoryIcon: cat?.icon ?? null, categoryColor: cat?.color ?? null,
    subCategoryId: origin.subCategoryId ?? null, subCategory: s.subName(origin.subCategoryId), paymentMethodId: t.paymentMethodId ?? null, paymentMethod: s.pmName(t.paymentMethodId),
    toPaymentMethodId: t.toPaymentMethodId ?? null, toPaymentMethod: s.pmName(t.toPaymentMethodId), cardId: cardId ?? null, cardName: cardId != null ? s.cardById.get(cardId)?.name ?? null : null,
    source: t.source ?? null, description: t.description, notes: t.notes ?? null, linkedTxnId: t.linkedTxnId ?? null, billDueDate: t.billDueDate ?? null, fundingSourceId: t.fundingSourceId ?? null, fundingId: fid, fundingSource: s.pmName(fid), paymentChannel: s.pmName(t.paymentMethodId),
    fundingUnresolved: t.type === TX.expense && s.isUnresolvedChannel(t), recurringKey: t.recurringKey ?? null, recurring: recurringInfo(s.recurring, t),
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
  return { from, to, gran, filter: { categoryId: L(q.get('categoryId')), subCategoryId: L(q.get('subCategoryId')), paymentMethodId: L(q.get('paymentMethodId')), cardId: L(q.get('cardId')),
      fundingSourceId: L(q.get('fundingSourceId')), paymentType: q.get('paymentType') || null } };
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
route('GET', '/auth/encryption', () => ctx.auth.encryptionStatus());
route('POST', '/auth/encryption/prepare', async () => ctx.auth.prepareEncryption());
route('POST', '/auth/encryption/enable', async ({ body }) => ctx.auth.enableEncryption(body.pin, body.recoveryCode));
route('POST', '/auth/recovery/regenerate', async ({ body }) => ctx.auth.regenerateRecoveryCode(body.pin));
route('POST', '/auth/pin/change', async ({ body }) => { await ctx.auth.changePin(body.currentPin, body.newPin); return { ok: true }; });
route('GET', '/auth/webauthn', () => ctx.auth.listCredentials());
route('DELETE', '/auth/webauthn/:id', async ({ params }) => { await ctx.auth.removeCredential(idp(params)); return { ok: true }; });

route('GET', '/bootstrap', () => {
  const d = ctx.store.data, s = snapshot(), st = d.settings;
  return { today: today(), user: ctx.auth.user(), categories: s.categories, subCategories: s.subCategories, paymentMethods: s.paymentMethods, cards: s.cards,
    opening: { amountPaise: s.openingTotalPaise, legacyPaise: s.legacyOpeningPaise, effectiveMonth: s.opening.effectiveMonth, set: !!d.opening, review: openingReview(d) },   // amountPaise is CALCULATED (accounts + legacy funds), never stored
    settings: { warnPercent: s.settings.warnPercent, dueSoonDays: s.settings.dueSoonDays, theme: st.theme ?? 'system', lockTimeoutSeconds: st.lockTimeoutSeconds ?? DEFAULT_TIMEOUT,
      lockTimeoutChoices: TIMEOUT_CHOICES, currency: 'INR', timezone: 'Asia/Kolkata', dashboard: st.dashboard ?? null, notifications: { recurringComplete: st.notifications?.recurringComplete !== false } } };
});

// master data
route('POST', '/categories', async ({ body }) => ({ id: await mutate((d) => F.saveCategory(ctx.store, d, null, body)) }));
route('PUT', '/categories/:id', async ({ body, params }) => ({ id: await mutate((d) => F.saveCategory(ctx.store, d, idp(params), body)) }));
route('POST', '/subcategories', async ({ body }) => ({ id: await mutate((d) => F.saveSubCategory(ctx.store, d, null, body)) }));
route('PUT', '/subcategories/:id', async ({ body, params }) => ({ id: await mutate((d) => F.saveSubCategory(ctx.store, d, idp(params), body)) }));
route('POST', '/payment-methods', async ({ body }) => ({ id: await mutate((d) => F.savePaymentMethod(ctx.store, d, null, body)) }));
route('GET', '/payment-methods/:id/usage', ({ params }) => ({ count: F.methodUsage(ctx.store.data, idp(params)) }));
route('PUT', '/payment-methods/:id', async ({ body, params }) => ({ id: await mutate((d) => F.savePaymentMethod(ctx.store, d, idp(params), body)) }));
route('POST', '/cards', async ({ body }) => ({ id: await mutate((d) => F.saveCard(ctx.store, d, null, body, today())) }));
route('PUT', '/cards/:id', async ({ body, params }) => ({ id: await mutate((d) => F.saveCard(ctx.store, d, idp(params), body, today())) }));

route('PUT', '/settings', async ({ body }) => {
  await mutate((d) => {
    if (body.warnPercent != null) { if (!(body.warnPercent >= 1 && body.warnPercent <= 100)) throw bad('Warning threshold must be 1-100%.'); d.settings.warnPercent = body.warnPercent; }
    if (body.dueSoonDays != null) { if (!(body.dueSoonDays >= 0 && body.dueSoonDays <= 30)) throw bad("'Due soon' window must be 0-30 days."); d.settings.dueSoonDays = body.dueSoonDays; }
    if (body.theme != null) { if (!['light', 'dark', 'system'].includes(body.theme)) throw bad('Unknown theme.'); d.settings.theme = body.theme; }
    if (body.dashboard !== undefined) F.saveDashboardPrefs(d, body.dashboard);      // layout only: never touches a calculation
    if (body.notifications && typeof body.notifications === 'object') d.settings.notifications = { recurringComplete: body.notifications.recurringComplete !== false };
  }); return { ok: true };
});
const openingReview = (d) => { const m = d.opening?.migration; return m && m.status === 'review' ? { oldGlobalPaise: m.oldGlobalPaise, accountsPaise: m.accountsPaise } : null; };
route('PUT', '/opening-balance', async ({ body }) => {
  if (body.amountPaise !== undefined) throw bad('The opening balance is now the total of your accounts\u2019 opening balances. Set each account\u2019s opening balance on the Accounts page.', 'opening_is_calculated');
  await mutate((d) => F.setOpeningMonth(d, body.effectiveMonth ?? '')); return { ok: true };
});
route('POST', '/opening/allocate', async ({ body }) => { await mutate((d) => F.allocateLegacyOpening(d, +body.accountId, body.amountPaise)); return { ok: true }; });
route('POST', '/opening/review', async ({ body }) => { await mutate((d) => F.resolveOpeningReview(d, body.choice)); return { ok: true }; });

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
  if (L(q.get('fundingSourceId')) != null) rows = rows.filter((x) => x.fundingId === L(q.get('fundingSourceId')));
  if (q.get('paymentType')) rows = rows.filter((x) => s.pmById.get(x.paymentMethodId)?.type === q.get('paymentType'));
  if (q.get('unresolved') === '1') rows = rows.filter((x) => x.fundingUnresolved);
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
route('DELETE', '/transactions/:id', async ({ params }) => { await mutate((d) => F.deleteTxn(ctx.store, d, idp(params))); return { ok: true }; });

// audit history: who changed what, when. Pure history: it never feeds a balance, a report or a statement.
const AUDIT_FIELDS = [['date', 'Date'], ['amountPaise', 'Amount'], ['description', 'Description'], ['categoryId', 'Category'], ['subCategoryId', 'Sub-category'], ['paymentMethodId', 'Payment method'], ['fundingSourceId', 'Funding source'],
  ['toPaymentMethodId', 'To account'], ['source', 'Income source'], ['notes', 'Notes'], ['billDueDate', 'Next due date']];
function auditValue(s, field, v) {
  if (v == null || v === '') return '\u2014';
  if (field === 'amountPaise') return Money.format(v);
  if (field === 'categoryId') return s.catName(v) || '#' + v;
  if (field === 'subCategoryId') return s.subName(v) || '#' + v;
  if (['paymentMethodId', 'fundingSourceId', 'toPaymentMethodId'].includes(field)) return s.pmName(v) || '#' + v;
  return String(v);
}
function auditOut(s, e, exists) {
  const changes = e.action === 'update' || e.action === 'reconcile' ? AUDIT_FIELDS.filter(([f]) => (e.before?.[f] ?? null) !== (e.after?.[f] ?? null)).map(([f, label]) => ({ field: label, from: auditValue(s, f, e.before?.[f]), to: auditValue(s, f, e.after?.[f]) })) : [];
  const snap = e.action === 'delete' ? e.before : e.after, summary = snap ? { type: snap.type, date: snap.date, amountPaise: snap.amountPaise, description: snap.description || '', category: s.catName(snap.categoryId) } : null;
  return { id: e.id, txnId: e.txnId, action: e.action, at: e.at, note: e.note ?? null, changes, summary, exists };
}
route('GET', '/transactions/:id/history', ({ params }) => {
  const s = snapshot(), id = idp(params);
  return sortBy(ctx.store.data.audit.filter((e) => e.txnId === id), [(e) => e.id, 'desc']).map((e) => auditOut(s, e, s.txById.has(id)));
});
route('GET', '/audit', ({ q }) => {
  const s = snapshot(), limit = Math.min(500, parseInt(q.get('limit')) || 100), needle = (q.get('q') || '').toLowerCase();
  return sortBy(ctx.store.data.audit, [(e) => e.id, 'desc']).map((e) => auditOut(s, e, s.txById.has(e.txnId)))
    .filter((e) => !needle || `${e.action} ${e.summary?.description || ''} ${e.summary?.category || ''} ${e.txnId}`.toLowerCase().includes(needle)).slice(0, limit);
});

// accounts (bank + cash balances, by actual funding source) and funding reconciliation
// month=YYYY-MM: that calendar month (Opening = carried forward from the month before, balance as at month end). asOf=...: cumulative up to that day.
route('GET', '/accounts', ({ q }) => {
  const m = q.get('month');
  if (m && D.isMonth(m)) { const first = D.parseMonth(m); return accountBalances(snapshot(), D.endOfMonth(first), { from: first }); }
  const t = today(); const asOf = D.isDate(q.get('asOf')) ? q.get('asOf') : t; return accountBalances(snapshot(), asOf);
});
route('PUT', '/accounts/:id/opening', async ({ params, body }) => { await mutate((d) => F.setAccountOpening(d, idp(params), body.amountPaise ?? 0)); return { ok: true }; });
route('GET', '/funding/unresolved', () => { const s = snapshot(), { map } = statementIndex(s, today()), refunds = refundsByOrig(s); return s.txns.filter((t) => t.type === TX.expense && s.isUnresolvedChannel(t)).map((t) => toDto(s, t, map, refunds)); });
route('PUT', '/transactions/:id/funding', async ({ params, body }) => { await mutate((d) => F.setFundingSource(ctx.store, d, idp(params), body.fundingSourceId)); return { ok: true }; });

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
    // exactly two figures per card: what is still owed on generated statements (billed) and the net of purchases not yet on a statement (unbilled, estimated)
    return { card, billedOutstandingPaise: billedOut, unbilledPaise: unbilled };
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
route('PUT', '/payments/:id', async ({ params, body }) => { await mutate((d) => F.editPayment(d, idp(params), body, today(), ctx.store)); return { ok: true }; });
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
route('GET', '/budgets/split/presets', () => PRESETS);
route('POST', '/budgets/split/preview', ({ body }) => previewSplit(snapshot(), String(body.month ?? ''), today(), body));
route('POST', '/budgets/split/apply', async ({ body }) => mutate((d) => F.applyBudgetSplit(ctx.store, d, body, today())));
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

// notes
const noteOut = (n) => ({ id: n.id, title: n.title, content: n.content, pinned: !!n.pinned, createdAt: n.createdAt, updatedAt: n.updatedAt });
route('GET', '/notes', ({ q }) => {
  const needle = (q.get('q') || '').trim().toLowerCase();
  const rows = ctx.store.data.notes.filter((n) => !needle || n.title.toLowerCase().includes(needle) || (n.content || '').toLowerCase().includes(needle));
  return sortBy(rows, [(n) => (n.pinned ? 1 : 0), 'desc'], [(n) => n.updatedAt, 'desc']).map(noteOut);
});
route('GET', '/notes/:id', ({ params }) => { const n = ctx.store.data.notes.find((x) => x.id === idp(params)); if (!n) throw fail(404, 'not_found', 'Note not found.'); return noteOut(n); });
route('POST', '/notes', async ({ body }) => ({ id: await mutate((d) => F.saveNote(ctx.store, d, null, body)) }));
route('PUT', '/notes/:id', async ({ params, body }) => ({ id: await mutate((d) => F.saveNote(ctx.store, d, idp(params), body)) }));
route('PUT', '/notes/:id/pin', async ({ params, body }) => { await mutate((d) => F.setNotePinned(d, idp(params), body.pinned)); return { ok: true }; });
route('DELETE', '/notes/:id', async ({ params }) => { await mutate((d) => F.deleteNote(d, idp(params))); return { ok: true }; });

// recurring transactions (templates; nothing is recorded unless the user says so)
const recurOut = (r, t) => ({ ...r, nextDate: nextDateOf(r), overdue: !!nextDateOf(r) && nextDateOf(r) < t, series: seriesStatus(r, ctx.store.data.txns) });   // series: paid / pending / total per installment
route('GET', '/recurring', () => sortBy(ctx.store.data.recurring, (r) => (r.active ? 0 : 1), (r) => nextDateOf(r) || '9999-12-31').map((r) => recurOut(r, today())));
route('POST', '/recurring', async ({ body }) => ({ id: await mutate((d) => F.saveRecurring(ctx.store, d, null, body)) }));
route('PUT', '/recurring/:id', async ({ params, body }) => ({ id: await mutate((d) => F.saveRecurring(ctx.store, d, idp(params), body)) }));
route('DELETE', '/recurring/:id', async ({ params }) => { await mutate((d) => F.deleteRecurring(d, idp(params))); return { ok: true }; });
route('POST', '/recurring/:id/record', async ({ params, body }) => mutate((d) => F.recordRecurring(ctx.store, d, idp(params), body)));
route('POST', '/recurring/:id/skip', async ({ params, body }) => { await mutate((d) => F.skipRecurring(d, idp(params), body)); return { ok: true }; });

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
    overdueCount: stmts.filter((v) => v.status === 'overdue').length, reminders: buildReminders(s, ctx.store.data.todos, t),
    pinnedNotes: sortBy(ctx.store.data.notes.filter((n) => n.pinned), [(n) => n.updatedAt, 'desc']).map(noteOut), recurringDue: dueTemplates(ctx.store.data.recurring, t, s.settings.dueSoonDays).map((x) => recurOut(x.template, t)).map((r, i) => ({ ...r, level: r.overdue ? 'overdue' : 'soon' })),
    accounts: accountBalances(s, D.endOfMonth(first), { from: first }), openingReview: openingReview(ctx.store.data), budgets: rep.budgets, todosToday: pending, recent: recent.map((x) => toDto(s, x, map, refunds)) };
});
// ---- what-if planner: drafts only; nothing here touches transactions, balances, budgets, dues or reports ----
const nowIso = () => new Date(ctx.clock.now()).toISOString();
route('GET', '/planner/starting', () => { const b = startingBalances(snapshot(), today()); return { ...b, asOf: nowIso() }; });
route('GET', '/plans', () => sortBy(ctx.store.data.plans, [(p) => p.updatedAt, 'desc']).map((p) => { const o = F.planOut(p); return { ...o, items: undefined, itemCount: p.items.length }; }));
route('GET', '/plans/:id', ({ params }) => F.planDraft(ctx.store.data, idp(params)));
route('POST', '/plans', async ({ body }) => ({ id: await mutate((d) => F.createPlan(ctx.store, d, body, today(), nowIso())) }));
route('PUT', '/plans/:id', async ({ params, body }) => { await mutate((d) => F.renamePlan(d, idp(params), body, nowIso())); return { ok: true }; });
route('DELETE', '/plans/:id', async ({ params }) => { await mutate((d) => F.deletePlan(d, idp(params))); return { ok: true }; });
route('POST', '/plans/:id/items', async ({ params, body }) => ({ id: await mutate((d) => F.savePlanItem(d, idp(params), null, body, nowIso())) }));
route('PUT', '/plans/:id/items/:itemId', async ({ params, body }) => ({ id: await mutate((d) => F.savePlanItem(d, idp(params), Number(params.itemId), body, nowIso())) }));
route('DELETE', '/plans/:id/items/:itemId', async ({ params }) => { await mutate((d) => F.deletePlanItem(d, idp(params), Number(params.itemId), nowIso())); return { ok: true }; });
// Every reminder in ONE list for the notification bell: card bills, bill / EMI due dates, timed tasks (same rules as the dashboard cards) and recurring items that are due.
route('GET', '/notifications', () => {
  const s = snapshot(), t = today(), data = ctx.store.data;
  const base = buildReminders(s, data.todos, t).map((r) => ({ ...r, uid: r.kind + ':' + r.id }));
  const recurring = dueTemplates(data.recurring, t, s.settings.dueSoonDays).map((x) => recurOut(x.template, t)).map((r) => ({ kind: 'recurring', uid: 'recurring:' + r.id, id: r.id, title: r.name, date: r.nextDate, time: '', amountPaise: r.amountPaise,
    level: r.overdue ? 'overdue' : 'soon', daysLeft: D.diffDays(r.nextDate, t), recurring: r }));
  return sortBy([...base, ...recurring], (r) => (r.level === 'overdue' ? 0 : 1), (r) => r.date, (r) => r.time || '99:99');
});
// the records and calculations behind every dashboard summary card for one month (same functions as the cards)
route('GET', '/dashboard/details', ({ q }) => { const month = q.get('month') && D.isMonth(q.get('month')) ? q.get('month') : D.monthKey(today()); return monthDetails(snapshot(), month, today()); });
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
