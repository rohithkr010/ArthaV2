// Turning on encryption for an existing account, regenerating the recovery code, and the one-time prompt shown to unencrypted accounts.
import { h } from '../util.js';
import { get, post } from '../api.js';
import { sheet, field, toast, fail } from '../ui.js';
import { ctx } from '../local/app.js';
import { saveRecoveryFile, backupNow } from '../backup.js';

const snoozeKey = () => 'artha.encSnooze.' + ctx.store.name;

/** Two steps: confirm with the PIN, then save a NEW recovery code (required) before the data is encrypted. */
export function openEnableEncryption(onDone) {
  sheet('Encrypt your data', (close) => {
    const pin = h('input', { type: 'password', inputmode: 'numeric', maxlength: 8, autocomplete: 'current-password', placeholder: 'Your PIN' }), msg = h('div', { class: 'alert err hidden', role: 'alert' });
    const box = h('div', { class: 'stack' });
    const step1 = () => box.replaceChildren(
      h('div', null, 'Artha can lock your stored data with AES-256-GCM encryption, so it cannot be read from this device\u2019s storage without your PIN or recovery code.'),
      h('div', { class: 'alert warn' }, 'To do this safely Artha creates a NEW recovery code (the old one stops working) and verifies that everything can be decrypted before replacing any stored data. If you later lose your PIN, your recovery code AND your backups, the data cannot be recovered.'),
      h('button', { class: 'btn', onclick: async (e) => { e.currentTarget.disabled = true; try { await backupNow(); } catch (er) { fail(er); } e.currentTarget.disabled = false; } }, '\uD83D\uDCBE Back up first (recommended)'),
      field('Confirm with your PIN', pin), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        msg.classList.add('hidden'); if (!pin.value) { msg.textContent = 'Enter your PIN.'; msg.classList.remove('hidden'); return; }
        e.currentTarget.disabled = true;
        try { const r = await post('/auth/encryption/prepare'); step2(r.recoveryCode); } catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; }
      } }, 'Continue'), h('button', { class: 'btn block', onclick: () => { localStorage.setItem(snoozeKey(), String(Date.now() + 3 * 86400000)); close(); } }, 'Not now'));
    const step2 = (code) => {
      let saved = false;
      const go = h('button', { class: 'btn primary block', disabled: true, onclick: async (e) => {
        if (!saved) return; e.currentTarget.disabled = true; msg.classList.add('hidden');
        try { await post('/auth/encryption/enable', { pin: pin.value, recoveryCode: code }); toast('Your data is now encrypted', 'ok'); close(); onDone?.(); }
        catch (er) { msg.textContent = er.message; msg.classList.remove('hidden'); e.currentTarget.disabled = false; if (er.code === 'invalid_pin') step1(); }
      } }, 'Encrypt my data');
      const save = h('button', { class: 'btn primary block', onclick: async () => { if (await saveRecoveryFile(code, ctx.auth.rec.username)) { saved = true; go.disabled = false; save.textContent = '\u2714 Recovery code file saved'; save.classList.remove('primary'); } } }, '\u2B07 Save the new recovery code as a file');
      box.replaceChildren(h('h3', null, 'Save your new recovery code'), h('div', { class: 'code' }, code), save, h('div', { class: 'small muted' }, 'Saving the file is required. Keep it somewhere other than this device too.'), msg, go);
    };
    step1(); return box;
  });
}

/** Shown once after sign-in to accounts whose data is not encrypted yet (existing accounts, or after restoring a backup). */
export function maybePromptEncryption() {
  if (ctx.demo || !ctx.auth.hasProfile() || ctx.store.encrypted) return;
  if (Number(localStorage.getItem(snoozeKey()) || 0) > Date.now()) return;
  setTimeout(() => { if (!ctx.store.encrypted && !document.querySelector('.overlay')) openEnableEncryption(() => location.reload()); }, 1200);
}

export function openRegenerateRecovery() {
  sheet('New recovery code', (close) => {
    const pin = h('input', { type: 'password', inputmode: 'numeric', maxlength: 8, placeholder: 'Your PIN' }), msg = h('div', { class: 'alert err hidden', role: 'alert' }), box = h('div', { class: 'stack' });
    box.append(h('div', { class: 'alert warn' }, 'The current recovery code stops working as soon as a new one is created. Save the new one before you close this window.'), field('Confirm with your PIN', pin), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        e.currentTarget.disabled = true;
        try { const r = await post('/auth/recovery/regenerate', { pin: pin.value }); const save = h('button', { class: 'btn primary block', onclick: async () => { if (await saveRecoveryFile(r.recoveryCode, ctx.auth.rec.username)) { save.textContent = '\u2714 Saved'; done.disabled = false; } } }, '\u2B07 Save as a file');
          const done = h('button', { class: 'btn block', disabled: true, onclick: close }, 'Done'); box.replaceChildren(h('div', { class: 'code' }, r.recoveryCode), save, done); }
        catch (er) { if (!er.handled) { msg.textContent = er.message; msg.classList.remove('hidden'); } e.currentTarget.disabled = false; }
      } }, 'Create new code'));
    return box;
  });
}