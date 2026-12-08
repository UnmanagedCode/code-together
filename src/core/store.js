// Copied from code-review src/store.js; adapted: id s-<10 hex>; dir <root>/sessions/; MisfiledSession; refusal SESSION_UNKNOWN; data dir created 0o700; no remove (sessions are never deleted)
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { storeRoot } from './paths.js';
import { withLock } from './mutex.js';
import { refuse, isRefusal } from './refusals.js';
import { errorLine, oneLine } from './text.js';

/** Emits 'change' with {id, rev} after a write. */
export const changes = new EventEmitter();
changes.setMaxListeners(0); // one listener per open SSE client, removed on disconnect

const ID_RE = /^s-[0-9a-f]{10}$/;
const dirOf = () => path.join(storeRoot(), 'sessions');
const fileOf = (id) => path.join(dirOf(), `${id}.json`);

export const newId = () => `s-${randomBytes(5).toString('hex')}`;

/**
 * A session file whose content names another session (a copy restored under a new name, a symlink into another store).
 * It is never read as either session, so nothing is ever written from it: `write` persists under the content's id.
 */
export class MisfiledSession extends Error {
  constructor(id, inner) {
    super(`${id}.json holds session ${typeof inner === 'string' ? inner : 'with no id'}`);
    this.name = 'MisfiledSession';
  }
}

/** The session, or null when absent or when `id` is not store-shaped. Throws on unparsable JSON and on `MisfiledSession`. */
export function read(id) {
  if (!ID_RE.test(id)) return null;
  let session;
  try {
    session = JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  if (session?.id !== id) throw new MisfiledSession(id, session?.id);
  return session;
}

/** Logs a session file left aside, on one line (`errorLine`); `id` is cleaned too, so no caller can forge log lines. */
export function logSkipped(id, what, e) {
  console.error(`code-together: session ${oneLine(id)} ${oneLine(what)}: ${errorLine(e)}`);
}

/** Atomically writes `session` (tmp file + rename), bumping `rev`. The data dir is created owner-only on first write. */
export function write(session) {
  session.rev = (session.rev ?? 0) + 1;
  fs.mkdirSync(dirOf(), { recursive: true, mode: 0o700 });
  const tmp = path.join(dirOf(), `.${session.id}.${randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(session, null, 2));
  fs.renameSync(tmp, fileOf(session.id));
  changes.emit('change', { id: session.id, rev: session.rev });
}

/** Ids of the stored sessions, from file names only (no file is parsed). */
export function ids() {
  let names;
  try { names = fs.readdirSync(dirOf()); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter((id) => ID_RE.test(id));
}

/** Every readable session; a file that cannot be read as its session is logged and skipped, so one bad file hides only itself. */
export const list = () => ids().flatMap((id) => {
  try {
    const session = read(id);
    return session ? [session] : [];
  } catch (e) {
    logSkipped(id, 'skipped', e);
    return [];
  }
});

/**
 * Runs `fn(session)` under the session's lock and persists the session if `fn` changed it.
 * A refusal returned by `fn` aborts without writing; `fn`'s return value is passed through.
 */
export function mutate(id, fn) {
  return withLock(id, async () => {
    const session = read(id);
    if (!session) return refuse('SESSION_UNKNOWN', `unknown session: ${id}`);
    const before = JSON.stringify(session);
    const res = await fn(session);
    if (isRefusal(res)) return res;
    if (JSON.stringify(session) !== before) write(session);
    return res;
  });
}
