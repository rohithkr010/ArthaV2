// Real WebAuthn (platform authenticator: fingerprint / face / device screen lock). Nothing is simulated.
import { ctx } from './local/app.js';

export async function biometricSupported() {
  try { return !!(window.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())); } catch { return false; }
}

/** Turns browser WebAuthn errors into messages a person can act on. */
function friendly(e) {
  const err = new Error(e.message);
  if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') { err.message = 'Biometric check was cancelled or timed out. Use your PIN instead.'; err.code = 'cancelled'; }
  else if (e?.name === 'InvalidStateError') { err.message = 'This device is already registered for biometric unlock.'; err.code = 'already_registered'; }
  else if (e?.name === 'NotSupportedError' || e?.name === 'SecurityError') { err.message = 'Biometric unlock is not available here (it needs HTTPS and a fingerprint, face or screen lock set up on this device). Use your PIN.'; err.code = 'unsupported'; }
  else err.code = e?.code || 'error';
  return err;
}

export async function registerBiometric(name) {
  if (ctx.auth.resolve(true) !== 'active') throw new Error('Unlock the app first.');
  try { await ctx.auth.registerBiometric(name); } catch (e) { throw friendly(e); }
}
export async function unlockWithBiometric() { try { await ctx.auth.unlockWithBiometric(); } catch (e) { throw friendly(e); } }
/** Removes every registered credential, then registers this device again (use when biometric unlock stops working). */
export async function reRegisterBiometric(name) {
  for (const c of ctx.auth.listCredentials().reverse()) await ctx.auth.removeCredential(c.id);
  await registerBiometric(name);
}