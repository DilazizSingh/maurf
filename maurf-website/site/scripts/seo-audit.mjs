// SEO audit of a built site, with no dependencies: node scripts/seo-audit.mjs [dist]
// Errors fail the run (exit 1); warnings are printed for a human to judge.
// Checks: titles, descriptions, one h1 and heading order, canonicals, social tags, image alt text and
// dimensions, broken internal links and anchors, JSON-LD, sitemap and robots.txt, orphan and thin pages.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const DIST = process.argv[2] ?? 'dist';
const SITE = 'https://maurf.com';
const errors = [];
const warnings = [];
const err = (page, msg) => errors.push(`${page}: ${msg}`);
const warn = (page, msg) => warnings.push(`${page}: ${msg}`);

const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const htmlFiles = walk(DIST).filter((f) => f.endsWith('.html'));
const toPath = (file) => `/${relative(DIST, file).replace(/\\/g, '/')}`.replace(/index\.html$/, '').replace(/\.html$/, '');
const decode = (s = '') => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}(?:="([^"]*)")?(?=[\\s>/])`));
  return m ? (m[1] ?? '') : undefined;
};
const meta = (html, key) => {
  for (const tag of html.match(/<meta\b[^>]*>/g) ?? []) if (attr(tag, 'name') === key || attr(tag, 'property') === key) return decode(attr(tag, 'content'));
  return undefined;
};
const text = (html) => decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Resolves an internal href to a built file, or null. */
function resolve(href) {
  const [path] = href.split(/[?#]/);
  const candidates = [join(DIST, path), join(DIST, path, 'index.html'), join(DIST, `${path}.html`)];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

const pages = htmlFiles.map((file) => {
  const html = readFileSync(file, 'utf8');
  return { file, path: toPath(file), html, noindex: /<meta name="robots" content="[^"]*noindex/.test(html) };
});
const inbound = new Map(pages.map((p) => [p.path, 0]));
const seen = { title: new Map(), description: new Map(), body: new Map() };
const idsOf = new Map(pages.map((p) => [p.file, new Set([...p.html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]));

for (const p of pages) {
  const { html, path } = p;
  const title = decode(html.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.trim());
  const description = meta(html, 'description');

  if (!/<html[^>]+lang="/.test(html)) err(path, 'missing <html lang>');
  if (!title) err(path, 'missing <title>');
  else {
    if (title.length > 65) warn(path, `title is ${title.length} characters (aim for 65 or fewer): "${title}"`);
    if (title.length < 15) warn(path, `title is short: "${title}"`);
    if (!p.noindex) seen.title.set(title, [...(seen.title.get(title) ?? []), path]);
  }
  if (!description) err(path, 'missing meta description');
  else {
    if (description.length > 165 || description.length < 70) warn(path, `description is ${description.length} characters (aim for 70 to 165)`);
    if (!p.noindex) seen.description.set(description, [...(seen.description.get(description) ?? []), path]);
  }

  // Headings
  const headings = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
  const h1s = headings.filter((h) => h === 1).length;
  if (h1s !== 1) err(path, `${h1s} <h1> elements (want exactly 1)`);
  headings.forEach((h, i) => {
    if (i > 0 && h > headings[i - 1] + 1) warn(path, `heading jumps from h${headings[i - 1]} to h${h}`);
  });

  // Canonical and social
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  if (!p.noindex) {
    if (!canonical) err(path, 'missing canonical');
    else if (canonical !== `${SITE}${path}`) err(path, `canonical ${canonical} does not match ${SITE}${path}`);
  }
  for (const key of ['og:title', 'og:description', 'og:image', 'og:url', 'twitter:card']) if (!meta(html, key)) err(path, `missing ${key}`);
  const og = meta(html, 'og:image');
  if (og?.startsWith(SITE) && !resolve(og.slice(SITE.length))) err(path, `og:image not built: ${og}`);

  // Images
  for (const tag of html.match(/<img\b[^>]*>/g) ?? []) {
    if (attr(tag, 'alt') === undefined) err(path, `image without alt: ${attr(tag, 'src')}`);
    if (!attr(tag, 'width') || !attr(tag, 'height')) warn(path, `image without width/height (layout shift): ${attr(tag, 'src')}`);
  }

  // Links
  let outlinks = 0;
  for (const [, raw] of html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
    const href = decode(raw);
    if (href.startsWith(SITE)) warn(path, `absolute link to own site: ${href}`);
    if (!href.startsWith('/') || href.startsWith('//')) {
      if (href.startsWith('#') && href.length > 1 && !idsOf.get(p.file).has(decodeURIComponent(href.slice(1)))) err(path, `anchor not found: ${href}`);
      continue;
    }
    if (href.startsWith('/api/')) continue; // PHP endpoints on the server, not in dist
    const target = resolve(href);
    if (!target) {
      err(path, `broken link: ${href}`);
      continue;
    }
    const hash = href.split('#')[1];
    if (hash && target.endsWith('.html') && !idsOf.get(target)?.has(decodeURIComponent(hash))) err(path, `anchor not found: ${href}`);
    const tp = toPath(target);
    if (tp !== path && inbound.has(tp)) {
      inbound.set(tp, inbound.get(tp) + 1);
      outlinks++;
    }
  }
  if (!p.noindex && outlinks < 5) warn(path, `only ${outlinks} internal links out`);

  // Structured data
  for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let data;
    try {
      data = JSON.parse(json);
    } catch (e) {
      err(path, `invalid JSON-LD: ${e.message}`);
      continue;
    }
    if (data['@context'] !== 'https://schema.org') err(path, 'JSON-LD without schema.org @context');
    for (const node of data['@graph'] ?? [data]) {
      const need = {
        BlogPosting: ['headline', 'datePublished', 'image', 'author'],
        TechArticle: ['headline', 'datePublished', 'image', 'author'],
        FAQPage: ['mainEntity'],
        BreadcrumbList: ['itemListElement'],
        SoftwareApplication: ['name', 'operatingSystem', 'applicationCategory', 'offers'],
        Organization: ['name', 'url', 'logo'],
      }[node['@type']] ?? [];
      for (const k of need) if (node[k] === undefined || node[k] === '') err(path, `${node['@type']} missing ${k}`);
      if (node['@type'] === 'AggregateRating' || node.aggregateRating || node.review) err(path, 'rating or review markup without real reviews');
    }
  }

  // Thin and duplicate content
  const main = html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? '';
  const words = text(main).split(' ').filter(Boolean).length;
  if (!p.noindex && words < 250) warn(path, `thin content: ${words} words in <main>`);
  const body = text(main).slice(0, 4000);
  if (body) seen.body.set(body, [...(seen.body.get(body) ?? []), path]);
}

for (const [kind, map] of Object.entries(seen)) {
  for (const [value, paths] of map) if (paths.length > 1) err(paths.join(', '), `duplicate ${kind}${kind === 'body' ? '' : `: "${value}"`}`);
}
for (const p of pages) if (!p.noindex && p.path !== '/' && inbound.get(p.path) === 0) err(p.path, 'orphan page: no internal links point to it');

// Sitemap and robots
const sitemap = existsSync(join(DIST, 'sitemap.xml')) ? readFileSync(join(DIST, 'sitemap.xml'), 'utf8') : '';
if (!sitemap) err('sitemap.xml', 'missing');
const listed = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(SITE, '')));
for (const p of pages) {
  if (p.noindex && listed.has(p.path)) err('sitemap.xml', `lists noindex page ${p.path}`);
  if (!p.noindex && !listed.has(p.path)) err('sitemap.xml', `missing ${p.path}`);
}
for (const loc of listed) if (!resolve(loc)) err('sitemap.xml', `lists missing page ${loc}`);
const robots = existsSync(join(DIST, 'robots.txt')) ? readFileSync(join(DIST, 'robots.txt'), 'utf8') : '';
if (!/Sitemap:\s*https:\/\/maurf\.com\/sitemap\.xml/.test(robots)) err('robots.txt', 'missing Sitemap line');
if (/^Disallow:\s*\/\s*$/m.test(robots)) err('robots.txt', 'blocks the whole site');

console.log(`Audited ${pages.length} pages (${pages.filter((p) => !p.noindex).length} indexable, ${listed.size} in sitemap).`);
if (warnings.length) console.log(`\nWarnings (${warnings.length}):\n  ${warnings.join('\n  ')}`);
if (errors.length) {
  console.log(`\nErrors (${errors.length}):\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
console.log('\nNo errors.');
