import express from 'express';
import * as store from './core/store.js';
import { HTTP_STATUS, attempt, refuse, Refusal } from './core/refusals.js';
import { errorLine, oneLine, stackFrames } from './core/text.js';
import { listSessions } from './sessions.js';
import { getSession, roundHistory } from './detail.js';
import { sessionDiff, sessionFile } from './views.js';
import { HUMAN } from './actors.js';
import { getSpecVersion, updateSpec } from './spec.js';
import { setAccepted, setVerdict } from './proposals.js';
import { reply, setThreadStatus, startThread } from './threads.js';
import { checkResend, composeSubmission, previewSubmission, recordResult } from './submit.js';
import { handle as handleMcp } from './mcpTools.js';

export const HEARTBEAT_MS = 25000;

/** The largest JSON body the API reads: past every documented field limit, a MAX_SPEC_CHARS spec escaped included. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

function send(res, result) {
  if (result?.ok === false) return res.status(HTTP_STATUS[result.code] ?? 500).json(result);
  return res.json(result);
}

// Wraps a handler: a returned/thrown refusal maps to its HTTP status, anything else is a 500.
const route = (fn) => async (req, res) => {
  try {
    send(res, await attempt(() => fn(req)));
  } catch (e) {
    // One cleaned header line, then only the stack's frame lines: message text never reaches the log raw.
    console.error([`code-together: ${oneLine(req.method)} ${oneLine(req.originalUrl)} failed: ${errorLine(e)}`, ...stackFrames(e)].join('\n'));
    res.status(500).json(refuse('INTERNAL', e.message));
  }
};

// Query values arrive as strings (or arrays, when repeated): a repeated one is refused rather than guessed.
const one = (q, k) => {
  const v = q[k];
  if (Array.isArray(v) || (v !== undefined && typeof v !== 'string')) throw new Refusal('INVALID_ARGUMENT', `${k} must be given once, as a plain value`);
  return v === '' ? undefined : v;
};
const viewQuery = (q) => ({ view: one(q, 'view'), path: one(q, 'path'), commit: one(q, 'commit') });

/** Express router for the REST API, SSE stream and MCP endpoint; mounted at /api. */
export function apiRouter() {
  const r = express.Router();
  // A cross-site HTML form can only send simple content types, so requiring JSON keeps it from triggering mutations.
  // (`req.is` answers null for a body-less request, so the header is checked directly.)
  r.use((req, res, next) => {
    const jsonType = /^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '');
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || jsonType) return next();
    return res.status(415).json(refuse('UNSUPPORTED_MEDIA_TYPE', 'mutating requests must send Content-Type: application/json'));
  });
  r.use(express.json({ limit: MAX_BODY_BYTES }));

  r.get('/sessions', route((req) => listSessions({ status: one(req.query, 'status') })));
  r.get('/sessions/:id', route((req) => getSession(req.params.id)));
  r.get('/sessions/:id/diff', route((req) => sessionDiff(req.params.id, viewQuery(req.query))));
  r.get('/sessions/:id/file', route((req) => sessionFile(req.params.id, {
    ...viewQuery(req.query), side: one(req.query, 'side'), start: one(req.query, 'start'), end: one(req.query, 'end'),
  })));

  // The UI acts as the human: every write here is theirs.
  r.put('/sessions/:id/spec', route((req) => updateSpec(req.params.id, { text: req.body?.text, base: req.body?.base, note: req.body?.note }, () => HUMAN)));
  r.get('/sessions/:id/spec/:v', route((req) => getSpecVersion(req.params.id, req.params.v)));
  r.put('/sessions/:id/proposals/:pid/verdict', route((req) => {
    if (!req.body || !('verdict' in req.body)) throw new Refusal('INVALID_ARGUMENT', 'verdict is required (approved, rejected or null)');
    return setVerdict(req.params.id, req.params.pid, req.body.verdict);
  }));
  r.put('/sessions/:id/proposals/:pid/accepted', route((req) => setAccepted(req.params.id, req.params.pid, { hunks: req.body?.hunks, accepted: req.body?.accepted })));
  r.post('/sessions/:id/threads', route((req) => startThread(req.params.id, { anchor: req.body?.anchor, body: req.body?.body })));
  r.post('/sessions/:id/threads/:tid/messages', route((req) => reply(req.params.id, req.params.tid, { body: req.body?.body }, () => HUMAN)));
  r.patch('/sessions/:id/threads/:tid', route((req) => setThreadStatus(req.params.id, req.params.tid, { status: req.body?.status })));
  r.get('/sessions/:id/rounds/:n', route((req) => roundHistory(req.params.id, req.params.n)));
  r.post('/sessions/:id/submissions/preview', route((req) => previewSubmission(req.params.id, { choice: req.body?.choice, note: req.body?.note })));
  r.post('/sessions/:id/submissions', route((req) => composeSubmission(req.params.id, { choice: req.body?.choice, note: req.body?.note })));
  r.post('/sessions/:id/submissions/:sid/check', route((req) => checkResend(req.params.id, req.params.sid)));
  r.post('/sessions/:id/submissions/:sid/result', route((req) => recordResult(req.params.id, req.params.sid, { ok: req.body?.ok, code: req.body?.code })));

  r.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const onChange = (change) => res.write(`event: session\ndata: ${JSON.stringify(change)}\n\n`);
    store.changes.on('change', onChange);
    const beat = setInterval(() => res.write(': heartbeat\n\n'), HEARTBEAT_MS);
    beat.unref();
    req.on('close', () => { store.changes.off('change', onChange); clearInterval(beat); });
    res.write(': connected\n\n');
  });

  r.post('/mcp', async (req, res) => {
    const out = await handleMcp(req.body);
    res.status(out.status).json(out.body);
  });

  // Malformed JSON bodies and other router errors answer JSON, like every other /api response.
  r.use((err, _req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json(refuse('BODY_TOO_LARGE', `the request body is over ${MAX_BODY_BYTES} bytes`));
    const status = err.status && err.status < 500 ? err.status : 500;
    res.status(status).json(refuse(status === 400 ? 'INVALID_ARGUMENT' : 'INTERNAL', err.message));
  });
  return r;
}
