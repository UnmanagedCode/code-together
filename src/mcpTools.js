import { createHandle } from './core/mcp.js';
import { openSession, closeSession } from './sessions.js';
import { getSession, getRound } from './detail.js';
import { needAgent, needConductor } from './actors.js';
import { updateSpec } from './spec.js';
import { propose } from './proposals.js';
import { readyRound } from './rounds.js';
import { reopenRound } from './reopen.js';
import { reply } from './threads.js';
import { releaseRound } from './release.js';
import { markCommitted, markStaged } from './outcomes.js';
import { renderSessionAck, renderSession, renderSpecAck, renderPropose, renderReady, renderReopen, renderRound, renderReply, renderStaged, renderCommitted, renderRelease } from './render.js';

// Every handler returns a service result or a refusal; `views` turns a success into json (validated against the tool's
// `outputSchema` in conductor.plugin.json) or text. Neither view carries `ok`; json drops the UI-only file `sig`.
const handlers = {
  open_session: (a, caller) => openSession(a, caller),
  get_session: (a) => getSession(a.session),
  update_spec: (a, caller) => updateSpec(a.session, { text: a.spec, base: a.base, note: a.note }, () => needConductor(caller)),
  propose: (a, caller) => propose(a.session, a.proposals, caller),
  ready_round: (a, caller) => readyRound(a.session, caller),
  reopen_round: (a, caller) => reopenRound(a.session, a.reason, caller),
  get_round: (a) => getRound(a.session, { round: a.round }),
  reply: (a, caller) => reply(a.session, a.thread, { body: a.body }, (s) => needAgent(s, caller)),
  mark_staged: (a, caller) => markStaged(a.session, a.proposals, caller),
  mark_committed: (a, caller) => markCommitted(a.session, a.sha, caller),
  release_round: (a, caller) => releaseRound(a.session, caller),
  close_session: (a, caller) => closeSession(a.session, { outcome: a.outcome }, caller),
};

const noSig = ({ sig, ...rest }) => rest;
const noSigs = (v) => ({ ...v, files: v.files.map(noSig) });
const ids = (hunks) => hunks.map((h) => h.id);

// get_session json: the views without `sig`, Round naming its unproposed and user-change hunks by id; the proposals and threads are
// get_round's; the rounds and submissions are the UI's.
function sessionJson({ ok, views: v, proposals, userChanges, unproposed, threads, rounds, submissions, ...rest }) {
  if (!v) return { ...rest, views: v };
  const out = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, noSigs(x)]));
  out.round = { ...out.round, unproposed: ids(unproposed), userChanges: ids(userChanges) };
  return { ...rest, views: out };
}

const views = {
  open_session: { json: (res) => ({ session: res.session }), text: (res) => renderSessionAck('opened', res.session) },
  get_session: { json: sessionJson, text: renderSession },
  update_spec: { json: (res) => ({ spec: res.spec }), text: renderSpecAck },
  propose: { json: ({ ok, ...rest }) => rest, text: renderPropose },
  ready_round: { json: ({ ok, ...rest }) => rest, text: renderReady },
  reopen_round: { json: ({ ok, ...rest }) => rest, text: renderReopen },
  get_round: { json: ({ ok, ...rest }) => rest, text: renderRound },
  reply: { json: (res) => ({ thread: res.thread }), text: renderReply },
  mark_staged: { json: ({ ok, ...rest }) => rest, text: renderStaged },
  mark_committed: { json: ({ ok, ...rest }) => rest, text: renderCommitted },
  release_round: { json: ({ round, worker, prompt }) => ({ round, worker, prompt }), text: renderRelease },
  close_session: { json: (res) => ({ session: res.session }), text: (res) => renderSessionAck('closed', res.session) },
};

/** cc's MCP envelope handler for the code-together tools. */
export const handle = createHandle(handlers, views);

/** Tool names this module implements (test seam: must equal the manifest's). */
export const _toolNames = () => Object.keys(handlers);
