import { createHandle } from './core/mcp.js';
import { openSession, getSession, closeSession } from './sessions.js';
import { renderSessionAck, renderSession } from './render.js';

// Every handler returns a service result or a refusal; `views` turns a success into json (validated against the tool's
// `outputSchema` in conductor.plugin.json) or text. Neither view carries `ok`; json drops the UI-only file `sig`.
const handlers = {
  open_session: (a, caller) => openSession(a, caller),
  get_session: (a) => getSession(a.session),
  close_session: (a, caller) => closeSession(a.session, { outcome: a.outcome }, caller),
};

const noSig = ({ sig, ...rest }) => rest;
const noSigs = (v) => ({ ...v, files: v.files.map(noSig) });

const views = {
  open_session: { json: (res) => ({ session: res.session }), text: (res) => renderSessionAck('opened', res.session) },
  get_session: {
    json: ({ ok, views: v, ...rest }) => ({ ...rest, views: v && Object.fromEntries(Object.entries(v).map(([k, x]) => [k, noSigs(x)])) }),
    text: renderSession,
  },
  close_session: { json: (res) => ({ session: res.session }), text: (res) => renderSessionAck('closed', res.session) },
};

/** cc's MCP envelope handler for the code-together tools. */
export const handle = createHandle(handlers, views);

/** Tool names this module implements (test seam: must equal the manifest's). */
export const _toolNames = () => Object.keys(handlers);
