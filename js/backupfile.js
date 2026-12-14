// Backup FILE format (v2): schema version, record counts, optional authenticated encryption (AES-GCM, key from a passphrase via PBKDF2),
// strict validation, backward compatibility with v1 files, and a fingerprint to stop an accidental duplicate restore.
import { migrate, SCHEMA } from './local/store.js';

export const BACKUP_FORMAT = 2, MAX_BYTES = 80 * 1024 * 1024, KDF_ITERATIONS = 600_000, MIN_PASSPHRASE = 8;
export class BackupError extends Error { constructor(message, code = 'invalid') { super(message); this.code = code; } }
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (buf) => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const COLLECTIONS = [['txns', 'Transactions'], ['categories', 'Categories'], ['subCategories', 'Sub-categories'], ['paymentMethods', 'Payment methods'], ['cards', 'Credit cards'], ['statementRows', 'Credit card statements'],
  ['payments', 'Credit card payments'], ['budgets', 'Budgets'], ['todos', 'To-do tasks'], ['notes', 'Notes'], ['recurring', 'Recurring templates'], ['audit', 'Audit history entries'], ['plans', 'What-if plans']];
export const counts = (data) => Object.fromEntries(COLLECTIONS.map(([k]) => [k, Array.isArray(data?.[k]) ? data[k].length : 0]));

export function buildBackup(data, { appVersion = 'artha' } = {}) {
  return { app: 'artha', format: BACKUP_FORMAT, schemaVersion: data.meta?.schema ?? SCHEMA, appVersion, exportedAt: new Date().toISOString(), counts: counts(data), data };
}

// ---------------------------------------------------------------- encryption
export async function deriveKey(passphrase, salt, iterations = KDF_ITERATIONS, extractable = false) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt']);
}
const aad = (h) => enc.encode(JSON.stringify({ app: h.app, format: h.format, schemaVersion: h.schemaVersion, exportedAt: h.exportedAt, kdf: h.kdf }));
/** Encrypts a backup object. Either pass a passphrase, or a ready {key, salt, iterations} (the device-bound key used for automatic backups). */
export async function encryptBackup(obj, secret) {
  const kdf = { name: 'PBKDF2', hash: 'SHA-256', iterations: secret.iterations ?? KDF_ITERATIONS, salt: '' };
  let key, salt;
  if (typeof secret === 'string') { if (secret.length < MIN_PASSPHRASE) throw new BackupError(`Use a passphrase of at least ${MIN_PASSPHRASE} characters.`, 'weak'); salt = crypto.getRandomValues(new Uint8Array(16)); key = await deriveKey(secret, salt, kdf.iterations); }
  else { salt = unb64(secret.salt); key = secret.key; }
  kdf.salt = b64(salt); const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = { app: 'artha', format: BACKUP_FORMAT, schemaVersion: obj.schemaVersion, exportedAt: obj.exportedAt, kdf };
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(header) }, key, enc.encode(JSON.stringify(obj)));
  return { ...header, encrypted: true, cipher: { name: 'AES-GCM', iv: b64(iv) }, ciphertext: b64(ct) };
}
export async function decryptBackup(file, passphrase) {
  try {
    const kdf = file.kdf, key = await deriveKey(passphrase, unb64(kdf.salt), kdf.iterations);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.cipher.iv), additionalData: aad(file) }, key, unb64(file.ciphertext));
    return JSON.parse(dec.decode(pt));
  } catch { throw new BackupError('Could not decrypt this backup. The passphrase is wrong, or the file was changed or damaged.', 'decrypt'); }
}

// ---------------------------------------------------------------- reading + validation
export function parseBackupText(text) {
  if (typeof text !== 'string' || text.length === 0) throw new BackupError('The file is empty.');
  if (text.length > MAX_BYTES) throw new BackupError('The file is too large to be an Artha backup.');
  let file; try { file = JSON.parse(text); } catch { throw new BackupError('This file is not valid JSON. It may be damaged or is not an Artha backup.'); }
  if (!file || typeof file !== 'object' || file.app !== 'artha') throw new BackupError('This is not an Artha backup file.');
  const fmt = file.format ?? 1;
  if (!Number.isInteger(fmt) || fmt < 1) throw new BackupError('The backup format is not recognised.');
  if (fmt > BACKUP_FORMAT) throw new BackupError(`This backup was made by a newer version of Artha (format ${fmt}). Update the app, then try again.`, 'too_new');
  return { file, encrypted: !!file.encrypted };
}

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
/** Checks the structure of the data inside a backup and returns it brought up to the current schema (a copy; nothing is changed yet). */
export function validateBackup(obj) {
  const warnings = [];
  const data = obj?.data;
  if (!data || typeof data !== 'object') throw new BackupError('The backup has no data section.');
  const schema = obj.schemaVersion ?? data.meta?.schema ?? 1;
  if (schema > SCHEMA) throw new BackupError(`This backup uses a newer data schema (${schema}) than this app understands (${SCHEMA}). Update the app first.`, 'too_new');
  for (const k of ['txns', 'categories', 'paymentMethods']) if (!Array.isArray(data[k])) throw new BackupError(`The backup is incomplete: "${k}" is missing.`);
  for (const [k] of COLLECTIONS) if (data[k] !== undefined && !Array.isArray(data[k])) throw new BackupError(`The backup is damaged: "${k}" is not a list.`);
  const a = data.auth;
  if (!a || typeof a !== 'object' || typeof a.hash !== 'string' || typeof a.salt !== 'string' || typeof a.username !== 'string') throw new BackupError('The backup has no account (PIN) information, so it cannot be restored.');
  for (const [k] of COLLECTIONS) {
    const ids = new Set();
    for (const r of data[k] || []) {
      if (!r || typeof r !== 'object' || !Number.isInteger(r.id)) throw new BackupError(`The backup is damaged: a record in "${k}" has no valid id.`);
      if (ids.has(r.id)) throw new BackupError(`The backup is damaged: "${k}" contains a duplicate id (${r.id}).`); ids.add(r.id);
    }
  }
  for (const t of data.txns) {
    if (!['income', 'expense', 'refund', 'transfer'].includes(t.type) || !isDate(t.date) || !Number.isInteger(t.amountPaise) || t.amountPaise <= 0) throw new BackupError(`The backup is damaged: transaction #${t.id} has an invalid type, date or amount.`);
  }
  const pmIds = new Set(data.paymentMethods.map((p) => p.id)), catIds = new Set(data.categories.map((c) => c.id));
  const dangling = data.txns.filter((t) => (t.paymentMethodId != null && !pmIds.has(t.paymentMethodId)) || (t.categoryId != null && !catIds.has(t.categoryId))).length;
  if (dangling) warnings.push(`${dangling} transaction${dangling === 1 ? ' refers' : 's refer'} to a payment method or category that is not in the backup.`);
  const copy = migrate(JSON.parse(JSON.stringify(data)));        // older backups (schema 1) are upgraded here, in memory
  const dates = copy.txns.map((t) => t.date).sort();
  return { data: copy, warnings, info: { format: obj.format ?? 1, schemaVersion: schema, exportedAt: obj.exportedAt || null, counts: counts(copy), firstDate: dates[0] || null, lastDate: dates[dates.length - 1] || null, user: a.username } };
}

/** Stable SHA-256 of the user data, used to refuse restoring a backup that is identical to what is already on the device. */
export async function fingerprint(data) {
  const keys = ['categories', 'subCategories', 'paymentMethods', 'cards', 'txns', 'statementRows', 'payments', 'budgets', 'todos', 'notes', 'recurring', 'audit', 'plans', 'opening', 'settings'];
  const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
  const m = migrate(JSON.parse(JSON.stringify(data))), body = JSON.stringify(canon(Object.fromEntries(keys.map((k) => [k, m[k] ?? null]))));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(body)))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
