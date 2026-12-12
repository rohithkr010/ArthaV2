// Real WebAuthn (platform authenticator: fingerprint / face / device screen lock). Nothing is simulated.
import { ctx } from './local/app.js';

export async function biometricSupported() {
  try { return !!(window.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())); } catch { return false; }
}
export async function registerBiometric(name) {
  if (ctx.auth.resolve(true) !== 'active') throw new Error('Unlock the app first.');
  await ctx.auth.registerBiometric(name);
}
export async function unlockWithBiometric() { await ctx.auth.unlockWithBiometric(); }
