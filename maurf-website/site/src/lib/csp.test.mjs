import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cspFor, withCsp } from './csp.mjs';

const page = `<html><head><meta charset="utf-8"><script>theme()</script><script type="application/ld+json">{}</script><script type="module" src="/_astro/a.js"></script></head><body><script>theme()</script></body></html>`;
const sha = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;

test('only the inline scripts a page has are allowed, once each; data and external scripts are not hashed', () => {
  const csp = cspFor(page);
  const scripts = csp.split('; ').find((d) => d.startsWith('script-src'));
  assert.equal(scripts, `script-src 'self' ${sha('theme()')}`);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'self'/);
});

test('analytics and the releases server are the only other origins', () => {
  const csp = cspFor(page, { analytics: 'https://stats.example/script.js', releases: 'https://dl.example/downloads' });
  assert.match(csp, /script-src 'self' https:\/\/stats\.example /);
  assert.match(csp, /connect-src 'self' https:\/\/api\.github\.com https:\/\/stats\.example https:\/\/dl\.example;/);
});

test('the policy goes right after <meta charset>, before any script', () => {
  const out = withCsp(page, "default-src 'self'");
  assert.ok(out.indexOf('Content-Security-Policy') > out.indexOf('charset'));
  assert.ok(out.indexOf('Content-Security-Policy') < out.indexOf('<script'));
});
