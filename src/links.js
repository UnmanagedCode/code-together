import manifest from '../conductor.plugin.json' with { type: 'json' };

// Mirrors `toSearch` in frontend/src/lib/route.ts; tests/links.test.js round-trips through the real `parseRoute`.
const PLUGIN_ID = manifest.id;
// The order of the first `KEYS` in frontend/src/lib/route.ts (the backend links to no History round or finish dialog).
const ORDER = ['session', 'view', 'file', 'commit', 'thread'];
// cc's transcript renderer maps this fake host's `#plugin/…` URLs to its in-app view links.
const CC_ORIGIN = 'http://cc.internal';

function link(route) {
  const p = new URLSearchParams();
  for (const k of ORDER) if (route[k]) p.set(k, route[k]);
  return `${CC_ORIGIN}/#plugin/${encodeURIComponent(PLUGIN_ID)}/?${p}`;
}

/** Link that opens a session (its Round tab), or one of its views (`view`, optionally a `file` in it), or a `thread` in focus. */
export const sessionLink = (id, { view, file, thread } = {}) => link({ session: id, view, file, thread });
