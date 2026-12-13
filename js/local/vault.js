// Encryption primitives for data at rest. See SECURITY.md for the full design.
//   * every stored collection is encrypted with AES-256-GCM under a random Data Encryption Key (DEK);
//   * the DEK is never stored in the clear: it is stored WRAPPED (AES-GCM) under independent key-encryption keys derived from
//       - the PIN                (PBKDF2-SHA256, 600,000 iterations, per-wrapper random salt)
//       - the recovery code      (same KDF; 80 bits of entropy)
//       - optionally, the platform authenticator (WebAuthn PRF extension -> HKDF), which is hardware-bound
//   * each record carries its own random 96-bit IV and is bound to its name through the AES-GCM associated data, so records cannot be swapped or replayed.
const enc = new TextEncoder(), dec = new TextDecoder();
export const KDF_ITERATIONS = 600_000;
/** The iteration count used for NEW wrappers (each wrapper stores its own, so old ones keep working). Only the test-suite lowers this, to run faster. */
export const kdf = { iterations: KDF_ITERATIONS };
const b64 = (buf) => { let s = ''; for (const x of new Uint8Array(buf)) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export class VaultError extends Error { constructor(message, code = 'vault') { super(message); this.code = code; } }

export const generateDek = () => crypto.getRandomValues(new Uint8Array(32));

async function kekFromSecret(secret, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(String(secret)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function kekFromPrf(prfBytes) {
  const base = await crypto.subtle.importKey('raw', prfBytes, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('artha-dek-wrap-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const label = (what) => enc.encode('artha|wrap|' + what);

/** Wraps the DEK under a PIN / recovery code. */
export async function wrapDek(dekRaw, secret, what, iterations = kdf.iterations) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), key = await kekFromSecret(secret, salt, iterations);
  return { salt: b64(salt), iv: b64(iv), iter: iterations, ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: label(what) }, key, dekRaw)) };
}
export async function unwrapDek(w, secret, what) {
  try {
    const key = await kekFromSecret(secret, unb64(w.salt), w.iter);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(w.iv), additionalData: label(what) }, key, unb64(w.ct)));
  } catch { throw new VaultError('Could not unlock the encrypted data with that secret.', 'unwrap_failed'); }
}
/** Wraps the DEK under a secret derived by the authenticator (WebAuthn PRF output). */
export async function wrapDekPrf(dekRaw, prfBytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), key = await kekFromPrf(prfBytes);
  return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: label('prf') }, key, dekRaw)) };
}
export async function unwrapDekPrf(w, prfBytes) {
  try { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(w.iv), additionalData: label('prf') }, await kekFromPrf(prfBytes), unb64(w.ct))); }
  catch { throw new VaultError('The biometric key could not unlock the encrypted data.', 'unwrap_failed'); }
}

/** Holds the unwrapped DEK in memory (only while the app is unlocked) and encrypts / decrypts records. */
export class Vault {
  constructor(dekRaw, key) { this.dekRaw = dekRaw; this.key = key; }
  static async from(dekRaw) { return new Vault(dekRaw, await crypto.subtle.importKey('raw', dekRaw, 'AES-GCM', false, ['encrypt', 'decrypt'])); }
  aad(db, name) { return enc.encode(`artha|rec|${db}|${name}`); }
  async encrypt(db, name, value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return { __enc: 1, v: 1, iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: this.aad(db, name) }, this.key, enc.encode(JSON.stringify(value)))) };
  }
  async decrypt(db, name, env) {
    try { return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv), additionalData: this.aad(db, name) }, this.key, unb64(env.ct)))); }
    catch { throw new VaultError(`The stored data "${name}" could not be decrypted (wrong key or damaged data).`, 'decrypt_failed'); }
  }
}
export const isEnvelope = (v) => !!v && typeof v === 'object' && v.__enc === 1 && typeof v.ct === 'string';
