import { migrateStore } from './core/migrate.js';

/**
 * The upgrade steps of a stored session, in order: each fills a field only where it is `undefined`, so a second run
 * changes nothing. A change to the stored shape adds its step here in the same change.
 */
export const STEPS = [];

/** Upgrades every stored session through `STEPS`; `server.js` `start()` runs it before listening. */
export const migrateSessions = () => migrateStore(STEPS);
