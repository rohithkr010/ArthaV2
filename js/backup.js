// Backup & restore of everything stored on this device (also reachable from the sign-in screens, so a signed-out user can get back in).
import { h, fdate } from './util.js';
import { toast, confirmDialog, sheet, field } from './ui.js';
import { ctx } from './local/app.js';
import { saveBlob } from './api.js';

export function exportBackup() {
  const name = `artha-backup-${ctx.clock.today()}${ctx.demo ? '-demo' : ''}.json`;
  saveBlob(new Blob([JSON.stringify({ app: 'artha', format: 1, exportedAt: new Date().toISOString(), data: ctx.store.data }, null, 1)], { type: 'application/json' }), name);
  toast('Backup downloaded', 'ok');
}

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
/** Lets the user pick a backup file and replaces ALL data on this device with it, then reloads (the backup's PIN is used to sign in). */
export function restoreBackup() {
  const input = h('input', { type: 'file', accept: 'application/json,.json', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const file = input.files[0]; input.remove(); if (!file) return;
    try {
      const j = JSON.parse(await file.text()), d = j?.data;
      if (j?.app !== 'artha' || !d || !Array.isArray(d.txns) || !Array.isArray(d.categories) || !Array.isArray(d.paymentMethods) || !d.auth) throw new Error('This is not an Artha backup file.');
      if (ctx.auth.hasProfile() && ctx.auth.resolve(false) !== 'active' && !(await proveOwner())) return;   // protects existing data from an unauthorised restore
      const hasData = ctx.auth.hasProfile() || ctx.store.data.txns.length > 0;
      if (hasData && !(await confirmDialog('Replace ALL data on this device with the backup? The data currently on this device will be lost. After restoring, sign in with the PIN you had when the backup was made.', { danger: true, okLabel: 'Restore backup', title: 'Restore backup' }))) return;
      await ctx.store.replaceAll(d); ctx.auth.logout();
      toast('Backup restored. Sign in with your old PIN.', 'ok'); setTimeout(() => location.reload(), 900);
    } catch (e) { toast(e.message || 'Could not read the backup file', 'err'); }
  });
  document.body.append(input); input.click();
}

/**
 * Saves the recovery code as a small text file in a place the USER chooses: the "Save as" dialog where the browser has one, otherwise the
 * share sheet (Files, Drive, email…) on phones, otherwise a normal download. Resolves true when a file was handed over.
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
export const FILE_LATEST = 'artha-backup-latest.json';
const keyLast = () => 'artha.lastBackup.' + ctx.store.name, keySkip = () => 'artha.backupSkip.' + ctx.store.name;

export const folderSupported = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;
export const lastBackupDate = () => localStorage.getItem(keyLast());
export const backupDue = () => !ctx.demo && ctx.auth.hasProfile() && lastBackupDate() !== ctx.clock.today();
export const backupSkippedToday = () => localStorage.getItem(keySkip()) === ctx.clock.today();
export const skipBackupToday = () => localStorage.setItem(keySkip(), ctx.clock.today());
const markDone = () => localStorage.setItem(keyLast(), ctx.clock.today());

export function backupJson() { return JSON.stringify({ app: 'artha', format: 1, exportedAt: new Date().toISOString(), data: ctx.store.data }, null, 1); }

// the chosen folder handle is kept in a tiny separate IndexedDB (a handle cannot live in the JSON store)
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
  const file = await dir.getFileHandle(FILE_LATEST, { create: true });
  const w = await file.createWritable();
  try { await w.write(backupJson()); } finally { await w.close(); }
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
  const name = `artha-backup-${ctx.clock.today()}.json`, blob = new Blob([backupJson()], { type: 'application/json' }), file = new File([blob], name, { type: 'application/json' });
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
