// node --test src/scripts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { credits, defaults, ROLES } from './credits.js';

test('default setup saves 45% against all-frontier', () => {
  assert.deepEqual(credits(defaults()), { baseline: 100, spent: 55, saved: 45 });
});

test('all frontier saves nothing, all local saves everything', () => {
  const all = (t) => Object.fromEntries(ROLES.map((r) => [r.id, t]));
  assert.equal(credits(all('frontier')).saved, 0);
  assert.equal(credits(all('local')).saved, 100);
});
