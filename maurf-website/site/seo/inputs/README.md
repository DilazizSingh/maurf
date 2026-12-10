# SEO inputs

Drop exports here so the keyword map and audits can use real numbers instead of guesses. Keep file names dated, for example `gsc-queries-2027-01.csv`. Exports contain no secrets, but **never put API keys or tokens in this folder** (DataForSEO, Search Console or any other): they belong in `.env` (git-ignored) or CI secrets.

| Export | Where to get it | What it is used for |
|---|---|---|
| `gsc-queries-YYYY-MM.csv` | Google Search Console → Performance → Search results → Queries tab → Export (last 28 days or 3 months) | Real queries, clicks, impressions, CTR and position per query. Fills the keyword map and finds pages with high impressions but low CTR (rewrite their titles and descriptions). |
| `gsc-pages-YYYY-MM.csv` | Same report, Pages tab | Which pages earn impressions, and which get none (thin or poorly linked). |
| `gsc-indexing-YYYY-MM.csv` | Search Console → Indexing → Pages → export | Pages that are not indexed and why. |
| `bing-queries-YYYY-MM.csv` | Bing Webmaster Tools → Search Performance → export | Same as GSC, for Bing (and the engines that use its index). |
| `openseo-keywords-<topic>-YYYY-MM.csv` | OpenSEO keyword research for a seed topic from `../keyword-map.md` | Volume and difficulty for the `—` columns in the keyword map. Keep requests small: one seed topic per export. |
| `openseo-audit-YYYY-MM.csv` | OpenSEO site audit of https://maurf.com | Issues to compare with `npm run audit` on the local build. |
| `openseo-ranks-YYYY-MM.csv` | OpenSEO rank tracking | Position over time for each cluster's primary keyword. |
| `openseo-ai-visibility-YYYY-MM.csv` | OpenSEO AI visibility check | Whether AI answer engines mention or cite Maurf for the seed questions. |
| `lighthouse-*.json` | Optional: `npx lighthouse <url> --output=json` | Extra runs beyond CI, e.g. on the live domain. |

When you add an export, update `../keyword-map.md` (replace `—` values with the number, the source and the month) and note it in its change log.
