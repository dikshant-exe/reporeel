import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';

/** Limits for a cloned repository. A normal website repository is far below all of them. */
export interface RepoLimits { totalBytes: number; files: number; fileBytes: number; depth: number }
export const REPO_LIMITS: RepoLimits = { totalBytes: 150 * 1024 * 1024, files: 20_000, fileBytes: 40 * 1024 * 1024, depth: 30 };

/**
 * Walks a checked-out repository without following anything (lstat) and refuses it if it holds a symbolic link,
 * any other special file (socket, device, pipe), or is larger than the limits. Run before the repository is served or opened.
 */
export async function assertPlainTree(root: string, limits: RepoLimits = REPO_LIMITS): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > limits.depth) throw new Error('This repository has folders nested too deeply to open safely.');
    for (const name of await readdir(dir)) {
      const full = join(dir, name);
      const info = await lstat(full);
      const shown = full.slice(root.length + 1);
      if (info.isSymbolicLink()) throw new Error(`This repository contains a symbolic link (${shown}). RepoReel refuses repositories with links because they can point at files outside the repository.`);
      if (info.isDirectory()) { await walk(full, depth + 1); continue; }
      if (!info.isFile()) throw new Error(`This repository contains a special file (${shown}) that RepoReel will not open.`);
      files++; bytes += info.size;
      if (info.size > limits.fileBytes) throw new Error(`This repository has a file larger than ${limits.fileBytes / 1024 / 1024} MB (${shown}), so RepoReel will not open it.`);
      if (files > limits.files) throw new Error(`This repository has more than ${limits.files} files, so RepoReel will not open it.`);
      if (bytes > limits.totalBytes) throw new Error(`This repository is larger than ${limits.totalBytes / 1024 / 1024} MB, so RepoReel will not open it.`);
    }
  };
  await walk(root, 0);
  return { files, bytes };
}

/** Size of a folder so far, for stopping a clone that grows past the limit. Never follows links. */
export async function folderBytes(root: string): Promise<number> {
  let total = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) total += (await lstat(full).catch(() => undefined))?.size ?? 0;
    }
  };
  await walk(root);
  return total;
}

/**
 * Turns the path of an HTTP request into a path inside `root`, or undefined if the request must be refused.
 * Rejects: bad or double encoding, null bytes, backslashes, `.` and `..` parts, empty parts, and any symbolic-link part.
 */
export async function resolveInside(root: string, urlPath: string): Promise<string | undefined> {
  if (!urlPath.startsWith('/')) return undefined;
  let decoded: string;
  try { decoded = decodeURIComponent(urlPath); } catch { return undefined; }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes('%')) return undefined; // a '%' left after one decoding means double encoding
  const parts = decoded.split('/').slice(1);
  if (parts.at(-1) === '') parts[parts.length - 1] = 'index.html';
  let canonicalRoot: string;
  try { canonicalRoot = await realpath(root); } catch { return undefined; }
  let at = canonicalRoot;
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return undefined;
    at = join(at, part);
    let info;
    try { info = await lstat(at); } catch { return undefined; }
    if (info.isSymbolicLink()) return undefined;
  }
  if (at !== canonicalRoot && !at.startsWith(canonicalRoot + sep)) return undefined;
  return at;
}

/**
 * Opens a file for reading without ever following a final symbolic link, checks that it is a regular file, and
 * re-checks that its real location is still inside the root once it is open (so a swap after the check is caught).
 */
export async function readInside(root: string, urlPath: string): Promise<Buffer | undefined> {
  const path = await resolveInside(root, urlPath);
  if (!path) return undefined;
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > REPO_LIMITS.fileBytes) return undefined;
    const canonicalRoot = await realpath(root);
    const real = await realpath(`/proc/self/fd/${handle.fd}`).catch(() => path);
    if (!real.startsWith(canonicalRoot + sep)) return undefined;
    return await handle.readFile();
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}
