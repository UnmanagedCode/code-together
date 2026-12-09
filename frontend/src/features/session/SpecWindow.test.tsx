import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import type { SessionDetail, SpecVersion, Thread } from '@/lib/types';
import { backend, detail, ID, openSession, viewport } from '@/test/session';

// The spec fills the window while Source, Changes since or Edit is on (desktop only); the views stay mounted behind it.

const V1: SpecVersion = { version: 1, text: '# Port v1\n', by: { kind: 'human' }, at: 'x', note: null, diff: null };
const V2: SpecVersion = { version: 2, text: '# Port\n\n- range\n', by: { kind: 'human' }, at: 'x', note: null, diff: [{ kind: 'add', oldN: null, newN: 3, text: '- range' }] };

/** A session whose spec is at v2 (with its diff from v1); a spec save lands as v3. */
function world(threads: Thread[] = []) {
  let current: SessionDetail = detail({ spec: V2, threads }, { specVersion: 2 });
  const api = backend(() => current, [
    [new RegExp(`^GET api/sessions/${ID}/spec/1$`), { ok: true, spec: V1 }],
    [new RegExp(`^PUT api/sessions/${ID}/spec$`), (_u: URL, init?: RequestInit) => {
      const { text } = JSON.parse(String(init!.body));
      current = detail({ spec: { ...V2, version: 3, text, diff: null } }, { specVersion: 3 });
      return { ok: true, spec: { version: 3, at: 'x', unchanged: false } };
    }],
  ]);
  return api;
}

const specRegion = () => screen.getByRole('region', { name: 'Spec' });
const inSpec = () => within(specRegion());
const pressed = (name: string | RegExp) => inSpec().getByRole('button', { name }).getAttribute('aria-pressed');
/** The view tabs are accessible (not hidden behind the full-window spec). */
const split = () => screen.queryByRole('tablist') !== null;
const fullWindow = () => screen.queryByRole('tablist') === null && screen.queryByRole('tablist', { hidden: true }) !== null;

async function start(wide = true, threads: Thread[] = []) {
  const vp = viewport(wide);
  world(threads);
  openSession();
  const user = userEvent.setup();
  await screen.findByRole('tablist');
  return { vp, user };
}

test('on a desktop the rendered spec sits beside the views, with no layout button', async () => {
  // Invariant: the plain rendered spec never takes the window: the tabs are reachable and there is nothing to expand.
  await start();
  await screen.findByRole('region', { name: 'Spec' });
  expect(split()).toBe(true);
  expect(inSpec().queryByRole('button', { name: /Full window|Side by side/ })).toBeNull();
});

test('Source takes the full window and hides the views without unmounting them; turning it off restores the split', async () => {
  // Invariant: full window hides the views from the accessibility tree but keeps them mounted (same DOM node), so their
  // state is kept; leaving the mode brings the same view back.
  const { user } = await start();
  const card = await screen.findByRole('article', { name: /Title p1/ });
  await user.click(inSpec().getByRole('button', { name: 'Source' }));
  expect(fullWindow()).toBe(true);
  expect(screen.queryByRole('article', { name: /Title p1/ })).toBeNull();
  expect(screen.getByRole('article', { name: /Title p1/, hidden: true })).toBe(card);
  expect(inSpec().getByRole('button', { name: 'Side by side' })).toBeTruthy();
  await user.click(inSpec().getByRole('button', { name: 'Source' }));
  expect(split()).toBe(true);
  expect(screen.getByRole('article', { name: /Title p1/ })).toBe(card);
});

test('Changes since takes the full window; picking v1, which has no changes, turns it off and restores the split', async () => {
  // Invariant: the full window always has a pressed mode to leave by: a version with no diff can't keep Changes on.
  const { user } = await start();
  await user.click(inSpec().getByRole('button', { name: 'Changes since v1' }));
  expect(fullWindow()).toBe(true);
  await user.selectOptions(inSpec().getByRole('combobox', { name: 'Spec version' }), '1');
  expect(await inSpec().findByRole('heading', { name: 'Port v1' })).toBeTruthy();
  expect(split()).toBe(true);
  await user.selectOptions(inSpec().getByRole('combobox', { name: 'Spec version' }), '2');
  expect(pressed('Changes since v1')).toBe('false');
  expect(split()).toBe(true);
});

test('Edit takes the full window; Cancel and Save each return to the split, on the rendered spec', async () => {
  // Invariant: ending an edit (cancel or a landed save) always lands in the split; starting one turns Source/Changes off,
  // so the mode left behind can't keep the window.
  const { user } = await start();
  await user.click(inSpec().getByRole('button', { name: 'Edit' }));
  expect(fullWindow()).toBe(true);
  await user.click(inSpec().getByRole('button', { name: 'Cancel' }));
  expect(split()).toBe(true);

  await user.click(inSpec().getByRole('button', { name: 'Source' }));
  await user.click(inSpec().getByRole('button', { name: 'Edit' }));
  expect(fullWindow()).toBe(true);
  await user.click(inSpec().getByRole('button', { name: 'Cancel' }));
  expect(pressed('Source')).toBe('false');
  expect(split()).toBe(true);

  await user.click(inSpec().getByRole('button', { name: 'Edit' }));
  const box = inSpec().getByRole('textbox', { name: 'Spec text' });
  await user.clear(box);
  await user.type(box, 'new text');
  await user.click(inSpec().getByRole('button', { name: 'Save as v3' }));
  await waitFor(() => expect(inSpec().queryByRole('textbox', { name: 'Spec text' })).toBeNull());
  expect(split()).toBe(true);
});

test('Side by side puts the spec back beside the views, keeping the mode and the unsaved edit, until every mode is left', async () => {
  // Invariant: Side by side changes only the layout (draft and mode kept, views usable); Full window undoes it; the choice
  // ends when no full-window mode is on, so the next mode opens full window again.
  const { user } = await start();
  await user.click(inSpec().getByRole('button', { name: 'Edit' }));
  const draft = () => (inSpec().getByRole('textbox', { name: 'Spec text' }) as HTMLTextAreaElement).value;
  await user.clear(inSpec().getByRole('textbox', { name: 'Spec text' }));
  await user.type(inSpec().getByRole('textbox', { name: 'Spec text' }), 'my draft');
  await user.click(inSpec().getByRole('button', { name: 'Side by side' }));
  expect(split()).toBe(true);
  expect(draft()).toBe('my draft');
  expect(inSpec().getByRole('button', { name: 'Full window' })).toBeTruthy();
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  expect(draft()).toBe('my draft');
  await user.click(inSpec().getByRole('button', { name: 'Full window' }));
  expect(fullWindow()).toBe(true);
  expect(draft()).toBe('my draft');
  await user.click(inSpec().getByRole('button', { name: 'Side by side' }));
  await user.click(inSpec().getByRole('button', { name: 'Cancel' }));
  expect(split()).toBe(true);
  await user.click(inSpec().getByRole('button', { name: 'Source' }));
  expect(fullWindow()).toBe(true);
});

test('below the desktop width the Spec tab keeps the tabs for Source, Changes and Edit, with no layout button', async () => {
  // Invariant: on a narrow screen the spec is already its own full-width tab: no mode hides the tab list.
  const { user } = await start(false);
  await user.click(screen.getByRole('tab', { name: 'Spec' }));
  for (const name of ['Source', 'Changes since v1', 'Edit']) {
    await user.click(inSpec().getByRole('button', { name }));
    expect(split()).toBe(true);
    expect(inSpec().queryByRole('button', { name: /Full window|Side by side/ })).toBeNull();
  }
});

test("the spec's mode survives the window crossing the desktop breakpoint, and takes the full window again", async () => {
  // Invariant: Source/Changes belong to the page, not the panel: the panel remounting across the breakpoint keeps them.
  const { vp, user } = await start();
  await user.click(inSpec().getByRole('button', { name: 'Source' }));
  await vp.set(false);
  expect(split()).toBe(true);
  await user.click(screen.getByRole('tab', { name: 'Spec' }));
  expect(pressed('Source')).toBe('true');
  await vp.set(true);
  expect(fullWindow()).toBe(true);
  expect(pressed('Source')).toBe('true');
});

test('a jump to an outdated spec thread turns Changes off: the spec shows the rendered version that lists it', async () => {
  // Invariant: a routed spec thread with no line to sit on lands where it is listed, the rendered current version, never
  // behind a diff that doesn't list it; with no mode left on, the spec returns to the split.
  const outdated: Thread = {
    id: 't5', anchor: { kind: 'spec', version: 1, startLine: 1, endLine: 1, linesHash: 'h', drifted: false }, quote: ['# Port v1'],
    status: 'open', outdated: { round: 1, seq: 3, at: 'x' }, openedBy: { kind: 'human' }, createdAt: 'x',
    messages: [{ id: 'm1', author: { kind: 'human' }, body: 'about t5', at: 'x', round: 1 }],
  };
  const { user } = await start(true, [outdated]);
  await user.click(inSpec().getByRole('button', { name: 'Changes since v1' }));
  await user.click(inSpec().getByRole('button', { name: 'Side by side' }));
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  expect(pressed('Changes since v1')).toBe('true');
  await user.click(within(await screen.findByRole('region', { name: 'Open threads' })).getByRole('button', { name: 'Spec v1 · L1' }));
  await waitFor(() => expect(pressed('Changes since v1')).toBe('false'));
  expect(inSpec().queryByRole('grid', { name: 'Changes from v1 to v2' })).toBeNull();
  expect(inSpec().getByRole('heading', { name: 'Port' })).toBeTruthy();
  expect(within(inSpec().getByRole('region', { name: 'Spec threads' })).getByRole('article', { name: 'Thread t5' })).toBeTruthy();
  expect(split()).toBe(true);
});
