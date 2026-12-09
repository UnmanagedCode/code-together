import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sessionLink } from '../src/links.js';
import { parseRoute, toSearch } from '../frontend/src/lib/route.ts';

const manifest = JSON.parse(fs.readFileSync(new URL('../conductor.plugin.json', import.meta.url), 'utf8'));
const PREFIX = `http://cc.internal/#plugin/${manifest.id}/`;
const route = (link) => {
  assert.ok(link.startsWith(`${PREFIX}?`), link);
  return parseRoute(link.slice(PREFIX.length));
};

test('a session link opens that session; a view link names its view and file', () => {
  // Invariant: the backend's links parse to the route the UI reads (`parseRoute`).
  assert.deepEqual(route(sessionLink('s-0123456789')), { session: 's-0123456789' });
  assert.deepEqual(route(sessionLink('s-0123456789', { view: 'whole', file: 'src/a b+c.js' })), { session: 's-0123456789', view: 'whole', file: 'src/a b+c.js' });
  assert.deepEqual(route(sessionLink('s-0123456789', { view: 'threads', thread: 't12' })), { session: 's-0123456789', view: 'threads', thread: 't12' });
});

test('a link is an absolute http://cc.internal URL whose fragment is the plugin route', () => {
  const url = new URL(sessionLink('s-0123456789', { view: 'staged' }));
  assert.deepEqual([url.origin, url.pathname, url.search], ['http://cc.internal', '/', '']);
  assert.ok(url.hash.startsWith(`#plugin/${manifest.id}/?`));
});

test('the backend writes the keys in the UI\'s order, so a link is the UI\'s own spelling of the route', () => {
  const r = { session: 's-0123456789', view: 'whole', file: 'a.js', thread: 't3' };
  assert.equal(sessionLink(r.session, r), `${PREFIX}${toSearch(r)}`);
});
