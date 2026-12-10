// Run with: node --test tests/
// Customer statements (js/statement.js). Every figure below is worked out by hand in the comments.
const test = require('node:test');
const assert = require('node:assert/strict');
const statement = require('../js/statement.js');
const receipt = require('../js/receipt.js');
const calc = require('../js/calc.js');

const settings = { gstRateBp: 1250, business: { name: 'Test Store', address: '', phone: '', email: '', gstTin: '' }, receiptFooter: '' };
const NOW = new Date(2026, 11, 9, 10, 0);   // Wed 9 Dec 2026, 10:00
const on = (m, d, h = 10) => new Date(2026, m - 1, d, h, 0);
const ANA = { id: 1, name: 'Test Customer A', phone: '+501 000-0001' };

let nextId = 1;
/** An invoice as the app saves it (zero-rated, so its total is the price), with payments [{ day, cents, method }]. */
function invoice(number, date, due, cents, { name = ANA.name, phone = ANA.phone, down = null, payments = [], voided = false } = {}) {
  const inv = receipt.buildInvoice({
    customer: { name, phone },
    lines: [{ description: 'Test Product F', qtyMilli: 1000, unitCents: cents, zeroRated: true }],
    dueDate: due, notes: '', downPayment: down,
  }, settings, date);
  const all = inv.payments.concat(payments.map((p) => ({ date: p.day, amountCents: p.cents, method: p.method || 'cash', note: '', at: date.toISOString() })));
  return { ...inv, id: nextId++, number, voided: voided || undefined, payments: all.map((p, i) => ({ ...p, ref: number + '-P' + (i + 1) })) };
}

const A = invoice('INV-0001', on(10, 20), '2026-11-03', 30000, { down: { amountCents: 10000, method: 'cash' },
  payments: [{ day: '2026-11-10', cents: 5000, method: 'transfer' }] });
const B = invoice('INV-0002', on(11, 15), '2026-11-29', 20000, { payments: [{ day: '2026-12-03', cents: 8000, method: 'ekyash' }] });
const C = invoice('INV-0003', on(12, 2), '2026-12-16', 15000, { down: { amountCents: 5000, method: 'cash' } });
const D = invoice('INV-0004', on(11, 20), '2026-12-04', 99900, { voided: true });                       // void: never counted
const E = invoice('INV-0005', on(12, 1), '2026-12-15', 70000, { name: 'Test Customer B', phone: '+501 000-0002' });   // someone else
const F = invoice('INV-0006', on(12, 5), '2026-12-19', 4000, { name: '  test customer a ', phone: '' });   // name only: joins Ana
const R = { ...receipt.buildReceipt({ customer: { name: ANA.name, phone: '0000001' }, paymentMethod: 'cash',
  lines: [{ description: 'Test Product B', qtyMilli: 1000, unitCents: 2500, zeroRated: true }] }, settings, on(12, 4)), id: nextId++, number: 'INV-0007' };
const ALL = [E, R, C, A, F, D, B];

test('period: This month is the 1st to today, Last month the whole month, Custom checked', () => {
  assert.deepEqual(statement.period('this-month', NOW), { from: '2026-12-01', to: '2026-12-09' });
  assert.deepEqual(statement.period('last-month', NOW), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(statement.period('last-month', new Date(2027, 0, 5)), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(statement.period('custom', NOW, '2026-10-01', '2026-12-09'), { from: '2026-10-01', to: '2026-12-09' });
  assert.match(statement.period('custom', NOW, '2026-12-09', '2026-12-01').error, /From date is after the To date/);
  assert.match(statement.period('custom', NOW, '', '2026-12-01').error, /Pick a From and a To date/);
  assert.equal(statement.periodText({ from: '2026-12-01', to: '2026-12-09' }), '01 Dec 2026 to 09 Dec 2026');
  assert.equal(statement.periodText({ from: '2026-12-01', to: '2026-12-01' }), '01 Dec 2026');
});

test('matched like "Owes $X": phone first (any format), a name-only invoice joins; void, receipts and others left out', () => {
  assert.deepEqual(statement.recordsFor(ALL, ANA).map((r) => r.number), ['INV-0001', 'INV-0002', 'INV-0003', 'INV-0006']);
  assert.deepEqual(statement.recordsFor(ALL, ANA, { includeReceipts: true }).map((r) => r.number),
    ['INV-0001', 'INV-0002', 'INV-0003', 'INV-0007', 'INV-0006']);
  assert.deepEqual(statement.recordsFor(ALL, { name: 'TEST CUSTOMER A', phone: '' }).map((r) => r.number),
    ['INV-0001', 'INV-0002', 'INV-0003', 'INV-0006'], 'a saved customer with no phone: by name');
  assert.deepEqual(statement.recordsFor(ALL, { name: 'Test Customer B', phone: '501-000-0002' }).map((r) => r.number), ['INV-0005']);
  assert.deepEqual(statement.recordsFor(ALL, { name: 'Nobody', phone: '' }), []);
  assert.deepEqual(statement.recordsFor(ALL, { name: '', phone: '' }), []);
});

test('This month: opening balance, invoice and payment lines with a running balance, overdue and aging', () => {
  const s = statement.build(ALL, ANA, statement.period('this-month', NOW));
  // Opening (before 1 Dec): A 300 - 100 - 50 = 150, B 200 -> 350.
  assert.equal(s.openingCents, 35000);
  assert.deepEqual(s.lines.map((l) => [l.day, l.kind, l.ref, l.chargeCents, l.creditCents, l.balanceCents]), [
    ['2026-12-02', 'invoice', 'INV-0003', 15000, 0, 50000],
    ['2026-12-02', 'payment', 'INV-0003-P1', 0, 5000, 45000],     // the down payment, after its invoice
    ['2026-12-03', 'payment', 'INV-0002-P1', 0, 8000, 37000],
    ['2026-12-05', 'invoice', 'INV-0006', 4000, 0, 41000],
  ]);
  assert.equal(s.lines[0].text, 'Invoice INV-0003 (due 16 Dec 2026)');
  assert.equal(s.lines[1].text, 'Down payment INV-0003-P1 (Cash)');
  assert.equal(s.lines[2].text, 'Payment INV-0002-P1 (E-Kyash)');
  assert.equal(s.chargesCents, 19000);
  assert.equal(s.creditsCents, 13000);
  assert.equal(s.closingCents, 41000);   // 350 + 190 - 130
  // As of 9 Dec: A owes 150, 36 days late; B owes 120, 10 days late; C owes 100 and F 40, not yet due.
  assert.equal(s.overdueCents, 27000);
  assert.deepEqual(s.aging, { currentCents: 14000, d1to30Cents: 12000, d31to60Cents: 15000, d60plusCents: 0 });
  assert.equal(Object.values(s.aging).reduce((a, b) => a + b, 0), s.closingCents, 'aging adds up to the closing balance');
  assert.equal(s.empty, false);
  // Same as "Owes $X" on Customers today.
  assert.equal(calc.balanceFor(ANA, calc.customerBalances(ALL, NOW)).owedCents, s.closingCents);
});

test('Last month: payments before the start are in the opening balance; overdue as of the period end', () => {
  const s = statement.build(ALL, ANA, statement.period('last-month', NOW));
  assert.equal(s.openingCents, 20000);   // A 300 - the 100 down payment on 20 Oct
  assert.deepEqual(s.lines.map((l) => [l.day, l.ref, l.balanceCents]), [
    ['2026-11-10', 'INV-0001-P2', 15000],
    ['2026-11-15', 'INV-0002', 35000],
  ]);
  assert.equal(s.closingCents, 35000);
  assert.equal(s.lines[0].text, 'Payment INV-0001-P2 (Bank transfer)');
  // As of 30 Nov: A (due 3 Nov) owes 150, B (due 29 Nov) owes 200; the Dec payment is not counted yet.
  assert.equal(s.overdueCents, 35000);
  assert.deepEqual(s.aging, { currentCents: 0, d1to30Cents: 35000, d31to60Cents: 0, d60plusCents: 0 });
});

test('due on the period end is not overdue yet; 60+ days', () => {
  const s = statement.build(ALL, ANA, { from: '2026-11-01', to: '2026-11-29' });
  assert.equal(s.overdueCents, 15000, 'B is due that day: current');
  assert.equal(s.aging.currentCents, 20000);
  const late = statement.build(ALL, ANA, { from: '2027-01-01', to: '2027-01-31' });
  assert.equal(late.aging.d60plusCents, 27000, 'on 31 Jan: A (due 3 Nov) 89 days late owes 150, B (due 29 Nov) 63 days late owes 120');
  assert.equal(late.aging.d31to60Cents, 14000, 'C (due 16 Dec, 46 days) and F (due 19 Dec, 43 days)');
  assert.equal(late.lines.length, 0);
  assert.equal(late.openingCents, 41000);
  assert.equal(late.empty, false, 'no activity but money owed: still a statement');
});

test('receipts toggle: each receipt is a charge and its payment, net zero', () => {
  const plain = statement.build(ALL, ANA, statement.period('this-month', NOW));
  const s = statement.build(ALL, ANA, { ...statement.period('this-month', NOW), includeReceipts: true });
  const rows = s.lines.filter((l) => l.ref === 'INV-0007');
  assert.deepEqual(rows.map((l) => [l.kind, l.chargeCents, l.creditCents, l.text]),
    [['sale', 2500, 0, 'Receipt INV-0007'], ['sale-payment', 0, 2500, 'Paid at sale (Cash)']]);
  assert.equal(s.closingCents, plain.closingCents);
  assert.equal(s.chargesCents, plain.chargesCents + 2500);
  assert.deepEqual(s.aging, plain.aging);
});

test('no activity and nothing owed: empty; void invoices never count', () => {
  const s = statement.build(ALL, { name: 'Test Customer Z', phone: '' }, statement.period('this-month', NOW));
  assert.equal(s.empty, true);
  assert.deepEqual([s.openingCents, s.closingCents, s.lines.length], [0, 0, 0]);
  const onlyVoid = statement.build([D], ANA, { from: '2026-11-01', to: '2026-12-31' });
  assert.equal(onlyVoid.empty, true);
  const paidUp = statement.build([A], ANA, { from: '2027-01-01', to: '2027-01-31' });
  assert.equal(paidUp.closingCents, 15000);
});

test('file name and WhatsApp text', () => {
  const s = statement.build(ALL, ANA, statement.period('this-month', NOW));
  assert.equal(statement.fileName(s), 'Statement-Test-Customer-A-2026-12.pdf');
  assert.equal(statement.fileName({ ...s, customer: { name: 'José / Ñandú & Co.' } }), 'Statement-Jose-Nandu-Co-2026-12.pdf');
  assert.equal(statement.fileName({ ...s, customer: { name: '' } }), 'Statement-Customer-2026-12.pdf');
  assert.equal(statement.text(s, { businessName: 'Test Store', instructions: 'Pay at the shop' }), [
    'Hi Test, here is your statement from Test Store.', 'Period: 01 Dec 2026 to 09 Dec 2026', '',
    'Opening balance: $350.00', 'Invoices: $190.00', 'Payments: $130.00', 'Closing balance: BZD $410.00', 'Overdue: $270.00',
    '', 'How to pay:', 'Pay at the shop', '', 'Thank you!'].join('\n'));
});
