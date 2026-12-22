import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { launchBrowser } from './browser.ts';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openSession, recordScene } from './camera.ts';
import { addAudio, keepSilent, type Mood } from './audio.ts';
import { subtitles } from './subtitles.ts';
import { narrate } from './voice.ts';
import { closeHard, within } from './scout.ts';
import { card, END_SECONDS, FADE, HOOK_SECONDS, join_, renderStills, scene } from './editor.ts';
import { LAYOUTS, outputSize, type Format, type Resolution } from './layouts.ts';
import { SCENE_SECONDS, totalSeconds, validate, type Storyboard } from './storyboard.ts';
import { verify } from './verify.ts';
import { stageLogo } from './brand.ts';

const run = promisify(execFile);

export interface Delivered { video: string; thumbnail: string; caption: string; notes: string[] }

async function needFfmpeg(): Promise<void> {
  try {
    await run('ffmpeg', ['-version']);
    await run('ffprobe', ['-version']);
  } catch {
    throw new Error('ffmpeg is not installed, and RepoReel needs it to cut the video. Install it (for example "sudo apt install ffmpeg" or "brew install ffmpeg") and try again.');
  }
}

export interface RenderOptions { /** Path to a PNG or JPEG logo shown on the title and end cards. */ logo?: string; /** 'portrait' (default), 'square' or 'landscape'. */ format?: Format; /** Height class: 1080 (default) or 720. */ resolution?: Resolution; music?: string; mood?: Mood; silent?: boolean; /** A voice id from voice.ts. Leave out for no narration. */ voice?: string }

export async function render(input: unknown, outDir: string, opts: RenderOptions = {}): Promise<Delivered> {
  const sb: Storyboard = validate(input);
  await needFfmpeg();
  const dir = resolve(outDir);
  const work = join(dir, 'work');
  // Old results go first, so a failed run can never leave an earlier video that looks like this one's.
  await Promise.all(['reel.mp4', 'thumbnail.png', 'caption.txt', 'captions.srt', 'captions.vtt', 'narration.wav'].map((f) => rm(join(dir, f), { force: true })));
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  await writeFile(join(dir, 'storyboard.json'), JSON.stringify(sb, null, 2));

  const layout = LAYOUTS[opts.format ?? 'portrait'];
  if (!layout) throw new Error(`Unknown format "${opts.format}". Use portrait, square or landscape.`);
  const resolution: Resolution = opts.resolution ?? 1080;
  if (resolution !== 1080 && resolution !== 720) throw new Error('Resolution must be 1080 or 720.');
  const TOTAL_SECONDS = totalSeconds(sb.scenes.length, HOOK_SECONDS, END_SECONDS);
  const startShot = join(work, 'start.png');
  const parts: string[] = [];
  const taps: number[] = [];

  const browser = await launchBrowser();
  let blocked: string[] = [];
  let stills!: Awaited<ReturnType<typeof renderStills>>;
  try {
    const session = await within(60_000, openSession(browser, sb), 'Opening the site');
    blocked = session.blocked;
    await session.page.screenshot({ path: startShot }); // real footage for the first card
    stills = await renderStills(sb, work, { startShot, layout, logo: opts.logo ? await stageLogo(opts.logo, work) : undefined });
    await card(stills.hook, HOOK_SECONDS, join(work, 'p0.mp4'), FADE[sb.style ?? 'cinematic']);
    parts.push(join(work, 'p0.mp4'));
    for (const [i, s] of sb.scenes.entries()) {
      const { list, taps: sceneTaps, focus } = await within((SCENE_SECONDS + 20) * 1000, recordScene(session, s, i + 1, work), `Scene ${i + 1} ("${s.caption}"). The page may be frozen or very slow;`);
      for (const t of sceneTaps) taps.push(HOOK_SECONDS + i * SCENE_SECONDS + t);
      const file = join(work, `p${i + 1}.mp4`);
      await scene(stills.bg, stills.overlays[i]!, stills.mask, list, file, focus, stills.captions[i], layout, FADE[sb.style ?? 'cinematic']);
      parts.push(file);
    }
  } finally {
    await closeHard(browser);
  }
  await card(stills.end, END_SECONDS, join(work, `p${sb.scenes.length + 1}.mp4`), FADE[sb.style ?? 'cinematic']);
  parts.push(join(work, `p${sb.scenes.length + 1}.mp4`));

  const draft = join(work, 'reel.mp4');
  await join_(parts, join(work, 'parts.txt'), draft);
  const silent = join(work, 'silent.mp4');
  if (resolution === 1080) await rename(draft, silent);
  else {
    const o = outputSize(layout, resolution);
    await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-i', draft, '-vf', `scale=${o.w}:${o.h}:flags=lanczos,format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', silent]);
  }
  if (opts.silent && opts.voice) throw new Error('Silent was chosen together with a narration voice. Pick one.');
  const spoken = opts.voice ? await narrate(sb, opts.voice, work) : undefined;
  const audioNote = opts.silent ? await keepSilent(silent, draft) : await addAudio(silent, draft, TOTAL_SECONDS, { music: opts.music, mood: opts.mood, taps, voice: spoken?.lines, narrationFile: spoken?.lines.length ? join(dir, 'narration.wav') : undefined });
  const notes = await verify(draft, { audio: !opts.silent, scenes: sb.scenes.length, format: layout.format, resolution });
  notes.push(`sound: ${audioNote}`);
  for (const n of spoken?.notes ?? []) notes.push(n);
  const video = join(dir, 'reel.mp4'); // only appears once the checks have passed
  await rename(draft, video);
  if (blocked.length) notes.push(`blocked ${blocked.length} request(s) that could have changed data`);

  const thumbnail = join(dir, 'thumbnail.png');
  await run('ffmpeg', ['-y', '-hide_banner', '-v', 'error', '-ss', String(HOOK_SECONDS + 3.2), '-i', video, '-frames:v', '1', thumbnail]);
  const subs = subtitles(sb);
  await writeFile(join(dir, 'captions.srt'), subs.srt);
  await writeFile(join(dir, 'captions.vtt'), subs.vtt);
  const caption = join(dir, 'caption.txt');
  await writeFile(caption, `${sb.postCaption}\n`);
  notes.push(`total ${TOTAL_SECONDS}s`);
  return { video, thumbnail, caption, notes };
}

export async function renderFile(path: string, outDir: string, url?: string, opts: RenderOptions = {}): Promise<Delivered> {
  const json = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  if (url) json.url = url;
  return render(json, outDir, opts);
}
