import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rank } from './director.ts';
import { scout } from './scout.ts';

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

if (process.argv[1]?.endsWith('cli.ts')) {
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
