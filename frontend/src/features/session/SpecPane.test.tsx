import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SpecVersion, Thread } from '@/lib/types';
import { defaultSpecWidth, SPEC_MIN_PX, SPEC_STEP_PX, specMaxPx } from '@/state/specPane';
import { backend, detail, openSession, viewport } from '@/test/session';

// The desktop spec pane: a divider to resize it, a button and rail to collapse it, both remembered in this browser.

const ROW = 1280;
const V2: SpecVersion = { version: 2, text: '# Port\n\n- range\n', by: { kind: 'human' }, at: 'x', note: null, diff: [{ kind: 'add', oldN: null, newN: 3, text: '- range' }] };
const thread = (over: Partial<Thread>): Thread => ({
  id: 't5', anchor: { kind: 'spec', version: 2, startLine: 1, endLine: 1, linesHash: 'h', drifted: false }, quote: ['# Port'],
  status: 'open', outdated: null, openedBy: { kind: 'human' }, createdAt: 'x',
  messages: [{ id: 'm1', author: { kind: 'human' }, body: 'about t5', at: 'x', round: 1 }], ...over,
});
const OUTDATED = thread({ anchor: { kind: 'spec', version: 1, startLine: 1, endLine: 1, linesHash: 'h', drifted: false }, outdated: { round: 1, seq: 3, at: 'x' } });

let rowWidth = ROW;
beforeEach(() => {
  rowWidth = ROW;
  // The row is the element holding the aside: it is the one measured (happy-dom has no layout).
  const real = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const r = real.call(this);
    return this.querySelector(':scope > aside') ? { ...r.toJSON(), width: rowWidth } as DOMRect : r;
  });
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
});
const realScroll = Element.prototype.scrollIntoView;
afterEach(() => { vi.restoreAllMocks(); Element.prototype.scrollIntoView = realScroll; });

async function start({ wide = true, threads = [], search = '', stored = {} }: { wide?: boolean; threads?: Thread[]; search?: string; stored?: Record<string, string> } = {}) {
  for (const [k, v] of Object.entries(stored)) localStorage.setItem(`code-together:${k}`, v);
  const vp = viewport(wide);
  backend(() => detail({ spec: V2, threads }, { specVersion: 2 }));
  openSession(search);
  const user = userEvent.setup();
  await screen.findByRole('tablist', { hidden: true });
  return { vp, user };
}
const handle = () => screen.getByRole('separator', { name: 'Resize spec panel' });
const num = (name: string) => Number(handle().getAttribute(name));
const stored = (k: string) => localStorage.getItem(`code-together:${k}`);
const rail = () => screen.queryByRole('button', { name: 'Show spec panel' });
const hide = () => screen.queryByRole('button', { name: 'Hide spec panel' });
const specRegion = () => screen.queryByRole('region', { name: 'Spec' });
const aside = () => screen.getByRole('region', { name: 'Spec' }).closest('aside')!;

test('the divider is a named separator with the pane bounds and its current width, controlling the aside', async () => {
  // Invariant: the divider announces itself as the spec pane's resizer with min, max and current width from the pane's rules.
  await start();
  expect(num('aria-valuemin')).toBe(SPEC_MIN_PX);
  expect(num('aria-valuemax')).toBe(specMaxPx(ROW));
  expect(num('aria-valuenow')).toBe(defaultSpecWidth(ROW));
  expect(handle().getAttribute('aria-controls')).toBe(aside().id);
});

test('arrow keys step the width and store it; End and Home go to the bounds; a key at its bound stores nothing', async () => {
  // Invariant: keyboard resizing moves by a step within the bounds and remembers only a width that actually changed.
  const { user } = await start();
  handle().focus();
  await user.keyboard('{ArrowRight}');
  expect(num('aria-valuenow')).toBe(defaultSpecWidth(ROW) + SPEC_STEP_PX);
  expect(stored('specWidth')).toBe(String(defaultSpecWidth(ROW) + SPEC_STEP_PX));
  await user.keyboard('{End}');
  expect(num('aria-valuenow')).toBe(specMaxPx(ROW));
  expect(aside().style.width).toBe(`${specMaxPx(ROW)}px`);
  localStorage.removeItem('code-together:specWidth');
  await user.keyboard('{ArrowRight}');
  expect(stored('specWidth')).toBeNull();
  await user.keyboard('{Home}');
  expect(num('aria-valuenow')).toBe(SPEC_MIN_PX);
  expect(stored('specWidth')).toBe(String(SPEC_MIN_PX));
  localStorage.removeItem('code-together:specWidth');
  await user.keyboard('{ArrowLeft}');
  expect(stored('specWidth')).toBeNull();
});

test('a drag commits once on release, clamped to the bounds; a cancelled drag restores the width and stores nothing', async () => {
  // Invariant: dragging previews live, remembers the width once on release within [min, max], and a cancel leaves no trace.
  await start();
  const from = defaultSpecWidth(ROW);
  const setItem = vi.spyOn(localStorage, 'setItem');
  fireEvent.pointerDown(handle(), { pointerId: 1, button: 0, clientX: 300 });
  fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 340 });
  expect(aside().style.width).toBe(`${from + 40}px`);
  expect(num('aria-valuenow')).toBe(from + 40);
  fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 9999 });
  fireEvent.pointerUp(handle(), { pointerId: 1, clientX: 9999 });
  expect(setItem).toHaveBeenCalledTimes(1);
  expect(stored('specWidth')).toBe(String(specMaxPx(ROW)));
  expect(num('aria-valuenow')).toBe(specMaxPx(ROW));

  fireEvent.pointerDown(handle(), { pointerId: 2, button: 0, clientX: 600 });
  fireEvent.pointerMove(handle(), { pointerId: 2, clientX: -9999 });
  fireEvent.pointerUp(handle(), { pointerId: 2, clientX: -9999 });
  expect(stored('specWidth')).toBe(String(SPEC_MIN_PX));

  setItem.mockClear();
  fireEvent.pointerDown(handle(), { pointerId: 3, button: 0, clientX: 300 });
  fireEvent.pointerMove(handle(), { pointerId: 3, clientX: 340 });
  fireEvent.pointerCancel(handle(), { pointerId: 3 });
  expect(aside().style.width).toBe(`${SPEC_MIN_PX}px`);
  expect(num('aria-valuenow')).toBe(SPEC_MIN_PX);
  expect(setItem).not.toHaveBeenCalled();
});

test('a stored width is restored on load', async () => {
  // Invariant: the chosen width survives a reload.
  const wanted = SPEC_MIN_PX + 100;
  await start({ stored: { specWidth: String(wanted) } });
  expect(num('aria-valuenow')).toBe(wanted);
  expect(aside().style.width).toBe(`${wanted}px`);
});

test('a stored width above the maximum renders at the maximum and stays stored', async () => {
  // Invariant: fitting a width to a narrow row renders the clamped maximum and never rewrites the choice.
  rowWidth = 900;
  await start({ stored: { specWidth: '2000' } });
  expect(num('aria-valuenow')).toBe(specMaxPx(900));
  expect(aside().style.width).toBe(`${specMaxPx(900)}px`);
  expect(stored('specWidth')).toBe('2000');
});

test('an invalid stored width renders the default', async () => {
  // Invariant: a stored value that is not a width of at least the minimum is ignored.
  await start({ stored: { specWidth: 'abc' } });
  expect(num('aria-valuenow')).toBe(defaultSpecWidth(ROW));
});

test('Hide spec panel collapses to a rail and focuses it; the rail reopens the same panel and focuses Hide', async () => {
  // Invariant: collapse hides (never unmounts) the panel, is remembered, and focus follows the toggle to the opposite button.
  const { user } = await start();
  const section = screen.getByRole('region', { name: 'Spec' });
  expect(hide()!.getAttribute('aria-expanded')).toBe('true');
  await user.click(hide()!);
  expect(specRegion()).toBeNull();
  expect(rail()!.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(rail());
  expect(stored('specCollapsed')).toBe('1');
  expect(screen.queryByRole('separator')).toBeNull();
  await user.click(rail()!);
  expect(screen.getByRole('region', { name: 'Spec' })).toBe(section);
  expect(document.activeElement).toBe(hide());
  expect(stored('specCollapsed')).toBe('0');
  expect(rail()).toBeNull();
});

test('a stored collapsed state shows the rail and hides the panel on load, without taking focus', async () => {
  // Invariant: collapsed is restored on load; loading never moves focus.
  await start({ stored: { specCollapsed: '1' } });
  expect(rail()).toBeTruthy();
  expect(specRegion()).toBeNull();
  expect(document.activeElement).toBe(document.body);
});

test('a jump to an outdated spec thread expands a collapsed pane and lands on its card, focused', async () => {
  // Invariant: the jump's arrival (focus on the routed card) works when the pane was collapsed: the card is never
  // looked for inside a hidden pane, and the expanded state is remembered.
  const { user } = await start({ threads: [OUTDATED], stored: { specCollapsed: '1' } });
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  await user.click(within(await screen.findByRole('region', { name: 'Open threads' })).getByRole('button', { name: 'Spec v1 · L1' }));
  const card = await within(await screen.findByRole('region', { name: 'Spec threads' })).findByRole('article', { name: 'Thread t5' });
  await waitFor(() => expect(document.activeElement).toBe(card));
  expect(rail()).toBeNull();
  expect(stored('specCollapsed')).toBe('0');
});

test('a cold link to an outdated spec thread over a collapsed pane expands it and scrolls its card into view without taking focus', async () => {
  // Invariant: a bare `thread=` link lands (scroll) on the card in a pane that was collapsed, leaving focus where it was.
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  await start({ threads: [OUTDATED], search: 'thread=t5', stored: { specCollapsed: '1' } });
  const card = await within(await screen.findByRole('region', { name: 'Spec threads' })).findByRole('article', { name: 'Thread t5' });
  await waitFor(() => expect(scroll.mock.contexts).toContain(card));
  expect(document.activeElement).not.toBe(card);
  expect(rail()).toBeNull();
});

test('below the desktop width a jump to an outdated spec thread leaves the stored collapsed choice alone', async () => {
  // Invariant: the auto-expand is a desktop-pane matter; a phone jump never rewrites the remembered choice.
  const { user } = await start({ wide: false, threads: [OUTDATED], stored: { specCollapsed: '1' } });
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  await user.click(within(await screen.findByRole('region', { name: 'Open threads' })).getByRole('button', { name: 'Spec v1 · L1' }));
  await within(await screen.findByRole('region', { name: 'Spec threads' })).findByRole('article', { name: 'Thread t5' });
  expect(stored('specCollapsed')).toBe('1');
});

const LIVE = thread({ id: 't6', messages: [{ id: 'm2', author: { kind: 'human' }, body: 'about t6', at: 'x', round: 1 }] });
const jumpTo = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('tab', { name: /Threads/ }));
  await user.click(within(await screen.findByRole('region', { name: 'Open threads' })).getByRole('button', { name }));
};
const paneCard = async () => within(await screen.findByRole('region', { name: 'Spec threads' })).findByRole('article', { name: 'Thread t5' });

test('clicking the same outdated-thread jump again, after Hide, reopens the pane and lands on the card', async () => {
  // Invariant: every jump to an outdated spec thread shows the pane and lands on its card, even when the route is unchanged.
  const { user } = await start({ threads: [OUTDATED], stored: { specCollapsed: '1' } });
  await jumpTo(user, 'Spec v1 · L1');
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Spec threads' }).querySelector('article')));
  await user.click(hide()!);
  expect(rail()).toBeTruthy();
  await user.click(within(screen.getByRole('region', { name: 'Open threads' })).getByRole('button', { name: 'Spec v1 · L1' }));
  expect(rail()).toBeNull();
  expect(stored('specCollapsed')).toBe('0');
  const card = await paneCard();
  await waitFor(() => expect(document.activeElement).toBe(card));
});

test('a jump to an outdated thread expands the pane again after the route left it for a live thread and came back', async () => {
  // Invariant: collapsed again after one jump, a later jump to an outdated thread (via a live one and the full window) expands and lands.
  const { user } = await start({ threads: [OUTDATED, LIVE], search: 'thread=t5', stored: { specCollapsed: '1' } });
  await paneCard();
  await user.click(hide()!);
  await jumpTo(user, 'Spec v2 · L1');
  await waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
  await user.click(within(screen.getByRole('region', { name: 'Spec' })).getByRole('button', { name: 'Source' }));
  await screen.findByRole('tablist');
  expect(rail()).toBeTruthy();
  await jumpTo(user, 'Spec v1 · L1');
  const card = await paneCard();
  expect(rail()).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(card));
});

test('going back in history to an outdated spec thread expands a pane collapsed since', async () => {
  // Invariant: arriving at an outdated spec thread by the route alone (history) expands the pane once per arrival,
  // so leaving the thread re-arms it.
  const { user } = await start({ threads: [OUTDATED], search: 'thread=t5', stored: { specCollapsed: '1' } });
  await paneCard();
  await user.click(hide()!);
  history.pushState(null, '', `?session=s-0123456789`);
  window.dispatchEvent(new PopStateEvent('popstate'));
  await waitFor(() => expect(new URLSearchParams(location.search).get('thread')).toBeNull());
  history.back();
  await waitFor(() => expect(rail()).toBeNull());
  expect(specRegion()).toBeTruthy();
});

test('after a jump expanded the pane, Hide collapses it again while the thread stays routed', async () => {
  // Invariant: the jump's expand is one-shot: the user can still collapse the pane afterwards.
  const { user } = await start({ threads: [OUTDATED], search: 'thread=t5', stored: { specCollapsed: '1' } });
  await user.click(await screen.findByRole('button', { name: 'Hide spec panel' }));
  expect(rail()).toBeTruthy();
  expect(specRegion()).toBeNull();
});

test('a link to a live spec thread opens the full window over a collapsed pane; leaving it returns to the rail', async () => {
  // Invariant: full window overrides collapse without forgetting it, and shows no rail, divider or Hide button meanwhile.
  const { user } = await start({ threads: [thread({})], search: 'thread=t5', stored: { specCollapsed: '1' } });
  const spec = await screen.findByRole('region', { name: 'Spec' });
  await waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
  expect(rail()).toBeNull();
  expect(screen.queryByRole('separator')).toBeNull();
  expect(within(spec).queryByRole('button', { name: 'Hide spec panel' })).toBeNull();
  await user.click(within(spec).getByRole('button', { name: 'Source' }));
  await screen.findByRole('tablist');
  expect(rail()).toBeTruthy();
  expect(specRegion()).toBeNull();
});

test('in the full window there is no divider, Hide or rail; Side by side reopens a collapsed pane', async () => {
  // Invariant: the pane's controls belong to the split only; asking for side by side means seeing the spec.
  const { user } = await start({ threads: [thread({})], search: 'thread=t5', stored: { specCollapsed: '1' } });
  const spec = await screen.findByRole('region', { name: 'Spec' });
  await waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
  await user.click(within(spec).getByRole('button', { name: 'Side by side' }));
  await screen.findByRole('tablist');
  expect(hide()).toBeTruthy();
  expect(rail()).toBeNull();
  expect(stored('specCollapsed')).toBe('0');
});

test('below the desktop width there is no divider, Hide or rail, even when collapsed is stored; the Spec tab works', async () => {
  // Invariant: the pane's controls are desktop-only; a phone's Spec tab is unaffected by the stored state.
  const { user } = await start({ wide: false, stored: { specCollapsed: '1' } });
  expect(screen.queryByRole('separator')).toBeNull();
  expect(rail()).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Spec' }));
  expect(screen.getByRole('region', { name: 'Spec' })).toBeTruthy();
  expect(hide()).toBeNull();
});
