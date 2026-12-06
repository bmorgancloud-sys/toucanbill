// Browser test for Settings > Charge GST (gstEnabled). Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
//
// 1. A phone on the live version with GST receipts updates: nothing stored changes except one new settings row,
//    gstEnabled = true, and New still charges GST.
// 2. A phone on the live version whose receipts never charged GST updates: gstEnabled = false.
// 3. A new install starts with GST off: New has no zero-rated box, no TIN and just a Total; the saved receipt's total
//    is the sum of its items; its PDF has no GST, no TIN and no "Tax invoice"; Stats has no GST summary; an old GST
//    receipt re-shared with GST off still shows its GST; turning GST back on brings every field back and the stored
//    zero-rated flags; a backup keeps gstEnabled, and a file without it gets the one-time rule.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const harness = require('./harness.js');

const ROOT = path.resolve(__dirname, '..', '..');
// The live version when this was built ("Merge update-popup", toucanbill-v43). Pinned so the test keeps meaning
// "update from what clients have installed" after this branch is merged.
const LIVE_REF = process.env.LIVE_REF || 'c6d3ca1';
const NEW_CACHE = /const CACHE_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'))[1];
const git = (...args) => execFileSync('git', args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });

/** Write the app files of LIVE_REF into a temp folder (no checkout, the working tree is untouched). */
function exportLive() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toucanbill-live-'));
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

/** Raw rows of every store of 'resibobz', plus our localStorage keys. */
const SNAPSHOT = `(async () => {
  const idb = await new Promise((res, rej) => { const r = indexedDB.open('resibobz'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const out = { version: idb.version, rows: {}, local: {} };
  for (const s of [...idb.objectStoreNames].sort()) {
    const st = idb.transaction(s).objectStore(s);
    out.rows[s] = await new Promise((res) => { const r = st.getAll(); r.onsuccess = () => res(r.result); });
  }
  idb.close();
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); out.local[k] = localStorage.getItem(k); }
  return out;
})()`;

/** Open the live version, fill it with `fill` (an async function body using the live db.js), update, return both snapshots. */
async function updateFromLive(fill) {
  const liveDir = exportLive();
  const page = await harness.open('#/history', { root: liveDir });
  const { evaluate, waitFor } = page;
  try {
    await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
    await page.reloadAt('#/history');
    await waitFor('typeof db === "object" && !!document.querySelector("#view > div")', 'live app to restart');
    await waitFor('!!navigator.serviceWorker.controller', 'live service worker in control', 15000);
    assert.equal(await evaluate('typeof receipt.showsGst'), 'undefined', 'starts on the version before the GST setting');
    await evaluate(`(async () => {
      const s = await db.getSettings();
      const line = (description, cents, qty = 1, zeroRated = false) => ({ description, qtyMilli: qty * 1000, unitCents: cents, zeroRated });
      ${fill}
      return true;
    })()`);
    const before = await evaluate(SNAPSHOT);
    assert.equal(before.rows.settings.some((r) => r.key === 'gstEnabled'), false);

    page.server.root = ROOT;
    await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
    // The popup opens by itself only at a calm moment; otherwise the header chip opens it.
    await waitFor(`!!document.querySelector('dialog.update-pop[open]') || !!(document.querySelector('.update-chip') && !document.querySelector('.update-chip').hidden)`, 'update chip or popup', 15000);
    await evaluate(`document.querySelector('dialog.update-pop[open]') || document.querySelector('.update-chip').click(); true`);
    await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'update popup', 5000);
    await evaluate(`window.__old = true; [...document.querySelectorAll('dialog.update-pop[open] button')].find((b) => b.textContent.trim() === 'Update now').click(); true`);
    await waitFor(`!window.__old && typeof receipt === 'object' && typeof receipt.showsGst === 'function' && !!document.querySelector('#view > div')`, 'reload into the new version', 15000);
    assert.equal(await evaluate('appUpdate.version()'), NEW_CACHE);
    // The release message: this phone has receipts, so the release line (list filters) shows once as a toast after the update.
    await waitFor(`localStorage.getItem('resibobz.lastReleaseShown') === appRelease.id`, 'release marked as shown', 5000);
    const whatsNew = await evaluate(`(document.querySelector('.whats-new') || {}).textContent || ''`);
    const after = await evaluate(SNAPSHOT);
    return { page, before, after, whatsNew, problems: await evaluate('window.__problems || []') };
  } catch (err) {
    await page.close();
    throw err;
  } finally {
    fs.rmSync(liveDir, { recursive: true, force: true });
  }
}

/** Every stored row is unchanged; settings gained exactly one row, gstEnabled = `value`. */
function assertOnlyGstAdded(before, after, value) {
  assert.equal(after.version, before.version, 'no database upgrade');
  for (const s of ['products', 'customers', 'receipts', 'quotes']) assert.deepEqual(after.rows[s], before.rows[s], s + ' unchanged');
  assert.deepEqual(after.rows.settings.filter((r) => r.key !== 'gstEnabled'), before.rows.settings, 'every old setting unchanged');
  assert.deepEqual(after.rows.settings.filter((r) => r.key === 'gstEnabled'), [{ key: 'gstEnabled', value }]);
  assert.deepEqual(harness.withoutAdded(after).local, before.local, 'localStorage unchanged except the release message key');
  assert.equal(after.local['resibobz.lastReleaseShown'], 'list-filters-v1');
}

test('update from the live version with GST receipts: Charge GST comes out on, nothing stored changes', async () => {
  const { page, before, after, whatsNew, problems } = await updateFromLive(`
    await db.setSettings({ business: { name: 'Test Store', address: '1 Test Street', phone: '+501 000-0000', email: '', gstTin: '000123456' } });
    const s2 = await db.getSettings();
    await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: 'Test Customer A', tin: 'TIN-77' }, paymentMethod: 'cash',
      lines: [line('Test Product A', 1000, 2), line('Test Product B', 550, 1, true)] }, s2));
    await db.saveNewDocument('quote', quote.buildQuote({ customer: { name: 'Test Customer B' }, lines: [line('Test Product A', 1000)],
      validUntil: quote.defaultValidUntil(), notes: '' }, s2));
    await db.putMany({ products: [{ name: 'Test Product B', unit: '', priceCents: 550, zeroRated: true }] });`);
  try {
    assertOnlyGstAdded(before, after, true);
    assert.match(whatsNew, /Find any invoice quick, print di list!/, 'the what\'s-new toast showed after the update');
    const { evaluate, waitFor } = page;
    // New still charges GST, as before.
    await evaluate(`location.hash = '#/new'; true`);
    await waitFor(`location.hash === '#/new' && !!document.querySelector('.sticky-totals')`, 'New');
    assert.match(await evaluate(`document.querySelector('.sticky-totals').textContent`), /GST \(12\.5%\)/);
    assert.equal(await evaluate(`document.querySelectorAll('.line-item input[type=checkbox]').length`), 1, 'zero-rated box shown');
    // The old receipt's PDF is unchanged in content: GST rows, both TINs.
    const pdf = await evaluate(`db.getAll('receipts').then((all) => pdf.documentBlob(all[0])).then((b) => b.text())`);
    for (const t of ['(GST TIN: 000123456)', '(TIN: TIN-77)', '(Subtotal)', '(GST summary)']) assert.ok(pdf.includes(t), t);
    assert.deepEqual(problems, []);
  } finally {
    await page.close();
  }
});

test('update from the live version whose receipts never charged GST: Charge GST comes out off', async () => {
  const { page, before, after, problems } = await updateFromLive(`
    await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: {}, paymentMethod: 'cash', lines: [line('Test Product B', 550, 3, true)] }, s));`);
  try {
    assertOnlyGstAdded(before, after, false);
    assert.equal(after.rows.receipts[0].gstCents, 0);
    assert.deepEqual(problems, []);
  } finally {
    await page.close();
  }
});

// ---- A new install on this version ----

let page, evaluate, waitFor;
const problems = () => evaluate('window.__problems || []');
async function go(hash, ready) {
  await evaluate(`location.hash = ${JSON.stringify(hash)}; true`);
  await waitFor(`location.hash === ${JSON.stringify(hash)} && (${ready})`, hash, 10000);
}
const type = (label, value) => evaluate(`(() => {
  const l = [...document.querySelectorAll('.field label')].find((x) => x.textContent.trim().replace(/ \\*$/, '') === ${JSON.stringify(label)});
  if (!l) throw new Error('No field ' + ${JSON.stringify(label)});
  l.control.value = ${JSON.stringify(value)};
  l.control.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
const labels = () => evaluate(`[...document.querySelectorAll('#view .field label, #view .check-label')].filter((l) => l.offsetParent).map((l) => l.textContent.trim().replace(/ \\*$/, ''))`);
const pdfOf = (store, number) => evaluate(`db.getAll(${JSON.stringify(store)}).then((all) => pdf.documentBlob(all.find((r) => r.number === ${JSON.stringify(number)}))).then((b) => b.text())`);
const saveSettings = async () => {
  await evaluate(`document.querySelector('.sticky-bar button[type=submit]').click(); true`);
  await waitFor(`(document.getElementById('toast') || {}).textContent === 'Settings saved'`, 'settings saved');
};
const setGstInSettings = async (on) => {
  await go('#/settings', `!!document.getElementById('gst-enabled')`);
  await evaluate(`(() => { const t = document.getElementById('gst-enabled'); if (t.checked !== ${on}) t.click(); return true; })()`);
  await saveSettings();
};

test('new install: GST off by default; New, the saved receipt, its PDF and Stats have no GST or TIN', async () => {
  page = await harness.open('#/new', { gst: false });
  ({ evaluate, waitFor } = page);
  await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
  await page.reloadAt('#/new');
  await waitFor('typeof db === "object" && !!document.querySelector(".sticky-totals")', 'app to restart');
  assert.equal(await evaluate(`db.getSetting('gstEnabled')`), false, 'a new install starts with GST off');

  // A business TIN and a zero-rated product + customer TIN saved earlier (as if GST had been on once): all hidden.
  await evaluate(`(async () => {
    await db.setSettings({ business: { name: 'Test Store', address: '1 Test Street', phone: '+501 000-0000', email: '', gstTin: '000123456' } });
    await db.putMany({ products: [{ name: 'Test Product B', unit: '', priceCents: 550, zeroRated: true }],
      customers: [{ name: 'Test Customer A', phone: '+501 000-0001', email: '', tin: 'TIN-77', address: '' }] });
    return true;
  })()`);
  await page.reloadAt('#/new');
  await waitFor('!!document.querySelector(".sticky-totals")', 'New');
  assert.equal(await evaluate(`document.querySelectorAll('.line-item input[type=checkbox]').length`), 0, 'no zero-rated box');
  assert.ok(!(await labels()).includes('TIN'), 'no customer TIN field');
  await type('Name', 'Test Customer A');
  await type('Description', 'Test Product A');
  await type('Qty', '2');
  await type('Unit price ($)', '10');
  await evaluate(`[...document.querySelectorAll('#view button')].find((b) => b.textContent.trim() === '+ Add item').click(); true`);
  await waitFor(`document.querySelectorAll('.line-item').length === 2`, 'second item');
  await evaluate(`(() => { const d = document.querySelectorAll('.line-item')[1].querySelector('input'); d.value = 'Test Product B';
    d.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const bar = await evaluate(`document.querySelector('.sticky-totals').textContent`);
  assert.equal(bar.replace(/\s+/g, ' ').trim(), 'Total $25.50', 'just the Total: 2 x $10.00 + $5.50');
  assert.doesNotMatch(await evaluate(`document.querySelector('#view').innerText`), /GST|zero-rated/i);
  await evaluate(`document.querySelector('form.form button[type=submit]').click(); true`);
  await waitFor(`/^#\\/receipt\\/\\d+/.test(location.hash) && !!document.querySelector('.totals')`, 'receipt screen', 10000);

  const r = await evaluate(`db.getAll('receipts').then((a) => a[0])`);
  assert.deepEqual([r.number, r.gstOff, r.gstRateBp, r.gstCents, r.subtotalCents, r.totalCents], ['INV-0001', true, 0, 0, 2550, 2550]);
  assert.equal(r.lines[1].zeroRated, true, 'the line keeps the product\'s zero-rated flag');
  const screen = await evaluate(`document.querySelector('#view').innerText`);
  assert.doesNotMatch(screen, /GST|TIN|Subtotal|zero-rated/i, 'receipt screen: no GST, no TIN');
  assert.match(screen, /Total \(BZD\)\s*\$25\.50/);
  const pdf = await pdfOf('receipts', 'INV-0001');
  for (const t of ['GST', 'TIN', 'Subtotal', 'Tax invoice', 'TAX INVOICE', 'Zero-rated']) assert.ok(!pdf.includes(t), 'PDF has no ' + t);
  assert.ok(pdf.includes('(RECEIPT)') && pdf.includes('($25.50)'), 'plain RECEIPT title and the total');
  assert.doesNotMatch(await evaluate(`db.getAll('receipts').then((a) => receipt.summaryText(a[0]))`), /GST|TIN/);

  // Stats: no monthly GST summary while GST is off.
  await go('#/stats', `!!document.querySelector('.glance')`);
  assert.equal(await evaluate(`!!document.querySelector('.gst-card')`), false);
  // Daily summary: no GST rows on a GST-free day.
  await go('#/summary', `!!document.querySelector('.totals')`);
  assert.doesNotMatch(await evaluate(`document.querySelector('#view').innerText`), /GST/);
  // Customers and Products: TIN and zero-rated hidden, still stored.
  await go('#/customers/1', `!!document.querySelector('form.form')`);
  assert.ok(!(await labels()).includes('TIN'));
  await go('#/products/1', `!!document.querySelector('form.form')`);
  assert.ok(!(await labels()).includes('Zero-rated / exempt'));
  assert.ok((await labels()).includes('Price ($)'));
  await type('Price ($)', '6.00');
  await evaluate(`document.querySelector('.sticky-bar button[type=submit]').click(); true`);
  await waitFor(`location.hash === '#/products'`, 'product saved');
  assert.deepEqual(await evaluate(`db.get('products', 1).then((p) => [p.priceCents, p.zeroRated])`), [600, true], 'editing with GST off keeps the flag');
  assert.equal(await evaluate(`db.get('customers', 1).then((c) => c.tin)`), 'TIN-77');
  assert.deepEqual(await problems(), []);
});

test('Settings: the toggle shows and hides the rate and business TIN; an old GST receipt keeps its GST with GST off', async () => {
  await go('#/settings', `!!document.getElementById('gst-enabled')`);
  const visible = async () => (await labels()).filter((l) => /GST/.test(l));
  assert.deepEqual(await visible(), ['Charge GST (12.5%)'], 'off: just the toggle');
  assert.match(await evaluate(`document.getElementById('gst').innerText`), /Turn on if your business is GST-registered\./);
  await evaluate(`document.getElementById('gst-enabled').click(); true`);
  assert.deepEqual(await visible(), ['GST TIN', 'Charge GST (12.5%)', 'GST rate (%)'], 'on: rate and TIN appear');
  await type('GST rate (%)', '10');
  assert.ok((await visible()).includes('Charge GST (10%)'), 'the label follows the rate');
  await type('GST rate (%)', '12.5');
  await saveSettings();
  assert.equal(await evaluate(`db.getSetting('gstEnabled')`), true);

  // A GST receipt saved while on...
  const saved = await evaluate(`(async () => {
    const s = await db.getSettings();
    const r = await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: 'Test Customer A', tin: 'TIN-77' }, paymentMethod: 'card',
      lines: [{ description: 'Test Product A', qtyMilli: 1000, unitCents: 1000, zeroRated: false }] }, s));
    return [r.number, r.gstCents, r.totalCents, 'gstOff' in r];
  })()`);
  assert.deepEqual(saved, ['INV-0002', 125, 1125, false]);
  // ...then GST turned off: re-sharing it still shows its GST and both TINs.
  await setGstInSettings(false);
  const before = await evaluate(`db.getAll('receipts')`);
  const pdf = await pdfOf('receipts', 'INV-0002');
  for (const t of ['(GST TIN: 000123456)', '(TIN: TIN-77)', '(Subtotal)', '(GST summary)', '($1.25)', '($11.25)']) assert.ok(pdf.includes(t), 'old PDF keeps ' + t);
  await go('#/receipt/2', `!!document.querySelector('.totals')`);
  assert.match(await evaluate(`document.querySelector('#view').innerText`), /GST \(12\.5%\)\s*\$1\.25/);
  assert.match(await evaluate(`db.get('receipts', 2).then((r) => receipt.summaryText(r))`), /GST \(12\.5%\): \$1\.25/);
  // Turning it off and on never touches saved records.
  await setGstInSettings(true);
  await setGstInSettings(false);
  assert.deepEqual(await evaluate(`db.getAll('receipts')`), before, 'saved receipts unchanged by the toggle');
  assert.deepEqual(await problems(), []);
});

test('turning GST back on restores every field and the stored zero-rated flags; Stats shows the GST summary', async () => {
  await setGstInSettings(true);
  await go('#/new', `!!document.querySelector('.sticky-totals')`);
  assert.ok((await labels()).includes('TIN'));
  assert.equal(await evaluate(`document.querySelectorAll('.line-item input[type=checkbox]').length`), 1);
  await type('Description', 'Test Product B');
  assert.equal(await evaluate(`document.querySelector('.line-item input[type=checkbox]').checked`), true, 'the product\'s flag is back');
  assert.match(await evaluate(`document.querySelector('.sticky-totals').textContent`), /GST \(12\.5%\)/);
  await go('#/products/1', `!!document.querySelector('form.form')`);
  assert.equal(await evaluate(`[...document.querySelectorAll('.check')].find((l) => l.textContent.includes('Zero-rated')).querySelector('input').checked`), true);
  await go('#/customers/1', `!!document.querySelector('form.form')`);
  assert.equal(await evaluate(`[...document.querySelectorAll('.field label')].find((l) => l.textContent === 'TIN').control.value`), 'TIN-77');
  await go('#/stats', `!!document.querySelector('.gst-card')`);
  assert.deepEqual(await problems(), []);
});

test('backup: export keeps gstEnabled; import restores it; a file without it gets the one-time rule', async () => {
  await setGstInSettings(false);
  const file = await evaluate(`backup.collect().then((b) => JSON.stringify(b))`);
  const f = JSON.parse(file);
  assert.equal(f.schemaVersion, 4);
  assert.equal(f.settings.gstEnabled, false);
  assert.equal(f.receipts.find((r) => r.number === 'INV-0001').gstOff, true);
  await evaluate(`db.setSetting('gstEnabled', true).then(() => true)`);
  await evaluate(`backup.restore(backup.parse(${JSON.stringify(file)})).then(() => true)`);
  assert.equal(await evaluate(`db.getSetting('gstEnabled')`), false, 'imported: off again');
  assert.equal(await evaluate(`db.getAll('receipts').then((a) => a.length)`), 2);

  // No gstEnabled in the file (an older backup): on, because INV-0002 charged GST...
  delete f.settings.gstEnabled;
  await evaluate(`backup.restore(backup.parse(${JSON.stringify(JSON.stringify(f))})).then(() => true)`);
  assert.equal(await evaluate(`db.getSetting('gstEnabled')`), true);
  // ...and off when nothing in the file charged GST.
  f.receipts = f.receipts.filter((r) => r.number === 'INV-0001');
  await evaluate(`backup.restore(backup.parse(${JSON.stringify(JSON.stringify(f))})).then(() => true)`);
  assert.equal(await evaluate(`db.getSetting('gstEnabled')`), false);
  assert.deepEqual(await problems(), []);
});

test.after(async () => {
  if (page) await page.close();
});
