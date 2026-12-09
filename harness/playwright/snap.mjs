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
        // A proposal with a thread (replied by the worker): flagged commented, its thread on the card.
        await element('card-commented', card('Exit 2 on a bad port'));
        if (phone) {
          await page.getByRole('tab', { name: /Spec/ }).click();
          await page.getByRole('region', { name: 'Spec', exact: true }).getByRole('heading', { name: 'Scope' }).waitFor();
          await shot('spec');
        }
        // The spec's changes from v2 (the worker trimmed a line).
        if (phone) await page.getByRole('tab', { name: /Spec/ }).click();
        const spec = page.getByRole('region', { name: 'Spec', exact: true });
        await spec.getByRole('button', { name: 'Changes since v2' }).click();
        await spec.getByRole('grid', { name: 'Changes from v2 to v3' }).waitFor();
        await element('spec-changes', spec);
        // A shot of the whole (tall) panel can cross the desktop breakpoint for a moment, remounting the panel with its
        // toggles reset: set each toggle by its state, never by flipping it.
        const toggle = async (name, on) => {
          const b = spec.getByRole('button', { name });
          if ((await b.getAttribute('aria-pressed') === 'true') !== on) await b.click();
        };
        await toggle('Changes since v2', false);
        // The spec's source: its live thread under its line; selecting a line opens the composer.
        await toggle('Source', true);
        const source = spec.getByRole('grid', { name: 'Spec v3 source' });
        await source.getByRole('article', { name: `Thread ${world.threads.spec}` }).waitFor();
        await source.getByRole('gridcell', { name: /^new line 7\b/ }).focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('c');
        await spec.getByRole('form', { name: 'Comment on Spec v3 · L7' }).waitFor();
        await shot('spec-source');
        await spec.getByRole('button', { name: 'Cancel' }).click();
        await toggle('Source', false);
        // The Threads tab: open threads with their places (the outdated one quoting the lines it was on), then resolved.
        await open(q({ session: id, view: 'threads' }), page.getByRole('article', { name: `Thread ${world.threads.outdated}` }));
        await shot('threads');
        await element('thread-outdated', page.getByRole('article', { name: `Thread ${world.threads.outdated}` }));
        await page.getByRole('button', { name: /^Resolved/ }).click();
        await page.getByRole('article', { name: `Thread ${world.threads.session}` }).waitFor();
        await shot('threads-resolved');
        // Line threads in Whole worktree: the re-anchored one routed (ringed), and a new selection's composer.
        await open(q({ session: id, view: 'whole', file: 'src/serve.js', thread: world.threads.drifted }), page.getByRole('article', { name: `Thread ${world.threads.drifted}` }));
        await shot('whole-thread');
        await open(q({ session: id, view: 'whole', file: 'src/port.js' }), page.getByRole('article', { name: `Thread ${world.threads.replied}` }));
        await diffOf('src/port.js').getByRole('gridcell', { name: /^new line 5\b/ }).focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('c');
        await page.getByRole('form', { name: 'Comment on src/port.js · L5–L6' }).waitFor();
        await shot('whole-composer');
        // A keyboard jump from the Threads tab lands focus on the card it goes to; an outdated thread's lands on its
        // file's outdated list.
        const jumpFocus = async (tid, place) => {
          await open(q({ session: id, view: 'threads' }), page.getByRole('article', { name: `Thread ${tid}` }));
          await page.getByRole('article', { name: `Thread ${tid}` }).getByRole('button', { name: place }).focus();
          await page.keyboard.press('Enter');
          await page.waitForFunction((t) => document.activeElement?.getAttribute('data-thread') === t, tid, { timeout: 5000 })
            .catch(() => errors.push(`jump ${tid} ${scheme} ${vp}: focus did not land on the card`));
        };
        await jumpFocus(world.threads.replied, 'src/port.js · L8');
        await jumpFocus(world.threads.outdated, 'README.md · L5');
        await page.getByRole('region', { name: 'Outdated threads on README.md' }).waitFor();
        await shot('whole-outdated');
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
    // A keyboard jump at a short desktop height lands its focused card in view once the layout settles: the re-anchored
    // line thread (its diff opens context and rows after the card first shows) and the outdated spec thread (the pinned
    // spec panel's card, not the Threads-tab copy beside it).
    for (const [width, height] of [[1024, 260], [1280, 260], [1024, 400]]) {
      await page.setViewportSize({ width, height });
      for (const [tid, place] of [[world.threads.drifted, 'src/serve.js · L15'], [world.threads.specOutdated, 'Spec v2 · L10']]) {
        await page.goto(q({ session: id, view: 'threads' }));
        const from = page.getByRole('region', { name: 'Open threads' }).getByRole('article', { name: `Thread ${tid}` });
        await from.getByRole('button', { name: place }).focus();
        await page.keyboard.press('Enter');
        const landed = await page.waitForFunction((t) => {
          const el = document.activeElement;
          if (el?.getAttribute('data-thread') !== t) return false;
          const r = el.getBoundingClientRect();
          return r.bottom > 0 && r.top < innerHeight;
        }, tid, { timeout: 5000 }).then(() => true, () => false);
        await page.waitForTimeout(500); // past any late layout change: it must still be in view
        const r = await page.evaluate(() => { const b = document.activeElement.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), focus: document.activeElement.getAttribute('data-thread') }; });
        if (!landed || r.focus !== tid || r.bottom <= 0 || r.top >= height) errors.push(`landing ${tid} ${width}x${height}: ${JSON.stringify(r)}`);
        await page.screenshot({ path: path.join(outDir, `landing-${tid}-${width}x${height}.png`), animations: 'disabled' });
      }
      console.log(`landing checked: ${width}x${height}`);
    }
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
        // A tab clipped by its list (scrolled or wrapped out of it) is out of sight.
        tabsClipped: tabs ? [...tabs.querySelectorAll('[role="tab"]')].filter((t) => { const a = box(t), b = box(tabs); return a.right > Math.min(vw, b.right) + 0.5 || a.bottom > b.bottom + 0.5; }).map((t) => t.textContent) : [],
        scrollable: document.documentElement.scrollHeight - innerHeight,
      };
    };
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      const size = `${width}x${height}`;
      const check = (where, m) => {
        if (m.pageOverflow > 0 || m.chipOverlapped || m.textPastEdge || m.tabsPastEdge > 0.5 || m.tabsClipped.length) errors.push(`layout ${where} ${size}: ${JSON.stringify(m)}`);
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
      // Threads with max-length unbroken bodies, in the Threads tab and under their lines on the deep path: every card inside the page.
      const cards = () => {
        const vw = document.documentElement.clientWidth;
        const arts = [...document.querySelectorAll('article[data-thread]')];
        return {
          pageOverflow: document.documentElement.scrollWidth - vw,
          cardsPastEdge: arts.filter((el) => el.getBoundingClientRect().right > vw + 0.5).length,
          // The card's header (badges and place) stays inside the card.
          headerPastCard: arts.filter((el) => [...el.querySelectorAll('header *')].some((c) => c.getBoundingClientRect().right > el.getBoundingClientRect().right + 0.5)).length,
        };
      };
      await page.goto(q({ session: world.long.id, view: 'threads' }));
      await page.locator('article[data-thread]').first().waitFor();
      const tc = await page.evaluate(cards);
      if (tc.pageOverflow > 0 || tc.cardsPastEdge || tc.headerPastCard) errors.push(`layout threads ${size}: ${JSON.stringify(tc)}`);
      check('threads', await page.evaluate(layout));
      await page.screenshot({ path: path.join(outDir, `long-threads-${size}.png`), animations: 'disabled', fullPage: height < 480 });
      await page.goto(q({ session: world.long.id, view: 'whole', file: `src/${'deeply/nested/'.repeat(6)}port.js` }));
      await page.locator('[role=grid] article[data-thread]').first().waitFor();
      const lc = await page.evaluate(cards);
      if (lc.pageOverflow > 0 || lc.cardsPastEdge || lc.headerPastCard) errors.push(`layout line thread ${size}: ${JSON.stringify(lc)}`);
      await page.screenshot({ path: path.join(outDir, `long-line-thread-${size}.png`), animations: 'disabled', fullPage: height < 480 });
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
