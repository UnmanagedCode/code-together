// Visual check of the UI: seeds one world (seed.mjs), then screenshots each screen in light and dark at desktop and
// phone width, and fails on console errors other than the two host URLs that 404 outside cc.
// Run: npm run prepare && node harness/playwright/snap.mjs   (shots land in harness/playwright/out/)
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { LONG, seed } from './seed.mjs';

const { withPage } = await import(BROWSER);

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(outDir, { recursive: true });

const HOST_URLS = /pluginBridge\.js|pluginTheme\.css/;
const VIEWPORTS = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };

const world = await seed();
const id = world.session.id;
const q = (o = {}) => `${world.url}/?${new URLSearchParams(o)}`;
const commit = world.commits.find((c) => c.subject === 'Validate the port range');
try {
  await withPage(async (page) => {
    const errors = [];
    // Chromium words a failed load as a generic "Failed to load resource" line with no URL, so judge failures by response URL.
    page.on('console', (m) => {
      if (m.type() === 'error' && !HOST_URLS.test(m.text()) && !/^Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    page.on('response', (r) => { if (r.status() >= 400 && !HOST_URLS.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [vp, size] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize(size);
        const phone = vp === 'phone';
        const shot = async (name) => {
          const file = path.join(outDir, `${name}-${scheme}-${vp}.png`);
          await page.screenshot({ path: file, animations: 'disabled' });
          console.log(`screenshot: ${file}`);
        };
        const open = async (url, ready) => { await page.goto(url); await ready.first().waitFor(); };
        const diffOf = (p) => page.getByRole('grid', { name: `Changes in ${p}` });

        await open(q(), page.getByRole('link', { name: /Validate the port/ }));
        const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
        if (dark !== (scheme === 'dark')) throw new Error(`${scheme}: html.dark is ${dark}`);
        await shot('list');

        // The list's row opens the session on its Round tab.
        await page.getByRole('link', { name: /Validate the port/ }).click();
        await page.getByRole('heading', { level: 2, name: 'Validate the port' }).waitFor();
        if (phone) {
          await page.getByRole('list', { name: 'Round files' }).waitFor();
          await shot('round-files');
          await page.getByRole('tab', { name: /Spec/ }).click();
          await page.getByRole('region', { name: 'Spec' }).getByRole('heading', { name: 'Scope' }).waitFor();
          await shot('spec');
        }
        await open(q({ session: id, view: 'round', file: 'src/port.js' }), diffOf('src/port.js'));
        await shot('round');
        await open(q({ session: id, view: 'staged', ...(phone ? { file: 'README.md' } : {}) }), diffOf('README.md'));
        await shot('staged');
        await open(q({ session: id, view: 'whole' }), page.getByRole('navigation', { name: 'Commits' }));
        if (!phone) await page.getByRole('grid').first().waitFor();
        await shot('whole');
        if (phone) {
          await open(q({ session: id, view: 'whole', file: 'src/port.js' }), diffOf('src/port.js'));
          await shot('whole-file');
        }
        await page.goto(q({ session: id, view: 'whole' }));
        await page.getByRole('button', { name: /Validate the port range/ }).click();
        await page.getByText(/read-only/).first().waitFor({ state: phone ? 'attached' : 'visible' }).catch(() => {});
        if (phone) {
          await page.getByRole('list', { name: 'Whole worktree files' }).getByRole('button', { name: /port\.js/ }).click();
        }
        await diffOf('src/port.js').waitFor();
        await page.getByText(`commit ${commit.short} · read-only`).waitFor();
        await shot('whole-commit');
      }
    }
    // Embedded in cc (a stand-in bridge: only its presence matters), Whole worktree's file headers offer Open in editor.
    await page.addInitScript(() => { window.ccBridge = { session: null, onSession: () => () => {} }; });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize(VIEWPORTS.desktop);
    await page.goto(q({ session: id, view: 'whole', file: 'src/port.js' }));
    await page.getByRole('link', { name: 'Open in editor' }).waitFor();
    await page.screenshot({ path: path.join(outDir, 'whole-embedded-light-desktop.png'), animations: 'disabled' });
    console.log(`screenshot: ${path.join(outDir, 'whole-embedded-light-desktop.png')}`);
    // Layout with max-length unbroken names: no page overflow, the round chip never overlapped, the tabs in their own
    // box, and on a short viewport the views still get room (the page scrolls as a whole).
    await page.emulateMedia({ colorScheme: 'light' });
    const SIZES = [[1280, 800], [1024, 768], [900, 700], [390, 844], [320, 568], [390, 200]];
    const layout = () => {
      const vw = document.documentElement.clientWidth;
      const box = (el) => el.getBoundingClientRect();
      const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const chip = [...document.querySelectorAll('header [data-slot="badge"]')].find((el) => el.offsetParent);
      const texts = [...document.querySelectorAll('header h2, header p span')];
      const tabs = document.querySelector('[role="tablist"]');
      return {
        pageOverflow: document.documentElement.scrollWidth - vw,
        chipOverlapped: !!chip && texts.some((t) => overlap(box(t), box(chip))),
        textPastEdge: texts.some((t) => box(t).right > vw + 0.5),
        tabsPastEdge: tabs ? box(tabs).right - vw : 0,
        scrollable: document.documentElement.scrollHeight - innerHeight,
      };
    };
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      const size = `${width}x${height}`;
      const check = (where, m) => {
        if (m.pageOverflow > 0 || m.chipOverlapped || m.textPastEdge || m.tabsPastEdge > 0.5) errors.push(`layout ${where} ${size}: ${JSON.stringify(m)}`);
      };
      await page.goto(q());
      await page.getByRole('link', { name: new RegExp(LONG.title) }).waitFor();
      check('list', await page.evaluate(layout));
      await page.screenshot({ path: path.join(outDir, `long-list-${size}.png`), animations: 'disabled' });
      await page.goto(q({ session: world.long.id, view: 'whole' }));
      await page.getByRole('navigation', { name: 'Commits' }).waitFor();
      const m = await page.evaluate(layout);
      check('session', m);
      if (height < 480 && m.scrollable <= 0) errors.push(`layout session ${size}: a short viewport must scroll the page to reach the views`);
      await page.screenshot({ path: path.join(outDir, `long-session-${size}.png`), animations: 'disabled', fullPage: height < 480 });
      console.log(`layout checked: ${size}`);
    }
    if (errors.length) throw new Error(`console/network errors:\n${errors.join('\n')}`);
  }, { headless: true });
} finally {
  await world.cleanup();
}
