import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

/** Path → content hash, size and mtime of every file, and path → mtime of every directory, under `dir` (symlinks not followed). */
export function treeSig(dir) {
  const out = {};
  const walk = (p) => {
    const s = fs.lstatSync(p);
    const rel = path.relative(dir, p) || '.';
    if (s.isDirectory()) {
      out[`${rel}/`] = s.mtimeMs;
      for (const name of fs.readdirSync(p)) walk(path.join(p, name));
    } else {
      const bytes = s.isSymbolicLink() ? Buffer.from(fs.readlinkSync(p)) : fs.readFileSync(p);
      out[rel] = `${createHash('sha256').update(bytes).digest('hex')} ${s.size} ${s.mtimeMs}`;
    }
  };
  walk(dir);
  return out;
}

