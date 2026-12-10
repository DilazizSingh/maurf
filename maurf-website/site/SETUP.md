# Setting up maurf.com

The site is built and checked; these are the steps only you can do, because they need your accounts. Plan about an hour for steps 1 to 5. Each step says where it happens.

## 0. The basics

The site is a static Astro project in this folder. Everything it needs is in the repo.

```bash
npm install
npm run dev        # local preview at http://localhost:4321
npm run build      # production build into dist/
npm test           # unit tests
npm run audit      # SEO audit of dist/ (run after a build)
npm run check      # all three in order
```

Release data (version, download links, checksums, changelog) is fetched from GitHub during the build. If GitHub can't be reached, the build uses the last good copy in `src/data/releases.json`.

## 1. Host the site and connect maurf.com (with HTTPS)

**Recommended: Cloudflare Pages.** It's free, gives you HTTPS automatically, and reads the `public/_headers` file for caching and security headers. Netlify also reads `_headers` and works the same way.

1. In Cloudflare, go to **Workers & Pages → Create → Pages → Connect to Git** and pick this repository.
2. Build settings:
   - Build command: `npm run build`
   - Build output directory: `dist`
   - Environment variable: `NODE_VERSION` = `24`
3. Deploy. You get a `*.pages.dev` address; check the site there.
4. **Custom domain:** in the Pages project open **Custom domains → Set up a custom domain**, enter `maurf.com`, and follow the DNS instructions. If the domain's DNS is already on Cloudflare this is one click; otherwise point your registrar's nameservers to Cloudflare, or add the CNAME record it shows you.
5. Add `www.maurf.com` too, then create a **Redirect Rule** (Rules → Redirect Rules) that sends `www.maurf.com/*` to `https://maurf.com/${1}` with status **301**, so search engines see one address.
6. HTTPS: certificates are issued automatically within minutes. Under **SSL/TLS → Edge Certificates**, turn on **Always Use HTTPS**.

Other hosts: any static host works (upload `dist/`). GitHub Pages works but ignores `_headers`, so you lose the cache headers, and the release refresh in step 6 needs a deploy workflow instead of a deploy hook.

## 2. Google Search Console

1. Go to [search.google.com/search-console](https://search.google.com/search-console) and add a property.
2. Choose **Domain** and enter `maurf.com`. Google shows a DNS TXT record; add it at your DNS provider (Cloudflare: DNS → Records → Add record → TXT). This verifies every subdomain and both http and https at once, and needs no change to the site.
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

- **On Cloudflare Pages:** Settings → Variables and Secrets. Add them for Production, then redeploy.
- **Locally:** copy `.env.example` to `.env` and fill it in. `.env` is git-ignored; never commit it. (`GITHUB_TOKEN` must be exported in your shell for local builds.)

## 5. Replace placeholders and check the facts

All shared facts live in **`src/data/site.mjs`**:

- `email` and `emailWork`: the addresses shown on the site. They are public on the page, so expect some spam; a dedicated address such as `hello@maurf.com` is worth setting up later.
- `social`: only GitHub for now. Add your X, Discord, YouTube or LinkedIn profiles here; they appear in the Organization structured data.
- `repo`, `releases`, `issues`, `license`: the app repository. Change them if it moves.
- `signed`: set `windows` and/or `macos` to `true` once the release workflow signs those installers. The SmartScreen and Gatekeeper notes then disappear from the download page and docs.

Also worth a read before launch: the roadmap list in `src/pages/about.astro` (taken from your phase plan; remove anything you no longer plan).

## 6. Rebuild the site when Maurf ships a release

The download page already checks GitHub in the visitor's browser, so a new release shows up even before a rebuild. To also refresh the changelog, release notes, structured data and the no-JavaScript version, connect the release-refresh workflow (`.github/workflows/release-refresh.yml`). It needs no change to the app repository.

1. In Cloudflare Pages: **Settings → Builds → Deploy hooks → Add deploy hook** (branch `main`). Copy the URL.
2. In this website repository on GitHub: **Settings → Secrets and variables → Actions**:
   - Secrets tab: add `DEPLOY_HOOK_URL` with that URL.
   - Variables tab: add `LIVE_URL` = `https://maurf.com`.
3. Done. Every hour the workflow compares the newest release with `https://maurf.com/release.json` and calls the hook only when they differ. You can also run it by hand from the **Actions** tab (Release refresh → Run workflow).

GitHub pauses scheduled workflows in a repository with no activity for 60 days. If that happens, the Actions tab shows a banner; click **Enable workflow**.

Want instant rebuilds instead of hourly? Anything that can make an HTTP request can trigger the same workflow with a `repository_dispatch` event of type `maurf-release`, or call the deploy hook directly.

## 7. Turn on the checks

The repository has three workflows:

- **CI** (every pull request and push to `main`): unit tests, build, SEO audit (`scripts/seo-audit.mjs`), and Lighthouse CI on five key pages. Thresholds are in `lighthouserc.json`: performance 0.85, accessibility 0.95, SEO 0.95 on mobile.
- **Scheduled checks** (Mondays): the audit, broken links including external ones, sitemap and robots on the live site, and Lighthouse on the live site (once `LIVE_URL` is set).
- **Release refresh** (hourly): step 6.

To block merges that fail: **Settings → Branches → Add branch protection rule** for `main`, tick **Require status checks to pass**, and select **check** from the CI workflow.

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

## What to expect from search

Search rankings take **weeks to months**, and nobody can guarantee them. A new domain usually needs time before Google trusts it; expect the first impressions within a few weeks of submitting the sitemap and meaningful traffic only after months of steady work. What moves rankings, in rough order: content that genuinely answers what people search for, links from other real sites (a launch post, the GitHub README, communities where developers discuss AI tools), and consistency (publishing and updating regularly, keeping pages fast and accurate). The technical groundwork here (fast pages, clean structure, structured data, sitemap) removes obstacles; it doesn't create demand on its own.

Avoid anything that promises quick rankings: bought links, link exchanges, AI-generated filler pages, fake reviews or keyword stuffing. They break Google's spam policies and can get the site removed from results.
