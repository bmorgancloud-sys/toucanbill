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
