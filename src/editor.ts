import { chromium } from 'playwright';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENE_SECONDS, type Storyboard, type Style } from './storyboard.ts';

const run = promisify(execFile);

export const W = 1080;
export const H = 1920;
/** Where the phone screen sits. Text stays out of the top 250px and bottom 400px that Reels and TikTok cover. */
export const SCREEN = { x: 220, y: 430, w: 640, h: 1384, radius: 72 };
export const HOOK_SECONDS = 2;
export const END_SECONDS = 3;

const FONTS = resolve(fileURLToPath(new URL('../assets/fonts', import.meta.url)));
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const THEMES = {
  cinematic: { bg: (a: string) => `radial-gradient(1200px 900px at 20% 8%,${a}66,transparent 60%),radial-gradient(1000px 900px at 90% 100%,#0ea5e955,transparent 60%),#0b0b16`, text: '#fff', soft: '#ffffffbb', shadow: '0 4px 24px #0009', chip: '#ffffff14', chipLine: '#ffffff33', dot: '#ffffff33' },
  clean: { bg: (a: string) => `linear-gradient(180deg,${a}1f,transparent 45%),#f4f3fb`, text: '#17142e', soft: '#17142e99', shadow: 'none', chip: '#17142e0d', chipLine: '#17142e26', dot: '#17142e26' },
  minimal: { bg: () => '#000', text: '#fff', soft: '#ffffff99', shadow: 'none', chip: 'transparent', chipLine: '#ffffff44', dot: '#ffffff33' },
} as const;

const css = (accent: string, style: Style = 'cinematic') => { const t = THEMES[style]; return `
  @font-face{font-family:Inter;font-weight:500;src:url('file://${FONTS}/Inter-Medium.otf')}
  @font-face{font-family:Inter;font-weight:700;src:url('file://${FONTS}/Inter-Bold.otf')}
  @font-face{font-family:Inter;font-weight:800;src:url('file://${FONTS}/Inter-ExtraBold.otf')}
  *{box-sizing:border-box;margin:0}
  html,body{width:${W}px;height:${H}px;overflow:hidden;font-family:Inter,sans-serif;color:${t.text}}
  .bg{background:${t.bg(accent)}}
  .center{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;height:100%;padding:0 90px}
  .big{overflow-wrap:anywhere;text-wrap:balance;font-weight:800;font-size:132px;line-height:1.02;letter-spacing:-.035em}
  .sub{margin-top:36px;font-weight:500;font-size:46px;line-height:1.3;color:${t.soft}}
  .tag{position:absolute;left:0;right:0;bottom:430px;text-align:center;font-weight:700;font-size:34px;letter-spacing:.14em;text-transform:uppercase;color:${accent}}
  .link{margin-top:56px;font-weight:700;font-size:40px;white-space:nowrap;padding:26px 40px;border-radius:999px;background:${t.chip};border:2px solid ${t.chipLine}}
  .hooktitle{position:absolute;left:60px;right:60px;top:96px;height:300px;display:flex;flex-direction:column;justify-content:center;text-align:center}
  .hooktitle .big{font-size:88px}.hooktitle .sub{margin-top:14px;font-size:36px}
  .cap{position:absolute;left:70px;right:70px;top:228px;height:170px;display:flex;align-items:center;justify-content:center;text-align:center;text-wrap:balance;font-weight:800;font-size:64px;line-height:1.08;letter-spacing:-.025em;text-shadow:${t.shadow}}
  .dots{position:absolute;left:0;right:0;top:1858px;display:flex;justify-content:center;gap:16px}
  .dots i{width:16px;height:16px;border-radius:99px;background:${t.dot}}
  .dots i.on{width:56px;background:${accent}}
`; };

const page = (accent: string, body: string, cls = '', style: Style = 'cinematic') => `<!doctype html><meta charset="utf-8"><style>${css(accent, style)}</style><body class="${cls}">${body}</body>`;

const bezel = (accent: string) => {
  const { x, y, w, h, radius: r } = SCREEN;
  const pad = 14;
  const rect = (px: number, py: number, pw: number, ph: number, pr: number) =>
    `M${px + pr} ${py}h${pw - 2 * pr}a${pr} ${pr} 0 0 1 ${pr} ${pr}v${ph - 2 * pr}a${pr} ${pr} 0 0 1 ${-pr} ${pr}h${-(pw - 2 * pr)}a${pr} ${pr} 0 0 1 ${-pr} ${-pr}v${-(ph - 2 * pr)}a${pr} ${pr} 0 0 1 ${pr} ${-pr}z`;
  return `<svg style="position:absolute;left:0;top:0" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="30" stdDeviation="40" flood-color="#000" flood-opacity=".55"/></filter></defs>
    <path filter="url(#s)" fill="#05050c" fill-rule="evenodd" d="${rect(x - pad, y - pad, w + 2 * pad, h + 2 * pad, r + pad)}${rect(x, y, w, h, r)}"/>
    <path fill="none" stroke="${accent}55" stroke-width="2" d="${rect(x - pad, y - pad, w + 2 * pad, h + 2 * pad, r + pad)}"/>
  </svg>`;
};

/** Draws every still the video needs: backdrop, hook, end card and one overlay per scene. */
export async function renderStills(sb: Storyboard, dir: string, startShot?: string): Promise<{ bg: string; mask: string; hook: string; end: string; overlays: string[] }> {
  const accent = sb.accent ?? '#7c5cff';
  const style: Style = sb.style ?? 'cinematic';
  const browser = await chromium.launch();
  const out = { bg: join(dir, 'bg.png'), mask: join(dir, 'mask.png'), hook: join(dir, 'hook.png'), end: join(dir, 'end.png'), overlays: [] as string[] };
  try {
    const tab = await (await browser.newContext({ viewport: { width: W, height: H } })).newPage();
    const shoot = async (html: string, file: string, transparent = false) => {
      const src = join(dir, 'still.html');
      await writeFile(src, html);
      await tab.goto(`file://${src}`);
      await tab.evaluate(() => document.fonts.ready);
      await tab.screenshot({ path: file, omitBackground: transparent });
    };
    await shoot(page(accent, '', 'bg', style), out.bg);
    // White where the phone screen is, black elsewhere: clips the video to the rounded screen.
    await shoot(`<!doctype html><style>html,body{margin:0;background:#000}div{position:absolute;left:${SCREEN.x}px;top:${SCREEN.y}px;width:${SCREEN.w}px;height:${SCREEN.h}px;border-radius:${SCREEN.radius}px;background:#fff}</style><div></div>`, out.mask);
    const title = `<div class="big">${esc(sb.hook.title)}</div>${sb.hook.subtitle ? `<div class="sub">${esc(sb.hook.subtitle)}</div>` : ''}`;
    if (startShot) {
      // The first card shows the real app under the title, so the viewer sees the product from the first frame.
      const { x, y, w, h, radius } = SCREEN;
      await shoot(page(accent, `${bezel(accent)}<img src="file://${startShot}" style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:${radius}px;object-fit:cover;object-position:top"><div class="hooktitle">${title}</div>`, 'bg', style), out.hook);
    } else {
      await shoot(page(accent, `<div class="center">${title}</div>`, 'bg', style), out.hook);
    }
    await shoot(page(accent, `<div class="center"><div class="big" style="font-size:112px">${esc(sb.end.text)}</div><div class="link">${esc(sb.end.link)}</div></div><div class="tag">made with RepoReel</div>`, 'bg', style), out.end);
    for (const [n, scene] of sb.scenes.entries()) {
      const file = join(dir, `overlay-${n + 1}.png`);
      const dots = sb.scenes.map((_, k) => `<i class="${k === n ? 'on' : ''}"></i>`).join('');
      await shoot(`<!doctype html><meta charset="utf-8"><style>${css(accent, style)} html,body{background:transparent}</style><body>${bezel(accent)}<div class="cap">${esc(scene.caption)}</div><div class="dots">${dots}</div></body>`, file, true);
      out.overlays.push(file);
    }
  } finally {
    await browser.close();
  }
  return out;
}

const encode = ['-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an'];
const ff = (args: string[]) => run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args]);

export async function card(still: string, seconds: number, file: string): Promise<void> {
  await ff(['-loop', '1', '-framerate', '30', '-t', String(seconds), '-i', still, '-vf', `fade=t=in:st=0:d=0.3,fade=t=out:st=${seconds - 0.25}:d=0.25,format=yuv420p`, ...encode, file]);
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

export async function scene(bg: string, overlay: string, mask: string, clip: string, file: string, focus?: Focus): Promise<void> {
  const { x, y, w, h } = SCREEN;
  const zoom = focus
    ? `scale=w='trunc(${w}*${zoomExpr(focus.at)}/2)*2':h='trunc(${h}*${zoomExpr(focus.at)}/2)*2':eval=frame:flags=bilinear,crop=${w}:${h}:x='(iw-${w})*${focus.fx.toFixed(3)}':y='(ih-${h})*${focus.fy.toFixed(3)}'`
    : `scale=${w}:${h}:flags=lanczos`;
  const filter = [
    `[1:v]fps=30,format=yuv420p,${zoom},tpad=stop_mode=clone:stop_duration=${SCENE_SECONDS},trim=duration=${SCENE_SECONDS},setpts=PTS-STARTPTS,format=yuva420p[c]`,
    `[3:v]crop=${w}:${h}:${x}:${y},format=gray[m]`,
    `[c][m]alphamerge[clip]`,
    `[0:v][clip]overlay=${x}:${y}[a]`,
    `[a][2:v]overlay=0:0:format=auto,format=yuv420p[v]`,
  ].join(';');
  await ff([
    '-loop', '1', '-framerate', '30', '-t', String(SCENE_SECONDS), '-i', bg,
    '-f', 'concat', '-safe', '0', '-i', clip,
    '-loop', '1', '-framerate', '30', '-t', String(SCENE_SECONDS), '-i', overlay,
    '-loop', '1', '-framerate', '30', '-t', String(SCENE_SECONDS), '-i', mask,
    '-filter_complex', filter, '-map', '[v]', '-t', String(SCENE_SECONDS), ...encode, file,
  ]);
}

export async function join_(parts: string[], listFile: string, file: string): Promise<void> {
  await writeFile(listFile, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
  await ff(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', file]);
}
