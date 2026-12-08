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
// The pair session's row (the drafting session's title starts the same way).
const PAIR_ROW = /^Validate the port(?! \()/;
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

        const card = (title) => page.getByRole('article', { name: title });
        const element = async (name, locator) => {
          const file = path.join(outDir, `${name}-${scheme}-${vp}.png`);
          await locator.screenshot({ path: file, animations: 'disabled' });
          console.log(`screenshot: ${file}`);
        };

        await open(q(), page.getByRole('link', { name: PAIR_ROW }));
        const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
        if (dark !== (scheme === 'dark')) throw new Error(`${scheme}: html.dark is ${dark}`);
        await shot('list');

        // The list's row opens the session on its Round tab: the round in review.
        await page.getByRole('link', { name: PAIR_ROW }).click();
        await page.getByRole('heading', { level: 2, name: 'Validate the port' }).waitFor();
        await card('Say which ports are valid').waitFor();
        await shot('round');
        // One shot per card state, and the user's own changes.
        await element('card-edited', card('Say which ports are valid'));
        await element('card-entangled', card('Listen on loopback only'));
        await element('card-lost', card('Test port 0'));
        await element('user-changes', page.getByRole('region', { name: 'Your changes outside any proposal' }));
        if (phone) {
          await page.getByRole('tab', { name: /Spec/ }).click();
          await page.getByRole('region', { name: 'Spec' }).getByRole('heading', { name: 'Scope' }).waitFor();
          await shot('spec');
        }
        // The spec's changes from v1 (the worker added a line).
        if (phone) await page.getByRole('tab', { name: /Spec/ }).click();
        const spec = page.getByRole('region', { name: 'Spec' });
        await spec.getByRole('button', { name: 'Changes since v1' }).click();
        await spec.getByRole('grid', { name: 'Changes from v1 to v2' }).waitFor();
        await element('spec-changes', spec);
        await spec.getByRole('button', { name: 'Changes since v1' }).click();
        // The drafting session: the banner, a read-only card, what is not proposed yet.
        await open(q({ session: world.drafting.id }), page.getByRole('region', { name: 'Not proposed' }));
        await shot('round-drafting');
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
    // Embedded in cc (a stand-in bridge: only its presence matters), Whole worktree's file headers, the proposal cards and
    // the user's changes offer Open in editor.
    await page.addInitScript(() => { window.ccBridge = { session: null, onSession: () => () => {} }; });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize(VIEWPORTS.desktop);
    const embedded = async (name) => {
      await page.screenshot({ path: path.join(outDir, `${name}-light-desktop.png`), animations: 'disabled' });
      console.log(`screenshot: ${path.join(outDir, `${name}-light-desktop.png`)}`);
    };
    await page.goto(q({ session: id, view: 'whole', file: 'src/port.js' }));
    await page.getByRole('link', { name: 'Open in editor' }).waitFor();
    await embedded('whole-embedded');
    await page.goto(q({ session: id }));
    await page.getByRole('article', { name: 'Say which ports are valid' }).getByRole('link', { name: 'Open in editor' }).waitFor();
    await embedded('round-embedded');
    // Rejecting a proposal the user edited asks first.
    await page.getByRole('article', { name: 'Say which ports are valid' }).getByRole('button', { name: 'Reject' }).click();
    await page.getByRole('dialog').waitFor();
    await embedded('reject-edited');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    // A proposal in a file too large to follow by line, which the user then edited: edited, with the note saying why there is no proposed → yours comparison.
    await page.goto(q({ session: world.long.id }));
    const bigCard = page.getByRole('article', { name: 'Correct row ten' });
    await bigCard.getByText(/can’t be compared with the proposal: the file is too large/).waitFor();
    await bigCard.screenshot({ path: path.join(outDir, 'card-too-large-light-desktop.png'), animations: 'disabled' });
    console.log(`screenshot: ${path.join(outDir, 'card-too-large-light-desktop.png')}`);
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
      // The Round tab: a card with a max-length title, an unbroken why and a deep path stays inside the page.
      await page.goto(q({ session: world.long.id }));
      await page.getByRole('article').first().waitFor();
      const card = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const el = document.querySelector('article');
        return { pageOverflow: document.documentElement.scrollWidth - vw, cardPastEdge: el.getBoundingClientRect().right - vw };
      });
      if (card.pageOverflow > 0 || card.cardPastEdge > 0.5) errors.push(`layout round ${size}: ${JSON.stringify(card)}`);
      check('round', await page.evaluate(layout));
      await page.screenshot({ path: path.join(outDir, `long-round-${size}.png`), animations: 'disabled', fullPage: height < 480 });
      // The reject confirm fits the viewport whole (no clipped or scrolled-away control, focus on a visible one), and
      // its Close target is at least 24 px square.
      await page.goto(q({ session: id }));
      await page.getByRole('article', { name: 'Say which ports are valid' }).getByRole('button', { name: 'Reject' }).click();
      await page.getByRole('dialog').waitFor();
      await page.waitForTimeout(250); // the open animation
      const dialog = await page.evaluate(() => {
        const d = document.querySelector('[role="dialog"]');
        const inView = (el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= document.documentElement.clientWidth; };
        const close = [...d.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Close').getBoundingClientRect();
        return {
          scrolls: d.scrollHeight - d.clientHeight > 1,
          clipped: [...d.querySelectorAll('button')].filter((b) => !inView(b)).map((b) => b.textContent.trim()),
          focusHidden: d.contains(document.activeElement) && document.activeElement !== d && !inView(document.activeElement),
          closeSize: [Math.round(close.width), Math.round(close.height)],
        };
      });
      if (dialog.scrolls || dialog.clipped.length || dialog.focusHidden || dialog.closeSize.some((x) => x < 24)) errors.push(`layout reject dialog ${size}: ${JSON.stringify(dialog)}`);
      await page.screenshot({ path: path.join(outDir, `reject-edited-${size}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      console.log(`layout checked: ${size}`);
    }
    if (errors.length) throw new Error(`console/network errors:\n${errors.join('\n')}`);
  }, { headless: true });
} finally {
  await world.cleanup();
}
