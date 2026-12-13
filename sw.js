// Artha service worker: the whole app is cached so it works offline once opened. All data lives on the device (IndexedDB),
// so there is nothing sensitive in this cache. Bump VERSION when files change; old caches are removed on activate.
const VERSION = 'artha-v10';
const SHELL = ['./', './index.html', './css/app.css', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png', './icons/icon.svg',
  './js/app.js', './js/util.js', './js/api.js', './js/ui.js', './js/charts.js', './js/state.js', './js/forms.js', './js/webauthn.js', './js/backup.js', './js/backupfile.js',
  './js/views/auth.js', './js/views/dashboard.js', './js/views/transactions.js', './js/views/cards.js', './js/views/budgets.js', './js/views/reports.js', './js/views/todos.js', './js/views/master.js', './js/views/settings.js',
  './js/core/accounts.js', './js/core/recurring.js', './js/core/dates.js', './js/core/money.js', './js/core/util.js', './js/core/snapshot.js', './js/core/billing.js', './js/core/ledger.js', './js/core/reports.js', './js/core/errors.js',
  './js/local/vault.js', './js/local/app.js', './js/local/store.js', './js/local/auth.js', './js/local/finance.js', './js/local/demo.js',
  './js/import/readers.js', './js/import/importer.js', './js/views/accounts.js', './js/views/notes.js', './js/views/recurring.js', './js/views/import.js', './js/views/audit.js', './js/views/encryption.js', './js/export/xlsxwriter.js', './js/export/xlsx.js', './js/export/pdf.js'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })))))); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // network first (so updates arrive as soon as you are online), falling back to the cache when offline
  e.respondWith(fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); } return res; })
    .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error()))));
});

self.addEventListener('message', (e) => { if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting(); });
