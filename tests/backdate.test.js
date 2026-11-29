// Back-dating a sale (receipt.js sale-date helpers). Run with: node --test tests/
// Belize time (UTC-6), so a late-evening sale is already the next day in UTC: any UTC slicing would show up here.
process.env.TZ = 'America/Belize';
const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../js/receipt.js');
const quote = require('../js/quote.js');

const settings = { gstRateBp: 1250, business: { name: 'Shop' }, receiptFooter: '' };
const input = (extra = {}) => ({
  customer: { name: 'Ana', phone: '' }, paymentMethod: 'cash',
  lines: [{ description: 'Soda', qtyMilli: 1000, unitCents: 250, zeroRated: false }], ...extra,
});
const NOW = new Date(2026, 10, 29, 15, 45); // 29 Nov 2026, 3:45 pm local
const dayOf = (iso) => r.localDay(new Date(iso));

test('limits: today - 60 days to today, local days', () => {
  assert.deepEqual(r.saleDayLimits(NOW), { min: '2026-09-30', max: '2026-11-29' });
  assert.equal(r.saleDayError('', NOW), '');
  assert.equal(r.saleDayError('2026-11-29', NOW), '');
  assert.equal(r.saleDayError('2026-09-30', NOW), '');                    // exactly 60 days back
  assert.match(r.saleDayError('2026-09-29', NOW), /up to 60 days \(back to 30 Sept? 2026\)/); // 61 days back
  assert.match(r.saleDayError('2026-11-30', NOW), /future/);             // tomorrow
  assert.match(r.saleDayError('2026-02-31', NOW), /Pick the date/);
  assert.match(r.saleDayError('nonsense', NOW), /Pick the date/);
});

test('default date is today: date and createdAt are the same moment (as before)', () => {
  const rec = r.buildReceipt(input(), settings, NOW);
  assert.equal(rec.date, NOW.toISOString());
  assert.equal(rec.createdAt, NOW.toISOString());
  assert.equal(r.isBackdated(rec), false);
  // Today picked explicitly is the same as the default.
  assert.equal(r.buildReceipt(input({ saleDay: '2026-11-29' }), settings, NOW).date, NOW.toISOString());
});

test('3 days ago saves with that sale date (local noon) and createdAt = now', () => {
  const rec = r.buildReceipt(input({ saleDay: '2026-11-26' }), settings, NOW);
  assert.equal(dayOf(rec.date), '2026-11-26');
  assert.equal(new Date(rec.date).getHours(), 12);
  assert.equal(rec.createdAt, NOW.toISOString());
  assert.equal(r.isBackdated(rec), true);
  assert.equal(rec.enteredAt, undefined); // no new field: createdAt already records the entry
});

test('61 days ago or tomorrow is refused by the builder too (never saved)', () => {
  assert.throws(() => r.buildReceipt(input({ saleDay: '2026-09-29' }), settings, NOW), /Not saved: You can back-date/);
  assert.throws(() => r.buildReceipt(input({ saleDay: '2026-11-30' }), settings, NOW), /Not saved: .*future/);
  assert.throws(() => r.buildInvoice(input({ saleDay: '2026-11-30', dueDate: '2026-12-14' }), settings, NOW), /future/);
});

test('near midnight: 11:50 PM, back-dated to yesterday, saves as yesterday (no UTC shift)', () => {
  const late = new Date(2026, 10, 29, 23, 50);
  assert.equal(late.toISOString().slice(0, 10), '2026-11-30'); // UTC is already tomorrow
  const rec = r.buildReceipt(input({ saleDay: '2026-11-28' }), settings, late);
  assert.equal(dayOf(rec.date), '2026-11-28');
  assert.equal(r.isBackdated(rec), true);
  // Today at 11:50 PM stays today, and is not back-dated.
  const today = r.buildReceipt(input({ saleDay: '2026-11-29' }), settings, late);
  assert.equal(dayOf(today.date), '2026-11-29');
  assert.equal(r.isBackdated(today), false);
  assert.deepEqual(r.saleDayLimits(late), { min: '2026-09-30', max: '2026-11-29' });
  assert.match(r.saleDayError('2026-11-30', late), /future/);
});

test('just after midnight: 12:05 AM, today is the new day', () => {
  const early = new Date(2026, 10, 30, 0, 5);
  assert.deepEqual(r.saleDayLimits(early), { min: '2026-10-01', max: '2026-11-30' });
  assert.equal(dayOf(r.buildReceipt(input({ saleDay: '2026-11-29' }), settings, early).date), '2026-11-29');
});

test('old records are never back-dated: createdAt === date, or missing', () => {
  const iso = '2026-11-02T23:30:00.000Z';
  assert.equal(r.isBackdated({ date: iso, createdAt: iso }), false);
  assert.equal(r.isBackdated({ date: iso }), false);
  assert.equal(r.isBackdated(null), false);
  assert.equal(r.isBackdated({ date: iso, createdAt: 'damaged' }), false);
});

test('earlier month and month name (local)', () => {
  assert.equal(r.inEarlierMonth('2026-10-31', NOW), true);
  assert.equal(r.inEarlierMonth('2026-11-01', NOW), false);
  assert.equal(r.inEarlierMonth('', NOW), false);
  assert.equal(r.monthName('2026-10-31', NOW), 'October');
  const jan = new Date(2027, 0, 10);
  assert.equal(r.inEarlierMonth('2026-12-20', jan), true);
  assert.equal(r.monthName('2026-12-20', jan), 'December 2026');
});

test('invoices and quotes take the sale date; editing a quote keeps its own dates', () => {
  const inv = r.buildInvoice(input({ saleDay: '2026-11-20', dueDate: '2026-12-04', paymentMethod: undefined }), settings, NOW);
  assert.equal(dayOf(inv.date), '2026-11-20');
  assert.equal(inv.createdAt, NOW.toISOString());
  const q = quote.buildQuote(input({ saleDay: '2026-11-25', validUntil: '2026-12-09' }), settings, NOW);
  assert.equal(dayOf(q.date), '2026-11-25');
  const later = new Date(2026, 11, 2, 9, 0);
  const edited = quote.buildQuote(input({ validUntil: '2026-12-09' }), settings, later, { ...q, id: 1, number: 'QT-0001' });
  assert.equal(edited.date, q.date);
  assert.equal(edited.createdAt, q.createdAt);
});

// ---- Step 2: invoices and payments ----
const calc = require('../js/calc.js');

test('a back-dated invoice: due date default = sale date + 14; the down payment carries the sale date', () => {
  // The editor sets dueDate = calc.defaultDueDate(sale date); 40 days ago + 14 is already past, so it is overdue.
  const sale = new Date(2026, 9, 20);                   // 20 Oct 2026
  assert.equal(calc.defaultDueDate(sale), '2026-11-03');
  const inv = r.buildInvoice(input({ saleDay: '2026-10-20', dueDate: calc.defaultDueDate(sale), paymentMethod: undefined,
    downPayment: { amountCents: 100, method: 'cash' } }), settings, NOW);
  assert.equal(dayOf(inv.date), '2026-10-20');
  assert.equal(inv.payments[0].date, '2026-10-20', 'down payment on the sale date');
  assert.equal(inv.payments[0].at, NOW.toISOString(), 'at = when entered');
  assert.equal(calc.validateInvoice(inv), null);
  assert.equal(calc.status(inv, NOW), 'overdue');
  // Not back-dated: the down payment is today, as before.
  const today = r.buildInvoice(input({ dueDate: '2026-12-13', paymentMethod: undefined, downPayment: { amountCents: 100, method: 'card' } }), settings, NOW);
  assert.equal(today.payments[0].date, '2026-11-29');
});

test('Record payment: today by default, back-dated up to 60 days, never before the invoice or in the future', () => {
  const inv = r.buildInvoice(input({ saleDay: '2026-11-10', dueDate: '2026-11-24', paymentMethod: undefined }), settings, NOW);
  assert.deepEqual(calc.paymentDayLimits(inv, NOW), { min: '2026-11-10', max: '2026-11-29' });
  const pay = (date) => calc.paymentProblem(inv, { amountCents: 100, method: 'cash', date }, NOW);
  assert.equal(pay('2026-11-29'), null);
  assert.equal(pay('2026-11-10'), null);
  assert.match(pay('2026-11-09').message, /before the invoice/);
  assert.equal(pay('2026-11-09').field, 'date');
  assert.match(pay('2026-11-30').message, /future/);
  assert.throws(() => calc.addPayment(inv, { amountCents: 100, method: 'cash', date: '2026-11-09' }, NOW), /before the invoice/);
  // An invoice older than 60 days (saved long ago): payments can still go back 60 days, no further.
  const old = { ...inv, date: new Date(2026, 6, 1, 12).toISOString() };
  assert.deepEqual(calc.paymentDayLimits(old, NOW), { min: '2026-09-30', max: '2026-11-29' });
  const p = calc.paymentProblem(old, { amountCents: 100, method: 'cash', date: '2026-09-29' }, NOW);
  assert.equal(p.field, 'date');
  assert.match(p.message, /up to 60 days/);
  assert.equal(calc.paymentProblem(old, { amountCents: 100, method: 'cash', date: '2026-09-30' }, NOW), null);
  // Saved payments older than that stay valid (validateInvoice has no 60-day limit), so old data and backups still load.
  const withOld = { ...old, payments: [{ ref: 'INV-0001-P1', date: '2026-07-15', amountCents: 100, method: 'cash', note: '', at: 'x' }], number: 'INV-0001' };
  assert.equal(calc.validateInvoice(withOld), null);
});

// ---- Step 3: where back-dated records land ----
const summary = require('../js/summary.js');
const stats = require('../js/stats.js');
const backup = require('../js/backup.js');

/** A today receipt and one back-dated to 31 Oct (entered today, 29 Nov), as db.saveNewDocument would number them. */
function twoSales() {
  const today = { ...r.buildReceipt(input(), settings, NOW), id: 1, number: 'INV-0001' };
  const back = { ...r.buildReceipt(input({ saleDay: '2026-10-31',
    lines: [{ description: 'Rice', qtyMilli: 1000, unitCents: 1000, zeroRated: false }] }), settings, NOW), id: 2, number: 'INV-0002' };
  return { today, back };
}

test('Daily summary: a back-dated sale counts on its sale date, not on the day it was entered', () => {
  const { today, back } = twoSales();
  const all = [today, back];
  const nov29 = summary.daily(all, '2026-11-29');
  assert.equal(nov29.count, 1);
  assert.deepEqual(nov29.receipts.map((x) => x.number), ['INV-0001']);
  const oct31 = summary.daily(all, '2026-10-31');
  assert.equal(oct31.count, 1);
  assert.equal(oct31.totalCents, back.totalCents);
  assert.equal(oct31.gstCents, 125);
});

test("GST summary: a back-dated sale is in its sale month's total, not this month's", () => {
  const { today, back } = twoSales();
  const oct = stats.gstSummary([today, back], '2026-10');
  const nov = stats.gstSummary([today, back], '2026-11');
  assert.deepEqual(oct.rows.map((x) => [x.number, x.date]), [['INV-0002', '2026-10-31']]);
  assert.equal(oct.gstCents, 125);
  assert.deepEqual(nov.rows.map((x) => x.number), ['INV-0001']);
  assert.equal(nov.gstCents, today.gstCents);
});

test('display: date only + "Entered 29 Nov" for a back-dated record; old and today records unchanged', () => {
  const { today, back } = twoSales();
  assert.equal(r.saleDateText(back), r.formatDate(back.date));
  assert.equal(r.enteredText(back), 'Entered 29 Nov');
  assert.match(r.enteredText(back, { long: true }), /^Entered 29 Nov 2026, 3:45 pm$/);
  assert.equal(r.saleDateText(today), r.formatDateTime(today.date));
  assert.equal(r.enteredText(today), '');
  const old = { date: '2026-03-02T15:00:00.000Z', createdAt: '2026-03-02T15:00:00.000Z' };
  assert.equal(r.enteredText(old), '');
  assert.equal(r.enteredText({ date: old.date }), '');
});

test('the WhatsApp text shows the sale date only', () => {
  const { back } = twoSales();
  const text = r.summaryText(back);
  assert.match(text, /31 Oct 2026/);
  assert.doesNotMatch(text, /Entered|Back-dated|29 Nov/);
});

test('backup round trip keeps createdAt; a backup without createdAt imports fine and reads as not back-dated', () => {
  const { today, back } = twoSales();
  const old = { id: 3, number: 'INV-0003', type: 'receipt', date: '2026-08-01T15:00:00.000Z', customer: { name: '' },
    paymentMethod: 'cash', lines: [{ description: 'Old', qtyMilli: 1000, unitCents: 100, zeroRated: false, netCents: 100, gstCents: 13 }],
    gstRateBp: 1250, subtotalCents: 100, taxableCents: 100, zeroRatedCents: 0, gstCents: 13, totalCents: 113, business: {}, footer: '' };
  const dump = { settings: { business: { name: 'Test Store' }, gstRateBp: 1250, counter_receipt: 3, counter_quote: 0 },
    products: [], customers: [], receipts: [today, back, old], quotes: [] };
  const parsed = backup.parse(JSON.stringify(backup.build(dump, NOW)));
  const byNum = Object.fromEntries(parsed.receipts.map((x) => [x.number, x]));
  assert.deepEqual(byNum['INV-0002'], back, 'back-dated record unchanged, createdAt kept');
  assert.equal(r.isBackdated(byNum['INV-0002']), true);
  assert.deepEqual(byNum['INV-0003'], old, 'record without createdAt unchanged');
  assert.equal(r.isBackdated(byNum['INV-0003']), false);
});
