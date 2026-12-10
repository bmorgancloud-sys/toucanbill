// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const backup = require('../js/backup.js');
const calc = require('../js/calc.js');
const receiptJs = require('../js/receipt.js');

const NOW = new Date(2026, 10, 20, 15, 30);

function receipt(id, number) {
  return { id, number, date: NOW.toISOString(), customer: { name: '' }, lines: [], subtotalCents: 100, gstCents: 13, totalCents: 113 };
}

function dump() {
  return {
    settings: {
      business: { name: 'Demo Store' }, logo: { dataUrl: 'data:image/png;base64,iVBOR', format: 'PNG', width: 1, height: 1 },
      gstRateBp: 1250, receiptPrefix: 'INV-', quotePrefix: 'QT-', numberPadding: 4, pageSize: 'a4',
      counter_receipt: 3, counter_quote: 0, lastBackupAt: '2026-11-01T00:00:00.000Z',
    },
    products: [{ id: 1, name: 'Rice', priceCents: 2500, zeroRated: true }],
    customers: [{ id: 4, name: 'Eldon', phone: '610-0551' }],
    receipts: [receipt(1, 'INV-0001'), receipt(2, 'INV-0002'), receipt(3, 'INV-0003')],
    quotes: [],
  };
}

test('build: header, settings without counters or device keys, counters section', () => {
  const b = backup.build(dump(), NOW);
  assert.equal(b.app, 'ResiboBZ');
  assert.equal(b.schemaVersion, 5);
  assert.equal(b.exportedAt, NOW.toISOString());
  assert.deepEqual(b.counters, { receipt: 3, quote: 0 });
  assert.equal(b.settings.logo.dataUrl, 'data:image/png;base64,iVBOR');
  assert.equal(b.settings.pageSize, 'a4');
  for (const k of ['counter_receipt', 'counter_quote', 'lastBackupAt']) assert.ok(!(k in b.settings), k);
  assert.equal(b.receipts.length, 3);
});

test('fileName uses the local date', () => {
  assert.equal(backup.fileName(NOW), 'toucanbill-backup-2026-11-20.json');
  assert.equal(backup.fileName(NOW, { demo: true }), 'toucanbill-demo-backup-2026-11-20.json', 'a demo backup says so');
});

test('rebrand: the file marker stays "ResiboBZ" (data format unchanged); "Toucan Bill" files import too', () => {
  const b = backup.build(dump(), NOW);
  assert.equal(b.app, 'ResiboBZ');
  // A backup exported by the pre-rebrand app (same JSON) still imports...
  assert.equal(backup.parse(JSON.stringify(b)).receipts.length, 3);
  // ...and so does one marked with the new name.
  assert.equal(backup.parse(JSON.stringify({ ...b, app: 'Toucan Bill' })).receipts.length, 3);
});

test('parse accepts its own output (round trip) and summarises it', () => {
  const b = backup.parse(JSON.stringify(backup.build(dump(), NOW)));
  assert.deepEqual(b.products, dump().products);
  assert.equal(backup.summary(b), '3 receipts, 1 product, 1 customer, exported 2026-11-20');
});

test('counters continue from the highest imported number, even if the file counter is lower', () => {
  const b = backup.build(dump(), NOW);
  assert.deepEqual(backup.countersFor(b), { receipt: 3, quote: 0 });
  b.counters.receipt = 1;                                    // stale counter
  b.receipts.push(receipt(9, 'R-0012'));                     // prefix changed at some point
  assert.deepEqual(backup.countersFor(b), { receipt: 12, quote: 0 });
  b.counters.receipt = 40;                                   // numbers burnt after the last receipt
  assert.deepEqual(backup.countersFor(b), { receipt: 40, quote: 0 });
});

test('parse rejects bad files with a clear message', () => {
  const bad = (mutate, re) => {
    let text = mutate;
    if (typeof mutate === 'function') {
      const b = backup.build(dump(), NOW);
      mutate(b);
      text = JSON.stringify(b);
    }
    assert.throws(() => backup.parse(text), re);
  };
  bad('{not json', /not valid JSON/);
  bad('', /not valid JSON/);
  bad('[]', /not a Toucan Bill backup/);
  bad((b) => { b.app = 'Other'; }, /not a Toucan Bill backup/);
  bad((b) => { b.schemaVersion = 99; }, /different version/);
  bad((b) => { delete b.schemaVersion; }, /different version/);
  bad((b) => { delete b.receipts; }, /receipts list is missing/);
  bad((b) => { b.receipts[1].number = 'INV-0001'; }, /share number INV-0001/);
  bad((b) => { b.receipts[0].totalCents = 1.13; }, /damaged amount/);
  bad((b) => { b.receipts[0].id = 'x'; }, /no valid id/);
  bad((b) => { b.products[0].priceCents = '25'; }, /Product 1 is damaged/);
  bad((b) => { b.settings.gstRateBp = 12.5; }, /GST rate/);
  bad((b) => { b.settings.autoSaveContacts = 'yes'; }, /Auto-save/);
  bad((b) => { b.settings.logo = { dataUrl: 'javascript:alert(1)' }; }, /logo/);
  bad((b) => { b.counters.receipt = -1; }, /counters are damaged/);
  bad((b) => { delete b.counters; }, /counters are missing/);
});

function quoteDoc(id, number, extra = {}) {
  return { ...receipt(id, number), type: 'quote', validUntil: '2026-12-04', notes: '50% deposit', ...extra };
}

test('a format 2 file keeps importing unchanged: quotes, the quote counter; summary counts quotes', () => {
  const d = dump();
  d.settings.counter_quote = 3;
  d.quotes = [quoteDoc(1, 'QT-0001'), quoteDoc(2, 'QT-0002', { cancelledAt: NOW.toISOString() }),
    quoteDoc(3, 'QT-0003', { convertedAt: NOW.toISOString(), receiptId: 3, receiptNumber: 'INV-0003' })];
  const file = { ...backup.build(d, NOW), schemaVersion: 2 };
  const b = backup.parse(JSON.stringify(file));
  assert.equal(b.schemaVersion, 2);
  assert.deepEqual(b.receipts, file.receipts, 'records exactly as in the file');
  assert.deepEqual(b.quotes, d.quotes);
  assert.deepEqual(backup.countersFor(b), { receipt: 3, quote: 3 });
  assert.equal(backup.summary(b), '3 receipts, 3 quotes, 1 product, 1 customer, exported 2026-11-20');
});

test('an old Phase 3 (schemaVersion 1) backup without quotes imports: empty quotes, quote counter 0', () => {
  const old = backup.build(dump(), NOW);
  old.schemaVersion = 1;
  delete old.quotes;
  delete old.counters.quote;
  const b = backup.parse(JSON.stringify(old));
  assert.deepEqual(b.quotes, []);
  assert.deepEqual(backup.countersFor(b), { receipt: 3, quote: 0 });
  assert.equal(backup.summary(b), '3 receipts, 1 product, 1 customer, exported 2026-11-20');
});

test('v2 requires the quotes list and checks quote dates and numbers', () => {
  const b = backup.build(dump(), NOW);
  delete b.quotes;
  assert.throws(() => backup.parse(JSON.stringify(b)), /quotes list is missing/);
  const c = backup.build({ ...dump(), quotes: [quoteDoc(1, 'QT-0001', { validUntil: '4/12/2026' })] }, NOW);
  assert.throws(() => backup.parse(JSON.stringify(c)), /valid-until/);
  const dup = backup.build({ ...dump(), quotes: [quoteDoc(1, 'QT-0001'), quoteDoc(2, 'QT-0001')] }, NOW);
  assert.throws(() => backup.parse(JSON.stringify(dup)), /share number QT-0001/);
});

// ---- Format 3: invoices (credit sales and down payments) ----

const store = { gstRateBp: 1250, business: { name: 'Test Store' }, receiptFooter: '' };

/** A saved invoice as db.js stores it: numbered, refs filled in, one more payment, one undone. */
function invoiceDoc(id, number) {
  const made = receiptJs.buildInvoice({
    customer: { name: 'Test Customer A', phone: '+501 000-0001' },
    lines: [{ description: 'Test Product F', qtyMilli: 1000, unitCents: 30000, zeroRated: true }],
    dueDate: '2026-12-04', notes: 'Pay by transfer', downPayment: { amountCents: 10000, method: 'cash' },
  }, store, NOW);
  let inv = { ...made, id, number, payments: made.payments.map((p, i) => ({ ...p, ref: number + '-P' + (i + 1) })) };
  inv = calc.addPayment(inv, { amountCents: 5000, method: 'transfer', date: '2026-11-20' }, NOW);
  inv = calc.addPayment(inv, { amountCents: 1000, method: 'card', date: '2026-11-20' }, NOW);
  return calc.removeLastPayment(inv, NOW);   // P3 undone: kept in the history
}

test('format 3 round trip keeps invoices, their payments and history; summary counts invoices', () => {
  const d = dump();
  d.settings.counter_receipt = 4;
  d.receipts.push(invoiceDoc(4, 'INV-0004'));
  const file = backup.build(d, NOW);
  assert.equal(file.schemaVersion, 5);
  const b = backup.parse(JSON.stringify(file));
  assert.deepEqual(b.receipts, d.receipts);
  const inv = b.receipts[3];
  assert.deepEqual(inv.payments.map((p) => [p.ref, p.amountCents]), [['INV-0004-P1', 10000], ['INV-0004-P2', 5000]]);
  assert.equal(inv.history[0].payment.ref, 'INV-0004-P3');
  assert.equal(calc.balance(inv), 15000);
  assert.deepEqual(backup.countersFor(b), { receipt: 4, quote: 0 }, 'invoices share the receipt counter');
  assert.equal(backup.summary(b), '3 receipts, 1 invoice, 1 product, 1 customer, exported 2026-11-20');
});

test('format 5: payments by cheque, DigiWallet, E-Kyash or other round-trip; format 4 files still import', () => {
  const d = dump();
  const inv = invoiceDoc(4, 'INV-0004');
  inv.payments[1] = { ...inv.payments[1], method: 'ekyash' };
  d.receipts.push(inv);
  const b = backup.parse(JSON.stringify(backup.build(d, NOW)));
  assert.equal(b.receipts[3].payments[1].method, 'ekyash');
  const old = { ...backup.build({ ...dump(), receipts: [...dump().receipts, invoiceDoc(4, 'INV-0004')] }, NOW), schemaVersion: 4 };
  assert.deepEqual(backup.parse(JSON.stringify(old)).receipts, old.receipts, 'a format 4 file imports unchanged');
});

test('format 1 and 2 records import unchanged and read as paid receipts', () => {
  for (const version of [1, 2]) {
    const file = { ...backup.build(dump(), NOW), schemaVersion: version };
    if (version === 1) { delete file.quotes; delete file.counters.quote; }
    const b = backup.parse(JSON.stringify(file));
    assert.deepEqual(b.receipts, file.receipts, 'format ' + version + ': nothing rewritten');
    for (const r of b.receipts) {
      assert.equal(r.kind, undefined);
      assert.equal(calc.kindOf(r), 'receipt');
      assert.equal(calc.balance(r), 0);
      assert.equal(calc.status(r, NOW), 'paid');
    }
  }
});

test('format 3 rejects damaged invoices with a clear message', () => {
  const bad = (mutate, re) => {
    const d = dump();
    d.receipts.push(invoiceDoc(4, 'INV-0004'));
    const file = backup.build(d, NOW);
    mutate(file, file.receipts[3]);
    assert.throws(() => backup.parse(JSON.stringify(file)), re);
  };
  bad((f, inv) => { inv.payments.push({ ref: 'INV-0004-P4', date: '2026-11-21', amountCents: 20000, method: 'cash', note: '' }); },
    /Invoice INV-0004: The payments add up to more than the invoice total/);
  bad((f, inv) => { inv.payments[1].ref = 'INV-0004-P1'; }, /share the reference INV-0004-P1/);
  bad((f, inv) => { inv.payments[1].ref = 'INV-9999-P2'; }, /damaged payment reference/);
  bad((f, inv) => { inv.payments[0].method = 'bitcoin'; }, /no valid method/);
  bad((f, inv) => { f.schemaVersion = 4; inv.payments[0].method = 'cheque'; }, /INV-0004 has a payment by cheque, which needs a format 5 backup/);
  bad((f, inv) => { inv.payments[0].amountCents = 0; }, /more than \$0\.00/);
  bad((f, inv) => { inv.dueDate = '2026-11-01'; }, /due date can't be before the invoice date/);
  bad((f, inv) => { inv.customer.name = ''; }, /customer's name/);
  bad((f, inv) => { inv.payments = null; }, /payments list is damaged/);
  bad((f, inv) => { inv.kind = 'layaway'; }, /receipt INV-0004 is damaged/);
  bad((f) => { f.schemaVersion = 2; }, /INV-0004 is an invoice, which needs a format 3 backup/);
});

test('format 3: the payment instructions setting travels with the backup and must be text', () => {
  const d = dump();
  d.settings.paymentInstructions = 'Bank: Test Bank, account 000-111';
  const b = backup.parse(JSON.stringify(backup.build(d, NOW)));
  assert.equal(b.settings.paymentInstructions, 'Bank: Test Bank, account 000-111');
  const bad = backup.build(d, NOW);
  bad.settings.paymentInstructions = 42;
  assert.throws(() => backup.parse(JSON.stringify(bad)), /Payment instructions are damaged/);
  delete d.settings.paymentInstructions;
  assert.equal('paymentInstructions' in backup.parse(JSON.stringify(backup.build(d, NOW))).settings, false, 'optional: older files have none');
});
