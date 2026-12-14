// Local persistence: every collection is one record in an IndexedDB object store. Mutations are atomic: the in-memory state is
// snapshotted first, the change is validated and applied, then all changed collections are written in ONE IndexedDB transaction.
// If anything throws (validation or storage), the in-memory state is rolled back and nothing is written.
import { Vault, wrapDek, unwrapDek, generateDek, kdf, VaultError, isEnvelope } from './vault.js';
import { seriesStatus } from '../core/recurring.js';
const STORE = 'kv';

export const emptyData = () => ({
  categories: [], subCategories: [], paymentMethods: [], cards: [], txns: [], statementRows: [], payments: [], budgets: [], todos: [],
  notes: [], recurring: [], audit: [], plans: [],
  opening: null, settings: {}, seq: {}, auth: null, meta: { version: 1, schema: SCHEMA, createdAt: new Date().toISOString() },
});

// ---------------------------------------------------------------------------------------------------------------------
// Versioned, repeatable data migrations. Nothing is ever deleted or invented: new fields get neutral defaults, existing ids and
// relationships stay as they were. Historical channel (UPI) payments keep fundingSourceId = null and are flagged for reconciliation.
// ---------------------------------------------------------------------------------------------------------------------
export const SCHEMA = 4;
export function migrate(d) {
  const from = d.meta?.schema ?? 1;
  d.meta = { ...(d.meta || {}), version: 1, schema: SCHEMA };
  for (const k of ['categories', 'subCategories', 'paymentMethods', 'cards', 'txns', 'statementRows', 'payments', 'budgets', 'todos', 'notes', 'recurring', 'audit', 'plans']) if (!Array.isArray(d[k])) d[k] = [];
  d.settings ||= {}; d.seq ||= {};
  for (const p of d.paymentMethods) {                                  // v2: account details, debit-card link and per-account opening balance
    p.bank ??= ''; p.description ??= ''; p.linkedAccountId ??= null; p.openingPaise ??= 0;
  }
  for (const t of d.txns) t.fundingSourceId ??= null;                   // v2: which account / card actually paid (null = same as the method, or unresolved UPI)
  for (const n of ['notes', 'recurring', 'audit', 'plans']) d.seq[n] ??= d[n].reduce((m, x) => Math.max(m, x.id || 0), 0);
  // v3: ONE source of truth for opening balances. Before, a single "overall opening balance" (opening.amountPaise) existed next to the per-account ones and
  // "Unassigned opening" was computed as overall minus accounts, which turned independently entered account balances into a negative Unassigned amount.
  // Now the opening total is always (sum of account openings) + opening.legacyPaise (genuine funds never allocated to an account). The old figure is recorded, not lost.
  if (d.opening && d.opening.legacyPaise === undefined) {
    const old = Number.isInteger(d.opening.amountPaise) ? d.opening.amountPaise : 0;
    const accounts = d.paymentMethods.reduce((a, p) => a + ((p.type === 'bank' || p.type === 'cash') ? (p.openingPaise || 0) : 0), 0);
    const remainder = old - accounts, at = new Date().toISOString();
    const { amountPaise: _dropped, ...rest } = d.opening;
    if (remainder >= 0) d.opening = { ...rest, legacyPaise: remainder, migration: { at, status: 'confirmed', resolution: remainder ? 'remainder_kept_unallocated' : 'fully_allocated', oldGlobalPaise: old, accountsPaise: accounts } };   // the part not yet in any account stays, as unallocated funds: the total is unchanged
    else d.opening = { ...rest, legacyPaise: 0, migration: { at, status: 'review', resolution: 'accounts_exceed_old_overall', oldGlobalPaise: old, accountsPaise: accounts } };                                              // the accounts are independent: total = their sum; the user is asked to confirm
  } else if (d.opening && 'amountPaise' in d.opening) { const { amountPaise: _x, ...rest } = d.opening; d.opening = rest; }
  // v4: installment tracking. New fields only; nothing is rewritten. A finite series that is already fully paid is marked as announced so an upgrade never raises old completion alerts.
  for (const r of d.recurring) {
    r.isEmi ??= false; r.endedAuto ??= false;
    if (r.completionNotified === undefined) r.completionNotified = !!r.endDate && seriesStatus(r, d.txns).completed;
  }
  d.plans ||= [];
  if (from < SCHEMA) d.meta.migratedAt = new Date().toISOString(), d.meta.migratedFrom = from;
  return d;
}

function idbOpen(name) {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) return reject(new Error('This browser does not support local storage (IndexedDB).'));
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Could not open local storage.'));
    req.onblocked = () => reject(new Error('Local storage is blocked by another open tab. Close other Artha tabs and retry.'));
  });
}

// Collections that hold user data and are encrypted at rest once encryption is enabled. Everything else stays readable so the app can show the
// sign-in screen and count wrong PIN attempts BEFORE anything is unlocked: auth (PIN hash, lockout counters, credential ids), settings (theme, lock
// timeout, dashboard layout), meta (schema version) and vault (the wrapped keys).
export const ENC_KEYS = ['categories', 'subCategories', 'paymentMethods', 'cards', 'txns', 'statementRows', 'payments', 'budgets', 'todos', 'notes', 'recurring', 'audit', 'plans', 'opening', 'seq'];
const isEnc = (k) => ENC_KEYS.includes(k);

export class Store {
  constructor(db, name, data) {
    this.db = db; this.name = name; this.data = data; this.saved = {}; this.chain = Promise.resolve();
    this.vault = null;        // Vault (unwrapped DEK) while the app is unlocked and encryption is on
    this.vaultMeta = null;    // the wrapped-key record, or null when encryption is off
    this.locked = false;      // true while encryption is on and the data has not been decrypted yet
    for (const k of Object.keys(data)) this.saved[k] = JSON.stringify(data[k]);
  }

  get encrypted() { return !!this.vaultMeta; }

  static async readAll(db) {
    return new Promise((resolve, reject) => {
      const out = {}; const tx = db.transaction(STORE, 'readonly'); const cur = tx.objectStore(STORE).openCursor();
      cur.onsuccess = () => { const c = cur.result; if (c) { out[c.key] = c.value; c.continue(); } };
      tx.oncomplete = () => resolve(out); tx.onerror = () => reject(tx.error);
    });
  }
  static async open(name) {
    const db = await idbOpen(name);
    let loaded = await Store.readAll(db);
    // an interrupted encryption migration is rolled back: the plaintext records are still complete, so nothing is lost
    if (loaded.vault?.state === 'migrating' || Object.keys(loaded).some((k) => k.startsWith('enc.')) && loaded.vault?.state !== 'active') {
      await Store.tx(db, (st) => { st.delete('vault'); for (const k of Object.keys(loaded)) if (k.startsWith('enc.')) st.delete(k); });
      loaded = await Store.readAll(db);
    }
    if (loaded.vault?.state === 'active') {
      const plain = {}; for (const k of Object.keys(loaded)) if (!isEnc(k) && k !== 'vault') plain[k] = loaded[k];
      const st = new Store(db, name, migrate({ ...emptyData(), ...plain })); st.vaultMeta = loaded.vault; st.locked = true;
      for (const k of ENC_KEYS) st.data[k] = emptyData()[k];   // nothing readable until the vault is unlocked
      for (const k of ENC_KEYS) st.saved[k] = undefined;
      return st;
    }
    const data = migrate({ ...emptyData(), ...loaded });
    const st = new Store(db, name, data);
    st.saved = {}; for (const k of Object.keys(loaded)) st.saved[k] = JSON.stringify(loaded[k]);
    await st.persist();   // writes the migrated shape (idempotent; a failure here leaves the original records untouched)
    return st;
  }
  static tx(db, fn) {
    return new Promise((resolve, reject) => { const t = db.transaction(STORE, 'readwrite'); fn(t.objectStore(STORE)); t.oncomplete = resolve; t.onerror = () => reject(t.error || new Error('Could not save to local storage.')); t.onabort = () => reject(t.error || new Error('Could not save to local storage (is the device storage full?).')); });
  }

  nextId(coll) { const n = (this.data.seq[coll] || 0) + 1; this.data.seq[coll] = n; return n; }

  async persist() {
    const writes = [];
    for (const k of Object.keys(this.data)) {
      if (this.locked && isEnc(k)) continue;                       // never overwrite encrypted records while they are not decrypted
      const j = JSON.stringify(this.data[k]); if (j !== this.saved[k]) writes.push([k, this.data[k], j]);
    }
    if (!writes.length) return;
    const encoded = [];
    for (const [k, v, j] of writes) encoded.push([k, this.vault && isEnc(k) ? await this.vault.encrypt(this.name, k, v) : structuredClone(v), j]);
    await Store.tx(this.db, (st) => { for (const [k, v] of encoded) st.put(v, k); });
    for (const [k, , j] of writes) this.saved[k] = j;
  }

  /** Runs fn(data) as one atomic unit; operations are serialised so two saves can never interleave. */
  mutate(fn) {
    const run = async () => {
      const backup = structuredClone(this.data);
      try { const r = fn(this.data); await this.persist(); return r; }
      catch (e) { this.data = backup; throw e; }
    };
    const p = this.chain.then(run, run); this.chain = p.catch(() => {}); return p;
  }

  // ------------------------------------------------------------------ encryption at rest
  /** Decrypts every collection with the given Vault and makes the data available. Throws (and stays locked) if anything fails to decrypt. */
  async unlockWith(vault) {
    const raw = await Store.readAll(this.db), out = {};
    for (const k of ENC_KEYS) { if (raw[k] === undefined) continue; out[k] = isEnvelope(raw[k]) ? await vault.decrypt(this.name, k, raw[k]) : raw[k]; }
    const plain = {}; for (const k of Object.keys(this.data)) if (!isEnc(k)) plain[k] = raw[k] ?? this.data[k];
    this.data = migrate({ ...emptyData(), ...plain, ...out }); this.vault = vault; this.locked = false;
    this.saved = {}; for (const k of Object.keys(this.data)) this.saved[k] = isEnc(k) && raw[k] === undefined ? undefined : JSON.stringify(isEnc(k) ? out[k] ?? this.data[k] : plain[k]);
    await this.persist();
  }
  /** Forgets the key and the decrypted data (sign-out / app restart). The encrypted records stay on disk. */
  lockVault() {
    if (!this.vaultMeta) return;
    this.vault = null; this.locked = true; this.chain = Promise.resolve();
    for (const k of ENC_KEYS) { this.data[k] = emptyData()[k]; this.saved[k] = undefined; }
  }
  async saveVaultMeta(meta) { await Store.tx(this.db, (st) => st.put(meta, 'vault')); this.vaultMeta = meta; }
  /** Writes the account record and the wrapped keys in ONE transaction, so a PIN / recovery-code change can never leave them disagreeing. */
  async commitAuthAndVault(auth, meta) {
    await this.chain;
    await Store.tx(this.db, (st) => { st.put(structuredClone(auth), 'auth'); st.put(meta, 'vault'); });
    this.data.auth = auth; this.saved.auth = JSON.stringify(auth); this.vaultMeta = meta;
  }

  /**
   * Turns encryption on for an UNLOCKED, currently plaintext store, without any risk to the existing data:
   *   1. every collection is encrypted into temporary "enc.<name>" records next to the untouched plaintext ones;
   *   2. they are read back, decrypted with a key unwrapped from the PIN AND from the recovery code, and compared with the live data;
   *   3. only if everything matches are the encrypted records moved over the plaintext ones, in ONE atomic transaction.
   * Any failure leaves the original plaintext records exactly as they were.
   */
  async enableEncryption({ pin, recoveryCode, extraWrappers = {}, authAfter = null }) {
    if (this.vaultMeta) throw new VaultError('Encryption is already on.', 'already');
    if (this.locked) throw new VaultError('Unlock the app first.', 'locked');
    await this.chain;
    const dekRaw = generateDek(), vault = await Vault.from(dekRaw);
    const meta = { v: 1, state: 'migrating', cipher: 'AES-256-GCM', kdf: { name: 'PBKDF2-SHA256', iterations: kdf.iterations }, createdAt: new Date().toISOString(),
      wrappers: { pin: await wrapDek(dekRaw, pin, 'pin'), recovery: await wrapDek(dekRaw, recoveryCode, 'recovery'), ...extraWrappers } };
    const temp = {}; for (const k of ENC_KEYS) temp['enc.' + k] = await vault.encrypt(this.name, k, this.data[k]);
    try {
      await Store.tx(this.db, (st) => { st.put(meta, 'vault'); for (const [k, v] of Object.entries(temp)) st.put(v, k); });
      // verify: unwrap with BOTH secrets and decrypt every record from what was actually written
      const written = await Store.readAll(this.db);
      for (const w of [['pin', pin], ['recovery', recoveryCode]]) {
        const v = await Vault.from(await unwrapDek(written.vault.wrappers[w[0]], w[1], w[0]));
        for (const k of ENC_KEYS) if (JSON.stringify(await v.decrypt(this.name, k, written['enc.' + k])) !== JSON.stringify(this.data[k])) throw new VaultError(`Verification failed for "${k}"; nothing was changed.`, 'verify_failed');
      }
      const active = { ...meta, state: 'active' };
      await Store.tx(this.db, (st) => { for (const [k, v] of Object.entries(temp)) { st.put(v, k.slice(4)); st.delete(k); } st.put(active, 'vault'); if (authAfter) st.put(authAfter, 'auth'); });
      this.vault = vault; this.vaultMeta = active; for (const k of ENC_KEYS) this.saved[k] = JSON.stringify(this.data[k]);
      if (authAfter) { this.data.auth = authAfter; this.saved.auth = JSON.stringify(authAfter); }
    } catch (e) {
      await Store.tx(this.db, (st) => { st.delete('vault'); for (const k of Object.keys(temp)) st.delete(k); }).catch(() => {});
      throw e instanceof VaultError ? e : new VaultError('Encryption could not be enabled; your data was not changed. ' + (e?.message || ''), 'migration_failed');
    }
  }

  async replaceAll(newData) { // used by backup restore: restored data is stored readable; the user is then offered encryption again (the backup's PIN is not known here)
    const backup = { data: this.data, vault: this.vault, meta: this.vaultMeta, locked: this.locked };
    this.data = migrate({ ...emptyData(), ...newData }); this.vault = null; this.vaultMeta = null; this.locked = false;
    try {   // clear + rewrite in ONE transaction: either the whole restore happens or nothing does
      await Store.tx(this.db, (st) => { st.clear(); for (const [k, v] of Object.entries(this.data)) st.put(structuredClone(v), k); });
      this.saved = {}; for (const k of Object.keys(this.data)) this.saved[k] = JSON.stringify(this.data[k]);
    } catch (e) { this.data = backup.data; this.vault = backup.vault; this.vaultMeta = backup.meta; this.locked = backup.locked; throw e; }
  }

  close() { this.db.close(); }
}

export async function deleteDatabase(name) { await new Promise((res) => { const r = indexedDB.deleteDatabase(name); r.onsuccess = r.onerror = r.onblocked = () => res(); }); }
