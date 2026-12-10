// Browser test: a phone on the live v59 (a98153f, the first version whose popup reads the update's own message)
// that has already seen the statements-v1 line updates to this version. The update popup (drawn by v59's code) must
// show THIS version's release line 0; "Later" must not update while the app is open (only the chip stays); "Update
// now" then reloads into this version with no second toast. Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const harness = require('./harness.js');

const ROOT = path.resolve(__dirname, '..', '..');
const LIVE_REF = process.env.RELEASE_LIVE_REF || 'a98153f';   // live toucanbill-v59 when this was written
const git = (...args) => execFileSync('git', args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
const APP_SRC = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
const RELEASE = JSON.parse(/\/\*\s*release-json\s*\*\/([\s\S]*?)\/\*\s*end-release-json\s*\*\//.exec(APP_SRC)[1]);
const NEW_CACHE = /const CACHE_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'))[1];
const KEY = 'resibobz.lastReleaseShown';

function exportLive() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toucanbill-v59-'));
  const files = git('ls-tree', '-r', '--name-only', LIVE_REF).toString().split('\n')
    .filter((f) => f && !f.startsWith('tests/') && !/\.mp4$/.test(f));
  for (const f of files) {
    const out = path.join(dir, f);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, git('show', LIVE_REF + ':' + f));
  }
  return dir;
}

const CAPTURE = `(() => {
  window.__problems = [];
  const keep = (kind) => (...a) => window.__problems.push(kind + ': ' + a.map((x) => (x && x.message) || String(x)).join(' '));
  const err = console.error.bind(console), warn = console.warn.bind(console);
  console.error = (...a) => { keep('error')(...a); err(...a); };
  console.warn = (...a) => { keep('warn')(...a); warn(...a); };
  addEventListener('error', (e) => keep('uncaught')(e.message));
  addEventListener('unhandledrejection', (e) => keep('rejection')(e.reason));
})()`;

let page, evaluate, waitFor, liveDir;

test.before(async () => {
  liveDir = exportLive();
  page = await harness.open('#/history', { root: liveDir });
  ({ evaluate, waitFor } = page);
  await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
  await page.reloadAt('#/history');
  await waitFor('typeof db === "object" && !!document.querySelector("#view > div")', 'live app');
  await waitFor('!!navigator.serviceWorker.controller', 'live service worker in control', 15000);
  assert.equal(await evaluate('appUpdate.version()'), 'toucanbill-v59', 'starts on the live v59');
  // Like the client's phone: some data, and the statements-v1 line already seen (v58's popup/toast marked it).
  await evaluate(`(async () => {
    const s = await db.getSettings();
    await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: 'Test Customer A' }, paymentMethod: 'cash',
      lines: [{ description: 'Test Product A', qtyMilli: 1000, unitCents: 1000, zeroRated: true }] }, s));
    localStorage.setItem(${JSON.stringify(KEY)}, 'statements-v1');
    return true; })()`);
});

test.after(async () => {
  if (page) await page.close();
  if (liveDir) fs.rmSync(liveDir, { recursive: true, force: true });
});

test('the update popup from v59 shows this version\'s release line', async () => {
  assert.notEqual(RELEASE.id, 'statements-v1', 'a new release id, or phones that saw statements-v1 get a random line');
  page.server.root = ROOT;
  await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'the popup opens by itself on History', 20000);
  assert.equal(await evaluate(`document.querySelector('dialog.update-pop[open] h2').textContent`), RELEASE.lines[0]);
  assert.equal(await evaluate(`localStorage.getItem(${JSON.stringify(KEY)})`), RELEASE.id);
});

test('"Later" keeps the app on v59 while it is open: no reload, the chip stays, navigating does not update', async () => {
  await evaluate(`window.__stay = true; [...document.querySelectorAll('dialog.update-pop[open] button')].find((b) => b.textContent.trim() === 'Later').click(); true`);
  await waitFor(`!document.querySelector('dialog.update-pop[open]')`, 'popup closed');
  for (const hash of ['#/new', '#/customers', '#/stats', '#/history']) {
    await evaluate(`location.hash = ${JSON.stringify(hash)}; true`);
    await page.sleep(400);
  }
  await page.sleep(1500);
  assert.equal(await evaluate('window.__stay === true'), true, 'the page was never reloaded');
  assert.equal(await evaluate('appUpdate.version()'), 'toucanbill-v59', 'still running v59');
  assert.equal(await evaluate(`(() => { const c = document.querySelector('.update-chip'); return !!c && !c.hidden; })()`), true, 'the Update chip stays');
  assert.equal(await evaluate(`!!document.querySelector('dialog.update-pop[open]')`), false, 'the popup does not come back by itself');
  // Settings > Check for updates offers the waiting update again (it does not say "up to date").
  await evaluate(`location.hash = '#/settings'; true`);
  await page.sleep(400);
  assert.equal(await evaluate('appUpdate.check()'), 'update');
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'popup from Check for updates');
});

test('"Update now" reloads into this version, with no second toast', async () => {
  await evaluate(`window.__old = true; [...document.querySelectorAll('dialog.update-pop[open] button')].find((b) => b.textContent.trim() === 'Update now').click(); true`);
  // On Settings (a form) it asks first.
  await waitFor(`[...document.querySelectorAll('dialog[open] button')].some((b) => b.textContent.trim() === 'Reload')`, 'reload confirm');
  await evaluate(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Reload').click(); true`);
  await waitFor(`!window.__old && typeof db === 'object' && !!document.querySelector('#view > div')`, 'reload into the new version', 15000);
  assert.equal(await evaluate('appUpdate.version()'), NEW_CACHE);
  await page.sleep(800);
  assert.equal(await evaluate(`!!document.querySelector('.whats-new')`), false);
  assert.deepEqual(await evaluate('window.__problems || []'), []);
});
