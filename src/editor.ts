import { execFile } from 'node:child_process';
import { launchBrowser } from './browser.ts';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENE_SECONDS, type Storyboard, type Style } from './storyboard.ts';
import { LAYOUTS, type Layout } from './layouts.ts';

const run = promisify(execFile);

/** The default (vertical) frame. Other shapes come from layouts.ts. */
export const W = LAYOUTS.portrait.W;
export const H = LAYOUTS.portrait.H;
/** Where the phone screen sits. Text stays out of the top 250px and bottom 400px that Reels and TikTok cover. */
export const SCREEN = LAYOUTS.portrait.screen;
export const HOOK_SECONDS = 2;
export const END_SECONDS = 3;

const FONTS = resolve(fileURLToPath(new URL('../assets/fonts', import.meta.url)));
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const THEMES = {
  cinematic: { bg: (a: string) => `radial-gradient(1200px 900px at 20% 8%,${a}66,transparent 60%),radial-gradient(1000px 900px at 90% 100%,#0ea5e955,transparent 60%),#0b0b16`, text: '#fff', soft: '#ffffffbb', shadow: '0 4px 24px #0009', chip: '#ffffff14', chipLine: '#ffffff33', dot: '#ffffff33' },
  clean: { bg: (a: string) => `linear-gradient(180deg,${a}1f,transparent 45%),#f4f3fb`, text: '#17142e', soft: '#17142e99', shadow: 'none', chip: '#17142e0d', chipLine: '#17142e26', dot: '#17142e26' },
  minimal: { bg: () => '#000', text: '#fff', soft: '#ffffff99', shadow: 'none', chip: 'transparent', chipLine: '#ffffff44', dot: '#ffffff33' },
} as const;

/** The flat colour each look fades through between scenes. */
export const FADE: Record<Style, string> = { cinematic: '0x0b0b16', clean: '0xf4f3fb', minimal: '0x000000' };
const fadeTail = (colour: string) => `,fade=t=in:st=0:d=0.2:c=${colour},fade=t=out:st=${SCENE_SECONDS - 0.2}:d=0.2:c=${colour}`;

const css = (accent: string, style: Style = 'cinematic', L: Layout = LAYOUTS.portrait) => { const t = THEMES[style]; return `
  @font-face{font-family:Inter;font-weight:500;src:url('file://${FONTS}/Inter-Medium.otf')}
  @font-face{font-family:Inter;font-weight:700;src:url('file://${FONTS}/Inter-Bold.otf')}
  @font-face{font-family:Inter;font-weight:800;src:url('file://${FONTS}/Inter-ExtraBold.otf')}
  *{box-sizing:border-box;margin:0}
  html,body{width:${L.W}px;height:${L.H}px;overflow:hidden;font-family:Inter,sans-serif;color:${t.text}}
  .bg{background:${t.bg(accent)}}
  .center{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;height:100%;padding:0 90px}
  .big{overflow-wrap:anywhere;text-wrap:balance;font-weight:800;font-size:132px;line-height:1.02;letter-spacing:-.035em}
  .sub{margin-top:36px;font-weight:500;font-size:46px;line-height:1.3;color:${t.soft}}
  .tag{position:absolute;left:0;right:0;bottom:430px;text-align:center;font-weight:700;font-size:34px;letter-spacing:.14em;text-transform:uppercase;color:${accent}}
  .link{margin-top:56px;font-weight:700;font-size:40px;white-space:nowrap;padding:26px 40px;border-radius:999px;background:${t.chip};border:2px solid ${t.chipLine}}
  .hooktitle{position:absolute;display:flex;flex-direction:column;justify-content:center}
  .cap{position:absolute;display:flex;align-items:center;text-wrap:balance;font-weight:800;line-height:1.08;letter-spacing:-.025em;text-shadow:${t.shadow}}
  .dots{position:absolute;display:flex;gap:16px}
  .dots i{width:16px;height:16px;border-radius:99px;background:${t.dot}}
  .dots i.on{width:56px;background:${accent}}
  .logo,.endlogo{object-fit:contain}
  ${L.css}
`; };

const page = (accent: string, body: string, cls = '', style: Style = 'cinematic', L: Layout = LAYOUTS.portrait) => `<!doctype html><meta charset="utf-8"><style>${css(accent, style, L)}</style><body class="${cls}">${body}</body>`;

const bezel = (accent: string, L: Layout) => {
  const { x, y, w, h, radius: r } = L.screen;
  const pad = L.format === 'portrait' ? 14 : 10;
  const rect = (px: number, py: number, pw: number, ph: number, pr: number) =>
    `M${px + pr} ${py}h${pw - 2 * pr}a${pr} ${pr} 0 0 1 ${pr} ${pr}v${ph - 2 * pr}a${pr} ${pr} 0 0 1 ${-pr} ${pr}h${-(pw - 2 * pr)}a${pr} ${pr} 0 0 1 ${-pr} ${-pr}v${-(ph - 2 * pr)}a${pr} ${pr} 0 0 1 ${pr} ${-pr}z`;
  return `<svg style="position:absolute;left:0;top:0" width="${L.W}" height="${L.H}" viewBox="0 0 ${L.W} ${L.H}">
    <defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="30" stdDeviation="40" flood-color="#000" flood-opacity=".55"/></filter></defs>
    <path filter="url(#s)" fill="#05050c" fill-rule="evenodd" d="${rect(x - pad, y - pad, w + 2 * pad, h + 2 * pad, r + pad)}${rect(x, y, w, h, r)}"/>
    <path fill="none" stroke="${accent}55" stroke-width="2" d="${rect(x - pad, y - pad, w + 2 * pad, h + 2 * pad, r + pad)}"/>
  </svg>`;
};

/** Draws every still the video needs: backdrop, hook, end card and one overlay per scene. */
export interface StillOptions { startShot?: string; layout?: Layout; logo?: string }

export async function renderStills(sb: Storyboard, dir: string, opts: StillOptions = {}): Promise<{ bg: string; mask: string; hook: string; end: string; overlays: string[]; captions: string[] }> {
  const L = opts.layout ?? LAYOUTS.portrait;
  const startShot = opts.startShot;
  const logo = opts.logo ? `<img class="logo" src="file://${opts.logo}">` : '';
  const endLogo = opts.logo ? `<img class="endlogo" src="file://${opts.logo}">` : '';
  const accent = sb.accent ?? '#7c5cff';
  const style: Style = sb.style ?? 'cinematic';
  const browser = await launchBrowser({ network: 'none' });
  const out = { bg: join(dir, 'bg.png'), mask: join(dir, 'mask.png'), hook: join(dir, 'hook.png'), end: join(dir, 'end.png'), overlays: [] as string[], captions: [] as string[] };
  try {
    const tab = await (await browser.newContext({ viewport: { width: L.W, height: L.H } })).newPage();
    const shoot = async (html: string, file: string, transparent = false) => {
      const src = join(dir, 'still.html');
      await writeFile(src, html);
      await tab.goto(`file://${src}`);
      await tab.evaluate(() => document.fonts.ready);
      await tab.screenshot({ path: file, omitBackground: transparent });
    };
    await shoot(page(accent, '', 'bg', style, L), out.bg);
    // White where the phone screen is, black elsewhere: clips the video to the rounded screen.
    await shoot(`<!doctype html><style>html,body{margin:0;background:#000}div{position:absolute;left:${L.screen.x}px;top:${L.screen.y}px;width:${L.screen.w}px;height:${L.screen.h}px;border-radius:${L.screen.radius}px;background:#fff}</style><div></div>`, out.mask);
    const title = `<div class="big">${esc(sb.hook.title)}</div>${sb.hook.subtitle ? `<div class="sub">${esc(sb.hook.subtitle)}</div>` : ''}`;
    if (startShot) {
      // The first card shows the real app under the title, so the viewer sees the product from the first frame.
      const { x, y, w, h, radius } = L.screen;
      await shoot(page(accent, `${bezel(accent, L)}<img src="file://${startShot}" style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:${radius}px;object-fit:cover;object-position:top">${logo}<div class="hooktitle">${title}</div>`, 'bg', style, L), out.hook);
    } else {
      await shoot(page(accent, `${logo}<div class="center">${title}</div>`, 'bg', style, L), out.hook);
    }
    await shoot(page(accent, `<div class="center">${endLogo}<div class="big" style="font-size:112px">${esc(sb.end.text)}</div><div class="link">${esc(sb.end.link)}</div></div><div class="tag">made with RepoReel</div>`, 'bg', style, L), out.end);
    for (const [n, scene] of sb.scenes.entries()) {
      const file = join(dir, `overlay-${n + 1}.png`);
      const dots = sb.scenes.map((_, k) => `<i class="${k === n ? 'on' : ''}"></i>`).join('');
      await shoot(`<!doctype html><meta charset="utf-8"><style>${css(accent, style, L)} html,body{background:transparent}</style><body>${bezel(accent, L)}<div class="dots">${dots}</div></body>`, file, true);
      out.overlays.push(file);
      // The caption is its own picture so it can slide and fade in.
      const capFile = join(dir, `caption-${n + 1}.png`);
      await shoot(`<!doctype html><meta charset="utf-8"><style>${css(accent, style, L)} html,body{background:transparent}</style><body><div class="cap">${esc(scene.caption)}</div></body>`, capFile, true);
      out.captions.push(capFile);
    }
  } finally {
    await browser.close();
  }
  return out;
}

const encode = ['-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an'];
const ff = (args: string[]) => run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args]);

export async function card(still: string, seconds: number, file: string, fade: string = FADE.cinematic): Promise<void> {
  await ff(['-loop', '1', '-framerate', '30', '-t', String(seconds), '-i', still, '-vf', `fade=t=in:st=0:d=0.3:c=${fade},fade=t=out:st=${seconds - 0.25}:d=0.25:c=${fade},format=yuv420p`, ...encode, file]);
}

export interface Focus {
  /** Seconds from the start of the scene when the finger lands. */
  at: number;
  /** Where it lands, as a share of the phone screen (0 to 1). */
  fx: number;
  fy: number;
}

const ZOOM = 0.34; // zoom in to 1.34x

/** An eased zoom in before the tap and back out near the end of the scene, around the tapped spot. */
export function zoomExpr(at: number): string {
  const start = Math.max(0, at - 0.9);
  const out = SCENE_SECONDS - 0.7;
  const ease = (p: string) => `(${p}*${p}*(3-2*${p}))`;
  const pin = `clip((t-${start.toFixed(2)})/0.8,0,1)`;
  const pout = `clip((t-${out.toFixed(2)})/0.6,0,1)`;
  return `(1+${ZOOM}*(${ease(pin)}-${ease(pout)}))`;
}

export async function scene(bg: string, overlay: string, mask: string, clip: string, file: string, focus?: Focus, caption?: string, L: Layout = LAYOUTS.portrait, fade: string = FADE.cinematic): Promise<void> {
  const { x, y, w, h } = L.screen;
  const zoom = focus
    ? `scale=w='trunc(${w}*${zoomExpr(focus.at)}/2)*2':h='trunc(${h}*${zoomExpr(focus.at)}/2)*2':eval=frame:flags=bilinear,crop=${w}:${h}:x='(iw-${w})*${focus.fx.toFixed(3)}':y='(ih-${h})*${focus.fy.toFixed(3)}'`
    : `scale=${w}:${h}:flags=lanczos`;
  const filter = [
    `[1:v]fps=30,format=yuv420p,${zoom},tpad=stop_mode=clone:stop_duration=${SCENE_SECONDS},trim=duration=${SCENE_SECONDS},setpts=PTS-STARTPTS,format=yuva420p[c]`,
    `[3:v]crop=${w}:${h}:${x}:${y},format=gray[m]`,
    `[c][m]alphamerge[clip]`,
    `[0:v][clip]overlay=${x}:${y}[a]`,
    caption ? `[a][2:v]overlay=0:0:format=auto[b]` : `[a][2:v]overlay=0:0:format=auto${fadeTail(fade)},format=yuv420p[v]`,
    ...(caption ? [`[4:v]format=rgba,fade=t=in:st=0.15:d=0.3:alpha=1,fade=t=out:st=${SCENE_SECONDS - 0.4}:d=0.3:alpha=1[cap]`, `[b][cap]overlay=x=0:y='28*pow(clip(1-(t-0.15)/0.3,0,1),2)':format=auto${fadeTail(fade)},format=yuv420p[v]`] : []),
  ].join(';');
  await ff([
    '-loop', '1', '-framerate', '30', '-t', String(SCENE_SECONDS), '-i', bg,
    '-f', 'concat', '-safe', '0', '-i', clip,
    '-loop', '1', '-framerate', '30', '-t', String(SCENE_SECONDS), '-i', overlay,
    '-loop', '1', '-framerate', '30', '-t', String(SCENE_SECONDS), '-i', mask,
    ...(caption ? ['-loop', '1', '-framerate', '30', '-t', String(SCENE_SECONDS), '-i', caption] : []),
    '-filter_complex', filter, '-map', '[v]', '-t', String(SCENE_SECONDS), ...encode, file,
  ]);
}

export async function join_(parts: string[], listFile: string, file: string): Promise<void> {
  await writeFile(listFile, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
  await ff(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', file]);
}
