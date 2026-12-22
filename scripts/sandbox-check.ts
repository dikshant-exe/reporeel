// Proves, from the running processes, that Chromium's sandbox is really active. Exit code 0 = active, 1 = not active, 2 = could not tell.
// Usage: node --import tsx scripts/sandbox-check.ts        (run it as the same user and in the same container the engine runs in)
import { readFileSync, readlinkSync } from 'node:fs';
import { launchBrowser } from '../src/browser.ts';

const status = (pid: number): Record<string, string> => Object.fromEntries(readFileSync(`/proc/${pid}/status`, 'utf8').split('\n').filter(Boolean).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i), l.slice(i + 1).trim()]; }));
const userNs = (pid: number) => { try { return readlinkSync(`/proc/${pid}/ns/user`); } catch { return '?'; } };
const out: string[] = [];
let bad = 0;
const browser = await launchBrowser({ network: 'none' });
try {
  const page = await (await browser.newContext()).newPage();
  await page.setContent('<p>sandbox check</p>');
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = (await cdp.send('SystemInfo.getProcessInfo')) as { processInfo: { type: string; id: number }[] };
  const uid = process.getuid?.() ?? -1;
  out.push(`user id of this check: ${uid}${uid === 0 ? '  (root: the Chromium sandbox cannot run as root)' : ''}`);
  if (uid === 0) bad++;
  const main = processInfo.find((p) => p.type === 'browser');
  if (!main) { console.error('could not find the browser process'); process.exit(2); }
  out.push(`browser process ${main.id}: user namespace ${userNs(main.id)}`);
  for (const p of processInfo.filter((x) => x.type === 'renderer' || x.type === 'GPU')) {
    const s = status(p.id);
    const seccomp = s.Seccomp === '2', noNewPrivs = s.NoNewPrivs === '1', ownNs = userNs(p.id) !== userNs(main.id);
    out.push(`${p.type} process ${p.id}: seccomp-filter=${seccomp ? 'yes' : 'NO'} no-new-privs=${noNewPrivs ? 'yes' : 'NO'} own-user-namespace=${ownNs ? 'yes' : 'NO'}`);
    if (p.type === 'renderer' && !(seccomp && noNewPrivs && ownNs)) bad++;
  }
  if (!processInfo.some((p) => p.type === 'renderer')) { console.error('no renderer process found'); process.exit(2); }
} finally { await browser.close(); }
console.log(out.join('\n'));
console.log(bad === 0 ? 'RESULT: the Chromium sandbox is ACTIVE' : 'RESULT: the Chromium sandbox is NOT active');
process.exit(bad === 0 ? 0 : 1);
