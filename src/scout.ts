import { type Browser, type BrowserContext, type Page } from 'playwright';
import { launchBrowser } from './browser.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isError, type Kind, type Trial } from './director.ts';
import { guard, isRisky } from './safety.ts';

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

// tsx wraps named functions in __name(), which does not exist inside the page.
const SHIM = { content: 'globalThis.__name = (f) => f;' };

interface Candidate {
  selector: string;
  kind: Kind;
  label: string;
  /** Text typed into an input, taken from the page itself. */
  sample?: string;
  href?: string;
  /** Controls sharing a parent are variations of one feature. */
  group: string;
  inForm: boolean;
  /** Stable selector, so the Camera can find the control again on a fresh load. */
  target: string;
}

export interface Scouted {
  title: string;
  headings: string[];
  found: number;
  description?: string;
  scrollable: boolean;
  skippedAsRisky: string[];
  blocked: string[];
  failed: string[];
  trials: Trial[];
}

async function open(browser: Browser, url: string): Promise<{ context: BrowserContext; page: Page; blocked: string[] }> {
  const context = await browser.newContext({ ...PHONE, serviceWorkers: 'block', acceptDownloads: false });
  const blocked = await guard(context, new URL(url).origin);
  await context.addInitScript(SHIM);
  const page = await context.newPage();
  page.on('dialog', (d) => void d.dismiss().catch(() => {}));
  context.on('page', (p) => { if (p !== page) void p.close().catch(() => {}); });
  const response = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
  if (response && !response.ok()) throw new Error(`The site answered ${response.status()} for ${url}.`);
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await hideOverlays(page);
  await page.waitForTimeout(400);
  return { context, page, blocked };
}

/** Cookie banners are hidden, never clicked: clicking "accept" is consenting. */
async function hideOverlays(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const position = getComputedStyle(el).position;
      if ((position === 'fixed' || position === 'sticky') && /cookie|consent|gdpr/i.test(el.innerText ?? '')) {
        el.style.setProperty('display', 'none', 'important');
      }
    }
  });
}

/** Tags every usable control and describes it. Runs inside the page. */
function collect(page: Page): Promise<{ candidates: Candidate[]; headings: string[]; title: string; description: string; scrollable: boolean }> {
  return page.evaluate(() => {
    const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const headings = [...document.querySelectorAll<HTMLElement>('h1, h2, h3')].map((h) => clean(h.innerText)).filter(Boolean);
    const query = 'button, summary, select, a[href], [role=button], [role=tab], [role=switch], input, textarea';
    const candidates: Candidate[] = [];
    const esc = (v: string) => v.replace(/["\\]/g, '\\$&');
    const unique = (sel: string) => { try { return document.querySelectorAll(sel).length === 1; } catch { return false; } };
    /** A selector that survives a reload: id, then a label, then the position in the page. */
    const targetFor = (el: HTMLElement): string => {
      const tag = el.tagName.toLowerCase();
      if (el.id && unique(`#${CSS.escape(el.id)}`)) return `#${CSS.escape(el.id)}`;
      for (const attr of ['aria-label', 'placeholder', 'name', 'data-testid']) {
        const v = el.getAttribute(attr);
        if (v && v.length < 80 && unique(`${tag}[${attr}="${esc(v)}"]`)) return `${tag}[${attr}="${esc(v)}"]`;
      }
      const path: string[] = [];
      for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
        const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n!.tagName) : [n];
        path.unshift(`${n.tagName.toLowerCase()}:nth-of-type(${same.indexOf(n) + 1})`);
      }
      return `body > ${path.join(' > ')}`;
    };
    let i = 0;
    const groups = new Map<string, number>();
    const parents = new Map<Element | null, number>();
    for (const el of document.querySelectorAll<HTMLElement>(query)) {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const input = el as HTMLInputElement;
      if (box.width < 8 || box.height < 8 || style.visibility === 'hidden' || input.disabled) continue;
      if (box.right <= 0 || box.left >= innerWidth || box.top + scrollY > innerHeight * 3) continue;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') ?? '').toLowerCase();
      // Anything that submits a form is off limits.
      if (el.closest('form') && ((tag === 'button' && (type === '' || type === 'submit')) || type === 'submit' || type === 'image')) continue;

      let kind: Kind = 'button';
      let sample: string | undefined;
      let href: string | undefined;
      const role = el.getAttribute('role');
      if (tag === 'a') {
        const url = new URL((el as HTMLAnchorElement).href, location.href);
        if (url.origin !== location.origin || el.hasAttribute('download')) continue;
        if (url.pathname === location.pathname && url.search === location.search && !url.hash) continue;
        kind = 'link';
        href = url.pathname + url.search;
      } else if (tag === 'select') {
        kind = 'select';
      } else if (tag === 'textarea' || (tag === 'input' && ['', 'text', 'search'].includes(type))) {
        kind = 'input';
        sample = headings[0]?.split(' ')[0] || 'Hello';
      } else if (tag === 'input') {
        if (type === 'file') continue;
        if (type === 'checkbox' || type === 'radio') kind = 'toggle';
        else if (type !== 'button') continue;
      } else if (role === 'tab') {
        kind = 'tab';
      } else if (role === 'switch') {
        kind = 'toggle';
      }

      const label = clean(el.getAttribute('aria-label')) || clean(el.innerText) || clean(input.labels?.[0]?.innerText)
        || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title')) || clean(input.value);
      if (!label) continue;
      // Alike means same parent, tag and classes: a row of chips, not everything in one box.
      if (!parents.has(el.parentElement)) parents.set(el.parentElement, parents.size);
      const family = `${parents.get(el.parentElement)} ${tag} ${el.classList[0] ?? ''}`; // first class only: "active" must not split a row
      if (!groups.has(family)) groups.set(family, groups.size);
      const target = targetFor(el);
      el.setAttribute('data-reporeel', String(i));
      candidates.push({ selector: `[data-reporeel="${i}"]`, kind, label, sample, href, group: String(groups.get(family)), inForm: !!el.closest('form'), target });
      i++;
    }
    const description = clean(document.querySelector('meta[name=description]')?.getAttribute('content'));
    return { candidates, headings, title: document.title, description, scrollable: document.documentElement.scrollHeight > innerHeight * 1.6 };
  });
}

/** Lines of text currently on screen, including toasts. */
function onScreen(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const out: string[] = [];
    while (walker.nextNode()) {
      const el = walker.currentNode.parentElement;
      const text = (walker.currentNode.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!el || !text || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const box = el.getBoundingClientRect();
      if (box.bottom > 0 && box.top < innerHeight && box.width > 0) out.push(text.slice(0, 200));
    }
    return out;
  });
}

async function act(page: Page, c: Candidate): Promise<void> {
  const target = page.locator(c.selector);
  if (c.kind === 'input') {
    await target.fill(c.sample ?? 'Hello', { timeout: 3000 });
    if (!c.inForm) await target.press('Enter'); // outside a form Enter cannot submit anything; inside one it is never pressed
  } else if (c.kind === 'select') {
    const value = await target.evaluate((s: HTMLSelectElement) => [...s.options].find((o) => !o.selected && !o.disabled)?.value);
    if (value !== undefined) await target.selectOption(value, { timeout: 3000 });
  } else {
    await target.tap({ timeout: 3000 });
  }
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(700);
}

const GRID = { w: 78, h: 169 };

/** Compares screenshots on a canvas, so no image library is needed. */
async function greys(lab: Page, png: Buffer): Promise<number[]> {
  return lab.evaluate(async ({ data, w, h }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d')!;
    g.drawImage(image, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    return Array.from({ length: w * h }, (_, i) => Math.round((px[i * 4]! + px[i * 4 + 1]! + px[i * 4 + 2]!) / 3));
  }, { data: png.toString('base64'), ...GRID });
}

const differs = (a: number, b: number) => Math.abs(a - b) > 24;

/** Closes a browser, but never waits for it longer than 4 seconds. */
export async function closeHard(browser: Browser): Promise<void> {
  // A page stuck in an endless loop can make close() wait forever; give up on it and move on.
  await Promise.race([browser.close().catch(() => {}), new Promise<void>((r) => setTimeout(r, 4000))]);
}

const TRIAL_MS = 25_000;
const SCOUT_MS = 150_000;

/** Nothing may hang: a trial that takes too long is given up on, and the whole scout has a deadline. */
export function within<T>(ms: number, work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`${what} took longer than ${ms / 1000}s`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function scout(url: string, outDir: string, limit = 20, log: (line: string) => void = () => {}): Promise<Scouted> {
  await mkdir(outDir, { recursive: true });
  const browser = await launchBrowser();
  try {
    const labContext = await browser.newContext();
    await labContext.addInitScript(SHIM);
    const lab = await labContext.newPage();
    await lab.goto('about:blank');
    const first = await open(browser, url);
    const { candidates, headings, title, description, scrollable } = await collect(first.page);
    const shot = await first.page.screenshot({ path: join(outDir, 'start.png') });
    const startGreys = await greys(lab, shot);
    if (new Set(startGreys).size < 3) throw new Error(`${url} rendered a blank screen.`);
    await first.context.close();

    const skippedAsRisky = candidates.filter((c) => isRisky(`${c.label} ${c.href ?? ''}`)).map((c) => c.label);
    const seen = new Set<string>();
    const safe = candidates.filter((c) => {
      const key = `${c.kind}:${c.label}`;
      if (isRisky(`${c.label} ${c.href ?? ''}`) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // Controls before links, so the limit does not get used up by navigation.
    safe.sort((a, b) => Number(a.kind === 'link') - Number(b.kind === 'link'));

    const trials: Trial[] = [];
    const failed: string[] = [];
    const startKeys = new Set(candidates.map((c) => `${c.kind}:${c.label}`));
    /** Controls that only appear after typing something and pressing Enter. */
    let seed: { base: Candidate; follow: Candidate[] } | undefined;
    const blocked = [...first.blocked];
    const began = Date.now();
    log(`scout: ${candidates.length} controls found, ${safe.length} safe to try`);
    for (const [n, candidate] of safe.slice(0, limit).entries()) {
      if (Date.now() - began > SCOUT_MS) { failed.push(`stopped after ${SCOUT_MS / 1000}s; ${safe.slice(0, limit).length - n} controls not tried`); break; }
      // A fresh load each time, so one tap cannot affect the next.
      let session: Awaited<ReturnType<typeof open>> | undefined;
      // A page stuck in an endless loop cannot be closed politely, so every trial gets its own browser that can be killed.
      const trialBrowser = await launchBrowser();
      try {
        await within(TRIAL_MS, (async () => {
        session = await open(trialBrowser, url);
        const { page } = session;
        const now = (await collect(page)).candidates.find((c) => c.kind === candidate.kind && c.label === candidate.label);
        if (!now) throw new Error('not there on a second load');
        await page.locator(now.selector).scrollIntoViewIfNeeded({ timeout: 3000 });
        const beforeShot = await page.screenshot();
        const a = await greys(lab, beforeShot);
        await page.waitForTimeout(700);
        const idle = await greys(lab, await page.screenshot()); // what moves by itself
        let chooser = false;
        page.on('filechooser', () => { chooser = true; }); // opening a file picker is not a moment
        const textBefore = new Set(await onScreen(page));
        const scrollBefore = await page.evaluate(() => scrollY);
        await act(page, now);
        const error = (await onScreen(page)).find((line) => !textBefore.has(line) && isError(line));
        const before = `${n}-before.png`;
        const after = `${n}-after.png`;
        await writeFile(join(outDir, before), beforeShot);
        const b = await greys(lab, await page.screenshot({ path: join(outDir, after) }));
        // Scrolling is not a change: compare both screens at the same scroll position.
        if (now.kind !== 'link') await page.evaluate((y) => scrollTo({ top: y, behavior: 'instant' }), scrollBefore);
        const level = await greys(lab, await page.screenshot());
        const changed = a.filter((v, i) => !differs(v, idle[i]!) && differs(v, level[i]!)).length / a.length;
        if (chooser) throw new Error('opens a file picker');
        const blank = new Set(b).size < 3;
        if (!seed && now.kind === 'input' && !now.inForm && !blank && changed >= 0.004) {
          const fresh = (await collect(page)).candidates.filter((c) => !startKeys.has(`${c.kind}:${c.label}`) && !isRisky(`${c.label} ${c.href ?? ''}`) && c.kind !== 'input' && c.kind !== 'link');
          const group = new Set<string>();
          const follow = fresh.filter((c) => !group.has(c.group) && group.add(c.group)).slice(0, 3);
          if (follow.length) seed = { base: now, follow };
        }
        trials.push({ id: String(n), kind: candidate.kind, label: candidate.label, changed: blank ? 0 : changed, print: b, before, after, error, group: candidate.group, target: now.target, sample: now.sample, enter: now.kind === 'input' && !now.inForm });
        })(), candidate.label);
      } catch (problem) {
        failed.push(`${candidate.label}: ${(problem as Error).message.split('\n')[0]}`);
      } finally {
        if (session) blocked.push(...session.blocked);
        await closeHard(trialBrowser);
      }
    }
    for (const [k, follow] of (seed?.follow ?? []).entries()) {
      const chainBrowser = await launchBrowser();
      let session: Awaited<ReturnType<typeof open>> | undefined;
      try {
        await within(TRIAL_MS + 10_000, (async () => {
          session = await open(chainBrowser, url);
          const { page } = session;
          const base = seed!.base;
          const input = page.locator(base.target).first();
          await input.fill(base.sample ?? 'Hello', { timeout: 3000 });
          await input.press('Enter');
          await page.waitForTimeout(700);
          const now = (await collect(page)).candidates.find((c) => c.kind === follow.kind && c.label === follow.label);
          if (!now) throw new Error('not there after typing');
          await page.locator(now.selector).scrollIntoViewIfNeeded({ timeout: 3000 });
          const beforeShot = await page.screenshot();
          const a = await greys(lab, beforeShot);
          const idle = await greys(lab, await page.screenshot());
          await act(page, now);
          const id = `c${k}`;
          await writeFile(join(outDir, `${id}-before.png`), beforeShot);
          const b = await greys(lab, await page.screenshot({ path: join(outDir, `${id}-after.png`) }));
          const changed = a.filter((v, i) => !differs(v, idle[i]!) && differs(v, b[i]!)).length / a.length;
          trials.push({ id, kind: follow.kind, label: follow.label, changed: new Set(b).size < 3 ? 0 : changed, print: b, before: `${id}-before.png`, after: `${id}-after.png`, group: `after-${follow.group}`, target: now.target, prelude: { target: base.target, sample: base.sample ?? 'Hello' } });
        })(), `follow-up "${follow.label}"`);
      } catch (problem) {
        failed.push(`after typing, ${follow.label}: ${(problem as Error).message.split('\n')[0]}`);
      } finally {
        if (session) blocked.push(...(session as Awaited<ReturnType<typeof open>>).blocked);
        await closeHard(chainBrowser);
      }
    }
    return { title, headings, description, scrollable, found: candidates.length, skippedAsRisky, blocked, failed, trials };
  } finally {
    await closeHard(browser);
  }
}
