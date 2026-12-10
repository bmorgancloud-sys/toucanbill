// Browser test for invoices, Step 4: Stats > Owed to you and Payments due (most overdue first, WhatsApp reminders,
// "Add phone", opening a customer's invoices), the Daily summary (sales, on credit, payments received, the drawer by
// method) and its PDF, and the monthly GST summary counting invoices on their own date. Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

let page, evaluate, waitFor, ids;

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
  await evaluate(`location.hash = '#/settings'; true`);   // from elsewhere, so the target always renders fresh
  await waitFor(`location.hash === '#/settings'`, 'settings');
  await evaluate(`location.hash = ${JSON.stringify(hash)}; true`);
  await waitFor(`location.hash === ${JSON.stringify(hash)} && (${ready})`, hash, 10000);
}
const text = (selector) => evaluate(`(document.querySelector(${JSON.stringify(selector)}) || {}).innerText || ''`);

test.before(async () => {
  page = await harness.open('#/new');
  ({ evaluate, waitFor } = page);
  await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
  await evaluate(`(async () => {
    await db.setSettings({ business: { name: 'Test Store', address: '1 Test Street', phone: '+501 000-0000', email: '', gstTin: '000000000' },
      paymentInstructions: 'Bank: Test Bank, account 000-111' });
    await db.put('customers', { name: 'Test Customer K', phone: '+501 000-0012', email: '', tin: '', address: '' });
    // Five receipts today, cash, $10.00 + 12.5% GST each: $56.25 in all.
    const s = await db.getSettings();
    for (let i = 0; i < 5; i++) {
      await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: '', phone: '' }, paymentMethod: 'cash',
        lines: [{ description: 'Test Product A', qtyMilli: 1000, unitCents: 1000, zeroRated: false }] }, s));
    }
    return true;
  })()`);
  await page.reloadAt('#/new');
  await waitFor('typeof db === "object" && !!document.querySelector("#view > div")', 'app to restart');
});

test.after(async () => {
  if (page) await page.close();
});

test('Stats with no invoices: no Owed to you, no Payments due, and no quote follow-up card', async () => {
  await go('#/stats', `!!document.querySelector('.glance')`);
  assert.equal(await evaluate(`!!document.querySelector('.owed-tile, .payments-due, .follow-up')`), false);
});

test('Owed to you and Payments due: most overdue first, reminders with how to pay, Add phone, a customer\'s invoices', async () => {
  ids = await evaluate(`(async () => {
    const s = await db.getSettings();
    const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(10, 0, 0, 0); return d; };
    const plus = (d, n) => filter.dayString(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
    const items = (cents) => [{ description: 'Test Product F', qtyMilli: 1000, unitCents: cents, zeroRated: true }];
    const make = async (name, phone, date, dueIn, cents, down) => db.saveNewDocument('receipt', receipt.buildInvoice({
      customer: { name, phone }, lines: items(cents), dueDate: plus(date, dueIn), notes: '',
      downPayment: down ? { amountCents: down, method: 'cash' } : null }, s, date));
    const out = {};
    out.aOld = (await make('Test Customer A', '+501 000-0001', ago(30), 10, 10000, 0)).id;        // 20 days overdue, $100 owed
    out.aNew = (await make('test customer a', '', ago(3), 14, 5000, 1000)).id;                      // same customer by name, $40 owed
    out.co = (await make('Test Company Ltd', '+501 000-0010', ago(12), 10, 20000, 5000)).id;        // 2 days overdue, $150 owed
    out.k = (await make('Test Customer K', '', ago(1), 14, 3000, 0)).id;                            // phone from the saved customer
    out.m = (await make('Test Customer M', '', new Date(), 14, 2500, 0)).id;                        // no phone anywhere
    const paid = await make('Test Customer B', '+501 000-0002', ago(5), 14, 4000, 4000);           // paid: not owed
    const v = await make('Test Customer C', '+501 000-0003', ago(4), 14, 9000, 0);                 // void: not owed
    await db.voidReceipt(v.id, 'Wrong customer');
    out.paid = paid.id;
    return out;
  })()`);
  await go('#/stats', `!!document.querySelector('.payments-due')`);

  // Owed to you: $100 + $40 + $150 + $30 + $25 = $345, of which $250 overdue.
  assert.equal(await text('.owed-tile .glance-total'), '$345.00');
  assert.equal(await text('.owed-tile .glance-change'), '$250.00 overdue');
  assert.equal(await text('.owed-tile .glance-sub'), '5 open invoices · 4 customers');

  const rows = await evaluate(`[...document.querySelectorAll('.payments-due .rank-list li')].map((li) => ({
    name: li.querySelector('.rank-name').textContent, sub: li.querySelector('.rank-sub').textContent,
    value: li.querySelector('.rank-value').textContent,
    wa: li.querySelector('a.wa-btn') ? li.querySelector('a.wa-btn').href : '',
    add: li.querySelector('button.add-phone') ? { text: li.querySelector('button.add-phone').textContent, disabled: li.querySelector('button.add-phone').disabled } : null }))`);
  assert.deepEqual(rows.map((r) => [r.name, r.value]),
    [['test customer a', '$140.00'], ['Test Company Ltd', '$150.00'], ['Test Customer K', '$30.00'], ['Test Customer M', '$25.00']],
    'most overdue first (20 days, 2 days), then the most owed');
  assert.equal(rows[0].sub, '2 open invoices · 20 days overdue');
  assert.equal(rows[1].sub, '1 open invoice · 2 days overdue');
  assert.match(rows[2].sub, /^1 open invoice · due \d\d \w{3} \d{4}$/);
  // The reminder: each invoice, the total and how to pay.
  assert.ok(rows[0].wa.startsWith('https://wa.me/5010000001?text='), rows[0].wa);
  const msg = decodeURIComponent(rows[0].wa.split('?text=')[1]);
  assert.match(msg, /^Hi test, a friendly reminder from Test Store about your open invoices:\n\nINV-\d{4}, due \d\d \w{3} \d{4} \(20 days overdue\): \$100\.00\nINV-\d{4}, due \d\d \w{3} \d{4}: \$40\.00\n\nTotal owed: BZD \$140\.00\n\nHow to pay:\nBank: Test Bank, account 000-111\n\nThank you!$/);
  assert.ok(rows[2].wa.startsWith('https://wa.me/5010000012?text='), 'K: the saved customer\'s phone');
  assert.deepEqual(rows[3].add, { text: 'Add phone', disabled: true }, 'M: no phone, a disabled "Add phone"');
  assert.equal(rows[3].wa, '');

  // The name opens that customer's invoices.
  await evaluate(`[...document.querySelectorAll('.payments-due .rank-name')][0].click(); true`);
  await waitFor(`location.hash === '#/invoices' && document.querySelectorAll('#view .list-row').length === 2`, "the customer's invoices");
  assert.equal(await evaluate(`document.querySelector('input[type=search]').value`), 'test customer a');
  assert.equal(await evaluate(`document.getElementById('istatus-all').checked`), true);
  assert.deepEqual(await problems(), []);
});

test('Daily summary: sales - on credit + payments received = money in, by method; lists and PDF', async () => {
  // Today: the 5 receipts ($56.25 cash) and M's invoice ($25 on credit) are there already. Add a $300 invoice with $100
  // down (cash) and $50 more today (card), $60 today (transfer) on A's 30-day-old invoice, and a void invoice paid $40.
  const today = await evaluate(`(async () => {
    const s = await db.getSettings();
    const day = filter.dayString(new Date());
    const items = (cents) => [{ description: 'Test Product F', qtyMilli: 1000, unitCents: cents, zeroRated: true }];
    const inv = await db.saveNewDocument('receipt', receipt.buildInvoice({ customer: { name: 'Test Customer D', phone: '+501 000-0004' },
      lines: items(30000), dueDate: calc.defaultDueDate(new Date()), notes: '', downPayment: { amountCents: 10000, method: 'cash' } }, s));
    await db.recordPayment(inv.id, { amountCents: 5000, method: 'card', date: day });
    await db.recordPayment(${ids.aOld}, { amountCents: 6000, method: 'transfer', date: day });
    const v = await db.saveNewDocument('receipt', receipt.buildInvoice({ customer: { name: 'Test Customer E', phone: '' },
      lines: items(4000), dueDate: calc.defaultDueDate(new Date()), notes: '', downPayment: { amountCents: 4000, method: 'cash' } }, s));
    await db.voidReceipt(v.id, 'Entered twice');
    return day;
  })()`);
  await go('#/summary/' + today, `!!document.querySelector('.pay-table')`);
  const t = await text('.summary-body');
  // Sales: 5 receipts ($56.25) + 2 invoices issued today ($25 + $300) = $381.25 (the void one is left out).
  assert.match(t, /Receipts\s+5\s+Invoices\s+2\s/);
  assert.match(t, /Total \(BZD\)\s+\$381\.25/);
  // Money in: $381.25 - $175.00 on credit ($25 + $300 - $150) + $60.00 received = $266.25.
  assert.match(await text('.money-table'), /Sales\s+\$381\.25\s+On credit \(not in the drawer\)\s+−\$175\.00\s+Payments received on earlier invoices\s+\+\$60\.00\s+Money in\s+\$266\.25/);
  const pay = await evaluate(`[...document.querySelectorAll('.pay-table tbody tr')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
  assert.deepEqual(pay, ['Cash 5 receipts + 1 payment $156.25', 'Card 1 payment $50.00', 'Transfer 1 payment $60.00']);
  assert.match((await text('.pay-table tfoot')).replace(/\s+/g, ' '), /Total 8 \$266\.25/);
  // The day's receipts and invoices, then the payment received on an earlier invoice.
  const lists = await evaluate(`[...document.querySelectorAll('.summary-body .card')].filter((c) => c.querySelector('.list')).map((c) => ({
    title: c.querySelector('h2').textContent, rows: [...c.querySelectorAll('.list-row')].map((a) => a.innerText.replace(/\\s+/g, ' ').trim()) }))`);
  assert.equal(lists[0].title, 'Receipts and invoices');
  assert.equal(lists[0].rows.length, 7);
  assert.equal(lists[0].rows.filter((r) => /Invoice · on credit/.test(r)).length, 1, "M's invoice");
  assert.equal(lists[0].rows.filter((r) => /Invoice · \$150\.00 paid/.test(r)).length, 1, "D's invoice: $100 down + $50");
  assert.equal(lists[1].title, 'Payments received on earlier invoices');
  assert.deepEqual(lists[1].rows.map((r) => r.replace(/INV-\d{4}-P1/, 'REF')), ['REF Test Customer A $60.00 Bank transfer']);

  // The PDF and the WhatsApp text carry the same figures.
  const pdfText = await evaluate(`(async () => { const s = summary.daily(await db.getAll('receipts'), ${JSON.stringify(today)});
    return (await (await pdf.summaryBlob(s)).text()) + '\\n' + summary.summaryText(s, 'Test Store'); })()`);
  for (const s of ['DAILY SUMMARY', '(MONEY IN)', '(On credit \\(not in the drawer\\))', '(-$175.00)', '(Payments received on earlier invoices)',
    '(+$60.00)', '(Money in \\(BZD\\))', '($266.25)', '(RECEIPTS AND INVOICES)', 'Money in: BZD $266.25', 'Cash: 6 · $156.25']) {
    assert.ok(pdfText.includes(s), 'has ' + s);
  }
  assert.deepEqual(await problems(), []);
});

test('Stats GST summary: invoices count on their invoice date; each month = receipts + non-void invoices', async () => {
  const r = await evaluate(`(async () => {
    const all = await db.getAll('receipts');
    return stats.gstMonths(all).map((key) => {
      const expected = all.filter((x) => summary.counts(x) && filter.dayString(new Date(x.date)).startsWith(key)).reduce((n, x) => n + x.gstCents, 0);
      const s = stats.gstSummary(all, key);
      return [key, s.gstCents, expected, s.count];
    });
  })()`);
  assert.ok(r.length >= 1);
  for (const [key, got, expected] of r) assert.equal(got, expected, key);
  // An invoice paid later still counts once, in full, in the month it was issued: A's 30-day-old invoice ($100, zero-rated).
  const aMonth = await evaluate(`db.get('receipts', ${ids.aOld}).then((x) => filter.dayString(new Date(x.date)).slice(0, 7))`);
  const totals = await evaluate(`(async () => stats.gstSummary(await db.getAll('receipts'), ${JSON.stringify(aMonth)}).rows.map((x) => x.number))()`);
  assert.ok(totals.includes(await evaluate(`db.get('receipts', ${ids.aOld}).then((x) => x.number)`)), 'in its own month');
  assert.deepEqual(await problems(), []);
});
