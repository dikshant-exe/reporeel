// End-to-end check of the real website: start the server, ask for a video through the API like a visitor would,
// wait for it, download it through the API and inspect it. Uses the real engine, no stand-ins.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const link = process.argv[2] ?? 'https://todomvc.com/examples/vue/dist/';
const port = 8099;
// With E2E_BASE set, test a server that is already running (for example the Docker container) instead of starting one.
const base = process.env.E2E_BASE ?? `http://127.0.0.1:${port}`;
const server = process.env.E2E_BASE ? { kill() {} } : spawn(process.execPath, ['--import', 'tsx', 'src/server/main.ts'], { env: { ...process.env, PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), 'rr-e2e-')) }, stdio: 'inherit' });
const fail = (m) => { console.error(`E2E FAILED: ${m}`); server.kill(); process.exit(1); };
try {
  for (let i = 0; ; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {} if (i > 60) fail('server did not start'); await new Promise((r) => setTimeout(r, 500)); }
  const home = await fetch(`${base}/`);
  if (!home.ok || !(await home.text()).includes('RepoReel')) fail('home page missing');
  const res = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link, style: 'clean', music: 'upbeat', voice: 'us-female' }) });
  if (res.status !== 202) fail(`POST /api/jobs answered ${res.status}: ${await res.text()}`);
  const { id } = await res.json();
  const stages = [];
  let job;
  for (let i = 0; i < 400; i++) {
    job = await (await fetch(`${base}/api/jobs/${id}`)).json();
    if (stages.at(-1) !== job.stage) { stages.push(job.stage); console.log(`stage: ${job.stage} ${job.detail ?? ''}`); }
    if (job.status === 'done' || job.status === 'failed') break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.log(`status: ${job.status}\n${job.error}\n${(job.story ?? []).join('\n')}`);
  if (job.status !== 'done') fail(`job ended as ${job.status}: ${job.error}`);
  const file = join(mkdtempSync(join(tmpdir(), 'rr-dl-')), 'reel.mp4');
  const video = await fetch(`${base}/api/jobs/${id}/files/reel.mp4`);
  writeFileSync(file, Buffer.from(await video.arrayBuffer()));
  const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,duration', '-of', 'csv=p=0', file]).toString();
  console.log(`downloaded video:\n${probe}`);
  if (!/h264,video,1080,1920,/.test(probe) || !/aac,audio,/.test(probe)) fail('downloaded file is not the expected 1080x1920 h264 + aac video');
  const rest = await Promise.all(['thumbnail.png', 'caption.txt', 'storyboard.json', 'captions.srt', 'captions.vtt', 'narration.wav'].map((f) => fetch(`${base}/api/jobs/${id}/files/${f}`).then((r) => r.status)));
  if (rest.some((s) => s !== 200)) fail(`extra files not downloadable: ${rest}`);
  console.log('E2E OK: link in, progress reported, video downloaded and inspected');
} finally {
  server.kill();
}
process.exit(0);
