// Layout and interaction check of the resizable, collapsible spec pane: seeds one world (seed.mjs), opens the pair session
// on a desktop at each size in SIZES (light and dark), and embedded in a same-origin iframe, then checks: the default width,
// mouse drags (wider, narrower, past both bounds) and that a reload keeps the width, the keyboard (Tab to the divider,
// arrows, End, Home), the window narrowing then widening (the pane fits, the chosen width returns), collapsing by the Hide
// button to the rail (views fill the rest, a reload keeps it, the rail reopens it by keyboard). Fails (non-zero) listing
// every breach: page overflow, a spec header button outside the pane at its narrowest, the divider or rail not spanning the
// row, views narrower than the floor, any console error or failed response other than cc's host files.
// Run: npm run prepare && node harness/playwright/spec-pane.mjs   (shots land in harness/playwright/out/)
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { seed } from './seed.mjs';

const { withPage } = await import(BROWSER);

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(outDir, { recursive: true });

const HOST_URLS = /pluginBridge\.js|pluginTheme\.css/;
const SIZES = [[1440, 900], [1280, 800], [1024, 768], [1280, 300]];
const EMBEDDED = [[1280, 800]];
// Mirrors of the constants in frontend/src/state/specPane.ts (SPEC_MIN_PX, VIEWS_MIN_PX, SPEC_DEFAULT_SHARE, SPEC_DEFAULT_MAX_PX, SPEC_STEP_PX).
const SPEC_MIN = 288, VIEWS_MIN = 512, SHARE = 0.28, DEFAULT_MAX = 512, STEP = 16;
const specMax = (row) => Math.max(SPEC_MIN, row - VIEWS_MIN);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const defaultWidth = (row) => clamp(Math.round(row * SHARE), SPEC_MIN, Math.min(DEFAULT_MAX, specMax(row)));

const world = await seed();
const id = world.session.id;
const breaches = [];
// A spec thread with no line to sit on: a jump to it lists its card in the pane, which may be collapsed.
const outdatedSpec = (await (await fetch(`${world.url}/api/sessions/${id}`)).json()).threads.find((t) => t.anchor.kind === 'spec' && t.outdated);
if (!outdatedSpec) throw new Error('the seeded world has no outdated spec thread');

async function run(page, frame, where, shot, canResize) {
  const fail = (what) => breaches.push(`${where}: ${what}`);
  const near = (a, b, what) => { if (Math.abs(a - b) > 1) fail(`${what}: ${a} ≠ ${b}`); };
  const ready = () => frame.getByRole('heading', { level: 2, name: 'Validate the port' }).waitFor();
  const reload = async () => { await frame.evaluate(() => location.reload()); await ready(); await frame.getByRole('separator').or(frame.getByRole('button', { name: 'Show spec panel' })).first().waitFor(); };
  const handle = frame.getByRole('separator', { name: 'Resize spec panel' });
  const hideBtn = frame.getByRole('button', { name: 'Hide spec panel' });
  const rail = frame.getByRole('button', { name: 'Show spec panel' });
  const geometry = () => frame.evaluate(() => {
    const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
    const aside = document.querySelector('aside');
    const row = aside.parentElement;
    const views = row.lastElementChild;
    const section = aside.querySelector('section[aria-label="Spec"]');
    const sep = document.querySelector('[role="separator"]');
    const railBtn = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Show spec panel');
    return {
      cw: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
      row: r(row), aside: r(aside), asideShown: getComputedStyle(aside).display !== 'none', views: r(views), sep: r(sep), rail: r(railBtn),
      header: [...section.firstElementChild.querySelectorAll('button, select')].map((b) => ({ ...r(b), name: b.getAttribute('aria-label') || b.textContent.trim() })),
    };
  });
  const check = async (state, expectWidth) => {
    const g = await geometry();
    if (g.scrollWidth > g.cw) fail(`${state}: page overflows ${g.scrollWidth} > ${g.cw}`);
    // The floor counts the divider (VIEWS_MIN_PX is the room right of the pane).
    const room = g.views.width + (g.sep ? g.sep.width : 0);
    if (room < VIEWS_MIN - 1) fail(`${state}: views and divider ${room} < ${VIEWS_MIN}`);
    if (g.asideShown) {
      if (expectWidth !== undefined) near(g.aside.width, expectWidth, `${state}: pane width`);
      for (const b of g.header) if (b.width > 0 && (b.left < g.aside.left - 0.5 || b.right > g.aside.right + 0.5)) fail(`${state}: "${b.name}" outside the pane`);
      if (!g.sep) fail(`${state}: no divider`); else { near(g.sep.height, g.row.height, `${state}: divider height`); near(g.sep.left, g.aside.right, `${state}: divider beside the pane`); }
    } else {
      if (!g.rail) fail(`${state}: collapsed without a rail`);
      else { near(g.rail.height, g.row.height, `${state}: rail height`); near(g.views.left, g.rail.right, `${state}: views beside the rail`); }
      near(g.views.right, g.cw, `${state}: views reach the right edge`);
    }
    return g;
  };
  const drag = async (dx) => {
    const b = await handle.boundingBox();
    const x = b.x + b.width / 2, y = b.y + Math.min(b.height / 2, 200);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(Math.max(1, x + dx), y, { steps: 6 });
    await page.mouse.up();
  };

  await frame.evaluate(() => localStorage.clear());
  await reload();
  let g = await check('default');
  const row = g.row.width;
  near(g.aside.width, defaultWidth(row), 'default width');
  await shot('default');
  const min = SPEC_MIN, max = specMax(row);

  // Mouse: wider, narrower, past both bounds; a reload keeps the width.
  const w0 = g.aside.width;
  await drag(60);
  g = await check('drag wider', clamp(w0 + 60, min, max));
  await drag(-30);
  g = await check('drag narrower', clamp(w0 + 30, min, max));
  await drag(5000);
  g = await check('drag past max', max);
  await drag(-5000);
  g = await check('drag past min', min);
  await drag(100);
  const kept = (await geometry()).aside.width;
  await reload();
  await check('after reload', kept);

  // Keyboard: Tab to the divider, then the arrows, End and Home. The narrowest pane is where the header row is tightest.
  await frame.evaluate(() => document.body.focus());
  let reached = false;
  for (let i = 0; i < 60 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await frame.evaluate(() => document.activeElement?.getAttribute('role') === 'separator');
  }
  if (!reached) fail('Tab never reached the divider');
  else {
    await page.keyboard.press('End');
    await check('key End', max);
    await page.keyboard.press('ArrowLeft');
    await check('key ←', max - STEP);
    await page.keyboard.press('Home');
    await check('key Home', min);
    await page.keyboard.press('ArrowRight');
    await check('key →', min + STEP);
    await page.keyboard.press('Home');
    await shot('narrowest');
    await page.keyboard.press('End');
  }

  // The window narrows (the pane fits, never below the views' floor), then widens: the chosen width returns.
  if (canResize) {
    const full = page.viewportSize();
    const narrower = Math.max(1024, full.width - 300);
    await page.setViewportSize({ width: narrower, height: full.height });
    await frame.getByRole('separator').waitFor();
    g = await check('window narrower', specMax((await geometry()).row.width));
    await page.setViewportSize(full);
    await frame.getByRole('separator').waitFor();
    g = await check('window widened again', max);
  }

  // Collapse by state, never a blind click (see the wiki's element-screenshot gotcha), then reopen by keyboard.
  if (await hideBtn.getAttribute('aria-expanded') === 'true') await hideBtn.click();
  await rail.waitFor();
  await check('collapsed');
  await shot('collapsed');
  await reload();
  await check('collapsed after reload');
  await rail.focus();
  await page.keyboard.press('Enter');
  await hideBtn.waitFor();
  if (!(await hideBtn.evaluate((el) => document.activeElement === el))) fail('Hide did not take focus after reopening');
  await check('reopened', max);

  // A link to an outdated spec thread over a collapsed pane expands it and lands: the card lies inside the pane's visible rect.
  if (await hideBtn.getAttribute('aria-expanded') === 'true') await hideBtn.click();
  await rail.waitFor();
  await frame.evaluate(([sid, tid]) => { location.search = `?session=${sid}&thread=${tid}`; }, [id, outdatedSpec.id]);
  await ready();
  await hideBtn.waitFor();
  const card = frame.locator(`aside [aria-label="Thread ${outdatedSpec.id}"]`).first();
  await card.waitFor();
  const inside = () => frame.evaluate((tid) => {
    const aside = document.querySelector('aside');
    const c = aside.querySelector(`[aria-label="Thread ${tid}"]`).getBoundingClientRect();
    const a = aside.getBoundingClientRect();
    return c.top >= a.top - 1 && c.bottom <= a.bottom + 1;
  }, outdatedSpec.id);
  let landed = false;
  for (let i = 0; i < 20 && !landed; i++) { landed = await inside(); if (!landed) await page.waitForTimeout(100); }
  if (!landed) fail('collapsed jump: the routed spec thread is not inside the pane\'s visible area');
  await shot('collapsed-jump');
}

try {
  await withPage(async (page) => {
    const errors = [];
    page.on('console', (m) => {
      if (m.type() === 'error' && !HOST_URLS.test(m.text()) && !/^Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    page.on('response', (r) => { if (r.status() >= 400 && !HOST_URLS.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    const shotter = (name) => async (state) => {
      const file = path.join(outDir, `spec-pane-${state}-${name}.png`);
      await page.screenshot({ path: file, animations: 'disabled' });
      console.log(`screenshot: ${file}`);
    };

    for (const [width, height] of SIZES) {
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        await page.goto(`${world.url}/?session=${id}`);
        const size = `${width}x${height}`;
        await run(page, page.mainFrame(), `${size} ${scheme}`, shotter(`${scheme}-${size}`), width > 1024);
        console.log(`checked: ${size} ${scheme}`);
      }
    }

    await page.addInitScript(() => { window.ccBridge = { session: null, onSession: () => () => {} }; });
    await page.emulateMedia({ colorScheme: 'light' });
    for (const [width, height] of EMBEDDED) {
      await page.route(`${world.url}/__host*`, (route) => route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><body style="margin:0;background:#888"><iframe src="/?session=${id}" style="width:${width}px;height:${height}px;border:0"></iframe></body>`,
      }));
      await page.setViewportSize({ width: width + 200, height: height + 200 });
      await page.goto(`${world.url}/__host`);
      const frame = await (await page.locator('iframe').elementHandle()).contentFrame();
      await run(page, frame, `embedded ${width}x${height}`, shotter(`embedded-${width}x${height}`), false);
      await page.unroute(`${world.url}/__host*`);
      console.log(`checked: embedded ${width}x${height}`);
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
console.log('spec-pane: no breaches');
