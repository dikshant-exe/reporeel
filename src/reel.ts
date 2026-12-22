import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { toStoryboard, rank } from './director.ts';
import { fetchFacts, parseRepo, resolveTarget, type Facts } from './repo.ts';
import { render, type Delivered, type RenderOptions } from './render.ts';
import { scout } from './scout.ts';
import type { Style } from './storyboard.ts';
import { allowLocalOrigin } from './egress.ts';
import { finalUrl } from './netguard.ts';
import { serve } from './serve.ts';

export interface ReelOptions extends RenderOptions { /** Your own colour and words for the title and end cards. */ brand?: { accent?: string; title?: string; cta?: string }; /** 'short' makes two scenes (15s); the default is as many as are worth showing, up to three (20s). */ length?: 'short' | 'standard'; /** Called as each real stage of the work begins. */ onStage?: (stage: Stage, detail?: string) => void; facts?: Facts; style?: Style; /** For development only: lets a link on this computer through. */ allowLocal?: boolean }

export type Stage = 'checking' | 'reading' | 'finding' | 'exploring' | 'planning' | 'filming' | 'done';

/** A GitHub repo link or a live link goes in; a finished video comes out. */
export async function reel(input: string, outDir: string, opts: ReelOptions = {}): Promise<Delivered & { storyboard: string; story: string[] }> {
  const dir = resolve(outDir);
  await rm(join(dir, 'reel.mp4'), { force: true });
  await mkdir(dir, { recursive: true });
  const story: string[] = [];
  const stage = opts.onStage ?? (() => {});
  stage('checking');

  let facts = opts.facts;
  let url: string | undefined;
  let local: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    const repo = parseRepo(input);
    if (repo) {
      stage('reading', `${repo.owner}/${repo.name}`);
      facts ??= await fetchFacts(repo);
      story.push(`Repo: ${facts.repo.owner}/${facts.repo.name}${facts.description ? ` — ${facts.description}` : ''}`);
      stage('finding');
      const target = await resolveTarget(facts, join(dir, 'work'));
      story.push(`Where it runs: ${target.how}`);
      if (target.serveDir) {
        local = await serve(target.serveDir);
        url = local.url;
      } else url = target.url; // already checked and redirect-resolved by resolveTarget
    } else if (/^https?:\/\//i.test(input.trim())) {
      if (opts.allowLocal) { url = new URL(input.trim()).href; allowLocalOrigin(url); } // development only: exactly this host and port
      else url = (await finalUrl(input)).href;
      story.push(`Live site: ${url}`);
    } else {
      throw new Error(`"${input}" is not a GitHub repo link (like https://github.com/owner/repo) or a live site link (starting with http:// or https://).`);
    }

    stage('exploring', url);
    const say = (line: string) => console.error(line);
    const found = await scout(url, join(dir, 'scout'), 20, say);
    const picks = rank(found.trials, `${found.title} ${found.headings.join(' ')}`);
    story.push(`Explored ${found.trials.length} of ${found.found} controls; picked ${picks.length} moment(s): ${picks.map((p) => `${p.kind} "${p.label}"`).join(', ') || 'none'}`);
    stage('planning');
    const base = toStoryboard(picks, { url, title: found.title, description: found.description, scrollable: found.scrollable, facts });
    const b = opts.brand ?? {};
    const sb = {
      ...base,
      scenes: opts.length === 'short' ? base.scenes.slice(0, 2) : base.scenes,
      hook: b.title ? { ...base.hook, title: b.title } : base.hook,
      end: b.cta ? { ...base.end, text: b.cta } : base.end,
      ...(b.accent ? { accent: b.accent } : {}),
      ...(opts.style ? { style: opts.style } : {}),
    };
    story.push(...sb.scenes.map((s, i) => `Scene ${i + 1}: ${s.caption} -> ${s.steps.map((st) => (st.do === 'wait' ? 'wait' : `${st.do} ${'target' in st ? st.target : ''}`)).join(', ')}`));
    console.error(story.slice(-sb.scenes.length - 1).join('\n'));
    stage('filming');
    const delivered = await render(sb, dir, opts);
    stage('done');
    await writeFile(join(dir, 'story.txt'), story.join('\n') + '\n');
    return { ...delivered, storyboard: join(dir, 'storyboard.json'), story };
  } finally {
    local?.server.close();
  }
}
