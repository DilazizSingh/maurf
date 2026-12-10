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
4. **Let GitHub deploy.** In cPanel → **FTP Accounts**, create an account (for example `deploy@maurf.com`) whose directory is the site's folder from step 1. Then in the app repository on GitHub: **Settings → Secrets and variables → Actions**:
   - Variables tab: `FTP_SERVER` = the FTP server cPanel shows for that account (**Configure FTP Client**), and `LIVE_URL` = `https://maurf.com`. If the deploy log reports a certificate error, use the server's own hostname from your MilesWeb welcome email instead. Add `FTP_DIR` (for example `/public_html`) only if you use an FTP account that is not limited to the site's folder.
   - Secrets tab: `FTP_USERNAME` and `FTP_PASSWORD`.
5. **Deploy:** **Actions → Website → Run workflow** on `main`, then open https://maurf.com.

The upload is encrypted (FTPS) and mirrors the build: files the new build no longer has are deleted from the folder, except `.well-known/` (used by AutoSSL) and `cgi-bin/`. It refuses to run if the folder looks like your hosting account's home folder rather than the website's.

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

Visitors and installed copies of Maurf can't download anything from a private repository, so releases move to a small public one. The code stays private.

1. **Create the public repository**, for example `DilazizSingh/maurf-releases`, with a README (it needs one commit). Its Releases hold the installers, update manifests and notes; its Issues tab can be the public bug tracker.
2. **Let the app repository publish there.** Create a fine-grained token (GitHub → Settings → Developer settings → Fine-grained tokens) with access to only that repository and **Contents: Read and write**. In the app repository add the secret `RELEASES_TOKEN` (the token) and the variable `RELEASES_REPO` (`DilazizSingh/maurf-releases`). Release builds from then on publish there and check for updates there.
3. **Point the site at it.** In `src/lib/releases.mjs` set `REPO` to the releases repository. In `src/data/site.mjs` point `releases`, `releasesFeed`, `issues`, `newIssue` and `social` at it, and remove or replace `repo` and `license`. Also search the pages for `github.com/DilazizSingh/maurf` (home "View the source" button, FAQ, 404, features, the docs "Suggest an edit" link).
4. **Fix the claims.** The site calls Maurf "free, open-source" (`SITE.definition` in `src/data/site.mjs` and several pages). Change that if the code is no longer public.
5. **Move existing users over before you switch.** Copies already installed look for updates in `DilazizSingh/maurf`. While it is still public, release a new version (it goes to the new repository), then give the old repository a release with that version's manifests so those copies find it:
   ```bash
   v=v1.2.3   # the version you just released
   gh release download "$v" -R DilazizSingh/maurf-releases -p update.json -p latest.json -D /tmp/handover
   gh release create "$v" /tmp/handover/* -R DilazizSingh/maurf --title "Maurf ${v#v}" --notes "Maurf ${v#v}"
   ```
   The manifests link to the new repository's files, so each copy updates and from then on checks there. Beta testers read the `beta-channel` release instead: after a beta release, also run `gh release upload beta-channel /tmp/handover/update.json -R DilazizSingh/maurf --clobber`. Leave the old repository public for a few weeks so people who open Maurf less often get it too; anyone who misses the window has to download Maurf again from the website.
6. **Make the app repository private** (Settings → General → Danger Zone). The Website workflow keeps running there and still rebuilds the site after each release.

## What to expect from search

Search rankings take **weeks to months**, and nobody can guarantee them. A new domain usually needs time before Google trusts it; expect the first impressions within a few weeks of submitting the sitemap and meaningful traffic only after months of steady work. What moves rankings, in rough order: content that genuinely answers what people search for, links from other real sites (a launch post, the GitHub README, communities where developers discuss AI tools), and consistency (publishing and updating regularly, keeping pages fast and accurate). The technical groundwork here (fast pages, clean structure, structured data, sitemap) removes obstacles; it doesn't create demand on its own.

Avoid anything that promises quick rankings: bought links, link exchanges, AI-generated filler pages, fake reviews or keyword stuffing. They break Google's spam policies and can get the site removed from results.
