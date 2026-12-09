import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSchema } from './_schema.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'conductor.plugin.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// Mirrors cc's manifest validation: a tool property may only use these keys and may not nest a schema.
const ALLOWED_PROP_KEYS = new Set(['type', 'description', 'enum', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'items', 'default']);
const FORBIDDEN = ['$ref', 'oneOf', 'anyOf', 'allOf', 'not'];
const AUDIENCES = ['all', 'conductor', 'worker'];

test('manifest identity and version match package.json', () => {
  assert.equal(manifest.id, 'code-together');
  assert.equal(manifest.pluginApi, 1);
  assert.equal(manifest.version, pkg.version);
});

test('mcp block: endpoint /api/mcp and a non-empty tools array with unique names (cc rejects an empty one)', () => {
  assert.equal(manifest.mcp.endpoint, '/api/mcp');
  assert.ok(manifest.mcp.tools.length > 0);
  assert.equal(new Set(manifest.mcp.tools.map((t) => t.name)).size, manifest.mcp.tools.length);
});

test('every inputSchema stays inside cc\'s flat subset, and its required names are declared', () => {
  for (const tool of manifest.mcp.tools) {
    assert.ok(tool.name && tool.description, tool.name);
    const schema = tool.inputSchema;
    assert.equal(schema.type, 'object');
    for (const bad of FORBIDDEN) assert.equal(JSON.stringify(schema).includes(`"${bad}"`), false, `${tool.name} avoids ${bad}`);
    for (const [prop, def] of Object.entries(schema.properties)) {
      for (const key of Object.keys(def)) assert.ok(ALLOWED_PROP_KEYS.has(key), `${tool.name}.${prop} uses allowed key ${key}`);
      if (def.items) assert.deepEqual(Object.keys(def.items).filter((k) => !['type', 'description'].includes(k)), [], `${tool.name}.${prop}.items`);
    }
    for (const r of schema.required ?? []) assert.ok(r in schema.properties, `${tool.name} requires a declared property ${r}`);
  }
});

test('every outputSchema is inside cc\'s strict output subset with a root object', () => {
  for (const tool of manifest.mcp.tools) {
    assert.equal(tool.outputSchema?.type, 'object', tool.name);
    checkSchema(tool.outputSchema, tool.name);
  }
});

test('tool audiences are cc\'s values; open_session and close_session are offered to the conductor only', () => {
  for (const tool of manifest.mcp.tools) if (tool.audience !== undefined) assert.ok(AUDIENCES.includes(tool.audience), tool.name);
  const audience = (n) => manifest.mcp.tools.find((t) => t.name === n).audience;
  assert.deepEqual([audience('open_session'), audience('close_session'), audience('release_round'), audience('get_session')], ['conductor', 'conductor', 'conductor', undefined]);
});

test('every tool except open_session requires `session`', () => {
  for (const tool of manifest.mcp.tools.filter((t) => t.name !== 'open_session')) assert.ok(tool.inputSchema.required.includes('session'), tool.name);
});

test('the frontend is the plugin root and claudePlugin names a dir holding .claude-plugin/plugin.json', () => {
  assert.equal(manifest.frontend.path, '/');
  assert.equal(manifest.backend.healthPath, '/health');
  const claude = JSON.parse(fs.readFileSync(path.join(ROOT, manifest.claudePlugin, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(claude.name, manifest.id);
  for (const c of manifest.conventions) assert.ok(fs.existsSync(path.join(ROOT, c.file)), c.file);
});
