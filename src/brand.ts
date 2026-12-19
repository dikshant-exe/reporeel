import { copyFile, open, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface Brand { accent?: string; title?: string; cta?: string; /** Path to a PNG or JPEG file on this computer. */ logo?: string }

const MAX_LOGO_BYTES = 1_000_000;

/** Checks the first bytes, not the file name, so a renamed file cannot sneak through. SVG is refused on purpose: it can carry scripts. */
export async function checkLogo(path: string): Promise<'png' | 'jpg'> {
  const info = await stat(path).catch(() => { throw new Error('The logo file could not be found.'); });
  if (!info.isFile()) throw new Error('The logo must be a file.');
  if (info.size > MAX_LOGO_BYTES) throw new Error('The logo is larger than 1 MB. Use a smaller PNG or JPEG.');
  const fh = await open(path, 'r');
  try {
    const b = Buffer.alloc(8);
    await fh.read(b, 0, 8, 0);
    if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  } finally { await fh.close(); }
  throw new Error('The logo must be a PNG or JPEG image. SVG and other formats are not accepted.');
}

/** Copies the logo into the working folder under a fixed name, so its original path never reaches the page. */
export async function stageLogo(path: string, work: string): Promise<string> {
  const kind = await checkLogo(path);
  const to = join(work, `logo.${kind}`);
  await copyFile(path, to);
  return to;
}

export const validAccent = (v: string): boolean => /^#[0-9a-f]{6}$/i.test(v);
