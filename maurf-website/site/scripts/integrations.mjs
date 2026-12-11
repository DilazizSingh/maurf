// Two build steps that run on the finished HTML, so no page can be forgotten:
//  - sitemap.xml from every built page that may be indexed
//  - a 1200x630 social image per page, drawn from its og:title (dist/og/<slug>.png)
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SITE, ogSlug } from '../src/data/site.mjs';
import { cspFor, withCsp } from '../src/lib/csp.mjs';

// librsvg finds the brand font through this fontconfig file, so images look the same on any build host.
const FONT_DIR = fileURLToPath(new URL('./og/', import.meta.url));
const FC_FILE = fileURLToPath(new URL('./og/fonts.conf', import.meta.url));
writeFileSync(
  FC_FILE,
  `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${FONT_DIR}</dir><cachedir>${FONT_DIR}.cache</cachedir></fontconfig>\n`,
);
process.env.FONTCONFIG_FILE = FC_FILE;

const meta = (html, prop) => html.match(new RegExp(`<meta[^>]+(?:property|name)="${prop}"[^>]+content="([^"]*)"`))?.[1];
const unescape = (s = '') => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Greedy wrap by an average glyph width; good enough for one display font at one size. */
function wrap(text, size, width) {
  const per = Math.floor(width / (size * 0.5));
  const lines = [];
  for (const word of text.split(/\s+/)) {
    const last = lines[lines.length - 1];
    if (last && `${last} ${word}`.length <= per) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

const SECTIONS = { blog: 'Blog', docs: 'Docs', home: 'maurf.com' };

// The real wordmark, lifted from the site's Logo component (paths in a 983x427 box, antenna dot at 955,26).
const LOGO = readFileSync(new URL('../src/components/Logo.astro', import.meta.url), 'utf8');
const WORDMARK = [...LOGO.matchAll(/<path[^>]* d="([^"]+)"/g)].map(([, d]) => `<path d="${d}"/>`).join('');

function card(title, section) {
  let size = 84;
  let lines = wrap(title, size, 1000);
  while (lines.length > 3 && size > 52) lines = wrap(title, (size -= 8), 1000);
  const top = 330 - ((lines.length - 1) * size * 1.02) / 2;
  const text = lines
    .map((l, i) => `<text x="80" y="${top + i * size * 1.02}" font-family="Bricolage Grotesque" font-weight="700" font-size="${size}" letter-spacing="-1.5" fill="#fff">${esc(l)}</text>`)
    .join('');
  const crawl = Array.from({ length: 7 }, (_, i) => {
    const r = i === 6 ? 16 : 10;
    const fill = i < 5 ? '#c1ff72' : 'none';
    const stroke = i < 5 ? '#c1ff72' : '#3a3a3a';
    return `<circle cx="${92 + i * 34 + (i === 6 ? 8 : 0)}" cy="540" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="3"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#000"/>
  <circle cx="1040" cy="120" r="420" fill="#c1ff72" opacity="0.07"/>
  <g transform="translate(80 62) scale(0.13)"><g fill="#c1ff72" fill-rule="evenodd">${WORDMARK}</g><circle cx="955.3" cy="26.3" r="26" fill="#f28583"/></g>
  <text x="1120" y="104" text-anchor="end" font-family="Bricolage Grotesque" font-weight="500" font-size="26" fill="#8a8a8a">${esc(section)}</text>
  ${text}
  ${crawl}
  <circle cx="${92 + 6 * 34 + 8 + 30}" cy="518" r="7" fill="#f28583"/>
  <text x="1120" y="550" text-anchor="end" font-family="Bricolage Grotesque" font-weight="500" font-size="26" fill="#bdbdbd">AI coding agent IDE, built in Rust</text>
</svg>`;
}

export function site() {
  return {
    name: 'maurf-site',
    hooks: {
      'astro:build:done': async ({ dir, pages, logger }) => {
        const out = fileURLToPath(dir);
        const entries = [];
        for (const { pathname } of pages) {
          const path = `/${pathname}`.replace(/\/+$/, '/') || '/';
          const dirFile = `${out}${pathname}${pathname === '' || pathname.endsWith('/') ? '' : '/'}index.html`;
          const flatFile = `${out}${pathname.replace(/\/$/, '')}.html`; // 404.html
          const file = existsSync(dirFile) ? dirFile : flatFile;
          const html = existsSync(file) ? readFileSync(file, 'utf8') : '';
          if (!html) continue;
          entries.push({ path, html });
        }

        // Sitemap: indexable pages only.
        const urls = entries
          .filter(({ html }) => !/<meta name="robots" content="[^"]*noindex/.test(html))
          .map(({ path }) => `  <url><loc>${new URL(path, SITE.url).href}</loc></url>`)
          .sort();
        writeFileSync(`${out}sitemap.xml`, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
        logger.info(`sitemap.xml: ${urls.length} URLs`);

        // Social images.
        mkdirSync(`${out}og`, { recursive: true });
        const sharp = (await import('sharp')).default;
        let made = 0;
        for (const { path, html } of entries) {
          const slug = ogSlug(path);
          const title = unescape(meta(html, 'og:title') || SITE.name).replace(/\s*\|\s*Maurf$/, '');
          const section = SECTIONS[slug.split('-')[0]] ?? 'maurf.com';
          try {
            await sharp(Buffer.from(card(title, section))).png({ compressionLevel: 9, palette: true }).toFile(`${out}og/${slug}.png`);
            made++;
          } catch (e) {
            logger.warn(`og/${slug}.png: ${e.message}`);
            if (existsSync(`${out}og/home.png`)) copyFileSync(`${out}og/home.png`, `${out}og/${slug}.png`);
          }
        }
        logger.info(`og images: ${made}`);

        // Content-Security-Policy on every HTML file, error pages included (src/lib/csp.mjs).
        const sources = { analytics: process.env.PUBLIC_ANALYTICS_SRC, releases: process.env.RELEASES_URL };
        const htmlFiles = readdirSync(out, { recursive: true }).filter((f) => String(f).endsWith('.html'));
        for (const f of htmlFiles) {
          const html = readFileSync(`${out}${f}`, 'utf8');
          writeFileSync(`${out}${f}`, withCsp(html, cspFor(html, sources)));
        }
        logger.info(`content security policy: ${htmlFiles.length} pages`);
      },
    },
  };
}
