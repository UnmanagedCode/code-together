// The round prompt (`renderPrompt`): the exact text the worker receives, and `renderNotice`, the notice a held round sends the conductor; the same pair
// for an update (`renderUpdate`, `renderUpdateNotice`). Golden texts per section.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderPrompt, renderNotice, renderUpdate, renderUpdateNotice, threadSection, gateOf, regionPlace, CLIP } from '../src/prompt.js';

const S = { id: 's-0123456789', project: 'app', worktree: 'pair', worker: 'w1' };
const at = (file, startLine, endLine) => ({ file, startLine, endLine });
const P = (id, title, verdict, regions, flags = {}) => ({ id, title, verdict, regions, edited: false, lost: false, ...flags });
const base = { session: S, round: 3, proposals: [], userChanges: [], choice: { mode: 'continue', message: null, finish: false }, spec: null, threads: [], note: null };

test('every section in its order: stage (edited), revert (edited), keep the edit, keep, lost, user changes, commit with a message, spec, threads, note, next', () => {
  // Invariant: the prompt names each proposal under the step its verdict and attribution call for, in the plan's order.
  const text = renderPrompt({
    ...base,
    proposals: [
      P('p3', 'Validate the port', 'approved', [at('src/server.js', 40, 48)], { edited: true }),
      P('p7', 'Parse flags', 'approved', [at('src/cli.js', 2, 2), at('src/cli.js', 9, 12)]),
      P('p6', 'Drop the shim', 'rejected', [at('src/b.js', 3, 9)], { edited: true }),
      P('p5', 'Rename', null, [at('src/a.js', 1, 4)], { edited: true }),
      P('p8', 'Log it', null, [at('src/log.js', 7, 6)]),
      P('p9', 'Moved', null, [at('src/c.js', null, null)], { lost: true }),
    ],
    userChanges: [{ file: 'src/c.js', place: 'L20-L24' }, { file: 'docs/new.md', place: '(new file)' }],
    choice: { mode: 'commit', message: 'Validate --port', finish: false },
    spec: { from: 3, to: 4 },
    threads: [
      { id: 't4', place: 'on p3', outdated: false, status: 'open', line: 'why 1..65535?' },
      { id: 't9', place: 'src/a.js#L12-L14', outdated: true, status: 'open', line: 'this moved' },
      { id: 't11', place: 'the spec#L5', outdated: false, status: 'resolved', line: 'ok' },
      { id: 't2', place: 'on the session', outdated: false, status: 'open', line: 'thanks' },
    ],
    note: { id: 't12', body: 'Looks good.\nKeep the error text short.' },
  });
  assert.equal(text, [
    'Code Together s-0123456789 · round 3 submitted · app/pair',
    'code-together__get_round {session: "s-0123456789", round: 3} has each proposal\'s patch, edit and threads. Do these in order:',
    '- Stage (approved): p3 "Validate the port" · src/server.js L40-L48 (with the user\'s edit); p7 "Parse flags" · src/cli.js L2, src/cli.js L9-L12',
    '- Revert (rejected; this also discards any user edit there): p6 "Drop the shim" · src/b.js L3-L9 (with the user\'s edit)',
    '- Keep the user\'s edit and propose it again, revising only where the spec or a thread asks (no verdict, edited): p5 "Rename" · src/a.js L1-L4 (with the user\'s edit)',
    '- Keep or revise, then propose again (no verdict): p8 "Log it" · src/log.js (emptied, at L7)',
    '- Find what is there now and propose it again (lost: the user\'s edits moved it out of recognition): p9 "Moved" · src/c.js',
    '- The user\'s own changes outside every proposal: keep them, never revert them, and propose them next round: src/c.js L20-L24; docs/new.md (new file)',
    'Then mark_staged every proposal you staged.',
    'Commit: commit the staged set with this message: "Validate --port". Then mark_committed with the sha.',
    'Spec: changed v3 → v4 (agreed with the user); get_round shows the diff.',
    'Answer each with reply:',
    '- [t4] on p3: why 1..65535?',
    '- [t9] src/a.js#L12-L14 (outdated): this moved',
    '- [t11] the spec#L5 (resolved): ok',
    '- [t2] on the session: thanks',
    'Note from the user [t12] (reply on that thread): Looks good.\nKeep the error text short.',
    'Next: draft the next step as round 4 into the working tree, propose it (hunks + why), then ready_round.',
  ].join('\n'));
});

test('empty sections are left out: no stage step means no mark_staged line; Continue says not to commit; commit without a message leaves it to the worker', () => {
  const only = renderPrompt({ ...base, proposals: [P('p1', 'One', 'rejected', [at('a.js', 1, 3)])] });
  assert.equal(only.split('\n').slice(2).join('\n'), [
    '- Revert (rejected; this also discards any user edit there): p1 "One" · a.js L1-L3',
    'Continue: do not commit.',
    'Next: draft the next step as round 4 into the working tree, propose it (hunks + why), then ready_round.',
  ].join('\n'));
  const commit = renderPrompt({ ...base, proposals: [P('p1', 'One', 'approved', [at('a.js', 1, 3)])], choice: { mode: 'commit', message: null, finish: false } });
  assert.match(commit, /^Then mark_staged every proposal you staged\.\nCommit: commit the staged set, writing the commit message yourself\. Then mark_committed with the sha\.$/m);
});

test('an empty round: no step lines and no mark_staged; Commit, Continue or Finish alone', () => {
  // Invariant: a round with no proposals renders a well-formed prompt for each choice, carrying only the choice line and Next/Finish.
  const body = (choice) => renderPrompt({ ...base, choice }).split('\n').slice(2).join('\n');
  const next = 'Next: draft the next step as round 4 into the working tree, propose it (hunks + why), then ready_round.';
  assert.equal(body({ mode: 'continue', message: null, finish: false }), ['Continue: do not commit.', next].join('\n'));
  assert.equal(body({ mode: 'commit', message: null, finish: false }), ['Commit: commit the staged set, writing the commit message yourself. Then mark_committed with the sha.', next].join('\n'));
  const finish = body({ mode: 'continue', message: null, finish: true });
  assert.ok(finish.endsWith('Finish: draft nothing more. When the steps above are done, end your turn saying so; the conductor lands the worktree.'));
  assert.ok(!finish.includes('mark_staged') && !finish.includes('- Stage'));
});

test('a rejected proposal that is lost has no patch: its revert says to find what is left of it', () => {
  const text = renderPrompt({ ...base, proposals: [P('p2', 'Gone', 'rejected', [at('x.js', null, null)], { lost: true })] });
  assert.match(text, /^- Revert \(rejected; this also discards any user edit there\): p2 "Gone" · x\.js \(lost: no patch; find what is left of it\)$/m);
});

test('finish: nothing more is drafted, and the user\'s outside changes are left untouched and listed, not proposed', () => {
  // Invariant: a Finish round stages nothing unapproved and opens no next round; the conductor asks the user about the rest.
  const text = renderPrompt({
    ...base, proposals: [P('p1', 'One', 'approved', [at('a.js', 1, 3)])], userChanges: [{ file: 'mine.txt', place: '(new file)' }],
    choice: { mode: 'commit', message: 'Land it', finish: true },
  });
  assert.match(text, /^- The user's own changes outside every proposal: leave them in the working tree untouched and list them in your final message: mine\.txt \(new file\)$/m);
  assert.ok(text.endsWith('\nFinish: draft nothing more. When the steps above are done, end your turn saying so; the conductor lands the worktree.'));
  assert.ok(!text.includes('Next:') && !text.includes('propose them next round'));
});

test('header fields are cleaned of control characters; titles and thread lines are clipped; the note and commit message stay verbatim', () => {
  // Invariant: repo- and agent-supplied names cannot forge prompt lines; the user's own words reach the worker whole.
  const long = 'x'.repeat(CLIP + 50);
  const text = renderPrompt({
    ...base,
    session: { ...S, project: 'ap\np', worktree: 'pa\u0007ir' },
    proposals: [P('p1', `Evil\nTitle ${long}`, 'approved', [at('a\n.js', 1, 1)])],
    threads: [{ id: 't1', place: 'on the session', outdated: false, status: 'open', line: long }],
    choice: { mode: 'commit', message: `Subject\n\n${long}`, finish: false },
    note: { id: 't2', body: long },
  });
  const lines = text.split('\n');
  assert.equal(lines[0], 'Code Together s-0123456789 · round 3 submitted · app/pair');
  const stage = lines.find((l) => l.startsWith('- Stage'));
  assert.ok(stage.includes('"EvilTitle x') && stage.includes('…" · a.js L1'), stage);
  assert.equal(stage.match(/"(.*)"/)[1].length, CLIP);
  assert.ok(lines.includes(`- [t1] on the session: ${long.slice(0, CLIP - 1)}…`));
  assert.ok(text.includes(`with this message: "Subject\n\n${long}".`));
  assert.ok(text.includes(`(reply on that thread): ${long}\n`));
});

test('regionPlace: lines, a single line, an emptied region, and a lost or whole-file one', () => {
  assert.deepEqual([at('a', 2, 5), at('a', 2, 2), at('a', 4, 3), at('a', null, null)].map(regionPlace), ['a L2-L5', 'a L2', 'a (emptied, at L4)', 'a']);
});

const choice = { mode: 'continue', message: null, finish: false };
const holds = { spec: { from: 2, to: 3 }, threads: [{ id: 't4', place: 'the spec#L5', line: 'x'.repeat(CLIP + 20) }, { id: 't5', place: 'on p1', line: 'why?' }] };

test('the notice: every part in its order, the thread lines clipped, the note verbatim', () => {
  // Invariant: the conductor learns from one message what waits on it, and which tool releases the round.
  const gate = gateOf(holds, { id: 't12', body: 'Keep it short.\nThanks.' });
  assert.equal(renderNotice({ session: S, round: 3, choice: { mode: 'commit', message: 'm', finish: false }, gate }), [
    'Code Together s-0123456789 · round 3 held for you · app/pair · worker w1',
    'The user submitted round 3 (Commit); it reaches the worker once you release it. It waits on:',
    '- Spec: the user changed it v2 → v3; get_session has the current text.',
    '- Note from the user [t12]: Keep it short.\nThanks.',
    `- [t4] the spec#L5: ${'x'.repeat(CLIP - 1)}…`,
    '- [t5] on p1: why?',
    'Settle these with the user, then code-together__release_round {session: "s-0123456789"}.',
  ].join('\n'));
});

test('the notice leaves out what does not hold, and says when the round finishes the session', () => {
  const text = renderNotice({ session: S, round: 1, choice: { mode: 'continue', message: null, finish: true }, gate: gateOf({ spec: null, threads: [] }, { id: 't1', body: 'n' }) });
  assert.equal(text.split('\n').slice(1).join('\n'), [
    'The user submitted round 1 (Continue, finishing the session); it reaches the worker once you release it. It waits on:',
    '- Note from the user [t1]: n',
    'Settle these with the user, then code-together__release_round {session: "s-0123456789"}.',
  ].join('\n'));
});

test('gateOf: null when nothing holds; else the spec change, the note and the threads', () => {
  assert.equal(gateOf({ spec: null, threads: [] }, null), null);
  assert.deepEqual(gateOf({ spec: null, threads: [] }, { id: 't1', body: 'n' }), { spec: null, note: { id: 't1', body: 'n' }, threads: [] });
  assert.deepEqual(gateOf(holds, null), { spec: holds.spec, note: null, threads: holds.threads });
});

const rows = [
  { id: 't7', place: 'a.js#L12', outdated: false, status: 'open', line: 'rename this' },
  { id: 't8', place: 'on the session', outdated: false, status: 'resolved', line: 'and that' },
];

test('threadSection is the round prompt\'s thread block: the round prompt is byte-identical with it', () => {
  // Invariant 6: an update lists threads exactly as a round does.
  const text = renderPrompt({ ...base, threads: rows });
  assert.ok(text.includes(['Answer each with reply:', '- [t7] a.js#L12: rename this', '- [t8] on the session (resolved): and that'].join('\n')));
  assert.ok(text.includes(threadSection(rows).join('\n')));
  assert.deepEqual(threadSection([]), []);
});

test('the update prompt while drafting: header, get_round pointer, threads, then fold into the round or touch nothing after ready_round', () => {
  assert.equal(renderUpdate({ session: S, round: 2, threads: rows, spec: null, finishing: false }), [
    'Code Together s-0123456789 · the user commented while you work on round 2 · app/pair',
    'code-together__get_round {session: "s-0123456789", round: 2} has the threads in full.',
    'Answer each with reply:',
    '- [t7] a.js#L12: rename this',
    '- [t8] on the session (resolved): and that',
    'Fold what they ask into round 2 while you are still drafting it; once you have called ready_round, touch no file: it rides the user\'s next submission.',
  ].join('\n'));
});

test('the update prompt while finishing, with a spec change: the spec line, then answer only', () => {
  assert.equal(renderUpdate({ session: S, round: 3, threads: rows.slice(0, 1), spec: { from: 2, to: 4 }, finishing: true }).split('\n').slice(2).join('\n'), [
    'Answer each with reply:',
    '- [t7] a.js#L12: rename this',
    'Spec: changed v2 → v4 (agreed with the user); get_round shows the diff.',
    'Finish: draft nothing more; answer only.',
  ].join('\n'));
});

test('the update notice: what waits on the conductor and release_round; finishing adds before you land the session', () => {
  // Invariant: the conductor learns from one message which comments wait on it and which tool sends them.
  const gate = gateOf({ spec: null, threads: [{ id: 't8', place: 'on the session', line: 'x'.repeat(CLIP + 5) }] }, null);
  assert.equal(renderUpdateNotice({ session: S, round: 2, gate, finishing: false }), [
    'Code Together s-0123456789 · round 2 comments held for you · app/pair · worker w1',
    'The user commented while the worker works; it reaches the worker once you release it. It waits on:',
    `- [t8] on the session: ${'x'.repeat(CLIP - 1)}…`,
    'Settle these with the user, then code-together__release_round {session: "s-0123456789"}.',
  ].join('\n'));
  assert.ok(renderUpdateNotice({ session: S, round: 2, gate, finishing: true })
    .endsWith('Settle these with the user, then code-together__release_round {session: "s-0123456789"}, before you land the session.'));
});

test('a partly accepted proposal is listed twice: its accepted hunks under Stage, the rest under Keep (or Keep the edit), or under Revert when rejected', () => {
  // Invariant: the worker stages exactly the accepted hunks (`acceptedPatch`) and treats the rest by the proposal's own
  // verdict: none keeps it to propose again, rejected reverts it (`restPatch`); each part's edited flag is its own regions'.
  const R = (file, a, b, accepted, edited = false) => ({ ...at(file, a, b), accepted, edited });
  const part = (verdict, restEdited) => P('p3', 'Three', verdict, [R('a.js', 7, 13, true), R('a.js', 27, 33, false, restEdited), R('b.js', 2, 8, true)]);
  const steps = (proposals) => renderPrompt({ ...base, proposals }).split('\n').slice(2, -2);
  assert.deepEqual(steps([part(null, false)]), [
    '- Stage (approved): p3 "Three" (accepted hunks only: acceptedPatch) · a.js L7-L13, b.js L2-L8',
    '- Keep or revise, then propose again (no verdict): p3 "Three" (the rest of a partly accepted proposal) · a.js L27-L33',
    'Then mark_staged every proposal you staged, the partly accepted ones included.',
  ]);
  assert.deepEqual(steps([part('rejected', true)]), [
    '- Stage (approved): p3 "Three" (accepted hunks only: acceptedPatch) · a.js L7-L13, b.js L2-L8',
    '- Revert (rejected; this also discards any user edit there): p3 "Three" (the rest: restPatch) · a.js L27-L33 (with the user\'s edit)',
    'Then mark_staged every proposal you staged, the partly accepted ones included.',
  ]);
  assert.deepEqual(steps([P('p1', 'One', 'approved', [at('c.js', 1, 3)]), part(null, true)]), [
    '- Stage (approved): p1 "One" · c.js L1-L3; p3 "Three" (accepted hunks only: acceptedPatch) · a.js L7-L13, b.js L2-L8',
    '- Keep the user\'s edit and propose it again, revising only where the spec or a thread asks (no verdict, edited): p3 "Three" (the rest of a partly accepted proposal) · a.js L27-L33 (with the user\'s edit)',
    'Then mark_staged every proposal you staged, the partly accepted ones included.',
  ]);
  const editedAccepted = P('p3', 'Three', null, [R('a.js', 7, 13, true, true), R('a.js', 27, 33, false)]);
  assert.deepEqual(steps([editedAccepted]).slice(0, 2), [
    '- Stage (approved): p3 "Three" (accepted hunks only: acceptedPatch) · a.js L7-L13 (with the user\'s edit)',
    '- Keep or revise, then propose again (no verdict): p3 "Three" (the rest of a partly accepted proposal) · a.js L27-L33',
  ]);
});
