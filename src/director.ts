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
  return differing / a.length < 0.03;
}

export const MIN_CHANGE = 0.02;

/** Best first: one per group of controls, no repeated screens, nothing that changes nothing. */
export function rank(trials: Trial[], pageTopic: string, count = 3): Pick[] {
  const picks: Pick[] = [];
  const sorted = trials
    .filter((t) => t.changed >= MIN_CHANGE)
    // Error screens and menu or settings switches never make it into a reel.
    .filter((t) => !t.error && !DULL.test(t.label))
    .map((t) => score(t, pageTopic))
    .sort((a, b) => b.score - a.score);
  for (const candidate of sorted) {
    if (picks.length === count) break;
    const repeat = picks.some((p) => alike(p.print, candidate.print) || (p.group !== undefined && p.group === candidate.group));
    if (!repeat) picks.push(candidate);
  }
  return picks;
}
