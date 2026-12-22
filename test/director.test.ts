import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rank, type Trial } from '../src/director.ts';
import { isRisky } from '../src/safety.ts';

const trial = (label: string, changed: number, fill: number, extra: Partial<Trial> = {}): Trial =>
  ({ id: label, kind: 'button', label, changed, print: Array(100).fill(fill), before: '', after: '', ...extra });

test('drops moments that change nothing and duplicate screens', () => {
  const picks = rank([trial('a', 0.5, 10), trial('b', 0.5, 10), trial('c', 0.001, 90), trial('d', 0.2, 200)], '');
  assert.deepEqual(picks.map((p) => p.label), ['a', 'd']);
});

test('a theme switch loses to a smaller real change', () => {
  assert.equal(rank([trial('Dark mode', 0.9, 0), trial('Show cafes', 0.3, 120)], 'Cafe list')[0]!.label, 'Show cafes');
});

test('a row of similar buttons gives one pick first; a second only fills a gap', () => {
  const row = [trial('Quiet', 0.4, 10, { group: '1' }), trial('Fresh air', 0.3, 90, { group: '1' }), trial('Search', 0.2, 200, { group: '2' })];
  assert.deepEqual(rank(row, '', 2).map((p) => p.label), ['Quiet', 'Search']);
  assert.deepEqual(rank(row, '', 3).map((p) => p.label), ['Quiet', 'Search', 'Fresh air']);
});

test('risky words are caught in labels and addresses', () => {
  for (const s of ['Delete list', 'Sign up', '/account/delete?id=1', 'Buy now']) assert.ok(isRisky(s), s);
  for (const s of ['Show cafes', 'Search', 'Play']) assert.ok(!isRisky(s), s);
});
