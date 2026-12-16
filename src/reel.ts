import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { toStoryboard, rank } from './director.ts';
import { fetchFacts, parseRepo, resolveTarget, type Facts } from './repo.ts';
import { render, type Delivered, type RenderOptions } from './render.ts';
import { scout } from './scout.ts';
import { finalUrl } from './netguard.ts';
import { serve } from './serve.ts';

export interface ReelOptions extends RenderOptions { facts?: Facts; /** For development only: lets a link on this computer through. */ allowLocal?: boolean }

/** A GitHub repo link or a live link goes in; a finished video comes out. */
export async function reel(input: string, outDir: string, opts: ReelOptions = {}): Promise<Delivered & { storyboard: string; story: string[] }> {
  const dir = resolve(outDir);
  await rm(join(dir, 'reel.mp4'), { force: true });
  await mkdir(dir, { recursive: true });
  const story: string[] = [];

  let facts = opts.facts;
  let url: string | undefined;
  let local: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    const repo = parseRepo(input);
    if (repo) {
      facts ??= await fetchFacts(repo);
      story.push(`Repo: ${facts.repo.owner}/${facts.repo.name}${facts.description ? ` — ${facts.description}` : ''}`);
      const target = await resolveTarget(facts, join(dir, 'work'));
      story.push(`Where it runs: ${target.how}`);
      if (target.serveDir) {
        local = await serve(target.serveDir);
        url = local.url;
      } else url = target.url; // already checked and redirect-resolved by resolveTarget
    } else if (/^https?:\/\//i.test(input.trim())) {
      url = opts.allowLocal ? new URL(input.trim()).href : (await finalUrl(input)).href;
      story.push(`Live site: ${url}`);
    } else {
      throw new Error(`"${input}" is not a GitHub repo link (like https://github.com/owner/repo) or a live site link (starting with http:// or https://).`);
    }

    const say = (line: string) => console.error(line);
    const found = await scout(url, join(dir, 'scout'), 20, say);
    const picks = rank(found.trials, `${found.title} ${found.headings.join(' ')}`);
    story.push(`Explored ${found.trials.length} of ${found.found} controls; picked ${picks.length} moment(s): ${picks.map((p) => `${p.kind} "${p.label}"`).join(', ') || 'none'}`);
    const sb = toStoryboard(picks, { url, title: found.title, description: found.description, scrollable: found.scrollable, facts });
    story.push(...sb.scenes.map((s, i) => `Scene ${i + 1}: ${s.caption} -> ${s.steps.map((st) => (st.do === 'wait' ? 'wait' : `${st.do} ${'target' in st ? st.target : ''}`)).join(', ')}`));
    console.error(story.slice(-sb.scenes.length - 1).join('\n'));
    const delivered = await render(sb, dir, opts);
    await writeFile(join(dir, 'story.txt'), story.join('\n') + '\n');
    return { ...delivered, storyboard: join(dir, 'storyboard.json'), story };
  } finally {
    local?.server.close();
  }
}
