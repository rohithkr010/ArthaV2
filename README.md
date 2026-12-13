# Artha — personal finance, expenses & budgets (installable PWA, no server)

Artha tracks income, expenses, refunds, budgets and **credit card billing cycles** in INR (₹), and works as a normal website *and* as an app you install on your phone or computer. Everything runs in the browser: **no server, no account, no cost, no network calls**. Your data stays in the device's IndexedDB. It is plain HTML/CSS/JavaScript (ES modules) — no build step, no dependencies.

> Non-technical setup guide: **[INSTALL-ON-PHONE.md](INSTALL-ON-PHONE.md)**.

## Run it

Any static web server works (the app must be served over `http://localhost` or `https://` so IndexedDB, the service worker and WebAuthn are available):

```powershell
# Windows, no Node/Python needed:
powershell -File serve.ps1 -Port 5090      # run inside this folder
# or:  npx serve .   /   python -m http.server 5090
```
Open `http://localhost:5090/` (real data) or `http://localhost:5090/?demo` (demo data, PIN `246810`).
Run the automated tests by opening **`/tests/index.html`**; the summary line shows `130 / 130 passed` (a few tests use the real 600,000-iteration key derivation and take a few seconds).

## Features
Dashboard with 12 summary cards, month/year picker, charts and a balance breakdown · income, expense, refund and bank-to-bank **transfer** entry (one *Add Income / Expense* button, plus *Transfer Amount*) · category / sub-category / payment-method / credit-card masters (activate/deactivate, **edit**, icons, colours; nothing hard-coded) · credit card billing-cycle engine with statements, due dates, manual corrections, statuses and full-statement payments; each card shows only **Billed** (confirmed, unpaid) and **Unbilled** (estimated) · budgets · reports with drill-down and filters · **Excel (.xlsx)** exports · **PDF** via *Save as PDF* · daily to-do list · PIN lock with biometric unlock, auto-lock, recovery code · light/dark theme · installable, works offline · dd/MMM/yyyy dates.

**New in V2**
* **Payment channel vs funding source.** UPI (Google Pay, PhonePe…) and *Tap & Pay* are *channels*: they hold no balance and no liability. The entry form asks for the **Funding source** (active bank account, debit card or credit card). A UPI expense funded by a credit card becomes that card's liability in the right billing cycle; funded by a bank account it reduces that account; it is one expense, never counted twice. A debit card is linked to a bank account, which bears the effect. Old UPI transactions without a funding source are **not guessed**: they stay *Unresolved*, are flagged, and can be reconciled one by one (Accounts → Funding sources to reconcile).
* **Accounts** screen: per bank/cash account opening balance, credits, debits, transfers in/out and current balance. Per-account opening balances are *allocations of the existing opening balance* (an "Unassigned" row holds the remainder), so the total always equals overall Actual Cash and nothing is duplicated.
* **Transfers**: bank account to a different bank account only; not income, not expense; both sides in one atomic save.
* **Inactive payment methods** are rejected by the business layer for new income, expenses, transfers, funding sources and card-bill payments; hidden from dropdowns; history untouched; an old transaction keeps its inactive method while you edit other fields; they can be reactivated.
* **Payment method editing** keeps the id; the type is locked when records or liabilities use the method; card billing changes apply from the next cycle (billed statements are frozen).
* **Notes** (create / edit / delete / search / pin to the dashboard) – independent of finances, included in backups.
* **Recurring transactions**: templates (daily / weekly / monthly / yearly, start/end date, reminder). They never post by themselves: the dashboard lists what is due and you *Record*, *Modify* or *Skip*; each occurrence can be recorded once.
* **Audit history** for every transaction (created / changed with old and new values / deleted); deleted transactions never count in balances.
* **Customizable dashboard**: show/hide and reorder sections, restore defaults; saved on the device.
* **Import** from `.xlsx` / `.csv`: template download, column mapping, preview with row-level messages, duplicate detection, resolution of unknown categories / methods / funding sources (never created silently), one atomic commit, result summary.
* **Backup v2**: last backup time, optional passphrase encryption, schema version, strict validation, restore preview with record counts, warning before replacing data, duplicate-restore protection, older (v1) backups still accepted.
* **Encryption at rest** (AES-256-GCM, wrapped keys, PIN / recovery code / optional hardware-bound biometric key). Design, migration and limits: **[SECURITY.md](SECURITY.md)**.
## Architecture
```
index.html, css/, icons/, manifest.webmanifest, sw.js        PWA shell (service worker caches every file; works offline)
js/core/      pure, dependency-free engine: dates, money (integer paise), billing cycles, ledger/balances, reports
js/local/     the on-device "server": store.js (IndexedDB, atomic mutations), finance.js (validated write operations),
              auth.js (PIN, lockout, WebAuthn), app.js (router with the same endpoints the UI calls), demo.js
js/export/    xlsxwriter.js (OOXML+ZIP writer), xlsx.js (workbooks), pdf.js (print-ready report)
js/views/, forms.js, ui.js, charts.js     the screens
tests/        in-browser test runner
```
All numbers on every screen, in the PDF and in Excel come from `js/core/reports.js`, so they reconcile. Aggregates are never stored — they are recomputed from the transactions — so editing or deleting history automatically corrects all later months.

See also: [SECURITY.md](SECURITY.md).

## Data model (IndexedDB database `artha`, object store `kv`; one record per collection)
`categories`, `subCategories` (optional `trackDue`), `paymentMethods` (`type`: cash, upi, bank_account, debit_card, credit_card, tap_pay, other; `linkedAccountId`, `bankName`, `description`, `openingPaise`), `cards`, `txns` (income / expense / refund / transfer; `paymentMethodId` is the **payment channel**, `fundingSourceId` the **actual funding source**, `recurringKey`, `dueDate`), `statementRows` (frozen billing cycles with manual overrides), `payments` (card payments), `budgets`, `todos`, `notes`, `recurring`, `audit`, `opening` (overall opening balance), `seq`, `settings` (incl. dashboard layout), `meta` (`schema`), `auth`, `vault` (wrapped keys). Money is **integer paise**; no floating point. Dates are `yyyy-MM-dd` strings.
Every save is **atomic**: the change is validated and applied to an in-memory copy, then all changed collections are written in one IndexedDB transaction; on any error the previous state is restored. Duplicate submissions are blocked with client request ids.

### Schema versions and migration
`meta.schema` = **2**. `migrate()` runs on every open and on restore. It is idempotent (safe to retry) and only *adds* neutral defaults: empty `notes` / `recurring` / `audit`, `trackDue` flags on the standard bills, `fundingSourceId: null` on transactions, dashboard defaults. It never deletes or rewrites existing records or ids, never invents funding sources, and flags UPI transactions with no funding source as *Unresolved*. Existing opening balances stay as one overall figure until you allocate them to accounts. Old v1 backups are upgraded on restore the same way. Encryption is a separate, verified, opt-in migration (SECURITY.md §3).
## Financial rules
* **Actual Cash** = opening + income + direct-expense refunds − direct expenses − card payments (by payment date). A *direct* expense is one whose **funding source** is a bank account, cash or debit card; a UPI / Tap & Pay payment is direct or card depending on its funding source. Transfers move money between accounts and change nothing overall. Individual account balances always add up to Actual Cash (Unassigned row included).
* **Current Available** = Actual Cash − unpaid card dues due this month − overdue dues.
* **Estimated Future** = Current Available − unpaid dues due next month (confirmed statements and known unbilled purchases). No assumed income or spending.
* A card purchase is *spending* on its transaction date; it affects cash only when the bill is *paid*. A bill payment is never an expense, so nothing is deducted twice. Refunds and transfers are not income. Closing cash carries into the next month; unpaid dues stay until settled.
* Refunds link to an expense, may be partial, can't exceed the original. Direct refund → cash. Card refund → credit to the cycle containing the refund date; if that statement is already paid, the credit carries to the next cycle and past payments are never rewritten.
* Billing cycle: from the day after the previous statement date through the statement date (inclusive); due date = due day in the same (offset 0) or following (offset 1) month; days that don't exist (29–31 Feb, etc.) use the last valid day. Obligations are grouped by **due month**. Billed cycles are frozen when a card's configuration changes. The spec's Examples 1–3 and the ₹48,000 / ₹40,000 / ₹26,000 balance example are automated tests.

## Security — read this
There is no server, so protection is **app-level and device-level**, not server-side:
* The PIN is never stored: only a salted PBKDF2-SHA256 hash (210,000 iterations). The keypad signs you in by itself as soon as the last digit of your PIN is entered (Artha remembers only the PIN's length for this; accounts created earlier learn it after one normal sign-in). Weak PINs are rejected; 5 wrong attempts trigger an increasing lockout; the app locks after inactivity, when you switch away for too long, or manually; the one-time recovery code is hashed too and rotates when used.
* Biometric unlock uses real WebAuthn (platform authenticator) and verifies the signature locally against the stored public key.
* **Restoring a backup on a device that already holds an account requires the recovery code (not the PIN) when the app is locked or signed out**, so someone holding the phone cannot overwrite your data. Wrong attempts count towards the normal PIN lockout. (On a new, empty device nothing is asked.) When you create your account, you must save the recovery code as a file in a place you choose (Save-as dialog, share sheet or download) before the account is created.
* **Data is encrypted at rest** (AES-256-GCM, random data key wrapped by your PIN, your recovery code and optionally your phone's hardware-bound biometric secret). Existing accounts are migrated by a verified, atomic, opt-in step; new accounts are encrypted from the start. Read the honest limits in [SECURITY.md](SECURITY.md): a short PIN can be brute-forced offline by someone who copies the browser profile, restoring a backup writes readable data until you enable encryption again, and not every device supports hardware-bound biometric keys.
* No card numbers, CVVs or bank credentials are stored (only an optional last four digits). The app makes no network requests, loads no third-party code and sets a strict Content-Security-Policy. User text is never inserted as HTML, and spreadsheet cells that start with `= + - @` are written as quoted text so they cannot run as formulas.

## Exports
**Excel:** `Financial Summary`, `Category Summary`, `Sub-category Summary` (category subtotals, grand total adds subtotals only), `Transaction Details` (one traceable row per transaction), `Refund Details`, `Credit Card Payments`, `Credit Card Dues` (current vs next month, confirmed vs estimated), `Income Details`, `Payment Method Summary`, `Budget Summary`, `Cash Flow`, plus one sheet per category generated from the master. Native numbers/dates, currency formats, frozen headers, auto-filters, formulas with cached values, conditional formatting for exceeded budgets and overdue payments. **PDF:** a print-ready report opened in the browser's print dialog — choose *Save as PDF* (the browser, not the app, produces the file).

## Deployment
Upload this folder's contents to any static host. GitHub Pages: see INSTALL-ON-PHONE.md. Paths are relative, so it works under `https://user.github.io/repo/`. Bump `VERSION` in `sw.js` (now `artha-v16`) and list any new file in its `SHELL` array (a test and CI fail if you forget) so installed copies refresh. A new version now **waits** and an *Update now* banner appears, so a form you are typing in is never reloaded under you (the service worker revalidates every file with the server, because GitHub Pages otherwise lets browsers reuse old files for ~10 minutes). *App Settings → Check for updates* forces a refresh and shows the running version.

### Update safety (why a mixed-version load cannot break the app any more)
* The service worker stores the whole app as **one versioned snapshot** (`artha-v16@<scope>`); pages are served from that snapshot, so a new view can never be combined with an old `util.js`. Install is all-or-nothing and bypasses the browser's HTTP cache; a new version waits behind the *Update now* banner. Cache names include the scope, and old-cache cleanup only removes Artha's own caches, so other apps on the same `github.io` address are unaffected. The worker never touches IndexedDB.
* `js/boot.js` runs before the app. If the app or a screen fails to load because files of different releases were mixed (for example *"The requested module '../util.js' does not provide an export named …"*), it re-downloads every app file once automatically, and if that is not enough it shows **Artha could not load - Repair app files**. App Settings has the same *Repair app files* button. Repair never reads or changes IndexedDB, backups, settings or the PIN.
* `tools/module-audit.js` (run by `node tools/check-modules.mjs`, and by the in-browser suite) checks every import path (exact letter case), every named and default import against the target's exports, and that every `.js` file is in the service worker's offline list.
* `.github/workflows/deploy.yml` runs that audit and the full browser test suite (headless Chromium), and **only then** deploys to GitHub Pages. For this to gate deployment, set *Settings -> Pages -> Source* to **GitHub Actions**; with *Deploy from a branch* GitHub publishes without running the checks.### Notification bell (v16)
* The bell in the top bar (every page) shows the **number of reminders** and opens a panel listing all of them, overdue first. `GET /notifications` builds the list from the same rules as the dashboard cards (card bills due or overdue, bill / EMI / insurance due dates, tasks that are due or overdue, recurring items that are due); the browser adds the "back up today" reminder, which depends on this device. The count refreshes after any change, when the app returns to the front, on every page change and each minute.
* **Each reminder acts:** a card bill opens *Record card payment* for that statement; a bill / EMI opens a new expense prefilled from the last one with the next due date; a task opens that task to edit or complete; a recurring item opens its *Record* form; the backup reminder runs *Back up now*. Saving anything updates the page behind and the count. Escape, an outside tap or navigating closes the panel; focus returns to the bell.
### Account balance rule (v15)
* **Every account stands alone.** An expense paid from a bank or cash account (a debit card uses its linked bank; UPI / Tap & Pay use their funding account), and the sending side of a transfer, may not take **that account** below zero. Money in other accounts never covers it. An account at exactly ₹0 accepts no expense; an overdrawn account accepts none until income, a refund or an incoming transfer lifts it. Amounts are whole paise, so ₹0.10 + ₹0.20 against ₹0.30 is exact.
* **Opening balances are configuration, not transactions.** They may be positive, zero or negative (an already overdrawn account), are never changed to zero and never checked by this rule.
* **How it is judged** (`minBalanceFrom` in `js/core/accounts.js`, called by `guardBalance` in `js/local/finance.js`, the one place every manual entry, edit, recurring "Record" and import passes through): the account's lowest end-of-day balance from the entry's date onward must not be negative, so a back-dated expense cannot push a later day below zero. An edit is refused only if it makes things worse, so changing a description or lowering an amount always works, even on an overdrawn account. Nothing is written before the check, so a rejected entry leaves no transaction, no audit entry and no used id.
* **Message:** `Insufficient balance in Canara Savings. Available: ₹500.00. Expense: ₹600.00.` A negative balance is shown as it is (`Available: -₹500.00`).
* **Card-bill payments are checked too:** the paying account must hold the amount (message ends `Payment: ₹…`), also when editing a payment. Nothing is written when it is refused.
* **Not checked:** credit card purchases (a liability; credit-limit logic is untouched), income, refunds, opening balances, restoring a backup, the demo data, and saving a recurring template (the balance is checked when an occurrence is recorded). Imports are tried oldest first with income before spending on the same day.
* **Known gap:** transfers are bank-to-bank only, so cash can be funded only by an opening balance, income or a refund. Allowing bank-to-cash transfers is a separate decision.
### Summary-card details, page-aware add buttons (v14)
* **Every dashboard summary card is a button** that opens a dialog for the selected month (`views/summarydetails.js`). The data comes from `GET /dashboard/details`, implemented in `js/core/dashdetail.js`, which calls the same functions as the cards (`buildReport`, `accountBalances`, `statements`) and returns the report's own rows. It has no formulas of its own, and each section reports `matches` (its rows add up to the card). A test compares every popup total with its card for five months of demo data. Included / excluded: income = income entries only (no refunds, openings or transfers); expenses = direct + card purchases (no transfers or card-bill payments); direct = expenses funded by a bank / cash account (UPI and Tap & Pay follow their funding source); budget popups never add category / sub-category budgets on top of the overall budget; obligations are grouped by their real due month, overdue shown separately, confirmed and estimated amounts labelled.
* **Floating button** follows the page: Dashboard / Transactions / Budgets / Reports add a transaction, Credit Cards adds a credit card (the Master Settings card form), Accounts adds an account (the Payment Method Master form limited to bank and cash). Master, Settings, To-Do, Notes, Recurring and Import keep it hidden. Icon, tooltip and accessible label change with the page.
* **Reports filters** now have a visible label each, 210px+ columns (one column on a phone), wrapping period buttons and report tabs, labelled start / end dates, and the full selected name as a tooltip. The cause of the old layout: no labels (the first option doubled as one), 170px columns that cut long placeholders and names, and period buttons / tabs that could not wrap.
* Opening balances for months before the opening month are 0 in the Accounts view, matching the ledger.
### Opening balances (v13)
* **One source of truth.** Every bank / cash account has its own, independent opening balance. The consolidated opening balance is *calculated*: `sum of the accounts' opening balances + legacy opening funds not yet allocated to an account`. It is computed once, in `Snapshot` (`openingTotalPaise`, `js/core/snapshot.js`), and used by the ledger, the dashboard, reports, PDF, Excel and backups. The old stored "overall opening balance" no longer exists; App Settings shows the calculated total read-only (only the *effective month* is editable).
* **Why Unassigned went negative.** Before, `Unassigned opening = overall opening - sum of account openings` (`js/core/accounts.js`, the old line 34). Entering account openings that added up to more than the overall figure (65,000 vs 74,000) therefore showed -9,000 and cash used the smaller overall figure. Unassigned is now built only from genuine records: legacy opening funds, and historical payments / records that cannot be attributed to an account. It is never derived by subtracting totals, and genuine negatives stay visible until reconciled.
* **Account balance** = opening + credits + refunds received + transfers in - direct expenses - transfers out - card bills paid from the account. Card purchases touch no account until the bill is paid; UPI / Tap & Pay hit their funding source only; debit cards and channels never hold a balance.
* **Months.** `GET /accounts?month=YYYY-MM` (and the dashboard, Accounts page and reports) show one month: *Opening* is the balance carried forward from the month before; the other columns cover the month. Editing an account's initial opening (not a transaction) or any earlier transaction updates every later month. Allocating legacy funds to an account never changes the total.
* **Migration (schema 3).** Runs when a database or backup is opened, repeatably, without touching ids or transactions. Old overall `G` and account openings `A`: if `G >= A` the remainder `G - A` is kept as unallocated legacy funds (total unchanged); if `G < A` (the reported case) the total becomes `A` and a one-time review asks you to confirm or to keep the old `G` as extra unallocated funds. The old figure is recorded in `opening.migration`.
* **Dashboard.** Each row of *Account balances* (and *Unassigned*, only while it has genuine records) is a button that opens the account card in a dialog without leaving the dashboard; changes made there refresh the dashboard in place, keeping scroll position and month. The Unassigned dialog explains the balance, can allocate legacy funds to an account, and opens the existing reconciliation for UPI payments without a funding source. There is no way to simply erase Unassigned.

### Layering and saving rules (v12)
* One z-index scale lives at the end of `css/app.css`: bottom nav 30, + button 31, chart tooltip 50, update notice 60, dialogs 100, toasts 200. Page-level floating UI is always below a dialog. Chart tooltips are also dismissed by tap, scroll, resize, navigation and any dialog opening (`artha-modal-open`), so a label left by a tap on a chart can no longer stay over a form.
* The transaction form validates only the fields of the current type, saves through one guarded function (both buttons lock while a save runs), reports a failure only when the database write itself failed, and treats everything after a successful write (toast, list refresh) as screen work that can never produce a *not saved* message. Each form carries one request id, so a repeated tap cannot create a second record.
* `tests/index.html?only=<text>` runs only the tests whose name contains the text.

## Assumptions and limitations
* Data is per device and per browser profile; use backup/restore to move or protect it. Browsers can evict storage under extreme pressure; the app asks for persistent storage, and backups remain the real safeguard.
* Single user, INR, Asia/Kolkata, calendar months.
* **Backup folder / daily backup:** on desktop Chrome/Edge you pick a folder once (Artha creates ''Artha Backups'' inside it) and Artha overwrites `artha-backup-latest.json` there on your first sign-in each day. Browsers do not allow silent writes to arbitrary folders on phones or other browsers, so there the dashboard asks once a day and saves a dated file through the share sheet (Files / Drive) or the Downloads folder. The folder permission may need one tap after the browser restarts.
* Reminders are in-app (shown on the dashboard when you open Artha). A web app cannot reliably alert you while it is closed, so there are no background push notifications.
* Bill reminders: the most recent expense in a category/sub-category that has *Track a due date* switched on carries an optional *Next due date*; when it is overdue or within the ''due soon'' window (App Settings) it appears on the dashboard until you record the next payment.
* PDF is produced through the browser's print dialog rather than generated as a file by the app.
* Biometric unlock with a hardware key (WebAuthn PRF) depends on the phone and browser and was exercised only with a simulated authenticator; the real fingerprint/face path, installed-PWA behaviour and the update banner on a real phone have **not** been tested. Real fingerprint/face unlock needs HTTPS (or localhost) and a device authenticator; it could not be exercised in the automated tests. The Excel files are validated as well-formed OOXML by the tests but could not be opened in Microsoft Excel here.
* The service worker could not be registered in the embedded test browser used during development, so offline behaviour and install prompts were not exercised there; the worker's code and file list were validated.

* Importing: a file is limited to 5,000 rows; Excel reading supports plain .xlsx workbooks (first sheet), not macros or password-protected files.
* Credit-card transactions funded through a channel are assigned to the card's billing cycle by their date, like any card purchase.

## Manual testing checklist (on a real phone, after deploying)
1. Open the site, install it, open from the icon; create an account and save the recovery code file.
2. Add an expense with Google Pay -> *Funding source* appears and is required; try a credit card and a bank account.
3. Transfer between two bank accounts; confirm the dashboard totals do not change.
4. Deactivate a payment method; it disappears from new-entry dropdowns, old transactions remain.
5. Add a note, pin it; see it on the dashboard; unpin.
6. Create a recurring item; Record / Modify / Skip from the dashboard.
7. Customize the dashboard (hide, reorder, restore).
8. Import the CSV template with one wrong row; check the row message; confirm import; import again -> duplicates.
9. Export an encrypted backup; restore it on a cleared browser (preview, counts, warning).
10. Settings -> Data encryption: enable it (existing account), close the app, reopen, sign in; try biometric unlock and read the on-screen message.
11. Airplane mode: close and reopen the app.
12. Publish a new version; confirm the *Update now* banner appears.
