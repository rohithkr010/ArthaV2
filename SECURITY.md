# Artha security design (encryption at rest)

Artha has no server. Everything below happens on the device, in the browser, using the Web Crypto API (PBKDF2-SHA256, HKDF-SHA256, AES-256-GCM, ECDSA for WebAuthn verification). No cryptography is written by hand.

## 1. What is protected

Encrypted in IndexedDB with AES-256-GCM: transactions, categories, sub-categories, payment methods, credit cards, statements, card payments, budgets, **to-do items, notes, recurring templates, the audit history**, opening balances (account balances are derived from these) and the id counters.

Stored readable, on purpose: `auth` (PIN hash, lockout counter, public keys of biometric credentials — needed *before* the key can be opened), `settings` (theme, dashboard layout), `meta` (schema version) and `vault` (wrapped keys and KDF parameters). None of these holds money data.

**Backup files** are plain JSON by default. A backup can be encrypted with a passphrase (App Settings → Your data & backup). The daily automatic backup is encrypted with a non-extractable key kept on the device when a passphrase is set.

## 2. How the pieces fit together

```
                     ┌───────── random 256-bit key (DEK), made once per account ─────────┐
                     │   encrypts every collection: AES-256-GCM, fresh 96-bit IV per write│
                     │   additional data = "artha|rec|<database>|<collection>"            │
                     └─────────────────────────────────────────────────────────────────────┘
                                                   ▲  the DEK is never stored; only WRAPPED copies are
        wrapped (AES-GCM) under independent key-encryption keys:
          PIN wrapper        PBKDF2-SHA256, 600 000 iterations, random 16-byte salt, key = PIN
          Recovery wrapper   PBKDF2-SHA256, 600 000 iterations, random salt, key = recovery code (≈ 80 bits)
          Biometric wrapper  HKDF-SHA256 of the WebAuthn **PRF** secret of the registered authenticator (hardware-bound), when supported
```

* **Sign-in with the PIN** verifies the PIN hash (separate from the key derivation), derives the PIN key, unwraps the DEK, decrypts the records.
* **Recovery code** unwraps the same DEK, so a forgotten PIN does **not** lose data: the new PIN is wrapped around the same DEK and a **new** recovery code is issued (the old one stops working).
* **Biometric unlock** is genuine WebAuthn. The signature is verified against the stored public key.
  * If the authenticator supports the **PRF extension**, its secret wraps the DEK, so a fingerprint/face unlock can also open the encrypted data after a cold start.
  * If it does not, WebAuthn proves who you are but cannot produce a key. Artha says so ("enter your PIN once after restarting") and never pretends otherwise. After one PIN sign-in, biometric unlock works again for lock/unlock while the key is in memory.
  * WebAuthn authentication alone is **not** treated as database encryption.
* **Locking / signing out.** *Lock* (inactivity, manual) keeps the key in memory so unlocking is instant. *Sign out* discards the key and the decrypted data from memory.
* **Changing the PIN** re-wraps the DEK under the new PIN and writes the PIN hash and the new wrapper in one atomic IndexedDB transaction. The data is not re-encrypted (the DEK is unchanged), so a failure cannot corrupt it. The biometric wrapper and recovery wrapper stay valid.
* **Wrong PINs** never decrypt anything and count toward the 5-attempt lockout even while the data is locked.

## 3. Migration of existing unencrypted accounts

Offered after sign-in (Settings → Data encryption, and a one-time prompt):

1. Confirm the PIN, then a **new recovery code** is shown and must be saved as a file.
2. Each collection is encrypted into a temporary `enc.<name>` record; the vault record is written with `state: "migrating"`. The original plaintext records are still in place.
3. Every temporary record is read back and **decrypted with both the PIN wrapper and the recovery wrapper** and compared with the original.
4. Only then, in **one atomic transaction**, the encrypted records replace the plaintext ones and the vault becomes `state: "active"`.
5. Any error before step 4 leaves the original data untouched. If the app is closed during the migration, the next start deletes the half-written records and keeps the plaintext. (All of this is covered by automated tests, including failure injection.)

New accounts are encrypted from the first record.

## 4. Backups, restore and encryption

* A backup file has `format`, `schemaVersion`, `appVersion`, `exportedAt`, record counts and a SHA-256 fingerprint used to refuse restoring the same file twice. Encrypted backups use PBKDF2-SHA256 (600 000) + AES-256-GCM with the header authenticated, so any edit is detected.
* **Restoring** a backup writes the data readable and removes the vault; sign in with the PIN you had when the backup was made, then enable encryption again (the PIN is not known at restore time, so the app cannot re-wrap silently). Until you do, the restored data is unencrypted on disk. The app prompts you.

## 5. Honest limitations — please read

1. **A PIN is a low-entropy secret.** If someone copies the browser profile, they can try PINs offline against the PIN wrapper. 600 000 PBKDF2 iterations make each guess cost real time, but a 4–6 digit PIN can still be brute-forced by a determined attacker with the file. What this means in practice:
   * Use a longer PIN (up to 8 digits) and your phone's own screen lock and device encryption.
   * The **biometric PRF wrapper** is hardware-bound and cannot be brute-forced off the device, but only protects you if you rely on it; the PIN wrapper still exists as the fallback.
   * The **recovery code** (80 bits) is strong; keep that file private, because it opens the data.
2. Not every browser/authenticator supports WebAuthn PRF. Where it is missing, biometric unlock can lock/unlock the app but cannot open encrypted data after a restart; the PIN is needed once. This is shown in the app.
3. Encryption protects data at rest on the disk. Someone using your **already unlocked** phone, malware running inside the browser, or a malicious script on the same origin can read the decrypted data in memory. The app loads no third-party scripts and sets a strict Content-Security-Policy, but GitHub Pages addresses of one account share an origin; only publish apps you trust under that account.
4. If you lose the PIN **and** the recovery code **and** have no backup, the encrypted data cannot be recovered. That is the point of encryption.
5. Demo data is not encrypted (it is sample data in a separate database).
6. Key derivation costs about a second on a phone. Nothing is hidden by that; it is the price of a slower brute force.
7. This is a self-built implementation reviewed by its author and exercised by automated tests; it has not had an independent security audit.
