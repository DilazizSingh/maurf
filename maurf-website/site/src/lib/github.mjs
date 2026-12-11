// Build-time release data. Each source falls back to the next, and the last good answer is kept in
// src/data/releases.json so a build without network (or over the API rate limit) still has real data.
// Set GITHUB_TOKEN in CI to lift the API limit; it is only sent to api.github.com and never written anywhere.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fromApiRelease, fromLatestJson, REPO, SERVER } from './releases.mjs';

// From the site root (where npm runs), not this file: a build runs this module from a bundled chunk, so a path
// relative to it never reached src/data and the fallback stayed on an old release.
const CACHE = new URL('src/data/releases.json', pathToFileURL(`${process.cwd()}/`));
const TIMEOUT = 10_000;

const readCache = () => {
  try {
    return JSON.parse(readFileSync(CACHE, 'utf8'));
  } catch {
    return { latest: null, releases: [] };
  }
};

async function get(url, headers = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': 'maurf-website-build', ...headers }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res;
}

const api = (path) => {
  const token = process.env.GITHUB_TOKEN;
  return get(`https://api.github.com/repos/${REPO}${path}`, {
    Accept: 'application/vnd.github.html+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }).then((r) => r.json());
};

const decode = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** The public Atom feed: no API limit, but only the latest releases and no assets. */
async function fromAtom() {
  const xml = await (await get(`https://github.com/${REPO}/releases.atom`)).text();
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const pick = (re) => e.match(re)?.[1] ?? '';
    const url = pick(/<link[^>]*href="([^"]+)"/);
    return {
      tag: url.split('/').pop(),
      name: decode(pick(/<title>([\s\S]*?)<\/title>/)),
      date: pick(/<updated>([^<]+)<\/updated>/),
      url,
      html: decode(pick(/<content type="html">([\s\S]*?)<\/content>/)),
      prerelease: false,
    };
  });
}

async function load() {
  const cache = readCache();
  let latest = null;
  let releases = null;

  try {
    const url = SERVER ? `${SERVER}/latest.json` : `https://github.com/${REPO}/releases/latest/download/latest.json`;
    latest = fromLatestJson(await (await get(url)).json());
  } catch (e) {
    console.warn(`[releases] latest.json: ${e.message}`);
  }

  try {
    const list = await api('/releases?per_page=50');
    releases = list
      .filter((r) => !r.draft)
      .map((r) => ({ tag: r.tag_name, name: r.name || r.tag_name, date: r.published_at, url: r.html_url, html: r.body_html || '', prerelease: r.prerelease }));
    // GitHub's copy links GitHub's files: only a fallback while releases are not on the server.
    if (!SERVER) latest ??= fromApiRelease(list.find((r) => !r.draft && !r.prerelease));
  } catch (e) {
    console.warn(`[releases] API: ${e.message}`);
    try {
      releases = await fromAtom();
    } catch (e2) {
      console.warn(`[releases] Atom: ${e2.message}`);
    }
  }

  latest ??= cache.latest;
  releases ??= cache.releases;
  if (latest || releases.length) {
    try {
      writeFileSync(CACHE, `${JSON.stringify({ latest, releases }, null, 2)}\n`);
    } catch {
      // read-only checkout: the cache stays as committed
    }
  }
  return { latest, releases };
}

let once;
let at = 0;
/**
 * { latest: release | null, releases: [{ tag, name, date, url, html, prerelease }] }. Fetched once per build; a dev
 * server that stays up refetches after 5 minutes, so a new release shows without a restart.
 */
export const releaseData = () => {
  if (!once || Date.now() - at > 5 * 60_000) {
    once = load();
    at = Date.now();
  }
  return once;
};
