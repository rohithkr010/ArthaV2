// In-browser test runner (no build tools needed). Open tests/index.html over http://localhost to run; results are also on window.__results.
import * as D from '../js/core/dates.js';
import * as Money from '../js/core/money.js';
import { cycleFor, dueDate, statementDate, validateConfig } from '../js/core/billing.js';
import * as local from '../js/local/app.js';
import { reportFor } from '../js/local/app.js';
import { buildXlsx } from '../js/export/xlsx.js';
import { reportHtml } from '../js/export/pdf.js';
import { deleteDatabase, Store } from '../js/local/store.js';

const tests = []; const test = (name, fn) => tests.push({ name, fn });
const eq = (a, b, msg = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)} but got ${JSON.stringify(a)}`); };
const truthy = (v, msg = 'expected truthy') => { if (!v) throw new Error(msg); };
const rejects = async (p, status, msg = '') => {
  try { await p; } catch (e) { if (status && e.status !== status && e.code !== status) throw new Error(`${msg} wrong error ${e.status}/${e.code}: ${e.message}`); return e; }
  throw new Error(`${msg} expected an error`);
};
const rs = (n) => Math.round(n * 100);

let seq = 0; const created = [];
/** Fresh isolated database + signed-in account with a controllable clock. */
async function fresh(today = '2026-12-12') {
  const name = `artha-test-${Date.now()}-${seq++}`; created.push(name);
  await local.init({ dbName: name });
  local.ctx.clock.today = () => today; local.ctx.clock.now = () => Date.parse(today + 'T06:00:00Z');
  const call = (m, p, b) => local.handle(m, p, b);
  await call('POST', '/auth/register', { username: 'asha', displayName: 'Asha', pin: '482915' });
  const boot = await call('GET', '/bootstrap');
  const id = (list, n) => list.find((x) => x.name === n).id;
  const k = { boot, call, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p),
    cat: (n) => id(boot.categories, n), sub: (n) => id(boot.subCategories, n), pm: (n) => id(boot.paymentMethods, n) };
  k.card = async (n, sd, dd, off) => { await k.post('/cards', { name: n, bank: 'Bank', statementDay: sd, dueDay: dd, dueMonthOffset: off }); return (await k.get('/bootstrap')).paymentMethods.find((p) => p.name === n).id; };
  k.exp = (date, paise, pm, cat = 'Food', sub, extra = {}) => k.post('/transactions', { type: 'expense', date, amountPaise: paise, categoryId: k.cat(cat), subCategoryId: sub ? k.sub(sub) : null, paymentMethodId: pm, description: 'x', ...extra });
  k.inc = (date, paise) => k.post('/transactions', { type: 'income', date, amountPaise: paise, source: 'Salary', paymentMethodId: k.pm('Personal Bank Account'), description: 'Pay' });
  k.dash = (m = D.monthKey(today)) => k.get('/dashboard?month=' + m);
  return k;
}

// ===================== billing cycle engine =====================
const card = (sd, dd, off) => ({ id: 1, statementDay: sd, dueDay: dd, dueMonthOffset: off });
test('Example 1: statement ending Dec 2, 2026 is payable Dec 20, 2026 (same month)', () => {
  const c = cycleFor(card(2, 20, 0), '2026-12-02'); eq(c.end, '2026-12-02'); eq(c.due, '2026-12-20'); eq(c.start, '2026-11-03');
});
test('Example 2: statement ending Dec 22, 2026 is payable Jan 5, 2027 (following month)', () => {
  const c = cycleFor(card(22, 5, 1), '2026-12-10'); eq(c.end, '2026-12-22'); eq(c.due, '2027-01-05'); eq(c.start, '2026-11-23');
});
test('a transaction ON the statement date belongs to that cycle; the next day starts a new one', () => {
  eq(cycleFor(card(22, 5, 1), '2026-12-22').end, '2026-12-22'); eq(cycleFor(card(22, 5, 1), '2026-12-23').end, '2027-01-22');
});
test('month-end days clamp: 31st in February, leap years, December to January', () => {
  const c = card(31, 31, 1);
  eq(statementDate(c, 2026, 2), '2026-02-28'); eq(statementDate(c, 2028, 2), '2028-02-29'); eq(dueDate(c, '2026-01-31'), '2026-02-28');
  eq(dueDate(c, '2027-12-31'), '2028-01-31'); eq(dueDate(card(15, 31, 1), '2028-01-15'), '2028-02-29'); eq(cycleFor(card(30, 10, 1), '2026-02-15').end, '2026-02-28');
});
test('card configuration validation', () => {
  truthy(validateConfig(20, 5, 0), 'same-month due before statement'); eq(validateConfig(2, 20, 0), null); eq(validateConfig(22, 5, 1), null); truthy(validateConfig(0, 5, 1)); truthy(validateConfig(5, 5, 2));
});
test('date helpers', () => {
  eq(D.addMonths('2026-01-31', 1), '2026-02-28'); eq(D.addMonths('2026-12-01', 1), '2027-01-01'); eq(D.addMonths('2026-01-15', -2), '2025-11-15');
  eq(D.mondayOf('2026-12-13'), '2026-12-07'); eq(D.todayIst(Date.parse('2026-12-31T20:00:00Z')), '2027-01-01');
});
test('money: parsing and Indian digit grouping', () => {
  eq(Money.tryParseRupees('₹1,234.5'), 123450); eq(Money.tryParseRupees('10.005'), null); eq(Money.format(12345678), '₹1,23,456.78'); eq(Money.format(-50000), '-₹500.00'); eq(Money.format(5), '₹0.05');
});

// ===================== balances (the spec examples) =====================
test('Example 3: multiple cards -> current month ₹8,000, next month ₹14,000 (grouped by due month)', async () => {
  const k = await fresh('2026-12-12');
  const a = await k.card('A', 2, 20, 0), b = await k.card('B', 22, 2, 1), c = await k.card('C', 22, 5, 1), d = await k.card('D', 28, 14, 1), e = await k.card('E', 28, 16, 1);
  await k.exp('2026-11-20', rs(8000), a); await k.exp('2026-11-25', rs(3000), b); await k.exp('2026-11-26', rs(5000), c); await k.exp('2026-12-01', rs(2000), d); await k.exp('2026-12-01', rs(4000), e);
  const s = (await k.dash()).summary; eq(s.currentMonthDues, rs(8000), 'current'); eq(s.nextMonthDues, rs(14000), 'next');
});
test('balance example: ₹48,000 / ₹40,000 / ₹26,000, and unchanged availability after paying the ₹8,000 bill', async () => {
  const k = await fresh('2026-12-12');
  await k.put('/opening-balance', { amountPaise: 0, effectiveMonth: '2026-12' });
  const a = await k.card('A', 2, 20, 0), b = await k.card('B', 22, 5, 1);
  await k.inc('2026-12-01', rs(60000)); await k.exp('2026-12-03', rs(12000), k.pm('Personal Bank Account'));
  await k.exp('2026-11-20', rs(8000), a); await k.exp('2026-12-04', rs(14000), b);
  let bal = (await k.dash()).balance;
  eq([bal.actualCashPaise, bal.currentAvailablePaise, bal.estimatedFuturePaise], [rs(48000), rs(40000), rs(26000)]);
  const st = (await k.get('/statements')).sections.currentMonth.find((v) => v.dueDate === '2026-12-20');
  await k.post(`/statements/${st.key}/payments`, { amountPaise: rs(8000), date: '2026-12-10', fromPaymentMethodId: k.pm('Personal Bank Account') });
  bal = (await k.dash()).balance;
  eq([bal.actualCashPaise, bal.currentAvailablePaise, bal.estimatedFuturePaise], [rs(40000), rs(40000), rs(26000)], 'after payment');
});
test('a card purchase is spending on its date but a bill payment is never an expense', async () => {
  const k = await fresh(); const a = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(500), a);
  eq((await k.dash('2026-11')).summary.grossExpenses, rs(500)); eq((await k.dash('2026-12')).summary.grossExpenses, 0);
  const st = (await k.get('/statements')).sections.currentMonth[0];
  await k.post(`/statements/${st.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: k.pm('Cash') });
  eq((await k.dash('2026-12')).summary.grossExpenses, 0, 'payment must not count as spending');
});
test('closing cash carries into the next month; unpaid dues are kept (overdue counted once)', async () => {
  const k = await fresh('2027-01-20'); await k.put('/opening-balance', { amountPaise: rs(1000), effectiveMonth: '2026-11' });
  await k.inc('2026-11-05', rs(5000)); await k.exp('2026-11-06', rs(200), k.pm('Cash'));
  const a = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(700), a);
  const nov = (await k.dash('2026-11')).balance, dec = (await k.dash('2026-12')).balance, jan = (await k.dash('2027-01')).balance;
  eq(nov.actualCashPaise, rs(5800)); eq(dec.openingCashPaise, rs(5800)); eq(jan.openingCashPaise, rs(5800));
  eq(dec.currentMonthDuesPaise, rs(700), 'due in Dec'); eq(jan.currentMonthDuesPaise, 0); eq(jan.overdueDuesPaise, rs(700), 'carried as overdue, once'); eq(jan.currentAvailablePaise, rs(5100));
});
test('overdue statements are never auto-marked paid', async () => {
  const k = await fresh('2027-03-01'); const a = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(700), a);
  const s = await k.get('/statements'); eq(s.sections.overdue.length, 1); eq(s.sections.overdue[0].status, 'overdue'); eq(s.sections.completed.length, 0);
});
test('negative balances are shown accurately', async () => {
  const k = await fresh(); await k.exp('2026-12-05', rs(300), k.pm('Cash')); eq((await k.dash()).balance.actualCashPaise, -rs(300));
});

// ===================== refunds =====================
test('direct refund: partial, full, over-limit rejected; increases cash, reduces net expense, is not income', async () => {
  const k = await fresh(); const e = (await k.exp('2026-12-05', rs(1000), k.pm('Cash'))).id;
  await k.post('/transactions', { type: 'refund', date: '2026-12-06', amountPaise: rs(600), linkedTxnId: e });
  await rejects(k.post('/transactions', { type: 'refund', date: '2026-12-07', amountPaise: rs(500), linkedTxnId: e }), 'refund_exceeds');
  await k.post('/transactions', { type: 'refund', date: '2026-12-07', amountPaise: rs(400), linkedTxnId: e });
  const d = await k.dash(); eq(d.summary.netExpenses, 0); eq(d.summary.income, 0); eq(d.balance.actualCashPaise, 0);
  await rejects(k.del('/transactions/' + e), 'has_refunds');
});
test('card refund after the statement was paid carries as credit without rewriting the historical payment', async () => {
  const k = await fresh('2026-12-25'); const a = await k.card('A', 2, 20, 0); const e = (await k.exp('2026-11-20', rs(1000), a)).id;
  const first = await k.get('/statements'); const st = [...first.sections.overdue, ...first.sections.currentMonth][0];
  await k.post(`/statements/${st.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: k.pm('Cash') });
  await k.post('/transactions', { type: 'refund', date: '2026-12-15', amountPaise: rs(300), linkedTxnId: e });
  const all = await k.get('/statements'); const paid = all.sections.completed.find((v) => v.statementDate === '2026-12-02');
  eq(paid.paidPaise, rs(1000), 'historical payment untouched'); eq(paid.amountPaise, rs(1000));
  const pays = await k.get('/payments'); eq(pays.length, 1); eq(pays[0].amountPaise, rs(1000));
  const later = [...all.sections.currentMonth, ...all.sections.nextMonth, ...all.sections.future, ...all.sections.overdue];
  const credit = later.find((v) => v.creditCarriedOutPaise === rs(300)); truthy(credit, 'refund credit carried forward to a later cycle'); eq(credit.amountPaise, 0, 'nothing owed on that cycle');
});
test('card refund within an open statement reduces what is owed', async () => {
  const k = await fresh(); const a = await k.card('A', 2, 20, 0); const e = (await k.exp('2026-11-20', rs(1000), a)).id;
  await k.post('/transactions', { type: 'refund', date: '2026-12-01', amountPaise: rs(250), linkedTxnId: e });
  eq((await k.dash()).summary.currentMonthDues, rs(750));
});
test('refund keeps category of the original expense and reduces category net', async () => {
  const k = await fresh(); const e = (await k.exp('2026-12-05', rs(1000), k.pm('Cash'), 'Food', 'Swiggy')).id;
  await k.post('/transactions', { type: 'refund', date: '2026-12-06', amountPaise: rs(250), linkedTxnId: e });
  const r = await k.get('/reports?from=2026-12-01&to=2026-12-31'); const food = r.categories.find((c) => c.name === 'Food'); eq([food.gross, food.refund, food.net], [rs(1000), rs(250), rs(750)]);
});

// ===================== transactions, masters, validation =====================
test('category / sub-category validation, edit, delete and duplicate protection', async () => {
  const k = await fresh();
  await rejects(k.exp('2026-12-05', 100, k.pm('Cash'), 'Food', 'Metro'), 'invalid_subcategory');
  const rq = { clientRequestId: 'r1' }; const a = await k.exp('2026-12-05', 100, k.pm('Cash'), 'Food', 'Swiggy', rq), b = await k.exp('2026-12-05', 100, k.pm('Cash'), 'Food', 'Swiggy', rq);
  eq(a.id, b.id); eq(b.duplicate, true); eq((await k.get('/transactions')).total, 1);
  await k.put('/transactions/' + a.id, { date: '2026-12-05', amountPaise: 250, categoryId: k.cat('Transport'), subCategoryId: k.sub('Metro'), paymentMethodId: k.pm('Cash'), description: 'm' });
  eq((await k.get('/transactions/' + a.id)).transaction.category, 'Transport');
  await k.del('/transactions/' + a.id); await rejects(k.get('/transactions/' + a.id), 404);
});
test('invalid input is rejected', async () => {
  const k = await fresh();
  for (const amt of [0, -5, 1.5, null]) await rejects(k.exp('2026-12-05', amt, k.pm('Cash')), 400, 'amount ' + amt);
  await rejects(k.exp('bad-date', 100, k.pm('Cash')), 400); await rejects(k.exp('2026-02-30', 100, k.pm('Cash')), 400);
  await rejects(k.post('/transactions', { type: 'income', date: '2026-12-05', amountPaise: 100, source: '', paymentMethodId: k.pm('Cash') }), 400);
});
test('deactivating a master keeps history but blocks new use; credit-card methods only via the card master', async () => {
  const k = await fresh(); const t = await k.exp('2026-12-05', 100, k.pm('Cash'), 'Others', 'Miscellaneous');
  await k.put('/categories/' + k.cat('Others'), { name: 'Others', active: false });
  eq((await k.get('/transactions/' + t.id)).transaction.category, 'Others'); await rejects(k.exp('2026-12-06', 100, k.pm('Cash'), 'Others'), 400);
  await rejects(k.post('/payment-methods', { name: 'My Card', type: 'credit_card' }), 400);
  await k.post('/categories', { name: 'Pets', icon: '🐶', color: '#112233' }); await rejects(k.post('/categories', { name: 'Pets' }), 409);
});
test('transfers between own accounts are neither income nor expense', async () => {
  const k = await fresh(); await k.post('/transactions', { type: 'transfer', date: '2026-12-02', amountPaise: rs(100), paymentMethodId: k.pm('Personal Bank Account'), toPaymentMethodId: k.pm('Cash') });
  const s = (await k.dash()).summary; eq([s.income, s.grossExpenses], [0, 0]);
  await rejects(k.post('/transactions', { type: 'transfer', date: '2026-12-02', amountPaise: 1, paymentMethodId: k.pm('Cash'), toPaymentMethodId: k.pm('Cash') }), 400);
});
test('statement payment: idempotent, no overpay, no future date, correctable and deletable', async () => {
  const k = await fresh(); const a = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(800), a);
  const st = (await k.get('/statements')).sections.currentMonth[0]; const body = { amountPaise: rs(500), date: '2026-12-10', fromPaymentMethodId: k.pm('Cash'), clientRequestId: 'p1' };
  const p1 = await k.post(`/statements/${st.key}/payments`, body), p2 = await k.post(`/statements/${st.key}/payments`, body); eq(p1.id, p2.id); eq((await k.get('/payments')).length, 1);
  await rejects(k.post(`/statements/${st.key}/payments`, { amountPaise: rs(301), date: '2026-12-10', fromPaymentMethodId: k.pm('Cash') }), 'overpay');
  await rejects(k.post(`/statements/${st.key}/payments`, { amountPaise: rs(100), date: '2026-12-20', fromPaymentMethodId: k.pm('Cash') }), 400);
  await k.put('/payments/' + p1.id, { amountPaise: rs(800), date: '2026-12-11' }); eq((await k.get('/payments'))[0].amountPaise, rs(800));
  await k.del('/payments/' + p1.id); eq((await k.get('/payments')).length, 0);
});
test('unbilled statements cannot be paid; manual statement correction works and is flagged', async () => {
  const k = await fresh(); const b = await k.card('B', 22, 5, 1); await k.exp('2026-12-04', rs(900), b);
  const st = (await k.get('/statements')).sections.nextMonth[0]; eq(st.basis, 'estimated');
  await rejects(k.post(`/statements/${st.key}/payments`, { date: '2026-12-12', fromPaymentMethodId: k.pm('Cash') }), 'not_billed');
  await k.put(`/statements/${st.key}`, { amountPaise: rs(950), dueDate: '2027-01-06', confirmed: true });
  const v = (await k.get('/statements')).sections.nextMonth[0]; eq([v.amountPaise, v.dueDate, v.manualOverride], [rs(950), '2027-01-06', true]);
});
test('changing a card configuration does not rewrite frozen (billed) statements', async () => {
  const k = await fresh(); const a = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(500), a);
  eq((await k.get('/statements')).sections.currentMonth[0].dueDate, '2026-12-20');
  const cardId = (await k.get('/bootstrap')).cards[0].id; await k.put('/cards/' + cardId, { statementDay: 5, dueDay: 25 });
  const after = await k.get('/statements'); const same = [...after.sections.currentMonth, ...after.sections.overdue].find((v) => v.statementDate === '2026-12-02'); eq(same.dueDate, '2026-12-20', 'old statement frozen');
});

// ===================== budgets =====================
test('budgets: overall/category/sub-category, no double counting, bill payments excluded', async () => {
  const k = await fresh(); const food = k.cat('Food');
  await k.put('/budgets', { month: '2026-12', scope: 'overall', amountPaise: rs(10000) }); await k.put('/budgets', { month: '2026-12', scope: 'category', categoryId: food, amountPaise: rs(3000) });
  await k.put('/budgets', { month: '2026-12', scope: 'subcategory', subCategoryId: k.sub('Swiggy'), amountPaise: rs(1000) });
  await k.exp('2026-12-05', rs(2000), k.pm('Cash'), 'Food', 'Swiggy'); await k.exp('2026-12-06', rs(1500), k.pm('Cash'), 'Food');
  const a = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(900), a);
  const st = (await k.get('/statements')).sections.currentMonth[0]; await k.post(`/statements/${st.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: k.pm('Cash') });
  const lines = (await k.get('/budgets?month=2026-12')).lines; const by = (s) => lines.find((l) => l.scope === s);
  eq(by('overall').actualPaise, rs(3500)); eq(by('category').actualPaise, rs(3500)); eq(by('category').exceededPaise, rs(500)); eq(by('category').level, 'over');
  eq(by('subcategory').actualPaise, rs(2000)); eq(by('subcategory').level, 'over');
  eq((await k.post('/budgets/copy', { fromMonth: '2026-12', toMonth: '2027-01' })).copied, 3); eq((await k.post('/budgets/copy', { fromMonth: '2026-12', toMonth: '2027-01' })).copied, 0);
});

// ===================== reports =====================
test('report filters scope spending; balances stay account-level; dashboard equals report for the same month', async () => {
  const k = await fresh(); await k.inc('2026-12-01', rs(5000)); await k.exp('2026-12-05', rs(100), k.pm('Cash'), 'Food', 'Swiggy'); await k.exp('2026-12-06', rs(40), k.pm('Cash'), 'Transport', 'Metro');
  const all = await k.get('/reports?from=2026-12-01&to=2026-12-31'), f = await k.get(`/reports?from=2026-12-01&to=2026-12-31&categoryId=${k.cat('Food')}`);
  eq(all.summary.grossExpenses, rs(140)); eq(f.summary.grossExpenses, rs(100)); eq(f.transactions.filter((t) => t.type === 'expense').length, 1);
  eq(f.summary.income, all.summary.income, 'income unfiltered'); eq(f.summary.actualCashBalance, all.summary.actualCashBalance);
  eq((await k.dash()).summary.grossExpenses, all.summary.grossExpenses);
  const w = await k.get('/reports?from=2026-12-01&to=2026-12-31&granularity=week'); eq(w.trend.reduce((a, t) => a + t.net, 0), rs(140));
});
test('spending reports use transaction dates; cash-flow uses payment dates', async () => {
  const k = await fresh(); const a = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(600), a);
  const st = (await k.get('/statements')).sections.currentMonth[0]; await k.post(`/statements/${st.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: k.pm('Cash') });
  const nov = await k.get('/reports?from=2026-11-01&to=2026-11-30'), dec = await k.get('/reports?from=2026-12-01&to=2026-12-31');
  eq(nov.summary.grossExpenses, rs(600)); eq(dec.summary.grossExpenses, 0); eq(nov.cashFlow.reduce((x, c) => x + c.outflow, 0), 0); eq(dec.cashFlow.reduce((x, c) => x + c.outflow, 0), rs(600));
});

// ===================== screen lock & authentication =====================
test('nothing is readable before sign-in; a locked app returns 423; the PIN is never stored raw', async () => {
  const k = await fresh(); await k.post('/auth/lock');
  for (const p of ['/bootstrap', '/transactions', '/dashboard', '/reports', '/todos']) await rejects(k.get(p), 423, p);
  await rejects(k.post('/auth/unlock', { pin: '000999' }), 401); await k.post('/auth/unlock', { pin: '482915' }); await k.get('/bootstrap');
  await k.post('/auth/logout'); for (const p of ['/bootstrap', '/transactions']) await rejects(k.get(p), 401, p);
  truthy(!JSON.stringify(local.ctx.store.data.auth).includes('482915'), 'raw PIN stored'); truthy(local.ctx.store.data.auth.hash.length > 30);
});
test('inactivity auto-lock', async () => {
  const k = await fresh(); await k.post('/auth/settings', { lockTimeoutSeconds: 60 }); const t0 = local.ctx.clock.now();
  local.ctx.clock.now = () => t0 + 61_000; await rejects(k.get('/transactions'), 423); await k.post('/auth/unlock', { pin: '482915' }); await k.get('/transactions');
  local.ctx.clock.now = () => t0 + 61_000 + 30_000; await k.get('/transactions');
});
test('weak PINs rejected; 5 wrong PINs lock the account out (even the right PIN) until the delay passes', async () => {
  const name = `artha-test-${Date.now()}-w`; created.push(name); await local.init({ dbName: name }); const H = local.handle;
  for (const pin of ['1234', '111111', '123456', '12', 'abcd12']) await rejects(H('POST', '/auth/register', { username: 'asha', displayName: 'A', pin }), 400, pin);
  await H('POST', '/auth/register', { username: 'asha', displayName: 'A', pin: '482915' }); await H('POST', '/auth/logout');
  for (let i = 0; i < 5; i++) await rejects(H('POST', '/auth/login', { username: 'asha', pin: '000999' }), 401);
  await rejects(H('POST', '/auth/login', { username: 'asha', pin: '482915' }), 429);
  const t0 = Date.now(); local.ctx.clock.now = () => t0 + 2 * 3600_000; await H('POST', '/auth/login', { username: 'asha', pin: '482915' }); local.ctx.clock.now = () => Date.now();
});
test('change PIN, and one-time recovery code', async () => {
  const name = `artha-test-${Date.now()}-r`; created.push(name); await local.init({ dbName: name }); const H = local.handle;
  const reg = await H('POST', '/auth/register', { username: 'asha', displayName: 'A', pin: '482915' }); const code = reg.recoveryCode; truthy(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(code), 'code format');
  await rejects(H('POST', '/auth/pin/change', { currentPin: '999888', newPin: '739104' }), 401); await H('POST', '/auth/pin/change', { currentPin: '482915', newPin: '739104' });
  await H('POST', '/auth/logout'); await rejects(H('POST', '/auth/login', { username: 'asha', pin: '482915' }), 401); await H('POST', '/auth/login', { username: 'asha', pin: '739104' });
  const r = await H('POST', '/auth/recover', { username: 'asha', recoveryCode: code, newPin: '205837' }); truthy(r.recoveryCode !== code);
  await rejects(H('POST', '/auth/recover', { username: 'asha', recoveryCode: code, newPin: '846213' }), 401); await H('POST', '/auth/login', { username: 'asha', pin: '205837' });
});
test('data survives a restart (persistence) and a failed save is rolled back', async () => {
  const k = await fresh(); await k.exp('2026-12-05', 777, k.pm('Cash')); const name = local.ctx.store.name;
  local.ctx.store.close(); const again = await Store.open(name); eq(again.data.txns.length, 1); eq(again.data.txns[0].amountPaise, 777); again.close();
  await local.init({ dbName: name }); local.ctx.clock.today = () => '2026-12-12'; await local.handle('POST', '/auth/login', { username: 'asha', pin: '482915' });
  await rejects(local.handle('POST', '/transactions', { type: 'expense', date: '2026-12-05', amountPaise: 5, categoryId: 9999, paymentMethodId: 1 }), 400); eq(local.ctx.store.data.txns.length, 1, 'rolled back');
});

// ===================== to-do =====================
test('to-do: add, edit, complete, delete; today shows on the dashboard and never affects balances', async () => {
  const k = await fresh(); const before = JSON.stringify((await k.dash()).balance);
  const t = await k.post('/todos', { date: '2026-12-12', title: 'Pay rent', description: 'd', priority: 1 }); await rejects(k.post('/todos', { date: '2026-12-12', title: '  ' }), 400);
  await k.put('/todos/' + t.id, { title: 'Pay rent now', priority: 3 }); eq((await k.dash()).todosToday.length, 1);
  await k.post('/todos', { date: '2026-12-13', title: 'Tomorrow' }); eq((await k.get('/todos?from=2026-12-13&to=2026-12-13')).length, 1);
  await k.put('/todos/' + t.id, { done: true }); eq((await k.dash()).todosToday.length, 0); eq(JSON.stringify((await k.dash()).balance), before);
  await k.del('/todos/' + t.id); eq((await k.get('/todos?from=2026-12-12&to=2026-12-12')).length, 0);
});

// ===================== exports =====================
async function unzip(blob) { // reads the store-only zip we write
  const buf = new Uint8Array(await blob.arrayBuffer()), dv = new DataView(buf.buffer), files = {}; const eocd = buf.length - 22;
  const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true); const dec = new TextDecoder();
  for (let i = 0; i < n; i++) {
    const size = dv.getUint32(p + 24, true), nl = dv.getUint16(p + 28, true), off = dv.getUint32(p + 42, true), name = dec.decode(buf.slice(p + 46, p + 46 + nl)), lnl = dv.getUint16(off + 26, true);
    files[name] = dec.decode(buf.slice(off + 30 + lnl, off + 30 + lnl + size)); p += 46 + nl;
  }
  return files;
}
const xml = (s) => { const d = new DOMParser().parseFromString(s, 'application/xml'); if (d.querySelector('parsererror')) throw new Error('XML not well-formed: ' + d.querySelector('parsererror').textContent.slice(0, 200)); return d; };
async function seededExport(kind = 'complete') {
  const k = await fresh(); await k.inc('2026-12-01', rs(6000)); const pmA = await k.card('Card A', 2, 20, 0); const cash = k.pm('Cash');
  await k.exp('2026-12-03', rs(500), cash, 'Food', 'Swiggy'); await k.exp('2026-12-04', rs(300), cash, 'Food', 'Swiggy'); await k.exp('2026-12-05', rs(1500), pmA, 'Food', 'Restaurants');
  await k.exp('2026-12-06', rs(80), cash, 'Transport', 'Metro', { description: '=HYPERLINK("http://evil","x")', notes: "+cmd|' /C calc'!A0" });
  const r = reportFor(`from=2026-12-01&to=2026-12-31&kind=${kind}`); const blob = await buildXlsx(r.report, r.snapshot, r.kind);
  const files = await unzip(blob); const sheets = [...xml(files['xl/workbook.xml']).querySelectorAll('sheet')].map((s, i) => ({ name: s.getAttribute('name'), xml: files[`xl/worksheets/sheet${i + 1}.xml`] }));
  return { k, r, blob, files, sheets, sheet: (n) => xml(sheets.find((s) => s.name === n).xml) };
}
const cells = (doc) => [...doc.querySelectorAll('c')].map((c) => ({ ref: c.getAttribute('r'), t: c.getAttribute('t'), s: c.getAttribute('s'), f: c.querySelector('f')?.textContent, v: c.querySelector('v')?.textContent, text: c.querySelector('is t')?.textContent }));
test('xlsx: valid package, required sheets incl. one per category generated from the master, unique names <= 31 chars', async () => {
  const x = await seededExport(); eq(x.blob.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); truthy(x.files['[Content_Types].xml'] && x.files['xl/styles.xml']);
  for (const f of Object.values(x.files)) xml(f);
  const names = x.sheets.map((s) => s.name);
  for (const n of ['Financial Summary', 'Category Summary', 'Sub-category Summary', 'Transaction Details', 'Credit Card Dues', 'Income Details', 'Refund Details', 'Credit Card Payments', 'Payment Method Summary', 'Budget Summary', 'Food', 'Transport']) truthy(names.includes(n), 'missing sheet ' + n);
  eq(new Set(names.map((n) => n.toLowerCase())).size, names.length); truthy(names.every((n) => n.length <= 31));
  const s = await seededExport('summary'); truthy(s.sheets.length === 1 && s.sheets[0].name === 'Financial Summary');
  const d = await seededExport('detailed'); truthy(d.sheets.some((x2) => x2.name === 'Transaction Details') && !d.sheets.some((x2) => x2.name === 'Food'));
});
test('xlsx: native numbers and dates, frozen header, auto-filter, conditional formatting, and user text can never be a formula', async () => {
  const x = await seededExport(); const doc = x.sheet('Transaction Details'), cs = cells(doc);
  truthy(doc.querySelector('pane[state="frozen"]'), 'frozen'); truthy(doc.querySelector('autoFilter'), 'autofilter'); truthy(doc.querySelectorAll('conditionalFormatting').length >= 1, 'cond. format');
  const get = (ref) => cs.find((c) => c.ref === ref);
  eq(get('B5').t, null, 'date is numeric'); truthy(Number(get('B5').v) > 40000, 'date serial'); eq(get('I5').t, null, 'amount numeric');
  const evil = cs.find((c) => c.text && c.text.includes('HYPERLINK')); truthy(evil && evil.t === 'inlineStr' && evil.f === undefined, 'description stored as text');
  truthy(xml(x.files['xl/styles.xml']).querySelectorAll('xf[quotePrefix="1"]').length > 0, 'quote prefix style');
  for (const s of x.sheets) for (const c of cells(xml(s.xml))) if (c.f !== undefined) truthy(!/HYPERLINK|cmd\|/i.test(c.f), 'formula injection in ' + s.name);
  truthy(cs.some((c) => c.f && c.f.startsWith('SUMIF')), 'totals use formulas');
});
test('xlsx totals reconcile with the on-screen report and dashboard; sub-category subtotals are not double counted', async () => {
  const x = await seededExport(); const rep = x.r.report; const dash = await x.k.dash();
  eq(rep.summary.grossExpenses, dash.summary.grossExpenses); eq(rep.summary.grossExpenses, rs(2380));
  const val = (doc, ref) => Number(cells(doc).find((c) => c.ref === ref)?.v);
  const cat = x.sheet('Category Summary'), cc = cells(cat); const gr = cc.find((c) => c.text === 'Grand Total').ref.slice(1); eq(Math.round(val(cat, 'E' + gr) * 100), rep.summary.netExpenses);
  const sub = x.sheet('Sub-category Summary'), sc = cells(sub); const grand = sc.find((c) => c.text === 'Grand Total').ref.slice(1); eq(Math.round(val(sub, 'F' + grand) * 100), rep.summary.netExpenses, 'grand total');
  const totals = sc.filter((c) => c.ref[0] === 'A' && c.text?.endsWith(' Total') && c.text !== 'Grand Total').map((c) => c.ref.slice(1));
  eq(Math.round(totals.reduce((a, r) => a + val(sub, 'F' + r), 0) * 100), rep.summary.netExpenses, 'subtotals sum');
  truthy(sc.find((c) => c.ref === 'F' + grand).f.includes('+'), 'grand total adds the subtotal rows only');
  const sum = x.sheet('Financial Summary'); const avail = cells(sum).find((c) => c.text === 'Current available balance').ref.slice(1); eq(Math.round(val(sum, 'B' + avail) * 100), rep.summary.currentAvailable);
});
test('xlsx respects filters (category report) and sheet names are sanitised / de-duplicated', async () => {
  const x = await seededExport(); const r = reportFor(`from=2026-12-01&to=2026-12-31&kind=complete&categoryId=${x.k.cat('Food')}`);
  const files = await unzip(await buildXlsx(r.report, r.snapshot, 'complete')); const names = [...xml(files['xl/workbook.xml']).querySelectorAll('sheet')].map((s) => s.getAttribute('name'));
  truthy(names.includes('Food') && !names.includes('Transport'), 'only Food has rows'); truthy(r.report.transactions.filter((t) => t.type === 'expense').every((t) => t.category === 'Food'));
  const { safeSheetName } = await import('../js/export/xlsx.js'); const used = new Set(); const a = safeSheetName('Food/Drink: [x]*?', used), b = safeSheetName('Food/Drink: [x]*?', used);
  truthy(a !== b && !/[[\]:*?/\\]/.test(a) && b.length <= 31, a + '|' + b); truthy(safeSheetName('A'.repeat(50), new Set()).length === 31);
});
test('PDF report contains title, range, filters, summary, category and sub-category tables, charts and transactions (user text escaped)', async () => {
  const x = await seededExport(); const html = reportHtml(x.r.report);
  for (const t of ['Financial Report', '01/Dec/2026 to 31/Dec/2026', 'Filters: None', 'Financial summary', 'Category-wise breakdown', 'Sub-category-wise breakdown', 'Transaction details', 'Generated:', 'Swiggy', '₹']) truthy(html.includes(t), 'missing: ' + t);
  truthy(!html.includes('<script') && !html.includes('=HYPERLINK("http'), 'user text must be escaped'); truthy(html.includes('<svg'), 'charts');
});
test('weak PINs are rejected before the confirm step (validatePin) and strong PINs pass', async () => {
  const { validatePin } = await import('../js/local/auth.js');
  for (const bad of ['1111', '000000', '1234', '123456', '987654', '12', 'abcd']) truthy(validatePin(bad), 'should reject ' + bad);
  for (const ok of ['482915', '2468', '739104']) eq(validatePin(ok), null, ok);
});
test('to-do: optional time is validated and sorted; reminders flag overdue and soon timed tasks', async () => {
  const k = await fresh('2026-12-12'); local.ctx.clock.now = () => Date.parse('2026-12-12T08:00:00Z'); await k.post('/auth/unlock', { pin: '482915' }); // 13:30 IST (the clock jump auto-locked the app)
  await rejects(k.post('/todos', { date: '2026-12-12', title: 'x', time: '25:99' }), 400);
  await k.post('/todos', { date: '2026-12-12', title: 'Morning call', time: '09:00' });      // overdue (13:30 now)
  await k.post('/todos', { date: '2026-12-12', title: 'Evening gym', time: '18:30' });       // soon
  await k.post('/todos', { date: '2026-12-13', title: 'Tomorrow early', time: '09:00' });    // within 24h -> soon (19.5h away)
  await k.post('/todos', { date: '2026-12-13', title: 'Tomorrow late', time: '23:00' });     // > 24h away -> no reminder
  await k.post('/todos', { date: '2026-12-12', title: 'No time today' });                    // today, untimed -> soon
  await k.post('/todos', { date: '2026-12-20', title: 'Next week', time: '10:00' });         // no reminder
  const r = (await k.dash()).reminders.filter((x) => x.kind === 'todo'); const by = (t) => r.find((x) => x.title === t);
  eq(by('Morning call').level, 'overdue'); eq(by('Evening gym').level, 'soon'); eq(by('Tomorrow early').level, 'soon'); eq(by('No time today').level, 'soon');
  truthy(!by('Tomorrow late') && !by('Next week'), 'far-away tasks must not remind'); eq(r[0].title, 'Morning call', 'overdue first'); eq(by('Morning call').time, '09:00');
  const list = await k.get('/todos?from=2026-12-12&to=2026-12-12'); eq(list.map((t) => t.title), ['Morning call', 'Evening gym', 'No time today']);
  await k.put('/todos/' + list[0].id, { done: true }); truthy(!(await k.dash()).reminders.some((x) => x.title === 'Morning call'), 'completed tasks do not remind');
});
test('card bills: overdue and due-soon statements appear as reminders; paid ones disappear', async () => {
  const k = await fresh('2026-12-18'); const a = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(900), a);   // due Dec 20 = 2 days away
  let r = (await k.dash()).reminders.filter((x) => x.kind === 'card'); eq(r.length, 1); eq([r[0].level, r[0].amountPaise, r[0].date], ['soon', rs(900), '2026-12-20']);
  local.ctx.clock.today = () => '2026-12-22'; r = (await k.dash('2026-12')).reminders.filter((x) => x.kind === 'card'); eq(r[0].level, 'overdue');
  const st = (await k.get('/statements')).sections.overdue[0]; await k.post(`/statements/${st.key}/payments`, { date: '2026-12-22', fromPaymentMethodId: k.pm('Cash') });
  eq((await k.dash('2026-12')).reminders.filter((x) => x.kind === 'card').length, 0);
});
test('bills with a due date: master switch controls the field; the latest payment decides the reminder', async () => {
  const k = await fresh('2026-12-12'); const cash = k.pm('Cash');
  const emi = (await k.get('/bootstrap')).subCategories.find((s) => s.name === 'EMI'); eq(emi.trackDue, true, 'EMI is tracked by default'); truthy(!(await k.get('/bootstrap')).subCategories.find((s) => s.name === 'Swiggy').trackDue);
  await k.exp('2026-11-12', rs(5000), cash, 'Financial', 'EMI', { description: 'Home loan EMI', billDueDate: '2026-12-10' });   // 2 days overdue
  let r = (await k.dash()).reminders.filter((x) => x.kind === 'bill'); eq(r.length, 1); eq([r[0].title, r[0].level, r[0].amountPaise], ['Home loan EMI', 'overdue', rs(5000)]);
  await k.exp('2026-12-11', rs(5000), cash, 'Financial', 'EMI', { description: 'Home loan EMI', billDueDate: '2027-01-10' });   // paid; next due is far away
  eq((await k.dash()).reminders.filter((x) => x.kind === 'bill').length, 0, 'next EMI is a month away');
  await k.exp('2026-12-12', rs(100), cash, 'Financial', 'Insurance', { description: 'Premium', billDueDate: '2026-12-15' });
  r = (await k.dash()).reminders.filter((x) => x.kind === 'bill'); eq(r.map((x) => x.title), ['Premium']); eq(r[0].level, 'soon');
  await k.exp('2026-12-12', rs(100), cash, 'Financial', 'Insurance', { description: 'Premium paid again' });                   // latest has no due date -> reminder cleared
  eq((await k.dash()).reminders.filter((x) => x.kind === 'bill').length, 0);
  await rejects(k.exp('2026-12-12', 100, cash, 'Food', 'Swiggy', { billDueDate: 'nope' }), 400);
  await k.put('/subcategories/' + k.sub('Swiggy'), { trackDue: true }); eq((await k.get('/bootstrap')).subCategories.find((s) => s.name === 'Swiggy').trackDue, true);
  const t = (await k.get('/transactions')).items.find((x) => x.description === 'Home loan EMI'); eq(typeof t.billDueDate, 'string', 'due date is returned with the transaction');
});
test('dates are displayed as dd/MMM/yyyy', async () => {
  const U = await import('../js/views/../util.js'); eq(U.fdate('2026-07-22'), '22/Jul/2026'); eq(U.fdateShort('2026-07-05'), '05/Jul'); eq(U.ftime('14:05'), '2:05 PM'); eq(U.ftime('00:30'), '12:30 AM');
  eq(D.fmt('2026-07-22'), '22/Jul/2026');
});
test('every screen module loads (no syntax or import errors)', async () => {
  for (const f of ['app', 'forms', 'ui', 'util', 'state', 'api', 'backup', 'webauthn', 'charts', 'views/auth', 'views/dashboard', 'views/transactions', 'views/cards', 'views/budgets', 'views/reports', 'views/todos', 'views/master', 'views/settings']) {
    try { await import('../js/' + f + '.js'); } catch (e) { throw new Error(f + ': ' + e.message); }
  }
});
test('backup folder: latest file is overwritten, once per day; permission is respected', async () => {
  const B = await import('../js/backup.js'); const k = await fresh('2026-12-12'); await k.exp('2026-12-05', 4242, k.pm('Cash')); localStorage.removeItem('artha.lastBackup.' + local.ctx.store.name);
  const files = {}, mkDir = (perm) => ({ name: 'Artha Backups', queryPermission: async () => perm, requestPermission: async () => perm,
    getFileHandle: async (n) => ({ createWritable: async () => ({ write: async (t) => { files[n] = t; }, close: async () => {} }) }) });
  truthy(B.backupDue(), 'due on the first sign-in of the day');
  eq(await B.writeBackupToFolder({ dir: mkDir('denied') }), 'permission'); eq(Object.keys(files).length, 0, 'nothing written without permission'); truthy(B.backupDue(), 'still due');
  eq(await B.writeBackupToFolder({ dir: mkDir('granted') }), 'saved'); const j = JSON.parse(files[B.FILE_LATEST]); eq(j.app, 'artha'); eq(j.data.txns.length, 1); eq(j.data.txns[0].amountPaise, 4242);
  truthy(!B.backupDue(), 'not due again the same day'); eq(B.lastBackupDate(), '2026-12-12');
  local.ctx.clock.today = () => '2026-12-13'; truthy(B.backupDue(), 'due again the next day'); await k.exp('2026-12-13', 100, k.pm('Cash'));
  await B.writeBackupToFolder({ dir: mkDir('granted') }); eq(JSON.parse(files[B.FILE_LATEST]).data.txns.length, 2, 'same file now holds the latest data');
  localStorage.removeItem('artha.lastBackup.' + local.ctx.store.name);
});
test('sign-up: the recovery code is prepared first and the account is created with that exact code', async () => {
  const name = `artha-test-${Date.now()}-p`; created.push(name); await local.init({ dbName: name }); const H = local.handle;
  const prep = await H('POST', '/auth/prepare-register'); truthy(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(prep.recoveryCode)); truthy(!local.ctx.auth.hasProfile(), 'no account before the code is saved');
  const reg = await H('POST', '/auth/register', { username: 'asha', displayName: 'A', pin: '482915', recoveryCode: prep.recoveryCode }); eq(reg.recoveryCode, prep.recoveryCode);
  await H('POST', '/auth/logout'); await H('POST', '/auth/recover', { username: 'asha', recoveryCode: prep.recoveryCode, newPin: '205837' });
  await rejects(H('POST', '/auth/prepare-register'), 403);
});
test('PIN length is remembered (new accounts, old accounts after one sign-in, PIN change) so the keypad can sign in by itself', async () => {
  const name = `artha-test-${Date.now()}-l`; created.push(name); await local.init({ dbName: name }); const H = local.handle;
  await H('POST', '/auth/register', { username: 'asha', displayName: 'A', pin: '4829' }); eq((await H('GET', '/auth/status')).pinLength, 4);
  await H('POST', '/auth/logout'); await H('POST', '/auth/login', { username: 'asha', pin: '4829' }); await H('POST', '/auth/pin/change', { currentPin: '4829', newPin: '73910428' }); eq((await H('GET', '/auth/status')).pinLength, 8);
  await local.ctx.store.mutate((d) => { delete d.auth.pinLength; }); eq((await H('GET', '/auth/status')).pinLength, null, 'older accounts do not know it yet');
  await H('POST', '/auth/lock'); await H('POST', '/auth/unlock', { pin: '73910428' }); eq((await H('GET', '/auth/status')).pinLength, 8, 'learned on the next successful sign-in');
  await H('POST', '/auth/logout'); await rejects(H('POST', '/auth/login', { username: 'asha', pin: '1111' }), 401); eq((await H('GET', '/auth/status')).pinLength, 8);
});
test('backup restore replaces all data', async () => {
  const k = await fresh(); await k.exp('2026-12-05', 123, k.pm('Cash')); const snap = structuredClone(local.ctx.store.data);
  await k.exp('2026-12-06', 456, k.pm('Cash')); eq(local.ctx.store.data.txns.length, 2); await local.ctx.store.replaceAll(snap); eq(local.ctx.store.data.txns.length, 1); eq(local.ctx.store.data.txns[0].amountPaise, 123);
});

// ===================== demo dataset =====================
test('demo dataset is separate, has cards with different cycles, refunds, payments, budgets and tasks', async () => {
  await deleteDatabase('artha-demo-test'); await local.init({ demo: true, dbName: 'artha-demo-test' }); created.push('artha-demo-test');
  local.ctx.clock.today = () => '2026-12-12'; local.ctx.clock.now = () => Date.parse('2026-12-12T06:00:00Z'); await local.handle('POST', '/auth/login', { username: 'demo', pin: '246810' });
  const b = await local.handle('GET', '/bootstrap'); eq(b.cards.length, 3); const st = await local.handle('GET', '/statements'); truthy(st.sections.overdue.length >= 1 && st.sections.completed.length >= 3);
  const d = await local.handle('GET', '/dashboard?month=2026-12'); truthy(d.summary.income > 0 && d.summary.refunds > 0 && d.budgets.length > 0 && d.todosToday.length === 3, 'demo content');
  eq(d.balance.currentAvailablePaise, d.balance.actualCashPaise - d.balance.currentMonthDuesPaise - d.balance.overdueDuesPaise);
});

// ---------------------------------------------------------------- runner
const out = document.getElementById('out'); const results = []; let pass = 0;
for (const t of tests) {
  const row = document.createElement('div');
  try { await t.fn(); pass++; results.push({ name: t.name, ok: true }); row.className = 'ok'; row.textContent = '✓ ' + t.name; }
  catch (e) { results.push({ name: t.name, ok: false, error: String(e?.stack || e) }); row.className = 'bad'; row.textContent = '✗ ' + t.name; const pre = document.createElement('pre'); pre.textContent = String(e?.message || e); row.append(pre); }
  out.append(row);
}
for (const n of created) { try { await deleteDatabase(n); } catch { /* ignore */ } }
document.getElementById('sum').textContent = `${pass} / ${tests.length} passed`;
window.__results = { pass, total: tests.length, failed: results.filter((r) => !r.ok) };
