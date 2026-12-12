import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changelogSections, countedUrl, detectOS, formatSize, fromApiRelease, fromLatestJson, isNewer } from './releases.mjs';

const dl = (name, size = 1) => ({ url: `https://x/${name}`, name, size, sha256: 'ab' });

test('latest.json maps every platform it lists and drops the rest', () => {
  const r = fromLatestJson({
    version: '0.9.0',
    pubDate: '2026-12-09T13:00:03Z',
    notesUrl: 'https://github.com/o/r/releases/tag/v0.9.0',
    downloads: { 'windows-x64': dl('Maurf_0.9.0_x64-setup.exe'), 'macos-arm64': dl('Maurf_0.9.0_aarch64.dmg') },
  });
  assert.equal(r.version, '0.9.0');
  assert.deepEqual(Object.keys(r.files).sort(), ['macos-arm64', 'windows-x64']);
  assert.equal(fromLatestJson({}), null);
});

test('API release picks installers, skips .sig files and reads the sha256 digest', () => {
  const asset = (name, digest) => ({ name, size: 10, browser_download_url: `https://x/${name}`, digest });
  const r = fromApiRelease({
    tag_name: 'v1.2.0',
    published_at: '2027-01-01T00:00:00Z',
    html_url: 'https://github.com/o/r/releases/tag/v1.2.0',
    body_html: '<h3>Fixes</h3>',
    assets: [
      asset('Maurf_1.2.0_amd64.deb.sig'),
      asset('Maurf_1.2.0_amd64.deb', 'sha256:abc'),
      asset('Maurf_1.2.0_x64.dmg'),
      asset('Maurf_1.2.0_aarch64.app.tar.gz'),
      asset('latest.json'),
    ],
  });
  assert.equal(r.version, '1.2.0');
  assert.equal(r.html, '<h3>Fixes</h3>');
  assert.equal(r.files['linux-x64-deb'].sha256, 'abc');
  assert.equal(r.files['macos-x64'].sha256, null);
  assert.equal(r.files['macos-arm64'], undefined);
  assert.equal(fromApiRelease({ tag_name: 'v1', draft: true, assets: [] }), null);
  assert.equal(fromApiRelease({ tag_name: 'v1', assets: [asset('notes.txt')] }), null);
});

test('OS detection', () => {
  assert.equal(detectOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'), 'mac');
  assert.equal(detectOS('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows');
  assert.equal(detectOS('Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
  assert.equal(detectOS('Mozilla/5.0 (Linux; Android 14)'), null);
  assert.equal(detectOS('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), null);
});

test('version compare', () => {
  assert.equal(isNewer('0.10.0', '0.9.0'), true);
  assert.equal(isNewer('v1.0.0', '1.0.0'), false);
  assert.equal(isNewer('1.0.0', '1.0.0-beta.2'), true);
  assert.equal(isNewer('1.0.0-beta.10', '1.0.0-beta.9'), true);
  assert.equal(isNewer('0.9.0', '0.9.1'), false);
});

test('sizes', () => {
  assert.equal(formatSize(18770841), '18.8 MB');
  assert.equal(formatSize(165595640), '166 MB');
  assert.equal(formatSize(null), '');
});

test('changelog sections split on version headings, keep dates and skip empty ones', () => {
  const md = '# Changelog\n\nIntro.\n\n## [1.0.0] - 2027-01-02\n\n### Fixes\n\n- One\n\n## [0.9.1]\n\n## [0.9.0] - 2026-12-09\n\nFirst.\n';
  assert.deepEqual(changelogSections(md), [
    { version: '1.0.0', date: '2027-01-02', body: '### Fixes\n\n- One' },
    { version: '0.9.0', date: '2026-12-09', body: 'First.' },
  ]);
  assert.deepEqual(changelogSections('# Changelog\n'), []);
});

test('countedUrl sends maurf.com installers through the download counter, nothing else', () => {
  assert.equal(
    countedUrl('https://maurf.com/downloads/v0.12.0/Maurf_0.12.0_aarch64.dmg'),
    '/api/download?v=0.12.0&f=Maurf_0.12.0_aarch64.dmg',
  );
  assert.equal(countedUrl('https://github.com/o/r/releases/download/v1/a.dmg'), 'https://github.com/o/r/releases/download/v1/a.dmg');
  assert.equal(countedUrl('https://maurf.com/downloads/latest.json'), 'https://maurf.com/downloads/latest.json');
  assert.equal(countedUrl('https://evil.example/downloads/v1.0.0/x.dmg'), 'https://evil.example/downloads/v1.0.0/x.dmg');
  assert.equal(countedUrl('not a url'), 'not a url');
});
