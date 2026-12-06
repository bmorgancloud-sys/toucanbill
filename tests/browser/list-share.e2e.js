// Browser test for History > Invoices filters and "Print / Share PDF" on both History lists:
// the Receipts search + date chips on Invoices (dates by the invoice date, back-dated ones on their sale date), the
// six status chips, the totals line, and the PDF / WhatsApp text of exactly what is listed. Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

let page, evaluate, waitFor;
const js = (v) => JSON.stringify(v);

const CAPTURE = `(() => {
  window.__problems = [];
  const keep = (kind) => (...a) => window.__problems.push(kind + ': ' + a.map((x) => (x && x.message) || String(x)).join(' '));
  const err = console.error.bind(console), warn = console.warn.bind(console);
  console.error = (...a) => { keep('error')(...a); err(...a); };
  console.warn = (...a) => { keep('warn')(...a); warn(...a); };
  addEventListener('error', (e) => keep('uncaught')(e.message));
  addEventListener('unhandledrejection', (e) => keep('rejection')(e.reason));
  // Keep every list PDF the app makes: its spec and its raw text (jsPDF output is uncompressed).
  window.__lists = [];
  const listBlob = pdf.listBlob;
  pdf.listBlob = async (spec) => { const b = await listBlob(spec); window.__lists.push({ spec, text: await b.text() }); return b; };
})()`;

const numbers = () => evaluate(`[...document.querySelectorAll('#view .list-row .list-title-text')].map((e) => e.textContent)`);
const summary = () => evaluate(`document.querySelector('.list-summary').textContent`);
const tap = (id) => evaluate(`document.getElementById(${js(id)}).click(); true`);
async function expectRows(expected, what) {
  await waitFor(`JSON.stringify([...document.querySelectorAll('#view .list-row .list-title-text')].map((e) => e.textContent)) === ${js(JSON.stringify(expected))}`,
    what + ': ' + expected.join(', '));
}
async function searchFor(q) {
  await evaluate(`(() => { const s = document.querySelector('input[type=search]'); s.value = ${js(q)}; s.dispatchEvent(new Event('search')); return true; })()`);
}
async function setCustom(from, to) {
  await tap('date-custom');
  await evaluate(`(() => {
    const [f, t] = document.querySelectorAll('.date-range input[type=date]');
    f.value = ${js(from)}; f.dispatchEvent(new Event('change'));
    t.value = ${js(to)}; t.dispatchEvent(new Event('change'));
    return true;
  })()`);
}
/** Tap Print / Share PDF; wait for the panel; return the newest list PDF { spec, text } and the WhatsApp text. */
async function printList() {
  const before = await evaluate('window.__lists.length');
  await evaluate(`document.querySelector('.list-share-btn').click(); true`);
  await waitFor(`window.__lists.length > ${before} && !!document.querySelector('.list-share button:not([disabled])')`, 'list PDF', 15000);
  return evaluate(`(() => {
    const last = window.__lists.at(-1);
    const wa = document.querySelector('.list-share a.btn-whatsapp');
    return { spec: last.spec, text: last.text, wa: decodeURIComponent(wa.href.split('?text=')[1]),
      shareBtn: !!document.querySelector('.list-share-btn').hidden };
  })()`);
}

let ids;
test.before(async () => {
  page = await harness.open('#/products');
  ({ evaluate, waitFor } = page);
  await evaluate(CAPTURE);
  ids = await evaluate(`(async () => {
    await db.setSettings({ business: { name: 'Test Store', address: '', phone: '', email: '', gstTin: '' } });
    const s = await db.getSettings();
    const line = (cents) => [{ description: 'Test Product A', qtyMilli: 1000, unitCents: cents, zeroRated: true }];
    const today = new Date();
    const dayAgo = (n) => { const d = new Date(today); d.setDate(d.getDate() - n); return filter.dayString(d); };
    const inv = (name, phone, cents, extra = {}) => receipt.buildInvoice({ customer: { name, phone }, lines: line(cents),
      dueDate: calc.defaultDueDate(today), notes: '', ...extra }, s);
    const save = (r) => db.saveNewDocument('receipt', r);
    // Entered today but back-dated 20 days, due 14 days after the sale: overdue, $50 of $200 paid.
    const backdated = await save(inv('Test Customer B', '', 20000, { saleDay: dayAgo(20), dueDate: dayAgo(6), downPayment: { amountCents: 5000, method: 'cash' } }));
    const unpaid = await save(inv('Test Customer A', '+501 000-0001', 30000));
    const paid = await save(inv('Test Customer C', '', 12000, { downPayment: { amountCents: 12000, method: 'card' } }));
    const partial = await save(inv('Test Customer D', '', 8000, { downPayment: { amountCents: 3000, method: 'cash' } }));
    const voided = await save(inv('Test Customer E', '', 50000));
    await db.voidReceipt(voided.id, 'Test');
    // Receipts: one today, one back-dated 3 days, one voided today.
    await save(receipt.buildReceipt({ customer: { name: 'Test Customer F', phone: '' }, paymentMethod: 'cash', lines: line(4550) }, s));
    await save(receipt.buildReceipt({ customer: { name: '', phone: '' }, paymentMethod: 'transfer', lines: line(1000), saleDay: dayAgo(3) }, s));
    const v = await save(receipt.buildReceipt({ customer: { name: 'Test Customer G', phone: '' }, paymentMethod: 'card', lines: line(700) }, s));
    await db.voidReceipt(v.id, 'Test');
    return { backdated: backdated.number, backdatedDay: dayAgo(20), unpaid: unpaid.number, paid: paid.number, partial: partial.number,
      voided: voided.number, threeDaysAgo: dayAgo(3) };
  })()`);
});

test.after(() => page && page.close());

test('Invoices: search, date chips by invoice date, six status chips, totals line', async () => {
  const { backdated: B, unpaid: A, paid: C, partial: D, voided: E } = ids;
  await evaluate(`location.hash = '#/invoices'; true`);
  await expectRows([E, D, C, A, B], 'all invoices, newest sale date first');
  assert.equal(await summary(), '5 invoices · Invoiced $700.00 · Paid $200.00 · Balance $500.00 ($150.00 overdue) · 1 void, not counted');

  // The Receipts date chips, same ids and labels.
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.chips')[0].querySelectorAll('label')].map((l) => l.textContent)`),
    ['Today', 'Week', 'Month', 'All', 'Custom']);
  assert.equal(await evaluate(`document.getElementById('date-all').checked`), true);

  // Today: the back-dated invoice was entered today but is dated 20 days ago, so it is not listed.
  await tap('date-today');
  await expectRows([E, D, C, A], 'today');
  // Custom on the back-dated invoice's sale date: only it.
  await setCustom(ids.backdatedDay, ids.backdatedDay);
  await expectRows([B], 'custom range on the sale date');
  assert.equal(await summary(), '1 invoice · Invoiced $200.00 · Paid $50.00 · Balance $150.00 ($150.00 overdue)');
  await tap('date-all');
  await expectRows([E, D, C, A, B], 'all again');
  assert.equal(await evaluate(`document.querySelector('.date-range').hidden`), true);

  // Status chips: each invoice under exactly one.
  for (const [id, expected] of [['unpaid', [A]], ['partial', [D]], ['paid', [C]], ['overdue', [B]], ['void', [E]], ['all', [E, D, C, A, B]]]) {
    await tap('istatus-' + id);
    await expectRows(expected, id);
  }

  // Search: phone, amount, number digits, name; combined with a status chip.
  for (const [q, expected] of [['000-0001', [A]], ['200', [B]], [B.toLowerCase(), [B]], ['customer d', [D]], ['', [E, D, C, A, B]]]) {
    await searchFor(q);
    await expectRows(expected, 'search ' + js(q));
  }
  await searchFor('Test Customer');
  await tap('istatus-overdue');
  await expectRows([B], 'search + overdue');
  await searchFor('');
  await tap('istatus-all');
  await expectRows([E, D, C, A, B], 'reset');
  assert.deepEqual(await evaluate('window.__problems'), []);
});

test('Invoices: Print / Share PDF outputs the filtered list, its filters and totals; a filter change closes it', async () => {
  const { backdated: B, unpaid: A, paid: C, partial: D, voided: E } = ids;
  await evaluate(`location.hash = '#/invoices'; true`);
  await expectRows([E, D, C, A, B], 'all invoices');
  await tap('date-today');
  await expectRows([E, D, C, A], 'today');

  const out = await printList();
  assert.equal(out.shareBtn, true, 'the button gives way to the share panel');
  assert.deepEqual(out.spec.records.map((r) => r.number), [E, D, C, A]);
  assert.equal(out.spec.kind, 'invoices');
  assert.deepEqual(out.spec.filters.map((f) => f[0]), ['Dates', 'Status']);
  assert.match(out.spec.filters[0][1], /^Today, /);
  assert.deepEqual(out.spec.totals, [['Invoices', '4'], ['Total invoiced', '$500.00'], ['Total paid', '$150.00'],
    ['Balance outstanding', '$350.00'], ['Void (not counted)', '1']]);
  for (const s of ['INVOICES', 'FILTERS', 'TOTALS', 'Balance outstanding', '$350.00', A, C, D, E, 'Part paid', 'Void', 'Test Customer A',
    '1 void invoice listed, not counted in the totals.']) {
    assert.ok(out.text.includes(s), 'PDF has ' + js(s));
  }
  assert.ok(!out.text.includes(B), 'the back-dated invoice is not in a Today PDF');
  assert.match(out.wa, /^Test Store · Invoices\nDates: Today, .+\nStatus: All\n\nInvoices: 4\nTotal invoiced: \$500\.00\nTotal paid: \$150\.00\nBalance outstanding: \$350\.00\nVoid \(not counted\): 1$/);

  // Changing a filter closes the panel, so an out-of-date PDF can't be shared.
  await tap('istatus-partial');
  await expectRows([D], 'partly paid');
  assert.equal(await evaluate(`document.querySelector('.list-share').hidden && !document.querySelector('.list-share-btn').hidden`), true);
  const out2 = await printList();
  assert.deepEqual(out2.spec.records.map((r) => r.number), [D]);
  assert.deepEqual(out2.spec.filters[1], ['Status', 'Part paid']);

  // Nothing listed: no button.
  await searchFor('nobody at all');
  await waitFor(`!document.querySelector('#view .list-row')`, 'empty list');
  assert.equal(await evaluate(`document.querySelector('.list-share-row').hidden`), true);
  await searchFor('');
  await tap('istatus-all');
  await tap('date-all');
  assert.deepEqual(await evaluate('window.__problems'), []);
});

test('Receipts: same filters as before, plus Print / Share PDF of the filtered list', async () => {
  await evaluate(`location.hash = '#/history'; true`);
  await waitFor(`document.querySelectorAll('#view .list-row').length === 3`, 'three receipts');
  assert.equal(await summary(), '3 receipts · Total $55.50 (1 void, not counted)');
  await tap('date-today');
  await waitFor(`document.querySelectorAll('#view .list-row').length === 2`, 'today: not the back-dated receipt');
  await tap('status-active');
  await waitFor(`document.querySelectorAll('#view .list-row').length === 1`, 'active today');

  const out = await printList();
  assert.equal(out.spec.kind, 'receipts');
  assert.equal(out.spec.records.length, 1);
  assert.deepEqual(out.spec.filters.map((f) => f[0]), ['Dates', 'Status']);
  assert.deepEqual(out.spec.filters[1], ['Status', 'Active']);
  assert.deepEqual(out.spec.totals, [['Receipts', '1'], ['Total', '$45.50']]);
  for (const s of ['RECEIPTS', 'FILTERS', 'TOTALS', '$45.50', 'Test Customer F', 'Cash']) assert.ok(out.text.includes(s), 'PDF has ' + js(s));
  assert.match(out.wa, /^Test Store · Receipts\nDates: Today, .+\nStatus: Active\n\nReceipts: 1\nTotal: \$45\.50$/);

  // All dates, all statuses, a search: the void receipt is listed but not counted.
  await tap('status-all');
  await tap('date-all');
  await searchFor('Test Customer');
  await waitFor(`document.querySelectorAll('#view .list-row').length === 2 && document.querySelector('.list-share').hidden`, 'search');
  const out2 = await printList();
  assert.deepEqual(out2.spec.filters, [['Dates', 'All dates'], ['Status', 'All'], ['Search', '"Test Customer"']]);
  assert.deepEqual(out2.spec.totals, [['Receipts', '2'], ['Total', '$45.50'], ['Void (not counted)', '1']]);
  assert.ok(out2.text.includes('VOID') && out2.text.includes('1 void receipt listed, not counted in the totals.'));
  await searchFor('');
  assert.deepEqual(await evaluate('window.__problems'), []);
});
