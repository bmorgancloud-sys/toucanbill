// Browser test: "Later" holds the update until "Update now" is tapped, even after the app is closed (sw.js HOLD).
// A new deploy is offered; Later; every tab closes (the browser then activates the new worker by itself); reopening
// still runs the old version, offers the update again, keeps the data and survives more reloads; Check for updates
// offers it; Update now switches to the new version and only its cache is left. Also: a newer deploy arriving while
// one is held goes straight to the newest on Update now. Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./harness.js');

const ROOT = path.resolve(__dirname, '..', '..');
const CURRENT = /const CACHE_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'))[1];

const CAPTURE = `(() => {
  window.__problems = [];
  const keep = (kind) => (...a) => window.__problems.push(kind + ': ' + a.map((x) => (x && x.message) || String(x)).join(' '));
  const err = console.error.bind(console), warn = console.warn.bind(console);
  console.error = (...a) => { keep('error')(...a); err(...a); };
  console.warn = (...a) => { keep('warn')(...a); warn(...a); };
  addEventListener('error', (e) => keep('uncaught')(e.message));
  addEventListener('unhandledrejection', (e) => keep('rejection')(e.reason));
})()`;

let page, evaluate, waitFor;
const build = () => evaluate('window.__build || "old"');
const rawState = () => evaluate(`new Promise((resolve) => { const ch = new MessageChannel(); ch.port1.onmessage = (e) => resolve(e.data);
  navigator.serviceWorker.controller.postMessage({ type: 'GET_STATE' }, [ch.port2]); })`);
const state = () => rawState().then((s) => ({ version: s.version, held: s.held }));
const swLog = () => rawState().then((s) => s.log.join('\n'));
const cacheNames = () => evaluate('caches.keys()');
const popupOpen = () => evaluate(`!!document.querySelector('dialog.update-pop[open]')`);
const chipShown = () => evaluate(`(() => { const c = document.querySelector('.update-chip'); return !!c && !c.hidden; })()`);
const tap = (label) => evaluate(`[...document.querySelectorAll('dialog.update-pop[open] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click(); true`);

/** Serve a new version: CACHE_VERSION `name`, and an app.js that marks itself (window.__build = name). */
function deploy(name) {
  page.server.swVersion = name;
  page.server.rewrite = { '/js/app.js': (src) => src + `\nwindow.__build = ${JSON.stringify(name)};\n` };
}

/** Close every tab of the app (as a phone swiping it away), wait, and open it again. */
async function closeAndReopen(hash = '#/history') {
  await page.goto('about:blank');
  await page.sleep(2000);   // with no tab left, the browser activates the waiting worker by itself
  await page.goto(page.base + hash);
  await waitFor('typeof db === "object" && !!document.querySelector("#view > div")', 'app reopened', 15000);
}

async function offerAndLater() {
  await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'update popup', 20000);
  await tap('Later');
  await waitFor(`!document.querySelector('dialog.update-pop[open]')`, 'popup closed');
}

test.before(async () => {
  page = await harness.open('#/history');
  ({ evaluate, waitFor } = page);
  await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
  await page.reloadAt('#/history');
  await waitFor('!!navigator.serviceWorker.controller', 'service worker in control', 15000);
  await evaluate(`(async () => {
    const s = await db.getSettings();
    await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: 'Test Customer A' }, paymentMethod: 'cash',
      lines: [{ description: 'Test Product A', qtyMilli: 1000, unitCents: 1234, zeroRated: true }] }, s));
    return true; })()`);
});

test.after(async () => {
  if (page) await page.close();
});

test('Later, then the app is closed: reopening still runs the old version and offers the update again', async () => {
  deploy('toucanbill-hold-e2e-1');
  await offerAndLater();
  await closeAndReopen();
  assert.equal(await build(), 'old', 'still the old code');
  assert.deepEqual(await state(), { version: 'toucanbill-hold-e2e-1', held: CURRENT }, 'the new worker is active and holding the old version');
  assert.equal(await evaluate('appUpdate.version()'), CURRENT, 'Settings shows the version really running');
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'the popup is offered again by itself', 10000);
  assert.ok(await chipShown());
  assert.equal(await evaluate(`db.getAll('receipts').then((r) => r.length)`), 1, 'the data is all there');
  await tap('Later');
  // Back to the foreground (iOS resumes without reloading): the held update pops up again.
  await waitFor(`!document.querySelector('dialog.update-pop[open]')`, 'popup closed');
  await evaluate(`document.dispatchEvent(new Event('visibilitychange')), true`);
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'the held update pops up again on return', 10000);
  assert.equal(await build(), 'old', 'still the old code');
  await tap('Later');
  // Reload and close again: still held.
  await closeAndReopen('#/new');
  assert.equal(await build(), 'old');
  assert.ok(await chipShown(), 'the chip is back after every start');
  assert.deepEqual((await cacheNames()).sort(), ['toucanbill-hold-e2e-1', CURRENT].sort(), 'both versions kept');
  assert.deepEqual(await evaluate('window.__problems || []'), []);
});

test('Check for updates offers the held update; Update now switches to the new version and drops the old one', async () => {
  await evaluate(`location.hash = '#/history'; true`);
  await page.sleep(300);
  assert.equal(await evaluate('appUpdate.check()'), 'update');
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'popup');
  await evaluate('window.__old = true; true');
  await tap('Update now');
  await waitFor(`!window.__old && typeof db === 'object' && !!document.querySelector('#view > div')`, 'reload into the new version', 15000);
  assert.equal(await build(), 'toucanbill-hold-e2e-1');
  assert.deepEqual(await state(), { version: 'toucanbill-hold-e2e-1', held: null });
  assert.equal(await evaluate('appUpdate.version()'), 'toucanbill-hold-e2e-1');
  assert.deepEqual(await cacheNames(), ['toucanbill-hold-e2e-1']);
  assert.equal(await chipShown(), false);
  assert.equal(await evaluate(`db.getAll('receipts').then((r) => r.length)`), 1);
  assert.equal(await evaluate('appUpdate.check()'), 'current', 'nothing else to update');
});

test('held, then a newer deploy: Update now goes straight to the newest version', async () => {
  deploy('toucanbill-hold-e2e-2');
  await offerAndLater();
  await closeAndReopen();
  assert.equal(await build(), 'toucanbill-hold-e2e-1', 'held on the version from the last test');
  assert.deepEqual(await state(), { version: 'toucanbill-hold-e2e-2', held: 'toucanbill-hold-e2e-1' });
  if (await popupOpen()) await tap('Later');
  deploy('toucanbill-hold-e2e-3');
  await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await waitFor(`navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)`, 'toucanbill-hold-e2e-3 waiting', 20000);
  await page.sleep(500);
  assert.equal(await evaluate('appUpdate.check()'), 'update');
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'popup');
  await evaluate('window.__old = true; true');
  await tap('Update now');
  await waitFor(`!window.__old && typeof db === 'object' && !!document.querySelector('#view > div')`, 'reload into the newest', 15000);
  assert.equal(await build(), 'toucanbill-hold-e2e-3');
  assert.deepEqual(await state(), { version: 'toucanbill-hold-e2e-3', held: null });
  assert.deepEqual(await cacheNames(), ['toucanbill-hold-e2e-3']);
  page.server.rewrite = null;
  assert.deepEqual(await evaluate('window.__problems || []'), []);
});

// iPhone home-screen app (v62 test): closing the app killed the worker too, and the activate step was cut short or
// skipped, so the phone came back on the new version with nothing held. Here the new version's activate never runs.
test('iPhone: the activate step never runs; Later still holds, Update now releases it for good', async () => {
  const name = 'toucanbill-hold-e2e-4';
  deploy(name);
  page.server.rewrite['/sw.js'] = (src) => src
    .replace(/const CACHE_VERSION = '[^']*'/, `const CACHE_VERSION = '${name}'`)
    .replace(`self.addEventListener('activate'`, `self.addEventListener('activate-never-runs'`);
  await offerAndLater();
  await closeAndReopen();
  assert.equal(await build(), 'toucanbill-hold-e2e-3', 'still the old code');
  assert.deepEqual(await state(), { version: name, held: 'toucanbill-hold-e2e-3' }, 'decided at the first fetch');
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'the popup is offered again by itself', 10000);
  assert.ok(await chipShown());
  const log = await swLog();
  assert.match(log, /installed/);
  assert.match(log, /decided: hold toucanbill-hold-e2e-3/);
  assert.doesNotMatch(log, /: activate$/m, 'activate really never ran');
  // Closed again: still held (the decision is stored, not worked out again).
  await tap('Later');
  await closeAndReopen();
  assert.equal(await build(), 'toucanbill-hold-e2e-3');

  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'popup', 10000);
  await evaluate('window.__old = true; true');
  await tap('Update now');
  await waitFor(`!window.__old && typeof db === 'object' && !!document.querySelector('#view > div')`, 'reload into the new version', 15000);
  assert.equal(await build(), name);
  assert.deepEqual(await state(), { version: name, held: null });
  assert.deepEqual(await cacheNames(), [name], 'the old version is gone');
  // Closed and reopened after Update now: stays on the new version, nothing offered.
  await closeAndReopen();
  assert.equal(await build(), name);
  await page.sleep(1000);
  assert.equal(await chipShown(), false);
  assert.equal(await evaluate('appUpdate.check()'), 'current');
  assert.match(await swLog(), /Update now \(released toucanbill-hold-e2e-3\)/);
  assert.equal(await evaluate(`db.getAll('receipts').then((r) => r.length)`), 1, 'the data is all there');

  // Settings > App > Update details shows the log.
  await evaluate(`location.hash = '#/settings'; true`);
  await waitFor(`(() => { const d = document.querySelector('details.update-log'); return !!d && !d.hidden
    && d.querySelector('summary').textContent === 'Update details' && /decided: hold/.test(d.querySelector('pre').textContent); })()`,
  'Update details in Settings', 10000);
  page.server.rewrite = null;
  assert.deepEqual(await evaluate('window.__problems || []'), []);
});
