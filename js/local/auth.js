// App lock for a serverless, on-device app. The PIN is never stored: only a salted PBKDF2-SHA256 hash (210k iterations).
// Lockout, inactivity auto-lock, manual lock, PIN change and one-time recovery code all work like the server edition. Biometric unlock
// uses real WebAuthn (a platform authenticator) and verifies the authenticator's signature locally against the stored public key.
// NOTE: without a server this is an app-level lock; the data itself sits in this browser's storage (protected by the device).
import { fail, bad } from '../core/errors.js';
import { wrapDek, unwrapDek, wrapDekPrf, unwrapDekPrf, Vault, VaultError } from './vault.js';

export const MAX_FAILURES = 5, TIMEOUT_CHOICES = [15, 60, 300, 900, 1800], DEFAULT_TIMEOUT = 300, ITER = 210_000;
const enc = new TextEncoder();
const b64 = (buf) => { let s = ''; for (const x of new Uint8Array(buf)) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64u = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));

export function validatePin(pin) {
  if (typeof pin !== 'string' || !/^[0-9]{4,8}$/.test(pin)) return 'PIN must be 4 to 8 digits.';
  if (new Set(pin).size === 1) return 'PIN is too easy to guess (repeated digit).';
  if ('01234567890'.includes(pin) || '09876543210'.includes(pin)) return 'PIN is too easy to guess (sequence).';
  return null;
}
async function hash(secret, saltBytes, iterations = ITER) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations }, key, 256));
}
const norm = (s) => String(s ?? '').replace(/[-\s]/g, '').toUpperCase();
const canon = (s) => norm(s).match(/.{1,4}/g)?.join('-') ?? '';       // XXXX-XXXX-XXXX-XXXX, however the user typed it
export function newRecoveryCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const r = crypto.getRandomValues(new Uint8Array(16));
  const chars = [...r].map((x) => alphabet[x % alphabet.length]);
  return [0, 1, 2, 3].map((g) => chars.slice(g * 4, g * 4 + 4).join('')).join('-');
}
const ctEq = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

export class Auth {
  constructor(store, clock = { now: () => Date.now() }, opts = {}) {
    this.store = store; this.clock = clock; this.demo = !!opts.demo;
    this.session = { state: 'none', lastActivity: 0 }; // 'none' | 'locked' | 'active'  (in memory only: reopening the app always asks for the PIN)
  }
  get rec() { return this.store.data.auth; }
  hasProfile() { return !!this.rec; }
  timeoutSeconds() { return this.store.data.settings.lockTimeoutSeconds ?? DEFAULT_TIMEOUT; }

  /** Applies the inactivity timeout and refreshes activity. Returns the current state. */
  resolve(touch) {
    const s = this.session;
    if (s.state === 'active') {
      if (this.clock.now() - s.lastActivity > this.timeoutSeconds() * 1000) s.state = 'locked';
      else if (touch) s.lastActivity = this.clock.now();
    }
    return s.state;
  }
  user() { return this.rec ? { username: this.rec.username, displayName: this.rec.displayName } : null; }
  status() {
    const state = this.resolve(false);
    return { setupRequired: !this.hasProfile(), demo: this.demo, registrationOpen: !this.hasProfile(), state, user: this.user(), localUser: true,
      biometricAvailable: !!this.rec?.credentials?.length, lockTimeoutSeconds: this.timeoutSeconds(), pinLength: this.rec?.pinLength ?? null, encrypted: this.store.encrypted };
  }

  async register(username, displayName, pin, givenCode) {
    if (this.hasProfile()) throw fail(403, 'registration_closed', 'An account already exists on this device.');
    username = (username ?? '').trim();
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) throw bad('Username must be 3-32 letters, digits, dot, dash or underscore.');
    const e = validatePin(pin); if (e) throw bad(e);
    // the sign-up screen creates the code first and makes the user save it; only then is the account created with that exact code
    const code = /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(givenCode ?? '') ? givenCode : newRecoveryCode(), salt = crypto.getRandomValues(new Uint8Array(16)), rsalt = crypto.getRandomValues(new Uint8Array(16));
    const rec = { username, displayName: (displayName ?? '').trim().slice(0, 60) || username, salt: b64(salt), hash: await hash(pin, salt), iter: ITER, rsalt: b64(rsalt), rhash: await hash(norm(code), rsalt), failed: 0, lockedUntil: 0, credentials: [], pinLength: pin.length, createdAt: new Date().toISOString() };
    await this.store.mutate((d) => { d.auth = rec; });
    if (!this.demo) await this.store.enableEncryption({ pin, recoveryCode: canon(code) });   // new accounts are encrypted from the very first record
    return { recoveryCode: code, seeded: false };
  }

  async verify(secret, recovery) {
    const r = this.rec;
    if (r.lockedUntil > this.clock.now()) throw fail(429, 'pin_locked', `Too many wrong attempts. Try again in ${Math.ceil((r.lockedUntil - this.clock.now()) / 1000)} seconds.`);
    const ok = secret != null && ctEq(await hash(recovery ? norm(secret) : String(secret), unb64(recovery ? r.rsalt : r.salt), r.iter), recovery ? r.rhash : r.hash);
    if (ok) {
      const len = !recovery ? String(secret).length : null;
      if (r.failed || r.lockedUntil || (len && r.pinLength !== len)) await this.store.mutate((d) => { d.auth.failed = 0; d.auth.lockedUntil = 0; if (len) d.auth.pinLength = len; });
      return true;
    }
    const failed = r.failed + 1;
    const until = failed >= MAX_FAILURES ? this.clock.now() + Math.min(3600, 30 * (1 << Math.min(failed - MAX_FAILURES, 7))) * 1000 : 0;
    await this.store.mutate((d) => { d.auth.failed = failed; d.auth.lockedUntil = until; });
    return false;
  }

  /** Unwraps the data key with the PIN and decrypts the stored data. A no-op when encryption is off or the data is already unlocked. */
  async _unlockVaultWithPin(pin) {
    const s = this.store; if (!s.vaultMeta || !s.locked) return;
    try { await s.unlockWith(await Vault.from(await unwrapDek(s.vaultMeta.wrappers.pin, String(pin), 'pin'))); }
    catch (e) { throw e instanceof VaultError ? fail(500, 'vault_error', 'The encrypted data could not be unlocked with this PIN. Use your recovery code to reset it.') : e; }
  }
  async login(username, pin) {
    if (!this.hasProfile() || (username ?? '').trim() !== this.rec.username) { await hash(pin ?? '', new Uint8Array(16)); throw fail(401, 'invalid_credentials', 'Invalid username or PIN.'); }
    if (!(await this.verify(pin, false))) throw fail(401, 'invalid_credentials', 'Invalid username or PIN.');
    await this._unlockVaultWithPin(pin);
    this.session = { state: 'active', lastActivity: this.clock.now() };
    return { user: this.user() };
  }
  async unlock(pin) {
    if (this.session.state === 'none') throw fail(401, 'auth_required', 'Please sign in.');
    if (!(await this.verify(pin, false))) throw fail(401, 'invalid_pin', 'Incorrect PIN.');
    await this._unlockVaultWithPin(pin);
    this.session = { state: 'active', lastActivity: this.clock.now() };
  }
  lock() { if (this.session.state === 'active') this.session.state = 'locked'; }          // the app is covered; the key stays in memory so unlocking is instant
  logout() { this.session = { state: 'none', lastActivity: 0 }; this.store.lockVault(); }  // the key and the decrypted data leave memory

  async changePin(current, next) {
    const e = validatePin(next); if (e) throw bad(e);
    if (!(await this.verify(current, false))) throw fail(401, 'invalid_pin', 'Current PIN is incorrect.');
    const salt = crypto.getRandomValues(new Uint8Array(16)), h = await hash(next, salt), rec = { ...this.rec, salt: b64(salt), hash: h, iter: ITER, pinLength: next.length };
    if (this.store.vaultMeta && this.store.vault) {
      // the new PIN wrapper and the new PIN hash are written in ONE transaction, so they can never disagree
      const meta = { ...this.store.vaultMeta, wrappers: { ...this.store.vaultMeta.wrappers, pin: await wrapDek(this.store.vault.dekRaw, next, 'pin') } };
      await this.store.commitAuthAndVault(rec, meta);
    } else await this.store.mutate((d) => { d.auth = rec; });
  }
  /** Resets the PIN with the one-time recovery code, ends the session and issues a fresh recovery code. */
  async recover(username, code, newPin) {
    if (!this.hasProfile() || (username ?? '').trim() !== this.rec.username) { await hash(code ?? '', new Uint8Array(16)); throw fail(401, 'invalid_credentials', 'Invalid username or recovery code.'); }
    const e = validatePin(newPin); if (e) throw bad(e);
    if (!(await this.verify(code, true))) throw fail(401, 'invalid_credentials', 'Invalid username or recovery code.');
    const salt = crypto.getRandomValues(new Uint8Array(16)), rsalt = crypto.getRandomValues(new Uint8Array(16)), fresh = newRecoveryCode();
    const [h, rh] = [await hash(newPin, salt), await hash(norm(fresh), rsalt)];
    const rec = { ...this.rec, salt: b64(salt), hash: h, iter: ITER, rsalt: b64(rsalt), rhash: rh, pinLength: newPin.length };
    if (this.store.vaultMeta) {
      let dekRaw; try { dekRaw = await unwrapDek(this.store.vaultMeta.wrappers.recovery, canon(code), 'recovery'); } catch { throw fail(401, 'invalid_credentials', 'Invalid username or recovery code.'); }
      const meta = { ...this.store.vaultMeta, wrappers: { ...this.store.vaultMeta.wrappers, pin: await wrapDek(dekRaw, newPin, 'pin'), recovery: await wrapDek(dekRaw, canon(fresh), 'recovery') } };
      for (const c of rec.credentials || []) delete c.prf;     // authenticator wrappers belonged to the old session; biometric unlock is re-registered after the reset
      await this.store.commitAuthAndVault(rec, meta);
    } else await this.store.mutate((d) => { d.auth = rec; });
    this.logout(); return { recoveryCode: fresh };
  }

  // ---------- encryption at rest ----------
  /** Step 1 of turning encryption on for an existing account: a NEW recovery code is created (and must be saved) because the old one cannot be used to wrap the key. */
  async prepareEncryption() {
    if (this.session.state !== 'active') throw fail(423, 'locked', 'Unlock the app first.');
    if (this.store.vaultMeta) throw bad('Encryption is already on.', 'already');
    return { recoveryCode: newRecoveryCode() };
  }
  /** Step 2: verifies the PIN, then encrypts all stored data (verified before anything plaintext is replaced). */
  async enableEncryption(pin, code) {
    if (this.session.state !== 'active') throw fail(423, 'locked', 'Unlock the app first.');
    if (!/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(code ?? '')) throw bad('Missing recovery code.');
    if (!(await this.verify(pin, false))) throw fail(401, 'invalid_pin', 'Incorrect PIN.');
    const rsalt = crypto.getRandomValues(new Uint8Array(16)), rec = { ...this.rec, rsalt: b64(rsalt), rhash: await hash(norm(code), rsalt) };
    await this.store.enableEncryption({ pin, recoveryCode: canon(code), authAfter: rec });
    return { ok: true };
  }
  /** Issues a new recovery code (the old one stops working). With encryption on, the key wrapper is replaced atomically with the new code hash. */
  async regenerateRecoveryCode(pin) {
    if (this.session.state !== 'active') throw fail(423, 'locked', 'Unlock the app first.');
    if (!(await this.verify(pin, false))) throw fail(401, 'invalid_pin', 'Incorrect PIN.');
    const code = newRecoveryCode(), rsalt = crypto.getRandomValues(new Uint8Array(16)), rec = { ...this.rec, rsalt: b64(rsalt), rhash: await hash(norm(code), rsalt) };
    if (this.store.vaultMeta && this.store.vault) await this.store.commitAuthAndVault(rec, { ...this.store.vaultMeta, wrappers: { ...this.store.vaultMeta.wrappers, recovery: await wrapDek(this.store.vault.dekRaw, canon(code), 'recovery') } });
    else await this.store.mutate((d) => { d.auth = rec; });
    return { recoveryCode: code };
  }
  encryptionStatus() {
    const m = this.store.vaultMeta;
    return { enabled: !!m, cipher: m?.cipher ?? null, kdf: m ? `${m.kdf.name}, ${m.kdf.iterations.toLocaleString('en-IN')} iterations` : null, createdAt: m?.createdAt ?? null, hardwareBacked: !!this.rec?.credentials?.some((c) => c.prf) };
  }
  /** Demo seeding only: creates the profile without the interactive flow. */
  async createDirect(username, displayName, pin) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), rsalt = crypto.getRandomValues(new Uint8Array(16));
    const rec = { username, displayName, salt: b64(salt), hash: await hash(pin, salt), iter: ITER, rsalt: b64(rsalt), rhash: await hash(norm(newRecoveryCode()), rsalt), failed: 0, lockedUntil: 0, credentials: [], pinLength: pin.length, createdAt: new Date().toISOString() };
    await this.store.mutate((d) => { d.auth = rec; });
  }

  // ---------- biometric (WebAuthn platform authenticator) ----------
  listCredentials() { return (this.rec?.credentials || []).map((c, i) => ({ id: i + 1, name: c.name, createdAt: c.createdAt })); }
  async removeCredential(idx) { await this.store.mutate((d) => { d.auth.credentials.splice(idx - 1, 1); }); }

  async registerBiometric(name) {
    const challenge = crypto.getRandomValues(new Uint8Array(32)), uid = enc.encode(this.rec.username);
    const cred = await navigator.credentials.create({ publicKey: {
      challenge, rp: { name: 'Artha', id: location.hostname }, user: { id: uid, name: this.rec.username, displayName: this.rec.displayName },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, attestation: 'none', timeout: 60000,
      excludeCredentials: (this.rec.credentials || []).map((c) => ({ type: 'public-key', id: unb64u(c.id) })) } });
    const cd = JSON.parse(new TextDecoder().decode(cred.response.clientDataJSON));
    if (cd.type !== 'webauthn.create' || cd.challenge !== b64u(challenge) || cd.origin !== location.origin) throw bad('Biometric registration could not be verified.');
    const pk = cred.response.getPublicKey?.(), alg = cred.response.getPublicKeyAlgorithm?.();
    if (!pk || (alg !== -7 && alg !== -257)) throw bad('This device returned an unsupported biometric key type.');
    const credId = b64u(cred.rawId);
    await this.store.mutate((d) => { d.auth.credentials.push({ id: credId, name: (name || 'This device').slice(0, 40), publicKey: b64(pk), alg, createdAt: new Date().toISOString() }); });
    return { hardwareKey: await this._enrollPrf(credId) };
  }
  /**
   * If the authenticator supports the WebAuthn PRF extension, the data key is ALSO wrapped under a secret that only this authenticator can produce
   * (hardware-bound, needs the fingerprint / face). That lets biometric unlock open the encrypted data after an app restart without the PIN.
   * Authenticators without PRF still unlock the lock screen, but the PIN is needed once after each restart (documented limitation).
   */
  async _enrollPrf(credId) {
  if (!this.store.vaultMeta || !this.store.vault) return false;

  try {
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const challenge = crypto.getRandomValues(new Uint8Array(32));

    const a = await navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: location.hostname,
        userVerification: 'required',
        timeout: 60000,
        allowCredentials: [
          {
            type: 'public-key',
            id: unb64u(credId)
          }
        ],
        extensions: {
          prf: {
            eval: {
              first: salt
            }
          }
        }
      }
    });

    const prf = a.getClientExtensionResults?.().prf;
    const out = prf?.results?.first;

    if (!out) {
      console.warn('[Artha PRF] No secret returned', {
        enabled: prf?.enabled ?? null,
        hasResults: !!prf?.results
      });
      return false;
    }

    const w = {
      salt: b64(salt),
      ...(await wrapDekPrf(
        this.store.vault.dekRaw,
        new Uint8Array(out)
      ))
    };

    await this.store.mutate((d) => {
      const c = d.auth.credentials.find(
        (x) => x.id === credId
      );

      if (c) c.prf = w;
    });

    return true;

  } catch (err) {
    console.warn('[Artha PRF] Enrollment failed', {
      name: err?.name ?? 'UnknownError',
      message: err?.message ?? 'No message'
    });

    return false;
  }
}

  async unlockWithBiometric() {
    const r = this.rec; if (!r?.credentials?.length) throw bad('Biometric unlock is not set up.', 'no_credentials');
    if (r.lockedUntil > this.clock.now()) throw fail(429, 'pin_locked', 'Too many wrong attempts. Try again later.');
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const prfCreds = r.credentials.filter((c) => c.prf), extensions = prfCreds.length ? { prf: { evalByCredential: Object.fromEntries(prfCreds.map((c) => [c.id, { first: unb64(c.prf.salt) }])) } } : undefined;
    const a = await navigator.credentials.get({ publicKey: { challenge, rpId: location.hostname, userVerification: 'required', timeout: 60000, allowCredentials: r.credentials.map((c) => ({ type: 'public-key', id: unb64u(c.id) })), ...(extensions ? { extensions } : {}) } });
    const cred = r.credentials.find((c) => c.id === b64u(a.rawId)); if (!cred) throw fail(401, 'invalid_credential', 'Unknown biometric credential.');
    const cd = JSON.parse(new TextDecoder().decode(a.response.clientDataJSON));
    if (cd.type !== 'webauthn.get' || cd.challenge !== b64u(challenge) || cd.origin !== location.origin) throw fail(401, 'webauthn_failed', 'Biometric check failed.');
    const authData = new Uint8Array(a.response.authenticatorData);
    const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(location.hostname)));
    if (!rpHash.every((x, i) => x === authData[i]) || !(authData[32] & 0x04)) throw fail(401, 'webauthn_failed', 'Biometric check failed (user verification missing).');
    const cdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', a.response.clientDataJSON));
    const signed = new Uint8Array(authData.length + 32); signed.set(authData); signed.set(cdHash, authData.length);
    const spki = unb64(cred.publicKey); let ok;
    if (cred.alg === -7) {
      const key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(new Uint8Array(a.response.signature)), signed);
    } else {
      const key = await crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, a.response.signature, signed);
    }
    if (!ok) throw fail(401, 'webauthn_failed', 'Biometric signature could not be verified.');
    if (this.store.locked) {      // fresh start with encrypted data: only a hardware-bound (PRF) secret can open it without the PIN
      const out = cred.prf ? a.getClientExtensionResults?.().prf?.results?.first : null;
      if (!out) throw fail(401, 'needs_pin', 'Your data is encrypted. Enter your PIN once after restarting Artha; fingerprint unlock works again after that.');
      try { await this.store.unlockWith(await Vault.from(await unwrapDekPrf(cred.prf, new Uint8Array(out)))); } catch (e) { throw e instanceof VaultError ? fail(401, 'needs_pin', 'The biometric key could not open your data. Use your PIN.') : e; }
    }
    this.session = { state: 'active', lastActivity: this.clock.now() };
  }
}

/** WebAuthn ECDSA signatures are ASN.1 DER; WebCrypto wants the raw r||s form. */
function derToRaw(der) {
  let o = 2; if (der[1] & 0x80) o += der[1] & 0x7f;
  const read = () => { o++; let len = der[o++]; let v = der.slice(o, o + len); o += len; while (v.length > 32 && v[0] === 0) v = v.slice(1); const out = new Uint8Array(32); out.set(v, 32 - v.length); return out; };
  const r = read(), s = read(); const raw = new Uint8Array(64); raw.set(r); raw.set(s, 32); return raw;
}
