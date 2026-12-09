import { ccFetch } from './core/ccFetch.js';
import { Refusal } from './core/refusals.js';

// Sending a prompt to a cc session from the backend, through cc's anonymous MCP REST alias: no page is needed, the
// answer is synchronous, and the sender owns no session, so the conductor stays the worker's owner.

/** The send's budget, in milliseconds; below cc's plugin MCP forward timeout, which a release runs inside. */
export const DELIVER_TIMEOUT_MS = 10_000;

/**
 * Sends `text` to session `sessionId`. Resolves `{delivered: true}`, or `{delivered: false, code, reason}`: cc's refusal
 * code, `HTTP_<status>` for an answer that is neither, `CONDUCTOR_UNAVAILABLE` when no answer came. Never retried: a
 * lost answer may mean the prompt arrived.
 */
export async function sendPrompt(sessionId, text) {
  let res;
  let body;
  try {
    ({ res, text: body } = await ccFetch('/mcp/tools/send_prompt', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, text }),
    }, { timeoutMs: DELIVER_TIMEOUT_MS, retry: 'none' }));
  } catch (e) {
    if (e instanceof Refusal) return { delivered: false, code: 'CONDUCTOR_UNAVAILABLE', reason: e.message };
    throw e;
  }
  let j;
  try { j = JSON.parse(body); } catch { /* answered below */ }
  if (res.status === 200 && j && typeof j === 'object' && j.ok !== false && !j.code) return { delivered: true };
  return { delivered: false, code: j?.code ?? `HTTP_${res.status}`, reason: j?.reason ?? j?.error ?? null };
}
