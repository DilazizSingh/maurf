import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY, hasAgreed, rememberAgreement } from './consent.js';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
};

test('asks until the visitor agrees to this version', () => {
  const s = memory();
  assert.equal(hasAgreed(s, '2026-12-11'), false);
  rememberAgreement(s, '2026-12-11');
  assert.equal(hasAgreed(s, '2026-12-11'), true);
});

test('asks again when the terms change', () => {
  const s = memory();
  s.setItem(KEY, '2026-12-09');
  assert.equal(hasAgreed(s, '2026-12-11'), false);
});

test('blocked or missing storage means asking every time, never a crash', () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(hasAgreed(broken, 'v'), false);
  assert.doesNotThrow(() => rememberAgreement(broken, 'v'));
  assert.equal(hasAgreed(null, 'v'), false);
  assert.equal(hasAgreed(memory(), ''), false);
});
