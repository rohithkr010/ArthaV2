// Central coordination of dialogs and browser history (Android Back / gesture, desktop Back, Forward) and of navigation while the app is locked.
//
// DIALOGS. Every open dialog (the shared sheet, the notification panel, planner overlays...) owns exactly one history entry above its page, with the SAME url,
// so the system Back button closes the topmost dialog first and leaves the page, its filters, its scroll position and any parent dialog alone. Once all dialogs
// are closed the next Back navigates normally. Back only closes: it never saves or confirms.
//   * Every history entry carries { p: position, d: dialog depth } (history.state). `want` is how many dialogs are open; reconcile() pushes or pops entries
//     until the entry's depth equals it. Closing a dialog by any other means (Cancel, Close, Escape, backdrop, save) therefore removes its entry too, and
//     dialogs replaced in the same tick (close A, open B) cause no history change at all. Entries left behind by navigation (a dialog open when a link was
//     followed) are stale: arriving at one by Back or Forward has depth > want, so reconcile() skips over it. They never reopen anything.
// LOCK. lock() remembers the page you were on. While locked, Back / Forward / hash changes never change that destination and nothing is routed or rendered:
//   popstate to any other entry snaps back (history.go) and a hash change that created a new entry is undone, so history does not pile up. unlock() resumes
//   normal navigation on the page you locked from.
let cur = { p: 0, d: 0 };               // state of the current history entry
let want = 0;                           // dialogs currently open
const overlays = [];                    // bottom -> top: { onBack }
let busy = false, again = false, scheduled = false, expecting = null, locked = null, lastDir = 'back', navCount = 0;   // navCount: explicit navigations so far
const idleWaiters = [];

const stateOf = (s) => (s && typeof s.p === 'number' && typeof s.d === 'number' ? s : null);
const settle = () => { if (!busy && !scheduled) return Promise.resolve(); return new Promise((r) => idleWaiters.push(r)); };

function goForward() {
  return new Promise((resolve) => { expecting = resolve; history.forward(); setTimeout(() => { if (expecting === resolve) { expecting = null; resolve(); } }, 200); });
}
function goBack() {
  return new Promise((resolve) => { expecting = resolve; history.back(); setTimeout(() => { if (expecting === resolve) { expecting = null; resolve(); } }, 500); });
}
async function reconcile() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    do {
      again = false; let guard = 0, triedForward = false;
      while (cur.d !== want && guard++ < 12) {
        if (cur.d < want) { cur = { p: cur.p + 1, d: cur.d + 1 }; history.pushState(cur, ''); }
        else if (lastDir === 'forward' && !triedForward) { triedForward = true; await goForward(); }   // arrived at a stale entry going Forward: keep going Forward so no real page is skipped
        else {   // a dialog entry is removed with history.back(). If the page was navigated in the same instant (close a dialog, then follow a link), that queued Back would undo the navigation: step forward again and stop.
          const n = navCount; await goBack();
          if (n !== navCount) { await goForward(); break; }
        }
      }
    } while (again);
  } finally { busy = false; while (idleWaiters.length) idleWaiters.shift()(); watch(); }
}
// ROUTING WATCHDOG. The router listens for hashchange, but some browsers drop that event when a fragment navigation lands next to a history traversal (for example a link followed the
// instant a dialog closes). The address bar would then name a page that was never shown. After any history activity settles, if the address differs from the one the router last
// handled, deliver the missing hashchange (once per address, so it can never loop).
let routedHref = null, watchedHref = null;
export const markRouted = () => { routedHref = location.href; watchedHref = null; };
function watch(tries = 0) {
  setTimeout(() => {
    if (locked || routedHref == null) return;
    if ((busy || scheduled || expecting) && tries < 12) return watch(tries + 1);
    if (location.href !== routedHref && watchedHref !== location.href) { watchedHref = location.href; dispatchEvent(new HashChangeEvent('hashchange', { oldURL: routedHref, newURL: location.href })); }
  }, 150);
}
// Closing a dialog removes its history entry with history.back(), and a traversal like that is queued with an ABSOLUTE target. If the page is navigated a moment later (close a dialog,
// then follow a link) the queued Back would drag the page to the old address. So the cleanup waits a beat: a navigation in that window makes the stale entries irrelevant, because a new
// entry is tagged at once (below) and the old dialog entries are skipped later.
const SETTLE_MS = 70;
function schedule() { if (scheduled) return; scheduled = true; setTimeout(() => { scheduled = false; reconcile(); }, SETTLE_MS); }

function closeAllSilently() { while (overlays.length) overlays.pop().onBack(); want = 0; }

// A NEW fragment entry (location.hash = ... or a link) has history.state === null and fires popstate (state null), normally followed by hashchange. Every entry we create carries
// { p, d }; our own Back / Forward traversals always land on such tagged entries. So a null-state popstate IS a new entry: tag it right away (do not wait for hashchange, which some
// browsers drop), close open dialogs silently and let the watchdog make sure the router follows.
function newEntry() {
  navCount++; cur = { p: cur.p + 1, d: 0 }; history.replaceState(cur, '');
  if (locked) { goBack(); return; }                                     // undo: nothing may change the pending destination while locked
  closeAllSilently(); schedule();                                       // explicit navigation closes dialogs; their old entries are skipped later
}
function onPop(e) {
  const st = stateOf(e.state);
  if (!st) { newEntry(); watch(); return; }
  if (expecting) { const r = expecting; expecting = null; cur = st; r(); return; }               // the pop we asked for
  const left = cur; cur = st; lastDir = cur.p > left.p ? 'forward' : 'back';
  if (locked) { if (cur.p !== locked.p) { const delta = locked.p - cur.p, done = () => {}; expecting = done; history.go(delta); setTimeout(() => { if (expecting === done) expecting = null; }, 500); } return; }
  if (left.d > cur.d && left.p === cur.p + 1 && overlays.length) { overlays.pop().onBack(); want = overlays.length; }          // Back closed the topmost dialog
  schedule();
}
function onHash() {
  watch();
  if (stateOf(history.state)) return;                                  // already tagged (by popstate) or arrived at a known entry: nothing more to do here
  newEntry();
}
export function initNav() {
  const s = stateOf(history.state);
  if (s) cur = s; else { cur = { p: 0, d: 0 }; history.replaceState(cur, ''); }
  addEventListener('popstate', onPop); addEventListener('hashchange', onHash);
  schedule();                                                           // a reload that landed on a dialog entry backs out of it
}

/** Registers an open dialog. onBack() must only remove the dialog (it is called when Back / navigation / lock closes it). Returns release(): call it when the dialog is closed any other way. */
export function pushOverlay(onBack) {
  const o = { onBack }; overlays.push(o); want = overlays.length; schedule();
  return () => { const i = overlays.indexOf(o); if (i >= 0) { overlays.splice(i, 1); want = overlays.length; schedule(); } };
}

export const isLocked = () => !!locked;
/** Called when the app locks: closes every dialog, remembers the page, and freezes navigation. */
export function lockNav() {
  if (locked) return;
  const base = cur.p - cur.d; closeAllSilently(); locked = { p: base, url: location.href }; schedule();
}
/** Called after a successful unlock: ordinary navigation resumes on the page you locked from. */
export async function unlockNav() {
  if (!locked) return; const l = locked; await settle(); locked = null;
  if (location.href !== l.url) history.replaceState({ p: cur.p, d: 0 }, '', l.url);
}
export function clearLock() { locked = null; }
export const navState = () => ({ ...cur, want, open: overlays.length, locked: !!locked });
