export type Kind = 'button' | 'tab' | 'toggle' | 'select' | 'input' | 'link';

export interface Trial {
  id: string;
  kind: Kind;
  label: string;
  /** Share of the phone screen that changed, 0 to 1. */
  changed: number;
  /** Small greyscale copy of the resulting screen, used to drop duplicates. */
  print: number[];
  before: string;
  after: string;
  /** A failure message that appeared after the action. */
  error?: string;
  /** Controls sharing a parent; only one per group is picked. */
  group?: string;
  /** A selector that finds this control again on a fresh load. */
  target?: string;
  /** Text to type, for text boxes. */
  sample?: string;
  /** Enter was pressed after typing, in a box outside any form. */
  enter?: boolean;
  /** For a follow-up moment: what had to be typed first, to make this control appear. */
  prelude?: { target: string; sample: string };
}

const FAILURE = /\b(blocked|denied|unavailable|failed|failure|error|try again|not found|no results|could ?n[o']t|can ?not|can't|first|required|invalid|offline)\b/i;

export const isError = (line: string): boolean => FAILURE.test(line);

export interface Pick extends Trial {
  score: number;
  reason: string;
}

const KIND_WEIGHT: Record<Kind, number> = {
  input: 1, button: 1, tab: 0.95, select: 0.9, toggle: 0.85,
  link: 0.6, // any new page changes most pixels, so a link proves less
};

/** Changes the screen a lot but is dull to watch. */
const DULL = /\b(menu|nav|theme|dark|light|mode|language|privacy|terms|cookies?|legal|license|about|contact|help|skip|back|close|home|github|twitter)\b/i;

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z]{3,}/g) ?? []);

export function score(t: Trial, pageTopic: string): Pick {
  const visual = Math.min(t.changed / 0.35, 1); // beyond a third of the screen, more is not better
  const topic = words(pageTopic);
  const relevant = [...words(t.label)].some((w) => topic.has(w));
  const value = visual * KIND_WEIGHT[t.kind] * (relevant ? 1.2 : 1);
  const notes = [`${Math.round(t.changed * 100)}% of the screen changed`];
  if (relevant) notes.push('matches the page title or headings');
  if (t.kind === 'link') notes.push('marked down as a plain link');
  return { ...t, score: Number(value.toFixed(3)), reason: notes.join('; ') };
}

function alike(a: number[], b: number[]): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const differing = a.filter((v, i) => Math.abs(v - b[i]!) > 24).length;
  return differing / a.length < 0.012;
}

export const MIN_CHANGE = 0.004;

/** Best first: variety before repetition, no repeated screens, nothing that changes nothing. */
export function rank(trials: Trial[], pageTopic: string, count = 3): Pick[] {
  const picks: Pick[] = [];
  const sorted = trials
    .filter((t) => t.changed >= MIN_CHANGE)
    // Error screens and menu or settings switches never make it into a reel.
    .filter((t) => !t.error && !DULL.test(t.label))
    .map((t) => score(t, pageTopic))
    .sort((a, b) => b.score - a.score);
  // First pass: one per group of controls. Second pass: a second look at a group, only if the screen is new.
  for (const sameGroupOk of [false, true]) {
    for (const candidate of sorted) {
      if (picks.length === count) break;
      if (picks.includes(candidate)) continue;
      const repeat = picks.some((p) => alike(p.print, candidate.print) || (!sameGroupOk && p.group !== undefined && p.group === candidate.group));
      if (!repeat) picks.push(candidate);
    }
  }
  return picks;
}

// ---- Writing the storyboard ------------------------------------------------

import type { Facts } from './repo.ts';
import type { Scene, Storyboard } from './storyboard.ts';
import { MAX_SCENES, MIN_SCENES } from './storyboard.ts';
import { isRisky } from './safety.ts';

export interface Context {
  url: string;
  title: string;
  /** Meta description of the page, if it has one. */
  description?: string;
  scrollable?: boolean;
  facts?: Facts;
}

const clip = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(' ') > max * 0.5 ? cut.lastIndexOf(' ') : cut.length).replace(/[,;:.\- ]+$/, '')}…`;
};

/** A browser's default value for a box with no label of its own. */
const meaningless = (label: string) => label.trim().length < 3 || /^(on|off|true|false|yes|no)$/i.test(label.trim());

const prettify = (name: string) => name.replace(/[-_.]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());

const safeText = (s: string | undefined) => {
  const t = (s ?? '').replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, 20);
  return t && !isRisky(t) ? t : 'Hello';
};

/** Turns the best moments into a storyboard. Every word on screen comes from the repo or the page. */
export function toStoryboard(picks: Pick[], ctx: Context): Storyboard {
  const scenes: Scene[] = picks.filter((p) => p.target).slice(0, MAX_SCENES).map((p): Scene => {
    const label = clip(p.label, 30);
    const typing = p.kind === 'input';
    if (p.prelude) {
      return {
        caption: p.kind === 'toggle' ? (meaningless(p.label) ? 'Then tick the checkbox' : `Then tick “${clip(p.label, 26)}”`) : `Then tap “${clip(p.label, 28)}”`,
        why: `${p.reason}; appears only after typing and pressing Enter; score ${p.score}`,
        fresh: true,
        steps: [{ do: 'type', target: p.prelude.target, text: safeText(p.prelude.sample).slice(0, 5).trim() || 'Hi', enter: true }, { do: 'tap', target: p.target! }],
      };
    }
    return {
      caption: typing ? `Type in “${label}”` : p.kind === 'toggle' && meaningless(p.label) ? 'Tap the checkbox' : `Tap “${label}”`,
      why: `${p.reason}; score ${p.score}`,
      fresh: true,
      steps: typing
        ? [{ do: 'type', target: p.target!, text: safeText(p.sample), ...(p.enter ? { enter: true } : {}) }, { do: 'wait', ms: 1000 }]
        : [{ do: 'tap', target: p.target! }, { do: 'wait', ms: 1200 }],
    };
  });
  if (scenes.length < MIN_SCENES) {
    throw new Error(`RepoReel found only ${scenes.length} moment(s) on ${ctx.url} where an action clearly shows what the product does, and a reel needs at least ${MIN_SCENES}. `
      + 'The site may need a login, may be mostly text, or may only react to dragging. Nothing was rendered: padding the video with filler would misrepresent the product.');
  }

  const f = ctx.facts;
  const name = f ? prettify(f.repo.name) : '';
  const title = clip(name || ctx.title || new URL(ctx.url).hostname, 40);
  const blurb = f?.description ?? ctx.description ?? f?.readmeIntro;
  const live = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(ctx.url) ? undefined : ctx.url; // a localhost link means nothing to viewers
  const repoLink = f ? `github.com/${f.repo.owner}/${f.repo.name}` : undefined;
  const host = (() => { try { return new URL(ctx.url).host; } catch { return ctx.url; } })();
  const lines = [
    blurb ? clip(blurb, 200) : `${title} in action.`,
    live ? `Try it: ${live}` : undefined,
    repoLink ? `Code: https://${repoLink}` : undefined,
    f?.topics.length ? f.topics.map((t) => `#${t.replace(/-/g, '')}`).join(' ') : undefined,
    'Made with RepoReel',
  ].filter(Boolean);
  return {
    version: 1,
    url: ctx.url,
    hook: { title, ...(blurb ? { subtitle: clip(blurb, 70) } : {}) },
    scenes,
    end: repoLink ? { text: 'See the repo', link: clip(repoLink, 60) } : { text: 'Try it live', link: clip(host, 60) },
    postCaption: clip(lines.join('\n'), 600).length < 600 ? lines.join('\n') : lines.join('\n').slice(0, 599),
  };
}
