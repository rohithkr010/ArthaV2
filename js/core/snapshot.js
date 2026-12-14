// An immutable view of the user's data; every calculation runs on this. Records use camelCase field names (same as the API).
export const PM = { cash: 'cash', upi: 'upi', tapPay: 'tap_pay', bank: 'bank', debit: 'debit_card', credit: 'credit_card', other: 'other' };
export const PM_ALL = ['cash', 'upi', 'tap_pay', 'bank', 'debit_card', 'credit_card', 'other'];
/** Payment CHANNELS (UPI apps, Tap & Pay) only initiate a payment: they hold no balance and no liability. The money always comes from a FUNDING SOURCE. */
export const CHANNEL_TYPES = ['upi', 'tap_pay'];
/** What may fund a channel payment: a bank account, a debit card or a credit card. */
export const FUNDING_TYPES = ['bank', 'debit_card', 'credit_card'];
export const TX = { income: 'income', expense: 'expense', refund: 'refund', transfer: 'transfer' };
export const ST = { unbilled: 'unbilled', upcoming: 'upcoming', due: 'due', paid: 'paid', overdue: 'overdue' };
export const NO_OPENING = { legacyPaise: 0, effectiveMonth: '0001-01' };

export class Snapshot {
  constructor(d) {
    this.categories = d.categories || []; this.subCategories = d.subCategories || []; this.paymentMethods = d.paymentMethods || [];
    this.cards = d.cards || []; this.txns = d.txns || []; this.statementRows = d.statementRows || []; this.payments = d.payments || [];
    this.budgets = d.budgets || []; this.opening = d.opening || NO_OPENING; this.recurring = d.recurring || [];
    // The opening balance has ONE source of truth: what each bank / cash account started with, plus genuine legacy funds that were never allocated to an account.
    // (The old single 'overall opening balance' is no longer stored or edited; it is always this sum.)
    this.legacyOpeningPaise = this.opening.legacyPaise || 0;
    this.accountOpeningPaise = this.paymentMethods.reduce((a, p) => a + ((p.type === PM.bank || p.type === PM.cash) ? (p.openingPaise || 0) : 0), 0);
    this.openingTotalPaise = this.accountOpeningPaise + this.legacyOpeningPaise;
    this.settings = { dueSoonDays: d.settings?.dueSoonDays ?? 7, warnPercent: d.settings?.warnPercent ?? 80 };
    const by = (a) => new Map(a.map((x) => [x.id, x]));
    this.txById = by(this.txns); this.pmById = by(this.paymentMethods); this.catById = by(this.categories);
    this.subById = by(this.subCategories); this.cardById = by(this.cards);
  }
  isCardMethod(id) { const p = id != null ? this.pmById.get(id) : null; return !!p && p.type === PM.credit; }
  cardIdOfMethod(id) { const p = id != null ? this.pmById.get(id) : null; return p && p.type === PM.credit ? p.cardId : null; }
  pmName(id) { return (id != null && this.pmById.get(id)?.name) || ''; }
  catName(id) { return (id != null && this.catById.get(id)?.name) || ''; }
  subName(id) { return (id != null && this.subById.get(id)?.name) || ''; }
  openingFrom() { return this.opening.effectiveMonth + '-01'; }

  isChannelType(type) { return CHANNEL_TYPES.includes(type); }
  /**
   * The payment method that ACTUALLY pays for a transaction. A direct method (cash, bank, debit card, credit card, other) funds itself;
   * a channel (UPI / Tap & Pay) is funded by the funding source stored on the transaction. null = a channel payment whose funding source
   * is not known yet (historical data): it still counts as money leaving the overall cash balance, and is flagged for reconciliation.
   */
  fundingOf(t) {
    const pm = t.paymentMethodId != null ? this.pmById.get(t.paymentMethodId) : null;
    if (!pm) return null;
    return this.isChannelType(pm.type) ? (t.fundingSourceId ?? null) : pm.id;
  }
  isUnresolvedChannel(t) { const pm = t.paymentMethodId != null ? this.pmById.get(t.paymentMethodId) : null; return !!pm && this.isChannelType(pm.type) && t.fundingSourceId == null; }
  /** The credit card (if any) that carries the liability of this transaction. */
  cardIdOfTxn(t) { return this.cardIdOfMethod(this.fundingOf(t)); }
  isCardTxn(t) { return this.cardIdOfTxn(t) != null; }
  /** The bank / cash account whose balance a method affects: bank and cash are themselves; a debit card hits its linked bank account. */
  accountOfPm(id) {
    const p = id != null ? this.pmById.get(id) : null;
    if (!p) return null;
    if (p.type === PM.bank || p.type === PM.cash) return p.id;
    if (p.type === PM.debit && p.linkedAccountId != null && this.pmById.get(p.linkedAccountId)?.type === PM.bank) return p.linkedAccountId;
    return null;
  }
  accountOfTxn(t) { return this.accountOfPm(this.fundingOf(t)); }
}
