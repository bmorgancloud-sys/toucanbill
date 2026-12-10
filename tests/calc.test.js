// Run with: node --test tests/
// Invoice and payment rules (js/calc.js): credit sales and down payments.
const test = require('node:test');
const assert = require('node:assert/strict');
const calc = require('../js/calc.js');
const receipt = require('../js/receipt.js');
const summary = require('../js/summary.js');
const stats = require('../js/stats.js');

const settings = {
  gstRateBp: 1250,
  business: { name: 'Test Store', address: '1 Test Street', phone: '+501 000-0000', email: '', gstTin: '000000000' },
  receiptFooter: '',
};
const NOW = new Date(2026, 10, 28, 10, 0);   // Sat 28 Nov 2026, 10:00
const at = (d, h = 10) => new Date(2026, 10, d, h, 0);   // a moment in November 2026

/** A saved invoice, built the way the app builds it and numbered the way db.js numbers it. Zero-rated, so total = price. */
function invoice({ totalCents = 30000, down = null, due = '2026-12-12', name = 'Test Customer A', phone = '+501 000-0001',
  date = NOW, number = 'INV-0042', id = 1, lines = null } = {}) {
  const inv = receipt.buildInvoice({
    customer: { name, phone },
    lines: lines || [{ description: 'Test Product F', qtyMilli: 1000, unitCents: totalCents, zeroRated: true }],
    dueDate: due, notes: '', downPayment: down,
  }, settings, date);
  return { ...inv, id, number, payments: inv.payments.map((p, i) => ({ ...p, ref: number + '-P' + (i + 1) })) };
}
const pay = (amountCents, extra = {}) => ({ amountCents, method: 'cash', date: '2026-11-28', ...extra });
const deepFreeze = (o) => { Object.values(o).forEach((v) => { if (v && typeof v === 'object') deepFreeze(v); }); return Object.freeze(o); };

test('records saved before invoices (no kind) are receipts, paid in full, and are never changed', () => {
  const old = receipt.buildReceipt({ customer: { name: 'Ana', phone: '' }, paymentMethod: 'card',
    lines: [{ description: 'Soda', qtyMilli: 2000, unitCents: 250, zeroRated: false }] }, settings, at(3));
  assert.equal(old.kind, undefined);
  deepFreeze(old);   // any write would throw in strict mode
  assert.equal(calc.kindOf(old), 'receipt');
  assert.equal(calc.isInvoice(old), false);
  assert.equal(calc.amountPaid(old), old.totalCents);
  assert.equal(calc.balance(old), 0);
  assert.equal(calc.status(old, NOW), 'paid');
  assert.equal(calc.daysOverdue(old, NOW), 0);
  assert.deepEqual(calc.customerBalances([old], NOW), []);
  assert.equal(calc.status({ ...old, voided: true }, NOW), 'void');
  assert.equal(calc.kindOf({ ...old, kind: 'receipt' }), 'receipt');
  assert.match(calc.validatePayment(old, pay(100), NOW), /Receipts are paid in full/);
});

test('balance = total - payments in cents: three payments of 33.33 on 100.00 leave 0.01', () => {
  let inv = invoice({ totalCents: 10000 });
  for (let i = 0; i < 3; i++) inv = calc.addPayment(inv, pay(3333), NOW);
  assert.equal(calc.amountPaid(inv), 9999);
  assert.equal(calc.balance(inv), 1);
  assert.equal(calc.status(inv, NOW), 'partial');
  assert.equal(calc.validatePayment(inv, pay(2), NOW), "That's more than the balance of $0.01.");
  inv = calc.addPayment(inv, pay(1), NOW);
  assert.equal(calc.balance(inv), 0);
  assert.equal(calc.status(inv, NOW), 'paid');
  assert.equal(calc.validatePayment(inv, pay(1), NOW), 'This invoice is already paid.');
});

test('the total includes GST like a receipt; the balance works from that total', () => {
  const inv = invoice({ down: { amountCents: 10000, method: 'transfer' },
    lines: [{ description: 'Test Product D', qtyMilli: 12000, unitCents: 2500, zeroRated: false }] });   // 300.00 + 12.5%
  assert.equal(inv.subtotalCents, 30000);
  assert.equal(inv.gstCents, 3750);
  assert.equal(inv.totalCents, 33750);
  assert.equal(calc.balance(inv), 23750);
  assert.equal(calc.status(inv, NOW), 'partial');
});

test('a payment must be more than 0 and no more than the balance; the down payment no more than the total', () => {
  const inv = invoice({ totalCents: 30000 });
  assert.equal(calc.validatePayment(inv, pay(30000), NOW), null);
  assert.equal(calc.validatePayment(inv, pay(30001), NOW), "That's more than the balance of $300.00.");
  assert.equal(calc.validatePayment(inv, pay(30001), NOW, { downPayment: true }), "The down payment can't be more than the total of $300.00.");
  for (const bad of [0, -500, 12.5, '100', null, undefined]) {
    assert.equal(calc.validatePayment(inv, pay(bad), NOW), 'Enter an amount more than $0.00.', String(bad));
  }
  assert.equal(calc.validatePayment(inv, pay(100, { method: 'bitcoin' }), NOW), 'Choose how it was paid.');
  assert.equal(calc.validatePayment(inv, pay(100, { method: undefined }), NOW), 'Choose how it was paid.');
  for (const m of ['cash', 'card', 'transfer']) assert.equal(calc.validatePayment(inv, pay(100, { method: m }), NOW), null);
  assert.equal(calc.validatePayment(inv, pay(100, { date: '' }), NOW), 'Enter the date it was paid.');
  assert.equal(calc.validatePayment(inv, pay(100, { date: '2026-11-27' }), NOW), "The payment can't be dated before the invoice (28 Nov 2026).");
  assert.equal(calc.validatePayment(inv, pay(100, { date: '2026-11-29' }), NOW), "The payment can't be dated in the future.");
  // A refused payment throws "Not saved" and changes nothing; an accepted one returns a new record.
  assert.throws(() => calc.addPayment(inv, pay(30001), NOW), /^Error: Not saved: That's more than the balance of \$300\.00\.$/);
  const after = calc.addPayment(deepFreeze(invoice()), pay(5000, { note: ' first ' }), NOW);
  assert.deepEqual(after.payments, [{ ref: 'INV-0042-P1', date: '2026-11-28', amountCents: 5000, method: 'cash', note: 'first', at: NOW.toISOString() }]);
});

test('status is void, paid, overdue, partial or unpaid, in that order; due today is not overdue', () => {
  const unpaid = invoice({ due: '2026-11-28' });                                   // due today
  assert.equal(calc.status(unpaid, NOW), 'unpaid');
  assert.equal(calc.daysOverdue(unpaid, NOW), 0);
  assert.equal(calc.status(unpaid, new Date(2026, 10, 28, 23, 59)), 'unpaid', 'still due today at 23:59');
  assert.equal(calc.status(unpaid, new Date(2026, 10, 29, 0, 0)), 'overdue', 'overdue from the next day');
  assert.equal(calc.daysOverdue(unpaid, new Date(2026, 10, 29, 0, 0)), 1);
  assert.equal(calc.daysOverdue(unpaid, new Date(2026, 11, 8, 15, 0)), 10);

  const partial = calc.addPayment(invoice({ due: '2026-11-28' }), pay(100), NOW);
  assert.equal(calc.status(partial, NOW), 'partial');
  assert.equal(calc.status(partial, new Date(2026, 11, 1)), 'overdue', 'part paid and past due is overdue');

  const paid = calc.addPayment(invoice({ due: '2026-11-28' }), pay(30000), NOW);
  assert.equal(calc.status(paid, new Date(2027, 0, 1)), 'paid', 'a paid invoice is never overdue');
  assert.equal(calc.daysOverdue(paid, new Date(2027, 0, 1)), 0);

  assert.equal(calc.status({ ...unpaid, voided: true }, new Date(2027, 0, 1)), 'void', 'void wins over overdue');
  assert.equal(calc.status({ ...paid, voided: true }, NOW), 'void', 'void wins over paid');
});

test('the due date defaults to 14 days later and can never be before the invoice date', () => {
  assert.equal(calc.DUE_DAYS, 14);
  assert.equal(calc.defaultDueDate(NOW), '2026-12-12');
  assert.equal(calc.defaultDueDate(new Date(2026, 11, 25, 18, 0)), '2027-01-08', 'across the new year');
  assert.equal(calc.validateDueDate(NOW, '2026-11-28'), null, 'the same day is fine');
  assert.equal(calc.validateDueDate(NOW.toISOString(), '2026-12-12'), null);
  assert.equal(calc.validateDueDate(NOW, '2026-11-27'), "The due date can't be before the invoice date.");
  assert.equal(calc.validateDueDate(NOW, ''), 'Enter a due date.');
  assert.equal(calc.validateDueDate(NOW, '2026-02-30'), 'Enter a due date.');
});

test('an invoice needs a customer name (a missing phone is only a warning) and payments within the total', () => {
  assert.equal(calc.validateInvoice(invoice()), null);
  assert.equal(calc.validateInvoice(invoice({ name: '  ' })), "Enter the customer's name: an invoice has to say who owes the money.");
  assert.equal(calc.validateInvoice(invoice({ phone: '' })), null, 'no phone is allowed...');
  assert.equal(calc.needsPhone({ name: 'X', phone: '' }), true, '...but flagged');
  assert.equal(calc.needsPhone({ name: 'X', phone: '12' }), true, 'a number WhatsApp cannot use is flagged too');
  assert.equal(calc.needsPhone({ name: 'X', phone: '622-1234' }), false);
  assert.equal(calc.validateInvoice(invoice({ due: '2026-11-01' })), "The due date can't be before the invoice date.");
  assert.equal(calc.validateInvoice(invoice({ down: { amountCents: 30001, method: 'cash' } })), 'The payments add up to more than the invoice total.');
  assert.equal(calc.validateInvoice(invoice({ down: { amountCents: 0, method: 'cash' } })), 'A payment must be more than $0.00.');
  assert.equal(calc.validateInvoice(invoice({ down: { amountCents: 100, method: '' } })), 'A payment has no valid method (cash, card, transfer, cheque, digiwallet, ekyash, other).');
  const two = calc.addPayment(invoice(), pay(100), NOW);
  assert.equal(calc.validateInvoice({ ...two, payments: [two.payments[0], two.payments[0]] }), 'Two payments share the reference INV-0042-P1.');
  assert.equal(calc.validateInvoice({ ...two, payments: [{ ...two.payments[0], date: '2026-11-01' }] }), 'A payment is dated before the invoice.');
  assert.equal(calc.validateInvoice({ ...two, payments: 'x' }), 'The payments list is damaged.');
  assert.equal(calc.validateInvoice(invoice({ down: { amountCents: 30000, method: 'card' } })), null, 'paying it all up front is fine');
});

test('payment references are INV-0042-P1, -P2...; never reused after an undo', () => {
  let inv = invoice({ down: { amountCents: 5000, method: 'cash' } });
  assert.deepEqual(inv.payments.map((p) => p.ref), ['INV-0042-P1']);
  assert.equal(calc.nextPaymentRef(inv), 'INV-0042-P2');
  inv = calc.addPayment(inv, pay(1000), NOW);
  assert.equal(inv.payments[1].ref, 'INV-0042-P2');
  inv = calc.removeLastPayment(inv, NOW);
  assert.equal(calc.nextPaymentRef(inv), 'INV-0042-P3', 'P2 may already have been shared');
  inv = calc.addPayment(inv, pay(2000), NOW);
  assert.deepEqual(inv.payments.map((p) => p.ref), ['INV-0042-P1', 'INV-0042-P3']);
  assert.equal(calc.nextPaymentRef({ number: 'SHOP-P0007', payments: [] }), 'SHOP-P0007-P1', 'a prefix ending in P is fine');
});

test('undo removes only the most recent payment and logs it in the history', () => {
  const later = new Date(2026, 10, 28, 16, 0);
  let inv = calc.addPayment(invoice(), pay(10000), NOW);
  inv = calc.addPayment(inv, pay(20000, { method: 'transfer' }), NOW);
  assert.equal(calc.status(inv, NOW), 'paid');
  const before = deepFreeze(inv);
  const undone = calc.removeLastPayment(before, later);
  assert.deepEqual(undone.payments.map((p) => p.ref), ['INV-0042-P1']);
  assert.deepEqual(undone.history, [{ at: later.toISOString(), action: 'payment-removed', payment: before.payments[1] }]);
  assert.equal(calc.status(undone, NOW), 'partial');
  assert.equal(calc.balance(undone), 20000);
  const none = calc.removeLastPayment(undone, later);
  assert.equal(none.payments.length, 0);
  assert.equal(none.history.length, 2, 'both removals are kept');
  assert.equal(calc.status(none, NOW), 'unpaid');
  assert.throws(() => calc.removeLastPayment(none, later), /Not saved: this invoice has no payments to remove/);
  assert.throws(() => calc.removeLastPayment({ ...inv, voided: true }, later), /void/);
});

test('any payment can be deleted: logged in the history, balance and status recomputed, ref never reused', () => {
  const later = new Date(2026, 10, 28, 16, 0);
  let inv = invoice({ down: { amountCents: 5000, method: 'cash' } });                  // P1 down payment
  inv = calc.addPayment(inv, pay(10000, { method: 'cheque' }), NOW);                  // P2
  inv = calc.addPayment(inv, pay(15000, { method: 'ekyash' }), NOW);                  // P3: paid in full
  assert.equal(calc.status(inv, NOW), 'paid');
  const before = deepFreeze(inv);
  const out = calc.removePayment(before, 'INV-0042-P2', later);
  assert.deepEqual(out.payments.map((p) => p.ref), ['INV-0042-P1', 'INV-0042-P3']);
  assert.deepEqual(out.history, [{ at: later.toISOString(), action: 'payment-removed', payment: before.payments[1] }]);
  assert.equal(calc.balance(out), 10000);
  assert.equal(calc.status(out, NOW), 'partial');
  assert.equal(calc.nextPaymentRef(out), 'INV-0042-P4');
  assert.equal(calc.paymentFigures(out, 'INV-0042-P3').paidToDateCents, 20000, 'later receipts recount without it');
  const noDown = calc.removePayment(out, 'INV-0042-P1', later);
  assert.deepEqual(noDown.payments.map((p) => p.ref), ['INV-0042-P3'], 'the down payment can go too');
  assert.equal(calc.validateInvoice(noDown), null);
  assert.throws(() => calc.removePayment(out, 'INV-0042-P2', later), /Not saved: that payment is not on this invoice/);
  assert.throws(() => calc.removePayment({ ...inv, voided: true }, 'INV-0042-P1', later), /void/);
  assert.throws(() => calc.removePayment(invoice(), 'INV-0042-P1', later), /no payments to remove/);
});

test('invoice payments take the new methods; receipts keep cash, card and transfer', () => {
  for (const method of ['cash', 'card', 'transfer', 'cheque', 'digiwallet', 'ekyash', 'other']) {
    const inv = calc.addPayment(invoice(), pay(100, { method }), NOW);
    assert.equal(inv.payments[0].method, method);
    assert.equal(calc.validateInvoice(inv), null);
  }
  assert.equal(calc.validatePayment(invoice(), pay(100, { method: 'bitcoin' }), NOW), 'Choose how it was paid.');
  assert.deepEqual(receipt.PAYMENT_METHODS.map((m) => m.id), ['cash', 'card', 'transfer']);
  assert.equal(receipt.payLabel('transfer'), 'Bank transfer');
  assert.equal(receipt.paymentLabel('transfer'), 'Transfer', 'receipts still say Transfer');
  assert.equal(receipt.payLabel('ekyash'), 'E-Kyash');
  assert.equal(receipt.paymentLabel('digiwallet'), 'DigiWallet');
  const down = invoice({ down: { amountCents: 1000, method: 'digiwallet' } });
  assert.equal(calc.validateInvoice(down), null, 'a down payment can use them too');
  // Daily summary: a new method gets its own drawer row after cash, card and transfer; still not a sale.
  const paid = calc.addPayment(invoice({ date: at(20), due: '2026-12-04' }), pay(2500, { method: 'cheque' }), NOW);
  const d = summary.drawer([paid], { from: new Date(2026, 10, 28), to: new Date(2026, 10, 29) });
  assert.deepEqual(d.byMethod.map((m) => m.label), ['Cash', 'Card', 'Transfer', 'Cheque']);
  assert.equal(d.byMethod[3].totalCents, 2500);
  assert.equal(d.salesCents, 0, 'a payment is not a sale');
  assert.equal(d.receivedCents, 2500);
});

test('once anything is paid, items, total and customer are locked; due date, notes and phone stay editable', () => {
  const later = new Date(2026, 10, 29, 9, 0);
  const lines = [{ description: 'Test Product A', qtyMilli: 2000, unitCents: 350, zeroRated: false }];
  // Unpaid: everything can change; the totals are recalculated.
  const open = invoice();
  assert.equal(calc.canEditLines(open), true);
  const edited = calc.editInvoice(open, { lines, customer: { name: 'Test Customer B', phone: '+501 000-0002' } }, later);
  assert.equal(edited.totalCents, 788);   // 7.00 + 12.5% GST (0.875 -> 0.88)
  assert.equal(edited.customer.name, 'Test Customer B');
  assert.deepEqual(edited.history, [{ at: later.toISOString(), action: 'edited', changes: { customer: ['Test Customer A', 'Test Customer B'], total: [30000, 788] } }]);
  // Paid something: locked.
  const paid = calc.addPayment(open, pay(100), NOW);
  assert.equal(calc.canEditLines(paid), false);
  assert.throws(() => calc.editInvoice(paid, { lines }, later), /locked\. Void it and issue a new one/);
  assert.throws(() => calc.editInvoice(paid, { customer: { name: 'Someone else' } }, later), /locked/);
  const ok = calc.editInvoice(paid, { dueDate: '2026-12-31', notes: ' Pay at the shop ', phone: '+501 000-0009' }, later);
  assert.equal(ok.dueDate, '2026-12-31');
  assert.equal(ok.notes, 'Pay at the shop');
  assert.equal(ok.customer.phone, '+501 000-0009');
  assert.equal(ok.totalCents, paid.totalCents);
  assert.deepEqual(ok.history.at(-1).changes, { dueDate: ['2026-12-12', '2026-12-31'], notes: ['', 'Pay at the shop'], phone: ['+501 000-0001', '+501 000-0009'] });
  assert.throws(() => calc.editInvoice(paid, { dueDate: '2026-11-01' }, later), /due date can't be before the invoice date/);
  assert.equal(calc.editInvoice(paid, { dueDate: paid.dueDate, notes: '' }, later), paid, 'nothing changed: same record, no history');
  assert.throws(() => calc.editInvoice({ ...paid, voided: true }, { notes: 'x' }, later), /void/);
});

test('void: no payments, no undo, and nothing owed', () => {
  const inv = { ...calc.addPayment(invoice({ due: '2026-11-01', date: at(1) }), pay(5000), NOW), voided: true };
  assert.equal(calc.status(inv, NOW), 'void');
  assert.equal(calc.daysOverdue(inv, NOW), 0);
  assert.equal(calc.validatePayment(inv, pay(100), NOW), "This invoice is void, so it can't take payments.");
  assert.throws(() => calc.removeLastPayment(inv, NOW), /void/);
  assert.deepEqual(calc.customerBalances([inv], NOW), []);
  assert.equal(calc.canEditLines(inv), false);
});

test('customerBalances: open invoices per customer (phone first, then name), most overdue first', () => {
  const records = [
    invoice({ id: 1, number: 'INV-0001', date: at(1), due: '2026-11-18', totalCents: 10000 }),                              // A, 10 days overdue
    invoice({ id: 2, number: 'INV-0002', date: at(2), due: '2026-12-02', totalCents: 5000, phone: '501-000-0001' }),         // A, other format
    invoice({ id: 3, number: 'INV-0003', date: at(3), due: '2026-12-05', totalCents: 2000, name: ' test customer a ', phone: '' }), // A by name
    calc.addPayment(invoice({ id: 4, number: 'INV-0004', date: at(4), due: '2026-12-20', totalCents: 9000, name: 'Test Customer B', phone: '' }), pay(4000), NOW),
    invoice({ id: 5, number: 'INV-0005', date: at(5), due: '2026-11-20', totalCents: 7000, name: 'Test Company Ltd', phone: '+501 000-0010' }), // 8 days overdue
    calc.addPayment(invoice({ id: 6, number: 'INV-0006', date: at(6), totalCents: 3000, name: 'Paid Up' }), pay(3000), NOW), // paid
    { ...invoice({ id: 7, number: 'INV-0007', date: at(7), totalCents: 8000, name: 'Voided' }), voided: true },
    receipt.buildReceipt({ customer: { name: 'Walk-in', phone: '' }, paymentMethod: 'cash',
      lines: [{ description: 'x', qtyMilli: 1000, unitCents: 100, zeroRated: true }] }, settings, at(8)),
  ];
  const b = calc.customerBalances(records, NOW);
  assert.deepEqual(b.map((g) => g.name), ['test customer a', 'Test Company Ltd', 'Test Customer B']);
  const [a, company, cb] = b;
  assert.equal(a.owedCents, 17000);
  assert.equal(a.overdueCents, 10000);
  assert.equal(a.count, 3);
  assert.equal(a.daysOverdue, 10);
  assert.equal(a.phone, '501-000-0001', 'the newest usable phone');
  assert.deepEqual(a.invoices.map((i) => [i.number, i.balanceCents, i.daysOverdue, i.status]),
    [['INV-0001', 10000, 10, 'overdue'], ['INV-0002', 5000, 0, 'unpaid'], ['INV-0003', 2000, 0, 'unpaid']]);
  assert.deepEqual([company.owedCents, company.overdueCents, company.daysOverdue], [7000, 7000, 8]);
  assert.deepEqual([cb.owedCents, cb.overdueCents, cb.count, cb.phone], [5000, 0, 1, '']);
  assert.equal(cb.invoices[0].status, 'partial');
  // Nobody overdue: the most owed first.
  const c = invoice({ id: 9, number: 'INV-0009', date: at(9), due: '2026-12-24', totalCents: 9000, name: 'Test Customer C', phone: '+501 000-0003' });
  assert.deepEqual(calc.customerBalances([records[3], c], NOW).map((g) => [g.name, g.owedCents]), [['Test Customer C', 9000], ['Test Customer B', 5000]]);
  assert.deepEqual(calc.customerBalances([], NOW), []);
});

test('GST timing: an invoice is a sale on its date for its full total, paid or not; payments are not new sales', () => {
  const r = receipt.buildReceipt({ customer: { name: '', phone: '' }, paymentMethod: 'cash',
    lines: [{ description: 'Soda', qtyMilli: 4000, unitCents: 250, zeroRated: false }] }, settings, at(10));   // 10.00 + 1.25 GST
  const credit = invoice({ id: 2, number: 'INV-0002', date: at(12), lines: [{ description: 'Test Product D', qtyMilli: 4000, unitCents: 2500, zeroRated: false }] });
  // 100.00 + 12.50 GST: a down payment on 12 Nov and the rest on 3 Dec. Counted once, in full, on 12 Nov.
  let paidLater = calc.addPayment(credit, pay(5000, { date: '2026-11-12' }), NOW);
  paidLater = calc.addPayment(paidLater, pay(6250, { date: '2026-12-03' }), new Date(2026, 11, 3, 12, 0));
  assert.equal(calc.status(paidLater, new Date(2026, 11, 3)), 'paid');
  const records = [r, paidLater, { ...invoice({ id: 3, number: 'INV-0003', date: at(13) }), voided: true }];
  const nov = summary.summarize(records, { from: new Date(2026, 10, 1), to: new Date(2026, 11, 1) });
  assert.equal(nov.count, 2, 'the receipt and the invoice; the void invoice is left out');
  assert.equal(nov.totalCents, 1125 + 11250);
  assert.equal(nov.gstCents, 125 + 1250);
  const gst = stats.gstSummary(records, '2026-11');
  assert.equal(gst.gstCents, 125 + 1250);
  assert.equal(gst.count, 2);
  const dec = summary.summarize(records, { from: new Date(2026, 11, 1), to: new Date(2027, 0, 1) });
  assert.equal(dec.count, 0, 'a payment in December is not a December sale');
});

test('statusLabel, and paymentProblem names the field to show the message under', () => {
  assert.deepEqual(calc.STATUSES.map((s) => s.id), ['void', 'paid', 'overdue', 'partial', 'unpaid']);
  assert.equal(calc.statusLabel('partial'), 'Part paid');
  const inv = invoice();
  assert.deepEqual(calc.paymentProblem(inv, pay(30001), NOW), { field: 'amount', message: "That's more than the balance of $300.00." });
  assert.deepEqual(calc.paymentProblem(inv, pay(100, { method: 'x' }), NOW), { field: 'method', message: 'Choose how it was paid.' });
  assert.deepEqual(calc.paymentProblem(inv, pay(100, { date: '2026-11-29' }), NOW), { field: 'date', message: "The payment can't be dated in the future." });
  assert.deepEqual(calc.paymentProblem({ ...inv, voided: true }, pay(100), NOW), { field: null, message: "This invoice is void, so it can't take payments." });
  assert.equal(calc.paymentProblem(inv, pay(100), NOW), null);
});

test('paymentFigures: what a payment receipt shows, as it stood at that payment', () => {
  let inv = invoice({ totalCents: 30000, down: { amountCents: 10000, method: 'cash' } });
  inv = calc.addPayment(inv, pay(15000, { method: 'transfer' }), NOW);
  inv = calc.addPayment(inv, pay(5000, { method: 'card' }), NOW);
  assert.deepEqual(calc.paymentFigures(inv, 'INV-0042-P1'), { payment: inv.payments[0], number: 1, paidToDateCents: 10000, balanceAfterCents: 20000 });
  assert.deepEqual(calc.paymentFigures(inv, 'INV-0042-P2'), { payment: inv.payments[1], number: 2, paidToDateCents: 25000, balanceAfterCents: 5000 });
  assert.equal(calc.paymentFigures(inv, 'INV-0042-P3').balanceAfterCents, 0);
  assert.equal(calc.paymentFigures(calc.removeLastPayment(inv, NOW), 'INV-0042-P3'), null, 'an undone payment has no receipt');
});

test('parseAmount: blank is nothing, otherwise cents or a message for the field', () => {
  assert.deepEqual(calc.parseAmount(''), { cents: null, error: '' });
  assert.deepEqual(calc.parseAmount('  '), { cents: null, error: '' });
  assert.deepEqual(calc.parseAmount('200'), { cents: 20000, error: '' });
  assert.deepEqual(calc.parseAmount('$1,234.50'), { cents: 123450, error: '' });
  assert.deepEqual(calc.parseAmount('0'), { cents: 0, error: '' });
  assert.deepEqual(calc.parseAmount('-5'), { cents: null, error: "The amount can't be negative." });
  assert.deepEqual(calc.parseAmount('abc'), { cents: null, error: 'Enter an amount, e.g. 100.00' });
  assert.deepEqual(calc.parseAmount('1.234'), { cents: null, error: 'Enter an amount, e.g. 100.00' });
});

test('the Invoices list chips: one per status, overdue ones only under Overdue; listTotals; owedSummary', () => {
  assert.deepEqual(calc.LIST_FILTERS.map((f) => f.label), ['All', 'Unpaid', 'Part paid', 'Paid', 'Overdue', 'Voided']);
  const unpaid = invoice({ id: 1, number: 'INV-0001', totalCents: 10000 });
  const partial = calc.addPayment(invoice({ id: 2, number: 'INV-0002', totalCents: 10000 }), pay(4000), NOW);
  const overdue = calc.addPayment(invoice({ id: 3, number: 'INV-0003', totalCents: 10000, date: at(1), due: '2026-11-20' }), pay(1000), NOW);
  const paid = calc.addPayment(invoice({ id: 4, number: 'INV-0004', totalCents: 10000 }), pay(10000), NOW);
  const voided = { ...calc.addPayment(invoice({ id: 5, number: 'INV-0005', totalCents: 10000 }), pay(2500), NOW), voided: true };
  const all = [unpaid, partial, overdue, paid, voided];
  // Every chip but All is a status() id, so filter.apply(statusOf: calc.status) puts each invoice under one chip.
  assert.deepEqual(all.map((r) => calc.status(r, NOW)), ['unpaid', 'partial', 'overdue', 'paid', 'void']);
  assert.deepEqual(calc.LIST_FILTERS.slice(1).map((f) => f.id).sort(), ['overdue', 'paid', 'partial', 'unpaid', 'void']);
  // Void: counted in the list, its money left out of every total.
  assert.deepEqual(calc.listTotals(all, NOW), {
    count: 5, voided: 1, invoicedCents: 40000, paidCents: 4000 + 1000 + 10000, owedCents: 10000 + 6000 + 9000, overdueCents: 9000,
  });
  assert.deepEqual(calc.listTotals([], NOW), { count: 0, voided: 0, invoicedCents: 0, paidCents: 0, owedCents: 0, overdueCents: 0 });
  // Due today is not overdue.
  const dueToday = invoice({ id: 6, number: 'INV-0006', totalCents: 5000, date: at(1), due: '2026-11-28' });
  assert.equal(calc.status(dueToday, NOW), 'unpaid');
  assert.equal(calc.listTotals([dueToday], NOW).overdueCents, 0);
  assert.deepEqual(calc.owedSummary(all, NOW), { count: 5, owedCents: 10000 + 6000 + 9000, overdueCents: 9000 });
  assert.deepEqual(calc.owedSummary([], NOW), { count: 0, owedCents: 0, overdueCents: 0 });
});

test('reminderText lists each open invoice, the total and how to pay; Payments due falls back to the saved phone', () => {
  const a = invoice({ id: 1, number: 'INV-0001', date: at(1), due: '2026-11-18', totalCents: 10000 });          // 10 days overdue
  const b = calc.addPayment(invoice({ id: 2, number: 'INV-0002', date: at(20), due: '2026-12-04', totalCents: 5000 }), pay(1000), NOW);
  const [g] = calc.customerBalances([a, b], NOW);
  assert.equal(calc.reminderText(g, { businessName: 'Test Store', instructions: ' Bank: Test Bank 000-111 ' }), [
    'Hi Test, a friendly reminder from Test Store about your open invoices:', '',
    'INV-0001, due 18 Nov 2026 (10 days overdue): $100.00',
    'INV-0002, due 04 Dec 2026: $40.00', '',
    'Total owed: BZD $140.00', '',
    'How to pay:', 'Bank: Test Bank 000-111', '',
    'Thank you!',
  ].join('\n'));
  const one = calc.customerBalances([b], NOW)[0];
  assert.match(calc.reminderText(one), /^Hi Test, a friendly reminder about your open invoice:\n/);
  assert.doesNotMatch(calc.reminderText(one), /How to pay/, 'no instructions set: no "How to pay"');
  // No phone on the invoices: the saved customer's (by name, any case) is used.
  const noPhone = invoice({ id: 3, number: 'INV-0003', totalCents: 2000, name: 'Test Customer K', phone: '' });
  assert.equal(calc.customerBalances([noPhone], NOW)[0].phone, '');
  assert.equal(calc.customerBalances([noPhone], NOW, { customers: [{ name: ' test customer k ', phone: '+501 000-0012' }] })[0].phone, '+501 000-0012');
});

test('balanceFor: a saved customer is matched to what they owe by phone (any format), then by name', () => {
  const groups = calc.customerBalances([
    invoice({ id: 1, number: 'INV-0001', totalCents: 10000, name: 'Test Customer A', phone: '+501 000-0001' }),
    invoice({ id: 2, number: 'INV-0002', totalCents: 5000, name: 'Test Company Ltd', phone: '' }),
  ], NOW);
  assert.equal(calc.balanceFor({ name: 'Somebody', phone: '501-000-0001' }, groups).owedCents, 10000, 'same number, another format');
  assert.equal(calc.balanceFor({ name: ' test company LTD ', phone: '' }, groups).owedCents, 5000, 'by name, any case');
  assert.equal(calc.balanceFor({ name: 'Test Company Ltd', phone: '+501 000-0099' }, groups).owedCents, 5000, 'a phone that matches nothing falls back to the name');
  assert.equal(calc.balanceFor({ name: 'Test Customer B', phone: '+501 000-0002' }, groups), null, 'owes nothing');
  assert.equal(calc.balanceFor({ name: '', phone: '' }, groups), null);
  assert.equal(calc.balanceFor({ name: 'Test Customer A', phone: '' }, []), null);
});
