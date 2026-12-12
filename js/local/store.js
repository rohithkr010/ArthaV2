// Local persistence: every collection is one record in an IndexedDB object store. Mutations are atomic: the in-memory state is
// snapshotted first, the change is validated and applied, then all changed collections are written in ONE IndexedDB transaction.
// If anything throws (validation or storage), the in-memory state is rolled back and nothing is written.
const STORE = 'kv';

export const emptyData = () => ({
  categories: [], subCategories: [], paymentMethods: [], cards: [], txns: [], statementRows: [], payments: [], budgets: [], todos: [],
  opening: null, settings: {}, seq: {}, auth: null, meta: { version: 1, createdAt: new Date().toISOString() },
});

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

export class Store {
  constructor(db, name, data) { this.db = db; this.name = name; this.data = data; this.saved = {}; this.chain = Promise.resolve(); for (const k of Object.keys(data)) this.saved[k] = JSON.stringify(data[k]); }

  static async open(name) {
    const db = await idbOpen(name);
    const loaded = await new Promise((resolve, reject) => {
      const out = {}; const tx = db.transaction(STORE, 'readonly'); const cur = tx.objectStore(STORE).openCursor();
      cur.onsuccess = () => { const c = cur.result; if (c) { out[c.key] = c.value; c.continue(); } };
      tx.oncomplete = () => resolve(out); tx.onerror = () => reject(tx.error);
    });
    const data = { ...emptyData(), ...loaded };
    const st = new Store(db, name, data);
    st.saved = {}; for (const k of Object.keys(loaded)) st.saved[k] = JSON.stringify(loaded[k]);
    return st;
  }

  nextId(coll) { const n = (this.data.seq[coll] || 0) + 1; this.data.seq[coll] = n; return n; }

  async persist() {
    const writes = [];
    for (const k of Object.keys(this.data)) { const j = JSON.stringify(this.data[k]); if (j !== this.saved[k]) writes.push([k, this.data[k], j]); }
    if (!writes.length) return;
    await new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE, 'readwrite'); const st = tx.objectStore(STORE);
      for (const [k, v] of writes) st.put(structuredClone(v), k);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error || new Error('Could not save to local storage.')); tx.onabort = () => reject(tx.error || new Error('Could not save to local storage (is the device storage full?).'));
    });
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

  async replaceAll(newData) { // used by backup restore
    const backup = this.data; this.data = { ...emptyData(), ...newData };
    try { await new Promise((resolve, reject) => { const tx = this.db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).clear(); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); }); this.saved = {}; await this.persist(); }
    catch (e) { this.data = backup; throw e; }
  }

  close() { this.db.close(); }
}

export async function deleteDatabase(name) { await new Promise((res) => { const r = indexedDB.deleteDatabase(name); r.onsuccess = r.onerror = r.onblocked = () => res(); }); }
