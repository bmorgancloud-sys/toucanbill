// Browser test for invoices, Step 1 (data, no UI): updating keeps every old record, and the invoice operations
// (shared INV- numbers, down payments, payments, undo, void, locking) work on the real database.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
//
// 1. Serves the live version (LIVE_REF, read from git), fills its database the way a client's phone is filled
//    and round-trips it through that version's own format 2 backup import.
// 2. Deploys this working tree on the same origin and taps "Update available, tap to reload": every stored row,
//    the schema and localStorage are unchanged, and every old receipt reads as a paid receipt.
// 3. The same format 2 file imports into the new version unchanged.
// 4. Invoice operations through db.js, including refusals that write nothing and use up no number.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const harness = require('./harness.js');

const ROOT = path.resolve(__dirname, '..', '..');
// "Fix: active nav label no longer cut off" (toucanbill-v36), live when invoices were started. Pinned so the
// test keeps meaning "update from what clients have installed" after this branch is merged.
const LIVE_REF = process.env.LIVE_REF || 'bc3c00a';
const NEW_CACHE = /const CACHE_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'))[1];

let page, evaluate, waitFor, liveDir, before, format2;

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

/** Everything stored for 'resibobz': raw rows of every store, schema, and our localStorage keys. */
const snapshot = () => evaluate(`(async () => {
  const idb = await new Promise((res, rej) => { const r = indexedDB.open('resibobz'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const stores = [...idb.objectStoreNames].sort();
  const out = { name: idb.name, version: idb.version, stores, indexes: {}, rows: {}, local: {} };
  for (const s of stores) {
    const st = idb.transaction(s).objectStore(s);
    out.indexes[s] = [...st.indexNames].sort();
    out.rows[s] = await new Promise((res) => { const r = st.getAll(); r.onsuccess = () => res(r.result); });
  }
  idb.close();
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); out.local[k] = localStorage.getItem(k); }
  return out;
})()`);

// Console errors/warnings and uncaught errors, collected on every page load before any app script runs.
const CAPTURE = `(() => {
  window.__problems = [];
  const keep = (kind) => (...a) => window.__problems.push(kind + ': ' + a.map((x) => (x && x.message) || String(x)).join(' '));
  const err = console.error.bind(console), warn = console.warn.bind(console);
  console.error = (...a) => { keep('error')(...a); err(...a); };
  console.warn = (...a) => { keep('warn')(...a); warn(...a); };
  addEventListener('error', (e) => keep('uncaught')(e.message));
  addEventListener('unhandledrejection', (e) => keep('rejection')(e.reason));
})()`;
const problems = () => evaluate('window.__problems || []');

async function go(hash, ready) {
  await evaluate(`location.hash = ${JSON.stringify(hash)}; true`);
  await waitFor(`location.hash === ${JSON.stringify(hash)} && (${ready})`, hash, 10000);
}

/** Every receipt in the database as [number, kind, amountPaid === total, balance, status], read through calc.js. */
const asRead = () => evaluate(`db.getAll('receipts').then((all) => all.map((r) =>
  [r.number, calc.kindOf(r), calc.amountPaid(r) === r.totalCents, calc.balance(r), calc.status(r)]))`);

test.before(async () => {
  liveDir = exportLive();
  page = await harness.open('#/history', { root: liveDir });
  ({ evaluate, waitFor } = page);
  await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
  await page.reloadAt('#/history');
  await waitFor('typeof db === "object" && !!document.querySelector("#view > div")', 'live app to restart');
});

test.after(async () => {
  if (page) await page.close();
  if (liveDir) fs.rmSync(liveDir, { recursive: true, force: true });
});

test('a phone on the live version updates: every old receipt, quote, customer and product is intact and reads as paid', async () => {
  await waitFor('!!navigator.serviceWorker.controller', 'live service worker in control', 15000);
  assert.equal(await evaluate('typeof calc'), 'undefined', 'starts on the version before invoices');
  assert.notEqual(await evaluate(`caches.keys().then((k) => k.join())`), NEW_CACHE, 'CACHE_VERSION was bumped');

  // A client's phone, filled through the live version's own code...
  await evaluate(`(async () => {
    await db.setSettings({
      business: { name: 'Test Store', address: '1 Test Street, Belmopan', phone: '+501 000-0000', email: 'test.store@example.com', gstTin: '000000000' },
      receiptFooter: 'Thanks!', pageSize: 'a4', autoSaveContacts: false,
    });
    await db.putMany({
      products: [{ name: 'Test Product A', unit: 'each', priceCents: 350, zeroRated: false }, { name: 'Test Product B', unit: 'bag', priceCents: 1200, zeroRated: true }],
      customers: [{ name: 'Test Customer A', phone: '+501 000-0001', email: '', tin: '', address: '' }, { name: 'Test Company Ltd', phone: '+501 000-0010', email: '', tin: '000000010', address: '2 Test Street' }],
    });
    const s = await db.getSettings();
    const line = (description, cents, qty = 1, zeroRated = false) => ({ description, qtyMilli: qty * 1000, unitCents: cents, zeroRated });
    await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: 'Test Customer A', phone: '+501 000-0001' }, paymentMethod: 'cash',
      lines: [line('Test Product A', 350, 3), line('Test Product B', 1200, 1, true)] }, s));
    const r2 = await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: {}, paymentMethod: 'card', lines: [line('Test Product A', 350)] }, s));
    await db.voidReceipt(r2.id, 'Wrong price');
    await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: 'Test Company Ltd', phone: '+501 000-0010', tin: '000000010' },
      paymentMethod: 'transfer', lines: [line('Test Product B', 1200, 5, true)] }, s));
    const q = (name, validUntil) => db.saveNewDocument('quote', quote.buildQuote({ customer: { name }, lines: [line('Test Product A', 350, 10)], validUntil, notes: '50% deposit' }, s));
    await q('Test Customer A', quote.defaultValidUntil());
    const q2 = await q('Test Company Ltd', quote.defaultValidUntil());
    const q3 = await q('Test Customer A', quote.defaultValidUntil());
    await q('Test Company Ltd', '2020-01-01');
    await db.cancelQuote(q2.id);
    await db.saveConvertedReceipt(receipt.buildReceipt({ customer: { name: 'Test Customer A' }, paymentMethod: 'cash', lines: [line('Test Product A', 350, 10)] }, s), q3.id);
    return true;
  })()`);
  // ...then exported and imported back through its format 2 backup, as a client restoring a backup would.
  format2 = await evaluate(`backup.collect().then((b) => JSON.stringify(b))`);
  assert.equal(JSON.parse(format2).schemaVersion, 2);
  await evaluate(`backup.restore(backup.parse(${JSON.stringify(format2)})).then(() => true)`);
  await evaluate(`localStorage.setItem('resibobz.stats.range', JSON.stringify({ preset: 'lastMonth' })); true`);
  before = await snapshot();
  assert.deepEqual([before.name, before.version], ['resibobz', 2]);
  assert.deepEqual([before.rows.receipts.length, before.rows.quotes.length, before.rows.products.length, before.rows.customers.length], [4, 4, 2, 2]);

  // Deploy this version on the same origin; the client taps the update prompt.
  page.server.root = ROOT;
  await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await waitFor(`(() => { const b = document.querySelector('.update-bar'); return !!b && !b.hidden; })()`, 'update prompt', 15000);
  await evaluate(`window.__old = true; document.querySelector('.update-bar').click(); true`);
  await waitFor(`!window.__old && typeof calc === 'object' && document.querySelectorAll('#view .list-row').length === 4`, 'reload into the new version', 15000);
  assert.equal(await evaluate('appUpdate.version()'), NEW_CACHE);
  assert.equal(await evaluate('db.DB_VERSION'), 2, 'no database upgrade was needed');

  // Nothing stored changed, and every old receipt reads as a paid receipt.
  const after = await snapshot();
  assert.deepEqual(harness.withoutAdded(after), before, 'IndexedDB rows, schema and localStorage are identical after the update');
  assert.equal(harness.gstSetting(after), true, 'the only new row: Charge GST on, as these receipts charged GST');
  const read = await asRead();
  assert.deepEqual(read.map((r) => r[0]), ['INV-0001', 'INV-0002', 'INV-0003', 'INV-0004']);
  for (const [number, kind, paidInFull, owed, status] of read) {
    assert.deepEqual([kind, paidInFull, owed], ['receipt', true, 0], number);
    assert.equal(status, number === 'INV-0002' ? 'void' : 'paid', number);
  }

  // Every screen still shows them.
  assert.equal(await evaluate(`document.querySelectorAll('#view .badge-void').length`), 1);
  await go('#/quotes', `document.querySelectorAll('#view .list-row').length === 4`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#view .list-row .badge')].map((b) => b.textContent).sort()`),
    ['Cancelled', 'Converted', 'Expired', 'Open']);
  await go('#/products', `document.querySelectorAll('#view .list-row').length === 2`);
  await go('#/customers', `document.querySelectorAll('#view .list-row').length === 2`);
  await go('#/stats', `!!document.querySelector('.glance')`);

  // The same format 2 file imports into the new version, unchanged.
  const summaryText = await evaluate(`(() => { const d = backup.parse(${JSON.stringify(format2)}); return d.schemaVersion + ' ' + backup.summary(d); })()`);
  assert.match(summaryText, /^2 4 receipts, 4 quotes, 2 products, 2 customers, exported /);
  await evaluate(`backup.restore(backup.parse(${JSON.stringify(format2)})).then(() => true)`);
  const reimported = await snapshot();
  assert.deepEqual(harness.withoutAdded(reimported), before, 're-imported in the new version: the same rows');
  assert.equal(harness.gstSetting(reimported), true, 'a format 2 file has no Charge GST: on, from its GST receipts');
  assert.deepEqual((await asRead()).map((r) => r[4]), ['paid', 'void', 'paid', 'paid']);
  assert.deepEqual(await problems(), []);
});

test('invoices in the database: shared INV- numbers, down payment P1, payments, undo, void and locking', async () => {
  const r = await evaluate(`(async () => {
    const out = {};
    const s = await db.getSettings();
    const today = filter.dayString(new Date());
    const due = calc.defaultDueDate(new Date());
    const items = (cents) => [{ description: 'Test Product F', qtyMilli: 1000, unitCents: cents, zeroRated: true }];
    const make = (extra) => receipt.buildInvoice({ customer: { name: 'Test Customer A', phone: '+501 000-0001' }, lines: items(30000), dueDate: due, notes: '', ...extra }, s);
    const refused = (p) => p.then(() => 'saved', (e) => e.message);

    // Receipts and invoices share one INV- series; the down payment is P1, saved in the same transaction.
    out.receipt = (await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: {}, paymentMethod: 'cash', lines: items(500) }, s))).number;
    const inv = await db.saveNewDocument('receipt', make({ downPayment: { amountCents: 10000, method: 'cash' } }));
    out.invoice = [inv.number, inv.type, inv.kind, inv.payments.map((p) => p.ref).join(), calc.status(inv), calc.balance(inv)];

    // Refused invoices write nothing and use up no number.
    out.refused = [
      await refused(db.saveNewDocument('receipt', make({ customer: { name: ' ', phone: '' } }))),
      await refused(db.saveNewDocument('receipt', make({ downPayment: { amountCents: 30001, method: 'cash' } }))),
      await refused(db.saveNewDocument('receipt', make({ dueDate: '2020-01-01' }))),
      await refused(db.saveNewDocument('quote', make({}))),
    ];
    const credit = await db.saveNewDocument('receipt', make({ lines: items(10000) }));
    out.credit = [credit.number, calc.status(credit), credit.payments.length];

    // Payments: never more than the balance; paying the rest makes it paid; one cent more is refused.
    out.over = await refused(db.recordPayment(inv.id, { amountCents: 20001, method: 'card', date: today }));
    const paid = await db.recordPayment(inv.id, { amountCents: 20000, method: 'transfer', date: today, note: 'Rest' });
    out.paid = [paid.payments.map((p) => p.ref).join(), calc.status(paid), calc.balance(paid)];
    out.oneMore = await refused(db.recordPayment(inv.id, { amountCents: 1, method: 'cash', date: today }));

    // A double tap pays once: the second sees the first's payment.
    const taps = await Promise.allSettled([1, 2].map(() => db.recordPayment(credit.id, { amountCents: 10000, method: 'cash', date: today })));
    out.taps = taps.map((t) => t.status).sort();
    const afterTaps = await db.get('receipts', credit.id);
    out.afterTaps = [afterTaps.payments.length, calc.balance(afterTaps)];

    // Undo the last payment: logged in the history; the next payment is P3, never P2 again.
    const undone = await db.undoLastPayment(inv.id);
    out.undone = [undone.payments.map((p) => p.ref).join(), undone.history.map((h) => h.action + ' ' + (h.payment && h.payment.ref)).join(), calc.status(undone)];
    out.p3 = (await db.recordPayment(inv.id, { amountCents: 500, method: 'card', date: today })).payments.at(-1).ref;
    out.gone = await refused(db.removePayment(inv.id, 'INV-0006-P2'));   // already removed: nothing written

    // Locked once paid: lines refused, due date / notes / phone fine. Unpaid: lines change and totals follow.
    out.locked = await refused(db.updateInvoice(inv.id, { lines: items(100) }));
    const edited = await db.updateInvoice(inv.id, { dueDate: '2099-12-31', notes: 'Pay at the shop', phone: '+501 000-0009' });
    out.edited = [edited.dueDate, edited.notes, edited.customer.phone, edited.history.at(-1).action];
    out.badDue = await refused(db.updateInvoice(inv.id, { dueDate: '2020-01-01' }));
    const fresh = await db.saveNewDocument('receipt', make({}));
    out.fresh = [fresh.number, (await db.updateInvoice(fresh.id, { lines: items(4500) })).totalCents];

    // Void: logged with what had been paid; no more payments or undo.
    const voided = await db.voidReceipt(inv.id, 'Wrong customer');
    out.voided = [calc.status(voided), voided.history.at(-1).action, voided.history.at(-1).paidCents];
    out.voidPay = await refused(db.recordPayment(inv.id, { amountCents: 100, method: 'cash', date: today }));
    out.voidUndo = await refused(db.undoLastPayment(inv.id));
    out.voidRemove = await refused(db.removePayment(inv.id, 'INV-0006-P1'));
    out.receiptPay = await refused(db.recordPayment(1, { amountCents: 100, method: 'cash', date: today }));

    // One unbroken number series, and the old receipts still read as paid.
    const all = await db.getAll('receipts');
    out.numbers = all.map((x) => x.number);
    out.counter = await db.getSetting('counter_receipt');
    out.old = all.filter((x) => !x.kind).map((x) => calc.status(x));
    // Sales: invoices count in full on their date; the void one doesn't.
    const day = summary.daily(all, today);
    out.salesToday = [day.count, day.totalCents];
    return out;
  })()`);

  assert.equal(r.receipt, 'INV-0005');
  assert.deepEqual(r.invoice, ['INV-0006', 'receipt', 'invoice', 'INV-0006-P1', 'partial', 20000]);
  assert.match(r.refused[0], /^Not saved: Enter the customer's name/);
  assert.match(r.refused[1], /^Not saved: The payments add up to more than the invoice total/);
  assert.match(r.refused[2], /^Not saved: The due date can't be before the invoice date/);
  assert.match(r.refused[3], /^Not saved: an invoice is saved with the receipts/);
  assert.deepEqual(r.credit, ['INV-0007', 'unpaid', 0], 'no number was used up by the refused saves');
  assert.equal(r.over, "Not saved: That's more than the balance of $200.00.");
  assert.deepEqual(r.paid, ['INV-0006-P1,INV-0006-P2', 'paid', 0]);
  assert.equal(r.oneMore, 'Not saved: This invoice is already paid.');
  assert.deepEqual(r.taps, ['fulfilled', 'rejected']);
  assert.deepEqual(r.afterTaps, [1, 0]);
  assert.deepEqual(r.undone, ['INV-0006-P1', 'payment-removed INV-0006-P2', 'partial']);
  assert.equal(r.p3, 'INV-0006-P3');
  assert.match(r.gone, /not on this invoice/);
  assert.match(r.locked, /locked\. Void it and issue a new one/);
  assert.deepEqual(r.edited, ['2099-12-31', 'Pay at the shop', '+501 000-0009', 'edited']);
  assert.match(r.badDue, /due date can't be before the invoice date/);
  assert.deepEqual(r.fresh, ['INV-0008', 4500]);
  assert.deepEqual(r.voided, ['void', 'voided', 10500]);
  assert.match(r.voidPay, /void/);
  assert.match(r.voidUndo, /void/);
  assert.match(r.voidRemove, /void/);
  assert.match(r.receiptPay, /Invoice not found/);
  assert.deepEqual(r.numbers, ['INV-0001', 'INV-0002', 'INV-0003', 'INV-0004', 'INV-0005', 'INV-0006', 'INV-0007', 'INV-0008']);
  assert.equal(r.counter, 8);
  assert.deepEqual(r.old, ['paid', 'void', 'paid', 'paid', 'paid']);
  // Today: INV-0005 (5.00), INV-0007 (100.00) and INV-0008 (45.00); INV-0006 is void. (INV-0001..4 were made today too.)
  assert.equal(r.salesToday[0], 6, 'INV-0001, 0003, 0004 (0002 is void), 0005, 0007, 0008');
  assert.deepEqual(await problems(), []);
});
