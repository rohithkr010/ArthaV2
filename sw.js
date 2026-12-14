// Artha service worker. The whole app is stored as ONE versioned snapshot, so the files a page runs are always from the same release (a page can never mix a new view with an old util.js).
// Install is all-or-nothing: if any file cannot be fetched fresh, the old version keeps running. A new version waits until the user taps 'Update now'.
// All data lives on the device (IndexedDB), never in this cache, and this worker never touches it. Bump VERSION whenever any file changes; every .js file must be listed in SHELL (CI checks this).
// The cache name includes the scope so several apps on one github.io address (e.g. /Artha/ and /ArthaV2/) never delete each other's caches.
const VERSION = 'artha-v17';
const SHELL = ['./', './index.html', './css/app.css', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png', './icons/icon.svg',
  './js/boot.js', './js/app.js', './js/util.js', './js/api.js', './js/ui.js', './js/charts.js', './js/state.js', './js/forms.js', './js/webauthn.js', './js/backup.js', './js/backupfile.js',
  './js/views/auth.js', './js/views/dashboard.js', './js/views/transactions.js', './js/views/cards.js', './js/views/budgets.js', './js/views/reports.js', './js/views/todos.js', './js/views/master.js', './js/views/settings.js',
  './js/core/accounts.js', './js/core/dashdetail.js', './js/core/recurring.js', './js/core/dates.js', './js/core/money.js', './js/core/util.js', './js/core/snapshot.js', './js/core/billing.js', './js/core/ledger.js', './js/core/reports.js', './js/core/errors.js',
  './js/local/vault.js', './js/local/app.js', './js/local/store.js', './js/local/auth.js', './js/local/finance.js', './js/local/demo.js',
  './js/import/readers.js', './js/import/importer.js', './js/views/accounts.js', './js/views/accountpanel.js', './js/views/summarydetails.js', './js/views/notifications.js', './js/nav.js', './js/notify.js', './js/views/planner.js', './js/core/planner.js', './js/import/schema.js', './js/core/budgetsplit.js', './js/views/budgetsplit.js', './js/views/notes.js', './js/views/recurring.js', './js/views/import.js', './js/views/audit.js', './js/views/encryption.js', './js/export/xlsxwriter.js', './js/export/xlsx.js', './js/export/pdf.js'];

const SCOPE = new URL(self.registration.scope).pathname, CACHE = `${VERSION}@${SCOPE}`;

self.addEventListener('install', (e) => {
  // cache:'reload' bypasses the browser's HTTP cache (GitHub Pages lets browsers reuse files for 10 minutes), so the snapshot is complete and fresh.
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    try { await Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })))); }
    catch (err) { await caches.delete(CACHE); throw err; }   // never leave a half-filled snapshot behind
  })());
});
self.addEventListener('activate', (e) => {
  // remove only OLD Artha snapshots of this scope (and the old unscoped names); caches of other apps on the same address are left alone
  e.waitUntil((async () => {
    for (const k of await caches.keys()) { const mine = k === CACHE ? false : (k.endsWith('@' + SCOPE) && k.startsWith('artha-v')) || /^artha-v\d+$/.test(k); if (mine) await caches.delete(k); }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(SCOPE)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;                                        // snapshot first: every module comes from the same release
    if (req.mode === 'navigate') { const index = await cache.match('./index.html'); if (index) return index; }
    try { return await fetch(req); } catch { return Response.error(); }
  })());
});
self.addEventListener('message', (e) => { if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting(); });