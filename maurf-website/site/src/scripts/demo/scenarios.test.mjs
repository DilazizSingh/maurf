import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCENARIOS } from './scenarios.js';
import { snapshot } from './snapshot.js';
import { md } from './render.js';

const diffs = (steps) => steps.flatMap((s) => [s.open?.diff, s.ask?.diff, ...(s.review?.files ?? [])]).filter((d) => d?.lines);

test('diff counts match their lines, so the "+4 −2" labels are true', () => {
  for (const sc of SCENARIOS) {
    for (const d of diffs(sc.steps)) {
      assert.equal(d.lines.filter((l) => l[0] === '+').length, d.add, `${sc.id} ${d.file} additions`);
      assert.equal(d.lines.filter((l) => l[0] === '-').length, d.del, `${sc.id} ${d.file} deletions`);
    }
  }
});

test('every scenario has a prompt, and every question offers both answers', () => {
  for (const sc of SCENARIOS) {
    assert.ok(sc.steps[0].user, `${sc.id} starts with the user's prompt`);
    for (const s of sc.steps.filter((x) => x.ask)) assert.ok(s.ask.approve && s.ask.deny && s.ask.onDeny?.length, `${sc.id}: ${s.ask.title}`);
  }
});

test('the build-time snapshot renders and stops at the first approval', () => {
  const snap = snapshot(SCENARIOS[0]);
  assert.match(snap.chat, /Needs approval/);
  assert.match(snap.sessions, /Needs you/);
});

test('markdown escapes HTML', () => {
  assert.equal(md('a <b> **c** `d`'), '<p>a &lt;b&gt; <strong>c</strong> <code>d</code></p>');
});
