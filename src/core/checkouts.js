// Copied from code-review src/checkouts.js; adapted: drops the lookupScope cache; adds sessionRow
import * as cc from './cc.js';
import { Refusal } from './refusals.js';

const CONDUCTOR_PROJECT = '.conduct';
const DEAD = new Set(['exited', 'crashed']);

export const isConductorProject = (project) => project === CONDUCTOR_PROJECT;

/** A cc session row as code-together reads it, `live` by code-review's rule (not exited or crashed). */
const rowOf = (i) => ({ sessionId: i.sessionId, project: i.project, worktree: i.worktree?.worktreeName ?? null, status: i.status, live: !DEAD.has(i.status) });

/**
 * Finds a project's checkout from cc's data alone, running nothing: the main one (`worktree` null) or a named worktree.
 * `place` addresses it on its system (a worktree is on its project's); `mainPlace` is the project's main checkout.
 */
export async function lookupCheckout({ project, worktree }) {
  const row = await cc.location(project);
  if (!row) throw new Refusal('PROJECT_UNKNOWN', `unknown project: ${project}`);
  const placeAt = (path) => ({ system: row.system, remoteId: row.remoteId ?? null, path });
  const mainPlace = placeAt(row.path);
  if (worktree == null) return { project, worktree: null, path: row.path, place: mainPlace, branch: null, mainPath: row.path, mainPlace };
  const wt = (await cc.worktrees(project)).find((w) => w.worktreeName === worktree);
  if (!wt) throw new Refusal('CHECKOUT_UNKNOWN', `unknown worktree ${worktree} of ${project}`);
  return {
    project, worktree, path: wt.worktreePath, place: placeAt(wt.worktreePath), branch: wt.branch, baseBranch: wt.baseBranch,
    baseSha: wt.baseSha, baseWorktree: wt.baseWorktree, mainPath: row.path, mainPlace,
  };
}

/** The `/api/instances` row of a session {sessionId, project, worktree, status, live}, or null when cc does not know it. */
export async function sessionRow(sessionId) {
  const i = (await cc.instances()).find((x) => x.sessionId === sessionId);
  return i ? rowOf(i) : null;
}
