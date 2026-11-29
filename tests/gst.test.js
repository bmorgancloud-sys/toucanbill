// Settings > Charge GST (gstEnabled): GST-free new documents, records that keep their own GST, the one-time default,
// and the backup format 4 fields. Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const receipt = require('../js/receipt.js');
const quote = require('../js/quote.js');
const backup = require('../js/backup.js');
const summary = require('../js/summary.js');

const BUSINESS = { name: 'Test Store', address: '1 Test Street', phone: '+501 000-0000', email: '', gstTin: '000123456' };
const ON = { gstRateBp: 1250, business: BUSINESS, receiptFooter: 'Thanks!', gstEnabled: true };
const OFF = { ...ON, gstEnabled: false };
const NOW = new Date(2026, 10, 29, 10, 0);
const LINES = [
  { description: 'Test Product A', qtyMilli: 2000, unitCents: 1000, zeroRated: false },   // $20.00
  { description: 'Test Product B', qtyMilli: 1000, unitCents: 550, zeroRated: true },     // $5.50 zero-rated
];
const input = { customer: { name: 'Test Customer A', phone: '', tin: 'TIN-9', address: '' }, paymentMethod: 'cash', lines: LINES };

test('GST off: a new receipt charges no GST, total = sum of the items, zero-rated flags kept', () => {
  const r = receipt.buildReceipt(input, OFF, NOW);
  assert.equal(r.gstRateBp, 0);
  assert.equal(r.gstOff, true);
  assert.equal(r.gstCents, 0);
  assert.deepEqual(r.lines.map((l) => l.gstCents), [0, 0]);
  assert.equal(r.subtotalCents, 2550);
  assert.equal(r.totalCents, 2550);
  assert.deepEqual(r.lines.map((l) => l.zeroRated), [false, true], 'the stored flags are untouched');
  assert.equal(receipt.showsGst(r), false);
});

test('GST on (and a missing setting, as before the setting existed): exactly as today, no gstOff field', () => {
  for (const settings of [ON, { gstRateBp: 1250, business: BUSINESS, receiptFooter: 'Thanks!' }]) {
    const r = receipt.buildReceipt(input, settings, NOW);
    assert.equal(r.gstRateBp, 1250);
    assert.equal('gstOff' in r, false);
    assert.equal(r.gstCents, 250);
    assert.equal(r.totalCents, 2800);
    assert.equal(receipt.showsGst(r), true);
  }
});

test('invoices and quotes follow the setting too; withTotals keeps a GST-off record GST-free', () => {
  const inv = receipt.buildInvoice({ ...input, dueDate: '2026-12-13', notes: '', downPayment: null }, OFF, NOW);
  assert.equal(inv.gstOff, true);
  assert.equal(inv.totalCents, 2550);
  const q = quote.buildQuote({ ...input, validUntil: '2026-12-29', notes: '' }, OFF, NOW);
  assert.equal(q.gstOff, true);
  assert.equal(q.gstCents, 0);
  const again = receipt.withTotals(inv);
  assert.equal(again.gstOff, true);
  assert.equal(again.gstCents, 0);
  assert.equal(again.totalCents, 2550);
});

test('showsGst is decided by the record: old records and any record with GST show it', () => {
  const old = receipt.buildReceipt(input, ON, NOW);
  delete old.gstEnabled;
  assert.equal(receipt.showsGst(old), true, 'saved before the setting: shows GST');
  assert.equal(receipt.showsGst({ ...old, gstOff: true }), true, 'a record that charged GST always shows it');
  assert.equal(receipt.showsGst(receipt.buildReceipt(input, OFF, NOW)), false);
});

test('gstUsed: the one-time default is on only if a receipt, invoice or quote charged GST', () => {
  assert.equal(receipt.gstUsed([], []), false, 'new install');
  assert.equal(receipt.gstUsed(undefined, undefined), false);
  assert.equal(receipt.gstUsed([{ gstCents: 0 }, { gstCents: 0 }], [{ gstCents: 0 }]), false, 'only GST-free records');
  assert.equal(receipt.gstUsed([{ gstCents: 0 }], [{ gstCents: 13 }]), true, 'a quote with GST');
  assert.equal(receipt.gstUsed([{ gstCents: 13, voided: true }], []), true, 'any saved record counts, voided too');
});

test('WhatsApp text: GST-off records have no Subtotal/GST/TIN lines; old GST records keep them', () => {
  const off = { ...receipt.buildReceipt(input, OFF, NOW), number: 'INV-0002' };
  const text = receipt.summaryText(off);
  assert.doesNotMatch(text, /GST|Subtotal|zero-rated/i);
  assert.match(text, /Total: BZD \$25\.50/);
  const on = { ...receipt.buildReceipt(input, ON, NOW), number: 'INV-0001' };
  const t2 = receipt.summaryText(on);
  assert.match(t2, /GST \(12\.5%\): \$2\.50/);
  assert.match(t2, /GST TIN: 000123456/);
});

test('summary: GST-off sales are in the totals but make no "GST at 0%" row; summaryText can leave GST out', () => {
  const on = { id: 1, number: 'INV-0001', ...receipt.buildReceipt(input, ON, NOW) };
  const off = { id: 2, number: 'INV-0002', ...receipt.buildReceipt(input, OFF, NOW) };
  const s = summary.summarize([on, off]);
  assert.equal(s.totalCents, 2800 + 2550);
  assert.deepEqual(s.byRate.map((x) => x.gstRateBp), [1250]);
  const d = summary.daily([off], '2026-11-29');
  assert.doesNotMatch(summary.summaryText(d, 'Test Store', { gst: false }), /GST|Subtotal/);
  assert.match(summary.summaryText(d, 'Test Store'), /GST collected/);
});

function file(extra = {}) {
  const r = { id: 1, number: 'INV-0001', ...receipt.buildReceipt(input, OFF, NOW) };
  return backup.build({ settings: { business: BUSINESS, gstRateBp: 1250, gstEnabled: false, counter_receipt: 1 },
    products: [], customers: [], receipts: [r], quotes: [], ...extra }, NOW);
}

test('backup format 4: gstEnabled and gstOff travel with the file and are checked', () => {
  const f = file();
  assert.equal(f.schemaVersion, 4);
  assert.equal(f.settings.gstEnabled, false);
  const back = backup.parse(JSON.stringify(f));
  assert.equal(back.settings.gstEnabled, false);
  assert.equal(back.receipts[0].gstOff, true);
  assert.throws(() => backup.parse(JSON.stringify({ ...f, settings: { ...f.settings, gstEnabled: 'yes' } })), /Charge GST setting is damaged/);
  assert.throws(() => backup.parse(JSON.stringify({ ...f, receipts: [{ ...f.receipts[0], gstOff: false }] })), /INV-0001 is damaged/);
});

test('backup: format 3 files (no gstEnabled) still import', () => {
  const f = file();
  delete f.settings.gstEnabled;
  f.schemaVersion = 3;
  f.receipts = [{ id: 1, number: 'INV-0001', ...receipt.buildReceipt(input, ON, NOW) }];
  const back = backup.parse(JSON.stringify(f));
  assert.equal('gstEnabled' in back.settings, false, 'db.replaceAll decides it from the records');
  assert.equal(receipt.gstUsed(back.receipts, back.quotes), true);
});
