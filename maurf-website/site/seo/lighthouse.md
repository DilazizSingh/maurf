# Lighthouse results

Lighthouse 12.8, run locally on the production build served with gzip (like a CDN host would). Mobile uses Lighthouse's default simulated slow 4G and mid-range phone; desktop uses `--preset=desktop`. Scores move a few points between runs; the mobile home page is the median of three.

Scores: Performance / Accessibility / Best practices / SEO. LCP, CLS and TBT are the lab metrics behind Core Web Vitals (TBT stands in for INP in the lab).

## 2026-12-09, first run of the multi-page site

| Page | Mobile | LCP | CLS | TBT | Desktop |
|---|---|---|---|---|---|
| Home | 91 / 100 / 100 / 100 | 2.6 s | 0.004 | 270 ms | 100 / 100 / 100 / 100 (page weight about 16 MB, mostly the hero video) |
| Features | 100 / 100 / 100 / 100 | 1.8 s | 0 | 0 ms | 100 / 100 / 100 / 100 |
| Download | 98 / 96 / 93 / 100 | 2.3 s | 0 | 0 ms | 100 / 96 / 96 / 100 |
| Live demo | 99 / 100 / 100 / 100 | 2.1 s | 0 | 0 ms | 100 / 100 / 100 / 100 |
| Blog post | 100 / 100 / 100 / 100 | 1.8 s | 0 | 0 ms | 100 / 100 / 100 / 100 |

What hurt, and the fix:

- **Home LCP:** the hero poster was no longer preloaded, and on phones it faded in with the intro animation. Restored `preload` with `fetchpriority="high"` and show the poster at once on phones.
- **Home TBT:** the letter-scramble intro forced layout on every frame. Phones now get the plain word reveal.
- **Home page weight:** the 15 MB hero video was replaced by a 1.3 MB web encode (`hero-loop.mp4`; the original file is still served at its old URL).
- **Render-blocking CSS:** stylesheets are now inlined (`build.inlineStylesheets: 'always'`).
- **Download page:** a hidden button still rendered (`.btn` beat the `hidden` attribute; `[hidden]` now wins everywhere), the app icon had no 2x source, no preconnect to the GitHub API, and the browser called the API even right after a rebuild.
- **Caching:** long cache lifetimes for root images, the video and fingerprinted assets (`public/_headers`).

## 2026-12-09, after the fixes

| Page | Mobile | LCP | CLS | TBT | Desktop |
|---|---|---|---|---|---|
| Home | 92 / 100 / 100 / 100 (runs: 86, 93, 92) | 2.4 s | 0 | 250–440 ms | 100 / 100 / 100 / 100, page weight 1.5 MB |
| Features | 99–100 / 100 / 100 / 100 | 1.8 s | 0 | 0 ms | 100 / 100 / 100 / 100 |
| Download | 99 / 100 / 100 / 100 | 2.0 s | 0 | 0 ms | 100 / 100 / 100 / 100 |
| Live demo | 98–99 / 100 / 100 / 100 | 2.3 s | 0 | 0 ms | 100 / 100 / 100 / 100 |
| Blog post | 100 / 100 / 100 / 100 | 1.8 s | 0 | 0 ms | 100 / 100 / 100 / 100 |

Remaining: the home page's intro animation (GSAP) still costs 250–440 ms of main-thread time on a simulated mid-range phone, and the 3D journey section adds about 1,300 DOM nodes. Both are part of the brand experience; the next step, if field data in Search Console shows poor INP, is to load GSAP after first paint and simplify the journey on phones.

## In CI

`lighthouserc.json` runs the same five pages three times on every pull request and fails it when the median drops below: performance 0.85, accessibility 0.95, SEO 0.95, or CLS above 0.1. Best practices below 0.9 and LCP above 2.5 s warn. Adjust the numbers in that file; reports are attached to each run as the `lighthouse-reports` artifact.
