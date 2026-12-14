import { get } from './api.js';
import { monthOf } from './util.js';

export const state = { meta: null, today: null, month: null, user: null };
const listeners = new Set();
export const onMetaChange = (f) => { listeners.add(f); return () => listeners.delete(f); };

/** Runs fn after every meta reload for as long as `el` is on screen (and stops by itself once it has been removed): lets mounted dropdowns pick up new cards / accounts in place. */
export function onMetaWhileMounted(el, fn) {
  let seen = false; const off = onMetaChange(() => { if (el.isConnected) { seen = true; fn(); } else if (seen) off(); });
  return off;
}

export async function loadMeta() {
  state.meta = await get('/bootstrap');
  state.today = state.meta.today; state.user = state.meta.user;
  state.month ||= monthOf(state.today);
  applyTheme(state.meta.settings.theme);
  listeners.forEach((f) => f());
  return state.meta;
}

export function applyTheme(theme) {
  const dark = theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0b1020' : '#4f46e5');
}

export const cats = (activeOnly = true, keep) => state.meta.categories.filter((c) => (!activeOnly || c.active || c.id === keep));
export const subsOf = (catId, activeOnly = true, keep) => state.meta.subCategories.filter((s) => s.categoryId === Number(catId) && (!activeOnly || s.active || s.id === keep));
export const pms = ({ cards = true, activeOnly = true, keep } = {}) =>
  state.meta.paymentMethods.filter((p) => (cards || p.type !== 'credit_card') && (!activeOnly || p.active || p.id === keep));
export const pmName = (id) => state.meta.paymentMethods.find((p) => p.id === id)?.name || '';
export const catName = (id) => state.meta.categories.find((c) => c.id === id)?.name || '';
export const PM_TYPES = { cash: 'Cash', upi: 'UPI', tap_pay: 'Tap & Pay', bank: 'Bank Account', debit_card: 'Debit Card', credit_card: 'Credit Card', other: 'Other' };
export const CHANNELS = ['upi', 'tap_pay'], FUNDING = ['bank', 'debit_card', 'credit_card'];
export const pmType = (id) => state.meta.paymentMethods.find((p) => p.id === Number(id))?.type;
export const isChannel = (id) => CHANNELS.includes(pmType(id));
/** Active bank / cash accounts (the only things a transfer, income, refund or card-bill payment may use). */
export const accountsOf = (types = ['bank', 'cash'], keep) => state.meta.paymentMethods.filter((p) => types.includes(p.type) && (p.active || p.id === keep));
/** What may fund a UPI / Tap & Pay payment: active bank accounts, debit cards and credit cards (never another channel or cash). */
export const fundingChoices = (keep) => state.meta.paymentMethods.filter((p) => FUNDING.includes(p.type) && (p.active || p.id === keep));
export const typeLabel = (p) => `${p.name} · ${PM_TYPES[p.type]}`;
