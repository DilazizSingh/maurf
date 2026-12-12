// Release data in one shape, from either source the app's release pipeline offers:
// `latest.json` (read at build time; GitHub serves release files without CORS) or the
// GitHub REST API (CORS-enabled, used by the browser to pick up releases newer than the build).
// Shared by the build (src/lib/github.mjs) and the download page script (src/scripts/download.js).

// The public repository whose Releases hold the installers: the app's RELEASES_REPO variable once the code is private
// (the Website workflow passes it to the build), else the app repository. The browser gets it from the download page.
export const REPO = globalThis.process?.env?.RELEASES_REPO || 'DilazizSingh/maurf';
// Set when releases live on this site's own server (the app's RELEASES_URL variable, e.g. https://maurf.com/downloads):
// latest.json is read from there, and the download page fetches it from the same origin instead of asking GitHub.
export const SERVER = (globalThis.process?.env?.RELEASES_URL || '').replace(/\/+$/, '');

// Keys match `downloads` in latest.json; `match` finds the same file among a release's API assets.
export const PLATFORMS = [
  { key: 'macos-arm64', os: 'mac', label: 'macOS', arch: 'Apple Silicon', format: 'Disk image (.dmg)', match: /_aarch64\.dmg$/ },
  { key: 'macos-x64', os: 'mac', label: 'macOS', arch: 'Intel', format: 'Disk image (.dmg)', match: /_x64\.dmg$/ },
  { key: 'windows-x64', os: 'windows', label: 'Windows', arch: 'x64', format: 'Installer (.exe)', match: /_x64-setup\.exe$/ },
  { key: 'linux-x64-appimage', os: 'linux', label: 'Linux', arch: 'x64', format: 'AppImage, any distro', match: /\.AppImage$/ },
  { key: 'linux-x64-deb', os: 'linux', label: 'Linux', arch: 'x64', format: '.deb for Debian and Ubuntu', match: /\.deb$/ },
  { key: 'linux-x64-rpm', os: 'linux', label: 'Linux', arch: 'x64', format: '.rpm for Fedora and openSUSE', match: /\.rpm$/ },
];

/** The first platform of an OS is its recommended download. */
export const primaryFor = (os) => PLATFORMS.find((p) => p.os === os);

/**
 * An installer on maurf.com, as the link the download buttons use: through /api/download, which
 * counts it (per day, release and file type, nothing about the visitor) and sends the browser
 * on to the same file. Links anywhere else are left as they are.
 */
export function countedUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const m = u.pathname.match(/^\/downloads\/v([0-9][0-9A-Za-z.-]{0,40})\/([A-Za-z0-9][A-Za-z0-9._-]{0,120})$/);
  if (u.protocol !== 'https:' || u.hostname !== 'maurf.com' || u.search || !m) return url;
  return `/api/download?v=${encodeURIComponent(m[1])}&f=${encodeURIComponent(m[2])}`;
}

/** latest.json -> release. Platforms missing from `downloads` failed to build and are left out. */
export function fromLatestJson(json) {
  if (!json?.version || !json.downloads) return null;
  const files = {};
  for (const p of PLATFORMS) {
    const d = json.downloads[p.key];
    if (d?.url) files[p.key] = { url: countedUrl(d.url), name: d.name, size: d.size ?? null, sha256: d.sha256 ?? null };
  }
  return { version: json.version, date: json.pubDate ?? null, notesUrl: json.notesUrl ?? null, files };
}

/** One GitHub API release object -> release. Drafts and releases without installers give null. */
export function fromApiRelease(rel) {
  if (!rel || rel.draft || !rel.tag_name) return null;
  const files = {};
  for (const p of PLATFORMS) {
    const a = (rel.assets || []).find((x) => p.match.test(x.name) && !x.name.endsWith('.sig'));
    if (!a) continue;
    const sha = typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7) : null;
    files[p.key] = { url: a.browser_download_url, name: a.name, size: a.size ?? null, sha256: sha };
  }
  if (!Object.keys(files).length) return null;
  return { version: rel.tag_name.replace(/^v/, ''), date: rel.published_at ?? null, notesUrl: rel.html_url ?? null, html: rel.body_html ?? '', files };
}

/** Best guess of the visitor's OS from the user agent. null when unknown (phones, bots). */
export function detectOS(ua = '', platform = '') {
  const s = `${platform} ${ua}`;
  if (/android|iphone|ipad|ipod/i.test(s)) return null;
  if (/mac/i.test(s)) return 'mac';
  if (/win/i.test(s)) return 'windows';
  if (/linux|x11|cros/i.test(s)) return 'linux';
  return null;
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / 1_000_000;
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/** Semver-ish compare: is `a` newer than `b`? A pre-release sorts below its release. */
export function isNewer(a, b) {
  const parse = (v) => {
    const [core, pre = ''] = String(v).replace(/^v/, '').split('-');
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) {
    if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) > (y.nums[i] ?? 0);
  }
  if (x.pre === y.pre) return false;
  if (!x.pre) return true;
  if (!y.pre) return false;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }) > 0;
}

/**
 * The `## [version] - date` sections of the app's CHANGELOG.md, in file order. Same rule as the release workflow:
 * a section runs until the next `## [` heading. Sections with no text are left out.
 */
export function changelogSections(md) {
  const heads = [...md.matchAll(/^## \[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?.*$/gm)];
  return heads
    .map((m, k) => ({
      version: m[1],
      date: m[2] ?? null,
      body: md.slice(m.index + m[0].length, heads[k + 1]?.index ?? md.length).trim(),
    }))
    .filter((s) => s.body);
}
