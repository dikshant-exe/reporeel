import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SCENE_SECONDS, type Storyboard } from './storyboard.ts';

const run = promisify(execFile);

/** Voices people may pick. Each is a local, free voice, so no paid service and no key is needed. */
export const VOICES: Record<string, { label: string; engine: string; language: string }> = {
  'us-male': { label: 'English (US), male', engine: 'en-us', language: 'en' },
  'us-female': { label: 'English (US), female', engine: 'en-us+f3', language: 'en' },
  'uk-male': { label: 'English (UK), male', engine: 'en-gb', language: 'en' },
  'uk-female': { label: 'English (UK), female', engine: 'en-gb+f3', language: 'en' },
  es: { label: 'Spanish', engine: 'es', language: 'es' },
  fr: { label: 'French', engine: 'fr', language: 'fr' },
  de: { label: 'German', engine: 'de', language: 'de' },
  hi: { label: 'Hindi', engine: 'hi', language: 'hi' },
};
export const VOICE_IDS = Object.keys(VOICES);

/** Anything that can turn a line of text into a WAV file. New engines (Piper, a cloud service) plug in here. */
export interface VoiceProvider {
  name: string;
  available(): Promise<boolean>;
  speak(text: string, voice: string, speed: number, file: string): Promise<void>;
}

export const espeak: VoiceProvider = {
  name: 'espeak-ng (free, runs on this machine)',
  async available() {
    try { await run('espeak-ng', ['--version']); return true; } catch { return false; }
  },
  async speak(text, voice, speed, file) {
    // The text goes after "--" as one argument. It is never passed through a shell and cannot become an option.
    await run('espeak-ng', ['-v', VOICES[voice]!.engine, '-s', String(speed), '-w', file, '--', text], { timeout: 30_000 });
  },
};

/** What is said, in order: the title, one line per scene, and the closing line. Built only from words already on screen. */
export function defaultNarration(sb: Storyboard): string[] {
  const plain = (s: string) => s.replace(/[“”"'‘’]/g, '').replace(/\s+/g, ' ').trim();
  return [
    plain(sb.hook.title),
    ...sb.scenes.map((s) => plain(s.caption)),
    plain(sb.end.text),
  ];
}

/** Keeps spoken text safe to hand to the engine: printable characters, a sensible length. */
export const cleanLine = (s: string): string => s.replace(/[^\p{L}\p{N}\p{P}\p{Zs}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);

export interface Line { file: string; at: number; seconds: number; text: string }

async function seconds(file: string): Promise<number> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(stdout.trim());
}

/** Starts of the slots in the video: the title card, each scene, the end card. */
export const slots = (scenes: number): { at: number; max: number }[] => [
  { at: 0.3, max: 1.7 },
  ...Array.from({ length: scenes }, (_, i) => ({ at: 2 + i * SCENE_SECONDS + 0.4, max: SCENE_SECONDS - 0.7 })),
  { at: 2 + scenes * SCENE_SECONDS + 0.2, max: 2.6 },
];

/**
 * Speaks every line and makes each one fit its slot by speaking faster, up to a limit.
 * A line that still does not fit is dropped from the audio (and reported) rather than cut off in mid-word.
 */
export async function narrate(sb: Storyboard, voice: string, dir: string, provider: VoiceProvider = espeak): Promise<{ lines: Line[]; notes: string[] }> {
  if (!VOICES[voice]) throw new Error(`Unknown voice "${voice}". Choose one of: ${VOICE_IDS.join(', ')}.`);
  if (!(await provider.available())) throw new Error(`Narration needs the voice engine "${provider.name}", which is not installed on this machine. Install espeak-ng, or turn narration off.`);
  const script = (sb.narration ?? defaultNarration(sb));
  const places = slots(sb.scenes.length);
  const lines: Line[] = [];
  const notes: string[] = [];
  for (const [i, raw] of script.entries()) {
    const text = cleanLine(raw);
    const slot = places[i];
    if (!text || !slot) continue;
    const file = join(dir, `voice-${i}.wav`);
    let speed = 165;
    let length = 0;
    for (; speed <= 230; speed += 25) {
      await provider.speak(text, voice, speed, file);
      length = await seconds(file);
      if (length <= slot.max) break;
    }
    if (length > slot.max) { notes.push(`narration line ${i + 1} ("${text.slice(0, 30)}...") is too long for its ${slot.max.toFixed(1)}s slot even at the fastest speed, so it was left out`); continue; }
    lines.push({ file, at: slot.at, seconds: length, text });
  }
  return { lines, notes };
}
