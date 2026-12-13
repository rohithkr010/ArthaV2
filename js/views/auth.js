import { h } from '../util.js';
import { get, post } from '../api.js';
import { field, toast } from '../ui.js';
import { biometricSupported, unlockWithBiometric } from '../webauthn.js';

/** Fingerprint / face button. Shown on EVERY screen that asks for the PIN (sign-in after a restart AND the lock screen) once a credential is registered. */
function biometricRow(status, onUnlocked) {
  const row = h('div', { class: 'stack sm' });
  const btn = h('button', { class: 'btn block', onclick: async (e) => {
    e.currentTarget.disabled = true;
    try { await unlockWithBiometric(); onUnlocked(); } catch (er) { toast(er.message || 'Biometric unlock failed. Use your PIN.', er.code === 'cancelled' ? '' : 'err'); } finally { btn.disabled = false; }
  } }, '\uD83D\uDD10 Unlock with fingerprint / face');
  (async () => { if (status.biometricAvailable && await biometricSupported()) row.append(btn); })();
  return row;
}
import { validatePin } from '../local/auth.js';
import { ctx } from '../local/app.js';
import { restoreBackup, saveRecoveryFile } from '../backup.js';
const restoreBtn = () => (ctx.demo ? null : h('button', { class: 'btn ghost', onclick: restoreBackup }, '⬆ Restore from backup'));

/** PIN entry with dots and a numeric keypad; also accepts the physical keyboard. */
export function pinPad({ onSubmit, min = 4, max = 8, label = '', autoLength = null }) {
  let pin = '', locked = false;
  const dots = h('div', { class: 'dots', 'aria-live': 'polite' });
  const msg = h('div', { class: 'small neg', role: 'alert', style: { minHeight: '18px' } });
  const draw = () => { dots.replaceChildren(...Array.from({ length: Math.max(autoLength || min, pin.length) }, (_, i) => h('i', { class: i < pin.length ? 'f' : '' }))); dots.setAttribute('aria-label', `${pin.length} digits entered`); };
  const press = (d) => { if (locked || pin.length >= max) return; pin += d; msg.textContent = ''; draw(); if (autoLength && pin.length === autoLength) setTimeout(submit, 120); };   // signs in by itself once the PIN is complete
  const back = () => { pin = pin.slice(0, -1); draw(); };
  const submit = async () => {
    if (pin.length < min) { msg.textContent = `Enter at least ${min} digits`; return; }
    locked = true;
    try { await onSubmit(pin); } catch (e) { pad.classList.remove('shake'); void pad.offsetWidth; pad.classList.add('shake'); msg.textContent = e.message || 'Incorrect PIN'; }
    pin = ''; draw(); locked = false;
  };
  const key = (t, fn, aria) => h('button', { type: 'button', onclick: fn, 'aria-label': aria || t }, t);
  const pad = h('div', { class: 'stack' }, label && h('div', { class: 'muted' }, label), dots, msg,
    h('div', { class: 'keypad' }, ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => key(String(n), () => press(String(n)))), key('⌫', back, 'Delete'), key('0', () => press('0')), key('✓', submit, 'Confirm PIN')));
  const onKey = (e) => { if (!pad.isConnected) return document.removeEventListener('keydown', onKey); if (/^(input|textarea|select)$/i.test(e.target.tagName)) return; if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') back(); else if (e.key === 'Enter') submit(); };
  document.addEventListener('keydown', onKey); draw();
  return { el: pad, error: (m) => { msg.textContent = m; } };
}

const logo = () => h('div', { class: 'logo', 'aria-hidden': 'true' }, '₹');

export function renderSetup(root, done) {
  const username = h('input', { type: 'text', autocomplete: 'username', maxlength: 32, placeholder: 'e.g. rohit' });
  const display = h('input', { type: 'text', maxlength: 60, placeholder: 'Your name' });
  const box = h('div', { class: 'box' });
  const step1 = () => {
    box.replaceChildren(logo(), h('h1', null, 'Welcome to Artha'), h('p', { class: 'muted' }, 'Create your private finance account. Your data stays on this device, protected by a PIN.'),
      h('div', { class: 'stack', style: { textAlign: 'left' } }, field('Display name', display), field('Username', username, { hint: '3–32 letters, digits, dot, dash or underscore' }),
        h('button', { class: 'btn primary block', onclick: () => { if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username.value.trim())) return toast('Choose a valid username', 'err'); step2(); } }, 'Continue')));
  };
  const step2 = () => {
    // weak PINs (repeated digits, sequences) are rejected HERE, on the create-PIN screen, before asking to confirm
    const p = pinPad({ label: 'Create a 4–8 digit PIN', onSubmit: async (pin) => { const why = validatePin(pin); if (why) throw new Error(why); step3(pin); } });
    box.replaceChildren(logo(), h('h1', null, 'Create your PIN'), p.el, h('button', { class: 'btn ghost', onclick: step1 }, '← Back'));
  };
  const step3 = (first) => {
    const p = pinPad({ label: 'Confirm your PIN', autoLength: first.length, onSubmit: async (pin) => {
      if (pin !== first) throw new Error('The PINs do not match. Try again, or go back to choose a new PIN.');
      const r = await post('/auth/prepare-register');   // the account is NOT created yet: the user must save the recovery code first
      step4(r.recoveryCode, pin);
    } });
    box.replaceChildren(logo(), h('h1', null, 'Confirm your PIN'), p.el, h('button', { class: 'btn ghost', onclick: step2 }, '← Back — choose a different PIN'));
  };
  const step4 = (code, pin) => {
    let saved = false;
    const msg = h('div', { class: 'alert err hidden', role: 'alert' });
    const go = h('button', { class: 'btn primary block', disabled: true, onclick: async (e) => {
      if (!saved) return; e.currentTarget.disabled = true;
      try { await post('/auth/register', { username: username.value.trim(), displayName: display.value.trim(), pin, recoveryCode: code }); done(); }
      catch (er) { msg.textContent = er.message; msg.classList.remove('hidden'); e.currentTarget.disabled = false; }
    } }, 'Create my account');
    const saveBtn = h('button', { class: 'btn primary block', onclick: async () => {
      if (await saveRecoveryFile(code, username.value.trim())) { saved = true; go.disabled = false; saveBtn.textContent = '\u2714 Recovery code file saved'; saveBtn.classList.remove('primary'); toast('Recovery code file saved', 'ok'); }
    } }, '\u2B07 Save recovery code as a file');
    box.replaceChildren(logo(), h('h1', null, 'Save your recovery code'),
      h('p', { class: 'muted' }, 'If you forget your PIN, this one-time code is the only way back in. Saving it is required: your account is created only after you save the file.'),
      h('div', { class: 'code', 'aria-label': 'Recovery code' }, code), saveBtn,
      h('div', { class: 'small muted' }, 'Choose where to keep it (your phone\u2019s Files, Google Drive, email to yourself\u2026). Store it somewhere other than this device too.'),
      h('button', { class: 'btn block', onclick: () => navigator.clipboard?.writeText(code).then(() => toast('Copied', 'ok')) }, 'Copy code'),
      msg, go, h('div', { class: 'small muted' }, 'The button above unlocks after the file has been saved.'));
  };  box.append(h('div', { class: 'stack sm', style: { marginTop: '14px' } }, restoreBtn(), h('a', { href: '?demo', class: 'muted small' }, 'Just looking? Try it with demo data')));
  step1(); root.replaceChildren(h('div', { class: 'auth' }, box));
}

export function renderLogin(root, status, done) {
  const { demo, localUser, user, pinLength } = status;
  if (localUser && user) localStorage.setItem('artha.user', user.username);
  const username = h('input', { type: 'text', autocomplete: 'username', value: localStorage.getItem('artha.user') || (demo ? 'demo' : ''), placeholder: 'Username', maxlength: 32, 'aria-label': 'Username' });
  const box = h('div', { class: 'box' });
  const show = () => {
    const p = pinPad({ onSubmit: async (pin) => {
      if (!username.value.trim()) throw new Error('Enter your username');
      await post('/auth/login', { username: username.value.trim(), pin });
      localStorage.setItem('artha.user', username.value.trim()); done();
    }, autoLength: pinLength });
    if (!pinLength) p.el.append(h('div', { class: 'small muted' }, 'Tip: sign in once with the \u2713 button. After that Artha signs you in automatically as soon as the last digit is entered.'));
    box.replaceChildren(logo(), h('h1', null, 'Sign in'), demo && h('div', { class: 'alert warn' }, 'Demo mode · username "demo", PIN 246810. This is sample data in a separate database.'),
      h('div', { style: { textAlign: 'left' } }, localUser ? null : field('Username', username)), p.el, biometricRow(status, done),
      h('button', { class: 'btn ghost', onclick: recover }, 'Forgot PIN? Use recovery code'), restoreBtn());
  };
  const recover = () => {
    const user = h('input', { type: 'text', value: username.value, placeholder: 'Username' }), code = h('input', { type: 'text', placeholder: 'XXXX-XXXX-XXXX-XXXX', autocapitalize: 'characters' });
    const p1 = h('input', { type: 'password', inputmode: 'numeric', maxlength: 8, placeholder: 'New PIN (4–8 digits)', autocomplete: 'new-password' }), p2 = h('input', { type: 'password', inputmode: 'numeric', maxlength: 8, placeholder: 'Repeat new PIN', autocomplete: 'new-password' });
    const msg = h('div', { class: 'alert err hidden' });
    box.replaceChildren(logo(), h('h1', null, 'Reset PIN'), h('div', { class: 'stack', style: { textAlign: 'left' } }, field('Username', user), field('Recovery code', code), field('New PIN', p1), field('Confirm new PIN', p2), msg,
      h('button', { class: 'btn primary block', onclick: async (e) => {
        msg.classList.add('hidden');
        if (p1.value !== p2.value) { msg.textContent = 'PINs do not match.'; msg.classList.remove('hidden'); return; }
        e.currentTarget.disabled = true;
        try { const r = await post('/auth/recover', { username: user.value.trim(), recoveryCode: code.value, newPin: p1.value }); fresh(r.recoveryCode); }
        catch (er) { msg.textContent = er.message; msg.classList.remove('hidden'); e.currentTarget.disabled = false; }
      } }, 'Reset PIN'), h('button', { class: 'btn ghost', onclick: show }, 'Back to sign in')));
  };
  const fresh = (c) => box.replaceChildren(logo(), h('h1', null, 'PIN reset'), h('p', { class: 'muted' }, 'Your old recovery code no longer works. Save this new one:'), h('div', { class: 'code' }, c), h('button', { class: 'btn block', onclick: async () => { if (await saveRecoveryFile(c, (localStorage.getItem('artha.user') || username.value).trim())) toast('Recovery code file saved', 'ok'); } }, '⬇ Save recovery code as a file'), h('button', { class: 'btn primary block', onclick: show }, 'Continue to sign in'));
  show(); root.replaceChildren(h('div', { class: 'auth' }, box));
}

/** Full-screen lock overlay. Resolves nothing: calls onUnlocked after a verified PIN or biometric. */
export async function renderLock(root, status, { onUnlocked, onLogout }) {
  const box = h('div', { class: 'box' });
  const p = pinPad({ label: 'Enter your PIN to unlock', autoLength: status.pinLength, onSubmit: async (pin) => { await post('/auth/unlock', { pin }); onUnlocked(); } });
  if (!status.pinLength) p.el.append(h('div', { class: 'small muted' }, 'Tip: unlock once with the \u2713 button. After that Artha unlocks automatically as soon as the last digit is entered.'));
  box.append(logo(), h('h1', null, 'Artha is locked'), h('div', { class: 'muted' }, status.user?.displayName || ''), p.el, biometricRow(status, onUnlocked), h('button', { class: 'btn ghost', onclick: onLogout }, 'Sign out'));
  root.replaceChildren(h('div', { class: 'auth' }, box));
}
