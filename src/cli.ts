import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rank } from './director.ts';
import { scout } from './scout.ts';
import { renderFile } from './render.ts';
import { serve } from './serve.ts';
import { reel } from './reel.ts';

export async function pick(url: string, outDir: string): Promise<string> {
  const found = await scout(url, outDir);
  const picks = rank(found.trials, `${found.title} ${found.headings.join(' ')}`);
  const json = {
    url,
    picks: picks.map(({ print, ...rest }) => rest),
    tried: found.trials.length,
    found: found.found,
    skippedAsRisky: found.skippedAsRisky,
    blockedRequests: found.blocked,
    failed: found.failed,
  };
  await writeFile(join(outDir, 'picks.json'), JSON.stringify(json, null, 2));

  const lines = [`## ${url}`, '', `Found ${found.found} controls, tried ${found.trials.length}, blocked ${found.blocked.length} requests.`, ''];
  if (picks.length < 3) lines.push(`**Only ${picks.length} usable moment(s). Not enough for a reel.**`, '');
  picks.forEach((p, i) => {
    lines.push(`### ${i + 1}. ${p.kind} "${p.label.replace(/[<>|`]/g, '')}" (score ${p.score})`, '', p.reason, '');
    lines.push(`<img src="${p.before}" width="195"> <img src="${p.after}" width="195">`, '');
  });
  const report = lines.join('\n');
  await writeFile(join(outDir, 'report.md'), report);
  return report;
}

const slug = (url: string) => url.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '-').replace(/-+$/, '').toLowerCase();

if (process.argv[1]?.endsWith('cli.ts') && process.argv[2] === 'reel') {
  // reel <repo link or live link> [--out <folder>] [--music <file>] [--silent]
  const args = process.argv.slice(3);
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const input = args[0];
  if (!input || input.startsWith('--')) throw new Error('Usage: npm run reel -- <github repo link or live site link> [--out <folder>] [--music <file>] [--silent]');
  if (flag('--format') && !['portrait', 'square', 'landscape'].includes(flag('--format')!)) throw new Error('--format must be portrait, square or landscape.');
  if (flag('--resolution') && !['720', '1080'].includes(flag('--resolution')!)) throw new Error('--resolution must be 720 or 1080.');
  if (flag('--length') && !['short', 'standard'].includes(flag('--length')!)) throw new Error('--length must be short or standard.');
  if (flag('--accent') && !/^#[0-9a-f]{6}$/i.test(flag('--accent')!)) throw new Error('--accent must look like #7c5cff.');
  if (flag('--mood') && !['calm', 'upbeat'].includes(flag('--mood')!)) throw new Error('--mood must be calm or upbeat.');
  // Last line of defence: no run may go on for ever, whatever the browser does.
  const watchdog = setTimeout(() => { console.error('FAILED: RepoReel gave up after 10 minutes without finishing.'); process.exit(1); }, 600_000);
  watchdog.unref();
  try {
    const done = await reel(input, flag('--out') ?? 'out/reel', { music: flag('--music'), mood: flag('--mood') as 'calm' | 'upbeat' | undefined, voice: flag('--voice'), format: flag('--format') as 'portrait' | 'square' | 'landscape' | undefined, resolution: flag('--resolution') ? Number(flag('--resolution')) as 720 | 1080 : undefined, style: flag('--style') as 'cinematic' | 'clean' | 'minimal' | undefined, logo: flag('--logo'), length: flag('--length') as 'short' | 'standard' | undefined, brand: { accent: flag('--accent'), title: flag('--title'), cta: flag('--cta') }, silent: args.includes('--silent'), allowLocal: args.includes('--allow-local'), onStage: (s, d) => console.error(`@@stage ${s}${d ? ` ${d}` : ''}`) });
    console.log([...done.story, '', `Video: ${done.video}`, `Thumbnail: ${done.thumbnail}`, `Caption: ${done.caption}`, `Storyboard (edit it and run "npm run render"): ${done.storyboard}`, ...done.notes.map((n) => `- ${n}`)].join('\n'));
  } catch (error) {
    console.error(`FAILED: ${(error as Error).message}`);
    process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0); // an abandoned browser must not keep the process alive
} else if (process.argv[1]?.endsWith('cli.ts') && process.argv[2] === 'render') {
  // render <storyboard.json> [--url <link>] [--out <folder>] [--serve <folder>]
  const args = process.argv.slice(3);
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const file = args[0];
  if (!file || file.startsWith('--')) throw new Error('Usage: npm run render -- <storyboard.json> [--url <link>] [--out <folder>] [--serve <folder>]');
  const local = args.includes('--serve') ? await serve(flag('--serve')!, 4173) : undefined;
  try {
    const done = await renderFile(file, flag('--out') ?? 'out/reel', flag('--url'), { music: flag('--music'), mood: flag('--mood') as 'calm' | 'upbeat' | undefined, voice: flag('--voice'), format: flag('--format') as 'portrait' | 'square' | 'landscape' | undefined, resolution: flag('--resolution') ? Number(flag('--resolution')) as 720 | 1080 : undefined, logo: flag('--logo'), silent: args.includes('--silent') });
    console.log(`Video: ${done.video}\nThumbnail: ${done.thumbnail}\nCaption: ${done.caption}\n${done.notes.map((n) => `- ${n}`).join('\n')}`);
  } catch (error) {
    console.error(`FAILED: ${(error as Error).message}`);
    process.exitCode = 1;
  } finally {
    local?.server.close();
  }
} else if (process.argv[1]?.endsWith('cli.ts')) {
  let urls = process.argv.slice(2);
  if (urls.length === 0) {
    const list = await readFile('sites.txt', 'utf8');
    urls = list.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  }
  let failures = 0;
  for (const url of urls) {
    try {
      if (!/^https?:\/\//.test(url)) throw new Error('A link must start with http:// or https://.');
      const report = await pick(url, join('out', slug(url)));
      console.log(report.replace(/^<img.*$/gm, ''));
    } catch (error) {
      failures++;
      console.error(`FAILED ${url}: ${(error as Error).message.split('\n')[0]}`);
    }
  }
  if (failures === urls.length) process.exit(1);
}
