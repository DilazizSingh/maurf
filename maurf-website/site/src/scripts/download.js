// Download page: highlight the visitor's OS, and pick up a release newer than this build, so the buttons and notes
// are never a version behind: from latest.json on the site's own server when releases live there (data-latest),
// else from the GitHub API (CORS-enabled; release files themselves are not).
// Failures leave the built page as it is.
import { PLATFORMS, detectOS, formatDate, formatSize, fromApiRelease, fromLatestJson, isNewer, primaryFor } from '../lib/releases.mjs';
import { hasAgreed, rememberAgreement, storage } from './consent.js';

const CACHE_KEY = 'maurf-latest-release';
const CACHE_MS = 15 * 60 * 1000;
const NAMES = { mac: 'macOS', windows: 'Windows', linux: 'Linux' };

export function start() {
  const root = document.querySelector('[data-download]');
  if (!root) return;
  const os = detectOS(navigator.userAgent, navigator.userAgentData?.platform || navigator.platform || '');
  highlight(root, os);
  gate(root);
  // One API call per visit at most (sessionStorage, 15 minutes): even a fresh build can be a release behind.
  latest(root.dataset.latest, root.dataset.repo).then((rel) => {
    if (rel && (!root.dataset.version || isNewer(rel.version, root.dataset.version))) {
      apply(root, rel);
      highlight(root, os);
    }
  });
}

function highlight(root, os) {
  root.dataset.os = os || ''; // shows that system's mark in the main button
  const rows = [...root.querySelectorAll('tr[data-key]')];
  const available = (key) => rows.some((r) => r.dataset.key === key && !r.hidden);
  for (const r of rows) r.classList.toggle('is-yours', r.dataset.os === os);
  const primary = primaryFor(os);
  const label = root.querySelector('[data-primary-label]');
  const btn = root.querySelector('[data-primary]');
  const detected = root.querySelector('[data-detected]');
  const second = root.querySelector('[data-secondary]');
  if (!primary || !available(primary.key)) {
    if (detected) detected.textContent = os ? `No ${NAMES[os]} build in this release yet. All platforms are below.` : 'Maurf is a desktop app for macOS, Windows and Linux; Android and iOS apps for remote control are coming soon. Pick your system below.';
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

async function latest(server, repo) {
  try {
    const hit = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.rel;
  } catch {}
  try {
    // latest.json carries no notes: the built page keeps its own until the next build (minutes after a release).
    // html+json adds body_html: the release notes as GitHub renders (and sanitises) them.
    const res = server
      ? await fetch(server, { cache: 'no-cache' })
      : await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github.html+json' } });
    if (!res.ok) return null; // rate limited or no release: keep the built data
    const rel = server ? fromLatestJson(await res.json()) : fromApiRelease(await res.json());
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
  set('[data-notes-version]', rel.version);
  set('[data-date-label]', formatDate(rel.date));
  // The notes follow the installers, so "What's new" always describes the version the buttons download.
  const notes = root.querySelector('[data-notes]');
  if (notes && rel.html) {
    notes.innerHTML = rel.html;
    notes.closest('section').hidden = false;
  }
  for (const p of PLATFORMS) {
    const row = root.querySelector(`tr[data-key="${p.key}"]`);
    const f = rel.files[p.key];
    if (!row) continue;
    row.hidden = !f;
    if (!f) continue;
    row.querySelector('[data-url]').href = f.url;
    row.querySelector('[data-size]').textContent = formatSize(f.size);
    row.querySelector('[data-sha]').textContent = f.sha256 ?? 'not published';
  }
}

// Every link to a release (installer files and release pages) waits for agreement to the Terms and Privacy policy.
// Without JavaScript or <dialog>, the line under the download button still states the terms.
function gate(root) {
  const dialog = document.querySelector('[data-legal-dialog]');
  if (!dialog?.showModal) return;
  const version = dialog.dataset.version;
  const check = dialog.querySelector('[data-legal-check]');
  const go = dialog.querySelector('[data-legal-go]');
  let href = '';
  check.addEventListener('change', () => (go.disabled = !check.checked));
  root.addEventListener('click', (e) => {
    const a = e.target.closest('a[href*="/releases"]:not([href$=".atom"]), a[href*="/downloads/"]');
    if (!a || hasAgreed(storage(), version)) return;
    e.preventDefault();
    href = a.href;
    check.checked = false;
    go.disabled = true;
    dialog.showModal();
  });
  go.addEventListener('click', () => {
    if (!check.checked) return;
    rememberAgreement(storage(), version);
    dialog.close();
    location.href = href;
  });
}
