import { h, clear, ymd } from './util.js';
import { get, post, onSession } from './api.js';
import { state, loadMeta, applyTheme } from './state.js';
import { toast, spinner, fail, sheet } from './ui.js';
import { renderSetup, renderLogin, renderLock } from './views/auth.js';
import { init } from './local/app.js';
import { dailyAutoBackup } from './backup.js';
import { maybePromptEncryption } from './views/encryption.js';
import { openTxnForm, openRefundForm, pickStatementToPay } from './forms.js';
import { cardForm } from './views/master.js';
import { openAccountForm } from './views/accountpanel.js';
import { createBell } from './views/notifications.js';
import { initNav, lockNav, unlockNav, clearLock, isLocked, markRouted } from './nav.js';
initNav();

const NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: '🏠' }, { id: 'transactions', label: 'Transactions', icon: '🧾' }, { id: 'cards', label: 'Credit Cards', icon: '💳' },
  { id: 'accounts', label: 'Accounts', icon: '🏦' }, { id: 'budgets', label: 'Budgets', icon: '🎯' }, { id: 'reports', label: 'Reports', icon: '📊' }, { id: 'todos', label: 'To-Do List', icon: '✅' },
  { id: 'notes', label: 'Notes', icon: '📝' }, { id: 'recurring', label: 'Recurring', icon: '🔁' }, { id: 'import', label: 'Import', icon: '📥' }, { id: 'planner', label: 'Planner', icon: '🧮' },
  { id: 'master', label: 'Master Settings', icon: '🗂️' }, { id: 'settings', label: 'App Settings', icon: '⚙️' },
];
const MORE = ['accounts', 'notes', 'recurring', 'planner', 'import', 'reports', 'todos', 'master', 'settings'];   // everything that is not in the bottom bar
const VIEWS = {
  dashboard: () => import('./views/dashboard.js'), transactions: () => import('./views/transactions.js'), cards: () => import('./views/cards.js'), budgets: () => import('./views/budgets.js'),
  reports: () => import('./views/reports.js'), accounts: () => import('./views/accounts.js'), notes: () => import('./views/notes.js'), recurring: () => import('./views/recurring.js'), import: () => import('./views/import.js'), planner: () => import('./views/planner.js'), todos: () => import('./views/todos.js'), master: () => import('./views/master.js'), settings: () => import('./views/settings.js'),
};
const root = document.getElementById('app');
let status = null, shellMounted = false, lockTimer = null, lastTouch = Date.now(), lastPing = 0, hiddenAt = null, cleanup = null, renderToken = 0;

// ---------- session orchestration ----------
onSession({ locked: () => showLock(), auth: () => boot() });

async function boot() {
  shellMounted = false; cleanup?.(); cleanup = null;
  try { status = await get('/auth/status'); } catch (e) { root.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'box' }, h('h1', null, 'Cannot reach Artha'), h('p', { class: 'muted' }, e.message), h('button', { class: 'btn primary', onclick: boot }, 'Retry')))); return; }
  if (status.setupRequired) return renderSetup(root, boot);
  if (status.state === 'none') return renderLogin(root, status, boot);
  if (status.state === 'locked') return showLock();
  try { await loadMeta(); } catch (e) { if (!e.handled) fail(e); return; }
  mountShell(); startActivityWatch(); dailyAutoBackup().catch(() => {}); maybePromptEncryption();
}

function showLock() {
  stopActivityWatch(); lockNav();                                  // close every dialog and freeze navigation on the page being left
  document.getElementById('view')?.replaceChildren();            // protected content is removed from the page while locked
  get('/auth/status').then((s) => {
    status = s;
    if (s.state === 'none') return boot();
    const cover = h('div', { class: 'lockcover' });
    document.querySelectorAll('.lockcover,.overlay').forEach((n) => n.remove());
    document.body.append(cover);
    renderLock(cover, s, { onUnlocked: async () => { cover.remove(); await unlockNav(); await loadMeta().catch(() => {}); startActivityWatch(); dailyAutoBackup().catch(() => {}); if (shellMounted) route(); else boot(); }, onLogout: async () => { await post('/auth/logout'); clearLock(); cover.remove(); boot(); } });
  }).catch(() => {});
}
export async function lockNow() { try { await post('/auth/lock'); } catch { } showLock(); }

function startActivityWatch() {
  stopActivityWatch(); lastTouch = Date.now();
  const timeout = () => (state.meta?.settings?.lockTimeoutSeconds ?? 300) * 1000;
  lockTimer = setInterval(async () => {
    if (Date.now() - lastTouch > timeout()) return lockNow();
    if (Date.now() - lastTouch < 25000 && Date.now() - lastPing > 20000 && !document.hidden) { lastPing = Date.now(); post('/auth/ping').catch(() => {}); }
  }, 5000);
}
function stopActivityWatch() { clearInterval(lockTimer); lockTimer = null; }
for (const ev of ['pointerdown', 'keydown', 'touchstart', 'scroll']) addEventListener(ev, () => { lastTouch = Date.now(); }, { passive: true, capture: true });
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (!shellMounted) return;
  const away = Date.now() - (hiddenAt || Date.now());
  try { const s = await get('/auth/status'); if (s.state !== 'active' || away > (state.meta?.settings?.lockTimeoutSeconds ?? 300) * 1000) return lockNow(); lastTouch = Date.now(); } catch { }
});

// ---------- shell ----------
let bell = null;
function mountShell() {
  shellMounted = true;
  const side = h('nav', { class: 'side', 'aria-label': 'Main' }, h('a', { class: 'brand', href: '#/dashboard', 'aria-label': 'Artha \u2013 go to the dashboard' }, h('span', { class: 'logo', style: { width: '36px', height: '36px', fontSize: '20px', borderRadius: '11px', background: 'linear-gradient(135deg,#4f46e5,#7c3aed)', color: '#fff', display: 'grid', placeItems: 'center' } }, '₹'), 'Artha'),
    ...NAV.map((n) => h('a', { href: '#/' + n.id, dataset: { nav: n.id } }, h('span', null, n.icon), n.label)),
    h('div', { class: 'foot stack sm' }, h('div', { class: 'small muted', style: { padding: '0 12px' } }, state.user?.displayName), h('button', { class: 'btn', onclick: lockNow }, '🔒 Lock now')));
  const bottom = h('nav', { class: 'bottomnav', 'aria-label': 'Primary' },
    ...['dashboard', 'transactions', 'cards', 'budgets'].map((id) => { const n = NAV.find((x) => x.id === id); return h('a', { href: '#/' + id, dataset: { nav: id } }, h('span', { class: 'ico' }, n.icon), n.label.replace('Credit ', '')); }),
    h('button', { onclick: openMore, dataset: { nav: 'more' } }, h('span', { class: 'ico' }, '☰'), 'More'));
  const main = h('main', { class: 'main', id: 'view', tabindex: -1 });
  bell = createBell({ onChanged: () => route() });
  const top = h('header', { class: 'topbar' }, h('a', { class: 'topbrand', href: '#/dashboard', 'aria-label': 'Artha \u2013 go to the dashboard' }, h('span', { class: 'lg' }, '\u20B9'), 'Artha'), h('span', { class: 'title', id: 'ttl' }, ''), status?.demo ? h('a', { class: 'chip due', href: location.pathname, title: 'Leave the demo', style: { textDecoration: 'none' } }, 'DEMO DATA · exit') : null,
    bell.button, h('button', { class: 'btn ghost sm', 'aria-label': 'Lock app', onclick: lockNow }, '🔒'));
  const fab = h('button', { class: 'fab', type: 'button', 'aria-label': 'Add income or expense' }, '+');   // its icon, label and action are set per page by applyFab()
  root.replaceChildren(h('div', { class: 'shell' }, side, h('div', null, top, main)), bottom, fab);
  addEventListener('hashchange', route); route();
}

function openMore() {
  sheet('More', (close) => h('div', { class: 'list' }, NAV.filter((n) => MORE.includes(n.id)).map((n) =>
    h('a', { class: 'item', href: '#/' + n.id, style: { textDecoration: 'none', color: 'inherit' }, onclick: close }, h('span', { class: 'avatar' }, n.icon), h('span', { class: 'grow t' }, n.label)))));
}

// The floating button follows the page: it always does the one thing that makes sense there.
const FAB = {
  txn: { icon: '+', label: 'Add income or expense', run: () => openTxnForm({ onSaved: () => route() }) },
  cards: { icon: '\uD83D\uDCB3', badge: '+', label: 'Add credit card', run: () => cardForm(null, async () => { await loadMeta(); route(); }) },
  accounts: { icon: '\uD83C\uDFE6', badge: '+', label: 'Add account', run: () => openAccountForm({ onSaved: () => route() }) },
};
const FAB_HIDDEN = ['master', 'settings', 'todos', 'notes', 'recurring', 'import', 'planner'];
function applyFab(pageId) {
  const fab = document.querySelector('.fab'), kind = FAB[pageId] ? pageId : 'txn', c = FAB[kind];
  fab.replaceChildren(h('span', { class: 'fab-ico', 'aria-hidden': 'true' }, c.icon), c.badge ? h('span', { class: 'fab-badge', 'aria-hidden': 'true' }, c.badge) : null);
  fab.setAttribute('aria-label', c.label); fab.title = c.label; fab.dataset.action = kind; fab.onclick = c.run;
  fab.classList.toggle('hidden', FAB_HIDDEN.includes(pageId));
}

async function route() {
  if (!shellMounted || isLocked()) return;
  markRouted();
  const id = (location.hash.replace(/^#\/?/, '').split(/[/?]/)[0]) || 'dashboard';
  const def = NAV.find((n) => n.id === id) || NAV[0];
  if (def.id !== id) location.hash = '#/dashboard';
  document.getElementById('ttl').textContent = def.label;
  document.title = `${def.label} · Artha`;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === def.id || (a.dataset.nav === 'more' && MORE.includes(def.id))));
  applyFab(def.id); bell?.refresh();
  const view = document.getElementById('view'); const token = ++renderToken;
  cleanup?.(); cleanup = null; view.replaceChildren(spinner());
  try {
    const mod = await VIEWS[def.id]();
    if (token !== renderToken) return;
    const host = h('div', { class: 'stack lg' }); view.replaceChildren(host);
    cleanup = (await mod.render(host, { reload: route, navigate: (p) => { location.hash = p; } })) || null;
  } catch (e) { if (window.arthaLoadFailed?.(e)) return; if (token === renderToken && !e.handled) view.replaceChildren(h('div', { class: 'empty' }, h('span', { class: 'ico' }, '⚠️'), h('div', null, e.message), h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: route }, 'Try again'))); }
}

// ---------- PWA ----------
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  // a new version waits in the background; the user is told and chooses when to switch (a form being typed is never reloaded under them)
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
  const offerUpdate = (worker) => {
    if (document.getElementById('update-banner')) return;
    const bar = h('div', { id: 'update-banner', class: 'update-banner', role: 'status' }, h('span', null, 'A new version of Artha is ready.'),
      h('button', { class: 'btn sm primary', onclick: () => worker.postMessage({ type: 'SKIP_WAITING' }) }, 'Update now'), h('button', { class: 'btn sm ghost', 'aria-label': 'Later', onclick: () => bar.remove() }, '\u2715'));
    document.body.append(bar);
  };
  addEventListener('load', () => navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => { const w = reg.installing; w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(w); }); });
    return reg.update();
  }).catch(() => {}));
}
let deferredInstall = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; window.arthaInstall = async () => { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; window.arthaInstall = null; }; dispatchEvent(new Event('artha-install')); });
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => state.meta && applyTheme(state.meta.settings.theme));

init({ demo: new URLSearchParams(location.search).has('demo') }).then(boot).then(() => { window.__arthaBooted = true; }).catch((e) => window.arthaLoadFailed?.(e) || root.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'box' }, h('h1', null, 'Cannot start Artha'), h('p', { class: 'muted' }, e.message || String(e)), h('button', { class: 'btn primary', onclick: () => location.reload() }, 'Retry')))));
