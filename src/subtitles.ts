import { SCENE_SECONDS, type Storyboard } from './storyboard.ts';

const HOOK = 2;

interface Cue { from: number; to: number; text: string }

/** One cue per on-screen caption, timed exactly like the video: hook, then each scene, then the end card. */
export function cues(sb: Storyboard): Cue[] {
  const out: Cue[] = [{ from: 0.2, to: HOOK - 0.1, text: [sb.hook.title, sb.hook.subtitle].filter(Boolean).join(' - ') }];
  sb.scenes.forEach((s, i) => out.push({ from: HOOK + i * SCENE_SECONDS + 0.1, to: HOOK + (i + 1) * SCENE_SECONDS - 0.1, text: s.caption }));
  const end = HOOK + sb.scenes.length * SCENE_SECONDS;
  out.push({ from: end + 0.1, to: end + 2.9, text: `${sb.end.text} ${sb.end.link}` });
  return out;
}

const stamp = (s: number, comma: boolean) => {
  const ms = Math.round(s * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${comma ? ',' : '.'}${p(ms % 1000, 3)}`;
};

export function subtitles(sb: Storyboard): { srt: string; vtt: string } {
  const list = cues(sb);
  const srt = list.map((c, i) => `${i + 1}\n${stamp(c.from, true)} --> ${stamp(c.to, true)}\n${c.text}\n`).join('\n');
  const vtt = `WEBVTT\n\n${list.map((c) => `${stamp(c.from, false)} --> ${stamp(c.to, false)}\n${c.text}\n`).join('\n')}`;
  return { srt, vtt };
}
