// Visual check of the UI: seeds one world (seed.mjs), then screenshots each screen in light and dark at desktop and
// phone width — the submit dialog's states, History, a reopened round, a partly accepted card, the comment hints and the update banners included — measures the layout with max-length names and at
// 200 px tall, and fails on a layout breach or a console error other than the two host URLs that 404 outside cc.
// Run: npm run prepare && node harness/playwright/snap.mjs   (shots land in harness/playwright/out/)
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { HIST_MESSAGE, LONG, REOPEN_REASONS, seed } from './seed.mjs';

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
        // The entangled pair lives on `tangle` (the pair session's later edits leave its serve.js pair lost, not entangled).
        await open(q({ session: world.tangle.session.id }), card('Name line three'));
        await element('card-entangled', card('Name line three'));
        await open(q({ session: id }), card('Say which ports are valid'));
        await element('card-lost', card('Test port 0'));
        await element('user-changes', page.getByRole('region', { name: 'Your changes outside any proposal' }));
        // A proposal with a thread (replied by the worker): flagged commented, its thread on the card.
        await element('card-commented', card('Exit 2 on a bad port'));
        // A card over two files: each file's label above its hunks.
        await element('card-multi-file', card('Exit 2 on a bad port'));
        // A partly accepted card: its accepted hunk collapsed to one row, then expanded.
        await open(q({ session: world.partial.session.id }), card('Name three lines'));
        await element('card-partial', card('Name three lines'));
        // Text on the success tint reads at AA (4.5:1 for its 12 px text): the collapsed row's label and the chip.
        const ratios = await card('Name three lines').evaluate((c) => {
          const px = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          const paint = (colour) => {
            px.fillStyle = 'rgb(1, 2, 3)';
            px.fillStyle = colour;
            if (px.fillStyle === '#010203') throw new Error(`canvas can't paint ${colour}`);
            px.fillRect(0, 0, 1, 1);
            return [...px.getImageData(0, 0, 1, 1).data];
          };
          const lum = (rgb) => rgb.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, k) => a + v * [0.2126, 0.7152, 0.0722][k], 0);
          const ratio = (el) => {
            px.clearRect(0, 0, 1, 1);
            const chain = [];
            for (let e = el; e; e = e.parentElement) chain.unshift(getComputedStyle(e).backgroundColor);
            let bg = paint('white');
            for (const b of chain) bg = paint(b);
            const fg = paint(getComputedStyle(el).color);
            const [hi, lo] = [lum(bg), lum(fg)].sort((a, b) => b - a);
            return (hi + 0.05) / (lo + 0.05);
          };
          const row = c.querySelector('[data-focus^="expand:"]');
          const chip = [...c.querySelectorAll('header *')].find((e) => e.textContent.startsWith('Partly accepted') && !e.children.length);
          return { row: ratio(row), chip: ratio(chip) };
        });
        console.log(`contrast ${scheme} ${vp}: ${JSON.stringify(ratios)}`);
        for (const [what, r] of Object.entries(ratios)) if (!(r >= 4.5)) errors.push(`contrast ${what} ${scheme} ${vp}: ${r.toFixed(2)}`);
        await card('Name three lines').getByRole('button', { name: /^✓ Accepted/ }).click();
        await card('Name three lines').getByRole('button', { name: /^Collapse / }).waitFor();
        await element('card-partial-expanded', card('Name three lines'));
        // Ignore whitespace (per browser, in localStorage): a re-indent-only hunk shows as unchanged with a note, off and on.
        const setIgnore = async (on) => { await page.evaluate((v) => localStorage.setItem('code-together:ignoreWhitespace', v), on ? '1' : '0'); };
        for (const on of [false, true]) {
          await setIgnore(on);
          await open(q({ session: world.space.session.id }), card('Indent one line, name another'));
          const opts = page.getByRole('button', { name: /^Diff options/ });
          if (!(await opts.isVisible())) errors.push(`diff options not visible in Round ${scheme} ${vp}`);
          const note = await card('Indent one line, name another').getByText('Only whitespace changed here').count();
          if (note !== (on ? 1 : 0)) errors.push(`whitespace note ${on ? 'on' : 'off'} ${scheme} ${vp}: ${note}`);
          await element(on ? 'card-whitespace-on' : 'card-whitespace', card('Indent one line, name another'));
        }
        await setIgnore(false);
        await open(q({ session: id }), card('Say which ports are valid'));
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
        // The file tree with a folder collapsed by keyboard (so the focus ring shows on its row).
        const testFolder = page.getByRole('tree', { name: 'Whole worktree files' }).getByRole('treeitem', { name: 'test', exact: true });
        await testFolder.focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-expanded') === 'false');
        await shot('whole-tree-collapsed');
        if (phone) {
          await open(q({ session: id, view: 'whole', file: 'src/port.js' }), diffOf('src/port.js'));
          await shot('whole-file');
        }
        await page.goto(q({ session: id, view: 'whole' }));
        await page.getByRole('button', { name: /Validate the port range/ }).click();
        await page.getByText(/read-only/).first().waitFor({ state: phone ? 'attached' : 'visible' }).catch(() => {});
        if (phone) {
          await page.getByRole('tree', { name: 'Whole worktree files' }).getByRole('treeitem', { name: /port\.js/ }).click();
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
    // Inside cc each hunk of the two-file card opens its own file: the link's href path is the file its label names.
    const multi = await page.getByRole('article', { name: 'Exit 2 on a bad port' }).getByRole('link', { name: /^Open L/ }).evaluateAll((as) => as.map((a) => [a.getAttribute('aria-label'), new URL(a.href).hash.split('?')[1]]));
    const opened = multi.map(([label, query]) => [label.replace(/^.* of (.*) in editor$/, '$1'), new URLSearchParams(query).get('path')]);
    const files = new Set(opened.map(([, p]) => p));
    if (!opened.length || opened.some(([named, p]) => named !== p) || !files.has('src/main.js') || !files.has('test/main.test.js')) errors.push(`hunk links on the two-file card: ${JSON.stringify(multi)}`);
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
    // The submit dialog and History, light and dark, desktop and phone. First the blocked states: on `hist`, an approved
    // proposal the user's edit lost (PROPOSAL_LOST); on `tangle`, the two proposals the user's edit joined given
    // different verdicts (ENTANGLED_VERDICTS, cleared after). Then, p4's verdict cleared: Continue, Commit with a
    // message, Finish (Commit forced) and History's round 1.
    const hid = world.hist.session.id;
    const verdict = (sid, pid, v) => world.call('PUT', `sessions/${sid}/proposals/${pid}/verdict`, { verdict: v });
    const tid = world.tangle.session.id;
    const tangled = world.tangle.proposals;
    const dialogShot = async (name, scheme, vp) => {
      const file = path.join(outDir, `${name}-${scheme}-${vp}.png`);
      await page.waitForTimeout(250); // the open animation
      await page.screenshot({ path: file, animations: 'disabled' });
      console.log(`screenshot: ${file}`);
    };
    /** Opens the dialog from the header (the menu on a phone) and waits for its recap. */
    const openSubmit = async (sid, phone, finish) => {
      await page.goto(q({ session: sid }));
      await page.locator('header h2').waitFor();
      if (phone) {
        await page.getByRole('button', { name: 'Submit', exact: true }).click();
        await page.getByRole('menuitem', { name: finish ? /Finish session/ : 'Submit round' }).click();
      } else await page.getByRole('button', { name: finish ? 'Finish session' : 'Submit round' }).click();
      await page.getByRole('dialog').getByLabel('Round recap').waitFor();
      // Focus on the dialog itself: a focused field would open a phone's keyboard over the recap.
      if (await page.evaluate(() => document.activeElement?.getAttribute('role')) !== 'dialog') errors.push(`dialog ${sid}: focus is not on the dialog when it opens`);
    };
    const blocked = async (want) => {
      const d = page.getByRole('dialog');
      const alert = await d.getByRole('alert').first().textContent();
      if (!alert.includes(want)) errors.push(`dialog: expected a "${want}" blocker, got ${JSON.stringify(alert)}`);
      if (!(await d.getByRole('button', { name: /^(Submit round|Finish session)$/ }).isDisabled())) errors.push(`dialog: submitting is not disabled under "${want}"`);
    };
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [vp, size] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize(size);
        const phone = vp === 'phone';
        await openSubmit(hid, phone, false);
        await blocked('Approved but lost');
        await dialogShot('submit-lost', scheme, vp);
        await verdict(tid, tangled[0], 'approved');
        await verdict(tid, tangled[1], 'rejected');
        await openSubmit(tid, phone, false);
        await blocked('Joined proposals need one verdict');
        await dialogShot('submit-entangled', scheme, vp);
        await verdict(tid, tangled[0], null);
        await verdict(tid, tangled[1], null);
      }
    }
    await verdict(hid, world.hist.proposals.lost, null);
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [vp, size] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize(size);
        const phone = vp === 'phone';
        await openSubmit(hid, phone, false);
        await dialogShot('submit-continue', scheme, vp);
        await page.getByRole('dialog').getByRole('radio', { name: 'Commit' }).click();
        await page.getByRole('dialog').getByLabel('Message (optional)').fill('Test the port edges');
        await page.getByRole('dialog').getByRole('button', { name: 'Prompt preview' }).click();
        await page.getByRole('dialog').getByLabel('Prompt preview').getByText(/Test the port edges/).first().waitFor();
        await dialogShot('submit-commit', scheme, vp);
        await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
        await openSubmit(hid, phone, true);
        const forced = await page.getByRole('dialog').getByText('Finishing lands the worktree: what is staged is committed.').count();
        if (!forced || await page.getByRole('dialog').getByRole('radio').count()) errors.push(`finish dialog ${scheme} ${vp}: Commit is not forced`);
        if (!(await page.getByRole('dialog').getByRole('region', { name: 'Open threads' }).count())) errors.push(`finish dialog ${scheme} ${vp}: the session's open threads are not listed`);
        await dialogShot('submit-finish', scheme, vp);
        await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
        await page.goto(q({ session: hid, view: 'history', round: '1' }));
        await page.getByRole('article', { name: 'Check the port range' }).waitFor();
        await dialogShot('history', scheme, vp);
        await page.getByRole('article', { name: 'Check the port range' }).screenshot({ path: path.join(outDir, `history-card-${scheme}-${vp}.png`), animations: 'disabled' });
      }
    }
    // The empty round (`empty`: staged work, nothing proposed): the Round tab's empty state, Commit chosen, Finish.
    const eid = world.empty.session.id;
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [vp, size] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize(size);
        const phone = vp === 'phone';
        await page.goto(q({ session: eid }));
        await page.getByRole('region', { name: 'Nothing left to review' }).waitFor();
        await dialogShot('round-empty', scheme, vp);
        await openSubmit(eid, phone, false);
        if (!(await page.getByRole('dialog').getByLabel('Round recap').textContent()).includes('No proposals')) errors.push(`empty dialog ${scheme} ${vp}: recap does not say No proposals`);
        await page.getByRole('dialog').getByRole('radio', { name: 'Commit' }).click();
        await dialogShot('submit-empty', scheme, vp);
        await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
        await openSubmit(eid, phone, true);
        await dialogShot('finish-empty', scheme, vp);
        await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
      }
    }
    // `landed`: round 1 (Continue) names the Commit round that landed its work; round 2 shows its commit bare.
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [vp, size] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize(size);
        await page.goto(q({ session: world.landed.session.id, view: 'history' }));
        const r1 = page.getByRole('region', { name: /^Round 1/ });
        await r1.waitFor();
        if (!(await r1.textContent()).includes('committed in round 2 · ')) errors.push(`history-landed ${scheme} ${vp}: round 1 does not name round 2`);
        if ((await page.getByRole('region', { name: /^Round 2/ }).textContent()).includes('committed in round')) errors.push(`history-landed ${scheme} ${vp}: round 2 is labelled`);
        await dialogShot('history-landed', scheme, vp);
      }
    }
    // `reopen`: round 2 drafting after its worker reopened it (the banner with the latest reason); History lists each round's reopens.
    const overflow = () => document.documentElement.scrollWidth - document.documentElement.clientWidth;
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [vp, size] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize(size);
        await page.goto(q({ session: world.reopen.session.id }));
        const banner = page.getByRole('alert').filter({ hasText: 'Worker reopened round 2' });
        await banner.waitFor();
        if (!(await banner.textContent()).includes(REOPEN_REASONS[1])) errors.push(`round-reopened ${scheme} ${vp}: the banner lacks the reason`);
        if (await page.evaluate(overflow) > 0) errors.push(`layout round-reopened ${scheme} ${vp}: the page overflows`);
        await dialogShot('round-reopened', scheme, vp);
        await page.goto(q({ session: world.reopen.session.id, view: 'history' }));
        const r1 = page.getByRole('region', { name: /^Round 1/ });
        await r1.waitFor();
        if (!(await r1.textContent()).includes(`Reopened: ${REOPEN_REASONS[0]}`)) errors.push(`history-reopened ${scheme} ${vp}: round 1 lacks its reopen`);
        if (!(await page.getByRole('region', { name: /^Round 2/ }).textContent()).includes(`Reopened: ${REOPEN_REASONS[1]}`)) errors.push(`history-reopened ${scheme} ${vp}: round 2 lacks its reopen`);
        if (await page.evaluate(overflow) > 0) errors.push(`layout history-reopened ${scheme} ${vp}: the page overflows`);
        await dialogShot('history-reopened', scheme, vp);
      }
    }
    // A round held for the conductor (`held`): the header's banner and the list's chip; and the submit dialog on `pair`,
    // whose spec thread holds its round, saying so. The banner stays inside the page at every layout size.
    const heldId = world.held.session.id;
    const bannerFit = () => {
      const vw = document.documentElement.clientWidth;
      const a = [...document.querySelectorAll('header [role="alert"]')].map((el) => el.getBoundingClientRect());
      return { banners: a.length, pageOverflow: document.documentElement.scrollWidth - vw, pastEdge: a.filter((r) => r.left < -0.5 || r.right > vw + 0.5).length };
    };
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [vp, size] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize(size);
        const phone = vp === 'phone';
        await page.goto(q({ session: heldId }));
        const banner = page.getByLabel('Held for the conductor');
        await banner.waitFor();
        if (!(await banner.textContent()).includes('is waiting for the conductor: 1 new comment')) errors.push(`held banner ${scheme} ${vp}: ${JSON.stringify(await banner.textContent())}`);
        if (await page.getByRole('button', { name: 'Re-send' }).count()) errors.push(`held banner ${scheme} ${vp}: offers Re-send`);
        await dialogShot('round-held', scheme, vp);
        await page.goto(q());
        const row = page.getByRole('link', { name: /Waiting on the conductor/ });
        await row.waitFor();
        if (!(await row.textContent()).includes('Waiting for the conductor')) errors.push(`list ${scheme} ${vp}: the held session's chip does not say it waits for the conductor`);
        await dialogShot('list-held', scheme, vp);
        await openSubmit(id, phone, false);
        if (!(await page.getByRole('dialog').textContent()).includes('It waits for the conductor (')) errors.push(`dialog ${scheme} ${vp}: a held round's description does not say it waits`);
        await dialogShot('submit-held', scheme, vp);
        await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
      }
    }
    // Comments while the worker works (`draft`): the update banners (one held for the conductor, one whose send failed,
    // with Re-send), and the hint under the reply box and the session composer while drafting (the page has the stub
    // bridge by now: they go at once); on `pair`, in review, the same two hints.
    const draftId = world.drafting.id;
    const hints = async (sid, thread, state, scheme, vp) => {
      await page.goto(q({ session: sid, view: 'threads' }));
      // A spec thread shows in the spec panel too: take the Threads tab's copy.
      const article = page.getByRole('region', { name: 'Open threads' }).getByRole('article', { name: `Thread ${thread}` });
      await article.waitFor();
      const reply = article.getByRole('textbox', { name: 'Reply' });
      if (!(await reply.getAttribute('aria-describedby'))) errors.push(`reply hint ${state} ${scheme} ${vp}: no description`);
      await reply.scrollIntoViewIfNeeded();
      await article.screenshot({ path: path.join(outDir, `reply-hint-${state}-${scheme}-${vp}.png`), animations: 'disabled' });
      await page.getByRole('button', { name: 'Comment on the session' }).click();
      const form = page.getByRole('form', { name: 'Comment on The session' });
      await form.waitFor();
      if (!(await form.getByRole('textbox', { name: 'Message' }).getAttribute('aria-describedby'))) errors.push(`composer hint ${state} ${scheme} ${vp}: no description`);
      await form.screenshot({ path: path.join(outDir, `composer-hint-${state}-${scheme}-${vp}.png`), animations: 'disabled' });
      await form.getByRole('button', { name: 'Cancel' }).click();
    };
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [vp, size] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize(size);
        await page.goto(q({ session: draftId }));
        const held = page.getByLabel('Comments held for the conductor');
        await held.waitFor();
        if (!(await held.textContent()).includes('the session waits for the conductor')) errors.push(`update held banner ${scheme} ${vp}: ${JSON.stringify(await held.textContent())}`);
        const failed = page.getByLabel('Comments not delivered');
        if (!(await failed.textContent()).includes('wasn’t delivered (SEND_FAILED)')) errors.push(`update failed banner ${scheme} ${vp}: ${JSON.stringify(await failed.textContent())}`);
        await failed.getByRole('button', { name: 'Re-send' }).waitFor();
        await dialogShot('updates-banners', scheme, vp);
        await hints(draftId, world.drafting.threads.held, 'drafting', scheme, vp);
        await hints(id, world.threads.spec, 'review', scheme, vp);
      }
    }
    await page.emulateMedia({ colorScheme: 'light' });
    for (const [width, height] of [[1280, 800], [1024, 768], [900, 700], [390, 844], [320, 568], [390, 200]]) {
      await page.setViewportSize({ width, height });
      await page.goto(q({ session: heldId }));
      await page.getByLabel('Held for the conductor').waitFor();
      const m = await page.evaluate(bannerFit);
      if (m.banners !== 1 || m.pageOverflow > 0 || m.pastEdge) errors.push(`layout held banner ${width}x${height}: ${JSON.stringify(m)}`);
      await page.screenshot({ path: path.join(outDir, `held-banner-${width}x${height}.png`), animations: 'disabled', fullPage: height < 480 });
      await page.goto(q({ session: draftId }));
      await page.getByLabel('Comments not delivered').waitFor();
      const u = await page.evaluate(bannerFit);
      if (u.banners !== 2 || u.pageOverflow > 0 || u.pastEdge) errors.push(`layout update banners ${width}x${height}: ${JSON.stringify(u)}`);
      await page.screenshot({ path: path.join(outDir, `updates-banners-${width}x${height}.png`), animations: 'disabled', fullPage: height < 480 });
    }
    // The dialog and History with max-length names and at 200 px tall: the dialog inside the viewport (scrolling within
    // itself when taller), nothing inside it past its edges, its buttons reachable; History's rounds and cards inside the page.
    const dialogFit = () => {
      const d = document.querySelector('[role="dialog"]');
      const vw = document.documentElement.clientWidth;
      const r = d.getBoundingClientRect();
      // Past either side of the dialog: a row too wide for it overflows to the right, or (justified to the end) to the left.
      const past = [...d.querySelectorAll('*')].filter((el) => { const b = el.getBoundingClientRect(); return b.width && (b.right > r.right + 0.5 || b.left < r.left - 0.5); })
        .map((el) => el.tagName + (el.id ? `#${el.id}` : '') + (el.tagName === 'BUTTON' ? `(${el.textContent.trim()})` : ''));
      const oy = getComputedStyle(d).overflowY;
      return {
        outside: r.top < -0.5 || r.left < -0.5 || r.bottom > innerHeight + 0.5 || r.right > vw + 0.5,
        hScroll: d.scrollWidth - d.clientWidth > 1,
        past: past.slice(0, 5),
        unscrollable: d.scrollHeight - d.clientHeight > 1 && !['auto', 'scroll'].includes(oy),
        // The title clear of the close button in the corner.
        titleUnderClose: (() => {
          const t = d.querySelector('h2').getBoundingClientRect();
          // The corner Close is the dialog's last child (a footer may have a Close button of its own).
          const c = [...d.children].filter((el) => el.tagName === 'BUTTON').at(-1).getBoundingClientRect();
          return t.left < c.right && c.left < t.right && t.top < c.bottom && c.top < t.bottom;
        })(),
        pageOverflow: document.documentElement.scrollWidth - vw,
      };
    };
    const fitErrors = (m) => m.outside || m.hScroll || m.past.length || m.unscrollable || m.titleUnderClose || m.pageOverflow > 0;
    await page.emulateMedia({ colorScheme: 'light' });
    const DIALOG_SIZES = [[1280, 800], [1024, 768], [900, 700], [390, 844], [375, 667], [320, 568], [390, 200], [1024, 200], [1280, 200]];
    for (const [width, height] of DIALOG_SIZES) {
      await page.setViewportSize({ width, height });
      const size = `${width}x${height}`;
      const phone = width < 768;
      // hist: Commit with a max-length unbroken message, the preview open.
      await openSubmit(hid, phone, false);
      await page.getByRole('dialog').getByRole('radio', { name: 'Commit' }).click();
      await page.getByRole('dialog').getByLabel('Message (optional)').fill(HIST_MESSAGE);
      await page.getByRole('dialog').getByRole('button', { name: 'Prompt preview' }).click();
      await page.getByRole('dialog').getByLabel('Prompt preview').getByText(new RegExp(LONG.subject)).first().waitFor();
      await page.waitForTimeout(250);
      let m = await page.evaluate(dialogFit);
      if (fitErrors(m)) errors.push(`layout submit dialog ${size}: ${JSON.stringify(m)}`);
      // The last button scrolls into view inside the dialog and is then wholly visible.
      const send = page.getByRole('dialog').getByRole('button', { name: 'Submit round' });
      await send.scrollIntoViewIfNeeded();
      const seen = await send.evaluate((b) => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.right <= document.documentElement.clientWidth; });
      if (!seen) errors.push(`layout submit dialog ${size}: Submit round can't be scrolled into view`);
      await page.screenshot({ path: path.join(outDir, `submit-long-${size}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      // The long session in finish mode: its user change on the deep path listed as staying uncommitted.
      await page.goto(q({ session: world.long.id, finish: '1' }));
      await page.getByRole('dialog').getByRole('region', { name: 'Your changes outside proposals' }).waitFor();
      await page.waitForTimeout(250);
      m = await page.evaluate(dialogFit);
      if (fitErrors(m)) errors.push(`layout finish dialog ${size}: ${JSON.stringify(m)}`);
      await page.screenshot({ path: path.join(outDir, `finish-long-${size}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      // History: round 1 expanded, its choice carrying the unbroken message body.
      await page.goto(q({ session: hid, view: 'history', round: '1' }));
      await page.getByRole('article', { name: 'Check the port range' }).waitFor();
      const hm = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const boxes = [...document.querySelectorAll('section[aria-labelledby^="history-round"], article')];
        return { pageOverflow: document.documentElement.scrollWidth - vw, pastEdge: boxes.filter((el) => el.getBoundingClientRect().right > vw + 0.5).length };
      });
      if (hm.pageOverflow > 0 || hm.pastEdge) errors.push(`layout history ${size}: ${JSON.stringify(hm)}`);
      await page.screenshot({ path: path.join(outDir, `history-long-${size}.png`), animations: 'disabled', fullPage: height < 480 });
      console.log(`submit layout checked: ${size}`);
    }
    // The delivery fallback (no bridge: manual; a refusing bridge: failed; a bridge that never answers: timedOut, the
    // page clock run past SEND_DEADLINE_MS) and the re-send banner each leaves, on `hist`, at every dialog size: the
    // fallback must fit like the submit dialog, with every footer button inside it and reachable.
    await page.addInitScript(() => {
      const mode = sessionStorage.getItem('bridgeMode');
      if (!mode) return;
      if (mode === 'none') { delete window.ccBridge; return; }
      window.ccBridge = {
        session: null, onSession: () => () => {}, openSession: async () => ({ ok: true }),
        sendPrompt: mode === 'fail' ? async () => ({ ok: false, code: 'SESSION_NOT_LIVE' }) : () => new Promise(() => {}),
      };
    });
    await page.clock.install();
    const FALLBACK = [['manual', 'none', 'Mark as sent'], ['failed', 'fail', 'Retry'], ['timedOut', 'hang', 'Retry anyway']];
    for (const [width, height] of DIALOG_SIZES) {
      await page.setViewportSize({ width, height });
      const size = `${width}x${height}`;
      const phone = width < 768;
      for (const [state, mode, button] of FALLBACK) {
        await page.goto(q());
        await page.evaluate((m) => sessionStorage.setItem('bridgeMode', m), mode);
        await openSubmit(hid, phone, false);
        await page.getByRole('dialog').getByRole('button', { name: 'Submit round' }).click();
        if (state === 'timedOut') await page.clock.fastForward(30_000);
        const fallback = page.getByRole('dialog', { name: 'Submit round' });
        await fallback.getByRole('button', { name: button }).waitFor();
        await page.waitForTimeout(250);
        const m = await page.evaluate(dialogFit);
        if (fitErrors(m)) errors.push(`layout fallback ${state} ${size}: ${JSON.stringify(m)}`);
        for (const b of await fallback.locator('[data-slot="dialog-footer"] button').all()) {
          await b.scrollIntoViewIfNeeded();
          const box = await b.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.bottom <= innerHeight && r.right <= document.documentElement.clientWidth; });
          if (!box) errors.push(`layout fallback ${state} ${size}: "${await b.textContent()}" can't be brought into view`);
        }
        await page.screenshot({ path: path.join(outDir, `fallback-${state}-${size}.png`), animations: 'disabled' });
        await fallback.getByRole('button', { name: 'Close' }).last().click();
        // What it leaves: the re-send banner (failed, or pending: not recorded as delivered).
        const banner = page.getByRole('button', { name: 'Re-send' });
        await banner.waitFor();
        const bm = await page.evaluate(() => {
          const vw = document.documentElement.clientWidth;
          const a = [...document.querySelectorAll('header [role="alert"]')].map((el) => el.getBoundingClientRect());
          return { pageOverflow: document.documentElement.scrollWidth - vw, pastEdge: a.filter((r) => r.left < -0.5 || r.right > vw + 0.5).length };
        });
        if (bm.pageOverflow > 0 || bm.pastEdge) errors.push(`layout re-send banner ${state} ${size}: ${JSON.stringify(bm)}`);
        await page.screenshot({ path: path.join(outDir, `resend-${state}-${size}.png`), animations: 'disabled', fullPage: height < 480 });
      }
      console.log(`fallback layout checked: ${size}`);
    }
    await page.evaluate(() => sessionStorage.removeItem('bridgeMode'));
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
        // Submit round / Finish session (or the phone's Submit menu) inside the page.
        buttonsPastEdge: [...document.querySelectorAll('header button')].filter((b) => b.offsetParent && box(b).right > vw + 0.5).map((b) => b.textContent),
      };
    };
    // A path's base name stays whole: it never starts left of its own box (the directory gives way first).
    const clippedNames = () => [...document.querySelectorAll('[data-path-base]')].filter((b) => b.offsetParent && b.getBoundingClientRect().left < b.closest('p').getBoundingClientRect().left - 0.5).map((b) => b.textContent);
    // The pair world's Round tab has the card states (a lost region reads "lines not found") beside each file name.
    for (const [width, height] of [[360, 740], [320, 568]]) {
      await page.setViewportSize({ width, height });
      await page.goto(q({ session: id }));
      await page.getByRole('article', { name: 'Test port 0' }).waitFor();
      const clipped = await page.evaluate(clippedNames);
      if (clipped.length) errors.push(`layout pair round ${width}x${height}: file names clipped: ${JSON.stringify(clipped)}`);
    }
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      const size = `${width}x${height}`;
      const check = (where, m) => {
        if (m.pageOverflow > 0 || m.chipOverlapped || m.textPastEdge || m.tabsPastEdge > 0.5 || m.tabsClipped.length || m.buttonsPastEdge?.length) errors.push(`layout ${where} ${size}: ${JSON.stringify(m)}`);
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
      // The file tree: every row (the compacted deep folder chain and the uncompactable deep tree included) truncates inside
      // its list pane and the viewport, and the deepest file row keeps a visible name.
      const ft = await page.evaluate((depth) => {
        const tree = document.querySelector('[role="tree"]');
        if (!tree) return { missing: true };
        const pane = tree.parentElement;
        const right = Math.min(document.documentElement.clientWidth, pane.getBoundingClientRect().right);
        const deepest = tree.querySelector(`[role="treeitem"][aria-level="${depth + 1}"]`);
        return {
          paneScrolls: pane.scrollWidth - pane.clientWidth,
          rowsPastEdge: [...tree.querySelectorAll('[role="treeitem"]')].filter((el) => el.getBoundingClientRect().right > right + 0.5).map((el) => el.textContent),
          deepestName: deepest ? deepest.querySelector('span[dir="rtl"]').getBoundingClientRect().width : null,
        };
      }, LONG.treeDepth);
      if (ft.missing || ft.paneScrolls !== 0 || ft.rowsPastEdge.length || !(ft.deepestName > 0)) errors.push(`layout file tree ${size}: ${JSON.stringify(ft)}`);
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
      // The approved deep-path hunk's collapsed row, and its Un-accept, stay inside the page.
      const row = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const buttons = [...document.querySelectorAll('[data-focus^="expand:"]')];
        const rows = buttons.map((b) => b.closest('[role="row"]'));
        // Each label part (a separator kept with the part after it) on one line.
        // (Rect counts split at child elements and fallback-font glyphs, so heights say it: no part taller than 1.5 × the shortest.)
        const nowrap = (x) => getComputedStyle(x).whiteSpace === 'nowrap';
        const parts = buttons.flatMap((b) => [...b.querySelectorAll('span')].filter((x) => nowrap(x) && !nowrap(x.parentElement)));
        const line = Math.min(...parts.map((x) => x.getBoundingClientRect().height));
        const oneLine = (x) => x.getBoundingClientRect().height < 1.5 * line;
        return { rows: rows.length, pastEdge: rows.filter((r) => [r, ...r.querySelectorAll('button')].some((el) => el.getBoundingClientRect().right > vw + 0.5)).length,
          parts: parts.length, broken: parts.filter((x) => !oneLine(x)).length };
      });
      if (row.rows < 1 || row.pastEdge || row.parts < row.rows * 2 || row.broken) errors.push(`layout collapsed row ${size}: ${JSON.stringify(row)}`);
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
      await page.goto(q({ session: world.long.id }));
      await page.getByRole('article').first().waitFor();
      check('round', await page.evaluate(layout));
      const clipped = await page.evaluate(clippedNames);
      if (clipped.length) errors.push(`layout round ${size}: file names clipped: ${JSON.stringify(clipped)}`);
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
    // Add to prompt (a stand-in bridge with `setChip`, recording to `window.__chips`; `chipMode` refuse: cc says
    // SESSION_NOT_LIVE): the selection toolbar, the composer a mouse release opens, and a hunk's header, each beside its
    // neighbours without overflowing the card or the page, at the widths that matter; a click lands one chip and a toast.
    await page.addInitScript(() => {
      const mode = sessionStorage.getItem('chipMode');
      if (!mode) return;
      window.__chips = [];
      window.ccBridge = {
        session: null, onSession: () => () => {}, openSession: async () => ({ ok: true }), sendPrompt: async () => ({ ok: true }),
        setChip: async (sid, chip) => { window.__chips.push({ sid, chip }); return mode === 'refuse' ? { ok: false, code: 'SESSION_NOT_LIVE' } : { ok: true }; },
      };
    });
    const CHIP_SIZES = [['desktop', 1280, 800], ['phone', 390, 844], ['narrow', 320, 568]];
    // The hunk header's own row (the div holding the `@@` paragraph): its text box must not overlap any control, nor overflow
    // its own box, and the Add to prompt control must sit inside the viewport.
    const headerFit = (btn) => {
      const row = btn.closest('div:has(> p)');
      const pr = row.querySelector(':scope > p').getBoundingClientRect();
      const t = btn.getBoundingClientRect();
      const hit = (c) => c.left < pr.right - 0.5 && c.right > pr.left + 0.5 && c.top < pr.bottom - 0.5 && c.bottom > pr.top + 0.5;
      return {
        overlaps: [...row.querySelectorAll('button, a')].filter((c) => hit(c.getBoundingClientRect())).length,
        textOverflow: row.querySelector(':scope > p').scrollWidth - row.querySelector(':scope > p').clientWidth,
        rowOverflow: row.scrollWidth - row.clientWidth,
        targetInView: t.left >= 0 && t.right <= document.documentElement.clientWidth && t.top >= 0 && t.bottom <= innerHeight,
      };
    };
    const inViewport = (el) => { const t = el.getBoundingClientRect(); return t.left >= 0 && t.right <= document.documentElement.clientWidth && t.top >= 0 && t.bottom <= innerHeight; };
    const rowFit = (el) => { const r = el.getBoundingClientRect(); return { right: r.right, vw: document.documentElement.clientWidth, over: document.documentElement.scrollWidth - document.documentElement.clientWidth, kids: [...el.querySelectorAll('button, a')].filter((b) => { const c = b.getBoundingClientRect(); return c.right > r.right + 0.5 || c.left < r.left - 0.5; }).length }; };
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [vp, width, height] of CHIP_SIZES) {
        await page.setViewportSize({ width, height });
        const chipShot = (name, locator) => (locator ?? page).screenshot({ path: path.join(outDir, `chip-${name}-${scheme}-${vp}.png`), animations: 'disabled' });
        const check = async (what, locator) => {
          const m = await locator.evaluate(rowFit);
          if (m.over > 0 || m.kids) errors.push(`layout chip ${what} ${scheme} ${vp}: ${JSON.stringify(m)}`);
        };
        for (const mode of ['ok', 'refuse']) {
          await page.goto(q({ session: id }));
          await page.evaluate((m) => sessionStorage.setItem('chipMode', m), mode);
          await page.reload();
          const portCard = page.getByRole('article', { name: 'Say which ports are valid' });
          await portCard.waitFor();
          const grid = portCard.getByRole('grid', { name: 'Changes in src/port.js' });
          const first = grid.locator('[data-cell^="new:"]').first();
          const header = portCard.getByRole('button', { name: /^Add .* to prompt$/ });
          await header.waitFor();
          await header.scrollIntoViewIfNeeded();
          const hunkHead = header.locator('xpath=ancestor::div[./p][1]');
          const hf = await header.evaluate(headerFit);
          if (hf.overlaps || hf.textOverflow > 0 || hf.rowOverflow > 0 || !hf.targetInView) errors.push(`layout chip hunk header ${scheme} ${vp}: ${JSON.stringify(hf)}`);
          await check('hunk header', hunkHead);
          await check('card', portCard);
          if (mode === 'ok') {
            await chipShot('hunk', hunkHead);
            await first.focus();
            await page.keyboard.press('Enter');
            const bar = page.getByRole('toolbar', { name: 'Selection' });
            await bar.waitFor();
            await check('toolbar', bar);
            const names = await bar.getByRole('button').allTextContents();
            if (names.join('|') !== 'Comment|Add to prompt|Clear') errors.push(`chip toolbar ${scheme} ${vp}: buttons ${names.join('|')}`);
            await bar.scrollIntoViewIfNeeded();
            if (!(await bar.getByRole('button', { name: 'Add to prompt' }).evaluate(inViewport))) errors.push(`layout chip toolbar target ${scheme} ${vp}: Add to prompt outside the viewport`);
            await chipShot('toolbar', bar);
            await bar.getByRole('button', { name: 'Clear' }).click();
            const box = await first.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.up();
            const form = page.getByRole('form', { name: /^Comment on src\/port\.js/ });
            await form.waitFor();
            await check('composer', form);
            await form.scrollIntoViewIfNeeded();
            if (!(await form.getByRole('button', { name: 'Add to prompt' }).evaluate(inViewport))) errors.push(`layout chip composer target ${scheme} ${vp}: Add to prompt outside the viewport`);
            await chipShot('composer', form);
            await form.getByRole('button', { name: 'Add to prompt' }).click();
          } else {
            await header.click();
          }
          await page.getByText(mode === 'ok' ? "Added to the worker's prompt" : "The worker's session isn't running").waitFor();
          const chips = await page.evaluate(() => window.__chips);
          if (chips.length !== 1 || chips[0].sid !== world.session.worker) errors.push(`chip ${mode} ${scheme} ${vp}: ${JSON.stringify(chips).slice(0, 300)}`);
          else if (mode === 'ok' && !/^port\.js:\d+/.test(chips[0].chip.title)) errors.push(`chip title ${scheme} ${vp}: ${chips[0].chip.title}`);
          await chipShot(mode === 'ok' ? 'added' : 'refused');
          await page.evaluate(() => sessionStorage.removeItem('chipMode'));
        }
      }
    }
    console.log('chip layout checked');
    if (errors.length) throw new Error(`console/network errors:\n${errors.join('\n')}`);
  }, { headless: true });
} finally {
  await world.cleanup();
}
