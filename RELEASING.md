# Releasing Maurf

How Maurf gets from this repository to people's computers, and how it updates itself afterwards. Everything below that says **you** is a manual step; the rest is automatic.

**How it works.** You run one script that sets the version and creates a git tag. Pushing the tag starts the GitHub Actions workflow (`.github/workflows/release.yml`). It builds the installers for Windows, macOS and Linux, signs them when you have set up signing, and publishes a GitHub Release with:

- the installers: Windows `…_x64-setup.exe`, macOS `…_aarch64.dmg` (Apple Silicon) and `…_x64.dmg` (Intel), Linux `.AppImage`, `.deb` and `.rpm`
- `update.json`: what installed copies of Maurf read to find updates
- `latest.json`: what your website reads to link to the newest installers

Installed copies check for updates about 20 seconds after launch and then every 6 hours. When one is found, a small notice appears in the corner of the window. It never blocks work, and nothing installs until the user clicks **Update now** or **Restart to update**.

## 1. One-time setup

### 1.1 The GitHub repository

1. Push this repository to GitHub. Release downloads must be public. To keep the code private, create a small public repository for releases and set the variable `RELEASES_REPO` (for example `DilazizSingh/maurf-releases`) and the secret `RELEASES_TOKEN` (a fine-grained token with Contents read and write on that repository only). The workflow then publishes installers, manifests and notes there, and builds the app to check for updates there. Move existing users over before making this repository private: `maurf-website/site/SETUP.md`, section 11.
   Or keep releases on the website's own server instead: set the variable `RELEASES_URL` (for example `https://maurf.com/downloads`) and the Website workflow's deploy settings (`DEPLOY_*`, SETUP.md step 4). The workflow's server job then uploads every release to `<RELEASES_URL>/vX.Y.Z/` with the manifests in `<RELEASES_URL>/`, and the app checks for updates there (`MAURF_UPDATE_URL`). Releases still get a copy on GitHub. SETUP.md section 11 has the switch-over.
2. In the repository, open **Settings → Actions → General** and check that Actions are allowed. The workflow gives itself permission to create releases.
3. You don't need to fill in your repository name anywhere. The workflow builds it into the app (`MAURF_UPDATE_REPO`, set from `github.repository`). Builds you make on your own machine show "This build does not check for updates", which is expected.

Secrets go in **Settings → Secrets and variables → Actions**. Each value goes under its name in the **Secrets** tab, except the three `AZURE_SIGNING_*` values, which go in the **Variables** tab. Never put a key, certificate or password in a file in the repository. `.gitignore` already blocks the usual key file types.

### 1.2 The update-signing key (required for updates)

Every update is signed with a private key that only you have. The matching public key is built into the app. Before installing anything, the app checks the signature and also the file's SHA-256 checksum. It refuses anything unsigned, altered, not served over HTTPS, or older than the version already installed.

1. Run `scripts/release/gen-update-key.sh` and choose a strong password when it asks.
   - The private key is saved to `~/.maurf-release/maurf-updater.key`, outside the repository.
   - The script writes the public key into `src-tauri/tauri.conf.json`.
2. Commit `src-tauri/tauri.conf.json`.
3. Add two secrets:
   - `TAURI_SIGNING_PRIVATE_KEY`: the entire content of the `.key` file
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the password you chose
4. **Back up** the `.key` file and its password in two places, for example a password manager and an encrypted USB stick. If you lose either one, copies already installed can never update again: people would have to download and reinstall Maurf by hand. If the key ever leaks, create a new one with `FORCE=1 scripts/release/gen-update-key.sh`, release that version, and tell users to reinstall it manually.

Without this key the release still builds, but it has no `update.json`, so installed copies are never offered that release. The workflow log warns you about it.

### 1.3 Windows code signing (recommended, can come later)

Code signing is separate from update signing. It tells Windows who made the installer.

Pick one of these:

- **Azure Artifact Signing** (formerly Trusted Signing), about USD 10 a month. It is the easiest choice for CI. Create an Artifact Signing account and a certificate profile, and pass Microsoft's identity check. Then create an App Registration that has the "Artifact Signing Certificate Profile Signer" role.
  - Secrets: `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID`
  - Variables (not secrets):
    - `AZURE_SIGNING_ENDPOINT`, for example `https://eus.codesigning.azure.net`
    - `AZURE_SIGNING_ACCOUNT`
    - `AZURE_SIGNING_PROFILE`
- **A code-signing certificate you can export as a `.pfx` file.** Since 2023, new certificates from public authorities live on hardware tokens or cloud HSMs and usually can't be exported, so check this with the vendor before you buy.
  - `WINDOWS_CERTIFICATE`: the base64 text of the `.pfx` file. Create it with `base64 -w0 cert.pfx` on Linux, or `certutil -encode` on Windows and remove the header lines.
  - `WINDOWS_CERTIFICATE_PASSWORD`

The installer installs per user, so it needs no admin rights. It adds a Start Menu shortcut and an uninstaller, and the app runs without a console window.

### 1.4 Apple Developer account (recommended for macOS, can come later)

1. Join the Apple Developer Program (USD 99 a year) at developer.apple.com.
2. Create a **Developer ID Application** certificate, install it in Keychain Access, then export it with its private key as a `.p12` file and give the export a password.
3. Add these secrets:
   - `APPLE_CERTIFICATE`: the output of `openssl base64 -A -in cert.p12`
   - `APPLE_CERTIFICATE_PASSWORD`: the export password
   - `APPLE_ID`: your Apple account email
   - `APPLE_PASSWORD`: an app-specific password created at account.apple.com, not your normal password
   - `APPLE_TEAM_ID`: shown on your developer account's Membership page
   - `APPLE_SIGNING_IDENTITY` (optional): only needed if the certificate's name isn't picked up automatically

With all of these set, the workflow signs and notarizes both Mac builds.

### 1.5 Launching unsigned first

You can launch before buying anything. Updates still work, because they rely on the update key from section 1.2, not on code signing. Each build log says exactly what was left unsigned. Users will see these warnings:

- **Windows.** SmartScreen shows "Windows protected your PC" on first launch. Users click **More info → Run anyway**. The warning comes back for each new installer until it builds up download reputation; signing removes it much sooner. Updates installed from inside the app don't show it.
- **macOS.** The app is ad-hoc signed only. On first open macOS says it can't verify the developer. Users go to **System Settings → Privacy & Security → Open Anyway** once. Updates installed from inside the app don't ask again.
- **Linux.** Nothing changes; Linux packages aren't code-signed.

You can add signing secrets whenever you're ready. The next release is signed, and existing users keep updating normally.

## 2. The first release (v1.0.0)

1. Make sure everything is committed, then run:
   ```sh
   scripts/release/bump-version.sh 1.0.0
   ```
   The script:
   - sets the version in `src-tauri/Cargo.toml` (the only place the version is written; `package.json` and `Cargo.lock` follow it)
   - adds a section to `CHANGELOG.md` and lets you edit it. This text becomes the release notes and the app's "What's new", so write it for users.
   - commits and creates the tag `v1.0.0`
2. Push the commit and the tag:
   ```sh
   git push origin HEAD v1.0.0
   ```
3. Open the **Actions** tab and watch the **Release** run. It takes roughly 30 to 60 minutes. If a step fails, fix the problem, delete the tag (`git push --delete origin v1.0.0 && git tag -d v1.0.0`) and release again.
4. When it's green, open the new release under **Releases** and check that it has the installers, `update.json` and `latest.json`.
5. Install Maurf on a clean machine (or virtual machine) from the release page and check that it starts. **Settings → About** and **Settings → General → Updates** should both show v1.0.0.

## 3. Test the update path with a second version

Do this once before you announce the launch.

1. Make a small visible change, or none at all, then run:
   ```sh
   scripts/release/bump-version.sh 1.0.1
   git push origin HEAD v1.0.1
   ```
2. On the machine that has 1.0.0, open Maurf and some files. Wait about 20 seconds, or click **Check for updates** in Settings → General → Updates.
3. Check these:
   - **"Update ready: v1.0.1"** appears in the bottom-right corner. With automatic download off, it says "Update available" instead. **What's new** shows your changelog text.
   - Start an agent, or leave a file unsaved, then click **Restart to update**. Maurf should warn you and offer **Restart when done** or **Restart now**.
   - After the restart, About shows v1.0.1, and your open files, layout and chats are back.
   - **Skip this version** hides it, and **Later** hides it until the next check.
   - Turn off your network and check for updates. Automatic checks stay silent; a manual check shows a clear message.
4. On Windows the installer shows a short progress window, then Maurf reopens. On macOS and Linux Maurf restarts by itself. For a `.deb` or `.rpm` install, Linux asks for your password, because those install system-wide.

To test the **Beta channel**, release a version such as `1.1.0-beta.1`. Only users who chose **Beta** in Settings → General → Updates get it. Everyone else gets 1.1.0 when you release it as stable.

## 4. Releasing updates from now on

1. Merge your work.
2. Run `scripts/release/bump-version.sh X.Y.Z`. Use a patch bump for fixes (1.0.1), a minor bump for features (1.1.0), and `-beta.N` for betas. Edit the notes when it asks.
3. Run `git push origin HEAD vX.Y.Z`.

Within about 6 hours every running copy notices the update. Copies that are closed notice it on their next launch.

If a release turns out to be broken:

- Release a fixed, higher version. Apps never install an older version, so you can't "roll back" to one.
- To stop more people from getting a broken release before the fix is ready, edit it on GitHub and tick **Set as a pre-release**. "Latest" then points back to the previous version. People who already updated stay on the broken version until the fix comes out.

## 5. When the stored data format changes

The app records the format of its saved data (settings, chats, agent and task state, history, memory) in `data-version.json`. When a new version starts for the first time, it copies the data to `backups/` (it keeps the last 5) and runs any migrations. If a migration fails, it puts the backup back. Caches and the code index are never migrated: they rebuild themselves.

If you change how something is stored:

1. Increase `FORMAT` in `src-tauri/src/modules/data_version.rs`.
2. Add a step to `MIGRATIONS` that converts the old data, plus a test.

## 6. Reference

### Where Maurf keeps its files

| | Windows | macOS | Linux |
|---|---|---|---|
| Settings and data | `%APPDATA%\app.maurf.editor` | `~/Library/Application Support/app.maurf.editor` | `~/.local/share/app.maurf.editor` and `~/.config/app.maurf.editor` |
| Logs | `%LOCALAPPDATA%\app.maurf.editor\logs` | `~/Library/Logs/app.maurf.editor` | `~/.local/share/app.maurf.editor/logs` |
| Data backups | `backups\` in the data folder | `backups/` in the data folder | `backups/` in the data folder |

- **Logs.** Five files of 5 MB each are kept, and keys and tokens are masked before anything is written. **Settings → About → Open logs folder** opens the folder.
- **Update settings.** They are stored in `updater.json` in the settings folder: automatic checks, automatic download, channel (Stable or Beta, default Stable) and any skipped version.

### `update.json` (read by the app)

Every release publishes this file. The newest stable one is always at:

```
https://github.com/OWNER/REPO/releases/latest/download/update.json
```

The newest beta is at `…/releases/download/beta-channel/update.json`. The workflow keeps that `beta-channel` release up to date, so don't delete it.

```json
{
  "version": "1.0.1",
  "notes": "- Faster startup\n- Fixed …",
  "pub_date": "2026-12-09T12:00:00Z",
  "platforms": {
    "windows-x86_64": { "url": "https://…/Maurf_1.0.1_x64-setup.exe", "signature": "…", "sha256": "…" },
    "darwin-aarch64": { "url": "https://…/Maurf_1.0.1_aarch64.app.tar.gz", "signature": "…", "sha256": "…" },
    "linux-x86_64-deb": { "url": "https://…/Maurf_1.0.1_amd64.deb", "signature": "…", "sha256": "…" }
  }
}
```

The full set of platform keys is:

- `windows-x86_64` and `windows-x86_64-nsis`
- `darwin-aarch64` and `darwin-aarch64-app`
- `darwin-x86_64` and `darwin-x86_64-app`
- `linux-x86_64-appimage`, `linux-x86_64-deb` and `linux-x86_64-rpm`

A Linux copy only updates from the same kind of package it was installed from. A copy installed some other way (for example from an AUR package) is told to update through its package manager.

### `latest.json` (for your website)

The newest stable release's file is always at:

```
https://github.com/OWNER/REPO/releases/latest/download/latest.json
```

```json
{
  "version": "1.0.1",
  "pubDate": "2026-12-09T12:00:00Z",
  "notesUrl": "https://github.com/OWNER/REPO/releases/tag/v1.0.1",
  "downloads": {
    "windows-x64":        { "url": "https://…/Maurf_1.0.1_x64-setup.exe", "name": "Maurf_1.0.1_x64-setup.exe", "size": 12345678, "sha256": "…" },
    "macos-arm64":        { "url": "https://…/Maurf_1.0.1_aarch64.dmg", "name": "…", "size": 0, "sha256": "…" },
    "macos-x64":          { "url": "https://…/Maurf_1.0.1_x64.dmg", "name": "…", "size": 0, "sha256": "…" },
    "linux-x64-appimage": { "url": "https://…/Maurf_1.0.1_amd64.AppImage", "name": "…", "size": 0, "sha256": "…" },
    "linux-x64-deb":      { "url": "https://…/Maurf_1.0.1_amd64.deb", "name": "…", "size": 0, "sha256": "…" },
    "linux-x64-rpm":      { "url": "https://…/Maurf-1.0.1-1.x86_64.rpm", "name": "…", "size": 0, "sha256": "…" }
  }
}
```

Use `downloads[…].url` for the download buttons and `version` for the label. A platform missing from `downloads` means that build failed for this release, so hide its button.

GitHub doesn't allow a web page's JavaScript to read release files directly (no CORS headers). Read `latest.json` from your site's server, a serverless function, or your site's build step, then put the links in the page.
