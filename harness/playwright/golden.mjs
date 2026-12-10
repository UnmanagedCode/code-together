// Interaction check of the golden path, driven as the user would: seeds one world (seed.mjs), edits a file on disk
// mid-review and waits for its card to turn edited, approves it, comments on it, submits the round through a stub cc
// bridge (it records each prompt and answers ok): the comment holds the round, so the notice goes to the conductor and
// the page shows it held; the conductor's release_round (over MCP) sends the worker the round, and round 2 opens. While
// the worker drafts it, a line reply goes to the worker at once and a session comment to the conductor, held. Then it
// finds the edit in History. On `partial`, it accepts a hunk by keyboard (focus lands on its collapsed row) and submits:
// the worker's prompt stages the accepted hunks only.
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
// The seed released `hist`'s first round to its worker; what the golden path sends comes after.
const seeded = world.sends().length;
const sentSince = () => world.sends().slice(seeded);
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
    await step('submit the round: the comment holds it, the notice goes to the conductor and the round waits', async () => {
      await page.getByRole('button', { name: 'Submit round' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Round recap').waitFor();
      await dialog.getByText(/It waits for the conductor \(.*new comment/).waitFor();
      await shot('submit');
      await dialog.getByRole('button', { name: 'Submit round' }).click();
      await page.getByText('Sent to the conductor').waitFor();
      await page.getByLabel('Held for the conductor').waitFor();
      const sent = await page.evaluate(() => window.__sent);
      if (sent.length !== 1 || sent[0].sessionId !== 'c1' || !sent[0].text.startsWith(`Code Together ${id} · round 1 held for you`)) throw new Error(`sent: ${JSON.stringify(sent)}`);
      if (!sent[0].text.includes('Prefix the message with')) throw new Error('the notice does not carry the comment to settle');
      if (sentSince().length) throw new Error('the worker got the round before the release');
    });
    await shot('held');
    await step('the conductor releases it: the worker gets the round and round 2 opens', async () => {
      await world.mcp('release_round', { session: id }, { sessionId: 'c1', project: '.conduct' });
      await page.getByText('Round 2 · Worker drafting').locator('visible=true').waitFor({ timeout: 10_000 });
      const sends = sentSince();
      if (sends.length !== 1 || sends[0].sessionId !== 'w1' || !sends[0].text.startsWith(`Code Together ${id} · round 1 submitted`)) throw new Error(`sends: ${JSON.stringify(sends)}`);
      if (!sends[0].text.includes('Prefix the message with')) throw new Error('the worker prompt does not carry the comment to answer');
    });
    await shot('delivered');
    await step('while the worker drafts round 2: a line reply goes to the worker, then a session comment to the conductor, in that order', async () => {
      const before = (await page.evaluate(() => window.__sent)).length;
      await page.getByRole('tab', { name: /Threads/ }).click();
      const thread = page.getByRole('article', { name: `Thread ${world.threads.replied}` });
      const reply = thread.getByRole('textbox', { name: 'Reply' });
      await reply.fill('Quote the range in the message too.');
      await thread.getByText('Goes to the worker now.').waitFor();
      await shot('mid-draft-hint');
      await thread.getByRole('button', { name: 'Reply' }).click();
      await thread.getByText('Quote the range in the message too.').waitFor();
      await page.getByRole('button', { name: 'Comment on the session' }).click();
      const form = page.getByRole('form', { name: 'Comment on The session' });
      await form.getByText(/^Goes to the conductor now/).waitFor();
      await form.getByLabel('Message').fill('Should the README say which ports are valid?');
      await form.getByRole('button', { name: 'Post' }).click();
      await page.getByLabel('Comments held for the conductor').waitFor();
      const sent = (await page.evaluate(() => window.__sent)).slice(before);
      if (sent.length !== 2) throw new Error(`sent: ${JSON.stringify(sent)}`);
      if (sent[0].sessionId !== 'w1' || !sent[0].text.startsWith(`Code Together ${id} · the user commented while you work on round 2`) || !sent[0].text.includes('Quote the range')) throw new Error(`first: ${JSON.stringify(sent[0])}`);
      if (sent[1].sessionId !== 'c1' || !sent[1].text.startsWith(`Code Together ${id} · round 2 comments held for you`) || !sent[1].text.includes('Should the README')) throw new Error(`second: ${JSON.stringify(sent[1])}`);
      const { submissions, session } = await world.call('GET', `sessions/${id}`);
      const statuses = submissions.filter((x) => x.kind === 'update').map((x) => x.status);
      if (statuses.join() !== 'delivered,held') throw new Error(`updates: ${statuses}`);
      if (session.turn !== 'worker') throw new Error(`turn ${session.turn}`);
    });
    await shot('mid-draft-held');
    await step('History keeps round 1 with the edit after the files move on', async () => {
      world.worktrees.pair.write('src/main.js', `${MAIN_EDITED}// later\n`);
      await page.getByRole('tab', { name: /History/ }).click();
      await page.getByRole('button', { name: /Round 1/ }).click();
      const past = page.getByRole('article', { name: 'Exit 2 on a bad port' });
      await past.getByText(/^Approved · your edit/).waitFor();
      // Approved, its hunks are accepted: collapsed, the edit with them, until expanded.
      await past.getByRole('grid', { name: 'Changes in src/main.js' }).getByRole('button', { name: /^✓ Accepted/ }).click();
      await past.getByRole('region', { name: 'Your edit in src/main.js' }).waitFor();
    });
    await shot('history');

    await step('accept a hunk by keyboard: it collapses with focus on its row; submitted, the worker stages the accepted hunks only', async () => {
      const pid = world.partial.session.id;
      await page.goto(q({ session: pid }));
      const part = page.getByRole('article', { name: 'Name three lines' });
      await part.getByText('Partly accepted · 1 of 3').waitFor();
      await part.getByRole('button', { name: 'Accept L5 of b.js' }).focus();
      await page.keyboard.press('Enter');
      await part.getByText('Partly accepted · 2 of 3').waitFor();
      await page.waitForFunction(() => /^expand:/.test(document.activeElement?.getAttribute('data-focus') ?? '') && document.activeElement.textContent.includes('L5'));
      await shot('accepted');
      const before = (await page.evaluate(() => window.__sent)).length;
      await page.getByRole('button', { name: 'Submit round' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('1 partly accepted (2 of 3 hunks)').waitFor();
      await dialog.getByRole('button', { name: 'Submit round' }).click();
      await page.getByText('Sent to the worker').waitFor();
      const sent = (await page.evaluate(() => window.__sent)).slice(before);
      if (sent.length !== 1 || sent[0].sessionId !== 'w-partial') throw new Error(`sent: ${JSON.stringify(sent)}`);
      if (!/^- Stage \(approved\): p1 "Name three lines" \(accepted hunks only: acceptedPatch\) · a\.js L1-L6, b\.js L2-L8$/m.test(sent[0].text)) throw new Error(`prompt: ${sent[0].text}`);
      if (!/^- Keep or revise, then propose again \(no verdict\): p1 "Name three lines" \(the rest of a partly accepted proposal\) · a\.js L12-L18$/m.test(sent[0].text)) throw new Error(`prompt: ${sent[0].text}`);
    });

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
      await page.getByText('Sent to the worker').waitFor();
      const { session } = await world.call('GET', `sessions/${hid}`);
      if (session.status !== 'finishing') throw new Error(`status ${session.status}`);
      const sent = (await page.evaluate(() => window.__sent)).at(-1);
      if (sent.sessionId !== 'w-hist') throw new Error(`sent to ${sent.sessionId}`);
      if (!sent.text.includes('Commit: commit the staged set with this message: "Test the port edges"') || !sent.text.includes('Finish: draft nothing more')) throw new Error(`prompt: ${sent.text}`);
      if (await page.getByRole('button', { name: 'Submit', exact: true }).count()) throw new Error('a finishing session still offers Submit');
    });
    await shot('finishing-phone');
    if (errors.length) throw new Error(`console/network errors:\n${errors.join('\n')}`);
  }, { headless: true });
} finally {
  await world.cleanup();
}
