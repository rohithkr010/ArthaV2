// Loaded as a plain (non-module) script BEFORE the app, so it still runs when the module graph itself is broken.
// If the app cannot start or a screen cannot be loaded because files of different releases got mixed (for example
// "The requested module '../util.js' does not provide an export named ..."), it repairs the app files automatically once,
// and otherwise offers a Repair button. Repair touches ONLY the offline file cache, the service worker and the browser's
// cached copies of the app files. It never reads, changes or deletes IndexedDB, backups, settings or the PIN.
(function () {
  'use strict';
  var KEY = 'artha.repair.at', BAD = /does not provide an export|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unexpected token|is not a function|is not defined/;
  var panelShown = false;

  function filesToRefresh() {
    return fetch('sw.js', { cache: 'reload' }).then(function (r) { return r.text(); }).then(function (t) {
      var list = ['index.html', 'css/app.css', 'sw.js', 'js/boot.js'], re = /'\.\/([^']+\.(?:js|css|html|webmanifest|svg|png))'/g, m;
      while ((m = re.exec(t))) if (list.indexOf(m[1]) < 0) list.push(m[1]);
      return list;
    });
  }

  /** Re-download every app file bypassing the HTTP cache, drop Artha's offline caches and service worker, then reload. */
  function repair(why) {
    try { sessionStorage.setItem(KEY, String(Date.now())); } catch (e) { /* private mode: still repair once */ }
    var status = document.getElementById('artha-repair-status'); if (status) status.textContent = 'Repairing app files…';
    return filesToRefresh().then(function (files) {
      var i = 0, workers = [];
      function next() { if (i >= files.length) return Promise.resolve(); var f = files[i++]; return fetch(f, { cache: 'reload' }).catch(function () { }).then(next); }
      for (var k = 0; k < 6; k++) workers.push(next());
      return Promise.all(workers);
    }).then(function () {
      return (navigator.serviceWorker ? navigator.serviceWorker.getRegistrations() : Promise.resolve([])).then(function (regs) { return Promise.all(regs.map(function (r) { return r.unregister(); })); });
    }).then(function () {
      return (window.caches ? caches.keys() : Promise.resolve([])).then(function (keys) { return Promise.all(keys.filter(function (k) { return k.indexOf('artha-') === 0; }).map(function (k) { return caches.delete(k); })); });
    }).then(function () { location.reload(); }, function () { if (status) status.textContent = 'Could not repair. Check your internet connection and try again.'; });
  }
  window.arthaRepair = repair;

  function recentlyRepaired() { try { var t = Number(sessionStorage.getItem(KEY) || 0); return t && Date.now() - t < 120000; } catch (e) { return false; } }

  function showPanel(detail) {
    if (panelShown) return; panelShown = true;
    var root = document.getElementById('app') || document.body; while (root.firstChild) root.removeChild(root.firstChild);
    var box = document.createElement('div'); box.setAttribute('style', 'max-width:420px;margin:12vh auto;padding:20px;font:16px system-ui,sans-serif;text-align:center');
    var h = document.createElement('h1'); h.textContent = 'Artha could not load'; h.setAttribute('style', 'font-size:22px;margin:0 0 8px');
    var p = document.createElement('p'); p.textContent = 'Some app files are out of date or did not finish downloading. Your data is safe: it is stored separately on this device and repairing does not touch it.';
    var d = document.createElement('p'); d.textContent = detail || ''; d.setAttribute('style', 'font-size:12px;opacity:.7;word-break:break-word');
    var b = document.createElement('button'); b.textContent = 'Repair app files'; b.setAttribute('style', 'padding:12px 18px;font-size:16px;border-radius:12px;border:0;background:#4f46e5;color:#fff');
    b.onclick = function () { b.disabled = true; repair('manual'); };
    var s = document.createElement('p'); s.id = 'artha-repair-status'; s.setAttribute('role', 'status');
    box.appendChild(h); box.appendChild(p); box.appendChild(d); box.appendChild(b); box.appendChild(s); root.appendChild(box);
  }

  /** Called for a failed start or a failed screen: repair once automatically, never loop. */
  window.arthaLoadFailed = function (err) {
    var msg = (err && (err.message || String(err))) || 'unknown error';
    if (!BAD.test(msg) && !(err && err.name === 'SyntaxError')) return false;
    if (recentlyRepaired()) { showPanel(msg); return true; }
    repair(msg); return true;
  };

  addEventListener('error', function (ev) {
    var t = ev.target;
    if (t && t.tagName === 'SCRIPT' && t.src) return window.arthaLoadFailed(new Error('Failed to fetch dynamically imported module: ' + t.src));
    if (ev.message && BAD.test(ev.message) && !window.__arthaBooted) window.arthaLoadFailed(new Error(ev.message));
  }, true);
  addEventListener('unhandledrejection', function (ev) { if (!window.__arthaBooted) window.arthaLoadFailed(ev.reason); });
  // nothing ever started (blank page): offer the repair instead of an endless spinner
  setTimeout(function () { if (!window.__arthaBooted) { if (recentlyRepaired()) showPanel('The app did not start within 15 seconds.'); else repair('startup timeout'); } }, 15000);
})();
