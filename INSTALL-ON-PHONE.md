# Put Artha on your phone — free, no server, no technical knowledge

Artha now runs **entirely on your phone**. There is no server and nothing to pay for: GitHub hosts the files for free (GitHub Pages), and your phone keeps all your money data on the phone itself.

## Part 1 — Put the files on GitHub (one time, about 5 minutes, all in a web browser)

1. Sign in at **github.com** (create a free account if you don't have one).
2. Click **+** (top right) → **New repository**.
   * Repository name: `artha` (any name works).
   * Choose **Public** (GitHub Pages is free for public repositories; the app contains no personal data — your money data never goes to GitHub).
   * Click **Create repository**.
3. On the new empty repository page click **uploading an existing file**.
4. Unzip `artha-pwa.zip` on your computer. Open the unzipped folder, **select everything inside it** (the file `index.html`, the folders `js`, `css`, `icons`, … — *not* the outer folder itself) and drag it all onto the GitHub page. Wait until the upload finishes.
5. Click **Commit changes**.

## Part 2 — Turn on the website (one time, about 2 minutes)

1. In your repository click **Settings** → **Pages** (left menu).
2. Under **Build and deployment → Source** choose **Deploy from a branch**.
3. Under **Branch** choose **main** and **/ (root)**, then click **Save**.
4. Wait 1–2 minutes and refresh the page. A green box shows your address, like  
   `https://YOUR-NAME.github.io/artha/`

## Part 3 — Install it on your phone

1. Open that address on your phone.
2. **Android (Chrome):** menu (⋮) → **Install app** (or **Add to Home screen**).  
   **iPhone (Safari):** Share button → **Add to Home Screen**.
3. Open Artha from the new icon, create your PIN, then **save the recovery code file** (required: the account is created only after the file is saved).
4. Optional: *Settings → Biometric unlock* to use your fingerprint or face.

The same address works on a computer (Chrome / Edge: install icon in the address bar) — but each device keeps its **own separate data** unless you move a backup file between them (Settings → Your data & backup).

## Important things to know

* **Your data lives only on the device.** If you clear the browser's site data, uninstall the browser, or lose the phone, the data is gone. Use **Settings → Export backup** regularly and keep the file somewhere safe (Google Drive, email to yourself…).
* **Daily backup:** once a day the dashboard offers *Back up now* — save the file to Files or Google Drive. On a computer with Chrome/Edge you can pick a folder in *App Settings → Backup folder* and Artha refreshes the file there automatically on your first sign-in each day.
* If you forget your PIN, use the **recovery code**. Without the PIN *and* the recovery code, the data cannot be opened (restore from a backup instead).
* To try the app with sample data first, open `…/artha/?demo` (PIN `246810`). Demo data is kept in a separate store and never mixes with your real data.
* **Updating the app later (this is V2):** upload the new files to the same repository (they replace the old ones, sw.js included). Your data is not touched, and V2 upgrades your existing data automatically without deleting anything. Open the app: a banner *A new version of Artha is ready* appears; tap **Update now**. (If it does not appear, *App Settings -> Check for updates*.) The version shown in App Settings should be rtha-v10.
* **Encryption (new):** after updating, Artha offers to encrypt your data on the device. You will be shown a **new recovery code** that you must save as a file first; the old recovery code stops working once you turn encryption on. Backups made earlier can still be restored. Read the limits in SECURITY.md.
* **Old UPI payments:** payments made earlier with Google Pay and similar have no funding source. They are not guessed. Open *Accounts* and use *Funding sources to reconcile* when you want them attributed to a bank account or card.
* GitHub Pages addresses of the form `name.github.io/...` all share one browser "origin". Only publish apps you trust under the same GitHub account.

* **If a page shows an error like *does not provide an export named...* or Artha will not load:** this means your phone kept an old copy of some files. From this version on Artha repairs itself, or shows **Repair app files** (also in App Settings). Your data is not touched by it. If your phone still runs an older version that has no such button: open the site address in the browser (not the home-screen icon), wait about 10 minutes after the upload, refresh the page two or three times, and then open the app again. Do not use *Clear site data* (it deletes your data); clearing only *Cached images and files* is safe.

* **Opening balances changed (v13):** your overall opening balance is now simply the total of your accounts' own opening balances. After the update, if the amounts you typed for your accounts added up to more than your old overall figure, Artha shows a one-time **Please confirm your opening balance** card on the dashboard (and the Accounts page). Choose *My accounts are correct* unless the old figure was real, extra money that is in no account. The negative *Unassigned* amount disappears either way, and nothing you recorded is deleted. Tap any account in *Account balances* on the dashboard to see its card and to set its opening balance.

* **New in v14:** tap any summary card on the dashboard (Opening Balance, Income, Expenses, Cash, Dues, ...) to see the records and the calculation behind it. The round + button changes with the page: on Credit Cards it adds a card, on Accounts it adds an account. The Reports filters have labels and fit on a phone.

* **New in v15:** an expense or transfer can no longer take an account below zero. Each account is judged on its own: with ₹0 in an account you cannot spend from it, and a negative opening balance is allowed but blocks spending until money comes in. Existing records are never changed.

* **New in v16:** the bell at the top right counts every reminder (card bills, due dates, tasks, recurring items, backup). Tap it, then tap a reminder to go straight to what it needs: a card bill opens *Record card payment*, a task opens that task. Card-bill payments are now also refused when the account you pay from does not hold the amount.
