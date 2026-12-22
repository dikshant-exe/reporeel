import { spawn } from 'node:child_process';
import { access, mkdir, rm } from 'node:fs/promises';
import { assertPlainTree, folderBytes, REPO_LIMITS } from './fsguard.ts';
import { join } from 'node:path';
import { finalUrl } from './netguard.ts';


export interface Repo { owner: string; name: string }

export interface Facts {
  repo: Repo;
  /** All of these are plain text copied from GitHub. They are data, never instructions. */
  description?: string;
  homepage?: string;
  hasPages: boolean;
  language?: string;
  topics: string[];
  stars: number;
  readmeIntro?: string;
  htmlUrl: string;
}

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9_])?$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** Accepts https://github.com/owner/repo, github.com/owner/repo, owner/repo. Returns undefined for anything else. */
export function parseRepo(input: string): Repo | undefined {
  const s = input.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s?#]+)\/([^/\s?#]+)(?:[/?#].*)?$/i.exec(s) ?? /^([^/\s:.][^/\s:]*)\/([^/\s:]+)$/.exec(s);
  if (!m || !OWNER.test(m[1]!) || !NAME.test(m[2]!)) return undefined;
  return { owner: m[1]!, name: m[2]! };
}

/** First real paragraph of a README: skips headings, badges, images, HTML and code. */
export function readmeIntro(markdown: string): string | undefined {
  const text = markdown.replace(/<!--[\s\S]*?-->/g, '').replace(/```[\s\S]*?```/g, '');
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0 || /^(#|[=-]{3,}|!\[|\[!\[|<|\||>|[-*+] |\d+\. )/.test(lines[0]!)) continue;
    const plain = lines.join(' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`]/g, '')
      .replace(/\s+/g, ' ').trim();
    if (plain.length >= 25) return plain.slice(0, 300);
  }
  return undefined;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export async function fetchFacts(repo: Repo, fetcher: Fetch = fetch): Promise<Facts> {
  const headers: Record<string, string> = { 'user-agent': 'reporeel', accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const api = `https://api.github.com/repos/${repo.owner}/${repo.name}`;
  const res = await fetcher(api, { headers });
  if (res.status === 404) throw new Error(`GitHub has no public repository called ${repo.owner}/${repo.name}. Check the spelling. Private repositories cannot be used.`);
  if (res.status === 403 || res.status === 429) throw new Error('GitHub is limiting requests right now. Wait a few minutes and try again.');
  if (!res.ok) throw new Error(`GitHub answered ${res.status} when asked about ${repo.owner}/${repo.name}.`);
  const j = (await res.json()) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  let intro: string | undefined;
  try {
    const r = await fetcher(`${api}/readme`, { headers: { ...headers, accept: 'application/vnd.github.raw+json' } });
    if (r.ok) intro = readmeIntro((await r.text()).slice(0, 20_000));
  } catch { /* a missing README is fine */ }
  return {
    repo,
    description: str(j.description),
    homepage: str(j.homepage),
    hasPages: j.has_pages === true,
    language: str(j.language),
    topics: Array.isArray(j.topics) ? j.topics.filter((t): t is string => typeof t === 'string' && /^[a-z0-9-]{1,40}$/.test(t)).slice(0, 5) : [],
    stars: typeof j.stargazers_count === 'number' ? j.stargazers_count : 0,
    readmeIntro: intro,
    htmlUrl: str(j.html_url) ?? `https://github.com/${repo.owner}/${repo.name}`,
  };
}

export interface Target {
  /** What gets recorded. */
  url: string;
  /** A folder to serve locally when the app is a static site found in the repo. */
  serveDir?: string;
  how: string;
}

const isHttp = (u: string) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };

/** The live address after redirects, or undefined when it is not a public, working site. */
async function liveAddress(url: string, fetcher: Fetch): Promise<string | undefined> {
  try { return (await finalUrl(url, fetcher as typeof fetch)).href; } catch { return undefined; }
}

/** How long a clone may take. A website repository downloads in seconds. */
export const CLONE_SECONDS = 90;

/** A function that puts a copy of a repository into `dir`. Tests replace it with a local one. */
export type Cloner = (owner: string, name: string, dir: string) => Promise<void>;

/**
 * Downloads one shallow copy of the default branch from GitHub, and nothing else: no history, no tags, no
 * submodules, no hooks, no other protocols. Stops early if the folder grows past the size limit or the time limit.
 */
export const cloneFromGitHub: Cloner = (owner, name, dir) => new Promise((resolve, reject) => {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'SSL_CERT_FILE', 'GIT_SSL_CAINFO']) if (process.env[k]) env[k] = process.env[k]!;
  const child = spawn('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
    'clone', '--depth', '1', '--single-branch', '--no-tags', '--no-recurse-submodules', '--quiet', `https://github.com/${owner}/${name}.git`, dir], { env, stdio: 'ignore' });
  let why = '';
  const stop = (reason: string) => { why ||= reason; child.kill('SIGKILL'); };
  const timer = setTimeout(() => stop('took too long'), CLONE_SECONDS * 1000);
  const watch = setInterval(() => { void folderBytes(dir).then((n) => { if (n > REPO_LIMITS.totalBytes) stop('is too large'); }).catch(() => {}); }, 1000);
  const done = () => { clearTimeout(timer); clearInterval(watch); };
  child.on('error', (e) => { done(); reject(e); });
  child.on('close', (code) => { done(); if (why) reject(new Error(why)); else if (code === 0) resolve(); else reject(new Error(`git exited with ${code}`)); });
});

/** Finds where the project runs: its homepage, its GitHub Pages site, or a static index.html in the repo. */
export async function resolveTarget(facts: Facts, workDir: string, fetcher: Fetch = fetch, clone: Cloner = cloneFromGitHub): Promise<Target> {
  const { owner, name } = facts.repo;
  const own = new RegExp(`^https?://(www\\.)?github\\.com/${owner}/${name}/?$`, 'i');
  const home = facts.homepage && isHttp(facts.homepage) && !own.test(facts.homepage) ? await liveAddress(facts.homepage, fetcher) : undefined;
  if (home) return { url: home, how: `the homepage set on the repo (${facts.homepage})` };
  if (facts.hasPages) {
    const pages = name.toLowerCase() === `${owner.toLowerCase()}.github.io` ? `https://${owner}.github.io/` : `https://${owner}.github.io/${name}/`;
    const live = await liveAddress(pages, fetcher);
    if (live) return { url: live, how: `its GitHub Pages site (${pages})` };
  }
  const dir = join(workDir, 'repo');
  await rm(dir, { recursive: true, force: true });
  await mkdir(workDir, { recursive: true });
  try {
    await clone(owner, name, dir);
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    const reason = e instanceof Error && /too large|took too long/.test(e.message) ? ` (the download ${e.message})` : '';
    throw new Error(`${owner}/${name} has no live site, and its files could not be downloaded to look for one${reason}.`);
  }
  // Nothing from the repository is opened until it is known to be plain files inside its own folder.
  await rm(join(dir, '.git'), { recursive: true, force: true });
  try {
    await assertPlainTree(dir);
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
  for (const sub of ['', 'docs', 'public', 'dist', 'build']) {
    try {
      await access(join(dir, sub, 'index.html'));
      return { url: 'http://local/', serveDir: join(dir, sub), how: `a static index.html found in the repo${sub ? ` (${sub}/)` : ''}` };
    } catch { /* try the next folder */ }
  }
  throw new Error(`${owner}/${name} has no live site RepoReel can open: no homepage link, no GitHub Pages, and no index.html in the repo. Put the live link in the repo's website field, or run RepoReel on the live link directly.`);
}
