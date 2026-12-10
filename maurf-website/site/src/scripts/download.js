// Download page: highlight the visitor's OS, and pick up a release newer than this build from the
// GitHub API (CORS-enabled; release files themselves are not). Failures leave the built page as it is.
import { PLATFORMS, REPO, detectOS, formatDate, formatSize, fromApiRelease, isNewer, primaryFor } from '../lib/releases.mjs';

const CACHE_KEY = 'maurf-latest-release';
const CACHE_MS = 15 * 60 * 1000;
const NAMES = { mac: 'macOS', windows: 'Windows', linux: 'Linux' };

export function start() {
  const root = document.querySelector('[data-download]');
  if (!root) return;
  const os = detectOS(navigator.userAgent, navigator.userAgentData?.platform || navigator.platform || '');
  highlight(root, os);
  // A build less than an hour old is current: the scheduled rebuild picks up releases (see SETUP.md).
  if (Date.now() - Number(root.dataset.built || 0) < 60 * 60 * 1000) return;
  latest().then((rel) => {
    if (rel && (!root.dataset.version || isNewer(rel.version, root.dataset.version))) {
      apply(root, rel);
      highlight(root, os);
    }
  });
}

function highlight(root, os) {
  const rows = [...root.querySelectorAll('tr[data-key]')];
  const available = (key) => rows.some((r) => r.dataset.key === key && !r.hidden);
  for (const r of rows) r.classList.toggle('is-yours', r.dataset.os === os);
  const primary = primaryFor(os);
  const label = root.querySelector('[data-primary-label]');
  const btn = root.querySelector('[data-primary]');
  const detected = root.querySelector('[data-detected]');
  const second = root.querySelector('[data-secondary]');
  if (!primary || !available(primary.key)) {
    if (detected) detected.textContent = os ? `No ${NAMES[os]} build in this release yet. All platforms are below.` : 'Maurf is a desktop app for macOS, Windows and Linux. Pick your system below.';
    return;
  }
  const row = rows.find((r) => r.dataset.key === primary.key);
  btn.href = row.querySelector('[data-url]').href;
  label.textContent = `Download for ${primary.label}${os === 'mac' ? ' (Apple Silicon)' : ''}`;
  detected.textContent = `We think you're on ${NAMES[os]}. Other platforms are below.`;
  const alt = os === 'mac' ? 'macos-x64' : os === 'linux' ? 'linux-x64-deb' : null;
  if (second && alt && available(alt)) {
    second.href = rows.find((r) => r.dataset.key === alt).querySelector('[data-url]').href;
    second.textContent = os === 'mac' ? 'Intel Mac' : '.deb package';
    second.hidden = false;
  }
}

async function latest() {
  try {
    const hit = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.rel;
  } catch {}
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return null; // rate limited or no release: keep the built data
    const rel = fromApiRelease(await res.json());
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), rel })); } catch {}
    return rel;
  } catch {
    return null;
  }
}

function apply(root, rel) {
  root.dataset.version = rel.version;
  for (const el of root.querySelectorAll('[data-has-release]')) el.hidden = false;
  for (const el of root.querySelectorAll('[data-no-release]')) el.hidden = true;
  const set = (sel, text) => root.querySelectorAll(sel).forEach((el) => (el.textContent = text));
  set('[data-version-label]', `v${rel.version}`);
  set('[data-date-label]', formatDate(rel.date));
  const notes = root.querySelector('[data-notes-link]');
  if (notes && rel.notesUrl) notes.href = rel.notesUrl;
  for (const p of PLATFORMS) {
    const row = root.querySelector(`tr[data-key="${p.key}"]`);
    const f = rel.files[p.key];
    if (!row) continue;
    row.hidden = !f;
    if (!f) continue;
    row.querySelector('[data-url]').href = f.url;
    row.querySelector('[data-size]').textContent = formatSize(f.size);
    row.querySelector('[data-sha]').textContent = f.sha256 ?? 'see release page';
  }
}
