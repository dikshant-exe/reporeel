// A stand-in video engine for tests. It behaves like the real one where it matters for process management:
// it starts a child process (like Chromium), keeps working for a while, and then tries to write reel.mp4.
// args: outDir pidFile mode seconds    mode: polite (exits on SIGTERM) | stubborn (ignores SIGTERM) | fast (writes at once)
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
const [outDir, pidFile, mode = 'polite', seconds = '3'] = process.argv.slice(2);
appendFileSync(pidFile, `engine ${process.pid}\n`);
if (mode === 'stubborn') process.on('SIGTERM', () => {});
else process.on('SIGTERM', () => process.exit(143));
const grandchild = spawn(process.execPath, ['-e', `process.on('SIGTERM',()=>{}); setInterval(()=>{},1000)`], { stdio: 'ignore' });
appendFileSync(pidFile, `browser ${grandchild.pid}\n`);
console.log('@@stage exploring working');
const write = () => {
  mkdirSync(outDir, { recursive: true }); // exactly what a still-running engine would do after its folder was deleted
  writeFileSync(join(outDir, 'reel.mp4'), 'VIDEO');
  writeFileSync(join(outDir, 'story.txt'), 'story');
  grandchild.kill('SIGKILL');
  process.exit(0);
};
if (mode === 'fast') write(); else setTimeout(write, Number(seconds) * 1000);
