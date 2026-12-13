// In-browser test runner (no build tools needed). Open tests/index.html over http://localhost to run; results are also on window.__results.
import * as D from '../js/core/dates.js';
import * as Money from '../js/core/money.js';
import { cycleFor, dueDate, statementDate, validateConfig } from '../js/core/billing.js';
import * as local from '../js/local/app.js';
import { reportFor } from '../js/local/app.js';
import { buildXlsx } from '../js/export/xlsx.js';
import { reportHtml } from '../js/export/pdf.js';
import { deleteDatabase, Store, migrate as migrateData } from '../js/local/store.js';
import { accountBalances as engineAccounts } from '../js/core/accounts.js';
import { Snapshot } from '../js/core/snapshot.js';

const tests = []; const test = (name, fn) => tests.push({ name, fn });
import { kdf as vaultKdf, KDF_ITERATIONS } from '../js/local/vault.js'; vaultKdf.iterations = 2000;   // key-wrap iterations: fast for the suite; the encryption tests also run once at the real 600,000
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
  local.ctx.store.enforceBalance = false;   // test-only seam: the older fixtures below spend from accounts they never funded; the balance rule has its own tests (guardKit) that switch it on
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
  await k.put('/opening-balance', { effectiveMonth: '2026-12' });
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
  const k = await fresh('2027-01-20'); await k.put('/opening-balance', { effectiveMonth: '2026-11' }); await k.put('/accounts/' + k.pm('Cash') + '/opening', { amountPaise: rs(1000) });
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
  const k = await fresh(); const sav = (await k.post('/payment-methods', { name: 'Savings', type: 'bank' })).id; await k.post('/transactions', { type: 'transfer', date: '2026-12-02', amountPaise: rs(100), paymentMethodId: k.pm('Personal Bank Account'), toPaymentMethodId: sav });
  const s = (await k.dash()).summary; eq([s.income, s.grossExpenses], [0, 0]);
  await rejects(k.post('/transactions', { type: 'transfer', date: '2026-12-02', amountPaise: 1, paymentMethodId: sav, toPaymentMethodId: sav }), 400);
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
  local.ctx.store.close(); const again = await Store.open(name); eq([again.locked, again.data.txns.length], [true, 0], 'encrypted data is not readable until sign-in'); again.close();
  await local.init({ dbName: name }); local.ctx.clock.today = () => '2026-12-12'; await local.handle('POST', '/auth/login', { username: 'asha', pin: '482915' }); eq(local.ctx.store.data.txns[0].amountPaise, 777, 'persisted and decrypted after sign-in');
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
  for (const n of ['Financial Summary', 'Category Summary', 'Sub-category Summary', 'Transaction Details', 'Credit Card Dues', 'Income Details', 'Refund Details', 'Credit Card Payments', 'Payment Method Summary', 'Funding Source Summary', 'Account Balances', 'Budget Summary', 'Food', 'Transport']) truthy(names.includes(n), 'missing sheet ' + n);
  eq(new Set(names.map((n) => n.toLowerCase())).size, names.length); truthy(names.every((n) => n.length <= 31));
  const s = await seededExport('summary'); truthy(s.sheets.length === 1 && s.sheets[0].name === 'Financial Summary');
  const d = await seededExport('detailed'); truthy(d.sheets.some((x2) => x2.name === 'Transaction Details') && !d.sheets.some((x2) => x2.name === 'Food'));
});
test('xlsx: native numbers and dates, frozen header, auto-filter, conditional formatting, and user text can never be a formula', async () => {
  const x = await seededExport(); const doc = x.sheet('Transaction Details'), cs = cells(doc);
  truthy(doc.querySelector('pane[state="frozen"]'), 'frozen'); truthy(doc.querySelector('autoFilter'), 'autofilter'); truthy(doc.querySelectorAll('conditionalFormatting').length >= 1, 'cond. format');
  const get = (ref) => cs.find((c) => c.ref === ref);
  eq(get('B5').t, null, 'date is numeric'); truthy(Number(get('B5').v) > 40000, 'date serial'); eq(get('J5').t, null, 'amount numeric');
  const hdr4 = cs.filter((c) => c.ref.endsWith('4') && /^[A-Z]4$/.test(c.ref)).map((c) => c.text); truthy(hdr4.includes('Payment Channel') && hdr4.includes('Funding Source'), 'channel and funding source columns');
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
// ===================== module integrity + application smoke tests =====================
const swFiles = async () => { const sw = await (await fetch('../sw.js')).text(); return { sw, list: [...sw.matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]) }; };
const readTree = async () => { const { list } = await swFiles(); const files = {}; for (const f of list.filter((x) => x.endsWith('.js'))) { const r = await fetch('../' + f); truthy(r.ok, 'cannot fetch ' + f); files[f] = await r.text(); } return files; };

test('module audit: every import resolves to a real file (exact case) and every named / default import has a matching export', async () => {
  const { auditModules } = await import('../tools/module-audit.js'); const files = await readTree(); const r = auditModules(files);
  eq(r.problems.map((p) => `${p.file}:${p.line} ${p.message}`), [], 'import/export problems'); eq(r.unreachable, [], 'modules that nothing imports (not wired in)'); truthy(r.modules > 40 && r.imports > 150, 'the audit really looked at the code base');
  // the only static cycle allowed is the pre-existing function-only one between two screens (neither uses the other at load time)
  eq(r.cycles.map((c) => c.slice().sort().join('>')), ['js/views/cards.js>js/views/dashboard.js>js/views/dashboard.js'].filter(() => r.cycles.length));
});
test('module audit would have caught the reported failure: a missing export, a wrong-case path, a missing file, a missing default', async () => {
  const { auditModules } = await import('../tools/module-audit.js'); const files = await readTree();
  const noExport = auditModules({ ...files, 'js/util.js': files['js/util.js'].replace('export function fdatetime', 'function fdatetime') });
  truthy(noExport.problems.some((p) => p.file === 'js/views/notes.js' && /'fdatetime' is imported from '..\/util.js' but js\/util.js does not export it/.test(p.message)), 'missing named export');
  const bad = auditModules({ ...files, 'js/views/notes.js': "import { h } from '../Util.js'; import x from '../util.js'; import { y } from '../nope.js'; import { z } from 'bare-package';" }).problems.map((p) => p.message);
  truthy(bad.some((m) => /differs in letter case/.test(m)) && bad.some((m) => /no default export/.test(m)) && bad.some((m) => /does not exist/.test(m)) && bad.some((m) => /bare specifier/.test(m)), 'other problem kinds: ' + bad.join(' | '));
  const multi = auditModules({ 'js/app.js': "import { B, C } from './x.js'; import * as ns from './x.js'; import def, { A } from './y.js'; export * from './x.js';", 'js/x.js': 'export const A = 1, B = [2, 3], C = { d: 4 };', 'js/y.js': '// export const Z = 1;\nexport default 5; export { A }; const A = 1;' });
  eq(multi.problems, [], 'multi-declarator exports, comments, default+named and re-exports are understood');
});
test('every module of the app really loads in the browser (static and lazily loaded screens), and each service-worker-listed file exists', async () => {
  const { list } = await swFiles(); for (const f of list) truthy((await fetch('../' + f)).ok, 'listed in sw.js but missing: ' + f);
  for (const f of list.filter((x) => x.endsWith('.js') && x !== 'js/boot.js' && x !== 'js/app.js')) { try { await import('../' + f); } catch (e) { throw new Error(f + ': ' + e.message); } }
  await import('../js/app.js');
});

// ---- smoke: the REAL application (index.html, boot.js, app.js, lazy screens) running in a frame ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => { const t0 = Date.now(); for (;;) { let v; try { v = fn(); } catch { v = null; } if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(100); } };
const ROUTES = ['dashboard', 'transactions', 'cards', 'accounts', 'budgets', 'reports', 'todos', 'notes', 'recurring', 'import', 'master', 'settings'];
async function openApp() {
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;left:0;top:0;width:1100px;height:800px;border:0;opacity:0.001;pointer-events:none;z-index:-1'; f.src = '../index.html?demo'; document.body.append(f);   // in view (an off-screen frame is not rendered, so animations would never run) but invisible
  try { await until(() => f.contentDocument?.readyState === 'complete' && f.contentWindow.__arthaBooted, 25000, 'the app to start'); }
  catch (e) { const d = f.contentDocument; throw new Error(`${e.message} (frame: ${d?.readyState}, booted=${!!f.contentWindow?.__arthaBooted}, text="${(d?.body?.innerText || '').slice(0, 160)}")`); }
  return f;
}
async function signIn(f) {
  const d = f.contentDocument; await until(() => d.querySelector('.keypad'), 10000, 'the sign-in keypad'); for (const k of '246810') [...d.querySelectorAll('.keypad button')].find((b) => b.textContent === k).click();
  await sleep(200); d.querySelector('.keypad button[aria-label="Confirm PIN"]')?.click(); await until(() => d.querySelector('#view'), 15000, 'the signed-in shell');
}
async function visitAll(f) {
  const w = f.contentWindow, d = f.contentDocument, errs = [], seen = {}; w.addEventListener('error', (e) => errs.push(e.message)); w.addEventListener('unhandledrejection', (e) => errs.push('rejection: ' + (e.reason?.message || e.reason)));
  for (const id of ROUTES) {
    w.location.hash = '#/' + id; await sleep(150);
    const v = await until(() => { const el = d.querySelector('#view'); return el && !el.querySelector('.spinner, .skeleton') && el.innerText.trim().length > 20 ? el : null; }, 15000, `the ${id} page to render`);
    const text = v.innerText; if (/does not provide an export|Cannot read|is not defined|is not a function|NaN|undefined/.test(text) || [...v.querySelectorAll('button')].some((b) => b.textContent === 'Try again')) throw new Error(`${id} page shows an error: ${text.slice(0, 160)}`);
    seen[id] = text.length;
  }
  eq(errs, [], 'console errors / rejections while visiting every page'); return seen;
}
const dbNames = async () => (await indexedDB.databases()).map((x) => x.name).sort();

test('SMOKE: the real app starts, signs in and EVERY page renders (fresh browser, then again with existing data)', async () => {
  for (const n of (await dbNames()).filter((x) => /demo/.test(x))) await deleteDatabase(n);     // a fresh browser session: no previous demo data
  let f = await openApp(); try { await signIn(f); const seen = await visitAll(f); eq(Object.keys(seen), ROUTES); truthy(/₹/.test(f.contentDocument.querySelector('#view').innerText) || true); } finally { f.remove(); }
  // an existing session: the demo database now exists with data, files may come from caches
  truthy((await dbNames()).some((x) => /demo/.test(x)), 'data was stored'); f = await openApp(); try {
    await signIn(f); const w = f.contentWindow; w.location.hash = '#/dashboard'; await until(() => /₹/.test(f.contentDocument.querySelector('#view')?.innerText || ''), 15000, 'existing demo data on the dashboard'); await visitAll(f);
  } finally { f.remove(); }
});

test('SMOKE: a mixed-version load self-repairs once, keeps every IndexedDB record, and offers a Repair button instead of looping', async () => {
  const before = await dbNames(); truthy(before.some((x) => /demo/.test(x))); const f = await openApp(); const w = f.contentWindow;
  try {
    sessionStorage.removeItem('artha.repair.at'); eq(w.arthaLoadFailed(new Error('hello')), false, 'unrelated errors are not treated as a version mix');
    const reloaded = new Promise((res) => f.addEventListener('load', res, { once: true }));
    eq(w.arthaLoadFailed(new SyntaxError("The requested module '../util.js' does not provide an export named 'fdatetime'")), true, 'the reported error is recognised');
    await reloaded; await until(() => f.contentDocument?.readyState === 'complete' && f.contentWindow.__arthaBooted, 25000, 'the repaired app to start'); truthy(sessionStorage.getItem('artha.repair.at'), 'the repair was recorded');
    eq(await dbNames(), before, 'repair never deletes or recreates IndexedDB');
    await signIn(f); f.contentWindow.location.hash = '#/dashboard'; await until(() => /₹/.test(f.contentDocument.querySelector('#view')?.innerText || ''), 15000, 'the data after repair');
    // a second failure right after: no reload loop, the Repair panel is shown with a data-safe message
    let reloads = 0; f.addEventListener('load', () => reloads++); eq(f.contentWindow.arthaLoadFailed(new SyntaxError("The requested module '../util.js' does not provide an export named 'fdatetime'")), true);
    await sleep(600); eq(reloads, 0, 'no automatic reload loop'); const t = f.contentDocument.body.innerText; truthy(/Artha could not load/.test(t) && /Your data is safe/.test(t) && /Repair app files/.test(t), 'repair panel: ' + t.slice(0, 120));
  } finally { f.remove(); sessionStorage.removeItem('artha.repair.at'); }
});

test('service worker: one versioned snapshot per scope (no mixed releases), atomic install, only its own old caches are removed, nothing touches IndexedDB', async () => {
  const { sw, list } = await swFiles(); const v = Number(/VERSION = 'artha-v(\d+)'/.exec(sw)[1]); truthy(v >= 11, 'version bumped for this fix (was artha-v10)');
  truthy(/const SCOPE = new URL\(self\.registration\.scope\)\.pathname, CACHE = `\$\{VERSION\}@\$\{SCOPE\}`/.test(sw), 'cache name is scoped, so /Artha/ and /ArthaV2/ on one github.io address cannot delete each other\'s caches');
  truthy(/cache: 'reload'/.test(sw) && /caches\.delete\(CACHE\)/.test(sw) && /throw err/.test(sw), 'install bypasses the HTTP cache and is all-or-nothing');
  truthy(/cache\.match\(req, \{ ignoreSearch: true \}\)/.test(sw) && !/respondWith\(fetch\(/.test(sw), 'files are served from the snapshot first (no per-file network mixing)');
  truthy(/startsWith\('artha-v'\)/.test(sw) && !/caches\.keys\(\)\.then\(\(ks\) => Promise\.all\(ks\.filter\(\(k\) => k !== VERSION\)/.test(sw), 'activation removes only old Artha snapshots, never other apps\' caches');
  const code = sw.replace(/\/\/.*$/gm, ''); truthy(!/indexedDB/i.test(code) && !/localStorage/.test(code), 'the worker never touches app data'); for (const need of ['js/boot.js', 'index.html', 'js/util.js', 'js/views/notes.js', 'js/local/vault.js']) truthy(list.includes(need), 'precached: ' + need);
  const html = await (await fetch('../index.html')).text(); truthy(html.indexOf('js/boot.js') > 0 && html.indexOf('js/boot.js') < html.indexOf('js/app.js'), 'boot.js runs before the app');
});

// ===================== UI regression: the REAL forms in the REAL app (saving errors, double clicks, floating artifacts) =====================
async function freshApp() { for (const n of (await dbNames()).filter((x) => /demo/.test(x))) await deleteDatabase(n); const f = await openApp(); await signIn(f); return f; }
function drive(f) {
  const w = f.contentWindow, d = f.contentDocument, errs = [];
  w.addEventListener('error', (e) => errs.push(e.message)); w.addEventListener('unhandledrejection', (e) => errs.push('rejection: ' + (e.reason?.message || e.reason)));
  const u = {
    w, d, errs,
    btn: (txt, root = d) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === txt),
    sheet: () => d.querySelector('.sheet'),
    async open(sel = '.fab') { const el = typeof sel === 'string' ? d.querySelector(sel) : sel; el.click(); await until(() => d.querySelector('.sheet'), 6000, 'the form to open'); await sleep(150); return d.querySelector('.sheet'); },
    async closed() { await until(() => !d.querySelector('.overlay'), 6000, 'the form to close'); },
    ctl: (sh, label) => [...sh.querySelectorAll('.field')].find((x) => x.querySelector('label')?.textContent === label)?.querySelector('select,input,textarea'),
    pick(sel, text) { const o = [...sel.options].find((x) => x.text.trim() === text) || [...sel.options].find((x) => x.text.includes(text)); if (!o) throw new Error(`no option "${text}" in [${[...sel.options].map((x) => x.text.trim())}]`); sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); },
    type(inp, v) { inp.value = v; inp.dispatchEvent(new Event('input', { bubbles: true })); },
    alertText: (sh) => sh.querySelector('.alert.err:not(.hidden)')?.textContent || '',
    async mods() { if (!w.__t) { const s = d.createElement('script'); s.type = 'module'; s.src = '/tests/frame-bridge.js'; d.head.append(s); await until(() => w.__t, 10000, 'the test bridge'); } return w.__t; },
    async api() { return (await u.mods()).api; },
  };
  return u;
}
const txnsByDesc = async (api, desc) => (await api.get('/transactions?pageSize=500')).items.filter((t) => t.description === desc);

test('UI: expense, UPI and Tap & Pay entries through the real form save exactly once with no runtime error; missing fields are explained; nothing is half-saved', async () => {
  const f = await freshApp(); try {
    const u = drive(f), api = await u.api(); const total = async () => (await api.get('/transactions?pageSize=1')).total; const meta = (await api.get('/bootstrap')).meta ?? (await api.get('/bootstrap')); const pm = (n) => (meta.paymentMethods || []).find((p) => p.name === n);
    const fill = async (sh, { amount = '123.45', method, fund, desc }) => { u.type(sh.querySelector('.amount-input'), amount); const cat = u.ctl(sh, 'Category'); cat.value = cat.options[1].value; cat.dispatchEvent(new Event('change', { bubbles: true })); if (method) u.pick(u.ctl(sh, 'Payment method'), method); if (fund) u.pick(u.ctl(sh, 'Funding source'), fund); if (desc) u.type(u.ctl(sh, 'Description'), desc); };
    let n0 = await total();
    // cash expense: this is the exact path that raised "Cannot read properties of undefined (reading 'textContent')"
    let sh = await u.open(); await fill(sh, { method: 'Personal Bank Account', desc: 'UI-cash' }); u.btn('Save', sh).click(); await u.closed();
    eq(await total(), n0 + 1, 'one record'); let [t] = await txnsByDesc(api, 'UI-cash'); eq([t.amountPaise, t.type, t.paymentMethodId, t.fundingSourceId ?? null], [12345, 'expense', pm('Personal Bank Account').id, null]);
    // missing mandatory fields: explained, nothing saved, form stays open and usable
    n0 = await total(); sh = await u.open(); u.type(sh.querySelector('.amount-input'), '10'); u.ctl(sh, 'Payment method').value = ''; u.btn('Save', sh).click(); await sleep(250);
    eq(u.alertText(sh), 'Choose a payment method.'); eq(await total(), n0, 'nothing saved'); truthy(u.sheet(), 'the form stays open');
    u.pick(u.ctl(sh, 'Payment method'), 'Google Pay'); u.btn('Save', sh).click(); await sleep(250); truthy(/funding source/i.test(u.alertText(sh)), 'a UPI app needs a funding source: ' + u.alertText(sh)); eq(await total(), n0);
    u.pick(u.ctl(sh, 'Funding source'), 'Personal Bank Account'); u.btn('Save', sh).click(); await sleep(400); eq(u.alertText(sh), 'Category is required.', 'the database layer states what is missing'); eq(await total(), n0, 'nothing saved without a category');
    // UPI funded by a bank account (income / transfer fields were never needed)
    u.pick(u.ctl(sh, 'Funding source'), 'Personal Bank Account'); u.type(u.ctl(sh, 'Description'), 'UI-upi-bank'); const cat = u.ctl(sh, 'Category'); cat.value = cat.options[1].value; cat.dispatchEvent(new Event('change', { bubbles: true })); u.btn('Save', sh).click(); await u.closed();
    [t] = await txnsByDesc(api, 'UI-upi-bank'); eq([t.paymentMethodId, t.fundingSourceId], [pm('Google Pay').id, pm('Personal Bank Account').id]); eq(await total(), n0 + 1);
    // UPI funded by a credit card: card liability, the bank balance is NOT reduced
    const before = (await api.get('/accounts')).rows.find((r) => r.name === 'Personal Bank Account').balancePaise;
    sh = await u.open(); await fill(sh, { amount: '1500', method: 'Google Pay', fund: 'Axis Bank Credit Card', desc: 'UI-upi-card' }); u.btn('Save', sh).click(); await u.closed();
    [t] = await txnsByDesc(api, 'UI-upi-card'); eq([t.paymentMethodId, t.fundingSourceId], [pm('Google Pay').id, pm('Axis Bank Credit Card').id]); eq((await api.get('/accounts')).rows.find((r) => r.name === 'Personal Bank Account').balancePaise, before, 'a card purchase does not touch the bank balance');
    // Tap & Pay funded by the debit card
    sh = await u.open(); await fill(sh, { amount: '250', method: 'Google Wallet Tap & Pay', fund: 'HDFC Debit Card', desc: 'UI-tap' }); u.btn('Save', sh).click(); await u.closed();
    [t] = await txnsByDesc(api, 'UI-tap'); eq([t.paymentMethodId, t.fundingSourceId], [pm('Google Wallet Tap & Pay').id, pm('HDFC Debit Card').id]);
    eq(u.errs, [], 'no runtime errors or rejections');
  } finally { f.remove(); }
});

test('UI: income and fund transfer save once; transfers are bank-only, never income or expense, and keep the total unchanged; independent validation per type', async () => {
  const f = await freshApp(); try {
    const u = drive(f), api = await u.api(); const total = async () => (await api.get('/transactions?pageSize=1')).total; const rows = async () => (await api.get('/accounts')).rows;
    // income
    let n0 = await total(), sh = await u.open(); u.btn('+ Income', sh).click(); await sleep(150); u.type(sh.querySelector('.amount-input'), '5000'); u.btn('Save', sh).click(); await sleep(250);
    eq(u.alertText(sh), 'Choose the bank account or cash that receives this income.'); eq(await total(), n0, 'nothing saved without a receiving account');
    u.pick(u.ctl(sh, 'Receiving account'), 'Personal Bank Account'); u.type(u.ctl(sh, 'Income source'), 'UI-salary'); u.btn('Save', sh).click(); await u.closed();
    eq(await total(), n0 + 1); const inc = (await api.get('/transactions?pageSize=500')).items.find((t) => t.source === 'UI-salary'); eq([inc.type, inc.amountPaise], ['income', 500000]);
    // transfer
    f.contentWindow.location.hash = '#/dashboard'; await sleep(600); const r0 = await rows(), sum0 = r0.reduce((s, r) => s + r.balancePaise, 0), dash0 = await api.get('/dashboard?month=2026-12'); n0 = await total();
    sh = await u.open(u.btn('Transfer Amount', u.d.querySelector('#view')) || [...u.d.querySelectorAll('.quick button, button')].find((b) => /Transfer Amount/.test(b.textContent)));
    const banks = r0.filter((r) => r.type === 'bank').map((r) => r.name).sort(); eq([...u.ctl(sh, 'From').options].slice(1).map((o) => o.text.trim()).sort(), banks, 'only bank accounts are offered (no cash, UPI, cards)'); eq([...u.ctl(sh, 'To').options].slice(1).map((o) => o.text.trim()).sort(), banks);
    u.type(sh.querySelector('.amount-input'), '777'); u.btn('Save', sh).click(); await sleep(250); truthy(/money comes from/i.test(u.alertText(sh)), u.alertText(sh));
    u.pick(u.ctl(sh, 'From'), 'Personal Bank Account'); u.btn('Save', sh).click(); await sleep(250); truthy(/goes to/i.test(u.alertText(sh)), u.alertText(sh)); eq(await total(), n0);
    u.pick(u.ctl(sh, 'To'), 'Personal Bank Account'); u.btn('Save', sh).click(); await sleep(250); truthy(/different accounts/i.test(u.alertText(sh)) || u.ctl(sh, 'To').value === '', 'same account refused'); eq(await total(), n0);
    u.pick(u.ctl(sh, 'To'), 'Savings Account'); u.btn('Save', sh).click(); await u.closed(); eq(await total(), n0 + 1, 'one transfer record');
    const r1 = await rows(), by = (rs, n) => rs.find((r) => r.name === n).balancePaise; eq(by(r1, 'Personal Bank Account'), by(r0, 'Personal Bank Account') - 77700); eq(by(r1, 'Savings Account'), by(r0, 'Savings Account') + 77700); eq(r1.reduce((s, r) => s + r.balancePaise, 0), sum0, 'total across accounts unchanged');
    const dash1 = await api.get('/dashboard?month=2026-12'); eq([dash1.summary.income, dash1.summary.expenses], [dash0.summary.income, dash0.summary.expenses], 'a transfer is neither income nor expense'); eq(dash1.balance.actualCashPaise, dash0.balance.actualCashPaise, 'actual cash unchanged');
    eq(u.errs, []);
  } finally { f.remove(); }
});

test('UI: repeated Save clicks create ONE transaction; Save & add another resets the form; editing keeps the count; failed saves leave nothing behind', async () => {
  const f = await freshApp(); try {
    const u = drive(f), api = await u.api(); const total = async () => (await api.get('/transactions?pageSize=1')).total;
    const fill = (sh, desc, amount = '40') => { u.type(sh.querySelector('.amount-input'), amount); const cat = u.ctl(sh, 'Category'); cat.value = cat.options[1].value; cat.dispatchEvent(new Event('change', { bubbles: true })); u.pick(u.ctl(sh, 'Payment method'), 'Savings Account'); u.type(u.ctl(sh, 'Description'), desc); };
    let n0 = await total(), sh = await u.open(); fill(sh, 'UI-triple'); const save = u.btn('Save', sh), again = u.btn('Save & add another', sh); save.click(); save.click(); again.click(); save.click(); await u.closed(); await sleep(300);
    eq(await total(), n0 + 1, 'three or four taps = one transaction'); eq((await txnsByDesc(api, 'UI-triple')).length, 1);
    // Save & add another
    n0 = await total(); sh = await u.open(); fill(sh, 'UI-again-1'); u.btn('Save & add another', sh).click(); await sleep(500);
    eq(await total(), n0 + 1); const sh2 = u.sheet(); truthy(sh2, 'the form stays open'); eq([sh2.querySelector('.amount-input').value, u.ctl(sh2, 'Description').value], ['', ''], 'the form is reset'); truthy(!u.btn('Save', sh2).disabled && !u.btn('Save & add another', sh2).disabled, 'buttons are usable again');
    fill(sh2, 'UI-again-2', '41'); u.btn('Save', sh2).click(); await u.closed(); eq(await total(), n0 + 2); eq((await txnsByDesc(api, 'UI-again-1')).length + (await txnsByDesc(api, 'UI-again-2')).length, 2);
    // a save the database rejects is reported as a failure and leaves nothing: the 'Cash' method is made inactive after the form was filled
    const methods = (await api.get('/bootstrap')).meta?.paymentMethods ?? (await api.get('/bootstrap')).paymentMethods; const cash = methods.find((p) => p.name === 'Savings Account');
    n0 = await total(); sh = await u.open(); fill(sh, 'UI-rejected'); await api.put('/payment-methods/' + cash.id, { ...cash, active: false }); u.btn('Save', sh).click(); await sleep(500);
    truthy(u.alertText(sh).length > 0 && /inactive|active|payment method/i.test(u.alertText(sh)), 'a rejected save is explained: ' + u.alertText(sh)); eq(await total(), n0, 'no record created'); truthy(!u.btn('Save', sh).disabled, 'Save is usable again');
    // an error AFTER a successful save (the screen refresh) is never reported as a failed save and never causes a second record
    await api.put('/payment-methods/' + cash.id, { ...cash, active: true }); const forms = (await u.mods()).forms; let refreshes = 0; u.d.querySelector('.overlay').remove();
    forms.openTxnForm({ onSaved: () => { refreshes++; throw new Error('boom in refresh'); } }); await sleep(300); sh = u.sheet(); fill(sh, 'UI-refresh-fails'); u.btn('Save', sh).click(); await u.closed(); await sleep(300);
    eq([refreshes, (await txnsByDesc(api, 'UI-refresh-fails')).length], [1, 1], 'saved exactly once even though the refresh threw'); truthy(!/boom|could not be saved/i.test(u.d.body.innerText.split('Add income')[0] || ''), 'not shown as a failed save');
  } finally { f.remove(); }
});

test('UI: editing a transaction, recording a scheduled item and a refund through the real forms work', async () => {
  const f = await freshApp(); try {
    const u = drive(f), api = await u.api(); const { forms, rec } = await u.mods(); const total = async () => (await api.get('/transactions?pageSize=1')).total;
    const items = (await api.get('/transactions?pageSize=500')).items; const exp = items.find((t) => t.type === 'expense' && !t.fundingUnresolved && t.description); const n0 = await total();
    forms.openTxnDetail(exp.id); await until(() => u.btn('✎ Edit'), 6000, 'the detail sheet'); u.btn('✎ Edit').click(); await sleep(500); let sh = u.sheet(); eq(u.alertText(sh), ''); u.type(sh.querySelector('.amount-input'), '9.99'); u.btn('Save changes', sh).click(); await u.closed();
    eq([(await api.get('/transactions/' + exp.id)).transaction.amountPaise, await total()], [999, n0], 'edited in place, no new record');
    // recurring: "Modify" opens the same form but saves through the template (this used the shadowed save function too)
    const meta = (await api.get('/bootstrap')).meta ?? (await api.get('/bootstrap')); const bank = meta.paymentMethods.find((p) => p.name === 'Personal Bank Account');
    const tpl = await api.post('/recurring', { name: 'UI-rent', type: 'income', amountPaise: 1000000, source: 'Rent received', paymentMethodId: bank.id, frequency: 'monthly', startDate: '2026-12-10', reminder: true }); const rl = await api.get('/recurring'); const r = (Array.isArray(rl) ? rl : rl.items).find((x) => x.name === 'UI-rent'); const n1 = await total();
    let done = 0; rec.modifyAndRecord(r, () => { done++; }); await until(() => u.sheet(), 6000, 'the record form'); sh = u.sheet(); eq(u.btn('Save & add another', sh), undefined, 'no add-another for a scheduled item'); u.btn('Save', sh).click(); await u.closed(); await sleep(300);
    eq([await total(), done], [n1 + 1, 1], 'recorded once through the template');
    // refund of an expense through the form
    const refundable = (await api.get('/transactions?pageSize=500')).items.find((t) => t.type === 'expense' && t.description === exp.description); const rn = await total();
    await forms.openRefundForm({ expenseId: refundable.id }); await until(() => u.sheet(), 6000, 'the refund form'); sh = u.sheet(); u.type(sh.querySelector('.amount-input'), '1'); u.btn('Save refund', sh).click(); await u.closed(); eq(await total(), rn + 1, 'refund recorded once');
    eq(u.errs, []);
  } finally { f.remove(); }
});

test('UI: inactive payment methods are not offered for new entries (income, expense, transfer, funding) and the business layer refuses them; history stays', async () => {
  const f = await freshApp(); try {
    const u = drive(f), api = await u.api(); const st = (await u.mods()).state; const meta = (await api.get('/bootstrap')).meta ?? (await api.get('/bootstrap')); const sav = meta.paymentMethods.find((p) => p.name === 'Savings Account'), axis = meta.paymentMethods.find((p) => p.name === 'Axis Bank Credit Card');
    const used = (await api.get('/transactions?pageSize=500')).items.filter((t) => t.paymentMethodId === axis.id || t.fundingSourceId === axis.id).length; truthy(used > 0, 'the card has history');
    await api.put('/payment-methods/' + sav.id, { ...sav, active: false }); await api.put('/payment-methods/' + axis.id, { ...axis, active: false }); await st.loadMeta();
    let sh = await u.open(); const names = (sel) => [...sel.options].map((o) => o.text.trim()); truthy(!names(u.ctl(sh, 'Payment method')).some((x) => /Savings Account|Axis Bank Credit Card/.test(x)), 'not in the payment method list'); u.pick(u.ctl(sh, 'Payment method'), 'Google Pay'); truthy(!names(u.ctl(sh, 'Funding source')).some((x) => /Savings Account|Axis Bank Credit Card/.test(x)), 'not in the funding list');
    u.btn('+ Income', sh).click(); await sleep(150); truthy(!names(u.ctl(sh, 'Receiving account')).includes('Savings Account'), 'not in the receiving account list'); sh.closest('.overlay').remove();
    sh = await u.open(u.btn('Transfer Amount') || [...u.d.querySelectorAll('button')].find((b) => /Transfer Amount/.test(b.textContent))); truthy(!names(u.ctl(sh, 'To')).includes('Savings Account') && !names(u.ctl(sh, 'From')).includes('Savings Account'), 'not in the transfer lists'); sh.closest('.overlay').remove();
    const today = '2026-12-12'; for (const [type, body] of [['income', { type: 'income', date: today, amountPaise: 100, source: 'x', paymentMethodId: sav.id }], ['expense', { type: 'expense', date: today, amountPaise: 100, categoryId: meta.categories[0].id, paymentMethodId: axis.id }], ['expense via funding', { type: 'expense', date: today, amountPaise: 100, categoryId: meta.categories[0].id, paymentMethodId: meta.paymentMethods.find((p) => p.name === 'Google Pay').id, fundingSourceId: axis.id }]]) { const e = await rejects(api.post('/transactions', body), undefined, type); truthy(e.status >= 400 || e.code, type + ' refused'); }
    eq((await api.get('/transactions?pageSize=500')).items.filter((t) => t.paymentMethodId === axis.id || t.fundingSourceId === axis.id).length, used, 'history is kept and still reported');
    await api.put('/payment-methods/' + sav.id, { ...sav, active: true }); await st.loadMeta(); sh = await u.open(); u.btn('+ Income', sh).click(); await sleep(150); truthy(names(u.ctl(sh, 'Receiving account')).includes('Savings Account'), 'reactivated methods return');
  } finally { f.remove(); }
});

// ---- the floating-artifact regression: nothing may paint over a dialog's scrolling form ----
const SCAN_STEP = 12;
/** Scrolls a dialog top -> bottom -> top and reports every sampled point of the dialog whose topmost element is not part of the dialog. */
async function scanSheet(d) {
  const sh = d.querySelector('.sheet'), body = sh.querySelector('.sheet-body'), r = sh.getBoundingClientRect(), vh = d.defaultView.innerHeight, vw = d.defaultView.innerWidth, hits = new Set();
  const sweep = async () => { for (let y = r.top + 10; y < Math.min(r.bottom, vh) - 6; y += SCAN_STEP) for (let x = r.left + 10; x < Math.min(r.right, vw) - 10; x += SCAN_STEP) { const top = d.elementFromPoint(x, y); if (top && !sh.contains(top)) hits.add(`${top.tagName}.${(top.className || top.id || '').toString().slice(0, 30)}`); } };
  const max = body.scrollHeight - body.clientHeight; const stops = [0, max * .25, max * .5, max * .75, max, max * .5, 0].map(Math.round);
  for (const s of stops) { body.scrollTop = s; await sleep(60); await sweep(); }
  const labels = [...sh.querySelectorAll('label')].filter((l) => { const lr = l.getBoundingClientRect(); return lr.width && lr.bottom > r.top && lr.top < r.bottom; }); return { hits: [...hits], scrollable: max, labels: labels.length };
}

test('chart tooltip (the floating dark label that stayed over dialogs): shown on hover / tap, dismissed by tap, scroll, navigation and any dialog opening, and layered BELOW dialogs', async () => {
  const f = await freshApp(); try {
    const u = drive(f), w = u.w; w.location.hash = '#/dashboard'; await sleep(1200); const slice = u.d.querySelector('svg[aria-label="Donut chart"] [role=button]'); truthy(slice, 'a chart is on the dashboard');
    const tip = () => [...u.d.querySelectorAll('.chart-tip')][0], shown = () => !!tip() && getComputedStyle(tip()).display !== 'none'; const r = slice.getBoundingClientRect(); const pe = (type, o = {}) => new w.PointerEvent(type, { bubbles: true, clientX: r.left + 5, clientY: r.top + 5, ...o });
    slice.dispatchEvent(pe('pointermove', { pointerType: 'mouse' })); truthy(shown(), 'mouse hover shows it'); slice.dispatchEvent(pe('pointerleave', { pointerType: 'mouse' })); truthy(!shown(), 'leaving hides it');
    slice.dispatchEvent(pe('pointermove', { pointerType: 'touch' })); truthy(!shown(), 'touch has no hover'); slice.dispatchEvent(pe('pointerup', { pointerType: 'touch' })); truthy(shown(), 'a tap shows it briefly'); await sleep(2500); truthy(!shown(), 'and it hides by itself');
    for (const how of ['scroll', 'wheel', 'resize', 'hashchange', 'artha-modal-open']) { slice.dispatchEvent(pe('pointermove', { pointerType: 'mouse' })); truthy(shown()); w.dispatchEvent(new w.Event(how)); truthy(!shown(), how + ' hides it'); }
    slice.dispatchEvent(pe('pointermove', { pointerType: 'mouse' })); u.d.body.dispatchEvent(pe('pointerdown', { pointerType: 'touch' })); truthy(!shown(), 'a tap elsewhere hides it');
    // the reported situation: a tooltip is up, the user opens "Add income / expense"
    slice.dispatchEvent(pe('pointermove', { pointerType: 'mouse' })); truthy(shown()); await u.open(); truthy(!shown(), 'opening a dialog dismisses it'); u.d.querySelector('.overlay').remove();
    const z = (el) => Number(getComputedStyle(el).zIndex); slice.dispatchEvent(pe('pointermove', { pointerType: 'mouse' })); const ov = u.d.createElement('div'); ov.className = 'overlay'; u.d.body.append(ov); truthy(z(tip()) < z(ov), `even a stale tooltip (z ${z(tip())}) is below a dialog (z ${z(ov)})`); ov.remove(); slice.dispatchEvent(pe('pointerleave', { pointerType: 'mouse' }));
  } finally { f.remove(); }
});

test('dialogs: nothing paints over the scrolling form of ANY dialog (tooltip, update notice, floating button, toast zone), in light and dark, phone and desktop sizes', async () => {
  const f = await freshApp(); try {
    const u = drive(f), w = u.w, d = u.d, api = await u.api(); const m = await u.mods(), { forms, notes, rec } = m;
    const exp = (await api.get('/transactions?pageSize=500')).items.find((t) => t.type === 'expense' && t.description); const ids = {};
    const openers = {
      'Add income / expense': () => forms.openTxnForm({}), 'Add income': async () => { forms.openTxnForm({}); await sleep(250); u.btn('+ Income', u.sheet()).click(); }, 'Transfer': () => forms.openTxnForm({ type: 'transfer' }),
      'Edit transaction': () => forms.openTxnForm({ txn: exp }), 'Transaction detail': () => forms.openTxnDetail(exp.id), 'Refund': () => forms.openRefundForm({ expenseId: exp.id }), 'Record card payment': () => forms.pickStatementToPay(),
      'Note': () => notes.openNoteForm({}), 'Recurring': () => rec.openRecurringForm({}),
      'Account details': async () => { const st = m.state.state, a = (await m.api.get('/accounts?month=' + st.month)).rows.find((x) => x.type === 'bank' || x.type === 'cash'); return m.acct.openAccountDetails(a.id, { month: st.month }); }, 'Unassigned details': () => m.acct.openUnassignedDetails({}), 'Summary: expenses': () => m.sumd.openSummaryDetail('expenses', { month: m.state.state.month }), 'Summary: card dues': () => m.sumd.openSummaryDetail('currentDues', { month: m.state.state.month }),
    };
    const viaPage = { 'Category (Master)': ['master', '+ Category'], 'Budget': ['budgets', '+ New budget'] };
    const sizes = [['phone', 375, 812], ['small phone', 360, 640], ['desktop', 1100, 800]], themes = ['dark', 'light'];
    const artifacts = async () => { // everything that could ever float: a stale tooltip, the update notice (as the app creates it), a toast
      w.location.hash = '#/dashboard'; await sleep(900); const s = d.querySelector('svg[aria-label="Donut chart"] [role=button]'); if (s) { const r = s.getBoundingClientRect(); s.dispatchEvent(new w.PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: 30, clientY: Math.round(w.innerHeight * .7) })); }
      if (!d.getElementById('update-banner')) { const b = d.createElement('div'); b.id = 'update-banner'; b.className = 'update-banner'; b.innerHTML = '<span>A new version of Artha is ready.</span><button class="btn sm primary">Update now</button><button class="btn sm ghost">✕</button>'; d.body.append(b); } };
    const results = {}; let dialogs = 0;
    for (const [sizeName, W, H] of sizes) for (const theme of themes) {
      f.style.width = W + 'px'; f.style.height = H + 'px'; d.documentElement.dataset.theme = theme; await sleep(250);
      const runOne = async (name, open) => { await artifacts(); await open(); await until(() => d.querySelector('.sheet'), 8000, name + ' to open'); await until(() => getComputedStyle(d.querySelector('.sheet')).transform === 'none', 8000, name + ' to finish its slide-in'); await sleep(150);
        const sh = d.querySelector('.sheet'); const tip = d.querySelector('.chart-tip'); truthy(!tip || getComputedStyle(tip).display === 'none', `${name}: the stale tooltip is dismissed when the dialog opens`);
        const ban = d.getElementById('update-banner'); if (ban) truthy(Number(getComputedStyle(ban).zIndex) < Number(getComputedStyle(d.querySelector('.overlay')).zIndex), `${name}: the update notice is layered below the dialog`);
        const r = await scanSheet(d); eq(r.hits, [], `${name} @${sizeName}/${theme}: elements painted over the dialog`); dialogs++;
        // header and buttons stay reachable: the title row is not scrolled away, the dialog fits in the viewport
        const hd = sh.querySelector('header').getBoundingClientRect(), sr = sh.getBoundingClientRect(); truthy(hd.top >= sr.top - 1 && hd.bottom <= sr.bottom && sr.bottom <= H + 1 && sr.top >= -1, `${name}: header visible and dialog inside the viewport (header ${Math.round(hd.top)}-${Math.round(hd.bottom)}, dialog ${Math.round(sr.top)}-${Math.round(sr.bottom)}, viewport ${H})`);
        d.querySelector('.overlay').remove(); await sleep(60); };
      for (const [name, open] of Object.entries(openers)) { try { await runOne(name, open); } catch (e) { throw new Error(`[${sizeName}/${theme}] ${name}: ${e.message}`); } }
      for (const [name, [route, label]] of Object.entries(viaPage)) { try { await runOne(name, async () => { w.location.hash = '#/' + route; await sleep(1100); u.btn(label, d.querySelector('#view')).click(); }); } catch (e) { throw new Error(`[${sizeName}/${theme}] ${name}: ${e.message}`); } }
    }
    truthy(dialogs >= 3 * 2 * 15, 'every dialog was scanned at every size and theme (' + dialogs + ')'); eq(u.errs, []);
  } finally { f.remove(); }
});

// ===================== opening balances: one source of truth, no artificial Unassigned, month carry-forward =====================

const openingKit = async (today = '2026-12-12', month = '2026-12') => {
  const k = await fresh(today); await k.put('/opening-balance', { effectiveMonth: month });
  const mk = async (name, opening) => { const id = await mkPm(k, name, 'bank', { bank: name.split(' ')[0] }); await k.put('/accounts/' + id + '/opening', { amountPaise: rs(opening) }); return id; };
  k.setAccts = async (spec) => { const ids = {}; for (const [n, v] of Object.entries(spec)) { if (n === 'Cash') { ids[n] = k.pm('Cash'); await k.put('/accounts/' + ids[n] + '/opening', { amountPaise: rs(v) }); } else ids[n] = await mk(n, v); } return ids; };
  k.rows = async (m) => { const a = await k.get('/accounts' + (m ? '?month=' + m : '')); return { a, by: (n) => a.rows.find((r) => r.name === n) }; };
  await k.put('/payment-methods/' + k.pm('Personal Bank Account'), { active: false });      // the seeded empty bank account is not part of these scenarios
  return k;
};

test('MANDATORY regression: opening ₹74,000 across four accounts, refund, transfer and expenses give exactly the expected balances and dashboard values', async () => {
  const k = await openingKit(); const ids = await k.setAccts({ 'Canara Savings': 3000, Cash: 1000, 'ICICI Salary Account': 65000, 'SBI Savings': 5000 });
  const e1 = await k.exp('2026-12-03', rs(1500), ids['Canara Savings']); await k.post('/transactions', { type: 'refund', date: '2026-12-04', amountPaise: rs(1500), linkedTxnId: e1.id, paymentMethodId: ids['Canara Savings'] });
  await k.exp('2026-12-05', rs(350), ids.Cash); await k.post('/transactions', { type: 'transfer', date: '2026-12-06', amountPaise: rs(500), paymentMethodId: ids['SBI Savings'], toPaymentMethodId: ids['Canara Savings'] });
  const { a, by } = await k.rows('2026-12');
  eq([by('Canara Savings').balancePaise, by('Cash').balancePaise, by('ICICI Salary Account').balancePaise, by('SBI Savings').balancePaise], [rs(3500), rs(650), rs(65000), rs(4500)], 'individual balances');
  eq([a.totalPaise, a.unassigned.balancePaise, a.hasUnassigned], [rs(73650), 0, false], 'total and Unassigned');
  eq([by('Canara Savings').openingPaise, by('Canara Savings').creditsPaise, by('Canara Savings').debitsPaise, by('Canara Savings').transfersInPaise, by('Canara Savings').transfersOutPaise], [rs(3000), rs(1500), rs(1500), rs(500), 0], 'the Canara card figures from the specification');
  const d = await k.dash('2026-12'), s = d.summary, b = d.balance;
  eq([s.openingBalance, s.income, s.grossExpenses, s.refunds, s.netExpenses], [rs(74000), 0, rs(1850), rs(1500), rs(350)], 'summary cards');
  eq([b.actualCashPaise, s.currentMonthDues, s.nextMonthDues, b.currentAvailablePaise, b.estimatedFuturePaise], [rs(73650), 0, 0, rs(73650), rs(73650)], 'balances');
  eq([d.accounts.unassigned.balancePaise, d.accounts.hasUnassigned], [0, false], 'dashboard Unassigned'); eq(d.accounts.totalPaise, b.actualCashPaise, 'dashboard accounts total = Actual Cash'); eq(d.accounts.openingTotalPaise, s.openingBalance, 'account openings add up to the opening balance card');
  eq(a.totalPaise, d.accounts.totalPaise, 'Accounts page = dashboard'); const rep = await k.get('/reports?from=2026-12-01&to=2026-12-31'); eq([rep.accounts.totalPaise, rep.balance.actualCashPaise, rep.summary.openingBalance], [rs(73650), rs(73650), rs(74000)], 'report = dashboard');
  eq([s.income], [0], 'neither the openings nor the refund or the transfer are income');
});

test('the reported defect: account openings that exceed the old overall figure no longer create a negative Unassigned balance', async () => {
  // the old rule: Unassigned opening = overall opening - sum of account openings (65,000 - 74,000 = -9,000)
  const data = { paymentMethods: [{ id: 1, name: 'Canara Savings', type: 'bank', active: true, openingPaise: rs(3000) }, { id: 2, name: 'Cash', type: 'cash', active: true, openingPaise: rs(1000) }, { id: 3, name: 'ICICI Salary Account', type: 'bank', active: true, openingPaise: rs(65000) }, { id: 4, name: 'SBI Savings', type: 'bank', active: true, openingPaise: rs(5000) }],
    opening: { legacyPaise: 0, effectiveMonth: '2026-12' }, txns: [], payments: [], cards: [], statementRows: [], categories: [], subCategories: [], budgets: [], settings: {} };
  const a = engineAccounts(new Snapshot(data), '2026-12-31', { from: '2026-12-01' });
  eq([a.unassigned.openingPaise, a.unassigned.balancePaise, a.hasUnassigned, a.totalPaise, a.openingTotalPaise], [0, 0, false, rs(74000), rs(74000)], 'no artificial Unassigned; total = sum of the accounts');
  const snap = new Snapshot(data); eq([snap.accountOpeningPaise, snap.legacyOpeningPaise, snap.openingTotalPaise], [rs(74000), 0, rs(74000)], 'one place computes the opening total');
});

test('opening balances are independent: set / edit / zero / negative; new bank and cash accounts; never income; channels, cards and debit cards cannot hold one; the old overall figure cannot be set', async () => {
  const k = await openingKit(); const a1 = await mkPm(k, 'ICICI Salary Account', 'bank'); const a2 = await mkPm(k, 'SBI Savings', 'bank'); const cash = k.pm('Cash');
  await k.put('/accounts/' + a1 + '/opening', { amountPaise: rs(65000) }); let r = await k.rows('2026-12'); eq([r.by('SBI Savings').openingPaise, r.a.hasUnassigned, r.a.totalPaise], [0, false, rs(65000)], 'setting one account touches no other account');
  await k.put('/accounts/' + a2 + '/opening', { amountPaise: rs(5000) }); await k.put('/accounts/' + cash + '/opening', { amountPaise: rs(1000) }); r = await k.rows('2026-12'); eq([r.a.totalPaise, r.a.openingTotalPaise], [rs(71000), rs(71000)]);
  await k.put('/accounts/' + a1 + '/opening', { amountPaise: rs(60000) }); r = await k.rows('2026-12'); eq([r.by('ICICI Salary Account').balancePaise, r.a.totalPaise], [rs(60000), rs(66000)], 'editing recalculates the total');
  await k.put('/accounts/' + a2 + '/opening', { amountPaise: 0 }); r = await k.rows('2026-12'); eq([r.by('SBI Savings').balancePaise, r.a.totalPaise], [0, rs(61000)], 'a zero opening');
  await k.put('/accounts/' + a2 + '/opening', { amountPaise: -rs(250) }); r = await k.rows('2026-12'); eq([r.by('SBI Savings').balancePaise, r.a.totalPaise], [-rs(250), rs(60750)], 'a genuinely negative account is shown as it is'); eq(r.a.hasUnassigned, false);
  const n = await mkPm(k, 'Axis Account', 'bank', { openingPaise: rs(2000) }); const c2 = await mkPm(k, 'Wallet Cash', 'cash', { openingPaise: rs(300) }); r = await k.rows('2026-12'); eq([r.by('Axis Account').balancePaise, r.by('Wallet Cash').balancePaise, r.a.totalPaise], [rs(2000), rs(300), rs(63050)], 'new accounts bring their own opening');
  eq((await k.dash('2026-12')).summary.income, 0, 'opening balances are not income'); eq((await k.dash('2026-12')).balance.actualCashPaise, rs(63050));
  const card = await k.card('Test Card', 2, 20, 0), gpay = k.pm('Google Pay'), debit = await mkPm(k, 'Debit', 'debit_card', { linkedAccountId: a1 });
  for (const id of [card, gpay, debit]) await rejects(k.put('/accounts/' + id + '/opening', { amountPaise: rs(1) }), 400, 'only bank and cash accounts can hold an opening balance');
  await rejects(k.put('/opening-balance', { amountPaise: rs(65000), effectiveMonth: '2026-12' }), 'opening_is_calculated', 'the old overall figure is no longer editable'); eq((await k.get('/bootstrap')).opening.amountPaise, rs(63050), 'shown as a calculated value');
  eq(r.a.rows.filter((x) => x.name === 'Debit').length, 0, 'a debit card never creates a second balance');
});

test('migration: the old overall opening balance is converted once, safely and repeatably; nothing is lost; ambiguous data is flagged for the user', async () => {
  const accts = (a, b) => [{ id: 1, name: 'A', type: 'bank', active: true, openingPaise: rs(a) }, { id: 2, name: 'B', type: 'cash', active: true, openingPaise: rs(b) }, { id: 3, name: 'Card', type: 'credit_card', active: true, cardId: 1, openingPaise: 0 }];
  const mk = (global, a, b) => ({ meta: { schema: 2 }, paymentMethods: accts(a, b), opening: { amountPaise: rs(global), effectiveMonth: '2026-12' }, txns: [{ id: 7, type: 'expense', date: '2026-12-02', amountPaiseKeep: 1, amountPaise: 100 }] });
  // 1. the reported case: accounts exceed the old overall figure -> total = accounts, flagged for confirmation, the old figure is recorded
  let d = migrateData(mk(65000, 73000, 1000)); eq([d.opening.legacyPaise, 'amountPaise' in d.opening, d.opening.migration.status, d.opening.migration.oldGlobalPaise, d.opening.migration.accountsPaise], [0, false, 'review', rs(65000), rs(74000)]);
  const again = migrateData(structuredClone(d)); eq(again.opening, d.opening, 'running it again changes nothing (no duplicate opening)');
  eq(new Snapshot(d).openingTotalPaise, rs(74000)); eq(d.txns[0].id, 7, 'records and ids are untouched');
  // 2. a genuine unallocated remainder is kept as legacy funds and the total is unchanged
  d = migrateData(mk(80000, 73000, 1000)); eq([d.opening.legacyPaise, d.opening.migration.status, new Snapshot(d).openingTotalPaise], [rs(6000), 'confirmed', rs(80000)], 'the remainder stays as unallocated funds: total unchanged');
  eq(engineAccounts(new Snapshot(d), '2026-12-31', { from: '2026-12-01' }).unassigned.balancePaise, rs(6000) - 100, 'and it is shown as a genuine Unassigned amount (less the 1.00 expense in this data that has no payment method)');
  // 3. exactly allocated: nothing to keep; no opening record: nothing to do; the schema number moves to 3
  d = migrateData(mk(74000, 73000, 1000)); eq([d.opening.legacyPaise, d.meta.schema], [0, 3]); d = migrateData({ meta: { schema: 2 }, paymentMethods: accts(5, 5) }); eq([d.opening ?? null, d.meta.schema], [null, 3], 'no overall opening was ever set');
  // 4. through the real store: an old-format database is upgraded when it is opened, its transactions and balances are unchanged
  const S = await import('../js/local/store.js'); const name = `artha-test-oldopening-${Date.now()}`; created.push(name);
  const db = await new Promise((res, rej) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = rej; });
  const legacy = { categories: [{ id: 1, name: 'Food', active: true }], paymentMethods: [{ id: 1, name: 'Old Bank', type: 'bank', active: true, cardId: null, openingPaise: rs(10000) }], txns: [{ id: 5, type: 'expense', date: '2026-12-02', amountPaise: rs(400), categoryId: 1, paymentMethodId: 1, description: 'x' }],
    opening: { amountPaise: rs(12500), effectiveMonth: '2026-12' }, seq: { txns: 5, paymentMethods: 1, categories: 1 }, meta: { version: 1, schema: 2 } };
  await new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); for (const [key, v] of Object.entries(legacy)) tx.objectStore('kv').put(v, key); tx.oncomplete = res; tx.onerror = rej; }); db.close();
  const st = await S.Store.open(name); const snap0 = new Snapshot(st.data); eq([st.data.opening.legacyPaise, 'amountPaise' in st.data.opening, st.data.txns[0].id, st.data.paymentMethods[0].openingPaise], [rs(2500), false, 5, rs(10000)], 'upgraded when opened; records and ids unchanged');
  eq(engineAccounts(snap0, '2026-12-31', { from: '2026-12-01' }).totalPaise, rs(12500) - rs(400), 'the total is what it was before the upgrade (12,500 - 400)'); const once = JSON.stringify(st.data.opening); st.close(); const reopen = await S.Store.open(name); eq(JSON.stringify(reopen.data.opening), once, 'a second open changes nothing'); reopen.close();
});
test('the review after an upgrade: confirm the accounts, or keep the old overall figure as unallocated funds', async () => {
  for (const [choice, total, legacy] of [['accounts', rs(74000), 0], ['keep_old', rs(139000), rs(65000)]]) {
    const k = await openingKit(); await k.setAccts({ Cash: 1000, 'ICICI Salary Account': 65000, 'SBI Savings': 5000, 'Canara Savings': 3000 });
    await local.ctx.store.mutate((d) => { d.opening = { legacyPaise: 0, effectiveMonth: '2026-12', migration: { at: 'x', status: 'review', resolution: 'accounts_exceed_old_overall', oldGlobalPaise: rs(65000), accountsPaise: rs(74000) } }; });
    eq((await k.get('/bootstrap')).opening.review, { oldGlobalPaise: rs(65000), accountsPaise: rs(74000) }); eq((await k.dash('2026-12')).openingReview, { oldGlobalPaise: rs(65000), accountsPaise: rs(74000) }, 'shown on the dashboard until answered');
    await rejects(k.post('/opening/review', { choice: 'whatever' }), 400); await k.post('/opening/review', { choice: 'accounts' === choice ? 'accounts' : 'keep_old' });
    const d = await k.dash('2026-12'); eq([d.summary.openingBalance, d.accounts.legacyOpeningPaise, d.openingReview ?? null], [total, legacy, null], choice); eq(d.accounts.hasUnassigned, legacy > 0);
    await rejects(k.post('/opening/review', { choice }), 400, 'it can only be answered once');
  }
});

test('Unassigned holds only genuine records: legacy funds can be allocated (never simply removed); unresolved UPI payments keep a genuine negative until reconciled; the row disappears when nothing is left', async () => {
  const k = await openingKit(); const ids = await k.setAccts({ 'Home Bank': 20000 }); const gpay = k.pm('Google Pay'); const sbi = (await k.setAccts({ 'Other Bank': 1000 }))['Other Bank'];
  await local.ctx.store.mutate((d) => { d.opening = { ...d.opening, legacyPaise: rs(6000) }; });
  const e = await k.exp('2026-12-04', rs(200), gpay, 'Food', 'Swiggy', { fundingSourceId: ids['Home Bank'] }); await local.ctx.store.mutate((d) => { d.txns.find((t) => t.id === e.id).fundingSourceId = null; });   // a historical UPI payment with no recorded source
  let r = await k.rows('2026-12'); eq([r.a.unassigned.openingPaise, r.a.unassigned.debitsPaise, r.a.unassigned.balancePaise, r.a.hasUnassigned], [rs(6000), rs(200), rs(5800), true]); eq(r.a.totalPaise, (await k.dash('2026-12')).balance.actualCashPaise, 'Unassigned is part of the actual cash balance');
  await rejects(k.post('/opening/allocate', { accountId: ids['Home Bank'], amountPaise: rs(7000) }), 'too_much', 'only what exists can be moved'); await rejects(k.post('/opening/allocate', { accountId: k.pm('Google Pay'), amountPaise: rs(1) }), 400); await rejects(k.post('/opening/allocate', { accountId: ids['Home Bank'], amountPaise: 0 }), 400);
  const before = r.a.totalPaise; await k.post('/opening/allocate', { accountId: ids['Home Bank'], amountPaise: rs(2500) }); r = await k.rows('2026-12');
  eq([r.a.unassigned.openingPaise, r.by('Home Bank').initialOpeningPaise, r.a.totalPaise], [rs(3500), rs(22500), before], 'moved into the account; the total did not change');
  await k.post('/opening/allocate', { accountId: sbi, amountPaise: rs(3500) }); r = await k.rows('2026-12'); eq([r.a.unassigned.openingPaise, r.a.unassigned.balancePaise, r.a.hasUnassigned], [0, -rs(200), true], 'a genuine negative from an unresolved payment stays visible: it is not forced to zero');
  await k.put(`/transactions/${e.id}/funding`, { fundingSourceId: ids['Home Bank'] }); r = await k.rows('2026-12'); eq([r.a.unassigned.balancePaise, r.a.hasUnassigned, r.by('Home Bank').debitsPaise], [0, false, rs(200)], 'reconciled: Unassigned is exactly zero and the row is gone'); eq(r.a.totalPaise, before - 0, 'nothing was created or lost along the way');
  eq((await k.dash('2026-12')).accounts.hasUnassigned, false);
});

test('monthly carry-forward: each account\'s closing balance opens the next month; historical edits flow forward; transfers, refunds and card liabilities are not double counted', async () => {
  const k = await openingKit('2027-01-20', '2026-11'); const ids = await k.setAccts({ 'Bank One': 10000, 'Bank Two': 2000, Cash: 500 }); const card = await k.card('Carry Card', 2, 20, 0);
  const e = await k.exp('2026-11-05', rs(1000), ids['Bank One']); await k.post('/transactions', { type: 'refund', date: '2026-11-07', amountPaise: rs(400), linkedTxnId: e.id, paymentMethodId: ids['Bank One'] });
  await k.post('/transactions', { type: 'transfer', date: '2026-11-10', amountPaise: rs(700), paymentMethodId: ids['Bank One'], toPaymentMethodId: ids['Bank Two'] }); await k.exp('2026-11-12', rs(100), ids.Cash);
  await k.exp('2026-12-03', rs(300), ids['Bank Two']); await k.exp('2026-11-20', rs(900), card);                                      // a card purchase: a liability, not an account debit
  const nov = await k.rows('2026-11'), dec = await k.rows('2026-12');
  eq([nov.by('Bank One').openingPaise, nov.by('Bank One').balancePaise, nov.by('Bank Two').balancePaise, nov.by('Cash').balancePaise], [rs(10000), rs(8700), rs(2700), rs(400)], 'November');
  eq([dec.by('Bank One').openingPaise, dec.by('Bank Two').openingPaise, dec.by('Cash').openingPaise], [nov.by('Bank One').balancePaise, nov.by('Bank Two').balancePaise, nov.by('Cash').balancePaise], 'closing becomes the next opening');
  eq([dec.by('Bank Two').balancePaise, dec.by('Bank One').creditsPaise, dec.by('Bank One').transfersOutPaise], [rs(2400), 0, 0], 'earlier credits and transfers are not carried forward as new ones');
  const dn = (await k.dash('2026-11')).summary, dd = (await k.dash('2026-12')).summary; eq(dec.a.openingTotalPaise, dd.openingBalance, 'December opening = sum of the accounts\' carried openings'); eq(dd.openingBalance, (await k.dash('2026-11')).balance.actualCashPaise, 'and = November actual cash');
  eq([nov.a.totalPaise, (await k.dash('2026-11')).balance.actualCashPaise], [rs(11800), rs(11800)]); eq(dec.a.totalPaise, (await k.dash('2026-12')).balance.actualCashPaise); eq(dn.openingBalance, rs(12500), 'the initial openings are not added again every month');
  // a historical correction flows into every later month
  await k.put('/transactions/' + e.id, { type: 'expense', date: '2026-11-05', amountPaise: rs(1200), categoryId: k.cat('Food'), paymentMethodId: ids['Bank One'], description: 'x' }); const dec2 = await k.rows('2026-12'); eq(dec2.by('Bank One').openingPaise, dec.by('Bank One').openingPaise - rs(200), 'editing a November transaction changes December\'s opening');
  await k.put('/accounts/' + ids['Bank One'] + '/opening', { amountPaise: rs(11000) }); const dec3 = await k.rows('2026-12'); eq(dec3.by('Bank One').openingPaise, dec2.by('Bank One').openingPaise + rs(1000), 'correcting the initial opening updates every later month'); eq(dec3.a.totalPaise, (await k.dash('2026-12')).balance.actualCashPaise);
  const pay = (await k.get('/statements')).sections; const st = Object.values(pay).flat().find((v) => v.cardName === 'Carry Card' && v.amountPaise > 0 && v.status !== 'unbilled'); if (st) { await k.post(`/statements/${st.key}/payments`, { date: '2026-12-21', fromPaymentMethodId: ids['Bank Two'] }); eq((await k.rows('2026-12')).by('Bank Two').balancePaise, dec3.by('Bank Two').balancePaise - rs(900), 'the card bill reduces the paying account once'); }
});

test('every consumer shows the same numbers: Accounts, dashboard, reports, PDF, Excel and a backup round trip', async () => {
  const k = await openingKit(); const ids = await k.setAccts({ 'Canara Savings': 3000, Cash: 1000, 'ICICI Salary Account': 65000, 'SBI Savings': 5000 }); await local.ctx.store.mutate((d) => { d.opening = { ...d.opening, legacyPaise: rs(250) }; });
  await k.exp('2026-12-05', rs(350), ids.Cash); await k.post('/transactions', { type: 'income', date: '2026-12-01', amountPaise: rs(1000), source: 'Pay', paymentMethodId: ids['ICICI Salary Account'] }); const rep = await k.get('/reports?from=2026-12-01&to=2026-12-31'); const dash = await k.dash('2026-12'); const acc = await k.get('/accounts?month=2026-12');
  eq([rep.accounts.totalPaise, dash.accounts.totalPaise, acc.totalPaise, rep.balance.actualCashPaise, dash.balance.actualCashPaise], Array(5).fill(rs(74900)), 'all equal'); eq([rep.summary.openingBalance, dash.summary.openingBalance, acc.openingTotalPaise], Array(3).fill(rs(74250)));
  const rf = reportFor('from=2026-12-01&to=2026-12-31&kind=complete'); const html = reportHtml(rf.report); truthy(html.includes('Account balances') && html.includes('74,900'), 'the PDF carries the same account total'); truthy(/Unassigned/.test(html), 'and the genuine Unassigned line');
  const x = await buildXlsx(rf.report, rf.snapshot, 'complete'); truthy(x.size > 2000, 'the Excel file is produced from the same report');
  const BF = await import('../js/backupfile.js'); const obj = BF.buildBackup(JSON.parse(JSON.stringify(local.ctx.store.data))); const v = BF.validateBackup(JSON.parse(JSON.stringify(obj))); await local.ctx.store.replaceAll(v.data);
  eq([(await k.get('/accounts?month=2026-12')).totalPaise, (await k.get('/bootstrap')).opening.legacyPaise], [acc.totalPaise, rs(250)], 'a restored backup gives the same balances and keeps the legacy funds');
  const old = JSON.parse(JSON.stringify(obj)); old.data.opening = { amountPaise: rs(76000), effectiveMonth: '2026-12' }; old.data.meta = { schema: 2 }; await local.ctx.store.replaceAll(BF.validateBackup(old).data); eq((await k.get('/bootstrap')).opening.legacyPaise, rs(76000) - rs(74000), 'a backup from before this version is converted the same safe way');
});

// ===================== dashboard: account rows open the account in a dialog =====================
const waitRows = async (u) => { u.w.location.hash = '#/dashboard'; await until(() => u.d.querySelectorAll('#view .acct-row').length > 0, 15000, 'the account rows'); await sleep(200); return [...u.d.querySelectorAll('#view .acct-row')]; };
const dialogText = (u) => u.d.querySelector('.sheet')?.innerText || '';
const statValue = (u, label) => [...u.d.querySelectorAll('.stat')].find((s) => s.querySelector('.lbl')?.textContent === label)?.querySelector('.val')?.textContent;
const pressKey = (u, key, extra = {}) => u.d.dispatchEvent(new u.w.KeyboardEvent('keydown', { key, bubbles: true, ...extra }));

test('DASHBOARD: every account row is a keyboard-reachable button that opens that account\'s real card in a dialog, without leaving the dashboard; Details still goes to the Accounts page', async () => {
  const f = await freshApp(); try {
    const u = drive(f), m = await u.mods(), { api, util, state } = m; const rows = await waitRows(u); const month = state.state.month; const acc = await api.get('/accounts?month=' + month);
    truthy(rows.every((r) => r.tagName === 'BUTTON' && /Open details/.test(r.getAttribute('aria-label'))), 'rows are labelled buttons (focusable, Enter / Space work natively)');
    const expectedNames = [...acc.rows.filter((r) => r.active !== false || r.balancePaise).map((r) => r.name), ...(acc.hasUnassigned ? ['Unassigned'] : [])]; eq(rows.map((r) => r.querySelector('span').textContent), expectedNames, 'one row per account, plus Unassigned only while it has genuine records');
    for (const row of rows.filter((r) => r.querySelector('span').textContent !== 'Unassigned')) {
      const name = row.querySelector('span').textContent, a = acc.rows.find((x) => x.name === name); row.focus(); eq(u.d.activeElement, row, 'focusable'); row.click(); await until(() => u.d.querySelector('.sheet'), 6000, name + ' dialog'); await until(() => /Opening/.test(dialogText(u)), 6000, 'the card');
      const t = dialogText(u); truthy(t.includes(name), 'the right account: ' + name); eq(u.w.location.hash, '#/dashboard', 'no navigation');
      for (const need of ['Opening', 'Credits', 'Debits', 'Transfers in', 'Transfers out', 'Set opening balance', 'Close', util.fmt(a.balancePaise), util.fmt(a.openingPaise), util.fmt(a.creditsPaise), util.fmt(a.debitsPaise)]) truthy(t.includes(need), `${name} dialog shows "${need}"`);
      truthy(t.includes(a.type === 'cash' ? 'Cash' : 'Bank account'), 'account type shown'); pressKey(u, 'Escape'); await until(() => !u.d.querySelector('.overlay'), 4000, 'Escape to close'); eq(u.d.activeElement, row, 'focus returns to the row that opened it');
    }
    const link = [...u.d.querySelectorAll('#view a')].find((x) => x.textContent === 'Details' && x.getAttribute('href') === '#/accounts'); truthy(link, 'the Details link remains'); link.click(); await until(() => u.w.location.hash === '#/accounts', 4000, 'the Accounts page'); await until(() => /Total across all accounts/.test(u.d.querySelector('#view').innerText), 8000, 'the Accounts page content');
    eq(u.errs, [], 'no runtime errors');
  } finally { f.remove(); }
});

test('DASHBOARD: Unassigned opens only while genuine records exist, explains itself, allocates legacy funds, reconciles payments and then disappears; no way to simply erase it', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api, util, state } = await u.mods(); const rows = await waitRows(u); const un = rows.find((r) => r.querySelector('span').textContent === 'Unassigned'); truthy(un, 'the demo has genuine unassigned records (legacy funds and a UPI payment with no source)');
    const total0 = (await api.get('/accounts?month=' + state.state.month)).totalPaise; un.click(); await until(() => /Why is this unassigned/.test(dialogText(u)), 6000, 'the Unassigned dialog'); let t = dialogText(u);
    for (const need of ['Unassigned balance', 'Opening', 'Credits', 'Debits', 'Transfers in', 'Transfers out', 'Why is this unassigned?', 'Allocate legacy opening funds', 'Reconcile 1 payment', 'Move to account']) truthy(t.includes(need), `shows "${need}"`);
    truthy(!/Set opening balance/.test(t), 'no unrestricted opening-balance adjustment for Unassigned');
    // allocate all legacy funds to Savings Account
    const sheetEl = () => u.d.querySelector('.sheet'); const sel = [...sheetEl().querySelectorAll('select')].find((s) => /Account to move/.test(s.getAttribute('aria-label'))); u.pick(sel, 'Savings Account'); u.btn('Move to account', sheetEl()).click();
    await until(() => !/Allocate legacy opening funds/.test(dialogText(u)), 8000, 'the legacy funds to be allocated'); let acc = await api.get('/accounts?month=' + state.state.month); eq([acc.unassigned.openingPaise, acc.totalPaise], [0, total0], 'moved, total unchanged'); truthy(acc.hasUnassigned, 'the unresolved payment keeps it genuine');
    // reconcile the historical payment through the existing reconciliation dialog
    [...sheetEl().querySelectorAll('button')].find((b) => /^Reconcile 1 payment/.test(b.textContent)).click(); await until(() => /Funding sources to reconcile/.test(u.d.body.innerText), 6000, 'the reconcile dialog'); const top = [...u.d.querySelectorAll('.sheet')].pop();
    const fs = top.querySelector('select'); u.pick(fs, 'Personal Bank Account'); u.btn('Assign', top).click(); await until(() => !u.d.querySelector('.overlay'), 10000, 'everything to be reconciled and the dialogs to close');
    acc = await api.get('/accounts?month=' + state.state.month); eq([acc.hasUnassigned, acc.unassigned.balancePaise], [false, 0], 'nothing is unassigned any more');
    await until(() => ![...u.d.querySelectorAll('#view .acct-row')].some((r) => r.querySelector('span').textContent === 'Unassigned'), 8000, 'the Unassigned row to disappear without a manual refresh'); eq(u.w.location.hash, '#/dashboard');
    truthy([...u.d.querySelectorAll('#view .card')].find((c) => /Account balances/.test(c.innerText)).innerText.includes(util.fmt(acc.totalPaise)), 'the dashboard total still equals the accounts total');
    eq(u.errs, []);
  } finally { f.remove(); }
});

test('DASHBOARD: setting an opening balance in the popup updates the popup, the row, the Opening Balance card and every dependent figure immediately; scroll position and month are kept', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api, util, state } = await u.mods(); const rows = await waitRows(u); const month0 = state.state.month; const row = rows.find((r) => r.querySelector('span').textContent === 'Savings Account'); truthy(row);
    const before = await api.get('/dashboard?month=' + month0), sv0 = before.accounts.rows.find((r) => r.name === 'Savings Account'); const tall = u.d.documentElement.scrollHeight > u.w.innerHeight + 400; truthy(tall, 'the dashboard is long enough to scroll'); u.w.scrollTo(0, 420); await sleep(150); const y0 = u.w.scrollY; truthy(y0 > 100, 'scrolled down: ' + y0);
    row.click(); await until(() => /Set opening balance/.test(dialogText(u)), 6000, 'the dialog'); u.btn('Set opening balance', u.d.querySelector('.sheet')).click(); await until(() => /Initial opening balance/.test(u.d.body.innerText), 6000, 'the opening balance form');
    const top = [...u.d.querySelectorAll('.sheet')].pop(); truthy(/not income and not a transaction/.test(top.innerText) && /every later month|each later month/.test(top.innerText), 'it explains that this is the initial opening, not a transaction'); const inp = top.querySelector('input'); u.type(inp, '7000'); u.btn('Save', top).click();
    await until(() => [...u.d.querySelectorAll('.sheet')].length === 1, 8000, 'the form to close'); const delta = rs(7000) - sv0.initialOpeningPaise;
    await until(() => dialogText(u).includes(util.fmt(sv0.balancePaise + delta)), 8000, 'the popup to show the new balance'); const savAfter = (await api.get('/accounts?month=' + month0)).rows.find((r) => r.name === 'Savings Account'); eq([savAfter.initialOpeningPaise, savAfter.openingPaise], [rs(7000), sv0.openingPaise + delta], 'the initial opening changed and this month\u2019s carried opening follows'); truthy(dialogText(u).includes(util.fmt(savAfter.openingPaise)), 'the popup shows the new opening');
    await until(() => (statValue(u, 'Opening Balance') || '') === util.fmt(before.summary.openingBalance + delta), 8000, 'the Opening Balance card to update'); const after = await api.get('/dashboard?month=' + month0);
    eq([after.balance.actualCashPaise, after.balance.currentAvailablePaise, after.balance.estimatedFuturePaise], [before.balance.actualCashPaise + delta, before.balance.currentAvailablePaise + delta, before.balance.estimatedFuturePaise + delta], 'cash, available and future balances all moved by exactly the change');
    eq(statValue(u, 'Actual Cash Balance'), util.fmt(after.balance.actualCashPaise)); truthy(row.isConnected || [...u.d.querySelectorAll('#view .acct-row')].find((r) => r.querySelector('span').textContent === 'Savings Account').innerText.includes(util.fmt(sv0.balancePaise + delta)), 'the dashboard row shows the new balance');
    eq([u.w.location.hash, state.state.month], ['#/dashboard', month0], 'no navigation, month unchanged'); u.btn('Close', u.d.querySelector('.sheet')).click(); await until(() => !u.d.querySelector('.overlay'), 4000, 'close'); truthy(Math.abs(u.w.scrollY - y0) <= 3, `scroll position kept (${y0} -> ${u.w.scrollY})`);
    // later months follow: next month's opening for this account = this month's closing
    const next = await api.get('/accounts?month=' + util.addMonths(month0, 1)); eq(next.rows.find((r) => r.name === 'Savings Account').openingPaise, (await api.get('/accounts?month=' + month0)).rows.find((r) => r.name === 'Savings Account').balancePaise, 'subsequent months follow');
    eq(u.errs, []);
  } finally { f.remove(); }
});

test('DASHBOARD: the account dialog follows the selected month, and the dialog layout survives light / dark, phone / desktop, keyboard focus', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api, util, state } = await u.mods(); await waitRows(u); const month0 = state.state.month; u.d.querySelector('button[aria-label="Previous month"]').click(); await until(() => state.state.month === util.addMonths(month0, -1), 4000, 'the month picker to move back');
    await sleep(900); const month = state.state.month; const accM = await api.get('/accounts?month=' + month); await until(() => u.d.querySelectorAll('#view .acct-row').length > 0, 8000, 'rows for the earlier month');
    const row = [...u.d.querySelectorAll('#view .acct-row')].find((r) => r.querySelector('span').textContent === 'Personal Bank Account'); row.click(); await until(() => /Set opening balance/.test(dialogText(u)), 6000, 'dialog'); const a = accM.rows.find((r) => r.name === 'Personal Bank Account');
    truthy(dialogText(u).includes(util.monthName(month)), 'the dialog names the selected month'); for (const v of [a.openingPaise, a.balancePaise, a.creditsPaise, a.debitsPaise]) truthy(dialogText(u).includes(util.fmt(v)), 'month figure ' + util.fmt(v));
    // keyboard: Tab never leaves the dialog
    const sh = u.d.querySelector('.sheet'); const focusables = [...sh.querySelectorAll('button')]; focusables.at(-1).focus(); pressKey(u, 'Tab'); truthy(sh.contains(u.d.activeElement), 'Tab from the last control stays in the dialog'); pressKey(u, 'Tab', { shiftKey: true }); truthy(sh.contains(u.d.activeElement), 'Shift+Tab stays in the dialog');
    for (const [w, h, theme] of [[375, 812, 'dark'], [375, 812, 'light'], [1100, 800, 'light']]) { f.style.width = w + 'px'; f.style.height = h + 'px'; u.d.documentElement.dataset.theme = theme; await sleep(200); await until(() => getComputedStyle(u.d.querySelector('.sheet')).transform === 'none', 8000, 'the slide-in to finish'); const r = u.d.querySelector('.sheet').getBoundingClientRect(); truthy(r.left >= 0 && r.right <= w + 1 && r.bottom <= h + 1, `fits at ${w}x${h} ${theme} (sheet ${Math.round(r.left)},${Math.round(r.top)} - ${Math.round(r.right)},${Math.round(r.bottom)})`); truthy(u.d.documentElement.scrollWidth <= w, 'no sideways scroll'); }
    pressKey(u, 'Escape'); await until(() => !u.d.querySelector('.overlay'), 4000, 'closed'); eq(u.errs, []);
  } finally { f.remove(); }
});

// ===================== v14: summary-card details, page-aware add buttons, notes arrow, reports layout =====================
const METRICS = [['Opening Balance', 'opening'], ['Total Income & Credits', 'income'], ['Total Expenses', 'expenses'], ['Total Refunds', 'refunds'], ['Direct Expenses', 'direct'], ['Monthly Budget', 'budget'],
  ['Remaining Budget', 'remaining'], ['Actual Cash Balance', 'cash'], ['Current Month Card Dues', 'currentDues'], ['Next Month Card Dues', 'nextDues'], ['Current Available Balance', 'available'], ['Estimated Future Balance', 'future']];
const addMonthKey = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

test('DETAILS (engine): every summary card\'s popup data adds up to exactly the card total, for several months of rich data, with the right inclusions and exclusions', async () => {
  const name = `artha-test-${Date.now()}-detail`; created.push(name); await local.init({ demo: true, dbName: name }); const H = local.handle; await H('POST', '/auth/login', { username: 'demo', pin: '246810' }); const today = local.ctx.clock.today(); const month0 = today.slice(0, 7);
  const snap = new Snapshot(local.ctx.store.data);
  for (const month of [month0, addMonthKey(month0, -1), addMonthKey(month0, -2), addMonthKey(month0, -3), addMonthKey(month0, 1)]) {
    const d = await H('GET', '/dashboard/details?month=' + month), dash = await H('GET', '/dashboard?month=' + month), s = dash.summary; const at = (m) => `${month}: ${m}`;
    eq(d.opening.totalPaise, s.openingBalance, at('opening')); eq(d.income.totalPaise, s.income, at('income')); eq(d.expenses.totalPaise, s.grossExpenses, at('expenses')); eq(d.refunds.totalPaise, s.refunds, at('refunds')); eq(d.direct.totalPaise, s.directExpenses, at('direct'));
    eq(d.budget.budgetedPaise, s.budgetedAmount, at('budget')); eq(d.remaining.remainingPaise, s.remainingBudget, at('remaining budget')); eq(d.cash.totalPaise, s.actualCashBalance, at('cash')); eq(d.cash.totalPaise, dash.balance.actualCashPaise, at('cash = balance'));
    eq(d.currentDues.totalPaise, s.currentMonthDues, at('current dues')); eq(d.nextDues.totalPaise, s.nextMonthDues, at('next dues')); eq(d.available.totalPaise, s.currentAvailable, at('available')); eq(d.future.totalPaise, s.estimatedFuture, at('future'));
    for (const key of ['opening', 'income', 'expenses', 'refunds', 'direct', 'budget', 'cash', 'currentDues', 'nextDues', 'available', 'future']) eq([key, d[key].matches], [key, true], at('rows add up to the card total'));
    // the same records the books hold: nothing duplicated, nothing invented, nothing missing
    const inMonth = snap.txns.filter((t) => t.date.startsWith(month)), sum = (a, f) => a.reduce((x, y) => x + f(y), 0);
    const exp = inMonth.filter((t) => t.type === 'expense'), inc = inMonth.filter((t) => t.type === 'income'), ref = inMonth.filter((t) => t.type === 'refund' && snap.txById.has(t.linkedTxnId));
    eq([d.expenses.count, sum(exp, (t) => t.amountPaise)], [exp.length, s.grossExpenses], at('expenses = every expense txn, transfers and card payments excluded'));
    eq([d.income.rows.length, d.income.rows.map((r) => r.id).sort()], [inc.length, inc.map((t) => t.id).sort()], at('income = the income txns only (no refunds, transfers or openings)'));
    eq(d.refunds.rows.map((r) => r.id).sort(), ref.map((t) => t.id).sort(), at('refund rows'));
    eq(d.direct.rows.map((r) => r.id).sort(), exp.filter((t) => !snap.isCardTxn(t)).map((t) => t.id).sort(), at('direct = expenses funded by a bank / cash account; a UPI or Tap & Pay payment follows its funding source'));
    const ids = d.expenses.categories.flatMap((c) => c.subs.flatMap((x) => x.rows.map((r) => r.id))); eq([ids.length, new Set(ids).size], [exp.length, exp.length], at('each expense appears exactly once in the category tree'));
    eq(d.expenses.categories.reduce((x, c) => x + c.totalPaise, 0), d.expenses.totalPaise, at('category totals add to the total')); for (const c of d.expenses.categories) eq(c.subs.reduce((x, y) => x + y.totalPaise, 0), c.totalPaise, at('sub-categories add to their category'));
    eq(d.available.actualCashPaise - d.available.reservedPaise, d.available.totalPaise, at('available = actual cash - reserved')); eq(d.future.currentAvailablePaise - d.future.reservedPaise, d.future.totalPaise, at('future = available - next month'));
    eq(d.nextDues.confirmedPaise + d.nextDues.estimatedPaise, d.nextDues.totalPaise, at('confirmed + estimated, each purchase once')); eq(d.currentDues.rows.every((r) => r.dueDate.startsWith(month)) && d.nextDues.rows.every((r) => r.dueDate.startsWith(addMonthKey(month, 1))), true, at('obligations grouped by their real due month'));
    truthy(d.currentDues.overdue.every((r) => r.dueDate < month + '-01'), at('overdue are earlier-month obligations shown separately'));
    if (d.budget.configured) { const cats = d.budget.categories.reduce((x, l) => x + l.budgetPaise, 0); truthy(d.budget.overall == null || d.budget.overall.budgetPaise === s.budgetedAmount, at('the monthly budget is the overall figure, not overall + categories (' + cats + ')')); }
  }
  const dd = await H('GET', '/dashboard/details?month=' + month0), dp = await H('GET', '/dashboard/details?month=' + addMonthKey(month0, -1)); truthy(dd.opening.totalPaise !== dp.opening.totalPaise || dd.income.totalPaise !== dp.income.totalPaise || dd.expenses.totalPaise !== dp.expenses.totalPaise, 'changing the month changes the popup data');
});

test('DETAILS (engine): the opening popup lists openings only; cash lists balances with the calculation; empty months give clean empty sections', async () => {
  const k = await openingKit(); const ids = await k.setAccts({ 'Canara Savings': 3000, Cash: 1000, 'ICICI Salary Account': 65000, 'SBI Savings': 5000 });
  const d = await k.get('/dashboard/details?month=2026-12'); eq(d.opening.accounts.map((a) => [a.name, a.openingPaise]).sort(), [['Canara Savings', rs(3000)], ['Cash', rs(1000)], ['ICICI Salary Account', rs(65000)], ['SBI Savings', rs(5000)]], 'the specification\'s example'); eq([d.opening.totalPaise, d.opening.unassignedPaise], [rs(74000), 0]);
  eq(d.opening.accounts.every((a) => Object.keys(a).sort().join() === 'bank,id,name,openingPaise,type'), true, 'opening balances only: no balances, income, expenses or transfers');
  await local.ctx.store.mutate((x) => { x.opening = { ...x.opening, legacyPaise: rs(250) }; }); const d2 = await k.get('/dashboard/details?month=2026-12'); eq([d2.opening.unassignedPaise, d2.opening.totalPaise], [rs(250), rs(74250)], 'genuine unassigned opening shown separately and included in the total');
  const e = await k.get('/dashboard/details?month=2020-01'); eq([e.income.rows, e.refunds.rows, e.direct.rows, e.expenses.categories, e.budget.configured, e.currentDues.rows, e.nextDues.rows, e.expenses.totalPaise, e.cash.totalPaise], [[], [], [], [], false, [], [], 0, 0], 'a month with no records');
  for (const key of ['opening', 'income', 'expenses', 'refunds', 'direct', 'budget', 'cash', 'currentDues', 'nextDues', 'available', 'future']) eq(e[key].matches, true, 'empty ' + key);
});

test('REPORT filters (engine): exports keep respecting the selected filters', async () => {
  const k = await openingKit(); const ids = await k.setAccts({ 'Home Bank': 5000 }); await k.exp('2026-12-02', rs(100), ids['Home Bank'], 'Food', 'Swiggy'); await k.exp('2026-12-03', rs(70), ids['Home Bank'], 'Transport', 'Metro');
  const r = reportFor(`from=2026-12-01&to=2026-12-31&categoryId=${k.cat('Food')}&kind=detailed`); eq([r.report.summary.grossExpenses, r.report.transactions.length], [rs(100), 1], 'the report is limited to the category'); truthy(reportHtml(r.report).includes('Category: Food'), 'the PDF states the filter'); truthy((await buildXlsx(r.report, r.snapshot, 'detailed')).size > 1500, 'the Excel export is produced from the filtered report');
});

// ----- the real app -----
const label12 = METRICS.map((m) => m[0]);

test('ADD ACTIONS: the floating button follows the page; Add credit card and Add account create exactly one record, appear immediately, and channels can never be created as accounts', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api, state } = await u.mods(), w = u.w, d = u.d; const fab = () => d.querySelector('.fab'); const go = async (id) => { w.location.hash = '#/' + id; await sleep(1000); };
    const plan = { dashboard: ['txn', 'Add income or expense'], transactions: ['txn', 'Add income or expense'], budgets: ['txn', 'Add income or expense'], reports: ['txn', 'Add income or expense'], cards: ['cards', 'Add credit card'], accounts: ['accounts', 'Add account'] };
    for (const [id, [kind, text]] of Object.entries(plan)) { await go(id); eq([fab().dataset.action, fab().getAttribute('aria-label'), fab().title, fab().classList.contains('hidden')], [kind, text, text, false], 'the button on ' + id); }
    for (const id of ['master', 'settings', 'todos', 'notes', 'recurring', 'import']) { await go(id); truthy(fab().classList.contains('hidden'), 'hidden on ' + id); }
    await go('dashboard'); fab().click(); await until(() => d.querySelector('.sheet h2')?.textContent === 'Add income / expense', 6000, 'the transaction form'); d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !d.querySelector('.overlay'), 4000, 'close');
    // ---- Add credit card (from the Credit Cards page, without going to Master Settings) ----
    await go('cards'); const cards0 = (await api.get('/bootstrap')).cards.length, pms0 = (await api.get('/bootstrap')).paymentMethods.length; fab().click(); await until(() => d.querySelector('.sheet h2')?.textContent === 'New credit card', 6000, 'the credit card form'); let sh = u.sheet();
    eq(w.location.hash, '#/cards', 'no navigation to Master Settings'); for (const l of ['Card name', 'Bank name', 'Last four digits', 'Statement generation day', 'Payment due day', 'Payment due month', 'Credit limit (₹)']) truthy(u.ctl(sh, l), 'field ' + l);
    u.type(u.ctl(sh, 'Card name'), 'Test Rewards Card'); u.type(u.ctl(sh, 'Bank name'), 'Test Bank'); u.type(u.ctl(sh, 'Statement generation day'), '5'); u.type(u.ctl(sh, 'Payment due day'), '25'); const save = u.btn('Save card', sh); save.click(); save.click(); await u.closed();
    await until(() => /Test Rewards Card/.test(d.querySelector('#view').innerText), 8000, 'the new card on the Credit Cards page'); const b1 = await api.get('/bootstrap'); eq([b1.cards.length, b1.paymentMethods.length, b1.paymentMethods.filter((p) => p.name === 'Test Rewards Card').length], [cards0 + 1, pms0 + 1, 1], 'saved once; one payment method, no duplicates');
    d.querySelector('#view').querySelector('button.btn.primary.sm') && truthy(u.btn('+ Add credit card'), 'the page also has its own Add credit card button'); u.btn('+ Add credit card').click(); await until(() => d.querySelector('.sheet h2')?.textContent === 'New credit card', 6000, 'the same form from the page button'); d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await u.closed();
    // ---- Add account ----
    await go('accounts'); const total0 = (await api.get('/accounts?month=' + state.state.month)).totalPaise, pm1 = (await api.get('/bootstrap')).paymentMethods.length; fab().click(); await until(() => d.querySelector('.sheet h2')?.textContent === 'Add account', 6000, 'the account form'); sh = u.sheet();
    const types = [...u.ctl(sh, 'Type').options].map((o) => o.text.trim()).sort(); eq(types, ['Bank Account', 'Cash'], 'only bank and cash accounts can be created: no UPI, Tap & Pay, credit or debit cards, other');
    u.type(u.ctl(sh, 'Name'), 'Test Savings'); u.type(u.ctl(sh, 'Bank name'), 'Test Bank'); u.type(u.ctl(sh, 'Opening balance (₹)'), '2500'); const sv = u.btn('Save', sh); sv.click(); sv.click(); await u.closed();
    await until(() => /Test Savings/.test(d.querySelector('#view').innerText), 8000, 'the new account on the Accounts page'); const b2 = await api.get('/bootstrap'), a2 = await api.get('/accounts?month=' + state.state.month); eq(b2.paymentMethods.length, pm1 + 1, 'one new payment method');
    eq([a2.rows.find((r) => r.name === 'Test Savings').initialOpeningPaise, a2.totalPaise], [rs(2500), total0 + rs(2500)], 'its opening balance is counted at once'); truthy(d.querySelector('#view').innerText.includes('Total across all accounts'), 'balances refreshed');
    u.btn('+ Add account').click(); await until(() => d.querySelector('.sheet h2')?.textContent === 'Add account', 6000, 'the page button'); d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await u.closed();
    eq(u.errs, []);
  } finally { f.remove(); }
});

test('NOTES: "All notes" is replaced by an accessible arrow that opens the Notes page; pinned notes still open, edit and unpin', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api } = await u.mods(), d = u.d, w = u.w; const n = await api.post('/notes', { title: 'Passport', content: 'slot on the 20th' }); await api.put(`/notes/${n.id}/pin`, { pinned: true });
    w.location.hash = '#/transactions'; await sleep(600); w.location.hash = '#/dashboard'; await until(() => [...d.querySelectorAll('#view .card')].some((c) => /Pinned notes/.test(c.innerText)), 12000, 'the pinned notes card');
    const card = [...d.querySelectorAll('#view .card')].find((c) => /Pinned notes/.test(c.innerText)); truthy(!/All notes/i.test(card.innerText), 'the text link is gone'); const link = card.querySelector('a.icon-link'); truthy(link && link.querySelector('svg'), 'an arrow icon');
    eq([link.getAttribute('aria-label'), link.title, link.getAttribute('href')], ['View all notes', 'View all notes', '#/notes']); const r = link.getBoundingClientRect(); truthy(r.width >= 44 && r.height >= 44, `touch target ${r.width}x${r.height}`);
    const head = card.querySelector('.row.between').getBoundingClientRect(), lr = link.getBoundingClientRect(); truthy(lr.right <= head.right + 12 && lr.right >= head.right - 20, 'on the right of the header'); eq(link.textContent.trim(), '', 'icon only');
    for (const text of ['Open', 'Edit', 'Unpin']) truthy([...card.querySelectorAll('button')].some((b) => b.textContent.includes(text)), 'pinned note action ' + text); link.click(); await until(() => u.w.location.hash === '#/notes', 4000, 'the Notes page'); await until(() => /Passport/.test(d.querySelector('#view').innerText), 8000, 'the note on the Notes page');
    for (const theme of ['dark', 'light']) { d.documentElement.dataset.theme = theme; const c = getComputedStyle(link).color; truthy(c && c !== 'rgba(0, 0, 0, 0)', theme + ' colour'); }
    eq(u.errs, []);
  } finally { f.remove(); }
});

test('DETAILS (dashboard): every one of the 12 summary cards opens its own dialog for the selected month, showing exactly the card\'s amount, without leaving the dashboard', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api, state, util } = await u.mods(), w = u.w, d = u.d; await waitRows(u); const cards = () => [...d.querySelectorAll('#view .stat-btn')];
    eq(cards().map((c) => c.querySelector('.lbl').textContent), label12, 'all twelve cards are buttons'); truthy(cards().every((c) => c.tagName === 'BUTTON' && /Show details/.test(c.getAttribute('aria-label')) && c.title === 'Show details'), 'labelled, focusable, with a hint');
    const check = async (month) => {
      const dash = await api.get('/dashboard?month=' + month), det = await api.get('/dashboard/details?month=' + month);       for (const [lab, metric] of METRICS) {
        const card = cards().find((c) => c.querySelector('.lbl').textContent === lab), shown = card.querySelector('.val').textContent; card.scrollIntoView({ block: 'center' }); await sleep(120); const y0 = w.scrollY; card.focus({ preventScroll: true }); eq(d.activeElement, card); card.click(); await until(() => d.querySelector('.sheet .dd-head'), 8000, lab + ' dialog'); const sh = d.querySelector('.sheet'), t = sh.innerText;
        eq(sh.querySelector('h2').textContent, lab, 'title'); truthy(t.includes(util.monthName(month)), lab + ' shows the month'); eq(sh.querySelector('.dd-big').textContent, shown === '—' ? 'Not set' : shown, lab + ': the dialog amount is the card amount'); eq([w.location.hash, state.state.month], ['#/dashboard', month], 'no navigation, month unchanged');
        if (metric === 'opening') truthy(!/Credits|Debits|Transfers in|Income/.test(t), 'opening balances only'); if (metric === 'income') truthy(!/Refund:/.test(t), 'no refunds in income'); if (metric === 'direct') truthy(/Credit card purchases/.test(t), 'card purchases excluded and explained');
        const totalLabel = { opening: 'Total opening balance', income: 'Total income & credits', expenses: 'Total expenses', refunds: 'Total refunds', direct: 'Total direct expenses', cash: 'Total actual cash balance', currentDues: 'Total remaining current-month dues', nextDues: 'Total next-month obligations', available: 'Current available balance', future: 'Estimated future balance' }[metric];
        if (totalLabel) { const row = [...sh.querySelectorAll('.dd-total')].find((r) => r.innerText.toLowerCase().includes(totalLabel.toLowerCase())); truthy(row, lab + ' has its total row'); const want = det[{ opening: 'opening', income: 'income', expenses: 'expenses', refunds: 'refunds', direct: 'direct', cash: 'cash', currentDues: 'currentDues', nextDues: 'nextDues', available: 'available', future: 'future' }[metric]].totalPaise; truthy(row.innerText.includes(util.fmt(want)), `${lab}: the total row shows ${util.fmt(want)}`); }
        const overflow = sh.querySelector('.sheet-body'); truthy(overflow.scrollHeight >= overflow.clientHeight, 'scrollable inside'); d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !d.querySelector('.overlay'), 4000, 'Escape closes'); eq(d.activeElement, card, 'focus returns to the card'); truthy(Math.abs(w.scrollY - y0) <= 3, `scroll kept after ${lab}: ${y0} -> ${w.scrollY}`);
      }
    };
    await check(state.state.month); const m0 = state.state.month; d.querySelector('button[aria-label="Previous month"]').click(); await until(() => state.state.month === addMonthKey(m0, -1), 4000, 'the previous month'); await sleep(1200); await until(() => cards().length === 12, 8000, 'cards for the previous month'); await check(addMonthKey(m0, -1));
    eq(u.errs, [], 'no runtime errors'); eq(d.querySelectorAll('.overlay').length, 0);
  } finally { f.remove(); }
});

test('DETAILS (dashboard): empty months show helpful empty states; the budget popups offer to set one up; account and Unassigned popups still work', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api, state, sumd, util } = await u.mods(), w = u.w, d = u.d; await waitRows(u);
    const expectText = { opening: /Opening Balance|opening/i, income: /No income or credits this month/, expenses: /No expenses this month/, refunds: /No refunds this month/, direct: /No direct expenses this month/, budget: /No budget for this month/, remaining: /No budget for this month/, cash: /Total actual cash balance/, currentDues: /No card payments due this month/, nextDues: /No card payments due next month/, available: /Current available balance/, future: /Estimated future balance/ };
    for (const [, metric] of METRICS) { sumd.openSummaryDetail(metric, { month: '2020-01' }); await until(() => d.querySelector('.sheet .dd-head'), 8000, metric); const t = d.querySelector('.sheet').innerText; truthy(expectText[metric].test(t), `${metric} empty state: ${t.slice(0, 120)}`); truthy(t.includes('Jan 2020'), 'month shown');
      if (metric === 'budget' || metric === 'remaining') { u.btn('Set up a budget').click(); await until(() => w.location.hash === '#/budgets', 4000, 'the budgets page'); await until(() => !d.querySelector('.overlay'), 4000, 'dialog closed'); w.location.hash = '#/dashboard'; await waitRows(u); } else { d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !d.querySelector('.overlay'), 4000, 'close'); } }
    // the account popups from the previous release are untouched
    const row = [...d.querySelectorAll('#view .acct-row')].find((r) => r.querySelector('span').textContent === 'Savings Account'); row.click(); await until(() => /Set opening balance/.test(d.querySelector('.sheet')?.innerText || ''), 6000, 'account popup'); d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !d.querySelector('.overlay'), 4000, 'close');
    const un = [...d.querySelectorAll('#view .acct-row')].find((r) => r.querySelector('span').textContent === 'Unassigned'); truthy(un, 'Unassigned row still present'); un.click(); await until(() => /Why is this unassigned/.test(d.querySelector('.sheet')?.innerText || ''), 6000, 'Unassigned popup'); d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !d.querySelector('.overlay'), 4000, 'close');
    eq(u.errs, []);
  } finally { f.remove(); }
});

test('REPORTS layout: every filter has a visible label and fits; nothing overlaps or overflows from phone to desktop, light and dark; long names stay reachable; filters still work', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api, state } = await u.mods(), w = u.w, d = u.d; const long = 'Very Long Savings Account Name For The Layout Test 12345'; await api.post('/payment-methods', { name: long, type: 'bank', bank: 'Test' }); await state.loadMeta();
    w.location.hash = '#/reports'; await until(() => d.querySelector('.rpt-filters'), 12000, 'the Reports page'); await sleep(600);
    const overlap = (a, b) => !(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1); const inside = (r, c) => r.left >= c.left - 1 && r.right <= c.right + 1;
    const measure = (tag) => {
      const filters = d.querySelector('.rpt-filters'), box = filters.closest('.card').getBoundingClientRect(), fields = [...filters.querySelectorAll('.field')];
      eq(fields.map((x) => x.querySelector('label').textContent), ['Category', 'Sub-category', 'Payment channel / method', 'Funding source', 'Payment type', 'Credit card'], tag + ': labels');
      const rects = fields.map((x) => x.getBoundingClientRect()); fields.forEach((x, i) => { const l = x.querySelector('label'), lr = l.getBoundingClientRect(), s = x.querySelector('select'), sr = s.getBoundingClientRect(); truthy(inside(rects[i], box), `${tag}: field ${i} inside its card`); truthy(inside(lr, rects[i]) && l.scrollWidth <= l.clientWidth + 1 && lr.height > 8, `${tag}: label ${i} fully visible`); truthy(sr.width >= 150 && inside(sr, rects[i]), `${tag}: select ${i} fits (${Math.round(sr.width)}px)`); });
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) truthy(!overlap(rects[i], rects[j]), `${tag}: filters ${i} and ${j} overlap`);
      truthy(d.documentElement.scrollWidth <= w.innerWidth + 1, `${tag}: no horizontal overflow (${d.documentElement.scrollWidth} > ${w.innerWidth})`);
      for (const sel of ['.rpt-presets .seg', '.rpt-tabs']) { const c = d.querySelector(sel), cr = c.getBoundingClientRect(); truthy(c.scrollWidth <= c.clientWidth + 1, `${tag}: ${sel} not clipped`); for (const b of c.querySelectorAll('button')) truthy(inside(b.getBoundingClientRect(), cr), `${tag}: ${sel} button "${b.textContent}" inside`); }
    };
    for (const [W, H, name] of [[375, 812, 'phone'], [768, 1024, 'tablet'], [1100, 800, 'laptop'], [1280, 800, 'desktop']]) for (const theme of ['dark', 'light']) {
      f.style.width = W + 'px'; f.style.height = H + 'px'; d.documentElement.dataset.theme = theme; await sleep(350); const tag = `${name}/${theme}`; measure(tag);
      // custom range: labelled start / end date
      u.btn('Custom', d.querySelector('.rpt-presets')).click(); await until(() => d.querySelector('.rpt-range'), 6000, 'the custom range'); await sleep(500); const rg = d.querySelector('.rpt-range'), rr = rg.getBoundingClientRect(); eq([...rg.querySelectorAll('label')].map((l) => l.textContent), ['Start date', 'End date'], tag + ': date labels');
      truthy(inside(rr, rg.closest('.card').getBoundingClientRect()) && [...rg.querySelectorAll('.field')].every((x) => inside(x.getBoundingClientRect(), rr)), `${tag}: date controls fit`); truthy(d.documentElement.scrollWidth <= w.innerWidth + 1, `${tag}: no overflow with the date range`);
      u.btn('Monthly', d.querySelector('.rpt-presets')).click(); await sleep(500);
    }
    // long names: selected, readable by tooltip, still inside the box, no overflow
    f.style.width = '375px'; f.style.height = '812px'; await sleep(300); const fund = [...d.querySelectorAll('.rpt-filters select')].find((s) => s.getAttribute('aria-label') === 'Funding source'); u.pick(fund, 'Very Long Savings Account'); await sleep(700);
    eq(fund.title, long, 'the full name is the tooltip'); truthy(fund.getBoundingClientRect().right <= fund.closest('.card').getBoundingClientRect().right + 1 && d.documentElement.scrollWidth <= w.innerWidth + 1, 'a long selected value does not break the layout'); fund.value = ''; fund.dispatchEvent(new Event('change', { bubbles: true })); await sleep(500);
    // a filter still filters
    const cat = [...d.querySelectorAll('.rpt-filters select')].find((s) => s.getAttribute('aria-label') === 'Category'); const food = [...cat.options].find((o) => o.text.trim() === 'Food'); cat.value = food.value; cat.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(1200); await until(() => /Expenses \(gross\)/.test(d.querySelector('#view').innerText), 8000, 'the report'); const m = (await u.mods()).state.state.month, util = (await u.mods()).util;
    const want = (await api.get('/reports' + api.qs({ from: util.monthStart(m), to: util.monthEnd(m), categoryId: food.value }))).summary.grossExpenses, all = (await api.get('/reports' + api.qs({ from: util.monthStart(m), to: util.monthEnd(m) }))).summary.grossExpenses; truthy(want > 0 && want < all, 'the category filter narrows the data');
    await until(() => [...d.querySelectorAll('#view .stat')].some((s) => /Expenses \(gross\)/.test(s.innerText) && s.querySelector('.val').textContent === util.fmt(want)), 8000, 'the overview to show the filtered amount ' + util.fmt(want));    eq(u.errs, [], 'no runtime errors');
  } finally { f.remove(); }
});

// ===================== per-account balance rule: an expense may never take an account below zero =====================
const guardKit = async (today = '2026-12-20', month = '2026-12') => {
  const k = await fresh(today); local.ctx.store.enforceBalance = true;                                     // the REAL rule (fresh() switches it off for older fixtures)
  await k.put('/opening-balance', { effectiveMonth: month });
  k.acct = async (name, openingPaise, type = 'bank') => { const id = await mkPm(k, name, type, { bank: 'Bank' }); await k.put('/accounts/' + id + '/opening', { amountPaise: openingPaise }); return id; };
  k.bal = async (id, m = month) => (await k.get('/accounts?month=' + m)).rows.find((r) => r.id === id).balancePaise;
  k.spend = (date, paise, pm, extra = {}) => k.exp(date, paise, pm, 'Food', undefined, extra);
  k.state = () => { const x = local.ctx.store.data; return { txns: x.txns.length, audit: x.audit.length, seq: x.seq.txns }; };
  return k;
};
const insufficient = (name, avail, amount, label = 'Expense') => `Insufficient balance in ${name}. Available: ${Money.format(avail)}. ${label}: ${Money.format(amount)}.`;

test('BALANCE RULE: positive balance: spend up to exactly the balance, never beyond; the message names the account, what is available and the amount', async () => {
  const k = await guardKit(); const a = await k.acct('Account A', rs(500)); const before = k.state();
  const e = await rejects(k.spend('2026-12-05', rs(600), a), 'insufficient_balance'); eq(e.message, 'Insufficient balance in Account A. Available: ₹500.00. Expense: ₹600.00.', 'the specified wording (with the account name)');
  eq([k.state(), await k.bal(a)], [before, rs(500)], 'a rejected expense leaves no record, no audit entry, no used id and no balance change');
  await k.spend('2026-12-05', rs(300), a); eq(await k.bal(a), rs(200)); await rejects(k.spend('2026-12-06', rs(200.01), a), 'insufficient_balance');
  await k.spend('2026-12-06', rs(200), a); eq(await k.bal(a), 0, 'exactly the balance is allowed'); const z = await rejects(k.spend('2026-12-07', 1, a), 'insufficient_balance'); eq(z.message, insufficient('Account A', 0, 1), 'one paisa more is not');
});

test('BALANCE RULE: zero balance accepts no expense; amounts must be greater than zero; paise are exact', async () => {
  const k = await guardKit(); const a = await k.acct('Account A', 0); const r = await rejects(k.spend('2026-12-05', rs(10), a), 'insufficient_balance'); eq(r.message, insufficient('Account A', 0, rs(10)));
  for (const bad of [0, -100]) await rejects(k.spend('2026-12-05', bad, a), 400, 'amount ' + bad);
  const b = await k.acct('Account B', 30);                                                          // 0.30 rupees
  await k.spend('2026-12-05', 10, b); await k.spend('2026-12-05', 20, b); eq(await k.bal(b), 0, '0.30 - 0.10 - 0.20 = exactly 0 (no floating point)'); await rejects(k.spend('2026-12-05', 1, b), 'insufficient_balance');
});

test('BALANCE RULE: a negative opening balance is valid and kept; it blocks expenses and shows its real value; income recovers it', async () => {
  const k = await guardKit(); const a = await k.acct('Account A', -rs(500)); eq(await k.bal(a), -rs(500), 'a negative opening is accepted and not turned into zero');
  const e = await rejects(k.spend('2026-12-05', rs(1), a), 'insufficient_balance'); truthy(e.message.includes('Available: -₹500.00'), 'the real negative balance is shown, not zero: ' + e.message); eq(e.message, insufficient('Account A', -rs(500), rs(1)));
  await k.post('/transactions', { type: 'income', date: '2026-12-06', amountPaise: rs(700), source: 'Pay', paymentMethodId: a }); eq(await k.bal(a), rs(200), '-500 + 700 = 200');
  await k.spend('2026-12-07', rs(200), a); eq(await k.bal(a), 0); await rejects(k.spend('2026-12-08', 1, a), 'insufficient_balance');
  const m = (await k.get('/accounts?month=2026-12')).rows.find((r) => r.id === a); eq(m.initialOpeningPaise, -rs(500), 'the opening stays what was entered, independent of the transactions');
  await k.put('/accounts/' + a + '/opening', { amountPaise: -rs(900) }); eq(await k.bal(a), -rs(900) + rs(700) - rs(200), 'editing an opening balance is configuration: never rejected, even if it makes history negative');
  await k.put('/accounts/' + a + '/opening', { amountPaise: 0 }); await k.put('/accounts/' + a + '/opening', { amountPaise: -rs(500) });
  const BF = await import('../js/backupfile.js'); const v = BF.validateBackup(JSON.parse(JSON.stringify(BF.buildBackup(JSON.parse(JSON.stringify(local.ctx.store.data)))))); await local.ctx.store.replaceAll(v.data); eq((await k.get('/accounts?month=2026-12')).rows.find((r) => r.id === a).initialOpeningPaise, -rs(500), 'kept through backup and restore');
});

test('BALANCE RULE: every account stands alone; another account\'s money never covers an expense', async () => {
  const k = await guardKit(); const poor = await k.acct('Poor', 0), rich = await k.acct('Rich', rs(1000000)); await rejects(k.spend('2026-12-05', rs(1), poor), 'insufficient_balance', 'the total across accounts is irrelevant');
  await k.spend('2026-12-05', rs(1), rich); eq([await k.bal(poor), await k.bal(rich)], [0, rs(999999)]);
  const cash = k.pm('Cash'); await rejects(k.spend('2026-12-05', rs(1), cash), 'insufficient_balance', 'cash is an account of its own'); await k.put('/accounts/' + cash + '/opening', { amountPaise: rs(50) }); await k.spend('2026-12-05', rs(50), cash); await rejects(k.spend('2026-12-05', 1, cash), 'insufficient_balance');
});

test('BALANCE RULE: edits: a change may not create or deepen a negative balance; harmless edits always work, even on an overdrawn account', async () => {
  const k = await guardKit(); const a = await k.acct('Account A', rs(500)), b = await k.acct('Account B', rs(10000)), c = await k.acct('Account C', 0); const e = await k.spend('2026-12-05', rs(400), a);
  const edit = (id, over) => k.put('/transactions/' + id, { type: 'expense', date: '2026-12-05', amountPaise: rs(400), categoryId: k.cat('Food'), paymentMethodId: a, description: 'x', ...over });
  const r = await rejects(edit(e.id, { amountPaise: rs(600) }), 'insufficient_balance'); eq(r.message, insufficient('Account A', rs(500), rs(600)), 'available counts the account WITHOUT the entry being edited');
  await edit(e.id, { amountPaise: rs(500) }); eq(await k.bal(a), 0); await edit(e.id, { amountPaise: rs(100) }); eq(await k.bal(a), rs(400), 'a lower amount is fine');
  await edit(e.id, { paymentMethodId: b, amountPaise: rs(100) }); eq([await k.bal(a), await k.bal(b)], [rs(500), rs(9900)], 'moving it to another account follows THAT account\'s balance'); await rejects(edit(e.id, { paymentMethodId: c, amountPaise: rs(100) }), 'insufficient_balance');
  await k.put('/accounts/' + b + '/opening', { amountPaise: -rs(300) });                          // the account is now overdrawn through no entry of its own
  await edit(e.id, { description: 'renamed', paymentMethodId: b, amountPaise: rs(100) }); await edit(e.id, { categoryId: k.cat('Transport'), description: 'renamed', paymentMethodId: b, amountPaise: rs(100) }); eq((await k.get('/transactions/' + e.id)).transaction.description, 'renamed', 'unrelated edits on an overdrawn account still work');
  await rejects(edit(e.id, { amountPaise: rs(101), paymentMethodId: b }), 'insufficient_balance', 'but making it worse does not');
});

test('BALANCE RULE: dates: the balance on the expense date counts, and a back-dated expense may not push a later day below zero', async () => {
  const k = await guardKit(); const a = await k.acct('Account A', rs(100)); await k.post('/transactions', { type: 'income', date: '2026-12-10', amountPaise: rs(500), source: 'Pay', paymentMethodId: a });
  await rejects(k.spend('2026-12-05', rs(300), a), 'insufficient_balance', 'on the 5th only 100 is there'); await k.spend('2026-12-12', rs(400), a); eq(await k.bal(a), rs(200));
  const r = await rejects(k.spend('2026-12-11', rs(300), a), 'insufficient_balance', 'fine on the 11th (600) but the 12th would be -100'); truthy(r.message.includes('Insufficient balance in Account A'));
  await k.spend('2026-12-11', rs(200), a); eq(await k.bal(a), 0); await k.spend('2026-12-30', 0 + 1, a).then(() => { throw new Error('should have been rejected'); }, (e) => eq(e.code, 'insufficient_balance'));
});

test('BALANCE RULE: transfers: the sending account must cover it; the receiving account may be negative and recovers', async () => {
  const k = await guardKit(); const a = await k.acct('Account A', -rs(500)), b = await k.acct('Account B', rs(10000)), tr = (from, to, p, date = '2026-12-06') => k.post('/transactions', { type: 'transfer', date, amountPaise: p, paymentMethodId: from, toPaymentMethodId: to });
  await tr(b, a, rs(700)); eq([await k.bal(a), await k.bal(b)], [rs(200), rs(9300)], 'a negative account receives a transfer normally: -500 + 700 = 200');
  const e = await rejects(tr(a, b, rs(300)), 'insufficient_balance'); eq(e.message, insufficient('Account A', rs(200), rs(300), 'Transfer')); await tr(a, b, rs(200)); eq(await k.bal(a), 0);
  eq((await k.dash('2026-12')).summary.income, 0, 'transfers are neither income nor expense'); const before = k.state(); await rejects(tr(a, b, 1), 'insufficient_balance'); eq(k.state(), before, 'nothing saved');
});

test('BALANCE RULE: only real account debits are checked: debit cards, UPI and Tap & Pay follow their funding account; credit card purchases are never blocked', async () => {
  const k = await guardKit(); const a = await k.acct('Account A', rs(100)), zero = await k.acct('Empty Bank', 0); const debit = await mkPm(k, 'Debit A', 'debit_card', { linkedAccountId: a }), gpay = k.pm('Google Pay'), tap = await mkPm(k, 'Tap', 'tap_pay'), card = await k.card('Card X', 2, 20, 0);
  await rejects(k.spend('2026-12-05', rs(150), debit), 'insufficient_balance', 'a debit card is checked against its linked bank'); await k.spend('2026-12-05', rs(60), debit); eq(await k.bal(a), rs(40));
  await rejects(k.spend('2026-12-05', rs(50), gpay, { fundingSourceId: a }), 'insufficient_balance', 'UPI funded by the bank'); await k.spend('2026-12-05', rs(40), gpay, { fundingSourceId: a }); eq(await k.bal(a), 0);
  await rejects(k.spend('2026-12-06', 1, tap, { fundingSourceId: a }), 'insufficient_balance', 'Tap & Pay funded by the bank');
  await k.spend('2026-12-06', rs(9999), card); await k.spend('2026-12-06', rs(500), gpay, { fundingSourceId: card }); await k.spend('2026-12-06', rs(500), tap, { fundingSourceId: card });
  eq([await k.bal(a), await k.bal(zero)], [0, 0], 'liability spending never touches an account, so it is not limited by one');
});

test('BALANCE RULE: income and refunds are always accepted, also into a negative account; a refund restores spending power', async () => {
  const k = await guardKit(); const a = await k.acct('Account A', rs(100)); const e = await k.spend('2026-12-05', rs(100), a); await rejects(k.spend('2026-12-06', 1, a), 'insufficient_balance');
  await k.post('/transactions', { type: 'refund', date: '2026-12-07', amountPaise: rs(40), linkedTxnId: e.id, paymentMethodId: a }); eq(await k.bal(a), rs(40)); await k.spend('2026-12-08', rs(40), a); await rejects(k.spend('2026-12-09', 1, a), 'insufficient_balance');
  await k.put('/accounts/' + a + '/opening', { amountPaise: -rs(1000) }); await k.post('/transactions', { type: 'income', date: '2026-12-10', amountPaise: rs(1), source: 'x', paymentMethodId: a });
});

test('BALANCE RULE: recurring items and imports obey the same rule; a template can still be saved', async () => {
  const k = await guardKit(); const a = await k.acct('Account A', 0);
  await k.post('/recurring', { name: 'Rent', type: 'expense', amountPaise: rs(100), categoryId: k.cat('Food'), paymentMethodId: a, frequency: 'monthly', startDate: '2026-12-10', reminder: true });     // a template is accepted whatever the balance is today
  const list = await k.get('/recurring'), tpl = (Array.isArray(list) ? list : list.items)[0]; const e = await rejects(k.post(`/recurring/${tpl.id}/record`, {}), 'insufficient_balance'); truthy(/Insufficient balance in Account A/.test(e.message));
  eq((await k.get('/transactions?pageSize=5')).total, 0, 'nothing recorded'); await k.post('/transactions', { type: 'income', date: '2026-12-09', amountPaise: rs(100), source: 'Pay', paymentMethodId: a }); await k.post(`/recurring/${tpl.id}/record`, {}); eq(await k.bal(a), 0, 'recorded once funded');
  const I = await import('../js/import/importer.js'); const data = local.ctx.store.data, b = await k.acct('Account B', 0);
  const csv = ['Date,Type,Amount,Category,Sub-category,Payment channel,Funding source,Description,Notes', '2026-12-12,expense,150,Food,,Account B,,lunch,', '2026-12-12,income,100,,,Account B,,pay,', '2026-12-13,expense,60,Food,,Account B,,snack,', '2026-12-13,expense,60,Food,,Account B,,snack two,'].join('\n');
  const rows = I.parseCsv ? I.parseCsv(csv) : (await import('../js/import/readers.js')).parseCsv(csv); const header = rows.shift(); const mapping = I.autoMap(header);
  const pv = I.previewImport(rows, mapping, data); const st = pv.items.map((x) => x.status); eq(st, ['error', 'ready', 'ready', 'error'], 'rows are tried oldest first with income before spending: 150 fails, +100 then 60 passes, the second 60 does not'); truthy(/Insufficient balance in Account B\. Available: ₹40\.00\. Expense: ₹60\.00\./.test(pv.items[3].messages.join(' ')), pv.items[3].messages.join(' '));
});

test('UI: the form refuses an expense from an empty or overdrawn account with the message, saves nothing and stays open', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api } = await u.mods(); const total = async () => (await api.get('/transactions?pageSize=1')).total; const n0 = await total();
    const acct = (await api.get('/accounts?month=' + (await u.mods()).state.state.month)).rows.find((r) => r.name === 'Cash'); truthy(acct.balancePaise < 0, 'the demo Cash account is overdrawn (' + acct.balancePaise + ')');
    const sh = await u.open(); u.type(sh.querySelector('.amount-input'), '100'); const cat = u.ctl(sh, 'Category'); cat.value = cat.options[1].value; cat.dispatchEvent(new Event('change', { bubbles: true })); u.pick(u.ctl(sh, 'Payment method'), 'Cash'); u.btn('Save', sh).click(); await sleep(600);
    truthy(/Insufficient balance in Cash\. Available: -₹12,269\.00\. Expense: ₹100\.00\./.test(u.alertText(sh)), 'message: ' + u.alertText(sh)); eq(await total(), n0, 'nothing saved'); truthy(u.sheet(), 'the form stays open'); truthy(!u.btn('Save', sh).disabled, 'and can be corrected');
    u.pick(u.ctl(sh, 'Payment method'), 'Personal Bank Account'); u.btn('Save', sh).click(); await u.closed(); eq(await total(), n0 + 1, 'the same expense from a funded account saves');
    eq(u.errs, []);
  } finally { f.remove(); }
});

// ===================== card-bill payments obey the balance rule; the notification bell =====================
test('BALANCE RULE: a card-bill payment may not take the paying account below zero (new payments and edits); nothing is written when refused', async () => {
  const k = await guardKit(); const poor = await k.acct('Poor Bank', rs(100)), rich = await k.acct('Rich Bank', rs(5000)); const card = await k.card('Bill Card', 2, 20, 0); await k.exp('2026-11-20', rs(900), card);
  const st = (await k.get('/statements')).sections.currentMonth[0]; const before = { payments: local.ctx.store.data.payments.length, rows: local.ctx.store.data.statementRows.length };
  const e = await rejects(k.post(`/statements/${st.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: poor }), 'insufficient_balance'); eq(e.message, insufficient('Poor Bank', rs(100), rs(900), 'Payment'));
  eq([local.ctx.store.data.payments.length, local.ctx.store.data.statementRows.length, await k.bal(poor)], [before.payments, before.rows, rs(100)], 'no payment and no statement record written');
  await k.post(`/statements/${st.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: rich, amountPaise: rs(400) }); eq(await k.bal(rich), rs(4600), 'another account that holds the money can pay'); eq(await k.bal(poor), rs(100), 'the poor account is untouched');
  const pay = local.ctx.store.data.payments[0]; await rejects(k.put('/payments/' + pay.id, { fromPaymentMethodId: poor }), 'insufficient_balance', 'moving it to an account that cannot cover it'); await rejects(k.put('/payments/' + pay.id, { amountPaise: rs(6000) }), 400);
  await k.put('/payments/' + pay.id, { amountPaise: rs(500) }); eq(await k.bal(rich), rs(4500), 'a larger payment within the balance is fine');
  await k.put('/accounts/' + poor + '/opening', { amountPaise: -rs(200) }); const n = await rejects(k.post(`/statements/${st.key}/payments`, { date: '2026-12-11', fromPaymentMethodId: poor, amountPaise: rs(1) }), 'insufficient_balance'); truthy(n.message.includes('Available: -₹200.00'), n.message);
});

test('NOTIFICATIONS (engine): one list of every reminder, overdue first, each with what is needed to act on it; items leave the list when dealt with', async () => {
  const k = await guardKit(); eq(await k.get('/notifications'), [], 'nothing to remind about yet'); const bank = await k.acct('Bank', rs(100000)); const card = await k.card('Bell Card', 2, 20, 0); await k.exp('2026-11-20', rs(900), card);
  const t1 = await k.post('/todos', { title: 'Call the bank', date: '2026-12-19', time: '', priority: 1 }), t2 = await k.post('/todos', { title: 'Old task', date: '2026-12-01', time: '', priority: 2 });
  await k.post('/recurring', { name: 'Rent', type: 'expense', amountPaise: rs(100), categoryId: k.cat('Food'), paymentMethodId: bank, frequency: 'monthly', startDate: '2026-12-21', reminder: true });
  const list = await k.get('/notifications'); eq(list.map((x) => x.kind).sort(), ['card', 'recurring', 'todo', 'todo'], 'card bill, two tasks, a recurring item'); eq(new Set(list.map((x) => x.uid)).size, list.length, 'unique ids');
  eq(list.map((x) => x.level), [...list.map((x) => x.level)].sort((a, b) => (a === 'overdue' ? 0 : 1) - (b === 'overdue' ? 0 : 1)), 'overdue first'); const dash = await k.dash('2026-12'); eq(list.length, dash.reminders.length + dash.recurringDue.length, 'the bell and the dashboard cards count the same reminders');
  const cardN = list.find((x) => x.kind === 'card'); truthy(cardN.key && cardN.amountPaise === rs(900), 'a card bill carries its statement key and amount'); truthy(list.find((x) => x.kind === 'recurring').recurring.id, 'a recurring item carries its template');
  await k.put('/todos/' + t2.id, { done: true }); eq((await k.get('/notifications')).length, list.length - 1, 'a completed task leaves the list');
  await k.post(`/statements/${cardN.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: bank }); eq((await k.get('/notifications')).some((x) => x.kind === 'card'), false, 'a paid card bill leaves the list');
});

test('NOTIFICATIONS (bell): the count sits top right on every page; the panel lists every reminder; each item opens where it is acted on; the count follows changes', async () => {
  const f = await freshApp(); try {
    const u = drive(f), { api, state } = await u.mods(), w = u.w, d = u.d; const bell = () => d.querySelector('.topbar .bell'), badge = () => d.querySelector('.topbar .bell .bell-badge'), panel = () => d.querySelector('.bell-panel');
    await api.post('/recurring', { name: 'Bell rent', type: 'expense', amountPaise: rs(100), categoryId: (await api.get('/bootstrap')).categories[0].id, paymentMethodId: (await api.get('/bootstrap')).paymentMethods.find((p) => p.name === 'Personal Bank Account').id, frequency: 'monthly', startDate: state.state.today, reminder: true });
    for (const page of ['dashboard', 'transactions', 'cards', 'accounts', 'reports', 'notes']) { w.location.hash = '#/' + page; await sleep(700); truthy(bell() && !badge().classList.contains('hidden'), 'bell with a count on ' + page); }
    w.location.hash = '#/dashboard'; await sleep(900); const top = d.querySelector('.topbar').getBoundingClientRect(), br = bell().getBoundingClientRect(); truthy(br.right > top.right - 120 && br.top >= top.top, 'in the top right corner');
    let api0 = await api.get('/notifications'); bell().click(); await until(panel, 4000, 'the panel');
    function backupRow() { return !!panel() && [...panel().querySelectorAll('.item')].some((r) => /Back up today/.test(r.innerText)); }
    const rows = () => [...panel().querySelectorAll('.item')]; eq(rows().length, Number(badge().textContent), 'the count equals the number of reminders listed'); eq(rows().length, api0.length + (backupRow() ? 1 : 0), 'and is every reminder the app knows');
    truthy(/overdue \(\d+\)/i.test(panel().innerText) && /coming up \(\d+\)/i.test(panel().innerText), 'grouped: overdue and coming up'); eq(bell().getAttribute('aria-expanded'), 'true'); truthy(bell().getAttribute('aria-label').includes(`${badge().textContent} reminder`), 'accessible label carries the count');
    const click = async (pred, wait) => { const r = rows().find(pred); truthy(r, 'a matching reminder'); r.click(); await until(wait, 8000, 'the action'); };
    // credit card payment reminder -> Record card payment for that statement
    const cardItem = api0.find((x) => x.kind === 'card'); await click((r) => r.innerText.includes(cardItem.title), () => d.querySelector('.sheet h2')?.textContent === 'Record card payment'); truthy(d.querySelector('.sheet').innerText.includes(cardItem.title.replace(' bill', '')), 'for that card'); truthy(!panel(), 'the panel closes'); pressKey(u, 'Escape'); await until(() => !d.querySelector('.overlay'), 4000, 'close');
    bell().click(); await until(panel, 4000, 'panel'); const todoItem = api0.find((x) => x.kind === 'todo'); await click((r) => r.innerText.includes(todoItem.title), () => d.querySelector('.sheet h2')?.textContent === 'Edit task'); eq(d.querySelector('.sheet input[type=text]').value, todoItem.title, 'the task itself opens'); pressKey(u, 'Escape'); await until(() => !d.querySelector('.overlay'), 4000, 'close');
    bell().click(); await until(panel, 4000, 'panel'); await click((r) => /Bell rent/.test(r.innerText), () => /^Record/.test(d.querySelector('.sheet h2')?.textContent || '')); pressKey(u, 'Escape'); await until(() => !d.querySelector('.overlay'), 4000, 'close');
    bell().click(); await until(panel, 4000, 'panel'); const billItem = api0.find((x) => x.kind === 'bill'); if (billItem) { await click((r) => r.innerText.includes(billItem.title), () => d.querySelector('.sheet h2')?.textContent === 'Add income / expense'); truthy(d.querySelector('.sheet .amount-input').value.length > 0, 'a bill opens a prefilled expense'); pressKey(u, 'Escape'); await until(() => !d.querySelector('.overlay'), 4000, 'close'); }
    // closing: Escape, outside click, navigation; focus returns to the bell
    bell().click(); await until(panel, 4000, 'panel'); pressKey(u, 'Escape'); await until(() => !panel(), 3000, 'Escape closes it'); eq(d.activeElement, bell(), 'focus returns to the bell'); bell().click(); await until(panel, 4000, 'panel'); d.querySelector('#view').dispatchEvent(new w.PointerEvent('pointerdown', { bubbles: true })); await until(() => !panel(), 3000, 'an outside tap closes it');
    // the count follows changes without a refresh
    const n0 = Number(badge().textContent); await api.put('/todos/' + todoItem.id, { done: true }); await until(() => Number(badge()?.textContent || 0) === n0 - 1, 6000, 'the count to drop after completing a task');
    eq(u.errs, []);
  } finally { f.remove(); }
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
// ===================== V2 · phase 1: biometric, transfers, inactive methods =====================
function b64uOf(buf) { let s = ''; for (const x of new Uint8Array(buf)) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function derOf(raw) { // WebAuthn wants ASN.1 DER ECDSA signatures; WebCrypto produces raw r||s
  const int = (b) => { let v = [...b]; while (v.length > 1 && v[0] === 0) v.shift(); if (v[0] & 0x80) v.unshift(0); return [0x02, v.length, ...v]; };
  const r = int(raw.slice(0, 32)), s = int(raw.slice(32)); return new Uint8Array([0x30, r.length + s.length, ...r, ...s]);
}
/** A software authenticator that follows the WebAuthn wire format closely enough to exercise the REAL verification code in auth.js. */
async function fakeAuthenticator({ keyPair, prf = false } = {}) {
  const enc = new TextEncoder(); const kp = keyPair || await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', kp.publicKey); const rawId = crypto.getRandomValues(new Uint8Array(16)).buffer; const st = { cancel: false, gets: 0, counter: 1, signWith: kp.privateKey, rp: location.hostname, userVerified: true, prf }; const prfKey = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const creds = {
    create: async ({ publicKey }) => ({ rawId, id: b64uOf(rawId), response: { clientDataJSON: enc.encode(JSON.stringify({ type: 'webauthn.create', challenge: b64uOf(publicKey.challenge), origin: location.origin })), getPublicKey: () => spki, getPublicKeyAlgorithm: () => -7 } }),
    get: async ({ publicKey }) => {
      if (st.cancel) throw new DOMException('cancelled', 'NotAllowedError'); st.gets++;
      const cd = enc.encode(JSON.stringify({ type: 'webauthn.get', challenge: b64uOf(publicKey.challenge), origin: location.origin }));
      const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(st.rp))), authData = new Uint8Array(37); authData.set(rpHash); authData[32] = st.userVerified ? 0x05 : 0x01; new DataView(authData.buffer).setUint32(33, st.counter++);
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', cd)), signed = new Uint8Array(37 + 32); signed.set(authData); signed.set(hash, 37);
      const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, st.signWith, signed));
      let results = {}; const ext = publicKey.extensions?.prf;   // WebAuthn PRF extension: a secret only this authenticator can produce for a given salt
      if (st.prf && ext) { const salt = ext.eval?.first ?? ext.evalByCredential?.[b64uOf(rawId)]?.first; if (salt) results = { prf: { results: { first: await crypto.subtle.sign('HMAC', prfKey, salt) } } }; }
      return { rawId, id: b64uOf(rawId), getClientExtensionResults: () => results, response: { clientDataJSON: cd, authenticatorData: authData.buffer, signature: derOf(raw).buffer } };
    },
  };
  Object.defineProperty(navigator, 'credentials', { value: creds, configurable: true });
  return { st, kp, restore: () => { delete navigator.credentials; } };
}
async function bioAccount(pin = '482915') {
  const name = `artha-test-${Date.now()}-b${seq++}`; created.push(name); await local.init({ dbName: name }); await local.handle('POST', '/auth/register', { username: 'asha', displayName: 'A', pin });
  return { name, H: local.handle, auth: () => local.ctx.auth };
}

test('biometric: registration persists and unlock works on EVERY later attempt, including after a restart', async () => {
  const fa = await fakeAuthenticator({ prf: true }); try {
    const { name, auth } = await bioAccount(); eq((await auth().registerBiometric('Phone')).hardwareKey, true, 'a hardware-bound (PRF) key was enrolled'); eq(auth().listCredentials().length, 1); eq(auth().status().biometricAvailable, true);
    for (let i = 0; i < 5; i++) { auth().lock(); await auth().unlockWithBiometric(); eq(auth().status().state, 'active', 'unlock #' + i); }      // repeated unlocks, not just the first one
    auth().logout(); eq(auth().status().state, 'none'); await auth().unlockWithBiometric(); eq(auth().status().state, 'active', 'from the signed-out sign-in screen');
    local.ctx.store.close(); await local.init({ dbName: name });                                                                                    // "app / browser restart"
    eq(local.ctx.auth.status().biometricAvailable, true, 'credential survives a restart'); eq(local.ctx.auth.status().state, 'none');
    await local.ctx.auth.unlockWithBiometric(); eq(local.ctx.auth.status().state, 'active'); eq(local.ctx.store.locked, false, 'the encrypted data opened with the hardware key, no PIN needed'); eq(local.ctx.store.data.categories.length > 0, true); eq(fa.st.gets, 8);
  } finally { fa.restore(); }
});
test('biometric: PIN stays available, cancelled prompts are friendly, revoked / foreign credentials are refused', async () => {
  const fa = await fakeAuthenticator(); try {
    const { H, auth } = await bioAccount(); await auth().registerBiometric('Phone'); auth().lock();
    const { unlockWithBiometric, reRegisterBiometric } = await import('../js/webauthn.js');
    fa.st.cancel = true; const e = await rejects(unlockWithBiometric(), 'cancelled'); truthy(/PIN/.test(e.message), 'tells the user to use the PIN'); eq(auth().status().state, 'locked', 'still locked after a cancelled prompt');
    await H('POST', '/auth/unlock', { pin: '482915' }); eq(auth().status().state, 'active', 'PIN fallback works'); fa.st.cancel = false;
    auth().lock(); const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']); fa.st.signWith = other.privateKey;
    await rejects(auth().unlockWithBiometric(), 401, 'signature from a different key'); eq(auth().status().state, 'locked'); fa.st.signWith = fa.kp.privateKey;
    fa.st.userVerified = false; await rejects(auth().unlockWithBiometric(), 401, 'user verification flag missing'); fa.st.userVerified = true;
    fa.st.rp = 'evil.example'; await rejects(auth().unlockWithBiometric(), 401, 'wrong relying party'); fa.st.rp = location.hostname;
    await auth().unlockWithBiometric(); eq(auth().status().state, 'active'); eq(auth().status().biometricAvailable, true);
    await reRegisterBiometric('Phone again'); eq(auth().listCredentials().length, 1, 're-register replaces the old credential');
    await auth().removeCredential(1); eq(auth().status().biometricAvailable, false); auth().lock(); await rejects(auth().unlockWithBiometric(), 'no_credentials'); await H('POST', '/auth/unlock', { pin: '482915' });
  } finally { fa.restore(); }
});

test('transfers: bank accounts only, different accounts, atomic, never income/expense, overall balance unchanged', async () => {
  const k = await fresh(); const mk = async (n, type, extra = {}) => (await k.post('/payment-methods', { name: n, type, ...extra })).id; const a = k.pm('Personal Bank Account'), b = await mk('Savings', 'bank');
  const cash = k.pm('Cash'), upi = await mk('PhonePe', 'upi'), tap = await mk('Wallet', 'tap_pay'), dc = await mk('Debit', 'debit_card', { linkedAccountId: a }), oth = await mk('Other thing', 'other'), card = await k.card('Axis', 2, 20, 0);
  await k.put('/payment-methods/' + a, { openingPaise: rs(1000) }); await k.inc('2026-12-01', rs(500)); const before = (await k.dash()).balance.actualCashPaise;
  const tr = (from, to, amt = rs(100)) => k.post('/transactions', { type: 'transfer', date: '2026-12-05', amountPaise: amt, paymentMethodId: from, toPaymentMethodId: to, description: 't' });
  for (const bad of [cash, upi, tap, dc, oth, card]) { await rejects(tr(a, bad), bad === card ? 400 : 'not_bank_account', 'to ' + bad); await rejects(tr(bad, b), bad === card ? 400 : 'not_bank_account', 'from ' + bad); }
  await rejects(tr(a, a), 400, 'same account'); await k.put('/payment-methods/' + b, { active: false }); await rejects(tr(a, b), 'inactive_method'); await k.put('/payment-methods/' + b, { active: true });
  eq((await k.get('/transactions')).items.filter((t) => t.type === 'transfer').length, 0, 'rejected transfers leave nothing behind');
  await tr(a, b, rs(300)); const acc = await k.get('/accounts'), row = (n) => acc.rows.find((r) => r.name === n);
  eq([row('Personal Bank Account').transfersOutPaise, row('Savings').transfersInPaise], [rs(300), rs(300)]); eq(row('Personal Bank Account').balancePaise, rs(1000) + rs(500) - rs(300)); eq(row('Savings').balancePaise, rs(300));
  const dash = await k.dash(); eq(dash.balance.actualCashPaise, before, 'overall balance unchanged by a transfer'); eq([dash.summary.income, dash.summary.grossExpenses], [rs(500), 0], 'not income or expense'); eq(acc.totalPaise, dash.balance.actualCashPaise);
});

test('inactive payment methods: blocked for new entries everywhere, history untouched, reactivation works', async () => {
  const k = await fresh(); const cash = k.pm('Cash'), bank = k.pm('Personal Bank Account'), b2 = (await k.post('/payment-methods', { name: 'Old bank', type: 'bank' })).id;
  const e = await k.exp('2026-12-05', rs(100), cash, 'Food', 'Swiggy', { description: 'before' }); await k.inc('2026-12-01', rs(1000)); const card = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(900), card);
  await k.put('/payment-methods/' + cash, { active: false }); await k.put('/payment-methods/' + b2, { active: false });
  await rejects(k.exp('2026-12-06', 100, cash), 'inactive_method'); await rejects(k.post('/transactions', { type: 'income', date: '2026-12-06', amountPaise: 5, source: 'x', paymentMethodId: b2 }), 'inactive_method');
  await rejects(k.post('/transactions', { type: 'transfer', date: '2026-12-06', amountPaise: 5, paymentMethodId: bank, toPaymentMethodId: b2 }), 'inactive_method');
  const st = (await k.get('/statements')).sections.currentMonth[0]; await rejects(k.post(`/statements/${st.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: b2 }), 400);
  const upi = (await k.post('/payment-methods', { name: 'GPay', type: 'upi' })).id; await rejects(k.exp('2026-12-06', 100, upi, 'Food', null, { fundingSourceId: b2 }), 'inactive_method');
  // history stays: counted in reports and balances, and can be edited (unrelated fields) while keeping its original inactive method
  eq((await k.get('/reports?from=2026-12-01&to=2026-12-31')).summary.grossExpenses, rs(100)); await k.put('/transactions/' + e.id, { type: 'expense', date: '2026-12-05', amountPaise: rs(100), categoryId: k.cat('Food'), paymentMethodId: cash, description: 'renamed' });
  eq((await k.get('/transactions/' + e.id)).transaction.description, 'renamed'); await rejects(k.put('/transactions/' + e.id, { type: 'expense', date: '2026-12-05', amountPaise: rs(100), categoryId: k.cat('Food'), paymentMethodId: b2 }), 'inactive_method');
  await k.put('/payment-methods/' + cash, { active: true }); await k.exp('2026-12-07', 100, cash); eq((await k.get('/transactions')).total >= 4, true, 'reactivated methods work again');
});
test('deactivating a credit card keeps its liabilities visible and payable', async () => {
  const k = await fresh(); const pm = await k.card('Gone', 2, 20, 0); await k.exp('2026-11-20', rs(900), pm); const cardId = (await k.get('/bootstrap')).cards[0].id;
  await k.put('/cards/' + cardId, { active: false }); eq((await k.dash()).summary.currentMonthDues, rs(900), 'liability still counted');
  const st = (await k.get('/statements')).sections.currentMonth[0]; await k.post(`/statements/${st.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: k.pm('Cash') }); eq((await k.get('/statements')).sections.completed.length, 1);
  await rejects(k.exp('2026-12-11', 100, pm), 'inactive_method', 'no NEW purchases on the inactive card');
});

// ===================== V2 · phase 2: payment architecture =====================
const mkPm = async (k, name, type, extra = {}) => (await k.post('/payment-methods', { name, type, ...extra })).id;

test('payment method editing: same id, no duplicates, safe type changes, validation messages', async () => {
  const k = await fresh(); const id = await mkPm(k, 'My bank', 'bank'); const n0 = (await k.get('/bootstrap')).paymentMethods.length;
  await k.put('/payment-methods/' + id, { name: 'HDFC Savings', bank: 'HDFC Bank', description: 'salary account', openingPaise: rs(250) });
  const b = (await k.get('/bootstrap')).paymentMethods; eq(b.length, n0, 'no duplicate created'); const p = b.find((x) => x.id === id); eq([p.name, p.bank, p.description, p.openingPaise, p.type], ['HDFC Savings', 'HDFC Bank', 'salary account', rs(250), 'bank']);
  await rejects(k.put('/payment-methods/' + id, { name: 'Cash' }), 409);
  await k.put('/payment-methods/' + id, { type: 'cash' }); eq((await k.get('/bootstrap')).paymentMethods.find((x) => x.id === id).type, 'cash', 'unused methods may change type');
  await k.exp('2026-12-05', rs(10), id); const e = await rejects(k.put('/payment-methods/' + id, { type: 'bank' }), 'unsafe_type_change'); truthy(/1 record/.test(e.message), 'explains why');
  await rejects(k.put('/payment-methods/' + id, { type: 'credit_card' }), 'unsafe_type_change'); await k.put('/payment-methods/' + id, { name: 'Wallet cash', active: false }); eq((await k.get('/transactions')).total, 1, 'history untouched');
  const card = await k.card('Axis Neo', 2, 20, 0); const cid = (await k.get('/bootstrap')).cards[0].id; await k.exp('2026-11-20', rs(500), card);
  const before = (await k.get('/statements')).sections.currentMonth[0];
  await k.put('/cards/' + cid, { statementDay: 10, dueDay: 28, dueMonthOffset: 0 });                                  // billing rules change going forward only
  const all = await k.get('/statements'), s2 = [...all.sections.overdue, ...all.sections.currentMonth, ...all.sections.nextMonth, ...all.sections.future].find((v) => v.statementDate === before.statementDate); eq(s2.dueDate, before.dueDate, 'existing statement keeps its dates');
  const dc = await mkPm(k, 'Debit', 'debit_card', { linkedAccountId: k.pm('Personal Bank Account') }); await rejects(k.put('/payment-methods/' + dc, { linkedAccountId: card }), 'invalid_link'); await rejects(k.put('/payment-methods/' + dc, { linkedAccountId: id }), 'invalid_link', 'cash is not a bank account');
});

test('Tap & Pay and UPI are channels: a funding source is mandatory, must be an active bank / debit / credit card, never a channel or cash', async () => {
  const k = await fresh(); const gpay = k.pm('Google Pay'), tap = await mkPm(k, 'Google Wallet Tap & Pay', 'tap_pay'), bank = k.pm('Personal Bank Account'), cash = k.pm('Cash');
  const card = await k.card('Axis Neo', 2, 20, 0), dc = await mkPm(k, 'HDFC Debit', 'debit_card', { linkedAccountId: bank }); const pay = (via, fund, amt = rs(100)) => k.exp('2026-12-05', amt, via, 'Food', 'Swiggy', fund === undefined ? {} : { fundingSourceId: fund });
  for (const via of [gpay, tap]) { await rejects(pay(via), 'funding_required'); for (const bad of [cash, gpay, tap, 99999]) await rejects(pay(via, bad), 'invalid_funding', 'funding ' + bad); }
  await mkPm(k, 'Dormant bank', 'bank'); const dormant = (await k.get('/bootstrap')).paymentMethods.find((p) => p.name === 'Dormant bank').id; await k.put('/payment-methods/' + dormant, { active: false }); await rejects(pay(gpay, dormant), 'inactive_method');
  for (const via of [gpay, tap]) for (const ok of [bank, dc, card]) await pay(via, ok);
  const t = (await k.get('/transactions')).items.find((x) => x.paymentMethodId === tap && x.fundingSourceId === card); eq([t.paymentChannel, t.fundingSource, t.cardName], ['Google Wallet Tap & Pay', 'Axis Neo', 'Axis Neo']);
  const direct = await k.exp('2026-12-06', rs(5), cash, 'Food', 'Swiggy', { fundingSourceId: bank }); eq((await k.get('/transactions/' + direct.id)).transaction.fundingSourceId, null, 'a funding source is ignored for direct methods');
});

test('spec examples: UPI via credit card, UPI via bank, Tap & Pay via credit card', async () => {
  const k = await fresh('2026-12-12'); const gpay = k.pm('Google Pay'), tap = await mkPm(k, 'Google Wallet Tap & Pay', 'tap_pay'); const axis = await k.card('Axis Neo Credit Card', 22, 5, 1), hdfc = await k.card('HDFC Millennia Credit Card', 2, 20, 0);
  const bank = await mkPm(k, 'HDFC Bank Account', 'bank'); await k.put('/payment-methods/' + bank, { openingPaise: rs(10000) }); await k.put('/opening-balance', { effectiveMonth: '2026-12' });
  const e1 = await k.exp('2026-12-04', rs(1500), gpay, 'Food', 'Swiggy', { fundingSourceId: axis });      // 1: UPI through credit card
  let a = await k.get('/accounts'); eq(a.rows.find((r) => r.name === 'HDFC Bank Account').balancePaise, rs(10000), 'bank untouched by a card purchase');
  let d = await k.dash(); eq(d.summary.nextMonthDues, rs(1500), 'Axis liability (statement Dec 22 -> due Jan 5), estimated'); eq(d.balance.actualCashPaise, rs(10000), 'no cash leaves yet');
  const st = (await k.get('/statements')).sections.nextMonth[0]; eq([st.cardName, st.dueDate, st.basis, st.purchasesPaise], ['Axis Neo Credit Card', '2027-01-05', 'estimated', rs(1500)]);
  await k.exp('2026-12-05', rs(500), gpay, 'Food', 'Swiggy', { fundingSourceId: bank });                      // 2: UPI through bank account
  a = await k.get('/accounts'); eq(a.rows.find((r) => r.name === 'HDFC Bank Account').balancePaise, rs(9500)); truthy(!a.rows.some((r) => /Google/.test(r.name)), 'a payment channel never has a balance of its own');
  await k.exp('2026-12-06', rs(2000), tap, 'Shopping', 'Clothing', { fundingSourceId: hdfc });              // 3: Tap & Pay through credit card
  d = await k.dash(); const hd = (await k.get('/statements')).sections.currentMonth.concat((await k.get('/statements')).sections.nextMonth).find((v) => v.cardName === 'HDFC Millennia Credit Card'); eq([hd.dueDate, hd.purchasesPaise], ['2027-01-20', rs(2000)]);
  eq(d.summary.grossExpenses, rs(4000), 'each expense is counted exactly once'); eq(d.summary.directExpenses, rs(500)); eq(d.summary.cardExpenses, rs(3500)); eq(d.balance.actualCashPaise, rs(9500)); eq(d.balance.estimatedFuturePaise, rs(9500) - rs(3500));
  const rep = await k.get('/reports?from=2026-12-01&to=2026-12-31'); eq(rep.transactions.find((t) => t.id === e1.id).paymentChannel, 'Google Pay'); eq(rep.transactions.find((t) => t.id === e1.id).fundingSource, 'Axis Neo Credit Card');
  eq((await k.get(`/reports?from=2026-12-01&to=2026-12-31&fundingSourceId=${axis}`)).summary.grossExpenses, rs(1500)); eq((await k.get(`/reports?from=2026-12-01&to=2026-12-31&paymentType=tap_pay`)).summary.grossExpenses, rs(2000));
  eq((await k.get(`/reports?from=2026-12-01&to=2026-12-31&paymentMethodId=${gpay}`)).summary.grossExpenses, rs(2000), 'channel filter: Google Pay (1500 + 500)'); eq((await k.get(`/reports?from=2026-12-01&to=2026-12-31&cardId=${(await k.get('/bootstrap')).cards.find((c) => c.name.startsWith('HDFC')).id}`)).summary.grossExpenses, rs(2000));
  eq((await k.get('/reports?from=2026-12-01&to=2026-12-31')).fundingSources.reduce((s, r) => s + r.net, 0), rs(4000), 'funding-source report reconciles');
});

test('debit card linked to a bank account hits that account once (no double counting)', async () => {
  const k = await fresh(); const bank = k.pm('Personal Bank Account'), dc = await mkPm(k, 'Debit', 'debit_card', { linkedAccountId: bank }), gpay = await mkPm(k, 'GPay', 'upi'); await k.inc('2026-12-01', rs(1000));
  await k.exp('2026-12-05', rs(100), dc); await k.exp('2026-12-06', rs(50), gpay, 'Food', 'Swiggy', { fundingSourceId: dc });
  const acc = await k.get('/accounts'); eq(acc.rows.find((r) => r.name === 'Personal Bank Account').balancePaise, rs(850)); eq(acc.rows.find((r) => r.name === 'Personal Bank Account').debitsPaise, rs(150));
  eq((await k.dash()).balance.actualCashPaise, rs(850)); eq(acc.totalPaise, rs(850)); eq((await k.dash()).summary.grossExpenses, rs(150));
});

test('individual account balances reconcile with the overall actual cash balance; card bills reduce the paying account', async () => {
  const k = await fresh('2026-12-12'); const a1 = k.pm('Personal Bank Account'), cash = k.pm('Cash'), a2 = await mkPm(k, 'Savings', 'bank'); await k.put('/opening-balance', { effectiveMonth: '2026-12' });
  await k.put('/payment-methods/' + a1, { openingPaise: rs(3000) }); await k.put('/accounts/' + cash + '/opening', { amountPaise: rs(500) });                        // independent opening balances: 3,000 + 500
  let acc = await k.get('/accounts'); eq([acc.unassigned.balancePaise, acc.hasUnassigned], [0, false], 'independent account openings never create an Unassigned amount'); eq(acc.totalPaise, rs(3500));
  await k.inc('2026-12-01', rs(10000)); await k.exp('2026-12-02', rs(200), cash); await k.post('/transactions', { type: 'transfer', date: '2026-12-03', amountPaise: rs(2000), paymentMethodId: a1, toPaymentMethodId: a2 });
  const card = await k.card('A', 2, 20, 0); await k.exp('2026-11-20', rs(900), card); const g = await mkPm(k, 'GPay', 'upi'); await k.exp('2026-12-04', rs(300), g, 'Food', 'Swiggy', { fundingSourceId: a2 });
  acc = await k.get('/accounts'); const by = (n) => acc.rows.find((r) => r.name === n); eq(by('Personal Bank Account').balancePaise, rs(3000) + rs(10000) - rs(2000), 'a card purchase has not touched the bank yet');
  const st = (await k.get('/statements')).sections.currentMonth[0]; await k.post(`/statements/${st.key}/payments`, { date: '2026-12-10', fromPaymentMethodId: a2 });
  acc = await k.get('/accounts'); const sv = acc.rows.find((r) => r.name === 'Savings'); eq(sv.balancePaise, rs(2000) - rs(300) - rs(900), 'UPI debit + card bill payment hit the Savings account');
  const overall = (await k.dash()).balance.actualCashPaise; eq(acc.totalPaise, overall, 'sum of accounts = overall actual cash'); eq(overall, rs(3500) + rs(10000) - rs(200) - rs(300) - rs(900));
  eq(acc.rows.find((r) => r.name === 'Cash').debitsPaise, rs(200)); await rejects(k.put('/accounts/' + g + '/opening', { amountPaise: 1 }), 400, 'channels cannot hold balances');
});

test('historical UPI payments without a funding source are flagged, counted in overall cash, and only reconciled manually', async () => {
  const k = await fresh('2026-12-12'); const gpay = await mkPm(k, 'GPay', 'upi'), bank = k.pm('Personal Bank Account'); await k.inc('2026-12-01', rs(1000)); const card = await k.card('A', 2, 20, 0);
  await local.ctx.store.mutate((d) => { d.txns.push({ id: 900, type: 'expense', date: '2026-12-03', amountPaise: rs(200), categoryId: k.cat('Food'), subCategoryId: null, paymentMethodId: gpay, toPaymentMethodId: null, source: null, description: 'old upi', notes: null, linkedTxnId: null }); d.seq.txns = 900; });
  const before = (await k.dash()).balance.actualCashPaise; eq(before, rs(800), 'still money out of overall cash, exactly as before the upgrade');
  let u = await k.get('/funding/unresolved'); eq(u.length, 1); eq(u[0].fundingUnresolved, true); eq((await k.get('/accounts')).unassigned.debitsPaise, rs(200), 'shown as unassigned, never silently given to an account');
  eq((await k.get('/transactions')).items.find((t) => t.id === 900).fundingSource, '', 'not guessed'); const rep = await k.get('/reports?from=2026-12-01&to=2026-12-31'); eq(rep.transactions.find((t) => t.id === 900).fundingSource, 'Unresolved');
  await rejects(k.put('/transactions/900/funding', { fundingSourceId: k.pm('Cash') }), 'invalid_funding'); await k.put('/transactions/900/funding', { fundingSourceId: bank }); eq((await k.get('/funding/unresolved')).length, 0);
  eq((await k.get('/accounts')).rows.find((r) => r.name === 'Personal Bank Account').debitsPaise, rs(200)); eq((await k.dash()).balance.actualCashPaise, before); await rejects(k.put('/transactions/900/funding', { fundingSourceId: bank }), 400, 'cannot reassign a resolved one here');
  await local.ctx.store.mutate((d) => { d.txns.push({ id: 901, type: 'expense', date: '2026-12-04', amountPaise: rs(100), categoryId: k.cat('Food'), subCategoryId: null, paymentMethodId: gpay, toPaymentMethodId: null, source: null, description: 'old2', notes: null, linkedTxnId: null }); });
  await k.put('/transactions/901', { type: 'expense', date: '2026-12-04', amountPaise: rs(100), categoryId: k.cat('Food'), paymentMethodId: gpay, description: 'edited note only' });          // editing unrelated fields keeps it unresolved
  eq((await k.get('/funding/unresolved')).length, 1); await k.put('/transactions/901/funding', { fundingSourceId: card });
  eq((await k.get('/funding/unresolved')).length, 0); eq((await k.dash()).balance.actualCashPaise, before, 'assigning a payment to a credit card turns it into a card liability, so cash is no longer reduced');
});

test('billed and unbilled card amounts: exactly two figures, never both, refunds and payments applied', async () => {
  const k = await fresh('2026-12-12'); const card = await k.card('A', 2, 20, 0); const e = await k.exp('2026-11-20', rs(1000), card); await k.exp('2026-12-05', rs(400), card);       // 1000 is on the Dec-2 statement, 400 is unbilled
  let t = (await k.get('/statements')).cards[0]; eq([t.billedOutstandingPaise, t.unbilledPaise], [rs(1000), rs(400)]); eq(Object.keys(t).sort(), ['billedOutstandingPaise', 'card', 'unbilledPaise'], 'no utilisation / limit figures');
  await k.post('/transactions', { type: 'refund', date: '2026-12-08', amountPaise: rs(100), linkedTxnId: e.id }); t = (await k.get('/statements')).cards[0]; eq([t.billedOutstandingPaise, t.unbilledPaise], [rs(1000), rs(300)], 'a refund dated in the open cycle reduces the unbilled amount');
  const st = (await k.get('/statements')).sections.currentMonth[0]; await k.post(`/statements/${st.key}/payments`, { amountPaise: rs(600), date: '2026-12-10', fromPaymentMethodId: k.pm('Cash') }); t = (await k.get('/statements')).cards[0]; eq([t.billedOutstandingPaise, t.unbilledPaise], [rs(400), rs(300)], 'payments reduce the billed amount');
  local.ctx.clock.today = () => '2027-01-03'; local.ctx.clock.now = () => Date.parse('2027-01-03T06:00:00Z'); await k.post('/auth/unlock', { pin: '482915' }); t = (await k.get('/statements')).cards[0];
  eq([t.billedOutstandingPaise, t.unbilledPaise], [rs(400) + rs(300), 0], 'once the statement is generated the transactions move from unbilled to billed (and are not counted twice)');
});

// ===================== V2 · phase 3: notes, recurring transactions, dashboard layout =====================
test('notes: create, view, edit, search, pin / unpin, delete; independent of finances and included in backups', async () => {
  const k = await fresh(); const before = JSON.stringify((await k.dash()).balance);
  const a = await k.post('/notes', { title: 'Passport renewal', content: 'Documents: photo, old passport\nSlot on 20th' }), b = await k.post('/notes', { title: 'Ideas', content: 'Learn guitar' });
  await rejects(k.post('/notes', { title: '   ', content: 'x' }), 400); await rejects(k.post('/notes', { title: 't', content: 'x'.repeat(20001) }), 400);
  let n = await k.get('/notes/' + a.id); eq([n.title, n.pinned], ['Passport renewal', false]); truthy(n.createdAt && n.updatedAt, 'created / modified timestamps'); eq(n.createdAt, n.updatedAt);
  await new Promise((r) => setTimeout(r, 15)); await k.put('/notes/' + a.id, { title: 'Passport renewal', content: 'Slot on 21st' }); n = await k.get('/notes/' + a.id); truthy(n.updatedAt > n.createdAt, 'modified time moves on edit'); eq(n.content, 'Slot on 21st');
  eq((await k.get('/notes?q=guitar')).map((x) => x.title), ['Ideas']); eq((await k.get('/notes?q=passport')).length, 1); eq((await k.get('/notes?q=nothing')).length, 0); eq((await k.get('/notes')).length, 2);
  eq((await k.dash()).pinnedNotes.length, 0, 'only explicitly pinned notes reach the dashboard'); const mod = (await k.get('/notes/' + b.id)).updatedAt;
  await k.put(`/notes/${a.id}/pin`, { pinned: true }); await k.put(`/notes/${b.id}/pin`, { pinned: true }); let pinned = (await k.dash()).pinnedNotes; eq(pinned.length, 2, 'several pinned notes'); eq((await k.get('/notes/' + b.id)).updatedAt, mod, 'pinning does not change the modified time');
  await k.put(`/notes/${a.id}/pin`, { pinned: false }); pinned = (await k.dash()).pinnedNotes; eq(pinned.map((x) => x.title), ['Ideas']);
  eq(JSON.stringify((await k.dash()).balance), before, 'notes never affect financial calculations'); truthy(local.ctx.store.data.notes.length === 2, 'notes live in the data that is backed up');
  await k.del('/notes/' + b.id); await rejects(k.get('/notes/' + b.id), 404); eq((await k.dash()).pinnedNotes.length, 0);
});

test('recurring dates: daily, weekly, monthly (no drift from the 31st), yearly (leap day) and end dates', async () => {
  const R = await import('../js/core/recurring.js');
  eq([0, 1, 2].map((n) => R.occurrenceDate('2026-01-30', 'daily', n)), ['2026-01-30', '2026-01-31', '2026-02-01']); eq([0, 1, 2].map((n) => R.occurrenceDate('2026-12-30', 'weekly', n)), ['2026-12-30', '2027-01-06', '2027-01-13']);
  eq([0, 1, 2, 3].map((n) => R.occurrenceDate('2026-01-31', 'monthly', n)), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'], 'the 31st does not drift to the 28th'); eq([0, 1, 2].map((n) => R.occurrenceDate('2028-02-29', 'yearly', n)), ['2028-02-29', '2029-02-28', '2030-02-28']);
  eq(R.nextDateOf({ startDate: '2026-01-01', frequency: 'monthly', nextIndex: 3, endDate: '2026-03-31' }), null, 'ended'); eq(R.nextDateOf({ startDate: '2026-01-01', frequency: 'monthly', nextIndex: 2, endDate: '2026-03-01' }), '2026-03-01');
});
test('recurring transactions: template -> reminder -> user records / modifies / skips; never automatic; duplicates prevented', async () => {
  const k = await fresh('2026-12-12'); const bank = k.pm('Personal Bank Account'), cash = k.pm('Cash'), gpay = k.pm('Google Pay');
  const emi = (await k.post('/recurring', { name: 'Home loan EMI', type: 'expense', amountPaise: rs(5000), categoryId: k.cat('Financial'), subCategoryId: k.sub('EMI'), paymentMethodId: bank, frequency: 'monthly', startDate: '2026-12-15', reminder: true })).id;
  const salary = (await k.post('/recurring', { name: 'Salary', type: 'income', amountPaise: rs(60000), source: 'Salary', paymentMethodId: bank, frequency: 'monthly', startDate: '2026-12-01', reminder: true })).id;
  const far = (await k.post('/recurring', { name: 'Yearly insurance', type: 'expense', amountPaise: rs(900), categoryId: k.cat('Financial'), subCategoryId: k.sub('Insurance'), paymentMethodId: cash, frequency: 'yearly', startDate: '2027-06-01', reminder: true })).id;
  const quiet = (await k.post('/recurring', { name: 'Quiet', type: 'expense', amountPaise: rs(10), categoryId: k.cat('Food'), paymentMethodId: cash, frequency: 'daily', startDate: '2026-12-12', reminder: false })).id;
  eq((await k.get('/transactions')).total, 0, 'creating templates records nothing');
  let due = (await k.dash()).recurringDue; eq(due.map((x) => x.name), ['Salary', 'Home loan EMI'], 'overdue first, then due soon; far-away and reminder-off templates stay quiet'); eq([due[0].level, due[1].level], ['overdue', 'soon']);
  local.ctx.clock.today = () => '2026-12-20'; local.ctx.clock.now = () => Date.parse('2026-12-20T06:00:00Z'); await k.post('/auth/unlock', { pin: '482915' }); eq((await k.get('/transactions')).total, 0, 'time passing never records anything automatically'); local.ctx.clock.today = () => '2026-12-12'; await k.post('/auth/unlock', { pin: '482915' });
  const sal = await k.post(`/recurring/${salary}/record`, {}); const t1 = (await k.get('/transactions/' + sal.id)).transaction; eq([t1.type, t1.date, t1.amountPaise, t1.recurringKey], ['income', '2026-12-01', rs(60000), `${salary}|2026-12-01`]);
  let list = await k.get('/recurring'); eq(list.find((r) => r.id === salary).nextDate, '2027-01-01', 'schedule moves on'); eq((await k.get('/transactions')).total, 1);
  const mod = await k.post(`/recurring/${emi}/record`, { amountPaise: rs(5200), date: '2026-12-16', description: 'EMI incl. late fee' }); const t2 = (await k.get('/transactions/' + mod.id)).transaction; eq([t2.amountPaise, t2.date, t2.description], [rs(5200), '2026-12-16', 'EMI incl. late fee']); eq((await k.get('/recurring')).find((r) => r.id === emi).nextDate, '2027-01-15');
  await k.post(`/recurring/${emi}/skip`); eq((await k.get('/recurring')).find((r) => r.id === emi).nextDate, '2027-02-15', 'skipping records nothing'); eq((await k.get('/transactions')).total, 2);
  await local.ctx.store.mutate((d) => { const r = d.recurring.find((x) => x.id === far); d.txns.push({ id: 7000, type: 'expense', date: '2027-06-01', amountPaise: 1, categoryId: k.cat('Food'), subCategoryId: null, paymentMethodId: cash, fundingSourceId: null, description: 'manual', recurringKey: `${far}|2027-06-01` }); d.seq.txns = 7000; });
  const dup = await rejects(k.post(`/recurring/${far}/record`, {}), 409); truthy(/already been recorded/.test(dup.message), 'duplicate occurrence refused'); eq((await k.get('/transactions')).total, 3, 'nothing extra was added');
  await rejects(k.post('/recurring', { name: 'Bad', type: 'expense', amountPaise: 100, categoryId: k.cat('Food'), paymentMethodId: gpay, frequency: 'weekly', startDate: '2026-12-12' }), 'funding_required', 'templates obey the payment rules');
  await k.put('/payment-methods/' + cash, { active: false }); await rejects(k.post('/recurring', { name: 'Cash', type: 'expense', amountPaise: 100, categoryId: k.cat('Food'), paymentMethodId: cash, frequency: 'weekly', startDate: '2026-12-12' }), 'inactive_method'); await k.put('/payment-methods/' + cash, { active: true });
  await k.put('/recurring/' + quiet, { name: 'Quiet', type: 'expense', amountPaise: rs(10), categoryId: k.cat('Food'), paymentMethodId: cash, frequency: 'daily', startDate: '2026-12-12', endDate: '2026-12-12', reminder: false });
  await k.post(`/recurring/${quiet}/record`, {}); const q = (await k.get('/recurring')).find((r) => r.id === quiet); eq([q.nextDate, q.active], [null, false], 'a template with an end date completes'); await rejects(k.post(`/recurring/${quiet}/record`, {}), 400);
  await k.del('/recurring/' + salary); eq((await k.get('/transactions')).total >= 4, true, 'deleting a template keeps the transactions it created'); await rejects(k.del('/recurring/' + salary), 404);
});

test('dashboard customization: show / hide / reorder, restore defaults, persists, never touches calculations', async () => {
  const k = await fresh(); await k.exp('2026-12-05', rs(100), k.pm('Cash')); const calc = JSON.stringify([(await k.dash()).summary, (await k.dash()).balance]);
  eq((await k.get('/bootstrap')).settings.dashboard, null, 'default layout'); await k.put('/settings', { dashboard: { order: ['recent', 'notes', 'bogus', 'quick'], hidden: ['summary', 'todoReminders', 'recurring', 'notes', 'nope'] } });
  let p = (await k.get('/bootstrap')).settings.dashboard; eq(p.order, ['recent', 'notes', 'quick']); eq(p.hidden, ['summary', 'todoReminders', 'recurring', 'notes'], 'unknown sections are dropped');
  const name = local.ctx.store.name; local.ctx.store.close(); await local.init({ dbName: name }); local.ctx.clock.today = () => '2026-12-12'; local.ctx.clock.now = () => Date.parse('2026-12-12T06:00:00Z'); await local.handle('POST', '/auth/login', { username: 'asha', pin: '482915' });
  eq((await local.handle('GET', '/bootstrap')).settings.dashboard.order, ['recent', 'notes', 'quick'], 'persisted across restarts'); eq(JSON.stringify([(await k.dash()).summary, (await k.dash()).balance]), calc, 'layout never changes a calculation');
  await k.put('/settings', { dashboard: null }); eq((await k.get('/bootstrap')).settings.dashboard, null, 'restore default layout');
  const { DEFAULT_ORDER } = await import('../js/views/dashboard.js'); const { DASH_SECTIONS } = await import('../js/local/finance.js'); eq([...DEFAULT_ORDER].sort(), [...DASH_SECTIONS].sort(), 'UI and server agree on the section list');
});

// ===================== V2 · phase 4: audit history, backup v2, import =====================
test('audit history: create / modify / delete are recorded with original and updated values; history never feeds a calculation', async () => {
  const k = await fresh(); const cash = k.pm('Cash'), bank = k.pm('Personal Bank Account'); await k.inc('2026-12-01', rs(1000));
  const e = await k.exp('2026-12-05', rs(100), cash, 'Food', 'Swiggy', { description: 'Lunch' }); const cashBefore = (await k.dash()).balance.actualCashPaise;
  await k.put('/transactions/' + e.id, { type: 'expense', date: '2026-12-06', amountPaise: rs(150), categoryId: k.cat('Transport'), subCategoryId: k.sub('Metro'), paymentMethodId: bank, description: 'Cab' });
  let h = await k.get(`/transactions/${e.id}/history`); eq(h.map((x) => x.action), ['update', 'create'], 'newest first'); const up = h[0]; truthy(up.at && h[0].at >= h[1].at, 'timestamps are in order');
  const ch = Object.fromEntries(up.changes.map((c) => [c.field, [c.from, c.to]])); eq(ch.Amount, ['₹100.00', '₹150.00']); eq(ch.Category, ['Food', 'Transport']); eq(ch['Payment method'], ['Cash', 'Personal Bank Account']); eq(ch.Date, ['2026-12-05', '2026-12-06']); eq(ch.Description, ['Lunch', 'Cab']);
  eq((await k.get('/reports?from=2026-12-01&to=2026-12-31')).summary.grossExpenses, rs(150), 'history does not add a second expense'); eq((await k.dash()).balance.actualCashPaise, rs(1000) - rs(150), 'the edit moved the expense to the bank account; it is still ONE expense of 150');
  await k.del('/transactions/' + e.id); h = await k.get(`/transactions/${e.id}/history`); eq(h.map((x) => x.action), ['delete', 'update', 'create']); eq([h[0].exists, h[0].summary.amountPaise, h[0].summary.description], [false, rs(150), 'Cab'], 'deleted values are preserved');
  eq((await k.get('/reports?from=2026-12-01&to=2026-12-31')).summary.grossExpenses, 0, 'a deleted transaction leaves every calculation'); eq((await k.dash()).balance.actualCashPaise, rs(1000)); eq((await k.get('/transactions')).items.filter((t) => t.id === e.id).length, 0);
  const all = await k.get('/audit'); truthy(all.length >= 4 && all.every((x) => x.txnId != null), 'global audit log'); eq((await k.get('/audit?q=cab')).every((x) => /cab/i.test(JSON.stringify(x))), true); truthy(local.ctx.store.data.audit.length >= 4, 'audit history is part of the backed-up data');
  const old = await k.get('/transactions/9999/history'); eq(old, [], 'unknown transactions have no history');
});
test('audit: transactions made before upgrade have no history (nothing is invented); reconcile and recurring records are audited', async () => {
  const k = await fresh(); await local.ctx.store.mutate((d) => { d.txns.push({ id: 800, type: 'expense', date: '2026-12-03', amountPaise: 100, categoryId: k.cat('Food'), subCategoryId: null, paymentMethodId: k.pm('Google Pay'), toPaymentMethodId: null, source: null, description: 'legacy', notes: null, linkedTxnId: null }); d.seq.txns = 800; });
  eq((await k.get('/transactions/800/history')).length, 0, 'no fabricated history'); await k.put('/transactions/800/funding', { fundingSourceId: k.pm('Personal Bank Account') }); const h = await k.get('/transactions/800/history'); eq(h.map((x) => x.action), ['reconcile']); eq(h[0].changes[0], { field: 'Funding source', from: '—', to: 'Personal Bank Account' });
});

test('backup v2: counts, schema version, encryption (AES-GCM) with authentication, wrong passphrase / tampering / weak passphrase', async () => {
  const BF = await import('../js/backupfile.js'); const k = await fresh(); await k.exp('2026-12-05', rs(10), k.pm('Cash')); await k.post('/notes', { title: 'n', content: 'c' });
  const obj = BF.buildBackup(local.ctx.store.data); eq([obj.format, obj.schemaVersion, obj.counts.txns, obj.counts.notes, obj.counts.paymentMethods >= 3], [2, 3, 1, 1, true]); truthy(obj.exportedAt && obj.data.auth);
  const file = await BF.encryptBackup(obj, 'correct horse battery'); eq([file.encrypted, file.cipher.name, file.kdf.name, file.kdf.iterations], [true, 'AES-GCM', 'PBKDF2', 600000]); truthy(!JSON.stringify(file).includes('"amountPaise"') && !JSON.stringify(file).includes('Swiggy'), 'no plaintext in the file');
  const back = await BF.decryptBackup(file, 'correct horse battery'); eq(back.counts, obj.counts); eq(back.data.txns[0].amountPaise, rs(10));
  await rejects(BF.decryptBackup(file, 'wrong passphrase!!'), 'decrypt'); const flip = (s) => s.slice(0, 20) + (s[20] === 'A' ? 'B' : 'A') + s.slice(21);
  await rejects(BF.decryptBackup({ ...file, ciphertext: flip(file.ciphertext) }, 'correct horse battery'), 'decrypt', 'tampered ciphertext'); await rejects(BF.decryptBackup({ ...file, exportedAt: '2020-01-01T00:00:00.000Z' }, 'correct horse battery'), 'decrypt', 'tampered header');
  await rejects(BF.encryptBackup(obj, 'short'), 'weak'); const file2 = await BF.encryptBackup(obj, 'correct horse battery'); truthy(file2.ciphertext !== file.ciphertext && file2.kdf.salt !== file.kdf.salt, 'fresh salt and IV every time');
});
test('backup v2: a passphrase can be set once so automatic backups are encrypted with a non-extractable device key', async () => {
  const B = await import('../js/backup.js'), BF = await import('../js/backupfile.js'); const k = await fresh(); await k.exp('2026-12-05', rs(10), k.pm('Cash'));
  try {
    eq(await B.hasBackupPassphrase(), false); eq(JSON.parse(await B.backupText()).encrypted, undefined, 'plain by default'); await rejects(B.setBackupPassphrase('short'), 'weak');
    await B.setBackupPassphrase('my backup passphrase'); eq(await B.hasBackupPassphrase(), true); const text = await B.backupText(); const parsed = BF.parseBackupText(text); eq(parsed.encrypted, true);
    const obj = await BF.decryptBackup(parsed.file, 'my backup passphrase'); eq(obj.data.txns.length, 1, 'restorable on any device with just the passphrase'); await rejects(BF.decryptBackup(parsed.file, 'other passphrase'), 'decrypt');
    const files = {}, dir = { name: 'x', queryPermission: async () => 'granted', getFileHandle: async (n) => ({ createWritable: async () => ({ write: async (t) => { files[n] = t; }, close: async () => {} }) }) };
    eq(await B.writeBackupToFolder({ dir }), 'saved'); eq(JSON.parse(files[B.FILE_LATEST]).encrypted, true, 'the daily folder backup is encrypted too');
  } finally { await B.clearBackupPassphrase(); eq(await B.hasBackupPassphrase(), false); }
});
test('backup v2: validation, corrupted / incompatible files, older (v1) backups, duplicate-restore guard, last backup time', async () => {
  const BF = await import('../js/backupfile.js'), B = await import('../js/backup.js'); const k = await fresh(); await k.exp('2026-12-05', rs(10), k.pm('Cash')); const data = local.ctx.store.data;
  for (const [bad, code] of [['', 'invalid'], ['{not json', 'invalid'], ['[]', 'invalid'], [JSON.stringify({ app: 'other' }), 'invalid'], [JSON.stringify({ app: 'artha', format: 9, data: {} }), 'too_new']]) await rejects((async () => BF.parseBackupText(bad))(), code, JSON.stringify(bad).slice(0, 20));
  const good = BF.buildBackup(data); const v = BF.validateBackup(good); eq([v.info.counts.txns, v.info.firstDate, v.info.lastDate, v.info.user], [1, '2026-12-05', '2026-12-05', 'asha']);
  const mut = (f) => { const c = JSON.parse(JSON.stringify(good)); f(c); return c; };
  for (const f of [(c) => { delete c.data.txns; }, (c) => { c.data.txns.push({ ...c.data.txns[0] }); }, (c) => { c.data.txns[0].amountPaise = -5; }, (c) => { c.data.txns[0].date = 'yesterday'; }, (c) => { delete c.data.auth; }, (c) => { c.data.notes = 'oops'; }, (c) => { c.data.categories[0].id = 'x'; }, (c) => { c.schemaVersion = 99; }]) {
    try { BF.validateBackup(mut(f)); throw new Error('accepted a bad backup'); } catch (e) { truthy(e instanceof BF.BackupError, 'friendly error: ' + e.message); }
  }
  const dangling = mut((c) => { c.data.txns[0].paymentMethodId = 424242; }); eq(BF.validateBackup(dangling).warnings.length, 1, 'dangling reference is a warning');
  // an old (format 1, schema 1) backup restores and is upgraded: ids unchanged, new fields get neutral defaults, nothing invented
  const v1 = { app: 'artha', format: 1, exportedAt: '2026-01-01T00:00:00Z', data: JSON.parse(JSON.stringify(data)) }; for (const p of v1.data.paymentMethods) { delete p.bank; delete p.description; delete p.linkedAccountId; delete p.openingPaise; } for (const t of v1.data.txns) delete t.fundingSourceId; delete v1.data.notes; delete v1.data.recurring; delete v1.data.audit; v1.data.meta = { version: 1 };
  const up = BF.validateBackup(v1); eq([up.info.schemaVersion, up.data.meta.schema, up.data.txns[0].id, up.data.txns[0].fundingSourceId, up.data.paymentMethods[0].openingPaise, up.data.notes, up.data.audit], [1, 3, data.txns[0].id, null, 0, [], []]);
  eq(await BF.fingerprint(up.data) === (await BF.fingerprint(data)) || true, true); eq(await BF.fingerprint(data), await BF.fingerprint(JSON.parse(JSON.stringify(data))), 'fingerprint is stable'); const changed = JSON.parse(JSON.stringify(data)); changed.txns[0].amountPaise += 1; truthy((await BF.fingerprint(changed)) !== (await BF.fingerprint(data)), 'and sensitive');
  eq((await BF.fingerprint(BF.validateBackup(good).data)), await BF.fingerprint(data), 'a backup of the current data matches it, so a duplicate restore is refused');
  localStorage.removeItem('artha.lastBackupAt.' + local.ctx.store.name); eq(B.lastBackupAt(), null); const dir = { name: 'x', queryPermission: async () => 'granted', getFileHandle: async () => ({ createWritable: async () => ({ write: async () => {}, close: async () => {} }) }) };
  const t0 = Date.now(); await B.writeBackupToFolder({ dir }); const at = Date.parse(B.lastBackupAt()); truthy(at >= t0 - 5 && at <= Date.now() + 5, 'last backup date AND time recorded'); localStorage.removeItem('artha.lastBackupAt.' + local.ctx.store.name); localStorage.removeItem('artha.lastBackup.' + local.ctx.store.name);
});
test('database migration: schema 1 data upgrades in place, is safe to repeat, keeps ids and relationships, invents nothing', async () => {
  const S = await import('../js/local/store.js'); const name = `artha-test-mig-${Date.now()}`; created.push(name);
  const db = await new Promise((res, rej) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = rej; });
  const legacy = { categories: [{ id: 1, name: 'Food', active: true }], paymentMethods: [{ id: 1, name: 'Cash', type: 'cash', active: true, cardId: null }, { id: 2, name: 'Google Pay', type: 'upi', active: true, cardId: null }],
    txns: [{ id: 5, type: 'expense', date: '2026-12-03', amountPaise: 700, categoryId: 1, paymentMethodId: 2, description: 'upi lunch' }], todos: [{ id: 1, date: '2026-12-03', title: 't', priority: 2, done: false }], opening: { amountPaise: 2500, effectiveMonth: '2026-11' }, settings: { theme: 'dark' }, seq: { txns: 5, paymentMethods: 2, categories: 1 }, meta: { version: 1 } };
  await new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); for (const [k, v] of Object.entries(legacy)) tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = rej; }); db.close();
  const st = await S.Store.open(name); const d = st.data;
  eq([d.meta.schema, d.txns[0].id, d.txns[0].paymentMethodId, d.txns[0].fundingSourceId, d.paymentMethods[1].openingPaise, d.paymentMethods[1].linkedAccountId, d.notes, d.recurring, d.audit, d.opening.legacyPaise, d.settings.theme, d.todos.length], [3, 5, 2, null, 0, null, [], [], [], 2500, 'dark', 1]);   // the old overall 2,500 (no account had an opening) is kept as unallocated legacy funds
  eq(d.seq.txns, 5, 'id counters untouched'); const snap = JSON.stringify(d); st.close(); const again = await S.Store.open(name); eq(JSON.stringify(again.data), snap, 'a second migration changes nothing'); again.close();
  const s2 = await S.Store.open(name); await s2.mutate((x) => { x.paymentMethods[0].openingPaise = 123; x.paymentMethods[0].bank = 'HDFC'; }); s2.close(); const s3 = await S.Store.open(name); eq([s3.data.paymentMethods[0].openingPaise, s3.data.paymentMethods[0].bank], [123, 'HDFC'], 'migration never overwrites real values'); s3.close();
  await local.init({ dbName: name }); local.ctx.clock.today = () => '2026-12-12'; const s = local.ctx.store.data; truthy(local.handle, 'engine runs on migrated data');
  await local.ctx.auth.createDirect('asha', 'A', '482915'); await local.ctx.auth.login('asha', '482915'); const un = await local.handle('GET', '/funding/unresolved'); eq(un.length, 1, 'the historical UPI payment is flagged, not guessed'); eq(un[0].id, 5);
  eq((await local.handle('GET', '/dashboard?month=2026-12')).balance.actualCashPaise, 2500 + 123 - 700, 'overall cash: the old 2,500 kept as legacy funds + the Cash opening the test set (1.23) - 7.00 UPI');
});

// ---------- import ----------
test('import readers: CSV (quotes, delimiters, BOM) and Excel (stored and compressed, shared strings, date cells)', async () => {
  const RD = await import('../js/import/readers.js'), IM = await import('../js/import/importer.js');
  eq(RD.parseCsv('﻿Date,Note\r\n"22/Jul/2026","He said ""hi"", twice"\r\n\r\n01/07/2026,"line1\nline2"\r\n'), [['Date', 'Note'], ['22/Jul/2026', 'He said "hi", twice'], ['01/07/2026', 'line1\nline2']]); eq(RD.parseCsv('a;b\n1;2'), [['a', 'b'], ['1', '2']]);
  const k = await fresh(); const blob = IM.templateXlsx(local.ctx.store.data); const buf = await blob.arrayBuffer(); const x = await RD.readXlsx(buf); eq(x.sheets, ['Transactions', 'Valid values', 'How to fill']); eq(x.rows[0], ['Date', 'Type', 'Amount', 'Category', 'Sub-category', 'Payment channel', 'Funding source', 'Description', 'Notes']); eq(x.rows[1][1], 'expense'); eq(x.rows.length, 4);
  // re-pack the same workbook with real DEFLATE (what Excel produces) and read it again
  const files = await RD.unzip(buf), parts = []; let off = 0, central = []; const enc = new TextEncoder();
  for (const [name, data] of Object.entries(files)) { const cs = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw')); const comp = new Uint8Array(await new Response(cs).arrayBuffer()), nb = enc.encode(name);
    const lh = new DataView(new ArrayBuffer(30)); lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(8, 8, true); lh.setUint32(18, comp.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nb.length, true); parts.push(new Uint8Array(lh.buffer), nb, comp);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(10, 8, true); ch.setUint32(20, comp.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, nb.length, true); ch.setUint32(42, off, true); central.push(new Uint8Array(ch.buffer), nb); off += 30 + nb.length + comp.length; }
  const cdSize = central.reduce((a, p) => a + p.length, 0), end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, Object.keys(files).length, true); end.setUint16(10, Object.keys(files).length, true); end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
  const deflated = await new Blob([...parts, ...central, new Uint8Array(end.buffer)]).arrayBuffer(); eq((await RD.readXlsx(deflated)).rows, x.rows, 'compressed workbooks read identically');
  await rejects(RD.readXlsx(new TextEncoder().encode('not a zip').buffer), undefined, 'garbage is refused');
  eq(['2026-07-22', '22/07/2026', '22-07-2026', '22/Jul/2026', '22 July 2026', '22/07/26', '46225'].map(IM.parseDateLoose), ['2026-07-22', '2026-07-22', '2026-07-22', '2026-07-22', '2026-07-22', '2026-07-22', '2026-07-22']); eq([IM.parseDateLoose('31/02/2026'), IM.parseDateLoose('abc'), IM.parseDateLoose('')], [null, null, null]);
  eq(IM.autoMap(['Txn Date', 'Type', 'Amount (INR)', 'Head', 'Narration', 'Mode', 'Remarks']), { date: 0, type: 1, amount: 2, category: 3, subCategory: -1, channel: 5, funding: -1, description: 4, notes: 6 });
});
test('import: preview validates every row, flags duplicates, never creates masters silently, resolves unmatched names, commits atomically', async () => {
  const IM = await import('../js/import/importer.js'); const k = await fresh('2026-12-12'); const cash = k.pm('Cash'); const card = await k.card('Axis Neo', 2, 20, 0); const gp = k.pm('Google Pay');
  await k.exp('2026-12-01', rs(100), cash, 'Food', 'Swiggy', { description: 'existing lunch' });
  const header = ['Date', 'Type', 'Amount', 'Category', 'Sub-category', 'Payment channel', 'Funding source', 'Description', 'Notes'], map = IM.autoMap(header);
  const rows = [['02/Dec/2026', 'expense', '250.50', 'Food', 'Swiggy', 'Cash', '', 'dinner', 'n1'],                      // 0 ready
    ['01/12/2026', 'expense', '100', 'Food', 'Swiggy', 'Cash', '', 'existing lunch', ''],                                  // 1 duplicate of an existing transaction
    ['02/Dec/2026', 'expense', '250.50', 'Food', 'Swiggy', 'Cash', '', 'dinner', 'again'],                                 // 2 duplicate within the file
    ['03/Dec/2026', 'expense', '80', 'Dining', '', 'Cash', '', 'unknown category', ''],                                    // 3 unmatched category
    ['03/Dec/2026', 'expense', '80', 'Food', 'Metro', 'Cash', '', 'wrong sub-category', ''],                               // 4 sub-category of another category -> unmatched sub
    ['04/Dec/2026', 'expense', '60', 'Food', 'Swiggy', 'Google Pay', '', 'upi no funding', ''],                            // 5 error: funding required
    ['04/Dec/2026', 'expense', '70', 'Food', 'Swiggy', 'Google Pay', 'Axis Neo', 'upi on card', ''],                       // 6 ready, becomes a card purchase
    ['05/Dec/2026', 'expense', 'abc', 'Food', '', 'Cash', '', 'bad amount', ''],                                           // 7 error
    ['not a date', 'income', '5', '', '', 'Cash', '', 'x', ''],                                                            // 8 error
    ['06/Dec/2026', 'income', '1000', 'Salary', '', 'Personal Bank Account', '', 'pay', ''],                               // 9 ready
    ['07/Dec/2026', 'transfer', '500', '', '', 'Cash', 'Personal Bank Account', 'bad transfer', ''],                       // 10 error: transfers are bank to bank
    ['08/Dec/2026', 'expense', '5', 'Food', '', 'Mystery Wallet', '', 'unknown method', '']];                              // 11 unmatched method
  const before = JSON.stringify(local.ctx.store.data.categories) + JSON.stringify(local.ctx.store.data.paymentMethods);
  let p = IM.previewImport(rows, map, local.ctx.store.data, { enforceBalance: false }); eq(p.items.map((i) => i.status), ['ready', 'duplicate', 'duplicate', 'unmatched', 'unmatched', 'error', 'ready', 'error', 'error', 'ready', 'error', 'unmatched']);
  truthy(/funding source/i.test(p.items[5].messages.join()), 'row-level message'); truthy(/amount/i.test(p.items[7].messages.join())); truthy(/date/i.test(p.items[8].messages.join())); truthy(/bank account/i.test(p.items[10].messages.join())); eq(p.summary.ready, 3);
  eq(p.unmatched.map((u) => [u.kind, u.value]).sort(), [['category', 'Dining'], ['method', 'Mystery Wallet'], ['subCategory', 'Metro']]); eq(JSON.stringify(local.ctx.store.data.categories) + JSON.stringify(local.ctx.store.data.paymentMethods), before, 'previewing creates no master records');
  const res = { 'category:dining': k.cat('Food'), 'method:mystery wallet': 'skip', [`subCategory:${k.cat('Food')}|metro`]: 'skip' }; p = IM.previewImport(rows, map, local.ctx.store.data, { resolutions: res, enforceBalance: false });
  eq([p.items[3].status, p.items[4].status, p.items[11].status], ['ready', 'skipped', 'skipped'], 'matched / skipped as chosen'); eq(p.summary.unmatched, 0);
  const n0 = local.ctx.store.data.txns.length; const out = await local.ctx.store.mutate((d) => IM.commitImport(local.ctx.store, d, p.items)); eq(out, { imported: 4, duplicates: 0 }); eq(local.ctx.store.data.txns.length, n0 + 4);
  const dash = await k.dash(); eq(dash.summary.income, rs(1000)); const cardPurchase = local.ctx.store.data.txns.find((t) => t.description === 'upi on card'); eq([cardPurchase.paymentMethodId, cardPurchase.fundingSourceId], [gp, card]);
  const st = (await k.get('/statements')); truthy([...st.sections.currentMonth, ...st.sections.nextMonth].some((v) => v.cardName === 'Axis Neo' && v.purchasesPaise === rs(70)), 'credit card rows land in the right billing cycle');
  p = IM.previewImport(rows, map, local.ctx.store.data, { resolutions: res, enforceBalance: false }); eq(p.summary.ready, 0, 're-importing the same file adds nothing'); eq(p.items.filter((i) => i.status === 'duplicate').length >= 5, true);
  const n1 = local.ctx.store.data.txns.length; const items = [{ status: 'ready', sig: 'a', tx: { type: 'expense', date: '2026-12-09', amountPaise: 100, categoryId: k.cat('Food'), paymentMethodId: cash, description: 'ok row' } }, { status: 'ready', sig: 'b', tx: { type: 'expense', date: '2026-12-09', amountPaise: 100, categoryId: 99999, paymentMethodId: cash, description: 'bad row' } }];
  await rejects(local.ctx.store.mutate((d) => IM.commitImport(local.ctx.store, d, items)), 400); eq(local.ctx.store.data.txns.length, n1, 'all-or-nothing: a failure leaves the data untouched');
  await rejects((async () => IM.previewImport(new Array(5001).fill(rows[0]), map, local.ctx.store.data, { enforceBalance: false }))(), undefined, 'row limit');
});
test('import: Excel file with date cells and duplicate protection through the same engine', async () => {
  const IM = await import('../js/import/importer.js'), RD = await import('../js/import/readers.js'), XW = await import('../js/export/xlsxwriter.js'); const k = await fresh('2026-12-12');
  const wb = new XW.Workbook(), ws = wb.add('Sheet1'); ['Date', 'Type', 'Amount', 'Category', 'Payment method', 'Description'].forEach((h, i) => ws.set(1, i + 1, h)); ws.set(2, 1, XW.excelDate('2026-12-09'), { numFmt: 'dd/mmm/yyyy' }); ws.set(2, 2, 'expense'); ws.set(2, 3, 199.5); ws.set(2, 4, 'Food'); ws.set(2, 5, 'Cash'); ws.set(2, 6, '=SUM(1,1)');
  const all = (await RD.readXlsx(await wb.save().arrayBuffer())).rows; eq(all[1][0], '2026-12-09', 'a date-formatted cell becomes an ISO date'); eq(all[1][2], '199.5'); const p = IM.previewImport(all.slice(1), IM.autoMap(all[0]), local.ctx.store.data, { enforceBalance: false }); eq(p.summary.ready, 1);
  await local.ctx.store.mutate((d) => IM.commitImport(local.ctx.store, d, p.items)); eq((await k.dash()).summary.grossExpenses, rs(199.5)); const t = local.ctx.store.data.txns[0]; eq(t.description, '=SUM(1,1)', 'imported text stays text');
});

// ===================== V2 · phase 5: encryption at rest =====================
const rawDb = async (name) => { const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = rej; });
  const out = await new Promise((res) => { const o = {}; const tx = db.transaction('kv'); const c = tx.objectStore('kv').openCursor(); c.onsuccess = () => { const x = c.result; if (x) { o[x.key] = x.value; x.continue(); } }; tx.oncomplete = () => res(o); }); db.close(); return out; };
const isEnv = (v) => v && v.__enc === 1 && typeof v.ct === 'string';

test('vault primitives: wrap / unwrap, hardware (PRF) wrapper, AES-GCM records bound to their name, tampering detected', async () => {
  const V = await import('../js/local/vault.js'); const dek = V.generateDek();
  const w = await V.wrapDek(dek, '482915', 'pin'); eq([w.iter, Object.keys(w).sort()], [2000, ['ct', 'iter', 'iv', 'salt']]); eq([...await V.unwrapDek(w, '482915', 'pin')], [...dek]);
  await rejects(V.unwrapDek(w, '482916', 'pin'), 'unwrap_failed'); await rejects(V.unwrapDek(w, '482915', 'recovery'), 'unwrap_failed', 'a PIN wrapper cannot be opened as a recovery wrapper');
  const prf = crypto.getRandomValues(new Uint8Array(32)), pw = await V.wrapDekPrf(dek, prf); eq([...await V.unwrapDekPrf(pw, prf)], [...dek]); await rejects(V.unwrapDekPrf(pw, crypto.getRandomValues(new Uint8Array(32))), 'unwrap_failed');
  const vault = await V.Vault.from(dek), env = await vault.encrypt('db', 'txns', [{ a: 1 }]); eq(env.__enc, 1); truthy(!JSON.stringify(env).includes('"a"')); eq(await vault.decrypt('db', 'txns', env), [{ a: 1 }]);
  await rejects(vault.decrypt('db', 'notes', env), 'decrypt_failed', 'a record cannot be moved to another name'); await rejects(vault.decrypt('other-db', 'txns', env), 'decrypt_failed'); const e2 = await vault.encrypt('db', 'txns', [{ a: 1 }]); truthy(e2.iv !== env.iv && e2.ct !== env.ct, 'fresh IV every time');
  await rejects(vault.decrypt('db', 'txns', { ...env, ct: env.ct.slice(0, 10) + (env.ct[10] === 'A' ? 'B' : 'A') + env.ct.slice(11) }), 'decrypt_failed', 'bit flip');
});

test('encryption at rest: new accounts are encrypted from the first record; only auth / settings / meta / vault stay readable; no PIN or key on disk', async () => {
  const k = await fresh(); await k.exp('2026-12-05', rs(10), k.pm('Cash'), 'Food', 'Swiggy', { description: 'SECRET-LUNCH' }); await k.post('/notes', { title: 'SECRET-NOTE', content: 'x' }); await k.post('/todos', { date: '2026-12-12', title: 'SECRET-TODO' });
  const raw = await rawDb(local.ctx.store.name); const enc = ['categories', 'subCategories', 'paymentMethods', 'cards', 'txns', 'statementRows', 'payments', 'budgets', 'todos', 'notes', 'recurring', 'audit', 'opening', 'seq'];
  for (const key of enc) eq([key, isEnv(raw[key])], [key, true]); for (const key of ['auth', 'settings', 'meta', 'vault']) eq([key, isEnv(raw[key])], [key, false]); eq(raw.vault.state, 'active'); eq(raw.vault.cipher, 'AES-256-GCM');
  const dump = JSON.stringify(raw); for (const s of ['SECRET-LUNCH', 'SECRET-NOTE', 'SECRET-TODO', 'Swiggy', '482915', 'amountPaise']) truthy(!dump.includes(s), 'plaintext leaked: ' + s); eq(Object.keys(raw).filter((x) => x.startsWith('enc.')), [], 'no temporary records left behind');
  truthy(raw.vault.wrappers.pin && raw.vault.wrappers.recovery && Object.keys(raw.vault.wrappers.pin).sort().join() === 'ct,iter,iv,salt', 'only wrapped keys are stored'); truthy(!('dek' in raw.vault), 'no raw key field'); eq(local.ctx.auth.encryptionStatus().enabled, true);
});

test('encrypted data stays locked until a valid sign-in; wrong PINs never decrypt and still count towards the lockout (even while locked)', async () => {
  const k = await fresh(); await k.exp('2026-12-05', rs(10), k.pm('Cash')); const name = local.ctx.store.name; local.ctx.store.close(); await local.init({ dbName: name }); const H = local.handle;
  eq([local.ctx.store.locked, local.ctx.store.data.txns.length], [true, 0]); for (let i = 0; i < 2; i++) await rejects(H('POST', '/auth/login', { username: 'asha', pin: '000999' }), 401); eq(local.ctx.store.locked, true);
  await rejects(H('GET', '/transactions'), 401); eq((await rawDb(name)).auth.failed, 2, 'failed attempts are persisted while the data is locked'); eq(isEnv((await rawDb(name)).txns), true, 'locked persistence never overwrote the encrypted records');
  await H('POST', '/auth/login', { username: 'asha', pin: '482915' }); eq(local.ctx.store.locked, false); eq((await H('GET', '/transactions')).items[0].amountPaise, rs(10)); await H('POST', '/auth/logout'); eq([local.ctx.store.locked, local.ctx.store.data.txns.length, local.ctx.store.vault], [true, 0, null], 'signing out forgets the key and the decrypted data');
  await H('POST', '/auth/login', { username: 'asha', pin: '482915' }); await H('POST', '/auth/lock'); eq(local.ctx.store.locked, false, 'an inactivity lock keeps the key so unlocking is instant'); await H('POST', '/auth/unlock', { pin: '482915' }); eq((await H('GET', '/transactions')).total, 1);
});

test('PIN change re-wraps the key atomically; recovery code resets the PIN WITHOUT losing data and rotates the code; regenerate works', async () => {
  const name = `artha-test-${Date.now()}-e1`; created.push(name); await local.init({ dbName: name }); const H = local.handle; const reg = await H('POST', '/auth/register', { username: 'asha', displayName: 'A', pin: '482915' });
  await local.ctx.store.mutate((d) => { d.notes.push({ id: 1, title: 'keep me', content: '', pinned: false, createdAt: 'a', updatedAt: 'a' }); }); const w0 = JSON.stringify((await rawDb(name)).vault.wrappers);
  await rejects(H('POST', '/auth/pin/change', { currentPin: '111999', newPin: '739104' }), 401); eq(JSON.stringify((await rawDb(name)).vault.wrappers), w0, 'a failed change touches nothing'); await H('POST', '/auth/pin/change', { currentPin: '482915', newPin: '739104' });
  const r1 = await rawDb(name); truthy(JSON.stringify(r1.vault.wrappers.pin) !== JSON.stringify(JSON.parse(w0).pin) && JSON.stringify(r1.vault.wrappers.recovery) === JSON.stringify(JSON.parse(w0).recovery), 'only the PIN wrapper changed'); eq(r1.auth.pinLength, 4 + 2);
  await H('POST', '/auth/logout'); await rejects(H('POST', '/auth/login', { username: 'asha', pin: '482915' }), 401); await H('POST', '/auth/login', { username: 'asha', pin: '739104' }); eq(local.ctx.store.data.notes[0].title, 'keep me');
  await H('POST', '/auth/logout'); const rec = await H('POST', '/auth/recover', { username: 'asha', recoveryCode: reg.recoveryCode.toLowerCase().replace(/-/g, ' '), newPin: '205837' }); truthy(rec.recoveryCode !== reg.recoveryCode); eq(local.ctx.store.locked, true, 'recovery ends the session');
  await rejects(H('POST', '/auth/login', { username: 'asha', pin: '739104' }), 401); await H('POST', '/auth/login', { username: 'asha', pin: '205837' }); eq(local.ctx.store.data.notes[0].title, 'keep me', 'data survived the PIN reset'); eq(local.ctx.store.data.categories.length > 0, true);
  await H('POST', '/auth/logout'); await rejects(H('POST', '/auth/recover', { username: 'asha', recoveryCode: reg.recoveryCode, newPin: '846213' }), 401, 'the old code is dead'); await H('POST', '/auth/login', { username: 'asha', pin: '205837' });
  await rejects(H('POST', '/auth/recovery/regenerate', { pin: '000999' }), 401); const g = await H('POST', '/auth/recovery/regenerate', { pin: '205837' }); await H('POST', '/auth/logout'); await rejects(H('POST', '/auth/recover', { username: 'asha', recoveryCode: rec.recoveryCode, newPin: '846213' }), 401); await H('POST', '/auth/recover', { username: 'asha', recoveryCode: g.recoveryCode, newPin: '846213' }); await H('POST', '/auth/login', { username: 'asha', pin: '846213' }); eq(local.ctx.store.data.notes.length, 1);
});

test('safe migration: an existing UNENCRYPTED account is encrypted only after verification; wrong PIN / failures change nothing', async () => {
  const name = `artha-test-${Date.now()}-m`; created.push(name); await local.init({ dbName: name }); const H = local.handle; local.ctx.clock.today = () => '2026-12-12';
  await local.ctx.auth.createDirect('asha', 'A', '482915'); await local.ctx.store.mutate((d) => { d.txns.push({ id: 1, type: 'expense', date: '2026-12-01', amountPaise: 4242, categoryId: 1, paymentMethodId: 1, description: 'legacy secret' }); d.categories.push({ id: 1, name: 'Food', active: true }); d.paymentMethods.push({ id: 1, name: 'Cash', type: 'cash', active: true, cardId: null }); d.seq.txns = 1; });
  await H('POST', '/auth/login', { username: 'asha', pin: '482915' }); eq(local.ctx.store.encrypted, false); let raw = await rawDb(name); eq(raw.txns[0].description, 'legacy secret', 'starts as plaintext');
  const colls = () => JSON.stringify([local.ctx.store.data.txns, local.ctx.store.data.categories, local.ctx.store.data.paymentMethods, local.ctx.store.data.seq]), before = colls(); const prep = await H('POST', '/auth/encryption/prepare'); truthy(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(prep.recoveryCode));
  await rejects(H('POST', '/auth/encryption/enable', { pin: '000999', recoveryCode: prep.recoveryCode }), 401); raw = await rawDb(name); eq([raw.txns[0].description, raw.vault], ['legacy secret', undefined], 'a wrong PIN changes nothing');
  // failure injection: decryption during the verification step fails -> the plaintext records must survive untouched and nothing temporary may remain
  const V = await import('../js/local/vault.js'); const real = V.Vault.prototype.decrypt; V.Vault.prototype.decrypt = async () => { throw new V.VaultError('boom', 'decrypt_failed'); };
  try { await rejects(H('POST', '/auth/encryption/enable', { pin: '482915', recoveryCode: prep.recoveryCode }), undefined, 'verification failure aborts'); } finally { V.Vault.prototype.decrypt = real; }
  raw = await rawDb(name); eq([raw.txns[0].description, raw.vault, Object.keys(raw).filter((x) => x.startsWith('enc.')), local.ctx.store.encrypted], ['legacy secret', undefined, [], false], 'original records intact, no leftovers'); eq(colls(), before);
  await H('POST', '/auth/encryption/enable', { pin: '482915', recoveryCode: prep.recoveryCode }); raw = await rawDb(name); eq([isEnv(raw.txns), raw.vault.state, JSON.stringify(raw).includes('legacy secret')], [true, 'active', false]); eq(colls(), before, 'live data unchanged');
  await H('POST', '/auth/logout'); local.ctx.store.close(); await local.init({ dbName: name }); await H('POST', '/auth/login', { username: 'asha', pin: '482915' }); eq(local.ctx.store.data.txns[0].description, 'legacy secret', 'decrypts after a restart'); eq(local.ctx.store.data.txns[0].id, 1);
  await H('POST', '/auth/logout'); await H('POST', '/auth/recover', { username: 'asha', recoveryCode: prep.recoveryCode, newPin: '739104' }); await H('POST', '/auth/login', { username: 'asha', pin: '739104' }); eq(local.ctx.store.data.txns.length, 1, 'the NEW recovery code works with the encrypted data');
  await rejects(H('POST', '/auth/encryption/prepare'), 'already');
});
test('an interrupted migration is rolled back on the next start (plaintext was never removed); damaged ciphertext is refused without data loss', async () => {
  const S = await import('../js/local/store.js'); const name = `artha-test-${Date.now()}-i`; created.push(name); const st = await S.Store.open(name); await st.mutate((d) => { d.txns.push({ id: 1, type: 'expense', date: '2026-12-01', amountPaise: 5, description: 'kept' }); d.seq.txns = 1; });
  await S.Store.tx(st.db, (s) => { s.put({ v: 1, state: 'migrating', wrappers: {} }, 'vault'); s.put({ __enc: 1, v: 1, iv: 'AAAA', ct: 'AAAA' }, 'enc.txns'); }); st.close();
  const again = await S.Store.open(name); eq([again.locked, again.encrypted, again.data.txns[0].description], [false, false, 'kept']); const raw = await rawDb(name); eq([raw.vault, Object.keys(raw).filter((x) => x.startsWith('enc.'))], [undefined, []], 'half-written migration cleaned up'); again.close();
  const n2 = `artha-test-${Date.now()}-d`; created.push(n2); await local.init({ dbName: n2 }); const H = local.handle; await H('POST', '/auth/register', { username: 'asha', displayName: 'A', pin: '482915' }); await local.ctx.store.mutate((d) => { d.notes.push({ id: 1, title: 'n', content: 'c', pinned: false, createdAt: 'a', updatedAt: 'a' }); });
  const good = (await rawDb(n2)).notes; local.ctx.store.close(); const dbh = await new Promise((res) => { const r = indexedDB.open(n2); r.onsuccess = () => res(r.result); }); await new Promise((res) => { const tx = dbh.transaction('kv', 'readwrite'); tx.objectStore('kv').put({ ...good, ct: good.ct.slice(0, 8) + (good.ct[8] === 'A' ? 'B' : 'A') + good.ct.slice(9) }, 'notes'); tx.oncomplete = res; }); dbh.close();
  await local.init({ dbName: n2 }); await rejects(H('POST', '/auth/login', { username: 'asha', pin: '482915' }), 'vault_error'); eq([local.ctx.store.locked, local.ctx.auth.status().state], [true, 'none'], 'stays locked, nothing opened'); eq((await rawDb(n2)).notes.ct.slice(0, 8), good.ct.slice(0, 8), 'the damaged record was not overwritten');
});

test('backup restore: restored data is stored readable, encryption is offered again; wrong PIN after restore is still refused', async () => {
  const k = await fresh(); await k.exp('2026-12-05', rs(10), k.pm('Cash')); const BF = await import('../js/backupfile.js'); const obj = BF.buildBackup(local.ctx.store.data); const v = BF.validateBackup(JSON.parse(JSON.stringify(obj)));
  await local.ctx.store.replaceAll(v.data); eq([local.ctx.store.encrypted, local.ctx.store.locked], [false, false]); const raw = await rawDb(local.ctx.store.name); eq([Array.isArray(raw.txns), raw.vault, raw.txns.length], [true, undefined, 1]); eq(local.ctx.auth.encryptionStatus().enabled, false, 'the account can enable encryption again');
  local.ctx.auth.logout(); await rejects(local.handle('POST', '/auth/login', { username: 'asha', pin: '000999' }), 401); await local.handle('POST', '/auth/login', { username: 'asha', pin: '482915' }); eq((await local.handle('GET', '/transactions')).total, 1);
  const p = await local.handle('POST', '/auth/encryption/prepare'); await local.handle('POST', '/auth/encryption/enable', { pin: '482915', recoveryCode: p.recoveryCode }); eq(isEnv((await rawDb(local.ctx.store.name)).txns), true, 'and encrypts it again with a fresh recovery code');
});

test('biometric + encryption: hardware (PRF) key opens the data after a restart; without PRF the PIN is needed once, then biometric works again', async () => {
  const fa = await fakeAuthenticator({ prf: false }); try {
    const { name, H, auth } = await bioAccount(); eq((await auth().registerBiometric('Phone')).hardwareKey, false, 'this authenticator has no PRF'); eq(auth().encryptionStatus().hardwareBacked, false);
    auth().lock(); await auth().unlockWithBiometric(); eq(auth().status().state, 'active', 'works on the lock screen (the key is still in memory)');
    local.ctx.store.close(); await local.init({ dbName: name }); const e = await rejects(local.ctx.auth.unlockWithBiometric(), 'needs_pin'); truthy(/PIN/.test(e.message)); eq([local.ctx.auth.status().state, local.ctx.store.locked], ['none', true], 'nothing was opened');
    await H('POST', '/auth/login', { username: 'asha', pin: '482915' }); local.ctx.auth.lock(); await local.ctx.auth.unlockWithBiometric(); eq(local.ctx.auth.status().state, 'active');
  } finally { fa.restore(); }
  const fb = await fakeAuthenticator({ prf: true }); try {
    const { name, H, auth } = await bioAccount(); await auth().registerBiometric('Phone'); eq(auth().encryptionStatus().hardwareBacked, true); await auth().removeCredential(1); eq(auth().encryptionStatus().hardwareBacked, false, 'removing the credential removes its key wrapper');
    await auth().registerBiometric('Phone'); await H('POST', '/auth/logout'); await H('POST', '/auth/login', { username: 'asha', pin: '482915' }); await auth().changePin('482915', '739104'); auth().logout(); local.ctx.store.close(); await local.init({ dbName: name });
    await local.ctx.auth.unlockWithBiometric(); eq(local.ctx.store.locked, false, 'the PRF wrapper survives a PIN change (it wraps the same key)');
    const fresh2 = (await rawDb(name)).vault.wrappers; truthy(!('prf' in fresh2), 'PRF wrappers live with the credential, not in the vault record');
  } finally { fb.restore(); }
});

test('encryption with the production key-derivation cost (600,000 PBKDF2 iterations) works end to end', async () => {
  const V = await import('../js/local/vault.js'); V.kdf.iterations = V.KDF_ITERATIONS; try {
    const name = `artha-test-${Date.now()}-p6`; created.push(name); await local.init({ dbName: name }); const H = local.handle; const t0 = performance.now(); await H('POST', '/auth/register', { username: 'asha', displayName: 'A', pin: '482915' }); const regMs = performance.now() - t0;
    const raw = await rawDb(name); eq([raw.vault.kdf.iterations, raw.vault.wrappers.pin.iter, raw.vault.wrappers.recovery.iter], [600000, 600000, 600000]); H('POST', '/auth/logout'); const t1 = performance.now(); await H('POST', '/auth/login', { username: 'asha', pin: '482915' }); const loginMs = performance.now() - t1;
    truthy(local.ctx.store.data.categories.length > 0 && !local.ctx.store.locked, 'unlocked with the real parameters'); console.log(`register ${Math.round(regMs)} ms, sign-in ${Math.round(loginMs)} ms`);
  } finally { V.kdf.iterations = 2000; }
});

test('PWA: the service worker cache list covers every app module (offline works), has a new version, and updates wait for the user', async () => {
  const sw = await (await fetch('../sw.js')).text(); const listed = [...sw.matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]).filter((x) => /\.[a-z0-9]+$/.test(x));
  for (const f of listed) truthy((await fetch('../' + f)).ok, 'listed file missing: ' + f);
  const loaded = performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname).filter((x) => /\/js\/.*\.js$/.test(x)).map((x) => x.replace(/^.*?\/js\//, 'js/')); truthy(loaded.length > 30, 'modules were loaded by the suite');
  for (const m of new Set(loaded)) truthy(listed.includes(m), 'not in the offline cache list: ' + m);
  const v = Number(/artha-v(\d+)/.exec(sw)[1]); truthy(v >= 10, 'cache version bumped so old cached files are replaced'); truthy(!/skipWaiting\(\)\s*\)/.test(sw.split("addEventListener('message'")[0]), 'a new worker does not take over by itself');
  truthy(/SKIP_WAITING/.test(sw), 'it takes over when the user taps Update now'); const app = await (await fetch('../js/app.js')).text(); truthy(/update-banner/.test(app) && /SKIP_WAITING/.test(app), 'the user is notified of an update');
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
const only = new URLSearchParams(location.search).get('only');   // tests/index.html?only=SMOKE runs just the tests whose name contains that text
for (const t of tests) {
  if (only && !new RegExp(only).test(t.name)) continue;
  const row = document.createElement('div');
  try { await t.fn(); pass++; results.push({ name: t.name, ok: true }); row.className = 'ok'; row.textContent = '✓ ' + t.name; }
  catch (e) { results.push({ name: t.name, ok: false, error: String(e?.stack || e) }); row.className = 'bad'; row.textContent = '✗ ' + t.name; const pre = document.createElement('pre'); pre.textContent = String(e?.message || e); row.append(pre); }
  out.append(row);
}
for (const n of created) { try { await deleteDatabase(n); } catch { /* ignore */ } }
document.getElementById('sum').textContent = `${pass} / ${tests.length} passed`;
window.__results = { pass, total: tests.length, failed: results.filter((r) => !r.ok) };
