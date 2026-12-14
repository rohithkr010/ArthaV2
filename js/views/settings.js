import { h, toPaise, rupeesStr, monthName } from '../util.js';
import { get, post, put, del } from '../api.js';
import { state, loadMeta, applyTheme } from '../state.js';
import { field, options, toast, fail, confirmDialog, sheet, segmented } from '../ui.js';
import { registerBiometric, biometricSupported, reRegisterBiometric } from '../webauthn.js';
import { lockNow } from '../app.js';
import { ctx } from '../local/app.js';
import { deleteDatabase } from '../local/store.js';
import { exportBackup, restoreBackup, folderSupported, getFolder, chooseBackupFolder, clearFolder, backupNow, lastBackupAt, FILE_LATEST, exportEncryptedBackup, hasBackupPassphrase, setBackupPassphrase, clearBackupPassphrase } from '../backup.js';
import { fdatetime, fmt } from '../util.js';
import { openAuditLog } from './audit.js';
import { openEnableEncryption, openRegenerateRecovery } from './encryption.js';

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
      ...(supported ? [h('button', { class: 'btn', onclick: async (e) => { e.currentTarget.disabled = true; try { await registerBiometric(navigator.platform || 'This device'); toast('Biometric unlock enabled', 'ok'); } catch (er) { toast(er.message, er.code === 'cancelled' ? '' : 'err'); } drawBio(); } }, creds.length ? '+ Add another device' : '+ Set up fingerprint / face unlock'),
      supported && creds.length ? h('button', { class: 'btn ghost', onclick: async (e) => { e.currentTarget.disabled = true; try { await reRegisterBiometric(navigator.platform || 'This device'); toast('Biometric unlock registered again', 'ok'); } catch (er) { toast(er.message, er.code === 'cancelled' ? '' : 'err'); } drawBio(); } }, 'Re-register (use if unlock stopped working)') : null,
      h('div', { class: 'small muted' }, 'Your PIN always works as a fallback. Biometric unlock stays on until you remove it here; you do not need to register again after each sign-in.')]
        : [h('div', { class: 'alert warn' }, 'This device or browser has no platform authenticator (fingerprint, face or device screen lock), or the page is not served over HTTPS. PIN unlock is always available.')]));
  }
  drawBio();

  // opening balance
  const ob = state.meta.opening, eff = h('input', { type: 'month', value: ob.set ? ob.effectiveMonth : state.month });

  // thresholds
  const warn = h('input', { type: 'number', min: 1, max: 100, value: s.warnPercent }), soon = h('input', { type: 'number', min: 0, max: 30, value: s.dueSoonDays });

  // install
  const install = h('button', { class: 'btn hidden', onclick: () => window.arthaInstall?.() }, '⬇ Install app on this device');
  const showInstall = () => install.classList.toggle('hidden', !window.arthaInstall); showInstall(); addEventListener('artha-install', showInstall);

  root.append(h('h1', null, 'App Settings'),
    section('Appearance', theme),
    section('Security & screen lock',
      h('div', { class: 'small muted' }, 'Artha asks for your PIN every time it opens and after the time below. Your data stays on this device and is never sent anywhere.'),
      h('div', { class: 'small' }, ctx.auth.rec?.pinLength ? ('\u2705 Automatic PIN sign-in is on (' + ctx.auth.rec.pinLength + ' digits).') : '\u2139\uFE0F Automatic PIN sign-in is off until you sign in once with the \u2713 button (biometric unlock does not count)'), field('Lock after inactivity / when away for', timeout), h('div', { class: 'row wrap' }, h('button', { class: 'btn', onclick: lockNow }, '🔒 Lock now'), h('button', { class: 'btn', onclick: changePin }, 'Change PIN')),
      h('h3', null, 'Biometric unlock'), bioBox),
    encryptionSection(section),
    notificationsSection(section),
    section('Opening balance', h('div', { class: 'small muted' }, 'Your opening balance is calculated: it is the total of the opening balances of your bank and cash accounts (plus any legacy funds not yet allocated to an account). Change an account’s opening balance on the Accounts page; every later month then starts from the previous month’s closing balance automatically.'),
      h('div', { class: 'form-grid' }, field('Total opening balance (calculated)', h('input', { type: 'text', value: fmt(ob.amountPaise), readonly: true, 'aria-readonly': 'true' })), field('Effective from', eff)),
      ob.legacyPaise ? h('div', { class: 'small muted' }, fmt(ob.legacyPaise) + ' of this is legacy opening funds not yet allocated to an account (see Unassigned on the Accounts page).') : null,
      h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', onclick: async (e) => { if (!eff.value) return toast('Choose the month the opening balances apply from', 'err'); e.currentTarget.disabled = true; try { await put('/opening-balance', { effectiveMonth: eff.value }); await loadMeta(); toast('Opening month saved', 'ok'); } catch (er) { fail(er); } e.currentTarget.disabled = false; } }, 'Save month'), h('a', { class: 'btn ghost', href: '#/accounts' }, 'Account opening balances')),),
    section('Budgets & payments',
      h('div', { class: 'form-grid' }, field('Budget warning at (% used)', warn), field('“Due soon” window (days)', soon)),
      h('button', { class: 'btn', onclick: async () => { try { await put('/settings', { warnPercent: +warn.value, dueSoonDays: +soon.value }); await loadMeta(); msg('Saved'); } catch (er) { fail(er); } } }, 'Save')),
    section('Region', h('div', { class: 'row between' }, h('span', null, 'Currency'), h('b', null, 'INR (₹)')), h('div', { class: 'row between' }, h('span', null, 'Time zone'), h('b', null, 'Asia/Kolkata')), h('div', { class: 'row between' }, h('span', null, 'Month'), h('b', null, 'Calendar month'))),
    backupFolderSection(section),
    section('Your data & backup',
      h('div', { class: 'alert warn' }, 'Your data lives only on this device (inside this browser\u2019s storage). Clearing site data, uninstalling the browser or losing the phone deletes it, so export a backup regularly and keep it somewhere safe. A backup file is not encrypted.'),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn ghost', onclick: openAuditLog }, '\uD83D\uDD52 Audit history'), h('button', { class: 'btn', onclick: exportBackup }, '\u2B07 Export backup'), h('button', { class: 'btn', onclick: restoreBackup }, '\u2B06 Restore from backup'), h('button', { class: 'btn danger', onclick: eraseAll }, 'Delete all data'))),
    section('App version', versionLine(), h('div', { class: 'row wrap' }, h('button', { class: 'btn', onclick: checkForUpdates }, '\u21BB Check for updates'), h('button', { class: 'btn ghost', onclick: repairApp }, '\uD83D\uDEE0 Repair app files')), h('div', { class: 'small muted' }, 'If a screen ever fails to load, Repair re-downloads the app files. Your data is not touched.')),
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
    const dir = folderSupported() ? await getFolder() : null, last = lastBackupAt(), encrypted = await hasBackupPassphrase();
    status.textContent = folderSupported()
      ? (dir ? `Backups go to the folder \u201C${dir.name}\u201D (file ${FILE_LATEST}). It is refreshed automatically the first time you sign in each day.` : 'No backup folder chosen yet. Pick one and Artha will keep a backup file there, refreshed on your first sign-in every day.')
      : 'This browser cannot write to a folder by itself. Artha will remind you once a day on the dashboard; the backup goes to your Files / Drive (share sheet) or Downloads folder.';
    status.append(h('div', { style: { marginTop: '4px' } }, last ? 'Last successful backup: ' + fdatetime(last) : 'No backup made yet.'), h('div', { class: 'small', style: { marginTop: '2px' } }, encrypted ? '\uD83D\uDD12 Backups are encrypted with your backup passphrase.' : 'Backups are not encrypted. Set a backup passphrase below to lock them.'));
    actions.replaceChildren(
      folderSupported() ? h('button', { class: 'btn', onclick: async () => { try { await chooseBackupFolder(); toast('Backup folder set', 'ok'); await backupNow(); draw(); } catch (e) { if (e?.name !== 'AbortError') toast(e.message || 'Could not use that folder', 'err'); } } }, dir ? '\uD83D\uDCC1 Change folder' : '\uD83D\uDCC1 Choose backup folder') : null,
      h('button', { class: 'btn primary', onclick: async () => { try { await backupNow(); draw(); } catch (e) { toast(e.message || 'Backup failed', 'err'); } } }, 'Back up now'),
      dir ? h('button', { class: 'btn ghost', onclick: async () => { await clearFolder(); draw(); } }, 'Stop using folder') : null,
      h('button', { class: 'btn', onclick: () => backupPassphraseSheet(encrypted, draw) }, encrypted ? '\uD83D\uDD12 Change / remove backup passphrase' : '\uD83D\uDD12 Set backup passphrase'));
  };
  draw();
  return section('Backup folder & daily backup', status, actions);
}
// ---------- app version / updates ----------
function versionLine() {
  const el = h('div', { class: 'small muted' }, 'Version: checking\u2026');
  (async () => { try { const k = (await caches.keys()).filter((x) => x.startsWith('artha-v')).sort((x, y) => parseInt(x.slice(7), 10) - parseInt(y.slice(7), 10)).pop(); el.textContent = 'Version: ' + (k ? k.split('@')[0] : 'not installed offline yet'); } catch { el.textContent = 'Version: unknown'; } })();
  return el;
}
/** Looks for a newer release. A new one installs in the background and is applied with one tap; your data is never touched. */
async function checkForUpdates() {
  if (!navigator.onLine) return toast('You are offline. Connect to the internet to check for updates.', 'err');
  toast('Checking for a new version\u2026');
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg) return window.arthaRepair ? window.arthaRepair('no service worker') : location.reload();
    await reg.update();
    const worker = reg.waiting || await new Promise((res) => { const w = reg.installing; if (!w) return res(null); w.addEventListener('statechange', () => { if (w.state === 'installed') res(reg.waiting); else if (w.state === 'redundant') res(null); }); });
    if (worker) { toast('Installing the new version\u2026', 'ok'); worker.postMessage({ type: 'SKIP_WAITING' }); return; }   // the page reloads itself when the new worker takes over
    toast('You already have the latest version.', 'ok');
  } catch { toast('Could not check for updates right now.', 'err'); }
}
/** Re-downloads every app file and restarts. Use it if a screen fails to load. Does not touch your data. */
function repairApp() { if (window.arthaRepair) window.arthaRepair('manual'); else location.reload(); }function backupPassphraseSheet(has, done) {
  sheet('Backup passphrase', (close) => {
    const p1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters' }), p2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Repeat passphrase' }), msg = h('div', { class: 'alert err hidden', role: 'alert' });
    return h('div', { class: 'stack' }, h('div', { class: 'alert warn' }, 'With a passphrase set, every backup file (manual, shared and the daily folder backup) is encrypted with AES-256-GCM. Artha does not keep the passphrase: restoring on another device needs it, and a forgotten passphrase cannot be recovered.'),
      field('New passphrase', p1), field('Repeat passphrase', p2), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        if (p1.value !== p2.value) { msg.textContent = 'The passphrases do not match.'; msg.classList.remove('hidden'); return; }
        e.currentTarget.disabled = true;
        try { await setBackupPassphrase(p1.value); toast('Backups will now be encrypted', 'ok'); close(); done?.(); } catch (er) { msg.textContent = er.message; msg.classList.remove('hidden'); e.currentTarget.disabled = false; }
      } }, 'Save passphrase'),
      has ? h('button', { class: 'btn danger block', onclick: async () => { await clearBackupPassphrase(); toast('Backups are no longer encrypted'); close(); done?.(); } }, 'Remove encryption from new backups') : null,
      h('button', { class: 'btn block', onclick: () => { close(); exportEncryptedBackup(); } }, 'Or: one-off encrypted export with a passphrase'));
  });
}
// ---------- data encryption ----------
function encryptionSection(section) {
  const st = ctx.auth.encryptionStatus(), box = h('div', { class: 'stack sm' });
  if (ctx.demo) box.append(h('div', { class: 'small muted' }, 'Demo data is not encrypted.'));
  else if (st.enabled) {
    box.append(h('div', null, '\uD83D\uDD12 Your data is encrypted on this device with ', h('b', null, st.cipher), '.'),
      h('div', { class: 'small muted' }, `Key protection: PIN and recovery code (${st.kdf}).${st.hardwareBacked ? ' Biometric key: hardware-bound (WebAuthn PRF).' : ' Fingerprint unlock opens the lock screen; after a restart enter your PIN once (this device/browser does not offer a hardware-bound key).'}`),
      h('div', { class: 'small muted' }, 'Backups are separate files: set a backup passphrase below to encrypt them too.'),
      h('button', { class: 'btn', onclick: openRegenerateRecovery }, '\uD83D\uDD11 Create a new recovery code'));
  } else box.append(h('div', { class: 'alert warn' }, 'Your stored data is not encrypted. Anyone who can read this browser\u2019s storage could read it.'), h('button', { class: 'btn primary', onclick: () => openEnableEncryption(() => location.reload()) }, '\uD83D\uDD12 Encrypt my data'));
  return section('Data encryption', box);
}

/** Notifications: the "series fully paid" alert (in the app, and as a system notification if the browser allows). */
function notificationsSection(section) {
  const on = h('input', { type: 'checkbox', checked: state.meta.settings.notifications?.recurringComplete !== false, 'aria-label': 'Tell me when a recurring series is fully paid' });
  const perm = h('div', { class: 'small muted' }), ask = h('button', { class: 'btn', type: 'button' }, 'Allow system notifications');
  const supported = typeof Notification !== 'undefined';
  const paint = () => { perm.textContent = !supported ? 'This browser cannot show system notifications; you will still see the message inside Artha.' : Notification.permission === 'granted' ? 'System notifications are allowed.' : Notification.permission === 'denied' ? 'System notifications are blocked for this site in the browser settings.' : 'System notifications are not allowed yet.'; ask.classList.toggle('hidden', !supported || Notification.permission !== 'default'); };
  on.addEventListener('change', async () => { try { await put('/settings', { notifications: { recurringComplete: on.checked } }); await loadMeta(); toast(on.checked ? 'You will be told when a series is fully paid' : 'Completion alerts are off', 'ok'); } catch (e) { fail(e); } });
  ask.addEventListener('click', async () => { try { await Notification.requestPermission(); } catch { /* ignore */ } paint(); });
  paint();
  return section('Notifications', h('label', { class: 'check' }, on, h('span', null, h('b', null, 'Tell me when a recurring payment series is fully paid'), h('span', { class: 'small muted', style: { display: 'block' } }, 'For EMIs and any series with a start and end date: shown once, right after the save that pays the last installment.'))), perm, ask);
}
