# Setting up maurf.com

The site is built and checked; these are the steps only you can do, because they need your accounts. Plan about an hour for steps 1 to 5. Each step says where it happens.

## 0. The basics

The site is a static Astro project in `maurf-website/site/` of the app repository; run the commands below from that folder. Everything it needs is in the repo.

```bash
npm install
npm run dev        # local preview at http://localhost:4321
npm run build      # production build into dist/
npm test           # unit tests
npm run audit      # SEO audit of dist/ (run after a build)
npm run check      # all three in order
```

Release data (version, download links, checksums, changelog) is fetched from GitHub during the build. If GitHub can't be reached, the build uses the last good copy in `src/data/releases.json`.

## 1. Host the site on MilesWeb and connect maurf.com from Hostinger (with HTTPS)

You don't upload anything by hand. The **Website** workflow (`.github/workflows/website.yml` in the app repository) builds the site and uploads it to MilesWeb whenever `main` changes and after every release. It stays switched off until step 4 is done.

1. **MilesWeb: give the domain a folder.** If your plan was set up with `maurf.com` as its main domain, the site's folder is `public_html`. Otherwise add `maurf.com` in cPanel under **Domains** and note the folder (document root) it gets.
2. **Hostinger: point the domain at MilesWeb.** In Hostinger's hPanel, open the domain's **DNS / Nameservers** page and do one of these:
   - **Change the nameservers** to the two in your MilesWeb welcome email (simplest; MilesWeb then runs the DNS, so DNS records such as Google's TXT record go in cPanel's **Zone Editor**), or
   - **Keep DNS at Hostinger:** set the `A` record for `@` to your MilesWeb server's IP (cPanel shows it as **Shared IP Address**), add a `CNAME` record `www` → `maurf.com`, and delete any other `A` or `AAAA` records for `@`.
   Changes take from a few minutes up to a day to reach everyone.
3. **HTTPS:** once the domain points at MilesWeb, open cPanel → **SSL/TLS Status** and click **Run AutoSSL**. The site's `public/.htaccess` then sends every visitor to `https://maurf.com`, folds `www` into it and serves the 404 page and the cache and security headers.
4. **Let GitHub deploy (over SSH, with a key only GitHub has).** Make a key on your computer: `ssh-keygen -t ed25519 -N "" -f ~/.ssh/maurf_deploy`. In MilesWeb mPanel → **Developer Tools → SSH Keys**, add the contents of `~/.ssh/maurf_deploy.pub`. Then in the app repository on GitHub: **Settings → Secrets and variables → Actions**:
   - Variables tab: `DEPLOY_HOST` (the server IP on mPanel's overview, e.g. `45.199.139.15`), `DEPLOY_USER` (the user in mPanel's SSH login command, e.g. `maurf_co1`), `DEPLOY_KNOWN_HOSTS` (the output of `ssh-keyscan -t ed25519 <DEPLOY_HOST>`: it pins the server's identity) and `LIVE_URL` = `https://maurf.com`. Add `DEPLOY_DIR` only if the site's folder is not `public_html`.
   - Secrets tab: `DEPLOY_SSH_KEY` = the contents of `~/.ssh/maurf_deploy` (the private half; it never goes anywhere else).
5. **Deploy:** **Actions → Website → Run workflow** on `main`, then open https://maurf.com.

The upload runs rsync over SSH and mirrors the build: files the new build no longer has are deleted from the folder, except `.well-known/` (certificates), `cgi-bin/`, `error_pages/` (the host's) and `downloads/` (releases). It refuses to run if the folder looks like your hosting account's home folder rather than the website's.

Other hosts: Cloudflare Pages and Netlify also work and read `public/_headers` instead of `.htaccess`. Connect the repository with root directory `maurf-website/site`, build command `npm run build`, output directory `dist` and `NODE_VERSION` = `24`.

## 2. Google Search Console

1. Go to [search.google.com/search-console](https://search.google.com/search-console) and add a property.
2. Choose **Domain** and enter `maurf.com`. Google shows a DNS TXT record; add it wherever the domain's DNS lives (MilesWeb: cPanel → Zone Editor; Hostinger: hPanel → DNS / Nameservers). This verifies every subdomain and both http and https at once, and needs no change to the site.
   - Prefer a meta tag? Choose **URL prefix** → **HTML tag**, copy only the `content="…"` value, and set it as `PUBLIC_GOOGLE_SITE_VERIFICATION` (see step 4). Redeploy, then click Verify.
3. Open **Sitemaps** and submit `https://maurf.com/sitemap.xml`.
4. Use **URL inspection** on `https://maurf.com/` and click **Request indexing**. Do the same for `/download/` and `/features/`. You don't need to do this for every page; the sitemap covers them.

## 3. Bing Webmaster Tools

1. Go to [bing.com/webmasters](https://www.bing.com/webmasters).
2. Easiest: **Import from Google Search Console**. It copies your verified site and sitemap.
3. Or add the site by hand, choose the **meta tag** method, and set the value as `PUBLIC_BING_SITE_VERIFICATION` (step 4).
4. Make sure `https://maurf.com/sitemap.xml` is listed under **Sitemaps**.

Bing's index also feeds other search and AI answer engines, so this step is worth the five minutes.

## 4. Verification tags and other settings

The site reads optional settings from environment variables. Nothing is added to the page while a value is empty.

| Variable | What it does |
|---|---|
| `PUBLIC_GOOGLE_SITE_VERIFICATION` | Google's meta tag value (only for the URL prefix method) |
| `PUBLIC_BING_SITE_VERIFICATION` | Bing's meta tag value |
| `PUBLIC_ANALYTICS_SRC` and `PUBLIC_ANALYTICS_SITE_ID` | Optional cookie-free analytics (Plausible, Umami or similar). Off until both are set. If you turn this on, name the service in the privacy policy. |
| `GITHUB_TOKEN` | Optional, build only: lifts GitHub's API rate limit when reading releases. A fine-grained token with read-only access to public repositories is enough. |

- **For the live site:** add the `PUBLIC_*` values in the app repository under **Settings → Secrets and variables → Actions → Variables**, then run the Website workflow. `GITHUB_TOKEN` is already provided there.
- **Locally:** copy `.env.example` to `.env` and fill it in. `.env` is git-ignored; never commit it. (`GITHUB_TOKEN` must be exported in your shell for local builds.)

## 5. Replace placeholders and check the facts

All shared facts live in **`src/data/site.mjs`**:

- `email` and `emailWork`: the addresses shown on the site. They are public on the page, so expect some spam; a dedicated address such as `hello@maurf.com` is worth setting up later.
- `social`: only GitHub for now. Add your X, Discord, YouTube or LinkedIn profiles here; they appear in the Organization structured data.
- `repo`, `releases`, `issues`, `license`: the app repository. Change them if it moves.
- `signed`: set `windows` and/or `macos` to `true` once the release workflow signs those installers. The SmartScreen and Gatekeeper notes then disappear from the download page and docs.

Also worth a read before launch: the roadmap list in `src/pages/about.astro` (taken from your phase plan; remove anything you no longer plan).

## 6. New releases go live on their own

Nothing to set up. The Website workflow runs after every Release workflow, so the version, download links, checksums, changelog and RSS feed update within minutes of a release. Each version's notes come from its section of `CHANGELOG.md` in the app repository (`scripts/release/bump-version.sh` adds the section), so a feature shows up on the site once it is written there and released. The download page also asks GitHub, in the visitor's browser, for any release newer than the build.

## 7. The checks

Two workflows in the app repository's `.github/workflows/`:

- **Website** (every pull request and push to `main` that touches `maurf-website/site/`, and after each release): unit tests, build, SEO audit (`scripts/seo-audit.mjs`) and Lighthouse CI on five key pages, then the deploy from step 1. Thresholds are in `lighthouserc.json`: performance 0.85, accessibility 0.95, SEO 0.95 on mobile.
- **Website checks** (Mondays): the audit, broken links including external ones, sitemap and robots on the live site, and Lighthouse on the live site (once `LIVE_URL` is set).

Website only runs when the site changes, so don't mark its **check** job as a required status check: pull requests that only change the app would wait for it forever.

## 8. Review the privacy policy and terms

`src/pages/privacy.astro` and `src/pages/terms.astro` are plain-language drafts, marked as drafts on the page. Before relying on them:

1. Have a legal professional review both, especially for the places you operate and your users' locations (for example GDPR in the EU and UK).
2. Add your legal entity name and, in the terms, the governing law and jurisdiction.
3. If you enable analytics, name the service in the privacy policy.
4. Remove the "Draft" notes and update the `updated` date at the top of each file.

## 9. Publishing a blog post

1. Pick a topic from the gap list in `seo/keyword-map.md`. Check no existing page already targets the same query.
2. Create `src/content/blog/<short-url-slug>.md`. The file name becomes the URL, so use plain words with hyphens.
3. Front matter (copy from an existing post):
   - `title`: the `<title>`, under about 60 characters, main keyword near the start.
   - `h1`: the headline on the page.
   - `description`: 120 to 160 characters, a true one-sentence summary.
   - `published`: today's date. Use `updated` when you revise it later.
   - `tags`: two or three, reusing existing tags where they fit.
4. Write it: a one-sentence answer in the first paragraph, descriptive `##` subheadings, short paragraphs, and only facts that are true of the app today. Unreleased features are "planned".
5. Link to at least one product page and one docs page with descriptive link text, and add a link to the new post from one related existing page.
6. Run `npm run build && npm run audit` and fix anything it reports. The social image is generated automatically.
7. Commit and push. The post appears in the blog list, the sitemap and the RSS feed.
8. Optional: in Search Console, inspect the new URL and request indexing. Update the gap list's status in `seo/keyword-map.md`.

Docs pages work the same way in `src/content/docs/` (front matter also needs `section`, `order` and `summary`).

## 10. OpenSEO and the monthly routine

- `seo/keyword-map.md` maps every page to one search intent. It has no search volumes yet, because none were available when it was written and none were guessed. Fill them from OpenSEO or Search Console exports.
- Drop exports into `seo/inputs/` (its README lists which ones).
- Connect OpenSEO's MCP server to your Claude Code session if you want an assistant to run its keyword research, audits, rank tracking and AI visibility checks directly. Keep any paid API keys (for example DataForSEO) in `.env` or CI secrets, never in the repo, and keep requests small.
- Follow `seo/MONTHLY_CHECKLIST.md` once a month. Lighthouse results and what was fixed are in `seo/lighthouse.md`.

## 11. When the app repository goes private

Visitors and installed copies of Maurf can't download anything from a private repository, so the releases move to this site's own server at `https://maurf.com/downloads/`. The code stays private.

1. **Finish step 1 first:** the site is live on MilesWeb over HTTPS and GitHub has the `DEPLOY_*` settings from step 4. Releases go up with the same SSH deploy key.
2. **Turn it on.** In the app repository, **Settings → Secrets and variables → Actions → Variables**, add `RELEASES_URL` = `https://maurf.com/downloads`. From the next release on:
   - the Release workflow uploads the installers to `downloads/vX.Y.Z/` and then `update.json` and `latest.json` to `downloads/` (betas only move `downloads/beta/update.json`);
   - the app is built to check `https://maurf.com/downloads/update.json` for updates;
   - the download page links the files on maurf.com and checks `downloads/latest.json` for a newer release;
   - the Website deploy never touches `downloads/`.
   Updates stay safe on a shared host: the app installs a package only if its signature matches the update key that only you hold (RELEASING.md, 1.2), so a changed file on the server is refused.
3. **Release once while the repository is still public.** Copies already installed look for updates on GitHub. Run `scripts/release/bump-version.sh X.Y.Z` and push the tag: that release's `update.json` on GitHub links the files on maurf.com, so those copies update to it and from then on check maurf.com. Leave the repository public for a couple of weeks so people who open Maurf less often get it too; anyone who misses the window downloads Maurf again from the website.
4. **Make the app repository private** (Settings → General → Danger Zone). Each release still gets a copy on GitHub (now private), and the Website workflow keeps rebuilding the site after each release.
5. **Disk space:** each release adds about 300 MB to `downloads/`. Now and then delete old `downloads/v…` folders in cPanel → **File Manager**, keeping the newest one.

The other way, a small public repository for releases (`RELEASES_REPO`), is described in RELEASING.md, section 1.1.

## 12. Usage analytics (the app's anonymous usage data)

The app sends anonymous usage events to `https://maurf.com/api/collect` (`public/api/collect.php`), which stores them in a MySQL database on MilesWeb. The dashboard is `https://maurf.com/admin/analytics/`. The privacy policy's "Anonymous usage data" section lists exactly what is sent; `src-tauri/src/modules/telemetry.rs` in the app is the one place that decides it.

1. **Database.** mPanel → **Databases → MySQL**: create a database and a user with all privileges on it.
2. **Settings file.** On the server, `~/maurf-private/analytics.php` (outside `public_html`, permissions 600) holds the database login, the dashboard sign-in and an optional GitHub token. The template is `server/analytics.config.example.php`. Edit it in mPanel's **File Manager**; it never goes in git or in the app. The website deploy never touches that folder.
3. **Tables** are created on the first event or the first dashboard visit.
4. **Downloads.** The download buttons go through `/api/download`, which adds one to the count for that day, release and file type, then redirects to the file. In-app updates are not counted. The dashboard's GitHub section reads release download counts from the GitHub API, cached for an hour; while the repository is private it needs a fine-grained token with read-only **Contents** access in `github_token`.
5. **Cleanup** needs no cron: once a day, an incoming event deletes raw events older than 12 months (`DELETE FROM events WHERE created_at < UTC_TIMESTAMP() - INTERVAL 12 MONTH`). Installs, sessions, token totals and download counts are kept. To run it on a schedule instead, add that query as an mPanel cron job.
6. **Limits.** At most 64 KB and 100 events per request, 30 requests per install and 300 per address every 10 minutes; unknown events and properties are dropped. Addresses are only used, hashed, for those limits and are never stored.

Where the dashboard's numbers come from:

- **Online now**: installs whose session sent a heartbeat (every 5 minutes) in the last 10 minutes and has not closed.
- **Active (24 hours, 7 days, 30 days)**: installs with a session heartbeat in that window.
- **Hours used** and **average session**: `sessions.duration_seconds`, from launch to the last heartbeat, or the exact time the app reports when it closes.
- **Installs**, **new installs per day**, **versions** and **operating systems**: the `installs` table (first seen, last seen, latest version and OS).
- **Top features**: `events` in the last 30 days, by name and their one property (mode, role, tool, action, CLI).
- **Tokens**: `token_usage`, summed from each install's token counts per model (input, output, cached, requests).
- **Downloads**: `downloads` (website buttons) and the GitHub API.

## What to expect from search

Search rankings take **weeks to months**, and nobody can guarantee them. A new domain usually needs time before Google trusts it; expect the first impressions within a few weeks of submitting the sitemap and meaningful traffic only after months of steady work. What moves rankings, in rough order: content that genuinely answers what people search for, links from other real sites (a launch post, the GitHub README, communities where developers discuss AI tools), and consistency (publishing and updating regularly, keeping pages fast and accurate). The technical groundwork here (fast pages, clean structure, structured data, sitemap) removes obstacles; it doesn't create demand on its own.

Avoid anything that promises quick rankings: bought links, link exchanges, AI-generated filler pages, fake reviews or keyword stuffing. They break Google's spam policies and can get the site removed from results.
