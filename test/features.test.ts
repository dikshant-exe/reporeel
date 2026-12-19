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

import { cleanLine, defaultNarration, narrate, slots, VOICE_IDS } from '../src/voice.ts';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

test('the narration script is built from on-screen words and can be edited', async () => {
  const sb = validate(await good());
  const script = defaultNarration(sb);
  assert.equal(script.length, sb.scenes.length + 2);
  assert.ok(!script.some((l) => /[“”"]/.test(l)));
  const edited = await good();
  edited.narration = ['Hello', 'one', 'two', 'three', 'bye'];
  assert.deepEqual(validate(edited).narration, ['Hello', 'one', 'two', 'three', 'bye']);
  edited.narration = ['too', 'few'];
  assert.throws(() => validate(edited), /narration/);
  edited.narration = ['a', 'b', 'c', 'd', 'x'.repeat(200)];
  assert.throws(() => validate(edited), /140/);
});

test('text handed to the voice engine is cleaned', () => {
  assert.equal(cleanLine('  Hi\u0000 there\n\n you  '), 'Hi there you');
  assert.ok(cleanLine('x'.repeat(500)).length <= 140);
  assert.equal(slots(3).length, 5);
});

test('every line is spoken inside its slot, an option-looking line cannot become an option, and unknown voices are refused', { timeout: 60_000 }, async () => {
  const sb = validate(await good());
  sb.narration = ['--version', 'Tap later', 'Add a task', 'Filter today', 'See the repo'];
  const dir = await mkdtemp(join(tmpdir(), 'rr-voice-'));
  const { lines, notes } = await narrate(sb, 'us-female', dir);
  assert.equal(lines.length, 5, notes.join('; '));
  for (const [i, l] of lines.entries()) assert.ok(l.seconds <= slots(3)[i]!.max, `line ${i} is ${l.seconds}s`);
  const info = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels', '-of', 'csv=p=0', lines[0]!.file]).toString();
  assert.match(info, /pcm_s16le/, 'the first line was spoken as audio, not run as a command');
  await assert.rejects(narrate(sb, 'robot; rm -rf /', dir), /Unknown voice/);
  assert.ok(VOICE_IDS.includes('us-female'));
});

test('title and end cards fade through the look\'s own colour, not black', async () => {
  const { card, FADE } = await import('../src/editor.ts');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const dir = await mkdtemp(join(tmpdir(), 'rr-card-'));
  // A still that already has the clean look's colour: fading through that colour must keep every frame light.
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xf4f3fb:s=64x64', '-frames:v', '1', join(dir, 's.png')]);
  await card(join(dir, 's.png'), 1, join(dir, 'c.mp4'), FADE.clean);
  const out = execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, 'c.mp4'), '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 20 });
  assert.ok(out.length >= 25);
  assert.ok(Math.min(...out) > 200, `darkest frame was ${Math.min(...out)}`);
});
