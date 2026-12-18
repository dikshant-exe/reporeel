import { isRisky } from './safety.ts';

export type Step =
  | { do: 'wait'; ms: number }
  | { do: 'tap'; target: string }
  | { do: 'type'; target: string; text: string; /** Press Enter afterwards. Only allowed for boxes outside a form. */ enter?: boolean }
  | { do: 'scroll'; by: number };

export interface Scene {
  /** Big text shown above the phone. */
  caption: string;
  /** Why this moment was chosen. Written by the Director later; free text for now. */
  why?: string;
  steps: Step[];
  /** Reload the page before this scene, so it starts from the home screen. */
  fresh?: boolean;
}

export interface Storyboard {
  version: 1;
  /** The page that gets recorded. */
  url: string;
  hook: { title: string; subtitle?: string };
  scenes: Scene[];
  end: { text: string; link: string };
  /** Suggested text to post with the video. */
  postCaption: string;
  accent?: string;
  /** The look: dark and glowing, light and clean, or plain black. */
  style?: Style;
  /** What the narrator says, in order: title card, each scene, end card. An empty string stays silent. */
  narration?: string[];
}

export type Style = 'cinematic' | 'clean' | 'minimal';
export const STYLES: Style[] = ['cinematic', 'clean', 'minimal'];

export const MIN_SCENES = 2;
export const MAX_SCENES = 3;
export const SCENE_SECONDS = 5;

/** Timing the Camera uses, so the length of a scene can be known before recording. */
export const TIMING = { lead: 600, after: 800, perChar: 70, scrollMs: 900 };

export function stepSeconds(s: Step): number {
  switch (s.do) {
    case 'wait': return s.ms / 1000;
    case 'tap': return (TIMING.lead + TIMING.after) / 1000;
    case 'type': return (TIMING.lead + TIMING.perChar * s.text.length + TIMING.after + (s.enter ? 300 : 0)) / 1000;
    case 'scroll': return (TIMING.lead + TIMING.scrollMs + 300) / 1000;
  }
}

/** Length of the finished video: hook, scenes, end card. */
export const totalSeconds = (scenes: number, hook = 2, end = 3): number => hook + scenes * SCENE_SECONDS + end;

const fail = (where: string, why: string): never => { throw new Error(`storyboard.json, ${where}: ${why}`); };
const obj = (v: unknown, where: string): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(where, 'must be an object.');
const text = (v: unknown, where: string, max: number): string => {
  if (typeof v !== 'string' || v.trim() === '') return fail(where, 'must be some text.');
  if (v.length > max) return fail(where, `is ${v.length} characters; the limit is ${max}.`);
  return v;
};

/** Checks a storyboard read from disk and explains the first problem in plain English. */
export function validate(input: unknown): Storyboard {
  const sb = obj(input, 'top level');
  if (sb.version !== 1) fail('version', 'must be 1.');
  const url = text(sb.url, 'url', 500);
  if (!/^https?:\/\//.test(url)) fail('url', 'must start with http:// or https://.');
  const hook = obj(sb.hook, 'hook');
  const end = obj(sb.end, 'end');
  if (!Array.isArray(sb.scenes) || sb.scenes.length < MIN_SCENES || sb.scenes.length > MAX_SCENES) fail('scenes', `needs ${MIN_SCENES} or ${MAX_SCENES} scenes.`);
  const scenes = (sb.scenes as unknown[]).map((raw, n): Scene => {
    const at = `scene ${n + 1}`;
    const s = obj(raw, at);
    if (!Array.isArray(s.steps) || s.steps.length === 0) fail(`${at} steps`, 'needs at least one step.');
    const steps = (s.steps as unknown[]).map((rawStep, k): Step => {
      const where = `${at}, step ${k + 1}`;
      const st = obj(rawStep, where);
      switch (st.do) {
        case 'wait':
          if (typeof st.ms !== 'number' || st.ms < 0 || st.ms > 4000) fail(where, '"ms" must be a number from 0 to 4000.');
          return { do: 'wait', ms: st.ms as number };
        case 'tap':
          return { do: 'tap', target: text(st.target, `${where} target`, 200) };
        case 'type':
          return { do: 'type', target: text(st.target, `${where} target`, 200), text: text(st.text, `${where} text`, 40), ...(st.enter === true ? { enter: true } : {}) };
        case 'scroll':
          if (typeof st.by !== 'number' || Math.abs(st.by) > 3000) fail(where, '"by" must be a number of pixels, at most 3000 either way.');
          return { do: 'scroll', by: st.by as number };
        default:
          return fail(where, `unknown step "${String(st.do)}". Use wait, tap, type or scroll.`);
      }
    });
    const seconds = steps.reduce((t, st) => t + stepSeconds(st), 0);
    // Each action also costs the browser about 150ms that is not counted here.
    if (seconds > SCENE_SECONDS - 1) fail(at, `its steps take about ${seconds.toFixed(1)}s, and a scene is ${SCENE_SECONDS}s with a second of headroom. Remove a step or shorten a wait.`);
    return { caption: text(s.caption, `${at} caption`, 48), why: typeof s.why === 'string' ? s.why : undefined, steps, ...(s.fresh === true ? { fresh: true } : {}) };
  });
  for (const s of scenes) for (const st of s.steps) {
    if (st.do === 'type' && /[\x00-\x1f\x7f]/.test(st.text)) fail('a typed text', 'must not contain line breaks or control characters, because Enter would submit a form.');
    if (st.do === 'type' && isRisky(st.text)) fail('a typed text', `"${st.text}" looks like a command. Typed text is only for show.`);
  }
  if (sb.style !== undefined && !STYLES.includes(sb.style as Style)) fail('style', `must be one of ${STYLES.join(', ')}.`);
  let narration: string[] | undefined;
  if (sb.narration !== undefined) {
    const n = sb.narration;
    if (!Array.isArray(n) || n.length !== (sb.scenes as unknown[]).length + 2 || n.some((l) => typeof l !== 'string' || l.length > 140 || /[\u0000-\u001f]/.test(l))) {
      fail('narration', `needs one line of at most 140 characters for the title card, each scene and the end card (${(sb.scenes as unknown[]).length + 2} lines; an empty line stays silent).`);
    }
    narration = n as string[];
  }
  const accent = sb.accent === undefined ? undefined : text(sb.accent, 'accent', 9);
  if (accent && !/^#[0-9a-f]{6}$/i.test(accent)) fail('accent', 'must look like #7c5cff.');
  return {
    version: 1,
    url,
    hook: { title: text(hook.title, 'hook title', 40), subtitle: hook.subtitle === undefined ? undefined : text(hook.subtitle, 'hook subtitle', 70) },
    scenes,
    end: { text: text(end.text, 'end text', 40), link: text(end.link, 'end link', 60) },
    postCaption: text(sb.postCaption, 'postCaption', 600),
    accent,
    ...(sb.style ? { style: sb.style as Style } : {}),
    ...(narration ? { narration } : {}),
  };
}
