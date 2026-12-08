// Copied from code-review src/migrate.js; adapted: runner only; the steps live in src/migrations.js and are passed in
import * as store from './store.js';
import { Refusal } from './refusals.js';

/**
 * Upgrades every stored session to the current shape, once, at startup: `steps` run in order on each session, under its
 * lock. Each step self-checks, so a second run writes nothing. A file that cannot be read is logged and left untouched;
 * an unconfigured store is a no-op (the API answers 503 anyway).
 */
export async function migrateStore(steps) {
  let ids;
  try {
    ids = store.ids();
  } catch (e) {
    if (e instanceof Refusal && e.code === 'STORE_UNCONFIGURED') return;
    throw e;
  }
  for (const id of ids) {
    try {
      await store.mutate(id, (session) => { for (const step of steps) step(session); });
    } catch (e) {
      store.logSkipped(id, 'not migrated', e);
    }
  }
}
