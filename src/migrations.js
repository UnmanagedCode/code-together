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
  // A submission's gate (what holds it for the conductor), the worker's prompt and when its notice was held.
  (s) => {
    for (const sub of s.submissions ?? []) {
      if (sub.gate === undefined) sub.gate = null;
      if (sub.prompt === undefined) sub.prompt = sub.text;
      if (sub.heldAt === undefined) sub.heldAt = null;
    }
  },
  // A submission's kind: every one stored before updates is a round's.
  (s) => { for (const sub of s.submissions ?? []) if (sub.kind === undefined) sub.kind = 'round'; },
  // Per-hunk accepts: a proposal's and a record entry's `accepted`, a record region's `liveHunkIds`, a round
  // submission's `frozen.accepted` and its prompt input regions' `accepted` and `edited` (from its record's regions).
  (s) => {
    for (const p of s.proposals ?? []) if (p.accepted === undefined) p.accepted = [];
    const fillRecord = (record) => {
      for (const e of Object.values(record?.proposals ?? {})) {
        if (e.accepted === undefined) e.accepted = [];
        for (const g of e.regions ?? []) if (g.liveHunkIds === undefined) g.liveHunkIds = [];
      }
    };
    for (const r of s.rounds ?? []) fillRecord(r.record);
    for (const sub of s.submissions ?? []) {
      const f = sub.kind === 'round' ? sub.frozen : null;
      if (!f) continue;
      if (f.accepted === undefined) f.accepted = Object.fromEntries(Object.keys(f.verdicts ?? {}).map((pid) => [pid, []]));
      for (const p of f.input?.proposals ?? []) {
        (p.regions ?? []).forEach((g, k) => {
          if (g.accepted === undefined) g.accepted = false;
          if (g.edited === undefined) g.edited = f.record?.proposals[p.id]?.regions[k]?.live === 'edited';
        });
      }
      fillRecord(f.record);
    }
  },
  // A round's reopens (`reopen_round`).
  (s) => { for (const r of s.rounds ?? []) if (r.reopens === undefined) r.reopens = []; },
];

/** Upgrades every stored session through `STEPS`; `server.js` `start()` runs it before listening. */
export const migrateSessions = () => migrateStore(STEPS);
