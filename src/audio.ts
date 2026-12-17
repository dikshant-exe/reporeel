import { copyFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ff = (args: string[]) => run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args]);

/** Chords in A minor, one per five seconds: Am, F, C, G. Notes in Hz. */
const CHORDS = [
  [110, 220, 261.63, 329.63],
  [87.31, 174.61, 261.63, 349.23],
  [130.81, 261.63, 329.63, 392],
  [98, 196, 293.66, 392],
];
export type Mood = 'calm' | 'upbeat';
export const MOODS: Mood[] = ['calm', 'upbeat'];
const BEAT: Record<Mood, number> = { calm: 0.75, upbeat: 0.5 }; // 80 and 120 beats a minute

/**
 * Music made from nothing but maths (sine pads, a soft kick, a quiet hi-hat), so there is no
 * licence to worry about. `--music <file>` replaces it.
 */
function musicExpression(mood: Mood): string {
  const beat = BEAT[mood];
  const pads = (mood === 'calm' ? CHORDS : CHORDS.map((c) => c.map((f) => f * 1.0))).map((notes, i) => {
    const from = i * 5;
    const to = from + 5;
    // each chord fades in and out over 0.6s so the changes never click
    const env = `min(1,min((t-${from})/0.6,(${to}-t)/0.6))`;
    const tones = notes.map((f) => `sin(2*PI*${f}*t)`).join('+');
    return `between(t,${from},${to})*${env}*(${tones})*0.07`;
  });
  const kick = `sin(2*PI*(48+90*exp(-30*mod(t,${beat})))*t)*exp(-9*mod(t,${beat}))*${mood === 'calm' ? 0.4 : 0.55}`;
  const hat = `(random(0)*2-1)*exp(-55*mod(t+${beat / 2},${beat}))*0.09`;
  return [...pads, kick, hat].join('+').replace(/\s+/g, '').replace(/,/g, '\\,');
}

export interface AudioOptions {
  /** Path to a music file the user is allowed to use. */
  music?: string;
  mood?: Mood;
  /** Times, in seconds from the start of the reel, when the finger taps the screen. */
  taps: number[];
}

/** Mixes music and tap sounds under the video. Returns a one-line note for the report. */
export async function addAudio(video: string, out: string, seconds: number, opts: AudioOptions): Promise<string> {
  const inputs: string[] = ['-i', video];
  if (opts.music) inputs.push('-stream_loop', '-1', '-t', String(seconds), '-i', opts.music);
  else inputs.push('-f', 'lavfi', '-t', String(seconds), '-i', `aevalsrc=${musicExpression(opts.mood ?? 'calm')}:s=44100:c=mono`);
  const taps = opts.taps.filter((t) => t >= 0 && t < seconds - 0.2).slice(0, 12);
  for (const _ of taps) inputs.push('-f', 'lavfi', '-t', '0.18', '-i', 'aevalsrc=(sin(2*PI*1500*t)*0.6+sin(2*PI*900*t)*0.4)*exp(-38*t)*0.7:s=44100:c=mono');

  const parts = [
    // a user's own track is leveled to sit under the taps; the built-in one is already quiet
    `[1:a]aformat=sample_rates=44100:channel_layouts=stereo,${opts.music ? 'loudnorm=I=-20:TP=-3:LRA=7,' : ''}volume=0.9,afade=t=in:st=0:d=0.8,afade=t=out:st=${seconds - 1.5}:d=1.5[m]`,
    ...taps.map((t, i) => `[${i + 2}:a]adelay=${Math.round(t * 1000)}:all=1[t${i}]`),
    `[m]${taps.map((_, i) => `[t${i}]`).join('')}amix=inputs=${taps.length + 1}:normalize=0:duration=first,alimiter=limit=0.89[a]`,
  ];
  await ff([...inputs, '-filter_complex', parts.join(';'), '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', String(seconds), '-movflags', '+faststart', out]);
  return `${opts.music ? 'your music file' : 'built-in music'} and ${taps.length} tap sound(s)`;
}

/** Levels in dB, measured from the finished file. */
export async function levels(file: string): Promise<{ mean: number; max: number }> {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-i', file, '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-']);
  const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(stderr)?.[1]);
  const max = Number(/max_volume: (-?[\d.]+) dB/.exec(stderr)?.[1]);
  return { mean, max };
}

export async function keepSilent(video: string, out: string): Promise<string> {
  await copyFile(video, out);
  return 'no audio (silent was requested)';
}
