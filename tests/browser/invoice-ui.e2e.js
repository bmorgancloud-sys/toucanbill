// Browser test for invoices, Step 2: the New tab's Receipt / Invoice switch, the invoice screen, recording and
// undoing payments, voiding, editing, and the invoice and "Payment received" PDFs. Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
//
// The user's manual checks, automated: a credit invoice shows balance = total; a $100 deposit on $300 shows
// paid 100 / balance 200; recording $200 more makes it PAID (watermark); paying $0.01 more is blocked.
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

async function go(hash, ready) {
  await evaluate(`location.hash = ${JSON.stringify(hash)}; true`);
  await waitFor(`location.hash === ${JSON.stringify(hash)} && (${ready})`, hash, 10000);
}

/** Type into the field labelled `label` (inside `scope`, a CSS selector). */
const type = (label, value, scope = 'body') => evaluate(`(() => {
  const l = [...document.querySelector(${JSON.stringify(scope)}).querySelectorAll('.field label')]
    .find((x) => x.textContent.trim().replace(/ \\*$/, '') === ${JSON.stringify(label)});
  if (!l) throw new Error('No field ' + ${JSON.stringify(label)});
  l.control.value = ${JSON.stringify(value)};
  l.control.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
/** The error shown under the field labelled `label`, or ''. */
const errorOf = (label, scope = 'body') => evaluate(`(() => {
  const l = [...document.querySelector(${JSON.stringify(scope)}).querySelectorAll('.field label')]
    .find((x) => x.textContent.trim().replace(/ \\*$/, '') === ${JSON.stringify(label)});
  const e = document.getElementById(l.control.id + '-err');
  return e && !e.hidden ? e.textContent : '';
})()`);
const clickText = (selector, text) => evaluate(`(() => {
  const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.textContent.trim() === ${JSON.stringify(text)});
  if (!b) throw new Error('No ' + ${JSON.stringify(selector)} + ' "' + ${JSON.stringify(text)} + '"');
  b.click();
  return true;
})()`);
const text = (selector) => evaluate(`(document.querySelector(${JSON.stringify(selector)}) || {}).textContent || ''`);
const saveForm = () => evaluate(`document.querySelector('form.form button[type=submit]').click(); true`);
const pdfText = (expr) => evaluate(`(${expr}).then((b) => b.text())`);

/** A new invoice on the New tab: customer, one zero-rated item (total = price), optional down payment. Returns its id. */
async function newInvoice({ name = 'Test Customer A', phone = '', price = '300', down = '', method = 'cash' } = {}) {
  await go('#/new', `!!document.getElementById('kind-invoice')`);
  await evaluate(`document.getElementById('kind-invoice').checked || document.querySelector('label[for="kind-invoice"]').click(); true`);
  await waitFor(`!!document.querySelector('.down-payment')`, 'invoice mode');
  await type('Name', name);
  await type('Phone', phone);
  await type('Description', 'Test Product D');
  await type('Unit price ($)', price);
  await evaluate(`(() => { const c = document.querySelector('.line-item input[type=checkbox]'); if (!c.checked) c.click(); return true; })()`);
  await type('Amount paid now ($)', down);
  await evaluate(`document.querySelector('label[for="down-${method}"]').click(); true`);
  await saveForm();
  await waitFor(`/^#\\/invoice\\/\\d+$/.test(location.hash) && !!document.querySelector('.summary-head')`, 'invoice screen', 10000);
  return evaluate(`Number(location.hash.split('/')[2])`);
}

test.before(async () => {
  page = await harness.open('#/new');
  ({ evaluate, waitFor } = page);
  await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
  await evaluate(`db.setSettings({ business: { name: 'Test Store', address: '1 Test Street', phone: '+501 000-0000', email: '', gstTin: '000000000' } }).then(() => true)`);
  await page.reloadAt('#/new');
  await waitFor('typeof db === "object" && !!document.getElementById("kind-invoice")', 'app to restart');
});

test.after(async () => {
  if (page) await page.close();
});

test('New tab: the Invoice switch, required name, phone warning, due date and down payment checks', async () => {
  assert.equal(await evaluate('document.title'), 'New receipt · Toucan Bill');
  assert.ok(await evaluate(`!!document.getElementById('pay-cash')`), 'receipt mode has the payment method');
  // Type a customer and an item as a receipt, then switch: they stay.
  await type('Name', 'Test Customer B');
  await type('Description', 'Test Product A');
  await type('Unit price ($)', '300');
  await evaluate(`document.querySelector('label[for="kind-invoice"]').click(); true`);
  await waitFor(`!!document.querySelector('.down-payment')`, 'invoice mode');
  assert.equal(await evaluate('document.title'), 'New invoice · Toucan Bill');
  assert.equal(await evaluate(`!!document.getElementById('pay-cash')`), false, 'no "paid with" method on an invoice');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.field label')].filter((l) => ['Name', 'Description', 'Unit price ($)'].includes(l.textContent.trim().replace(/ \\*$/, ''))).map((l) => l.control.value)`),
    ['Test Customer B', 'Test Product A', '300'], 'the switch keeps what was typed');
  const due = await evaluate(`[...document.querySelectorAll('.field label')].find((l) => l.textContent === 'Due date').control.value`);
  assert.equal(due, await evaluate(`calc.defaultDueDate(new Date())`), 'due date defaults to 14 days from today');
  assert.match(await text('.doc-switch'), /Receipt\s*paid now\s*Invoice\s*pay later/);

  // Phone: a warning, never a block.
  assert.equal(await evaluate(`document.querySelector('.phone-warning').hidden`), false, 'warns with no phone');
  await type('Phone', '+501 000-0002');
  assert.equal(await evaluate(`document.querySelector('.phone-warning').hidden`), true);
  await type('Phone', '');

  // Name required, inline; nothing saved.
  const before = await evaluate(`db.count('receipts')`);
  await type('Name', '');
  await saveForm();
  await page.sleep(150);
  assert.equal(await errorOf('Name'), "Enter the customer's name: an invoice has to say who owes the money.");
  assert.equal(await evaluate(`document.activeElement === [...document.querySelectorAll('.field label')].find((l) => l.textContent.trim().startsWith('Name')).control`), true);
  assert.equal(await evaluate(`!!document.querySelector('dialog[open]')`), false, 'no pop-up');
  await type('Name', 'Test Customer B');

  // Due date before the invoice date.
  await type('Due date', '2020-01-01');
  await saveForm();
  await page.sleep(150);
  assert.equal(await errorOf('Due date'), "The due date can't be before the invoice date.");
  await type('Due date', due);

  // Down payment more than the total.
  await type('Amount paid now ($)', '337.51');
  await saveForm();
  await page.sleep(150);
  assert.equal(await errorOf('Amount paid now ($)'), "The down payment can't be more than the total of $337.50.", 'standard rated: 300 + 12.5% GST');
  await type('Amount paid now ($)', '-5');
  await saveForm();
  await page.sleep(150);
  assert.equal(await errorOf('Amount paid now ($)'), "The amount can't be negative.");
  assert.equal(await evaluate(`db.count('receipts')`), before, 'nothing was saved');
  // Leave New clean for the next test.
  await evaluate(`document.querySelector('label[for="kind-receipt"]').click(); true`);
  await waitFor(`!!document.getElementById('pay-cash')`, 'receipt mode');
  for (const l of ['Name', 'Description', 'Unit price ($)']) await type(l, '');
  assert.deepEqual(await problems(), []);
});

test('the manual checks: credit invoice, $100 deposit on $300, pay $200 more -> PAID, $0.01 more blocked', async () => {
  // A credit invoice (no deposit): balance = total.
  const credit = await newInvoice({ price: '300', down: '' });
  assert.match(await text('.summary-head'), /INV-0001\s*Unpaid/);
  assert.match(await text('.totals'), /Total \(BZD\)\$300\.00.*Paid\$0\.00Balance due\$300\.00Balance due \(USD at 2:1\)US\$150\.00/);
  assert.equal(await evaluate(`[...document.querySelectorAll('#record-payment .field label')][0].control.value`), '300.00', 'amount defaults to the balance');
  assert.match(await text('#payments'), /No payments yet/);
  assert.match(await text('.notice-ok'), /Saved INV-0001/);

  // $100 deposit on $300: paid 100, balance 200.
  const id = await newInvoice({ name: 'Test Customer A', phone: '+501 000-0001', price: '300', down: '100', method: 'cash' });
  assert.match(await text('.summary-head'), /INV-0002\s*Part paid/);
  assert.match(await text('.totals'), /Paid\$100\.00Balance due\$200\.00/);
  assert.match(await text('#payments'), /INV-0002-P1.*Cash · Down payment.*\$100\.00/);
  assert.equal(await evaluate(`[...document.querySelectorAll('#record-payment .field label')][0].control.value`), '200.00');

  // Paying more than the balance is blocked inline; nothing saved.
  await type('Amount ($)', '200.01', '#record-payment');
  await evaluate(`document.querySelector('#record-payment button[type=submit]').click(); true`);
  await waitFor(`!document.querySelector('#record-payment .field-error').hidden`, 'inline error');
  assert.equal(await errorOf('Amount ($)', '#record-payment'), "That's more than the balance of $200.00.");
  assert.equal(await evaluate(`db.get('receipts', ${id}).then((r) => r.payments.length)`), 1);

  // $200 more by transfer: PAID.
  await type('Amount ($)', '200', '#record-payment');
  await type('Note', 'Rest by bank', '#record-payment');
  await evaluate(`document.querySelector('label[for="record-transfer"]').click(); true`);
  await evaluate(`document.querySelector('#record-payment button[type=submit]').click(); true`);
  await waitFor(`!document.getElementById('record-payment') && /Payment INV-0002-P2 saved/.test((document.querySelector('.notice-ok') || {}).textContent || '')`, 'paid', 10000);
  assert.match(await text('.notice-ok'), /Paid in full/);
  assert.match(await text('.summary-head'), /INV-0002\s*Paid/);
  assert.match(await text('.totals'), /Paid\$300\.00Balance due\$0\.00/);
  const inv = await evaluate(`db.get('receipts', ${id})`);
  assert.deepEqual(inv.payments.map((p) => [p.ref, p.amountCents, p.method, p.note]),
    [['INV-0002-P1', 10000, 'cash', 'Down payment'], ['INV-0002-P2', 20000, 'transfer', 'Rest by bank']]);
  // $0.01 more: no form to do it with, and the database refuses it too.
  assert.equal(await evaluate(`!!document.getElementById('record-payment')`), false);
  assert.match(await evaluate(`db.recordPayment(${id}, { amountCents: 1, method: 'cash', date: filter.dayString(new Date()) }).then(() => 'saved', (e) => e.message)`),
    /already paid/);

  // The PDFs: INVOICE with Balance due and a PAID watermark; the payment's own "Payment received" page.
  const invPdf = await pdfText(`pdf.documentBlob(${JSON.stringify(inv)})`);
  for (const s of ['(INVOICE)', '(Due date)', '(Amount paid)', '(Balance due)', '(INV-0002-P2)', '(PAID)']) assert.ok(invPdf.includes(s), 'invoice PDF has ' + s);
  const payPdf = await pdfText(`pdf.paymentBlob(${JSON.stringify(inv)}, 'INV-0002-P2')`);
  for (const s of ['(PAYMENT RECEIVED)', '(INV-0002-P2)', '(Amount paid now)', '($200.00)', '(Total paid to date)', '($300.00)', '(Balance remaining)', '($0.00)']) {
    assert.ok(payPdf.includes(s), 'payment PDF has ' + s);
  }
  // Each payment row opens its own share panel.
  await evaluate(`[...document.querySelectorAll('.payment-row .btn')][1].click(); true`);
  await waitFor(`[...document.querySelectorAll('.payment-share')][1].querySelector('button').textContent !== 'Preparing PDF…'`, 'payment receipt panel');
  assert.match(await evaluate(`[...document.querySelectorAll('.payment-share')][1].querySelector('a.btn-whatsapp').href`),
    /^https:\/\/wa\.me\/5010000001\?text=Test%20Store%0APayment%20received%20INV-0002-P2/);
  assert.ok(credit > 0);
  assert.deepEqual(await problems(), []);
});

test('undo the last payment (confirmed, kept in the history), then void with the "was received" warning', async () => {
  const id = await evaluate(`db.getAll('receipts').then((all) => all.find((r) => r.number === 'INV-0002').id)`);
  await go('#/invoice/' + id, `!!document.getElementById('payments')`);
  await clickText('#payments button', 'Undo last payment');
  await waitFor(`!!document.querySelector('dialog[open]')`, 'confirm');
  assert.match(await text('dialog[open] p'), /^Remove payment INV-0002-P2 \(\$200\.00 by Transfer, \d\d \w{3} \d{4}\)\? Use this to fix a mistake\./);
  await clickText('dialog[open] button', 'Remove payment');
  await waitFor(`/Part paid/.test(document.querySelector('.summary-head').textContent) && !!document.getElementById('record-payment')`, 'undone');
  const undone = await evaluate(`db.get('receipts', ${id})`);
  assert.deepEqual(undone.payments.map((p) => p.ref), ['INV-0002-P1']);
  assert.deepEqual(undone.history.map((h) => [h.action, h.payment.ref]), [['payment-removed', 'INV-0002-P2']]);

  // The next payment is P3 (P2 is never reused).
  await type('Amount ($)', '50', '#record-payment');
  await evaluate(`document.querySelector('#record-payment button[type=submit]').click(); true`);
  await waitFor(`/Payment INV-0002-P3 saved/.test((document.querySelector('.notice-ok') || {}).textContent || '')`, 'P3');

  // Void with $150 received: the warning says so, a reason is required.
  await clickText('.form-actions button', 'Void invoice');
  await waitFor(`!!document.querySelector('dialog[open]')`, 'void dialog');
  assert.match(await text('dialog[open] p'), /^\$150\.00 was received on this invoice\. Voiding won't refund it\. Void invoice INV-0002\?/);
  await evaluate(`document.querySelector('dialog[open] .dialog-input').value = 'Wrong customer'; true`);
  await clickText('dialog[open] button', 'Void invoice');
  await waitFor(`/VOID/.test(document.querySelector('.summary-head').textContent)`, 'voided');
  assert.match(await text('.notice-danger'), /Voided .*Reason: Wrong customer.*\$150\.00 had been received on it; voiding did not refund it\./);
  assert.equal(await evaluate(`!!document.getElementById('record-payment')`), false, 'no payments on a void invoice');
  assert.equal(await evaluate(`[...document.querySelectorAll('button, a.btn')].some((b) => /Undo last payment|Void invoice|Edit invoice|Change due date/.test(b.textContent))`), false);
  const voided = await evaluate(`db.get('receipts', ${id})`);
  assert.deepEqual(voided.history.at(-1), { at: voided.voidedAt, action: 'voided', reason: 'Wrong customer', paidCents: 15000 });
  assert.ok((await pdfText(`pdf.documentBlob(${JSON.stringify(voided)})`)).includes('(VOID)'), 'VOID watermark');
  assert.deepEqual(await problems(), []);
});

test('edit: everything while unpaid; once paid only due date, notes and phone; an old receipt link opens the invoice', async () => {
  const id = await evaluate(`db.getAll('receipts').then((all) => all.find((r) => r.number === 'INV-0001').id)`);
  await go('#/invoice/' + id, `!!document.querySelector('.summary-head')`);
  await clickText('.form-actions a.btn', 'Edit invoice');
  await waitFor(`location.hash === '#/invoice/${id}/edit' && !!document.querySelector('form.form')`, 'full editor');
  assert.equal(await evaluate(`!!document.querySelector('.down-payment')`), false, 'no down payment when editing');
  await type('Unit price ($)', '450');
  await type('Notes', 'Thanks!');
  await saveForm();
  await waitFor(`location.hash === '#/invoice/${id}' && /\\$450\\.00/.test(document.querySelector('.totals').textContent)`, 'saved edit', 10000);
  assert.match(await text('.detail-notes'), /Thanks!/);
  assert.equal(await evaluate(`db.get('receipts', ${id}).then((r) => r.number + ' ' + r.history.at(-1).action)`), 'INV-0001 edited', 'same number, logged');

  // Pay something: now only due date, notes and phone.
  await type('Amount ($)', '10', '#record-payment');
  await evaluate(`document.querySelector('#record-payment button[type=submit]').click(); true`);
  await waitFor(`/INV-0001-P1 saved/.test((document.querySelector('.notice-ok') || {}).textContent || '')`, 'paid something');
  await clickText('.form-actions a.btn', 'Change due date or notes');
  await waitFor(`!!document.querySelector('form.card') && /locked/.test(document.querySelector('.notice').textContent)`, 'locked form');
  assert.equal(await evaluate(`!!document.querySelector('.line-item')`), false, 'items are not editable');
  await type('Due date', '2020-01-01', 'form.card');
  await evaluate(`document.querySelector('form.card button[type=submit]').click(); true`);
  await page.sleep(150);
  assert.equal(await errorOf('Due date', 'form.card'), "The due date can't be before the invoice date.");
  await type('Due date', '2099-12-31', 'form.card');
  await type('Customer phone', '+501 000-0002', 'form.card');
  await evaluate(`document.querySelector('form.card button[type=submit]').click(); true`);
  await waitFor(`location.hash === '#/invoice/${id}' && /31 Dec 2099/.test(document.querySelector('.detail-due').textContent)`, 'saved', 10000);
  assert.equal(await evaluate(`db.get('receipts', ${id}).then((r) => r.customer.phone)`), '+501 000-0002');

  // An old /receipt/ link to an invoice opens its screen (the invoice list is the next test).
  await evaluate(`location.hash = '#/receipt/${id}'; true`);
  await waitFor(`location.hash === '#/invoice/${id}' && !!document.querySelector('.summary-head')`, 'redirected to the invoice screen');
  assert.deepEqual(await problems(), []);
});

test('History: Receipts / Invoices switch; the invoice list filters, searches and adds up what is owed', async () => {
  // So far: INV-0001 (part paid: $10 of $450, due 2099) and INV-0002 (void). Add a receipt, an overdue invoice, a paid one.
  const made = await evaluate(`(async () => {
    const s = await db.getSettings();
    const line = (cents) => [{ description: 'Test Product F', qtyMilli: 1000, unitCents: cents, zeroRated: true }];
    const r = await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: 'Test Customer C', phone: '' }, paymentMethod: 'cash', lines: line(500) }, s));
    const past = new Date(); past.setDate(past.getDate() - 30);
    const due = new Date(); due.setDate(due.getDate() - 10);
    const late = await db.saveNewDocument('receipt', receipt.buildInvoice({ customer: { name: 'Test Company Ltd', phone: '+501 000-0010' }, lines: line(12000),
      dueDate: filter.dayString(due), notes: '', downPayment: { amountCents: 2000, method: 'card' } }, s, past));
    const paid = await db.saveNewDocument('receipt', receipt.buildInvoice({ customer: { name: 'Test Customer D', phone: '' }, lines: line(7000),
      dueDate: calc.defaultDueDate(new Date()), notes: '', downPayment: { amountCents: 7000, method: 'cash' } }, s));
    return { receipt: r.number, late: late.id, paid: paid.number };
  })()`);
  const numbers = () => evaluate(`[...document.querySelectorAll('#view .list-row .list-title-text')].map((e) => e.textContent)`);

  // Receipts side: receipts only, with the switch on Receipts (from another screen, so History renders fresh).
  await go('#/new', `!!document.getElementById('kind-invoice')`);
  await go('#/history', `!!document.querySelector('.list-switch') && document.querySelectorAll('#view .list-row').length === 1`);
  assert.deepEqual(await numbers(), [made.receipt]);
  assert.equal(await evaluate(`document.getElementById('list-receipts').checked`), true);

  // Invoices side: every invoice, newest first, the History tab still highlighted.
  await evaluate(`document.querySelector('label[for="list-invoices"]').click(); true`);
  await waitFor(`location.hash === '#/invoices' && document.querySelectorAll('#view .list-row').length === 4`, 'invoice list');
  assert.equal(await evaluate('document.title'), 'Invoices · Toucan Bill');
  assert.equal(await evaluate(`document.querySelector('.bottom-nav a.active').dataset.route`), 'history');
  assert.deepEqual(await numbers(), ['INV-0005', 'INV-0002', 'INV-0001', 'INV-0004']);
  assert.equal(await text('.list-summary'), '4 invoices · $540.00 owed ($100.00 overdue)');
  const rows = await evaluate(`[...document.querySelectorAll('#view .list-row')].map((a) => ({ text: a.textContent, cls: a.className }))`);
  assert.match(rows[2].text, /^INV-0001Part paidTest Customer A.*\$440\.00 owedof \$450\.00$/);
  assert.match(rows[3].text, /^INV-0004OverdueTest Company Ltd.*10 days overdue\$100\.00 owedof \$120\.00$/);
  assert.match(rows[1].text, /^INV-0002VOID/);
  assert.match(rows[1].cls, /is-void/);
  assert.match(rows[0].text, /^INV-0005Paid.*\$0\.00 owedof \$70\.00$/);

  // The status chips: Unpaid includes part paid (not overdue), and each other filter.
  for (const [id, expected] of [['unpaid', ['INV-0001']], ['overdue', ['INV-0004']], ['paid', ['INV-0005']], ['void', ['INV-0002']],
    ['all', ['INV-0005', 'INV-0002', 'INV-0001', 'INV-0004']]]) {
    await evaluate(`document.getElementById('istatus-${id}').click(); true`);
    await waitFor(`document.querySelectorAll('#view .list-row').length === ${expected.length}`, id);
    assert.deepEqual(await numbers(), expected, id);
  }
  await evaluate(`document.getElementById('istatus-unpaid').click(); true`);
  await waitFor(`document.querySelectorAll('#view .list-row').length === 1`, 'unpaid');
  assert.equal(await text('.list-summary'), '1 invoice · $440.00 owed');

  // Search works as for receipts: name, number digits, amount.
  await evaluate(`document.getElementById('istatus-all').click(); true`);
  for (const [query, expected] of [['company', ['INV-0004']], ['0005', ['INV-0005']], ['450', ['INV-0001']], ['', ['INV-0005', 'INV-0002', 'INV-0001', 'INV-0004']]]) {
    await evaluate(`(() => { const s = document.querySelector('input[type=search]'); s.value = ${JSON.stringify(query)}; s.dispatchEvent(new Event('search')); return true; })()`);
    await waitFor(`document.querySelectorAll('#view .list-row').length === ${expected.length}`, 'search ' + query);
    assert.deepEqual(await numbers(), expected, 'search ' + JSON.stringify(query));
  }

  // A row opens the invoice; the filters are kept when coming back.
  await evaluate(`document.getElementById('istatus-overdue').click(); true`);
  await evaluate(`document.querySelector('#view .list-row').click(); true`);
  await waitFor(`location.hash === '#/invoice/${made.late}' && /Overdue/.test(document.querySelector('.summary-head').textContent)`, 'overdue invoice');
  await go('#/invoices', `document.querySelectorAll('#view .list-row').length === 1`);
  assert.equal(await evaluate(`document.getElementById('istatus-overdue').checked`), true);
  await evaluate(`document.getElementById('istatus-all').click(); true`);
  // "+ New invoice" opens New on Invoice.
  await evaluate(`document.querySelector('a.list-new').click(); true`);
  await waitFor(`location.hash === '#/new' && document.getElementById('kind-invoice').checked`, 'New on Invoice');
  assert.deepEqual(await problems(), []);
});
