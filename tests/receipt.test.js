// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../js/receipt.js');

const settings = {
  gstRateBp: 1250,
  business: { name: 'Corner Shop', address: '1 Main St', phone: '6221234', email: '', gstTin: '000123456' },
  receiptFooter: 'Thanks!',
};

function sample() {
  return r.buildReceipt({
    customer: { name: '  Ana  ', phone: '' },
    paymentMethod: 'cash',
    lines: [
      { description: ' Rice 5lb ', qtyMilli: 2000, unitCents: 999, zeroRated: true },
      { description: 'Soda', qtyMilli: 3000, unitCents: 250, zeroRated: false },
    ],
  }, settings, new Date('2026-11-19T15:00:00Z'));
}

test('buildReceipt computes and snapshots everything', () => {
  const rec = sample();
  assert.equal(rec.customer.name, 'Ana');
  assert.equal(rec.customer.tin, '');
  assert.equal(rec.customer.address, '');
  assert.equal(rec.lines[0].description, 'Rice 5lb');
  assert.equal(rec.lines[0].netCents, 1998);
  assert.equal(rec.lines[0].gstCents, 0);
  assert.equal(rec.lines[1].netCents, 750);
  assert.equal(rec.lines[1].gstCents, 94);   // 93.75 -> 94
  assert.equal(rec.subtotalCents, 2748);
  assert.equal(rec.taxableCents, 750);
  assert.equal(rec.zeroRatedCents, 1998);
  assert.equal(rec.gstCents, 94);
  assert.equal(rec.totalCents, 2842);
  assert.equal(rec.gstRateBp, 1250);
  assert.equal(rec.business.gstTin, '000123456');
  assert.notEqual(rec.business, settings.business); // copy, not reference
  assert.equal(rec.footer, 'Thanks!');
});

test('buildInvoice: the receipt snapshot plus kind, due date and notes; no payment method; the down payment as P1', () => {
  const now = new Date(2026, 10, 28, 9, 30);
  const input = {
    customer: { name: ' Test Customer A ', phone: '+501 000-0001' },
    lines: [{ description: 'Soda', qtyMilli: 3000, unitCents: 250, zeroRated: false }],
    dueDate: '2026-12-12', notes: ' 50% now ',
  };
  const inv = r.buildInvoice({ ...input, downPayment: { amountCents: 400, method: 'card' } }, settings, now);
  const asReceipt = r.buildReceipt({ ...input, paymentMethod: 'cash' }, settings, now);
  assert.equal(inv.type, 'receipt', 'a sale: every sales and GST total counts it');
  assert.equal(inv.kind, 'invoice');
  assert.ok(!('paymentMethod' in inv));
  assert.equal(inv.dueDate, '2026-12-12');
  assert.equal(inv.notes, '50% now');
  assert.equal(inv.customer.name, 'Test Customer A');
  for (const k of ['subtotalCents', 'gstCents', 'totalCents', 'gstRateBp', 'date', 'createdAt']) assert.equal(inv[k], asReceipt[k], k);
  assert.deepEqual(inv.lines, asReceipt.lines);
  assert.deepEqual(inv.payments, [{ ref: '', date: '2026-11-28', amountCents: 400, method: 'card', note: 'Down payment', at: now.toISOString() }]);
  assert.deepEqual(inv.history, []);
  assert.deepEqual(r.withTotals(inv), inv, 'stored values are what db.js recalculates');
  assert.deepEqual(r.buildInvoice({ ...input, downPayment: null }, settings, now).payments, [], 'no down payment: a pure credit sale');
});

test('summaryText', () => {
  const rec = { ...sample(), number: 'INV-0007' };
  const text = r.summaryText(rec);
  assert.match(text, /^Corner Shop\nReceipt INV-0007 \(19 Nov 2026\)/);
  assert.match(text, /2 x Rice 5lb: \$19\.98 \(zero-rated\)/);
  assert.match(text, /GST \(12\.5%\): \$0\.94/);
  assert.match(text, /Total: BZD \$28\.42/);
  assert.match(text, /Paid by: Cash/);
});

test('whatsappNumber adds Belize code to 7-digit numbers', () => {
  assert.equal(r.whatsappNumber('622-1234'), '5016221234');
  assert.equal(r.whatsappNumber('+501 622 1234'), '5016221234');
  assert.equal(r.whatsappNumber('00501 6221234'), '5016221234');
  assert.equal(r.whatsappNumber('+1 (305) 555-0100'), '13055550100');
  assert.equal(r.whatsappNumber(''), '');
  assert.equal(r.whatsappNumber('123'), '');
});

test('whatsappUrl encodes text', () => {
  assert.equal(r.whatsappUrl('6221234', 'a b\nc'), 'https://wa.me/5016221234?text=a%20b%0Ac');
  assert.equal(r.whatsappUrl('', 'hi'), 'https://wa.me/?text=hi');
});

test('pdfFileName', () => {
  assert.equal(r.pdfFileName({ number: 'INV-0001' }), 'INV-0001.pdf');
  assert.equal(r.pdfFileName({ number: 'A/B 1' }), 'A_B_1.pdf');
});

test('summaryText for an invoice: paid, balance due and due date instead of "Paid by"', () => {
  const now = new Date(2026, 10, 28, 9, 30);
  const inv = { ...r.buildInvoice({ customer: { name: 'Test Customer A', phone: '+501 000-0001' },
    lines: [{ description: 'Test Product F', qtyMilli: 1000, unitCents: 30000, zeroRated: true }],
    dueDate: '2026-12-12', notes: 'Pay by transfer', downPayment: { amountCents: 10000, method: 'cash' } }, settings, now), number: 'INV-0042' };
  const text = r.summaryText(inv);
  assert.match(text, /^Corner Shop\nInvoice INV-0042 \(28 Nov 2026\)/);
  assert.match(text, /Total: BZD \$300\.00\nPaid: \$100\.00\nBalance due: BZD \$200\.00\nDue date: 12 Dec 2026\n\nPay by transfer/);
  assert.doesNotMatch(text, /Paid by/);
  const paid = { ...inv, payments: [...inv.payments, { ref: 'INV-0042-P2', date: '2026-11-28', amountCents: 20000, method: 'transfer', note: '' }] };
  assert.match(r.summaryText(paid), /Balance due: \$0\.00 \(paid in full\)/);
  assert.doesNotMatch(r.summaryText(paid), /Due date/);
});

test('paymentText: one payment, the figures as they stood then, no items', () => {
  const inv = { number: 'INV-0042', totalCents: 30000, business: settings.business, voided: false };
  const f = { payment: { ref: 'INV-0042-P2', date: '2026-11-28', amountCents: 15000, method: 'transfer' }, number: 2, paidToDateCents: 25000, balanceAfterCents: 5000 };
  assert.equal(r.paymentText(inv, f), [
    'Corner Shop', 'Payment received INV-0042-P2 (28 Nov 2026)', 'For invoice INV-0042', '',
    'Amount paid: BZD $150.00 (Bank transfer)', 'Total paid to date: $250.00 of $300.00', 'Balance remaining: $50.00', 'GST TIN: 000123456',
  ].join('\n'));
  assert.match(r.paymentText(inv, { ...f, balanceAfterCents: 0 }), /Balance remaining: \$0\.00 \(paid in full\)/);
});
