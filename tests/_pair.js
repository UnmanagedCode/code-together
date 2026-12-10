import assert from 'node:assert/strict';
import { handle } from '../src/mcpTools.js';
import { composeSubmission, recordResult } from '../src/submit.js';
import { lines } from './_git.js';
import { conductor, worker, SPEC } from './_world.js';

/** Calls an MCP tool as cc would; answers the reply body ({structured} | {text} | {error, code, details?}). */
export const mcp = async (tool, args, caller, format = 'json') => (await handle({ tool, arguments: args, caller, format })).body;

/** Calls an MCP tool in json and answers its `structured` reply, failing on a refusal. */
export async function ok(tool, args, caller) {
  const body = await mcp(tool, args, caller);
  assert.ok(body.structured, `${tool}: ${JSON.stringify(body).slice(0, 400)}`);
  return body.structured;
}

/** Opens the standard session on app/pair (worker w1, conductor c1); answers its id. */
export const openPair = async () => (await ok('open_session', { project: 'app', worktree: 'pair', worker: 'w1', spec: SPEC }, conductor())).session.id;

/** The live Round hunk ids of a session by file: {path: [id, …]}. */
export async function roundHunks(id) {
  const { views } = await ok('get_session', { session: id }, worker());
  return Object.fromEntries(views.round.files.map((f) => [f.path, f.hunkIds]));
}

/** `a.js` (40 lines) with the given 1-based lines replaced; null removes a line. */
export const a40 = (edits = {}) => lines(40).split('\n').slice(0, 40).flatMap((l, i) => (i + 1 in edits ? (edits[i + 1] === null ? [] : [edits[i + 1]]) : [l])).join('\n') + '\n';

/** The worker's round-1 draft on the standard world: a.js changed at lines 10 and 30 (two hunks), b.js at line 5, a new n.txt. */
export function draft(wt) {
  wt.write('a.js', a40({ 10: 'ten', 30: 'thirty' }));
  wt.write('b.js', lines(10, 'b').replace('b5\n', 'five\n'));
  wt.write('n.txt', 'new\n');
}

/**
 * The standard round in review: `draft`, then proposals p1 (a.js@10), p2 (a.js@30), p3 (b.js) and p4 (n.txt), readied.
 * Answers the hunk ids by file. The world's base must have a.js of 40 lines (`world40`).
 */
export async function reviewRound(w, id) {
  draft(w.wt);
  const h = await roundHunks(id);
  await ok('propose', {
    session: id,
    proposals: [
      { title: 'Ten', why: 'line 10', hunks: [h['a.js'][0]] },
      { title: 'Thirty', why: 'line 30', hunks: [h['a.js'][1]] },
      { title: 'Five', why: 'b five', hunks: h['b.js'] },
      { title: 'New file', why: 'n', hunks: h['n.txt'] },
    ],
  }, worker());
  await ok('ready_round', { session: id }, worker());
  return h;
}

/** Makes the standard world's a.js 40 lines long on main, and brings `pair` up to it. */
export function world40(w) {
  w.repo.commit({ 'a.js': a40() }, 'a40');
  w.wt.git('merge', '-q', '--ff-only', 'main');
}

/** Submits the round in review with `choice` (default Continue) and records it delivered; it must not be held. */
export async function deliverRound(id, choice = { mode: 'continue', message: null, finish: false }) {
  const c = await composeSubmission(id, { choice });
  assert.equal(c.submission?.gate, null, JSON.stringify(c).slice(0, 400));
  assert.equal((await recordResult(id, c.submission.id, { ok: true })).submission.status, 'delivered');
}

/** The worker proposes every live Round hunk as one proposal and readies the drafting round. */
export async function readyAgain(id) {
  const h = Object.values(await roundHunks(id)).flat();
  await ok('propose', { session: id, proposals: [{ title: 'All', why: 'everything', hunks: h }] }, worker());
  await ok('ready_round', { session: id }, worker());
}

/**
 * A round in review whose first proposal has three hunks: `draft`, then p1 "Three" (a.js@10, a.js@30, b.js@5) and
 * p2 "New file" (n.txt), readied. Answers the hunk ids by file. The world's base must have a.js of 40 lines (`world40`).
 */
export async function threeHunkRound(w, id) {
  draft(w.wt);
  const h = await roundHunks(id);
  await ok('propose', {
    session: id,
    proposals: [
      { title: 'Three', why: 'three places', hunks: [...h['a.js'], ...h['b.js']] },
      { title: 'New file', why: 'n', hunks: h['n.txt'] },
    ],
  }, worker());
  await ok('ready_round', { session: id }, worker());
  return h;
}
