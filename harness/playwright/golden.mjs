// Interaction check of the golden path, driven as the user would: seeds one world (seed.mjs), edits a file on disk
// mid-review and waits for its card to turn edited, approves it, comments on it, submits the round through a stub cc
// bridge (it records each prompt and answers ok), sees it delivered and round 2 open, and finds the edit in History.
// Then, at phone width, finishes `hist` from the header menu with Commit forced and a message, and sees it finishing.
// Fails on a step that does not happen, or on a console error other than the two host URLs that 404 outside cc.
// Run: npm run prepare && node harness/playwright/golden.mjs   (shots land in harness/playwright/out/)
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER } from './resolve.mjs';
import { seed } from './seed.mjs';

const { withPage } = await import(BROWSER);

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(outDir, { recursive: true });
const HOST_URLS = /pluginBridge\.js|pluginTheme\.css/;
const world = await seed();
const id = world.session.id;
const hid = world.hist.session.id;
const q = (o = {}) => `${world.url}/?${new URLSearchParams(o)}`;
const MAIN_EDITED = `import { parsePort } from './port.js';
import { serve } from './serve.js';

const args = process.argv.slice(2);
const at = args.indexOf('--port');
let port;
try {
  port = parsePort(at < 0 ? undefined : args[at + 1]);
} catch (e) {
  console.error(\`error: \${e.message}\`);
  process.exit(2);
}
serve(port);
`;

try {
  await withPage(async (page) => {
    const errors = [];
    page.on('console', (m) => {
      if (m.type() === 'error' && !HOST_URLS.test(m.text()) && !/^Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    page.on('response', (r) => { if (r.status() >= 400 && !HOST_URLS.test(r.url())) errors.push(`${r.status()} ${r.url()}`); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    // The stub bridge: every prompt is kept in window.__sent and answered ok.
    await page.addInitScript(() => {
      window.__sent = [];
      window.ccBridge = {
        session: null, onSession: () => () => {},
        sendPrompt: async (sessionId, text) => { window.__sent.push({ sessionId, text }); return { ok: true }; },
        openSession: async () => ({ ok: true }),
      };
    });
    const shot = async (name) => {
      const file = path.join(outDir, `golden-${name}.png`);
      await page.screenshot({ path: file, animations: 'disabled' });
      console.log(`screenshot: ${file}`);
    };
    const step = async (what, fn) => { try { await fn(); console.log(`ok: ${what}`); } catch (e) { throw new Error(`${what}: ${e.message}`); } };

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(q({ session: id }));
    const card = page.getByRole('article', { name: 'Exit 2 on a bad port' });
    await card.waitFor();
    await step('an edit on disk turns its card edited', async () => {
      world.worktrees.pair.write('src/main.js', MAIN_EDITED);
      await card.getByText(/your edit/).waitFor({ timeout: 10_000 });
      await card.getByRole('region', { name: 'Your edit in src/main.js' }).waitFor();
    });
    await shot('edited');
    await step('approve it', async () => {
      await card.getByRole('button', { name: 'Approve' }).click();
      await card.getByText(/^Approved/).waitFor();
    });
    await step('comment on it', async () => {
      await card.getByRole('button', { name: /^Comment on/ }).click();
      await card.getByRole('form').getByLabel('Message').fill('Prefix the message with **error:**, as I did.');
      await card.getByRole('form').getByRole('button', { name: 'Post' }).click();
      await card.getByText('Prefix the message with').waitFor();
    });
    await step('submit the round: delivered to the conductor, round 2 drafting', async () => {
      await page.getByRole('button', { name: 'Submit round' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Round recap').waitFor();
      await shot('submit');
      await dialog.getByRole('button', { name: 'Submit round' }).click();
      await page.getByText('Sent to the conductor').waitFor();
      await page.getByText('Round 2 · Worker drafting').locator('visible=true').waitFor();
      const sent = await page.evaluate(() => window.__sent);
      if (sent.length !== 1 || sent[0].sessionId !== 'c1' || !sent[0].text.startsWith(`Code Together ${id} · round 1 submitted`)) throw new Error(`sent: ${JSON.stringify(sent)}`);
      if (!sent[0].text.includes('Prefix the message with')) throw new Error('the prompt does not carry the comment to answer');
    });
    await shot('delivered');
    await step('History keeps round 1 with the edit after the files move on', async () => {
      world.worktrees.pair.write('src/main.js', `${MAIN_EDITED}// later\n`);
      await page.getByRole('tab', { name: /History/ }).click();
      await page.getByRole('button', { name: /Round 1/ }).click();
      const past = page.getByRole('article', { name: 'Exit 2 on a bad port' });
      await past.getByText(/^Approved · your edit/).waitFor();
      await past.getByRole('region', { name: 'Your edit in src/main.js' }).waitFor();
    });
    await shot('history');

    // Finish `hist` at phone width: its lost proposal's verdict cleared first, as the user would.
    await world.call('PUT', `sessions/${hid}/proposals/${world.hist.proposals.lost}/verdict`, { verdict: null });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(q({ session: hid }));
    await step('finish from the phone menu: Commit forced, with a message; the session is finishing', async () => {
      await page.getByRole('button', { name: 'Submit', exact: true }).click();
      await page.getByRole('menuitem', { name: /Finish session/ }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('Finishing lands the worktree: what is staged is committed.').waitFor();
      await dialog.getByLabel('Message (optional)').fill('Test the port edges');
      await shot('finish-phone');
      await dialog.getByRole('button', { name: 'Finish session' }).click();
      await page.getByText('Sent to the conductor').waitFor();
      const { session } = await world.call('GET', `sessions/${hid}`);
      if (session.status !== 'finishing') throw new Error(`status ${session.status}`);
      const sent = (await page.evaluate(() => window.__sent)).at(-1);
      if (!sent.text.includes('Commit: commit the staged set with this message: "Test the port edges"') || !sent.text.includes('Finish: draft nothing more')) throw new Error(`prompt: ${sent.text}`);
      if (await page.getByRole('button', { name: 'Submit', exact: true }).count()) throw new Error('a finishing session still offers Submit');
    });
    await shot('finishing-phone');
    if (errors.length) throw new Error(`console/network errors:\n${errors.join('\n')}`);
  }, { headless: true });
} finally {
  await world.cleanup();
}
