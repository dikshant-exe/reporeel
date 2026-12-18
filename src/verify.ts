import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HOOK_SECONDS, END_SECONDS } from './editor.ts';
import { LAYOUTS, outputSize, type Format, type Resolution } from './layouts.ts';
import { SCENE_SECONDS, totalSeconds } from './storyboard.ts';
import { levels } from './audio.ts';

const run = promisify(execFile);

/** Refuses to hand over a video that is the wrong size, the wrong length, or has a blank phone screen. */
export async function verify(file: string, opts: { audio?: boolean; scenes?: number; format?: Format; resolution?: Resolution } = {}): Promise<string[]> {
  const layout = LAYOUTS[opts.format ?? 'portrait'];
  const size = outputSize(layout, opts.resolution ?? 1080);
  const W = size.w, H = size.h;
  const SCREEN = layout.screen;
  const k = size.scale;
  const e = (n: number) => Math.round(n * k);
  /** The phone screen without its rounded corners, which are always black. */
  const INSIDE = `crop=${e(SCREEN.w * 0.75)}:${e(SCREEN.h * 0.85)}:${e(SCREEN.x + SCREEN.w * 0.125)}:${e(SCREEN.y + SCREEN.h * 0.075)}`;
  const SCENES = opts.scenes ?? 3;
  const TOTAL_SECONDS = totalSeconds(SCENES, HOOK_SECONDS, END_SECONDS);
  const probe = JSON.parse((await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name,pix_fmt:format=duration', '-of', 'json', file])).stdout);
  const s = probe.streams[0];
  const seconds = Number(probe.format.duration);
  if (s.width !== W || s.height !== H) throw new Error(`The video is ${s.width}x${s.height}, not ${W}x${H}.`);
  if (Math.abs(seconds - TOTAL_SECONDS) > 0.3) throw new Error(`The video is ${seconds.toFixed(1)}s long, not ${TOTAL_SECONDS}s.`);
  if (s.codec_name !== 'h264' || s.pix_fmt !== 'yuv420p') throw new Error('The video is not plain H.264, so some apps would refuse it.');
  const notes: string[] = [`${W}x${H}, ${seconds.toFixed(1)}s, h264`];
  for (let n = 0; n < SCENES; n++) {
    const t = HOOK_SECONDS + n * SCENE_SECONDS + 3;
    const { stderr, stdout } = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
      '-vf', `${INSIDE},signalstats,metadata=print:file=-`, '-f', 'null', '-']);
    const text = stdout + stderr;
    const low = Number(/YMIN=(\d+)/.exec(text)?.[1]);
    const high = Number(/YMAX=(\d+)/.exec(text)?.[1]);
    if (!(high - low > 25)) throw new Error(`Scene ${n + 1} looks blank at ${t}s (darkest ${low}, brightest ${high}, needs a spread of more than 25). Not delivering it.`);
    // The screen has to move: compare the start and the end of the scene.
    const crop = INSIDE;
    const first = HOOK_SECONDS + n * SCENE_SECONDS + 0.3;
    const last = HOOK_SECONDS + n * SCENE_SECONDS + 4.6;
    const moved = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-ss', String(first), '-i', file, '-ss', String(last), '-i', file, '-frames:v', '1',
      '-filter_complex', `[0:v]${crop}[a];[1:v]${crop}[b];[a][b]blend=all_mode=difference,signalstats,metadata=print:file=-`, '-f', 'null', '-']);
    const change = Number(/YAVG=([\d.]+)/.exec(moved.stdout + moved.stderr)?.[1]);
    if (!(change > 0.15)) throw new Error(`Nothing changes on the phone screen in scene ${n + 1}. Not delivering it.`);
    notes.push(`scene ${n + 1}: content ok, the screen changes (${change.toFixed(2)})`);
  }
  if (opts.audio) {
    const a = (await run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,duration', '-of', 'json', file])).stdout;
    const stream = JSON.parse(a).streams?.[0];
    if (!stream) throw new Error('The video has no audio track. Not delivering it.');
    if (stream.codec_name !== 'aac') throw new Error('The audio is not AAC, so some apps would not play it.');
    const { mean, max } = await levels(file);
    if (!(mean > -45)) throw new Error(`The audio is almost silent (average ${mean} dB). Not delivering it.`);
    if (!(max < -0.3)) throw new Error(`The audio is clipping (peak ${max} dB). Not delivering it.`);
    notes.push(`audio: aac, average ${mean} dB, peak ${max} dB`);
  }
  return notes;
}
