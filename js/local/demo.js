// Demo data lives in its OWN database ("artha-demo"), never mixed with real data. Every record goes through the same validated
// operations the UI uses.  Sign in with username "demo", PIN 246810.
import * as D from '../core/dates.js';
import { TX, PM } from '../core/snapshot.js';
import { buildStatements } from '../core/billing.js';
import * as F from './finance.js';

export const DEMO_USER = 'demo', DEMO_PIN = '246810';
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export async function seedDemo(ctx) {
  await ctx.auth.createDirect(DEMO_USER, 'Demo User', DEMO_PIN);
  const today = ctx.clock.today(), store = ctx.store;
  await store.mutate((d) => {
    F.seedDefaults(store, d);
    let s = F.snap(d);
    const cat = (n) => s.categories.find((c) => c.name === n).id;
    const sub = (c, n) => s.subCategories.find((x) => x.categoryId === cat(c) && x.name === n).id;
    const pm = (n) => s.paymentMethods.find((p) => p.name === n).id;
    const thisMonth = D.firstOfMonth(today), start = D.addMonths(thisMonth, -3);
    F.setOpeningMonth(d, D.monthKey(start)); d.opening.legacyPaise = 3_000_00;   // demo: 3,000 of old opening funds were never allocated to an account (shows the Unassigned flow)

    // three cards with different billing cycles (spec examples 1 and 2 plus a third)
    const hdfc = F.saveCard(store, d, null, { name: 'HDFC Millennia Credit Card', bank: 'HDFC Bank', last4: '4821', statementDay: 2, dueDay: 20, dueMonthOffset: 0, limitPaise: 150_000_00 }, today);
    const axis = F.saveCard(store, d, null, { name: 'Axis Bank Credit Card', bank: 'Axis Bank', last4: '7305', statementDay: 22, dueDay: 5, dueMonthOffset: 1, limitPaise: 100_000_00 }, today);
    const sbi = F.saveCard(store, d, null, { name: 'SBI Credit Card', bank: 'SBI Card', last4: '1190', statementDay: 28, dueDay: 16, dueMonthOffset: 1, limitPaise: 80_000_00 }, today);
    s = F.snap(d);
    const cardPm = (id) => s.paymentMethods.find((p) => p.cardId === id).id;
    const [pHdfc, pAxis, pSbi] = [cardPm(hdfc), cardPm(axis), cardPm(sbi)];
    const [cash, upi, bank] = [pm('Cash'), pm('Google Pay'), pm('Personal Bank Account')];
    // a second bank account, a debit card linked to it, a Tap & Pay channel, and independent per-account opening balances
    const savings = F.savePaymentMethod(store, d, null, { name: 'Savings Account', type: 'bank', bank: 'SBI', openingPaise: 5_000_00 });
    const debit = F.savePaymentMethod(store, d, null, { name: 'HDFC Debit Card', type: 'debit_card', bank: 'HDFC Bank', linkedAccountId: bank });
    const tap = F.savePaymentMethod(store, d, null, { name: 'Google Wallet Tap & Pay', type: 'tap_pay' });
    F.setAccountOpening(d, bank, 15_000_00); F.setAccountOpening(d, cash, 2_000_00);
    let n = 0;
    const add = (date, type, paise, description, o = {}) => {
      if (date > today) return 0; // never create future-dated demo records
      // UPI / Tap & Pay payments are funded by a bank account unless a card is given
      const funding = o.funding ?? (o.pm === upi || o.pm === tap ? bank : null);
      return F.saveTxn(store, d, null, { type, date, amountPaise: paise, description, categoryId: o.cat ?? null, subCategoryId: o.sub ?? null, paymentMethodId: o.pm ?? null, fundingSourceId: funding, toPaymentMethodId: o.to ?? null,
        source: o.source ?? null, notes: o.notes ?? null, linkedTxnId: o.link ?? null, billDueDate: o.billDue ?? null, clientRequestId: 'demo-' + (++n) }, { skipBalanceCheck: true }).id;   // sample history, not live entry: it is not held to the balance rule
    };
    const exp = (date, paise, desc, c, sb, pmid, notes) => add(date, TX.expense, paise, desc, { cat: cat(c), sub: sub(c, sb), pm: pmid, notes });
    const rnd = rng(2026); const R = (lo, hi) => (lo + Math.floor(rnd() * (hi - lo + 1))) * 100;
    const refundTargets = [];
    for (let m = 0; m <= 3; m++) {
      const ms = D.addMonths(start, m), { y, m: mo } = D.parse(ms), day = (x) => D.clamp(y, mo, x);
      add(day(1), TX.income, 85_000_00, 'Monthly salary', { pm: bank, source: 'Salary' });
      add(day(12), TX.income, m % 2 === 0 ? 12_500_00 : 8_000_00, 'Freelance project', { pm: bank, source: 'Freelance' });
      if (m % 2 === 1) add(day(18), TX.income, 1_240_00, 'Savings interest', { pm: bank, source: 'Interest' });
      add(day(3), TX.transfer, 5_000_00, 'Move to savings', { pm: bank, to: savings });

      exp(day(2), 14_000_00, 'House rent', 'Others', 'Miscellaneous', bank, 'Paid via bank transfer');
      exp(day(5), R(900, 1800), 'Electricity bill', 'Utilities', 'Electricity', upi);
      exp(day(6), 799_00, 'Broadband', 'Utilities', 'Internet', upi);
      exp(day(8), 299_00, 'Mobile recharge', 'Utilities', 'Mobile Recharge', upi);
      exp(day(4), R(1800, 3200), 'Weekly vegetables', 'Groceries', 'Vegetables', cash);
      exp(day(11), R(1200, 2400), 'Fruits and juice', 'Groceries', 'Fruits', upi);
      exp(day(19), R(2500, 4800), 'Supermarket run', 'Groceries', 'Supermarket', upi);
      for (let i = 0; i < 6; i++) exp(day(3 + i * 4), R(30, 120), 'Metro ride', 'Transport', 'Metro', cash);
      exp(day(9), R(150, 450), 'Auto to office', 'Transport', 'Auto', cash);
      exp(day(14), R(1500, 2200), 'Petrol', 'Transport', 'Fuel', upi);
      exp(day(10), R(250, 600), 'Chai and snacks', 'Food', 'Snacks', cash);
      const swiggyDirect = exp(day(13), R(380, 700), 'Swiggy dinner', 'Food', 'Swiggy', upi);
      exp(day(21), R(200, 500), 'Pharmacy', 'Healthcare', 'Medicines', upi);
      if (m === 3) refundTargets.push([swiggyDirect, day(15), 150_00, false]);

      exp(day(3), R(350, 900), 'Swiggy order', 'Food', 'Swiggy', pHdfc);
      exp(day(7), R(300, 800), 'Zomato order', 'Food', 'Zomato', pAxis);
      exp(day(16), R(1200, 2600), 'Dinner out', 'Food', 'Restaurants', pHdfc);
      exp(day(24), R(350, 750), 'Swiggy order', 'Food', 'Swiggy', pSbi);
      const amazon = exp(day(9), R(1500, 5500), 'Amazon purchase', 'Shopping', 'Amazon', pAxis);
      exp(day(17), R(1800, 4500), 'Clothing', 'Shopping', 'Clothing', pHdfc);
      exp(day(26), R(3000, 9000), 'Gadget accessories', 'Shopping', 'Electronics', pSbi);
      exp(day(20), 649_00, 'OTT subscription', 'Entertainment', 'OTT', pHdfc);
      exp(day(22), R(500, 1100), 'Movie night', 'Entertainment', 'Movies', pAxis);
      exp(day(15), R(2000, 4000), 'Health insurance premium', 'Financial', 'Insurance', pSbi);
      exp(day(25), R(800, 1600), 'Taxi rides', 'Transport', 'Taxi', pHdfc);
      if (m === 2) refundTargets.push([amazon, day(14), 1_200_00, true]); // partial card refund
      if (m === 3) refundTargets.push([amazon, day(12), 900_00, true]);
    }
    // examples of the new payment model: UPI paid from a credit card, Tap & Pay from a debit card, and one historical UPI payment that still needs a funding source
    exp(D.addDays(today, -6), 1_500_00, 'Swiggy via Google Pay (credit card)', 'Food', 'Swiggy', upi); d.txns[d.txns.length - 1].fundingSourceId = pHdfc;
    exp(D.addDays(today, -4), 640_00, 'Cafe tap & pay (debit card)', 'Food', 'Restaurants', tap); d.txns[d.txns.length - 1].fundingSourceId = debit;
    exp(D.addDays(today, -3), 420_00, 'Old UPI payment (funding source unknown)', 'Others', 'Miscellaneous', upi); d.txns[d.txns.length - 1].fundingSourceId = null;
    // recurring bills with an optional next due date (these drive the dashboard reminders)
    add(D.addDays(today, -27), TX.expense, 12_500_00, 'Home loan EMI', { cat: cat('Financial'), sub: sub('Financial', 'EMI'), pm: bank, billDue: D.addDays(today, 3) });
    add(D.addDays(today, -35), TX.expense, 5_000_00, 'Mutual fund SIP', { cat: cat('Financial'), sub: sub('Financial', 'Investments'), pm: bank, billDue: D.addDays(today, -2) });
    s = F.snap(d);
    for (const [id, date, paise, isCard] of refundTargets) {
      const o = s.txById.get(id); if (!o || date > today || date < o.date) continue;
      add(date, TX.refund, Math.min(paise, Math.floor(o.amountPaise / 2)), 'Refund', { link: id, pm: isCard ? null : bank });
    }
    for (const month of [thisMonth, D.addMonths(thisMonth, -1)]) {
      const key = D.monthKey(month);
      F.saveBudget(store, d, { month: key, scope: 'overall', amountPaise: 70_000_00 });
      for (const [c, amt] of [['Food', 8_000_00], ['Shopping', 12_000_00], ['Transport', 6_000_00], ['Groceries', 9_000_00]]) F.saveBudget(store, d, { month: key, scope: 'category', categoryId: cat(c), amountPaise: amt });
      F.saveBudget(store, d, { month: key, scope: 'subcategory', subCategoryId: sub('Food', 'Swiggy'), amountPaise: 2_000_00 });
    }
    // pay every billed statement that fell due before today, except SBI's most recent one (left overdue/unpaid on purpose)
    F.syncStatements(store, d, today);
    const views = buildStatements(F.snap(d), today, today).filter((v) => v.billed && v.amountPaise > 0).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
    const skip = views.filter((v) => v.cardId === sbi && v.dueDate < today).sort((a, b) => (a.dueDate < b.dueDate ? 1 : -1))[0];
    for (const v of views.filter((x) => x.dueDate < D.addDays(today, -2) && x !== skip)) {
      let payDate = v.dueDate <= today ? D.addDays(v.dueDate, -1) : today;
      if (payDate < v.statementDate) payDate = v.statementDate;
      if (payDate > today) continue;
      F.payStatement(store, d, v.key, { date: payDate, fromPaymentMethodId: bank, notes: 'Paid in full', clientRequestId: 'demo-pay-' + v.key }, today, { skipBalanceCheck: true });
    }
    F.saveTodo(store, d, null, { date: today, title: "Review this month's budget", description: 'Check Food and Shopping progress', priority: 1 });
    F.saveTodo(store, d, null, { date: today, title: 'Pay electricity bill', priority: 2 });
    F.saveTodo(store, d, null, { date: today, title: 'Call the bank about the SBI statement', description: 'Verify the actual statement amount', priority: 2 });
    F.saveTodo(store, d, null, { date: D.addDays(today, 1), title: 'Buy vegetables', priority: 3 });
    const done = F.saveTodo(store, d, null, { date: D.addDays(today, -1), title: 'Submit reimbursement claim', priority: 2 });
    F.saveTodo(store, d, done, { done: true });
  });
}
