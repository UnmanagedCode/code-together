import { migrateStore } from './core/migrate.js';

/**
 * The upgrade steps of a stored session, in order: each fills a field only where it is `undefined`, so a second run
 * changes nothing. A change to the stored shape adds its step here in the same change.
 */
export const STEPS = [
  // Proposals: the session's list and its id counter.
  (s) => {
    if (s.proposals === undefined) s.proposals = [];
    if (s.nextProposal === undefined) s.nextProposal = 1;
  },
  // A round's frozen record of what was submitted.
  (s) => { for (const r of s.rounds ?? []) if (r.record === undefined) r.record = null; },
  // Threads: the session's list and its id counter.
  (s) => {
    if (s.threads === undefined) s.threads = [];
    if (s.nextThread === undefined) s.nextThread = 1;
  },
];

/** Upgrades every stored session through `STEPS`; `server.js` `start()` runs it before listening. */
export const migrateSessions = () => migrateStore(STEPS);
