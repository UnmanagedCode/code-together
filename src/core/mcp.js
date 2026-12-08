// Copied from code-review src/mcp.js; adapted: handler map injected: createHandle(handlers, views); the handlers and the test seams live in src/mcpTools.js
import { isRefusal } from './refusals.js';

const FORMATS = ['json', 'text'];

/** A refusal as the wire shows it: `{error, code}`, plus `details` (a plain object) when the refusal carries fields beyond `ok`/`code`/`reason`. */
export function refusalBody({ ok, code, reason, ...extras }) {
  return { error: reason, code, ...(Object.keys(extras).length ? { details: extras } : {}) };
}

/**
 * The cc MCP envelope handler over `handlers` ({tool: (args, caller) => service result}) and `views` ({tool: {json, text}}).
 * cc MCP envelope {tool, arguments, caller:{sessionId, project}, format} -> {status, body}.
 * `format` json answers `{structured}`, text (or absent: a host that predates `format`) `{text}`; a refusal is
 * `{error, code[, details]}` in both and an unexpected failure `{error}`. Any other `format`, or no `tool`, is 400 and runs nothing.
 */
export function createHandle(handlers, views) {
  return async function handle(body) {
    const { tool, arguments: args, caller, format = 'text' } = body || {};
    if (typeof tool !== 'string' || tool.length === 0) return { status: 400, body: { error: 'tool is required and must be a non-empty string' } };
    if (!FORMATS.includes(format ?? 'text')) return { status: 400, body: { error: 'format must be "json" or "text"' } };
    const fn = Object.hasOwn(handlers, tool) ? handlers[tool] : null;
    if (!fn) return { status: 200, body: { error: `unknown tool: ${tool}`, code: 'TOOL_UNKNOWN' } };
    try {
      const res = await fn(args ?? {}, caller);
      if (isRefusal(res)) return { status: 200, body: refusalBody(res) };
      return { status: 200, body: format === 'json' ? { structured: views[tool].json(res, args ?? {}) } : { text: views[tool].text(res, args ?? {}) } };
    } catch (e) {
      return { status: 200, body: { error: e.message } };
    }
  };
}
