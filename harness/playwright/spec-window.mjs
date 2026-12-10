// Layout check of the full-window spec: seeds one world (seed.mjs), opens the pair session (spec v3, with a diff from v2)
// at each size in SIZES, and in each spec state (rendered, Source, Changes since v2, Edit, and Edit put side by side on
// a desktop) measures the layout with getBoundingClientRect. On a desktop (DESKTOP_QUERY in SessionView.tsx) a full state
// must span the content area under an unchanged header with the views hidden; rendered and side by side must keep the
// spec in the left pane beside visible views; below it there is no layout button and the tabs stay. Every state: no page
// overflow, the spec's rows inside their container, the header inside the page; at a short height the page scrolls and
// Save and the layout button can be scrolled into view. The same checks run embedded in a same-origin iframe sized in
// EMBEDDED. Fails (non-zero) listing every breach, console or page error and ≥ 400 response other than cc's host files.
// Run: npm run prepare && node harness/playwright/spec-window.mjs   (shots land in harness/playwright/out/)
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { seed } from './seed.mjs';

const { withPage } = await import(BROWSER);

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(outDir, { recursive: true });

const HOST_URLS = /pluginBridge\.js|pluginTheme\.css/;
const SIZES = [[1440, 900], [1280, 800], [1024, 768], [1280, 300], [1024, 300], [900, 700], [375, 667], [375, 300], [320, 568], [320, 300]];
/** Sizes also shot, in light and dark. */
const SHOT = new Set(['1280x800', '375x667']);
const EMBEDDED = [[1280, 800], [1024, 300], [375, 667]];
/** `DESKTOP_QUERY` (64rem) and the page's short breakpoint (30rem), in px. */
const DESKTOP = 1024;
const SHORT = 480;
// Mirrors SPEC_MIN_PX and specMaxPx in frontend/src/state/specPane.ts (VIEWS_MIN_PX is 512).
const SPEC_MIN = 288;
const specMax = (row) => Math.max(SPEC_MIN, row - 512);

const world = await seed();
const id = world.session.id;
const breaches = [];

/** Measures the page in `frame` for spec state `state`; pushes a breach for each rule broken. `base` carries the rendered state's header height. */
async function measure(frame, where, state, base) {
  const m = await frame.evaluate(() => {
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const header = document.querySelector('header');
    const aside = document.querySelector('aside');
    const column = header.nextElementSibling.lastElementChild;
    const section = document.querySelector('section[aria-label="Spec"]');
    const container = section.parentElement;
    const buttons = [...document.querySelectorAll('button')].filter((b) => /^(Full window|Side by side)$/.test(b.textContent.trim())).map((b) => b.textContent.trim());
    const cw = document.documentElement.clientWidth;
    return {
      cw, iw: innerWidth, ih: innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight,
      header: rect(header), aside: rect(aside), column: column === aside ? null : rect(column), columnDisplay: column === aside ? null : getComputedStyle(column).display,
      tablist: rect(document.querySelector('[role="tablist"]')), container: rect(container), buttons,
      rows: [...section.children].map((c) => ({ tag: `${c.tagName.toLowerCase()}${c.getAttribute('aria-label') ? `[${c.getAttribute('aria-label')}]` : ''}`, ...rect(c) })),
      headerOut: [...header.querySelectorAll('*')].map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ e, r }) => r.width > 0 && getComputedStyle(e).visibility !== 'hidden' && (r.left < -0.5 || r.right > cw + 0.5)).map(({ e }) => e.textContent.trim().slice(0, 40)),
      textarea: !!document.querySelector('textarea[aria-label="Spec text"]'),
      pressed: [...section.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent.trim()),
    };
  });
  const fail = (what) => breaches.push(`${where} ${state}: ${what}`);
  const near = (a, b) => Math.abs(a - b) <= 1;
  const desktop = m.iw >= DESKTOP;
  const short = m.ih <= SHORT;
  const full = desktop && ['source', 'changes', 'edit'].includes(state);
  if (m.scrollWidth > m.cw) fail(`page overflows: scrollWidth ${m.scrollWidth} > ${m.cw}`);
  for (const r of m.rows) if (r.width > 0 && (r.left < m.container.left - 0.5 || r.right > m.container.right + 0.5)) fail(`${r.tag} [${r.left}, ${r.right}] outside its container [${m.container.left}, ${m.container.right}]`);
  if (m.headerOut.length) fail(`header text outside the page: ${JSON.stringify(m.headerOut)}`);
  if (state === 'rendered') base.header = m.header.height;
  if (desktop) {
    if (!m.aside) { fail('no aside on a desktop'); return m; }
    if (full) {
      if (!near(m.aside.left, 0) || !near(m.aside.right, m.cw)) fail(`spec spans [${m.aside.left}, ${m.aside.right}], not [0, ${m.cw}]`);
      if (!near(m.aside.top, m.header.bottom)) fail(`spec top ${m.aside.top} ≠ header bottom ${m.header.bottom}`);
      if (!short && !near(m.aside.bottom, m.ih)) fail(`spec bottom ${m.aside.bottom} ≠ viewport bottom ${m.ih}`);
      if (m.columnDisplay !== 'none') fail(`views column is display:${m.columnDisplay}`);
      if (m.tablist && (m.tablist.width > 0 || m.tablist.height > 0)) fail(`tab list has a ${m.tablist.width}×${m.tablist.height} box`);
      if (!m.buttons.includes('Side by side')) fail(`no Side by side button (${JSON.stringify(m.buttons)})`);
    } else {
      if (m.aside.width < SPEC_MIN - 0.5 || m.aside.width > specMax(m.cw) + 0.5) fail(`spec pane width ${m.aside.width} outside [${SPEC_MIN}, ${specMax(m.cw)}]`);
      if (m.columnDisplay === 'none' || !m.column || m.column.width === 0) fail('views column not visible');
      else if (m.column.left < m.aside.right - 0.5) fail(`views column left ${m.column.left} < spec right ${m.aside.right}`);
      if (!m.tablist || m.tablist.width === 0) fail('tab list not visible');
      if (state === 'side' && !m.textarea) fail('the edit box is gone side by side');
      if (state === 'side' && !m.buttons.includes('Full window')) fail(`no Full window button (${JSON.stringify(m.buttons)})`);
      if (state === 'rendered' && m.buttons.length) fail(`layout button on the rendered spec: ${JSON.stringify(m.buttons)}`);
    }
    if (base.header !== undefined && !near(m.header.height, base.header)) fail(`header height ${m.header.height} ≠ rendered ${base.header}`);
  } else {
    if (m.buttons.length) fail(`layout button below the desktop width: ${JSON.stringify(m.buttons)}`);
    if (m.container.left < -0.5 || m.container.right > m.cw + 0.5) fail(`spec region [${m.container.left}, ${m.container.right}] outside [0, ${m.cw}]`);
    if (!m.tablist || m.tablist.width === 0) fail('tab list not visible');
  }
  if (short && m.scrollHeight <= m.ih) fail(`short page does not scroll: scrollHeight ${m.scrollHeight} ≤ ${m.ih}`);
  return m;
}

/** A locator scrolled into view must land inside the frame's viewport. */
async function reachable(frame, where, state, locator, what) {
  await locator.scrollIntoViewIfNeeded();
  const r = await locator.evaluate((el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, ih: innerHeight, cw: document.documentElement.clientWidth }; });
  if (r.top < -0.5 || r.bottom > r.ih + 0.5 || r.left < -0.5 || r.right > r.cw + 0.5) breaches.push(`${where} ${state}: ${what} not in view after scrolling: ${JSON.stringify(r)}`);
}

/** Walks the spec through every state in `frame` (already showing the session), measuring each; `shot(state)` after each measure. */
async function walk(frame, where, shot) {
  const narrow = (await frame.evaluate(() => innerWidth)) < DESKTOP;
  const short = (await frame.evaluate(() => innerHeight)) <= SHORT;
  if (narrow) await frame.getByRole('tab', { name: 'Spec' }).click();
  const spec = frame.getByRole('region', { name: 'Spec', exact: true });
  await spec.getByRole('button', { name: 'Source' }).waitFor();
  // Toggles are set by state, never flipped blindly (see the wiki's element-screenshot gotcha).
  const toggle = async (name, on) => {
    const b = spec.getByRole('button', { name });
    if ((await b.getAttribute('aria-pressed') === 'true') !== on) await b.click();
  };
  const base = {};
  const step = async (state) => { await frame.evaluate(() => window.scrollTo(0, 0)); await measure(frame, where, state, base); await shot(state); };
  await step('rendered');
  await toggle('Source', true);
  await spec.getByRole('grid', { name: 'Spec v3 source' }).waitFor();
  await step('source');
  await toggle('Source', false);
  await toggle('Changes since v2', true);
  await spec.getByRole('grid', { name: 'Changes from v2 to v3' }).waitFor();
  await step('changes');
  await toggle('Changes since v2', false);
  await spec.getByRole('button', { name: 'Edit' }).click();
  await spec.getByRole('textbox', { name: 'Spec text' }).waitFor();
  await step('edit');
  if (short) {
    await reachable(frame, where, 'edit', spec.getByRole('button', { name: 'Save as v4' }), 'Save as v4');
    if (!narrow) await reachable(frame, where, 'edit', spec.getByRole('button', { name: 'Side by side' }), 'Side by side');
  }
  if (!narrow) {
    await spec.getByRole('button', { name: 'Side by side' }).click();
    await spec.getByRole('button', { name: 'Full window' }).waitFor();
    await step('side');
    if (short) await reachable(frame, where, 'side', spec.getByRole('button', { name: 'Full window' }), 'Full window');
  }
  await spec.getByRole('button', { name: 'Cancel' }).click();
  await spec.getByRole('textbox', { name: 'Spec text' }).waitFor({ state: 'detached' });
  await measure(frame, where, 'after cancel', base);
}

try {
  await withPage(async (page) => {
    const errors = [];
    // Chromium words a failed load as a generic "Failed to load resource" line with no URL, so judge failures by response URL.
    page.on('console', (m) => {
      if (m.type() === 'error' && !HOST_URLS.test(m.text()) && !/^Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    page.on('response', (r) => { if (r.status() >= 400 && !HOST_URLS.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    const ready = (frame) => frame.getByRole('heading', { level: 2, name: 'Validate the port' }).waitFor();

    for (const [width, height] of SIZES) {
      const size = `${width}x${height}`;
      for (const scheme of SHOT.has(size) ? ['light', 'dark'] : ['light']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        await page.goto(`${world.url}/?session=${id}`);
        await ready(page.mainFrame());
        await walk(page.mainFrame(), `${size} ${scheme}`, async (state) => {
          if (!SHOT.has(size)) return;
          const file = path.join(outDir, `spec-full-${state}-${scheme}-${size}.png`);
          await page.screenshot({ path: file, animations: 'disabled' });
          console.log(`screenshot: ${file}`);
        });
        console.log(`layout checked: ${size} ${scheme}`);
      }
    }

    // Embedded in cc: the plugin page in a same-origin iframe smaller than the window, with a stand-in bridge.
    await page.addInitScript(() => { window.ccBridge = { session: null, onSession: () => () => {} }; });
    await page.emulateMedia({ colorScheme: 'light' });
    for (const [width, height] of EMBEDDED) {
      const size = `${width}x${height}`;
      await page.route(`${world.url}/__host*`, (route) => route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><body style="margin:0;background:#888"><iframe src="/?session=${id}" style="width:${width}px;height:${height}px;border:0"></iframe></body>`,
      }));
      await page.setViewportSize({ width: width + 200, height: height + 200 });
      await page.goto(`${world.url}/__host`);
      const frame = await (await page.locator('iframe').elementHandle()).contentFrame();
      await ready(frame);
      await walk(frame, `embedded ${size}`, async (state) => {
        const file = path.join(outDir, `spec-full-embedded-${state}-${size}.png`);
        await page.screenshot({ path: file, animations: 'disabled' });
        console.log(`screenshot: ${file}`);
      });
      await page.unroute(`${world.url}/__host*`);
      console.log(`layout checked: embedded ${size}`);
    }
    if (errors.length) breaches.push(...errors.map((e) => `console/network: ${e}`));
  }, { headless: true });
} finally {
  await world.cleanup();
}
if (breaches.length) {
  console.error(`${breaches.length} breach(es):\n${breaches.join('\n')}`);
  process.exit(1);
}
console.log('spec-window: no breaches');
