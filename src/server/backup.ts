import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Db } from './db.ts';

/** Takes a consistent copy of the database into backups/ and keeps the newest `keep`. */
export function backupNow(dataDir: string, keep = 7): string {
  const db = new Db(join(dataDir, 'reporeel.sqlite'));
  try {
    const dir = join(dataDir, 'backups');
    const file = join(dir, `reporeel-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
    db.backup(file);
    const all = readdirSync(dir).filter((f) => f.endsWith('.sqlite')).sort();
    for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(join(dir, old));
    return file;
  } finally { db.close(); }
}

if (process.argv[1]?.endsWith('backup.ts')) console.log(`Backup written to ${backupNow(process.env.DATA_DIR ?? 'data')}`);
