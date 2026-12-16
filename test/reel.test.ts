import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRepo, readmeIntro, fetchFacts } from '../src/repo.ts';
import { toStoryboard, type Pick } from '../src/director.ts';
import { validate } from '../src/storyboard.ts';
import { addAudio, levels } from '../src/audio.ts';

test('parseRepo understands links and rejects junk', () => {
  for (const s of ['https://github.com/dikshant-exe/reporeel', 'github.com/dikshant-exe/reporeel/', 'dikshant-exe/reporeel', 'https://github.com/dikshant-exe/reporeel.git', 'https://github.com/dikshant-exe/reporeel/tree/main/src']) {
    assert.deepEqual(parseRepo(s), { owner: 'dikshant-exe', name: 'reporeel' }, s);
  }
  for (const s of ['https://example.com/a/b', 'hello', '../etc/passwd', 'a/b;rm -rf', 'https://github.com/only-owner', '--upload-pack=x/y']) assert.equal(parseRepo(s), undefined, s);
});

test('readmeIntro skips badges, headings and code, and keeps plain text', () => {
  const md = '# Title\n\n[![CI](x.svg)](y)\n\n<p align="center"><img src="a"></p>\n\n```\nnpm i\n```\n\nPocket Tasks is a **tiny** task list with [filters](x) and a progress bar.\n\nSecond paragraph.';
  assert.equal(readmeIntro(md), 'Pocket Tasks is a tiny task list with filters and a progress bar.');
  assert.equal(readmeIntro('# Only a heading'), undefined);
});

test('fetchFacts reads GitHub data as plain text and explains a missing repo', async () => {
  const fake = (status: number) => async (url: string) => url.endsWith('/readme')
    ? new Response('Hello this is a long enough sentence for an intro.')
    : new Response(JSON.stringify({ description: 'Desc', homepage: '', has_pages: true, topics: ['a-b', 'BAD TOPIC!'], stargazers_count: 3, language: 'TypeScript', html_url: 'https://github.com/o/r' }), { status });
  const facts = await fetchFacts({ owner: 'o', name: 'r' }, fake(200));
  assert.equal(facts.description, 'Desc');
  assert.equal(facts.homepage, undefined);
  assert.deepEqual(facts.topics, ['a-b']);
  assert.equal(facts.hasPages, true);
  await assert.rejects(fetchFacts({ owner: 'o', name: 'r' }, fake(404)), /no public repository called o\/r/);
});

const pick = (label: string, kind: Pick['kind'] = 'button', target = `#${label}`): Pick =>
  ({ id: label, kind, label, changed: 0.2, print: [], before: '', after: '', target, score: 0.5, reason: '20% of the screen changed' });
const facts = { repo: { owner: 'o', name: 'pocket-tasks' }, description: 'A tiny task list', topics: ['todo'], hasPages: false, stars: 0, htmlUrl: '' };

test('toStoryboard writes a valid storyboard using only real text', () => {
  const sb = toStoryboard([pick('Later'), pick('New task', 'input'), pick('Today')], { url: 'https://x.dev/', title: 'T', scrollable: false, facts });
  assert.doesNotThrow(() => validate(sb));
  assert.equal(sb.hook.title, 'Pocket Tasks');
  assert.equal(sb.hook.subtitle, 'A tiny task list');
  assert.equal(sb.scenes[1]!.caption, 'Type in “New task”');
  assert.match(sb.postCaption, /Try it: https:\/\/x\.dev\//);
  assert.match(sb.postCaption, /#todo/);
  assert.equal(sb.end.link, 'github.com/o/pocket-tasks');
});

test('a localhost link never goes into the post caption', () => {
  const sb = toStoryboard([pick('A'), pick('B'), pick('C')], { url: 'http://127.0.0.1:4173/', title: 'T', scrollable: false, facts });
  assert.doesNotMatch(sb.postCaption, /127\.0\.0\.1/);
});

test('too few moments fails loudly, and no filler scene is ever added', () => {
  assert.throws(() => toStoryboard([pick('A')], { url: 'https://x.dev/', title: 'T', scrollable: true, facts }), /only 1 moment/);
  const two = toStoryboard([pick('A'), pick('B')], { url: 'https://x.dev/', title: 'T', scrollable: true, facts });
  assert.equal(two.scenes.length, 2);
});

test('typing with Enter is carried into the storyboard only when the scout pressed it', () => {
  const sb = toStoryboard([{ ...pick('New todo', 'input'), enter: true }, pick('B')], { url: 'https://x.dev/', title: 'T', facts });
  const step = sb.scenes[0]!.steps[0]!;
  assert.ok(step.do === 'type' && step.enter === true);
});

test('the audio is present, in range, and never louder than full scale', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reporeel-audio-'));
  const silent = join(dir, 'silent.mp4');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=20:r=10', '-pix_fmt', 'yuv420p', silent]);
  const out = join(dir, 'with.mp4');
  await addAudio(silent, out, 20, { taps: [2.9, 5.4, 99] });
  const { mean, max } = await levels(out);
  assert.ok(mean > -35 && mean < -10, `mean ${mean}`);
  assert.ok(max < -0.5, `peak ${max}`);
});

test('a checkbox with no real label is not captioned with its default value', () => {
  const sb = toStoryboard([pick('New task', 'input'), { ...pick('on', 'toggle'), prelude: { target: '#new', sample: 'Hello' } }], { url: 'https://x.dev/', title: 'T', facts });
  assert.equal(sb.scenes[1]!.caption, 'Then tick the checkbox');
  assert.doesNotThrow(() => validate(sb));
});
