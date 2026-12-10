// Browser test for customer statements (#/statement/<id>) on the demo data: Test Company Ltd has a paid invoice with a
// down payment and an overdue part-paid invoice (down payment + an E-Kyash part payment 3 days ago), so one period
// shows an opening balance, a down payment, a part payment and an overdue invoice. Also: the empty state, the receipts
// toggle, a customer with no phone, and the closing balance matching "Owes $X". Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

let page, evaluate, waitFor;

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
const text = (selector) => evaluate(`(document.querySelector(${JSON.stringify(selector)}) || {}).innerText || ''`);
const money = (cents) => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function go(hash, ready) {
  await evaluate(`location.hash = '#/settings'; true`);
  await waitFor(`location.hash === '#/settings'`, 'settings');
  await evaluate(`location.hash = ${JSON.stringify(hash)}; true`);
  await waitFor(`location.hash === ${JSON.stringify(hash)} && (${ready})`, hash, 10000);
}

/** Days before today as a local "YYYY-MM-DD". */
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

async function customRange(from, to) {
  await evaluate(`document.querySelector('label[for="statement-range-custom"]').click(); true`);
  await waitFor(`!document.querySelector('.date-range').hidden`, 'From / To');
  await evaluate(`(() => {
    const [f, t] = document.querySelectorAll('.date-range input');
    f.value = ${JSON.stringify(from)}; f.dispatchEvent(new Event('change'));
    t.value = ${JSON.stringify(to)}; t.dispatchEvent(new Event('change'));
    return true; })()`);
}

let company;   // Test Company Ltd: { id, invoices }

test.before(async () => {
  page = await harness.open('#/new');
  ({ evaluate, waitFor } = page);
  await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
  await evaluate(`db.replaceAll(demo.build()).then(() => db.setSettings({ setupDone: true })).then(() => true)`);
  await page.reloadAt('#/customers');
  await waitFor('typeof db === "object" && !!document.querySelector(".list-row")', 'customers');
  company = await evaluate(`(async () => {
    const c = (await db.getAll('customers')).find((x) => x.name === 'Test Company Ltd');
    const invoices = (await db.getAll('receipts')).filter((r) => r.kind === 'invoice' && r.customer.name === 'Test Company Ltd' && !r.voided)
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    return { id: c.id, invoices };
  })()`);
});

test.after(async () => {
  if (page) await page.close();
});

test('the customer page has a Statement button; This month is the default', async () => {
  await go('#/customers/' + company.id, `!!document.querySelector('a[href^="#/statement/"]')`);
  assert.equal(await text('a[href^="#/statement/"]'), 'Statement');
  await evaluate(`document.querySelector('a[href^="#/statement/"]').click(); true`);
  await waitFor(`location.hash === '#/statement/${company.id}' && !!document.querySelector('.statement-head')`, 'statement');
  assert.equal(await evaluate(`document.getElementById('view-title').textContent`), 'Statement');
  assert.equal(await evaluate(`document.querySelector('input[name="statement-range"]:checked').value`), 'this-month');
  assert.match(await text('.statement-head'), /Statement\s+Test Company Ltd\s+\+501 000-00\d\d\s+Period: 01 \w{3} \d{4} to \d\d \w{3} \d{4}\s+Generated /);
  assert.match(await text('.statement-balances'), /All amounts in BZ\$\./);
  assert.equal(await evaluate(`document.querySelector('.bottom-nav a.active').dataset.route`), 'customers');
  assert.deepEqual(await problems(), []);
});

test('opening balance, down payment, part payment and overdue invoice in one period, with a running balance', async () => {
  const [paid, open] = company.invoices;   // 26 and 24 days ago
  assert.equal(paid.payments.length, 2, 'paid: down payment + the rest');
  assert.equal(open.payments.length, 2, 'open: down payment + E-Kyash part payment');
  // From 25 days ago: the paid invoice (26 days ago) and its down payment are in the opening balance.
  await customRange(daysAgo(25), daysAgo(0));
  await waitFor(`/Opening balance/.test(document.querySelector('.statement-balances') ? document.querySelector('.statement-balances').innerText : '')`, 'balances');
  const opening = paid.totalCents - paid.payments[0].amountCents;
  const paidIn = open.payments.reduce((n, p) => n + p.amountCents, 0) + paid.payments[1].amountCents;
  const closing = opening + open.totalCents - paidIn;
  const balances = await text('.statement-balances');
  assert.match(balances, new RegExp('Opening balance \\(\\d\\d \\w{3} \\d{4}\\)\\s+' + money(opening).replace(/[$.]/g, '\\$&')));
  assert.match(balances, new RegExp('Closing balance \\(\\d\\d \\w{3} \\d{4}\\)\\s+' + money(closing).replace(/[$.]/g, '\\$&')));
  const owed = open.totalCents - open.payments.reduce((n, p) => n + p.amountCents, 0);
  assert.equal(closing, owed, 'the paid invoice nets to zero');
  assert.match(balances, new RegExp('Overdue on \\d\\d \\w{3} \\d{4}\\s+' + money(owed).replace(/[$.]/g, '\\$&')), 'due 10 days ago');
  assert.match(await text('.aging'), new RegExp('1–30 days\\s+' + money(owed).replace(/[$.]/g, '\\$&')));
  const rows = await evaluate(`[...document.querySelectorAll('.statement-line')].map((a) => a.innerText.replace(/\\s+/g, ' ').trim())`);
  assert.equal(rows.length, 4);
  assert.match(rows[0], new RegExp('^Invoice ' + open.number + ' \\(due '));
  assert.match(rows[1], new RegExp('^Down payment ' + open.number + '-P1 \\(Cash\\)'));
  assert.match(rows[2], new RegExp('^Payment ' + paid.number + '-P2 \\(Bank transfer\\)'));
  assert.match(rows[3], new RegExp('^Payment ' + open.number + '-P2 \\(E-Kyash\\)'));
  assert.match(rows[3], new RegExp('Bal ' + money(closing).replace(/[$.]/g, '\\$&') + '$'), 'the running balance ends at the closing balance');
  // Each line opens its invoice.
  assert.equal(await evaluate(`document.querySelector('.statement-line').getAttribute('href')`), '#/invoice/' + open.id);
  assert.deepEqual(await problems(), []);
});

test('the receipts toggle adds each receipt as a charge and a payment: closing balance unchanged', async () => {
  const before = await text('.statement-balances tr.grand');
  const lines = await evaluate(`document.querySelectorAll('.statement-line').length`);
  await evaluate(`document.querySelector('.filters input[type=checkbox]').click(); true`);
  await waitFor(`/Charges/.test(document.querySelector('.statement-balances').innerText)`, 'with receipts');
  assert.equal(await text('.statement-balances tr.grand'), before);
  const after = await evaluate(`[...document.querySelectorAll('.statement-line')].map((a) => a.innerText)`);
  const sales = after.filter((t) => /^Receipt INV-/.test(t)).length;
  assert.equal(after.filter((t) => /^Paid at sale/.test(t)).length, sales);
  assert.equal(after.length, lines + 2 * sales);
  await evaluate(`document.querySelector('.filters input[type=checkbox]').click(); true`);
  await waitFor(`!/Charges/.test(document.querySelector('.statement-balances').innerText)`, 'without receipts');
});

test('a custom range with From after To says so; a customer with nothing shows the friendly empty state', async () => {
  await customRange(daysAgo(1), daysAgo(5));
  await waitFor(`!!document.querySelector('.statement-body .field-error')`, 'range error');
  assert.equal(await text('.statement-body .field-error'), 'The From date is after the To date.');
  const j = await evaluate(`db.getAll('customers').then((all) => all.find((c) => c.name === 'Test Customer J').id)`);
  await go('#/statement/' + j, `!!document.querySelector('.statement-head')`);
  assert.match(await text('.statement-body'), /All clear! Test Customer J has no invoices or payments in this period, and owes nothing\./);
  assert.equal(await evaluate(`!!document.querySelector('.statement-balances, .statement-line')`), false);
  assert.deepEqual(await problems(), []);
});

test('the closing balance this month matches "Owes $X" on Customers', async () => {
  await go('#/customers', `!!document.querySelector('.owes-link')`);
  const owes = await evaluate(`(() => { const li = [...document.querySelectorAll('#view li')].find((l) => /Test Company Ltd/.test(l.innerText));
    return li.querySelector('.owes-amount').textContent; })()`);
  await go('#/statement/' + company.id, `!!document.querySelector('.statement-balances')`);
  const closing = await text('.statement-balances tr.grand td');
  assert.equal('Owes ' + closing, owes);
});

const pdfText = (expr) => evaluate(`(${expr}).then((b) => b.text())`);

test('PDF: same header as invoices, STATEMENT, period, customer, balances, aging, lines; file name and WhatsApp', async () => {
  await go('#/statement/' + company.id, `!!document.querySelector('.statement-share .btn')`);
  await customRange(daysAgo(25), daysAgo(0));
  await waitFor(`!!document.querySelector('.statement-share .btn') && !document.querySelector('.statement-share .btn').disabled`, 'PDF ready', 15000);
  const [paid, open] = company.invoices;
  const doc = await evaluate(`(async () => {
    const records = await db.getAll('receipts');
    const c = await db.get('customers', ${company.id});
    window.__s = statement.build(records, c, { from: ${JSON.stringify(daysAgo(25))}, to: ${JSON.stringify(daysAgo(0))} });
    return { file: statement.fileName(window.__s), closing: window.__s.closingCents };
  })()`);
  assert.equal(doc.file, 'Statement-Test-Company-Ltd-' + daysAgo(0).slice(0, 7) + '.pdf');
  const pdfStr = await pdfText(`pdf.statementBlob(window.__s)`);
  for (const s of ['(Test Store)', '(STATEMENT)', '(Generated)', '(From)', '(To)', '(STATEMENT FOR)', '(Test Company Ltd)',
    '(Opening balance)', '(Closing balance)', '(Overdue on ', '(AGING ', '(Current)', '30 days)', '(60+ days)', '(ACTIVITY)',
    '(Invoice ' + open.number + ' \\(due ', '(Down payment ' + open.number + '-P1 \\(Cash\\))', '(Payment ' + paid.number + '-P2 \\(Bank transfer\\))',
    '(Payment ' + open.number + '-P2 \\(E-Kyash\\))', '(All amounts in BZ$.)', '(' + money(doc.closing) + ')']) {
    assert.ok(pdfStr.includes(s), 'statement PDF has ' + s);   // (the en dash in "1–30 days" is one WinAnsi byte)
  }
  assert.ok(!/GST/.test(pdfStr), 'no GST anywhere on a statement');
  // Share PDF where the browser can share files, else Download + WhatsApp; the WhatsApp text goes to the customer's number.
  assert.match(await text('.statement-share .btn'), /^(Share PDF|Download PDF & send on WhatsApp)$/);
  const wa = await evaluate(`document.querySelector('.statement-share a.btn-whatsapp').href`);
  assert.match(wa, /^https:\/\/wa\.me\/5010000\d{3}\?text=Hi%20Test%2C%20here%20is%20your%20statement%20from%20Test%20Store\./);
  assert.match(decodeURIComponent(wa), /Closing balance: BZD \$[\d,]+\.\d\d/);
  assert.deepEqual(await problems(), []);
});

test('a customer with no phone: the statement still shares (WhatsApp asks who to send to)', async () => {
  const id = await evaluate(`(async () => {
    const s = await db.getSettings();
    const id = await db.put('customers', { name: 'Test Customer No Phone', phone: '', email: '', tin: '', address: '' });
    await db.saveNewDocument('receipt', receipt.buildInvoice({ customer: { name: 'Test Customer No Phone', phone: '' },
      lines: [{ description: 'Test Product A', qtyMilli: 1000, unitCents: 4000, zeroRated: true }],
      dueDate: calc.defaultDueDate(new Date()), notes: '', downPayment: { amountCents: 1500, method: 'digiwallet' } }, s));
    return id;
  })()`);
  await go('#/statement/' + id, `!!document.querySelector('.statement-share .btn') && !document.querySelector('.statement-share .btn').disabled`);
  assert.match(await text('.statement-balances tr.grand'), /\$25\.00/);
  assert.match(await text('.statement-body'), /Down payment INV-\d{4}-P1 \(DigiWallet\)/);
  assert.equal(await text('.statement-head'), (await text('.statement-head')).replace(/\+501/, ''), 'no phone line');
  assert.match(await evaluate(`document.querySelector('.statement-share a.btn-whatsapp').href`), /^https:\/\/wa\.me\/\?text=Hi%20Test%2C%20here%20is%20your%20statement/);
  assert.deepEqual(await problems(), []);
});

test('Statements list: everyone who owes, most overdue first, oldest overdue days; Send opens the statement', async () => {
  await go('#/customers', `!!document.querySelector('.statements-link')`);
  assert.match(await text('.statements-link'), /^Statements · \d+ customers owe \$[\d,]+\.\d\d$/);
  await evaluate(`document.querySelector('.statements-link').click(); true`);
  await waitFor(`location.hash === '#/statements' && !!document.querySelector('.statements-row')`, 'statements list');
  assert.equal(await evaluate(`document.querySelector('.bottom-nav a.active').dataset.route`), 'customers');
  const rows = await evaluate(`[...document.querySelectorAll('.statements-row')].map((li) => ({
    name: li.querySelector('.list-title-text').textContent, late: li.querySelector('.statements-late').textContent,
    owed: li.querySelector('.list-amount').textContent, send: (li.querySelector('.statements-send') || {}).getAttribute ? li.querySelector('.statements-send').getAttribute('href') : null,
    add: !!li.querySelector('.statements-add') }))`);
  // The same groups and order as calc.customerBalances (Stats > Payments due).
  const expected = await evaluate(`(async () => calc.customerBalances(await db.getAll('receipts'), new Date(), { customers: await db.getAll('customers') })
    .map((g) => ({ name: g.name, days: g.daysOverdue, owed: money.formatCents(g.owedCents) })))()`);
  assert.deepEqual(rows.map((r) => [r.name, r.owed]), expected.map((g) => [g.name, g.owed]));
  for (let i = 1; i < expected.length; i++) assert.ok(expected[i - 1].days >= expected[i].days, 'most overdue first');
  assert.match(rows[0].late, /^Oldest \d+ days? overdue$/);
  assert.ok(rows.some((r) => /^Not yet due · next due \d\d \w{3} \d{4}$/.test(r.late)), 'a balance not yet due says when');
  const co = rows.find((r) => r.name === 'Test Company Ltd');
  assert.equal(co.send, '#/statement/' + company.id + '/send');
  assert.ok(rows.every((r) => r.send || r.add));
  // Send: the statement, with "/send" dropped from the address and the share buttons ready.
  await evaluate(`document.querySelector('.statements-send[href="#/statement/${company.id}/send"]').click(); true`);
  await waitFor(`location.hash === '#/statement/${company.id}' && !!document.querySelector('.statement-share .btn')`, 'statement from Send');
  assert.match(await text('.statement-head'), /Test Company Ltd/);
  assert.deepEqual(await problems(), []);
});

test('a balance on invoices with no saved customer: "Add to customers" saves them and opens the statement', async () => {
  await evaluate(`(async () => {
    const s = await db.getSettings();
    await db.saveNewDocument('receipt', receipt.buildInvoice({ customer: { name: 'Test Walk-in Credit', phone: '+501 000-0099' },
      lines: [{ description: 'Test Product B', qtyMilli: 1000, unitCents: 7700, zeroRated: true }],
      dueDate: calc.defaultDueDate(new Date()), notes: '', downPayment: null }, s));
    return true; })()`);
  await go('#/statements', `!!document.querySelector('.statements-add')`);
  const before = await evaluate(`db.getAll('customers').then((a) => a.length)`);
  await evaluate(`[...document.querySelectorAll('.statements-row')].find((li) => /Test Walk-in Credit/.test(li.innerText)).querySelector('.statements-add').click(); true`);
  await waitFor(`/^#\\/statement\\/\\d+$/.test(location.hash) && !!document.querySelector('.statement-balances')`, 'new statement');
  const saved = await evaluate(`db.getAll('customers').then((a) => a.find((c) => c.name === 'Test Walk-in Credit'))`);
  assert.equal(saved.phone, '+501 000-0099');
  assert.equal(await evaluate(`db.getAll('customers').then((a) => a.length)`), before + 1);
  assert.match(await text('.statement-balances tr.grand'), /\$77\.00/);
  assert.deepEqual(await problems(), []);
});

test('a missing customer says so', async () => {
  await go('#/statement/99999', `/no longer exists/.test(document.getElementById('view').innerText)`);
});
