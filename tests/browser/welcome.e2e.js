// Browser test for the first-run welcome (#/welcome, js/views/welcome.js). Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
//
// 1. A fresh install opens on the welcome (no bottom nav), whatever the hash. The name is required; phone, address
//    and logo are optional; Back keeps what was typed; Finish saves the business details, the logo and setupDone, and
//    nothing else changes. New has no setup hint, the welcome never comes back, and a backup never carries setupDone.
//    Every step fits 320/360/390px with 48px tap targets.
// 2. Skip setup saves only setupDone; New shows the setup hint; the welcome never comes back.
// 3. A shop with a business name, or with any record, never sees it; neither does a live shop updating from the
//    version before the welcome (and nothing stored changes).
// 4. "Restore a backup" opens Settings > Backup; "Try demo data" opens the demo (no welcome there) and "Back to my data"
//    returns to the welcome with the real data untouched.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const harness = require('./harness.js');

const ROOT = path.resolve(__dirname, '..', '..');
// The live version when this was built ("Merge feature/backdate", toucanbill-v50), the last one without the welcome.
const LIVE_REF = process.env.LIVE_REF || '69ac69b';
const git = (...args) => execFileSync('git', args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
// A real PNG to use as the logo: the app's own 192px icon.
const PNG = fs.readFileSync(path.join(ROOT, 'icons', 'icon-192.png'));

const CAPTURE = `(() => {
  window.__problems = [];
  const keep = (kind) => (...a) => window.__problems.push(kind + ': ' + a.map((x) => (x && x.message) || String(x)).join(' '));
  const err = console.error.bind(console), warn = console.warn.bind(console);
  console.error = (...a) => { keep('error')(...a); err(...a); };
  console.warn = (...a) => { keep('warn')(...a); warn(...a); };
  addEventListener('error', (e) => keep('uncaught')(e.message));
  addEventListener('unhandledrejection', (e) => keep('rejection')(e.reason));
})()`;

/** Raw settings rows of 'resibobz' (sorted by key) and the number of rows in every other store. */
const SNAPSHOT = `(async () => {
  const idb = await new Promise((res, rej) => { const r = indexedDB.open('resibobz'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const out = { version: idb.version, rows: {} };
  for (const s of [...idb.objectStoreNames].sort()) {
    const st = idb.transaction(s).objectStore(s);
    out.rows[s] = await new Promise((res) => { const r = st.getAll(); r.onsuccess = () => res(r.result); });
  }
  idb.close();
  out.rows.settings.sort((a, b) => a.key.localeCompare(b.key));
  return out;
})()`;

const ON_WELCOME = `location.hash === '#/welcome' && !!document.querySelector('#welcome-step')`;

/** A fresh install with the welcome kept and console capture on, at `hash`. */
async function freshInstall(hash = '#/new') {
  const page = await harness.open(hash, { welcome: true, gst: false });
  try {
    await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
    await page.reloadAt(hash);
    await page.waitFor(ON_WELCOME, 'the welcome', 10000);
  } catch (err) {
    await page.close();
    throw err;
  }
  return page;
}

function helpers(page) {
  const { evaluate, waitFor } = page;
  const step = () => evaluate(`document.querySelector('#welcome-step').textContent`);
  const type = (sel, value) => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const click = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click(), true`);
  const navHidden = () => evaluate(`getComputedStyle(document.querySelector('.bottom-nav')).display === 'none'`);
  const settings = () => evaluate(`db.getSettings()`);
  return { evaluate, waitFor, step, type, click, navHidden, settings };
}

/** Nothing sticks out past the screen, and every visible button and link in the view is at least 48px tall. */
async function assertFits(page, what) {
  for (const width of [320, 360, 390]) {
    await page.setWidth(width);
    await harness.sleep(50);
    const r = await page.evaluate(`(() => {
      const W = ${width};
      const out = [];
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('dialog') || el.offsetParent === null) continue;
        const b = el.getBoundingClientRect();
        if (b.width && b.right > W + 0.5) out.push(el.tagName.toLowerCase() + '#' + el.id + '.' + el.className);
      }
      const small = [...document.querySelectorAll('#view button, #view a, #view label.btn')]
        .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 48)
        .map((el) => el.textContent.trim());
      return { inner: window.innerWidth, out: out.slice(0, 6), small };
    })()`);
    assert.equal(r.inner, width, `${what} at ${width}px: the layout viewport widened`);
    assert.deepEqual(r.out, [], `${what} at ${width}px: sticks out`);
    assert.deepEqual(r.small, [], `${what} at ${width}px: tap targets under 48px`);
  }
  await page.setWidth(harness.WIDTH);
}

test('a fresh install opens on the welcome; Finish saves the business details and it never comes back', async () => {
  const page = await freshInstall('#/history');
  const { evaluate, waitFor, step, type, click, navHidden, settings } = helpers(page);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'toucanbill-welcome-'));
  try {
    const before = await evaluate(SNAPSHOT);
    assert.equal(await step(), 'Step 1 of 3');
    assert.equal(await navHidden(), true, 'no bottom nav on the welcome');
    assert.equal(await evaluate('document.title'), 'Welcome · Toucan Bill');
    assert.match(await evaluate(`document.querySelector('.welcome-title').textContent`), /Welcome to Toucan Bill/);
    await assertFits(page, 'step 1');

    // The name is required.
    await click('#welcome-next');
    assert.equal(await step(), 'Step 1 of 3');
    assert.equal(await evaluate(`document.querySelector('#welcome-name-err').textContent`), 'Type your business name, or tap Skip setup');
    await type('#welcome-name', '  Test Store  ');
    await click('#welcome-next');
    await waitFor(`document.querySelector('#welcome-step').textContent === 'Step 2 of 3' && !!document.querySelector('#welcome-phone')`, 'step 2');
    await assertFits(page, 'step 2');
    await type('#welcome-phone', '+501 000-0000');
    await type('#welcome-address', '1 Test Street\nBelmopan');
    await click('#welcome-next');
    await waitFor(`document.querySelector('#welcome-step').textContent === 'Step 3 of 3' && !!document.querySelector('#welcome-finish')`, 'step 3');
    await assertFits(page, 'step 3');

    // Logo (optional).
    const file = path.join(tmp, 'logo.png');
    fs.writeFileSync(file, PNG);
    const { root } = await page.cdp.send('DOM.getDocument');
    const { nodeId } = await page.cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#welcome-logo-file' });
    await page.cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
    await waitFor(`!!document.querySelector('#welcome-logo-preview img')`, 'logo preview');
    assert.equal(await evaluate(`document.querySelector('#welcome-logo-remove').hidden`), false);

    // Back keeps everything typed.
    await click('#welcome-back');
    await waitFor(`!!document.querySelector('#welcome-phone')`, 'back to step 2');
    assert.equal(await evaluate(`document.querySelector('#welcome-phone').value`), '+501 000-0000');
    assert.equal(await evaluate(`document.querySelector('#welcome-address').value`), '1 Test Street\nBelmopan');
    await click('#welcome-back');
    await waitFor(`!!document.querySelector('#welcome-name')`, 'back to step 1');
    assert.equal(await evaluate(`document.querySelector('#welcome-name').value`), '  Test Store  ');
    await click('#welcome-next');
    await waitFor(`!!document.querySelector('#welcome-phone')`, 'step 2 again');
    await click('#welcome-next');
    await waitFor(`!!document.querySelector('#welcome-logo-preview img')`, 'step 3 keeps the logo');

    // Nothing is written before Finish.
    assert.deepEqual(await evaluate(SNAPSHOT), before, 'nothing saved before Finish');
    await click('#welcome-finish');
    await waitFor(`location.hash === '#/new' && !!document.querySelector('.line-item')`, 'New after Finish', 10000);
    assert.equal(await evaluate(`document.getElementById('toast').textContent`), 'All set! Make your first receipt.');
    assert.equal(await navHidden(), false, 'bottom nav back');
    assert.equal(await evaluate(`!!document.querySelector('.setup-hint')`), false, 'no setup hint: the name is in');

    const s = await settings();
    assert.deepEqual(s.business, { name: 'Test Store', address: '1 Test Street\nBelmopan', phone: '+501 000-0000', email: '', gstTin: '' });
    assert.equal(s.logo.format, 'PNG');
    assert.match(s.logo.dataUrl, /^data:image\/png;base64,/);
    assert.equal(s.setupDone, true);
    assert.equal(s.gstEnabled, false, 'GST stays off on a new install');
    // Only business, logo and setupDone changed.
    const after = await evaluate(SNAPSHOT);
    const changed = new Set(['business', 'logo', 'setupDone']);
    assert.deepEqual(after.rows.settings.filter((r) => !changed.has(r.key)), before.rows.settings.filter((r) => !changed.has(r.key)));
    for (const st of ['products', 'customers', 'receipts', 'quotes']) assert.deepEqual(after.rows[st], [], st + ' still empty');

    // A backup never carries setupDone (device-only).
    const exported = await evaluate(`db.dumpAll().then((d) => backup.build(d))`);
    assert.equal('setupDone' in exported.settings, false);
    assert.equal(exported.settings.business.name, 'Test Store');

    // The welcome never comes back.
    await page.reloadAt('#/new');
    await waitFor(`typeof db === 'object' && !!document.querySelector('.line-item')`, 'restart');
    await harness.sleep(300);
    assert.equal(await evaluate('location.hash'), '#/new');
    assert.equal(await evaluate('db.isFreshInstall()'), false);
    assert.deepEqual(await evaluate('window.__problems'), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    await page.close();
  }
});

test('Skip setup saves only setupDone; New shows the setup hint and the welcome never comes back', async () => {
  const page = await freshInstall();
  const { evaluate, waitFor, click, navHidden } = helpers(page);
  try {
    const before = await evaluate(SNAPSHOT);
    await click('#welcome-skip');
    await waitFor(`location.hash === '#/new' && !!document.querySelector('.line-item')`, 'New after Skip', 10000);
    assert.equal(await evaluate(`document.getElementById('toast').textContent`), 'You can add your business details any time in Settings');
    assert.equal(await navHidden(), false);
    assert.equal(await evaluate(`!!document.querySelector('.setup-hint')`), true, 'New still asks for the business name');
    const after = await evaluate(SNAPSHOT);
    assert.deepEqual(after.rows.settings.filter((r) => r.key !== 'setupDone'), before.rows.settings);
    assert.deepEqual(after.rows.settings.filter((r) => r.key === 'setupDone'), [{ key: 'setupDone', value: true }]);
    await page.reloadAt('#/new');
    await waitFor(`typeof db === 'object' && !!document.querySelector('.line-item')`, 'restart');
    await harness.sleep(300);
    assert.equal(await evaluate('location.hash'), '#/new', 'no welcome after skipping');
    assert.deepEqual(await evaluate('window.__problems'), []);
  } finally {
    await page.close();
  }
});

test('a shop with a business name or any record never sees the welcome', async () => {
  const page = await freshInstall();
  const { evaluate, waitFor } = helpers(page);
  const restartAt = async (hash) => {
    await page.reloadAt(hash);
    await waitFor(`typeof db === 'object' && !!document.querySelector('#view > div')`, 'restart');
    await harness.sleep(300);
    return evaluate('location.hash');
  };
  try {
    // A business name (typed in Settings, never through the welcome).
    await evaluate(`db.getSettings().then((s) => db.setSetting('business', { ...s.business, name: 'Test Store' })).then(() => true)`);
    assert.equal(await restartAt('#/new'), '#/new');
    // No name, but a saved product / customer / receipt.
    await evaluate(`db.getSettings().then((s) => db.setSetting('business', { ...s.business, name: '  ' })).then(() => true)`);
    assert.equal(await restartAt('#/new'), '#/welcome', 'a blank name with nothing saved is still a fresh install');
    await evaluate(`db.putMany({ products: [{ name: 'Test Product A', unit: '', priceCents: 500, zeroRated: false }] }).then(() => true)`);
    assert.equal(await restartAt('#/new'), '#/new', 'a saved product');
    await evaluate(`db.clear('products').then(() => db.putMany({ customers: [{ name: 'Test Customer A', phone: '', email: '', tin: '', address: '' }] })).then(() => true)`);
    assert.equal(await restartAt('#/history'), '#/history', 'a saved customer');
    await evaluate(`db.clear('customers').then(() => db.getSettings()).then((s) => db.saveNewDocument('receipt',
      receipt.buildReceipt({ customer: {}, paymentMethod: 'cash', lines: [{ description: 'Test Product B', qtyMilli: 1000, unitCents: 550, zeroRated: false }] }, s))).then(() => true)`);
    assert.equal(await restartAt('#/new'), '#/new', 'a saved receipt');
    assert.deepEqual(await evaluate('window.__problems'), []);
  } finally {
    await page.close();
  }
});

test('a live shop updating from the version before the welcome never sees it, and nothing stored changes', async () => {
  const liveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'toucanbill-live-'));
  for (const f of git('ls-tree', '-r', '--name-only', LIVE_REF).toString().split('\n').filter((f) => f && !f.startsWith('tests/') && !/\.mp4$/.test(f))) {
    fs.mkdirSync(path.dirname(path.join(liveDir, f)), { recursive: true });
    fs.writeFileSync(path.join(liveDir, f), git('show', LIVE_REF + ':' + f));
  }
  const page = await harness.open('#/new', { root: liveDir });
  const { evaluate, waitFor } = page;
  try {
    await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
    await page.reloadAt('#/new');
    await waitFor(`typeof db === 'object' && !!document.querySelector('#view > div')`, 'live app');
    await waitFor('!!navigator.serviceWorker.controller', 'live service worker in control', 15000);
    assert.equal(await evaluate('typeof db.isFreshInstall'), 'undefined', 'starts on the version before the welcome');
    await evaluate(`(async () => {
      await db.setSettings({ business: { name: 'Test Store', address: '', phone: '', email: '', gstTin: '' } });
      const s = await db.getSettings();
      await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: 'Test Customer A' }, paymentMethod: 'cash',
        lines: [{ description: 'Test Product A', qtyMilli: 1000, unitCents: 1000, zeroRated: false }] }, s));
      return true;
    })()`);
    const before = await evaluate(SNAPSHOT);

    page.server.root = ROOT;
    await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
    await waitFor(`!!document.querySelector('dialog.update-pop[open]') || !!(document.querySelector('.update-chip') && !document.querySelector('.update-chip').hidden)`, 'update chip or popup', 15000);
    await evaluate(`document.querySelector('dialog.update-pop[open]') || document.querySelector('.update-chip').click(); true`);
    await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'update popup', 5000);
    await evaluate(`window.__old = true; [...document.querySelectorAll('dialog.update-pop[open] button')].find((b) => b.textContent.trim() === 'Update now').click(); true`);
    await waitFor(`!window.__old && typeof db === 'object' && typeof db.isFreshInstall === 'function' && !!document.querySelector('#view > div')`, 'reload into the new version', 15000);
    await harness.sleep(300);
    assert.equal(await evaluate('location.hash'), '#/new', 'no welcome for a live shop');
    assert.deepEqual(await evaluate(SNAPSHOT), before, 'nothing stored changed (no setupDone row)');
    assert.deepEqual(await evaluate('window.__problems'), []);
  } finally {
    await page.close();
    fs.rmSync(liveDir, { recursive: true, force: true });
  }
});

test('"Restore a backup" opens Settings > Backup; the demo skips the welcome and "Back to my data" returns to it', async () => {
  const page = await freshInstall();
  const { evaluate, waitFor, click, navHidden } = helpers(page);
  try {
    await click('#welcome-restore');
    await waitFor(`location.hash === '#/settings/backup' && !!document.querySelector('#backup')`, 'Settings > Backup');
    assert.equal(await navHidden(), false);
    await page.reloadAt('#/new');
    await waitFor(ON_WELCOME, 'the welcome again: not set up yet', 10000);

    await click('#welcome-demo');
    await waitFor(`!!document.querySelector('dialog.dialog[open]')`, 'demo confirm');
    await evaluate(`window.__real = true; [...document.querySelectorAll('dialog.dialog[open] button')].find((b) => b.textContent.trim() === 'Open demo').click(); true`);
    await waitFor(`!window.__real && typeof db === 'object' && db.isDemoDb && location.hash === '#/stats' && !!document.querySelector('.demo-bar')`, 'the demo', 15000);
    await harness.sleep(300);
    assert.equal(await evaluate('location.hash'), '#/stats', 'no welcome in the demo');
    assert.equal(await navHidden(), false);

    await evaluate(`window.__demo = true; [...document.querySelectorAll('.demo-bar button')].find((b) => b.textContent.trim() === 'Back to my data').click(); true`);
    await waitFor(`!window.__demo && typeof db === 'object' && !db.isDemoDb && ${ON_WELCOME}`, 'back on the welcome', 15000);
    assert.equal(await evaluate(`db.count('receipts')`), 0, 'the real data is untouched');
    assert.deepEqual(await evaluate('window.__problems'), []);
  } finally {
    await page.close();
  }
});
