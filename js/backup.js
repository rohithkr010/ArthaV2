// Backup & restore of everything stored on this device (also reachable from the sign-in screens, so a signed-out user can get back in).
// v2: schema version + record counts, optional passphrase encryption (AES-GCM), validation, restore PREVIEW, duplicate-restore guard, last-backup time.
import { h, fdate, fdatetime } from './util.js';
import { toast, confirmDialog, sheet, field } from './ui.js';
import { ctx } from './local/app.js';
import { saveBlob } from './api.js';
import { buildBackup, encryptBackup, decryptBackup, parseBackupText, validateBackup, fingerprint, deriveKey, BackupError, COLLECTIONS, KDF_ITERATIONS, MIN_PASSPHRASE } from './backupfile.js';

export const FILE_LATEST = 'artha-backup-latest.json';
const keyLast = () => 'artha.lastBackup.' + ctx.store.name, keyLastAt = () => 'artha.lastBackupAt.' + ctx.store.name, keySkip = () => 'artha.backupSkip.' + ctx.store.name;

export const folderSupported = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;
export const lastBackupDate = () => localStorage.getItem(keyLast());
/** ISO timestamp of the last SUCCESSFUL backup (saved to the folder, shared, or downloaded), or null. */
export const lastBackupAt = () => localStorage.getItem(keyLastAt());
export const backupDue = () => !ctx.demo && ctx.auth.hasProfile() && lastBackupDate() !== ctx.clock.today();
export const backupSkippedToday = () => localStorage.getItem(keySkip()) === ctx.clock.today();
export const skipBackupToday = () => localStorage.setItem(keySkip(), ctx.clock.today());
const markDone = () => { localStorage.setItem(keyLast(), ctx.clock.today()); localStorage.setItem(keyLastAt(), new Date().toISOString()); };

// ---------------------------------------------------------------- device-side settings (a folder handle / backup key cannot live in the JSON store)
function prefsDb() {
  return new Promise((resolve, reject) => { const r = indexedDB.open('artha-prefs', 1); r.onupgradeneeded = () => r.result.createObjectStore('handles'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
async function idb(mode, fn) {
  const db = await prefsDb();
  try { return await new Promise((resolve, reject) => { const tx = db.transaction('handles', mode); const out = fn(tx.objectStore('handles')); tx.oncomplete = () => resolve(out?.result); tx.onerror = () => reject(tx.error); }); } finally { db.close(); }
}
export const getFolder = async () => { try { return (await idb('readonly', (s) => s.get(ctx.store.name))) || null; } catch { return null; } };
const setFolder = (dir) => idb('readwrite', (s) => (dir ? s.put(dir, ctx.store.name) : s.delete(ctx.store.name)));
export const clearFolder = () => setFolder(null);

// ---- backup passphrase: the derived key is kept NON-EXTRACTABLE in this browser so automatic backups can be encrypted without asking each time.
// The passphrase itself is never stored; restoring on another device needs it. Forgetting it makes encrypted backups unreadable.
const bkKey = () => 'bk:' + ctx.store.name;
export async function hasBackupPassphrase() { try { return !!(await idb('readonly', (s) => s.get(bkKey()))); } catch { return false; } }
export async function setBackupPassphrase(pass) {
  if (typeof pass !== 'string' || pass.length < MIN_PASSPHRASE) throw new BackupError(`Use a passphrase of at least ${MIN_PASSPHRASE} characters.`, 'weak');
  const salt = crypto.getRandomValues(new Uint8Array(16)), key = await deriveKey(pass, salt, KDF_ITERATIONS, false);
  let s = ''; for (const x of salt) s += String.fromCharCode(x);
  await idb('readwrite', (st) => st.put({ salt: btoa(s), iterations: KDF_ITERATIONS, key }, bkKey()));
}
export const clearBackupPassphrase = () => idb('readwrite', (s) => s.delete(bkKey()));

/** The backup as text: plain JSON, or encrypted when a backup passphrase is set (or one is passed for a one-off export). */
export async function backupText({ passphrase } = {}) {
  const obj = buildBackup(ctx.store.data);
  if (passphrase) return JSON.stringify(await encryptBackup(obj, passphrase));
  const stored = await idb('readonly', (s) => s.get(bkKey())).catch(() => null);
  if (stored) return JSON.stringify(await encryptBackup(obj, stored));
  return JSON.stringify(obj, null, 1);
}
export const backupJson = backupText;

/** Manual export (the Export button). Uses the stored backup passphrase when one is set. */
export async function exportBackup() {
  const text = await backupText(), encrypted = JSON.parse(text).encrypted === true;
  saveBlob(new Blob([text], { type: 'application/json' }), `artha-backup-${ctx.clock.today()}${ctx.demo ? '-demo' : ''}${encrypted ? '-encrypted' : ''}.json`);
  markDone(); toast(encrypted ? 'Encrypted backup downloaded' : 'Backup downloaded', 'ok');
}
/** One-off encrypted export with a passphrase typed right now. */
export function exportEncryptedBackup() {
  sheet('Encrypted backup', (close) => {
    const p1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: `At least ${MIN_PASSPHRASE} characters` }), p2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Repeat passphrase' }), msg = h('div', { class: 'alert err hidden', role: 'alert' });
    return h('div', { class: 'stack' }, h('div', { class: 'alert warn' }, 'The file is locked with this passphrase (AES-256-GCM). Artha does not store it: if you forget it, this backup cannot be opened.'), field('Passphrase', p1), field('Repeat passphrase', p2), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        if (p1.value !== p2.value) { msg.textContent = 'The passphrases do not match.'; msg.classList.remove('hidden'); return; }
        e.currentTarget.disabled = true;
        try { const text = await backupText({ passphrase: p1.value }); saveBlob(new Blob([text], { type: 'application/json' }), `artha-backup-${ctx.clock.today()}-encrypted.json`); markDone(); toast('Encrypted backup downloaded', 'ok'); close(); }
        catch (er) { msg.textContent = er.message; msg.classList.remove('hidden'); e.currentTarget.disabled = false; }
      } }, 'Download encrypted backup'));
  });
}

// ---------------------------------------------------------------- restore
/**
 * A restore overwrites everything, so when this device already holds an account and the app is locked / signed out, the caller must prove
 * they own it with the RECOVERY CODE (the PIN is deliberately not accepted here). Wrong attempts count towards the normal lockout.
 */
function proveOwner() {
  return new Promise((resolve) => {
    let done = false;
    const code = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, placeholder: 'XXXX-XXXX-XXXX-XXXX' });
    const msg = h('div', { class: 'alert err hidden', role: 'alert' });
    sheet('Enter your recovery code', (close) => {
      const go = async (btn) => {
        msg.classList.add('hidden'); btn.disabled = true;
        try {
          if (await ctx.auth.verify(code.value, true)) { done = true; close(); resolve(true); return; }
          msg.textContent = 'That recovery code is not correct.';
        } catch (e) { msg.textContent = e.message; }
        msg.classList.remove('hidden'); btn.disabled = false;
      };
      return h('div', { class: 'stack' }, h('div', null, 'This device already has Artha data. Restoring a backup replaces it, so enter the recovery code you saved when you created your account.'),
        field('Recovery code', code), msg, h('button', { class: 'btn primary block', onclick: (e) => go(e.currentTarget) }, 'Continue'));
    });
    const ov = document.querySelector('.overlay:last-of-type');
    new MutationObserver((_, o) => { if (!document.body.contains(ov) && !done) { done = true; o.disconnect(); resolve(false); } }).observe(document.body, { childList: true });
  });
}

function askPassphrase(message) {
  return new Promise((resolve) => {
    let done = false;
    const p = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Backup passphrase' });
    sheet('Encrypted backup', (close) => h('div', { class: 'stack' }, h('div', null, message), field('Passphrase', p),
      h('button', { class: 'btn primary block', onclick: () => { done = true; close(); resolve(p.value); } }, 'Unlock backup')));
    const ov = document.querySelector('.overlay:last-of-type');
    new MutationObserver((_, o) => { if (!document.body.contains(ov) && !done) { done = true; o.disconnect(); resolve(null); } }).observe(document.body, { childList: true });
  });
}

/** Shows exactly what a restore would do and waits for an explicit decision. Resolves true only when the user confirms. */
function previewRestore(v, sameAsDevice) {
  return new Promise((resolve) => {
    let done = false; const cur = ctx.store.data;
    sheet('Restore preview', (close) => {
      const rows = COLLECTIONS.map(([k, label]) => [label, v.info.counts[k] ?? 0, Array.isArray(cur[k]) ? cur[k].length : 0]).filter(([, a, b]) => a || b);
      const ack = h('input', { type: 'checkbox' }), go = h('button', { class: 'btn danger block', disabled: true, onclick: () => { done = true; close(); resolve(true); } }, 'Replace data with this backup');
      ack.addEventListener('change', () => { go.disabled = !ack.checked; });
      return h('div', { class: 'stack' },
        h('div', { class: 'card flat stack sm' }, h('div', null, h('b', null, 'Backup of ' + v.info.user)), h('div', { class: 'small muted' }, `Made ${v.info.exportedAt ? fdatetime(v.info.exportedAt) : 'at an unknown time'} · file format ${v.info.format} · data schema ${v.info.schemaVersion}${v.info.schemaVersion < 2 ? ' (older, will be upgraded safely)' : ''}`),
          v.info.firstDate ? h('div', { class: 'small muted' }, `Transactions from ${fdate(v.info.firstDate)} to ${fdate(v.info.lastDate)}`) : null),
        h('table', { class: 'table', style: { width: '100%' } }, h('thead', null, h('tr', null, h('th', null, 'Records'), h('th', { class: 'n' }, 'In backup'), h('th', { class: 'n' }, 'On this device now'))),
          h('tbody', null, rows.map(([l, a, b]) => h('tr', null, h('td', null, l), h('td', { class: 'n' }, String(a)), h('td', { class: 'n' }, String(b)))))),
        ...v.warnings.map((w) => h('div', { class: 'alert warn' }, '⚠ ' + w)),
        sameAsDevice ? h('div', { class: 'alert' }, 'This backup is identical to the data already on this device. There is nothing to restore.') : h('div', { class: 'alert warn' }, `Restoring replaces ALL data on this device (${cur.txns.length} transaction${cur.txns.length === 1 ? '' : 's'} now) with the backup. After restoring, sign in with the PIN you had when the backup was made.`),
        sameAsDevice ? h('button', { class: 'btn block', onclick: () => { done = true; close(); resolve(false); } }, 'Close') : h('div', { class: 'stack sm' }, h('label', { class: 'check' }, ack, 'I understand this replaces the data on this device'), go,
          h('button', { class: 'btn block', onclick: () => { done = true; close(); resolve(false); } }, 'Cancel')));
    }, { wide: true });
    const ov = document.querySelector('.overlay:last-of-type');
    new MutationObserver((_, o) => { if (!document.body.contains(ov) && !done) { done = true; o.disconnect(); resolve(false); } }).observe(document.body, { childList: true });
  });
}

/** Reads, decrypts (asking for the passphrase), validates and previews a backup; replaces the data only after an explicit confirmation. */
export async function restoreFromText(text) {
  const parsed = parseBackupText(text); let obj = parsed.file;
  if (parsed.encrypted) {
    let msg = 'This backup is encrypted. Enter the passphrase that was used to create it.';
    for (let attempt = 0; ; attempt++) {
      const pass = await askPassphrase(msg); if (pass == null) return false;
      try { obj = await decryptBackup(parsed.file, pass); break; } catch (e) { if (attempt >= 4) throw e; msg = e.message + ' Try again.'; }
    }
  }
  const v = validateBackup(obj);
  const same = (await fingerprint(v.data)) === (await fingerprint(ctx.store.data)) && ctx.auth.hasProfile();
  if (!(await previewRestore(v, same)) || same) return false;
  await ctx.store.replaceAll(v.data); ctx.auth.logout();
  return true;
}

/** Lets the user pick a backup file; the flow (proof of ownership -> decrypt -> validate -> preview -> confirm -> restore) is in restoreFromText. */
export function restoreBackup() {
  const input = h('input', { type: 'file', accept: 'application/json,.json', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const file = input.files[0]; input.remove(); if (!file) return;
    try {
      if (ctx.auth.hasProfile() && ctx.auth.resolve(false) !== 'active' && !(await proveOwner())) return;   // protects existing data from an unauthorised restore
      if (await restoreFromText(await file.text())) { toast('Backup restored. Sign in with your old PIN.', 'ok'); setTimeout(() => location.reload(), 900); }
    } catch (e) { toast(e.message || 'Could not read the backup file', 'err'); }
  });
  document.body.append(input); input.click();
}

/**
 * Saves the recovery code as a small text file in a place the USER chooses: the "Save as" dialog where the browser has one, otherwise the
 * share sheet (Files, Drive, email...) on phones, otherwise a normal download. Resolves true when a file was handed over.
 */
export async function saveRecoveryFile(code, username) {
  const text = ['Artha - recovery code', '', 'Username: ' + username, 'Recovery code: ' + code, 'Created: ' + fdate(ctx.clock.today()), '',
    'Keep this file private and somewhere safe (not on this phone only).', 'With this code you can reset a forgotten PIN and restore a backup on this device.', 'It works once: after it is used, Artha shows a new code.', ''].join('\r\n');
  const name = 'artha-recovery-code.txt', blob = new Blob([text], { type: 'text/plain' });
  try {
    if (window.showSaveFilePicker) {
      const handle = await showSaveFilePicker({ suggestedName: name, types: [{ description: 'Text file', accept: { 'text/plain': ['.txt'] } }] });
      const w = await handle.createWritable(); await w.write(blob); await w.close(); return true;
    }
    const file = new File([blob], name, { type: 'text/plain' });
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Artha recovery code' }); return true; }
  } catch (e) { if (e?.name === 'AbortError') return false; /* otherwise fall back to a download */ }
  saveBlob(blob, name); return true;
}

// ======================================================================================================================
// Backup folder + daily backup
// Desktop Chrome / Edge: the user picks a folder once ("Artha Backups"); on the first sign-in of each day Artha overwrites
// artha-backup-latest.json there with the latest data. Browsers do not allow silent writes anywhere else, so on phones (and other
// browsers) the dashboard asks once a day and hands a dated file to the share sheet / Downloads.
// ======================================================================================================================
/** Lets the user pick where backups go; Artha creates (or reuses) a sub-folder called "Artha Backups" inside it. */
export async function chooseBackupFolder() {
  if (!folderSupported()) throw new Error('This browser cannot write to a folder. Artha will remind you daily and use the share sheet / Downloads instead.');
  const parent = await showDirectoryPicker({ id: 'artha-backups', mode: 'readwrite', startIn: 'documents' });
  const dir = await parent.getDirectoryHandle('Artha Backups', { create: true });
  await setFolder(dir);
  return dir;
}

async function ensurePermission(dir, ask) {
  const opts = { mode: 'readwrite' };
  if ((await dir.queryPermission?.(opts)) === 'granted') return true;
  if (!ask) return false;
  try { return (await dir.requestPermission?.(opts)) === 'granted'; } catch { return false; }   // needs a tap/click; otherwise the browser refuses
}

/** Overwrites artha-backup-latest.json in the chosen folder with the latest data. Returns 'saved' | 'permission' | 'none'. */
export async function writeBackupToFolder({ ask = true, dir } = {}) {
  dir ||= await getFolder();
  if (!dir) return 'none';
  if (!(await ensurePermission(dir, ask))) return 'permission';
  const text = await backupText();
  const file = await dir.getFileHandle(FILE_LATEST, { create: true });
  const w = await file.createWritable();
  try { await w.write(text); } finally { await w.close(); }
  markDone();
  return 'saved';
}

/** One-tap backup: to the chosen folder when there is one, otherwise a dated file through the share sheet / Downloads. Must run from a tap. */
export async function backupNow() {
  if (await getFolder()) {
    const r = await writeBackupToFolder({ ask: true });
    if (r === 'saved') { toast('Backup saved to your Artha Backups folder', 'ok'); return 'folder'; }
    toast('Artha needs your permission to use the backup folder. Tap Back up now again and choose Allow.', 'err'); return 'permission';
  }
  const text = await backupText(), encrypted = JSON.parse(text).encrypted === true;
  const name = `artha-backup-${ctx.clock.today()}${encrypted ? '-encrypted' : ''}.json`, blob = new Blob([text], { type: 'application/json' }), file = new File([blob], name, { type: 'application/json' });
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Artha backup' }); markDone(); toast('Backup saved', 'ok'); return 'share'; }
  } catch (e) { if (e?.name === 'AbortError') return 'cancelled'; }
  saveBlob(blob, name); markDone(); toast('Backup downloaded to your Downloads folder', 'ok'); return 'download';
}

/** First sign-in of the day: silently refresh the folder backup (only possible when a folder was chosen and permission is still granted). */
export async function dailyAutoBackup() {
  if (!backupDue()) return 'not-due';
  if (!(await getFolder())) return 'no-folder';
  const r = await writeBackupToFolder({ ask: true }).catch(() => 'permission');
  if (r === 'saved') toast('Daily backup saved to your Artha Backups folder', 'ok');
  return r;
}
