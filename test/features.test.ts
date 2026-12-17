import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { subtitles } from '../src/subtitles.ts';
import { validate } from '../src/storyboard.ts';
import { zoomExpr } from '../src/editor.ts';

const good = async () => JSON.parse(await readFile(new URL('../examples/tasks.storyboard.json', import.meta.url), 'utf8'));

test('subtitles follow the video timing and are valid SRT and VTT', async () => {
  const sb = validate(await good());
  const { srt, vtt } = subtitles(sb);
  const first = srt.split('\n\n')[0]!;
  assert.match(first, /^1\n00:00:00,200 --> 00:00:01,900\n/);
  assert.match(srt, /\n2\n00:00:02,100 --> 00:00:06,900\n/);
  assert.match(srt, /\n5\n00:00:17,100 --> 00:00:19,900\n/);
  assert.ok(vtt.startsWith('WEBVTT\n\n00:00:00.200 --> 00:00:01.900'));
  assert.equal(srt.split('\n\n').filter(Boolean).length, 5);
});

test('a style must be one of the known looks', async () => {
  const sb = await good();
  sb.style = 'clean';
  assert.equal(validate(sb).style, 'clean');
  sb.style = 'neon';
  assert.throws(() => validate(sb), /style/);
});

test('the zoom starts before the tap and ends back at normal size', () => {
  const e = zoomExpr(2);
  assert.match(e, /clip\(\(t-1\.10\)\/0\.8,0,1\)/);
  assert.match(e, /clip\(\(t-4\.30\)\/0\.6,0,1\)/);
});
