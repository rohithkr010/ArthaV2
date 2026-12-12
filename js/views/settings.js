import { h, toPaise, rupeesStr, monthName } from '../util.js';
import { get, post, put, del } from '../api.js';
import { state, loadMeta, applyTheme } from '../state.js';
import { field, options, toast, fail, confirmDialog, sheet, segmented } from '../ui.js';
import { registerBiometric, biometricSupported } from '../webauthn.js';
import { lockNow } from '../app.js';
import { ctx } from '../local/app.js';
import { deleteDatabase } from '../local/store.js';
import { exportBackup, restoreBackup, folderSupported, getFolder, chooseBackupFolder, clearFolder, backupNow, lastBackupDate, FILE_LATEST } from '../backup.js';
import { fdate } from '../util.js';

export async function render(root) {
  const m = state.meta, s = m.settings;
  const section = (title, ...kids) => h('div', { class: 'card stack' }, h('h2', null, title), ...kids);
  const msg = (t) => toast(t, 'ok');

  // appearance
  const theme = segmented([{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }], s.theme, async (v) => { try { await put('/settings', { theme: v }); s.theme = v; applyTheme(v); } catch (e) { fail(e); } });

  // security
  const timeout = h('select'); const labels = { 15: '15 seconds', 60: '1 minute', 300: '5 minutes', 900: '15 minutes', 1800: '30 minutes' };
  options(timeout, s.lockTimeoutChoices.map((v) => ({ value: v, label: labels[v] || v + ' s' })), { value: s.lockTimeoutSeconds });
  timeout.addEventListener('change', async () => { try { await post('/auth/settings', { lockTimeoutSeconds: +timeout.value }); s.lockTimeoutSeconds = +timeout.value; msg('Lock timeout updated'); } catch (e) { fail(e); } });

  const bioBox = h('div', { class: 'stack sm' });
  async function drawBio() {
    let creds = []; try { creds = await get('/auth/webauthn'); } catch (e) { fail(e); }
    const supported = await biometricSupported();
    bioBox.replaceChildren(
      creds.length ? h('div', { class: 'list' }, creds.map((c) => h('div', { class: 'row between', style: { padding: '8px 0' } }, h('span', null, '🔐 ' + c.name), h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDialog(`Remove biometric unlock for “${c.name}”?`, { danger: true, okLabel: 'Remove' })) { await del('/auth/webauthn/' + c.id); drawBio(); } } }, 'Remove')))) : h('div', { class: 'muted small' }, 'No biometric unlock set up.'),
      supported ? h('button', { class: 'btn', onclick: async (e) => { e.currentTarget.disabled = true; try { await registerBiometric(navigator.platform || 'This device'); toast('Biometric unlock enabled', 'ok'); } catch (er) { toast(er.name === 'NotAllowedError' ? 'Biometric setup was cancelled' : er.message, 'err'); } drawBio(); } }, '+ Set up fingerprint / face unlock')
        : h('div', { class: 'alert warn' }, 'This device or browser has no platform authenticator (fingerprint, face or device screen lock), or the page is not served over HTTPS. PIN unlock is always available.'));
  }
  drawBio();

  // opening balance
  const ob = state.meta.opening, amt = h('input', { type: 'text', inputmode: 'decimal', value: rupeesStr(ob.amountPaise) }), eff = h('input', { type: 'month', value: ob.set ? ob.effectiveMonth : state.month });

  // thresholds
  const warn = h('input', { type: 'number', min: 1, max: 100, value: s.warnPercent }), soon = h('input', { type: 'number', min: 0, max: 30, value: s.dueSoonDays });

  // install
  const install = h('button', { class: 'btn hidden', onclick: () => window.arthaInstall?.() }, '⬇ Install app on this device');
  const showInstall = () => install.classList.toggle('hidden', !window.arthaInstall); showInstall(); addEventListener('artha-install', showInstall);

  root.append(h('h1', null, 'App Settings'),
    section('Appearance', theme),
    section('Security & screen lock',
      h('div', { class: 'small muted' }, 'Artha asks for your PIN every time it opens and after the time below. Your data stays on this device and is never sent anywhere.'),
      field('Lock after inactivity / when away for', timeout), h('div', { class: 'row wrap' }, h('button', { class: 'btn', onclick: lockNow }, '🔒 Lock now'), h('button', { class: 'btn', onclick: changePin }, 'Change PIN')),
      h('h3', null, 'Biometric unlock'), bioBox),
    section('Opening balance', h('div', { class: 'small muted' }, 'The cash you had at the start of the effective month. Each later month automatically starts from the previous month’s actual closing balance.'),
      h('div', { class: 'form-grid' }, field('Amount (₹)', amt), field('Effective from', eff)),
      h('button', { class: 'btn primary', onclick: async (e) => { const p = toPaise(amt.value.replace('-', '')); const neg = amt.value.trim().startsWith('-'); if (p == null || !eff.value) return toast('Enter a valid amount and month', 'err'); e.currentTarget.disabled = true; try { await put('/opening-balance', { amountPaise: neg ? -p : p, effectiveMonth: eff.value }); await loadMeta(); msg('Opening balance saved'); } catch (er) { fail(er); } e.currentTarget.disabled = false; } }, 'Save opening balance')),
    section('Budgets & payments',
      h('div', { class: 'form-grid' }, field('Budget warning at (% used)', warn), field('“Due soon” window (days)', soon)),
      h('button', { class: 'btn', onclick: async () => { try { await put('/settings', { warnPercent: +warn.value, dueSoonDays: +soon.value }); await loadMeta(); msg('Saved'); } catch (er) { fail(er); } } }, 'Save')),
    section('Region', h('div', { class: 'row between' }, h('span', null, 'Currency'), h('b', null, 'INR (₹)')), h('div', { class: 'row between' }, h('span', null, 'Time zone'), h('b', null, 'Asia/Kolkata')), h('div', { class: 'row between' }, h('span', null, 'Month'), h('b', null, 'Calendar month'))),
    backupFolderSection(section),
    section('Your data & backup',
      h('div', { class: 'alert warn' }, 'Your data lives only on this device (inside this browser\u2019s storage). Clearing site data, uninstalling the browser or losing the phone deletes it, so export a backup regularly and keep it somewhere safe. A backup file is not encrypted.'),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn', onclick: exportBackup }, '\u2B07 Export backup'), h('button', { class: 'btn', onclick: restoreBackup }, '\u2B06 Restore from backup'), h('button', { class: 'btn danger', onclick: eraseAll }, 'Delete all data'))),
    section('App version', versionLine(), h('button', { class: 'btn', onclick: checkForUpdates }, '\u21BB Check for updates')),
    section('App', install, h('button', { class: 'btn danger', onclick: async () => { await post('/auth/logout'); location.reload(); } }, 'Sign out')));
}

function changePin() {
  sheet('Change PIN', (close) => {
    const cur = h('input', { type: 'password', inputmode: 'numeric', maxlength: 8, autocomplete: 'current-password' }), n1 = h('input', { type: 'password', inputmode: 'numeric', maxlength: 8, autocomplete: 'new-password' }), n2 = h('input', { type: 'password', inputmode: 'numeric', maxlength: 8, autocomplete: 'new-password' });
    const msg = h('div', { class: 'alert err hidden' });
    return h('div', { class: 'stack' }, field('Current PIN', cur), field('New PIN (4–8 digits)', n1), field('Repeat new PIN', n2), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        if (n1.value !== n2.value) { msg.textContent = 'New PINs do not match.'; msg.classList.remove('hidden'); return; } e.currentTarget.disabled = true;
        try { await post('/auth/pin/change', { currentPin: cur.value, newPin: n1.value }); toast('PIN changed', 'ok'); close(); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; } } }, 'Change PIN'),
      h('div', { class: 'small muted' }, 'Forgot your current PIN? Sign out and use “Forgot PIN” with your recovery code.'));
  });
}

// ---------- erase ----------
async function eraseAll() {
  if (!(await confirmDialog('Delete every transaction, setting and your PIN from this device? This cannot be undone. Export a backup first if you might need it.', { danger: true, okLabel: 'Delete everything', title: 'Delete all data' }))) return;
  ctx.store.close(); await deleteDatabase(ctx.store.name); location.href = location.pathname;
}
// ---------- backup folder & daily backup ----------
function backupFolderSection(section) {
  const status = h('div', { class: 'small muted' }), actions = h('div', { class: 'row wrap' });
  const draw = async () => {
    const dir = folderSupported() ? await getFolder() : null, last = lastBackupDate();
    status.textContent = folderSupported()
      ? (dir ? `Backups go to the folder \u201C${dir.name}\u201D (file ${FILE_LATEST}). It is refreshed automatically the first time you sign in each day.` : 'No backup folder chosen yet. Pick one and Artha will keep a backup file there, refreshed on your first sign-in every day.')
      : 'This browser cannot write to a folder by itself. Artha will remind you once a day on the dashboard; the backup goes to your Files / Drive (share sheet) or Downloads folder.';
    status.append(h('div', { style: { marginTop: '4px' } }, last ? 'Last backup: ' + fdate(last) : 'No backup made yet.'));
    actions.replaceChildren(
      folderSupported() ? h('button', { class: 'btn', onclick: async () => { try { await chooseBackupFolder(); toast('Backup folder set', 'ok'); await backupNow(); draw(); } catch (e) { if (e?.name !== 'AbortError') toast(e.message || 'Could not use that folder', 'err'); } } }, dir ? '\uD83D\uDCC1 Change folder' : '\uD83D\uDCC1 Choose backup folder') : null,
      h('button', { class: 'btn primary', onclick: async () => { try { await backupNow(); draw(); } catch (e) { toast(e.message || 'Backup failed', 'err'); } } }, 'Back up now'),
      dir ? h('button', { class: 'btn ghost', onclick: async () => { await clearFolder(); draw(); } }, 'Stop using folder') : null);
  };
  draw();
  return section('Backup folder & daily backup', status, actions);
}
// ---------- app version / updates ----------
function versionLine() {
  const el = h('div', { class: 'small muted' }, 'Version: checking\u2026');
  (async () => { try { const k = (await caches.keys()).filter((x) => x.startsWith('artha-')).sort().pop(); el.textContent = 'Version: ' + (k || 'not installed offline yet'); } catch { el.textContent = 'Version: unknown'; } })();
  return el;
}
/** Fetches the newest files from the server and restarts the app on them. Your data is not touched. */
async function checkForUpdates() {
  if (!navigator.onLine) return toast('You are offline. Connect to the internet to check for updates.', 'err');
  toast('Checking for a new version\u2026');
  try {
    const reg = await navigator.serviceWorker?.getRegistration(); await reg?.update();
    for (const k of await caches.keys()) await caches.delete(k);
  } catch { /* offline: nothing to update */ }
  location.reload();
}