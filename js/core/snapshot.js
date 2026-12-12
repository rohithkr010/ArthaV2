// An immutable view of the user's data; every calculation runs on this. Records use camelCase field names (same as the API).
export const PM = { cash: 'cash', upi: 'upi', bank: 'bank', debit: 'debit_card', credit: 'credit_card', other: 'other' };
export const PM_ALL = ['cash', 'upi', 'bank', 'debit_card', 'credit_card', 'other'];
export const TX = { income: 'income', expense: 'expense', refund: 'refund', transfer: 'transfer' };
export const ST = { unbilled: 'unbilled', upcoming: 'upcoming', due: 'due', paid: 'paid', overdue: 'overdue' };
export const NO_OPENING = { amountPaise: 0, effectiveMonth: '0001-01' };

export class Snapshot {
  constructor(d) {
    this.categories = d.categories || []; this.subCategories = d.subCategories || []; this.paymentMethods = d.paymentMethods || [];
    this.cards = d.cards || []; this.txns = d.txns || []; this.statementRows = d.statementRows || []; this.payments = d.payments || [];
    this.budgets = d.budgets || []; this.opening = d.opening || NO_OPENING;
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
}
