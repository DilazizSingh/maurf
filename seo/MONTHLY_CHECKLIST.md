# Monthly SEO routine

About an hour, once a month. Free tools only, plus OpenSEO if it is running.

## 1. Search Console and Bing (20 min)

- [ ] Export queries and pages for the last 28 days into `seo/inputs/` (see its README).
- [ ] **Coverage:** Indexing → Pages. Any page "Discovered, not indexed" or "Crawled, not indexed"? Strengthen its internal links or content; never add filler.
- [ ] **Low CTR, high impressions:** for queries in positions 1–10 with low CTR, rewrite that page's title and meta description so they answer the query more directly. Keep them true.
- [ ] **Queries without a page:** note real questions people search that no page answers. Add them to the gap list in `keyword-map.md`.
- [ ] Check **Enhancements** for structured data errors (Breadcrumbs, FAQ, Articles).
- [ ] Bing Webmaster Tools: Site Explorer and Search Performance, same checks.

## 2. OpenSEO checks (15 min, if available)

- [ ] Run the site audit on https://maurf.com. Fix anything `npm run audit` did not already catch.
- [ ] Rank tracking for each cluster's primary keyword. Note big moves in the keyword map change log.
- [ ] AI visibility check for the questions in the keyword map ("what is an agentic IDE", "multi-agent coding", "bring your own API key IDE"). If answers misstate Maurf, make the relevant page's first paragraph clearer.
- [ ] Keyword research for one new seed topic only. Small, targeted requests; never bulk or loops.

## 3. Update the keyword map (10 min)

- [ ] Replace `—` with real volume and difficulty where you now have data.
- [ ] Re-rank the content gap list by value and difficulty.
- [ ] Check no two pages compete for the same primary keyword.

## 4. Publish (rest of the month)

- [ ] Write the top item from the gap list (checklist in `SETUP.md`, "Publishing a blog post").
- [ ] Refresh one older post: check facts against the current app, update the `updated` date.

## 5. Speed and health (10 min)

- [ ] Look at the latest **Scheduled checks** run in GitHub Actions: broken links, sitemap, Lighthouse.
- [ ] Search Console → Core Web Vitals: any URLs "Needs improvement" or "Poor"? Fix them before writing new content.
- [ ] If Lighthouse thresholds in `lighthouserc.json` keep failing, fix the cause; don't lower the bar without a reason written in the commit.

Rankings move over weeks and months. Judge trends over three months, not single days.
