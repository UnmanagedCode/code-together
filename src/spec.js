import * as store from './core/store.js';
import { attempt, refuse, Refusal } from './core/refusals.js';
import { splitLines } from './core/git.js';
import { bump, needNotClosed } from './actors.js';
import { lineDiff } from './lineDiff.js';
import { followSpec } from './core/follow.js';

/** The longest spec text a version may hold, in characters. */
export const MAX_SPEC_CHARS = 50_000;
/** The longest note a spec version may carry, in characters. */
export const MAX_SPEC_NOTE_CHARS = 500;

/** `text` as a spec version's text: a non-blank string of at most MAX_SPEC_CHARS, else INVALID_ARGUMENT or BODY_TOO_LARGE. */
export function checkSpec(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Refusal('INVALID_ARGUMENT', 'spec must be a non-blank string');
  if (text.length > MAX_SPEC_CHARS) throw new Refusal('BODY_TOO_LARGE', `spec is ${text.length} characters; the limit is ${MAX_SPEC_CHARS}`);
  return text;
}

/** The current spec version of a session. */
export const currentSpec = (session) => session.spec[session.spec.length - 1];

/** Version `v` of the spec as the API shows it, with `diff`: the rows from the version before it (null for v1). */
export function specView(session, v) {
  const spec = session.spec[v - 1];
  const prev = session.spec[v - 2];
  return {
    version: spec.v, text: spec.text, by: spec.by, at: spec.at, note: spec.note,
    diff: prev ? lineDiff(splitLines(prev.text), splitLines(spec.text)) : null,
  };
}

/** The spec change of round `n`, `{from, to}` over its versions after v1 that `keep` accepts; null when there are none. */
export function specChange(session, n, keep = () => true) {
  const changed = session.spec.filter((v) => v.round === n && v.v > 1 && keep(v));
  return changed.length ? { from: changed[0].v - 1, to: changed.at(-1).v } : null;
}

/** A `specChange` with `diff`: the rows from version `from` to version `to`; null when `change` is null. */
export function changeView(session, change) {
  if (!change) return null;
  const { from, to } = change;
  return { from, to, diff: lineDiff(splitLines(session.spec[from - 1].text), splitLines(session.spec[to - 1].text)) };
}

/** One version of a session's spec (`specView`), or INVALID_ARGUMENT for a version it does not have. */
export const getSpecVersion = (id, v) => attempt(() => {
  const session = store.read(id);
  if (!session) return refuse('SESSION_UNKNOWN', `unknown session: ${id}`);
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > session.spec.length) throw new Refusal('INVALID_ARGUMENT', `version must be an integer in 1..${session.spec.length}`);
  return { ok: true, spec: specView(session, n) };
});

/**
 * Writes a new spec version by `author(session)` (who may write it, else that call's refusal). Optimistic: `base` must
 * be the current version (else SPEC_CONFLICT, `version` the current one); a text identical to it writes nothing
 * (`unchanged`). The version records the round it was written in and an optional one-line `note`; the spec's threads
 * follow their lines to it (`followSpec`).
 */
export const updateSpec = (id, { text, base, note }, author) => attempt(() => store.mutate(id, (session) => {
  const by = author(session);
  needNotClosed(session);
  checkSpec(text);
  if (!Number.isInteger(base)) throw new Refusal('INVALID_ARGUMENT', 'base must be the integer version the edit started from');
  if (note !== undefined && note !== null && typeof note !== 'string') throw new Refusal('INVALID_ARGUMENT', 'note must be a string');
  if (note && note.length > MAX_SPEC_NOTE_CHARS) throw new Refusal('BODY_TOO_LARGE', `note is ${note.length} characters; the limit is ${MAX_SPEC_NOTE_CHARS}`);
  const cur = currentSpec(session);
  if (base !== cur.v) return { ...refuse('SPEC_CONFLICT', `the spec is at v${cur.v}, not v${base}: reload it and edit again`), version: cur.v };
  if (text === cur.text) return { ok: true, spec: { version: cur.v, at: cur.at, unchanged: true } };
  const at = new Date().toISOString();
  session.spec.push({ v: cur.v + 1, text, by, at, round: session.rounds[session.rounds.length - 1].n, note: note?.trim() || null });
  bump(session, by);
  followSpec(session, splitLines(text), cur.v + 1);
  return { ok: true, spec: { version: cur.v + 1, at, unchanged: false } };
}));
