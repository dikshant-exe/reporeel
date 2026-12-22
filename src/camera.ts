import type { Browser, BrowserContext, ElementHandle, Page } from 'playwright';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { guard, isRisky } from './safety.ts';
import { SCENE_SECONDS, TIMING, type Scene, type Step, type Storyboard } from './storyboard.ts';

export const PHONE = { width: 390, height: 844 };

const ripple = (accent: string) => `window.__tap = (x, y) => {
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;left:' + (x - 36) + 'px;top:' + (y - 36) + 'px;width:72px;height:72px;border-radius:50%;'
    + 'background:${accent}55;border:4px solid ${accent};box-shadow:0 0 0 3px #fff,0 6px 20px rgba(0,0,0,.35);'
    + 'pointer-events:none;z-index:2147483647;transform:scale(.35);opacity:1;'
    + 'transition:transform .6s cubic-bezier(.2,.8,.2,1),opacity .6s ease-out';
  document.documentElement.appendChild(d);
  requestAnimationFrame(() => requestAnimationFrame(() => { d.style.transform = 'scale(1.3)'; d.style.opacity = '0'; }));
  setTimeout(() => d.remove(), 900);
};`;

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One browser tab that plays all three scenes in a row, so each scene starts where the last one ended. */
export interface Session {
  url: string;
  context: BrowserContext;
  page: Page;
  origin: string;
  blocked: string[];
}

export async function openSession(browser: Browser, sb: Storyboard): Promise<Session> {
  const origin = new URL(sb.url).origin;
  const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block', acceptDownloads: false });
  const blocked = await guard(context, origin);
  await context.addInitScript('globalThis.__name = (f) => f;'); // tsx wraps named functions in __name(), which pages lack
  await context.addInitScript(ripple(sb.accent ?? '#7c5cff'));
  const page = await context.newPage();
  page.on('dialog', (d) => void d.dismiss().catch(() => {}));
  context.on('page', (p) => { if (p !== page) void p.close().catch(() => {}); });
  try {
    const response = await page.goto(sb.url, { waitUntil: 'load', timeout: 30_000 });
    if (response && !response.ok()) throw new Error(`The site answered ${response.status()} for ${sb.url}.`);
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    await pause(500);
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
  return { url: sb.url, context, page, origin, blocked };
}

function stayOnSite(s: Session, n: number): void {
  let here = '';
  try { here = new URL(s.page.url()).origin; } catch { /* not a normal address */ }
  if (here !== s.origin) throw new Error(`Scene ${n}: the page left ${s.origin} (it is now at ${s.page.url()}). RepoReel stays on one site.`);
}

/** What the browser says about an element, gathered from every place a label can hide. */
async function inspect(el: ElementHandle) {
  return el.evaluate((node) => {
    const clean = (x: unknown) => String(x ?? '').replace(/\s+/g, ' ').trim();
    const e = node as HTMLInputElement;
    const wrap = e.closest('a,button,[role=button],label,summary');
    const named = (e.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => document.getElementById(id)?.innerText);
    const label = [e.getAttribute('aria-label'), e.innerText, e.value, e.getAttribute('title'), e.getAttribute('alt'), ...named,
      (wrap as HTMLElement | null)?.innerText, wrap?.getAttribute('aria-label'), e.closest('a')?.getAttribute('href')]
      .map(clean).filter(Boolean).join(' | ').slice(0, 300);
    const submits = !!(e.form ?? e.closest('form')) && e.matches('button:not([type]), button[type=submit], input[type=submit], input[type=image]');
    const editable = e.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea');
    const hint = [e.type, e.autocomplete, e.name, e.id, e.getAttribute('placeholder'), e.getAttribute('aria-label')].join(' ');
    const sensitive = /password|file|hidden|cc-|one-time|\b(pass|passwd|card|cvv|cvc|ssn|secret|token|otp)\b/i.test(hint);
    const inForm = !!(e.form ?? e.closest('form'));
    return { label, submits, editable, sensitive, inForm };
  });
}

/** Run before every tap and again just before it lands, because a page can change an element in between. */
async function allowed(el: ElementHandle, selector: string, n: number, typing: boolean, enter = false): Promise<void> {
  const info = await inspect(el);
  if (info.submits) throw new Error(`Scene ${n}: "${selector}" would submit a form. RepoReel never submits forms.`);
  if (isRisky(info.label)) throw new Error(`Scene ${n}: "${info.label}" looks like it deletes, buys, sends or signs in. RepoReel never does that.`);
  if (enter && info.inForm) throw new Error(`Scene ${n}: "${selector}" is inside a form, and Enter would submit it. RepoReel never submits forms.`);
  if (typing && !info.editable) throw new Error(`Scene ${n}: "${selector}" is not a text box.`);
  if (typing && info.sensitive) throw new Error(`Scene ${n}: "${selector}" looks like a password, card or secret field. RepoReel never types into those.`);
}

export interface Mark { time: number; fx: number; fy: number }

async function run(s: Session, step: Step, n: number, taps: Mark[]): Promise<void> {
  const { page } = s;
  switch (step.do) {
    case 'wait':
      return pause(step.ms);
    case 'tap':
    case 'type': {
      const typing = step.do === 'type';
      const loc = page.locator(step.target).first();
      try {
        await loc.waitFor({ state: 'visible', timeout: 5000 });
      } catch {
        throw new Error(`Scene ${n}: nothing visible matches "${step.target}".`);
      }
      await loc.scrollIntoViewIfNeeded({ timeout: 3000 });
      const el = (await loc.elementHandle())!;
      await allowed(el, step.target, n, typing);
      await pause(TIMING.lead);
      await allowed(el, step.target, n, typing);
      const box = (await el.boundingBox())!;
      await page.evaluate(([x, y]) => (window as unknown as { __tap(x: number, y: number): void }).__tap(x!, y!), [box.x + box.width / 2, box.y + box.height / 2]);
      await pause(120);
      await allowed(el, step.target, n, typing);
      taps.push({ time: Date.now(), fx: Math.min(1, Math.max(0, (box.x + box.width / 2) / PHONE.width)), fy: Math.min(1, Math.max(0, (box.y + box.height / 2) / PHONE.height)) });
      await el.tap({ timeout: 3000 });
      if (step.do === 'type') {
        await page.keyboard.type(step.text, { delay: TIMING.perChar }); // goes to the box that was just tapped
        if (step.enter) {
          await allowed(el, step.target, n, true, true);
          await page.keyboard.press('Enter');
        }
      }
      await pause(TIMING.after);
      return stayOnSite(s, n);
    }
    case 'scroll':
      await pause(TIMING.lead);
      await page.evaluate((by) => new Promise<void>((done) => {
        const from = scrollY;
        const start = performance.now();
        const frame = (now: number) => {
          const t = Math.min((now - start) / 900, 1);
          scrollTo(0, from + by * (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2));
          t < 1 ? requestAnimationFrame(frame) : done();
        };
        requestAnimationFrame(frame);
      }), step.by);
      await pause(300);
      return stayOnSite(s, n);
  }
}

/**
 * Plays one scene and returns an ffmpeg concat list of the pictures taken.
 * Chromium's own screencast only delivers 1x frames, so pictures are taken back to back at 2x
 * (about 25 a second) and each one is stamped with the moment it was requested.
 */
export async function recordScene(s: Session, scene: Scene, n: number, dir: string): Promise<{ list: string; taps: number[]; focus?: { at: number; fx: number; fy: number } }> {
  if (scene.fresh && n > 1) {
    // Off camera: start this scene from the home screen again.
    await s.page.goto(s.url, { waitUntil: 'load', timeout: 30_000 });
    await s.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    await pause(400);
  }
  const tapTimes: Mark[] = [];
  const frames: { file: string; t: number }[] = [];
  const writes: Promise<void>[] = [];
  const cdp = await s.context.newCDPSession(s.page);
  let filming = true;
  const filmer = (async () => {
    while (filming) {
      const t = Date.now() / 1000;
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92, optimizeForSpeed: true, clip: { x: 0, y: 0, width: PHONE.width, height: PHONE.height, scale: 2 } });
      const file = join(dir, `s${n}-${String(frames.length).padStart(5, '0')}.jpg`);
      frames.push({ file, t });
      writes.push(writeFile(file, Buffer.from(shot.data, 'base64')));
    }
  })().catch(() => {}); // if the page closes mid-picture, the real error is reported elsewhere
  const began = Date.now();
  try {
    for (const step of scene.steps) await run(s, step, n, tapTimes);
    const used = (Date.now() - began) / 1000;
    if (used > SCENE_SECONDS) throw new Error(`Scene ${n} took ${used.toFixed(1)}s to play; a scene is ${SCENE_SECONDS}s. Shorten it.`);
    await pause(Math.max(0, SCENE_SECONDS + 0.3 - used) * 1000);
  } finally {
    filming = false;
    await filmer;
    await cdp.detach().catch(() => {});
  }
  await Promise.all(writes);
  if (frames.length === 0) throw new Error(`Scene ${n}: the browser produced no frames.`);
  // A page that sits still sends one picture; it counts from the moment recording started.
  const start = Math.min(frames[0]!.t, began / 1000);
  const end = start + SCENE_SECONDS + 0.2;
  const lines = frames.flatMap((f, i) => {
    const from = i === 0 ? start : f.t;
    const to = Math.min(frames[i + 1]?.t ?? end, end);
    return to > from ? [`file '${f.file.replace(/'/g, "'\\''")}'`, `duration ${(to - from).toFixed(4)}`] : [];
  });
  const list = join(dir, `scene-${n}.txt`);
  await writeFile(list, [...lines, `file '${frames[frames.length - 1]!.file.replace(/'/g, "'\\''")}'`].join('\n'));
  const first = tapTimes[0];
  return {
    list,
    taps: tapTimes.map((m) => Math.max(0, (m.time - began) / 1000)),
    focus: first ? { at: Math.max(0, (first.time - began) / 1000), fx: first.fx, fy: first.fy } : undefined,
  };
}
