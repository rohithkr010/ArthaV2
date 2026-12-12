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
* **Updating the app later:** upload the new files to the same repository (they replace the old ones). Your data is not touched. Close and reopen the app once or twice to pick up the update.
* GitHub Pages addresses of the form `name.github.io/...` all share one browser "origin". Only publish apps you trust under the same GitHub account.
