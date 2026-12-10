/*
 * calc.js: invoice and payment rules (credit sales and down payments). Pure functions, no DOM, no IndexedDB.
 * Depends on money.js, receipt.js and filter.js. Unit-tested in tests/calc.test.js.
 *
 * An invoice is a sale stored with the receipts: type 'receipt' (so every sales and GST total counts its full total
 * on the invoice date, paid or not) plus kind 'invoice', a due date and a list of payments (record shape: js/receipt.js).
 * Anything saved before invoices existed has no `kind`: it is a receipt, paid in full at the sale. Nothing here
 * rewrites a record; addPayment, removePayment and editInvoice return a new record for db.js to save.
 *
 * Status is derived, never stored: void (voided), paid (balance 0), overdue (balance > 0 and today is after the
 * due date), partial (part paid) or unpaid (nothing paid). All money is integer cents.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const money = isNode ? require('./money.js') : root.money;
  const receipt = isNode ? require('./receipt.js') : root.receipt;
  const filter = isNode ? require('./filter.js') : root.filter;

  const DUE_DAYS = 14;   // default due date: 14 days after the invoice date
  const DAY_MS = 24 * 60 * 60 * 1000;
  const METHODS = receipt.INVOICE_PAYMENT_METHODS.map((m) => m.id);   // invoice payments (receipts: PAYMENT_METHODS)
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const fail = (message) => { throw new Error('Not saved: ' + message); };

  /** 'invoice' or 'receipt'. Records saved before invoices existed have no kind: they are receipts. */
  function kindOf(r) {
    return r && r.kind === 'invoice' ? 'invoice' : 'receipt';
  }
  const isInvoice = (r) => kindOf(r) === 'invoice';

  /** The invoice's own date as a local "YYYY-MM-DD". */
  function invoiceDay(r) {
    return filter.dayString(new Date(r.date));
  }

  /** The default due date: DUE_DAYS after `date`, as a local "YYYY-MM-DD". */
  function defaultDueDate(date = new Date()) {
    return filter.dayString(new Date(date.getFullYear(), date.getMonth(), date.getDate() + DUE_DAYS));
  }

  /** Cents paid so far. A receipt was paid in full at the sale; an invoice has the sum of its payments. */
  function amountPaid(r) {
    if (!isInvoice(r)) return r.totalCents;
    return (r.payments || []).reduce((sum, p) => sum + p.amountCents, 0);
  }

  /**
   * Cents still owed: total - paid, never negative. Plain arithmetic, so anything that adds up what customers
   * owe must leave out void invoices (status 'void').
   */
  function balance(r) {
    return Math.max(0, r.totalCents - amountPaid(r));
  }

  /** Status ids and labels, in the order they are checked. */
  const STATUSES = [
    { id: 'void', label: 'Void' },
    { id: 'paid', label: 'Paid' },
    { id: 'overdue', label: 'Overdue' },
    { id: 'partial', label: 'Part paid' },
    { id: 'unpaid', label: 'Unpaid' },
  ];
  function statusLabel(id) {
    const s = STATUSES.find((x) => x.id === id);
    return s ? s.label : id;
  }

  /** 'void' | 'paid' | 'overdue' | 'partial' | 'unpaid' at `now`. An invoice due today is not overdue yet. */
  function status(r, now = new Date()) {
    if (r.voided) return 'void';
    if (balance(r) === 0) return 'paid';
    if (r.dueDate && filter.dayString(now) > r.dueDate) return 'overdue';   // "YYYY-MM-DD" sorts as text
    return amountPaid(r) > 0 ? 'partial' : 'unpaid';
  }

  /**
   * The Invoices list status chips (History > Invoices). Each id is a status() value, so every invoice is under
   * exactly one chip: an overdue invoice (balance > 0, past its due date, part paid or not) only under Overdue.
   */
  const LIST_FILTERS = [
    { id: 'all', label: 'All' },
    { id: 'unpaid', label: 'Unpaid' },
    { id: 'partial', label: 'Part paid' },
    { id: 'paid', label: 'Paid' },
    { id: 'overdue', label: 'Overdue' },
    { id: 'void', label: 'Voided' },
  ];

  /**
   * Totals of a listed set of invoices: { count, voided, invoicedCents, paidCents, owedCents, overdueCents }.
   * count includes void invoices; their money is left out of every total (as voided receipts are).
   */
  function listTotals(list, now = new Date()) {
    const t = { count: 0, voided: 0, invoicedCents: 0, paidCents: 0, owedCents: 0, overdueCents: 0 };
    for (const r of list || []) {
      t.count++;
      if (r.voided) { t.voided++; continue; }
      const owed = balance(r);
      t.invoicedCents += r.totalCents;
      t.paidCents += amountPaid(r);
      t.owedCents += owed;
      if (status(r, now) === 'overdue') t.overdueCents += owed;
    }
    return t;
  }

  /** What a list of invoices still owes: { count, owedCents, overdueCents }. Void invoices owe nothing. */
  function owedSummary(list, now = new Date()) {
    let owedCents = 0;
    let overdueCents = 0;
    for (const r of list || []) {
      if (!isInvoice(r) || r.voided) continue;
      const owed = balance(r);
      owedCents += owed;
      if (status(r, now) === 'overdue') overdueCents += owed;
    }
    return { count: (list || []).length, owedCents, overdueCents };
  }

  /** Whole days past the due date of an overdue invoice (due yesterday = 1); 0 for anything not overdue. */
  function daysOverdue(r, now = new Date()) {
    if (status(r, now) !== 'overdue') return 0;
    return Math.round((startOfDay(now) - filter.parseDay(r.dueDate)) / DAY_MS);
  }

  /** Error message for a due date, or null. It can't be before the invoice date (both local days). */
  function validateDueDate(invoiceDate, dueDate) {
    if (!filter.parseDay(dueDate)) return 'Enter a due date.';
    if (dueDate < filter.dayString(new Date(invoiceDate))) return "The due date can't be before the invoice date.";
    return null;
  }

  /**
   * Error message for a payment about to go on invoice `inv`, or null; shown inline under the field.
   * payment = { amountCents, method, date } with date a local "YYYY-MM-DD". It must be more than $0.00 and no more
   * than the balance (for a down payment: the total), by cash, card or transfer, dated from the invoice date to today.
   */
  function validatePayment(inv, payment, now = new Date(), opts = {}) {
    const problem = paymentProblem(inv, payment, now, opts);
    return problem ? problem.message : null;
  }

  /**
   * validatePayment's first problem as { field, message }, so a form can show it under the right input:
   * field 'amount' | 'method' | 'date', or null when it's about the invoice itself (void, paid, a receipt).
   */
  function paymentProblem(inv, payment, now = new Date(), { downPayment = false } = {}) {
    const bad = (field, message) => ({ field, message });
    if (!isInvoice(inv)) return bad(null, 'Receipts are paid in full. Only invoices take payments.');
    if (inv.voided) return bad(null, "This invoice is void, so it can't take payments.");
    const owed = balance(inv);
    if (owed === 0) return bad(null, 'This invoice is already paid.');
    const p = payment || {};
    if (!Number.isSafeInteger(p.amountCents) || p.amountCents <= 0) return bad('amount', 'Enter an amount more than $0.00.');
    if (p.amountCents > owed) {
      return bad('amount', downPayment ? "The down payment can't be more than the total of " + money.formatCents(owed) + '.'
        : "That's more than the balance of " + money.formatCents(owed) + '.');
    }
    if (!METHODS.includes(p.method)) return bad('method', 'Choose how it was paid.');
    if (!filter.parseDay(p.date)) return bad('date', 'Enter the date it was paid.');
    if (p.date < invoiceDay(inv)) return bad('date', "The payment can't be dated before the invoice (" + receipt.formatDay(invoiceDay(inv)) + ').');
    if (p.date > filter.dayString(now)) return bad('date', "The payment can't be dated in the future.");
    // Back-dating has the same limit as a sale (receipt.saleDayLimits). Only new payments are checked here; a saved or
    // imported invoice is checked by validateInvoice, which has no such limit, so older payments stay valid.
    const earliest = paymentDayLimits(inv, now).min;
    if (p.date < earliest) {
      return bad('date', 'A payment can be back-dated up to ' + receipt.MAX_BACKDATE_DAYS + ' days (back to ' + receipt.formatDay(earliest) + ').');
    }
    return null;
  }

  /**
   * The days a new payment on `inv` can be dated: { min, max } as local "YYYY-MM-DD". max = today; min = the later of
   * the invoice date and today - 60 days (receipt.MAX_BACKDATE_DAYS). Used for the Record payment date picker.
   */
  function paymentDayLimits(inv, now = new Date()) {
    const { min, max } = receipt.saleDayLimits(now);
    const day = invoiceDay(inv);
    return { min: day > min ? day : min, max };
  }

  /**
   * The figures for one payment's "Payment received" receipt, as they stood at that payment (so a reprint of
   * P1 after P2 still shows P1's figures): { payment, number (1-based), paidToDateCents, balanceAfterCents }.
   * null if the invoice has no payment with that reference (e.g. it was undone).
   */
  function paymentFigures(inv, ref) {
    const payments = inv.payments || [];
    const index = payments.findIndex((p) => p.ref === ref);
    if (index < 0) return null;
    const paidToDateCents = payments.slice(0, index + 1).reduce((sum, p) => sum + p.amountCents, 0);
    return { payment: payments[index], number: index + 1, paidToDateCents, balanceAfterCents: Math.max(0, inv.totalCents - paidToDateCents) };
  }

  /**
   * First problem with a whole invoice record, or null: it needs a customer name, a due date on or after the
   * invoice date, and payments that are each more than $0.00, by a known method, dated on or after the invoice
   * date, with different references, adding up to no more than the total. db.js checks this before every write,
   * and backup import checks it for every invoice in the file.
   */
  function validateInvoice(inv) {
    if (!String((inv.customer && inv.customer.name) || '').trim()) {
      return "Enter the customer's name: an invoice has to say who owes the money.";
    }
    const due = validateDueDate(inv.date, inv.dueDate);
    if (due) return due;
    if (!Array.isArray(inv.payments)) return 'The payments list is damaged.';
    if (inv.history !== undefined && !Array.isArray(inv.history)) return 'The invoice history is damaged.';
    const day = invoiceDay(inv);
    const refs = new Set();
    let paid = 0;
    for (const p of inv.payments) {
      if (!p || !Number.isSafeInteger(p.amountCents) || p.amountCents <= 0) return 'A payment must be more than $0.00.';
      if (!METHODS.includes(p.method)) return 'A payment has no valid method (' + METHODS.join(', ') + ').';
      if (!filter.parseDay(p.date)) return 'A payment has a damaged date.';
      if (p.date < day) return 'A payment is dated before the invoice.';
      if (p.ref) {
        if (refs.has(p.ref)) return 'Two payments share the reference ' + p.ref + '.';
        refs.add(p.ref);
      }
      paid += p.amountCents;
    }
    if (paid > inv.totalCents) return 'The payments add up to more than the invoice total.';
    return null;
  }

  /**
   * The next payment reference: "INV-0042-P1", "-P2", ... A reference is never reused, even after an undo
   * (the removed payment's receipt may already have been shared), so it counts the removed ones too.
   */
  function nextPaymentRef(inv) {
    let n = 0;
    const seen = (ref) => { const m = /-P(\d+)$/.exec(ref || ''); if (m) n = Math.max(n, Number(m[1])); };
    for (const p of inv.payments || []) seen(p.ref);
    for (const h of inv.history || []) if (h && h.payment) seen(h.payment.ref);
    return inv.number + '-P' + (n + 1);
  }

  /**
   * An amount typed in a payment box -> { cents, error }: blank gives { cents: null, error: '' }; otherwise the
   * cents, or a message for the field. (Whether it fits the balance is validatePayment's job.)
   */
  function parseAmount(text) {
    const s = String(text == null ? '' : text).trim();
    if (!s) return { cents: null, error: '' };
    if (/^-/.test(s.replace(/[$\s]/g, ''))) return { cents: null, error: "The amount can't be negative." };
    const cents = money.parseCents(s);
    if (cents == null) return { cents: null, error: 'Enter an amount, e.g. 100.00' };
    return { cents, error: '' };
  }

  /** Items, total and customer can change only while nothing has been paid, and never once void. */
  function canEditLines(inv) {
    return isInvoice(inv) && !inv.voided && !(inv.payments || []).length;
  }

  /** True when the customer has no number WhatsApp can use: worth a warning (reminders need one), never a block. */
  function needsPhone(customer) {
    return !receipt.whatsappNumber(customer && customer.phone);
  }

  /** The invoice with one more payment (next reference; `at` = when it was recorded). Throws "Not saved: ..." if refused. */
  function addPayment(inv, payment, now = new Date()) {
    const p = { date: payment.date, amountCents: payment.amountCents, method: payment.method, note: String(payment.note || '').trim() };
    const err = validatePayment(inv, p, now);
    if (err) fail(err);
    return { ...inv, payments: [...(inv.payments || []), { ref: nextPaymentRef(inv), ...p, at: now.toISOString() }] };
  }

  /**
   * The invoice without payment `ref` (any one of them, e.g. a mistake), which goes into its history (never silently
   * deleted). Its reference is never used again (nextPaymentRef reads the history). Throws "Not saved: ..." if refused.
   */
  function removePayment(inv, ref, now = new Date()) {
    if (!isInvoice(inv)) fail('only invoices have payments to remove.');
    if (inv.voided) fail("this invoice is void, so its payments can't change.");
    const payments = inv.payments || [];
    if (!payments.length) fail('this invoice has no payments to remove.');
    const index = payments.findIndex((p) => p.ref === ref);
    if (index < 0) fail('that payment is not on this invoice any more.');
    return {
      ...inv,
      payments: payments.filter((_, i) => i !== index),
      history: [...(inv.history || []), { at: now.toISOString(), action: 'payment-removed', payment: payments[index] }],
    };
  }

  /** The invoice without its most recent payment (removePayment of the last one). */
  function removeLastPayment(inv, now = new Date()) {
    const payments = (inv && inv.payments) || [];
    const last = payments[payments.length - 1];
    if (!isInvoice(inv)) fail('only invoices have payments to remove.');
    if (inv.voided) fail("this invoice is void, so its payments can't change.");
    if (!last) fail('this invoice has no payments to remove.');
    return removePayment(inv, last.ref, now);
  }

  const lineKey = (lines) => JSON.stringify((lines || []).map((l) =>
    [String(l.description || '').trim(), l.qtyMilli, l.unitCents, !!l.zeroRated]));

  /**
   * The invoice with `changes` applied and logged in its history. changes = { dueDate, notes, phone, customer, lines }.
   * The due date, notes and phone (WhatsApp reminders need one) can always change. The customer and the lines
   * (totals recalculated at the invoice's own GST rate) only while nothing has been paid: after that, void it and
   * issue a new one. Throws "Not saved: ..." when refused; returns `inv` itself when nothing changed.
   */
  function editInvoice(inv, changes, now = new Date()) {
    if (!isInvoice(inv)) fail('only invoices can be edited this way.');
    if (inv.voided) fail("this invoice is void, so it can't change.");
    let next = { ...inv, customer: { ...inv.customer } };
    const log = {};
    if (changes.dueDate !== undefined && changes.dueDate !== inv.dueDate) {
      const err = validateDueDate(inv.date, changes.dueDate);
      if (err) fail(err);
      log.dueDate = [inv.dueDate, changes.dueDate];
      next.dueDate = changes.dueDate;
    }
    if (changes.notes !== undefined) {
      const notes = String(changes.notes).trim();
      if (notes !== (inv.notes || '')) { log.notes = [inv.notes || '', notes]; next.notes = notes; }
    }
    if (changes.phone !== undefined) {
      const phone = String(changes.phone).trim();
      if (phone !== (inv.customer.phone || '')) { log.phone = [inv.customer.phone || '', phone]; next.customer.phone = phone; }
    }
    if (changes.customer !== undefined || changes.lines !== undefined) {
      if (!canEditLines(inv)) fail('this invoice has payments, so its items, total and customer are locked. Void it and issue a new one to change them.');
      if (changes.customer !== undefined) {
        const c = changes.customer;
        const customer = { name: String(c.name || '').trim(), phone: String(c.phone || '').trim(),
          tin: String(c.tin || '').trim(), address: String(c.address || '').trim() };
        if (JSON.stringify(customer) !== JSON.stringify({ name: inv.customer.name || '', phone: inv.customer.phone || '',
          tin: inv.customer.tin || '', address: inv.customer.address || '' })) {
          log.customer = [inv.customer.name || '', customer.name];
          next.customer = customer;
        }
      }
      if (changes.lines !== undefined && lineKey(changes.lines) !== lineKey(inv.lines)) {
        next = receipt.withTotals({ ...next, lines: changes.lines.map((l) => ({ ...l, description: String(l.description || '').trim() })) });
        log.total = [inv.totalCents, next.totalCents];
      }
    }
    if (!Object.keys(log).length) return inv;
    const err = validateInvoice(next);
    if (err) fail(err);
    next.history = [...(inv.history || []), { at: now.toISOString(), action: 'edited', changes: log }];
    return next;
  }

  const normalizeName = (name) => String(name == null ? '' : name).trim().replace(/\s+/g, ' ').toLowerCase();

  /**
   * Who owes money: open invoices (not void, balance > 0) grouped by customer, matched the same way as Stats >
   * Top customers: by phone first (any format: receipt.whatsappNumber), then by name (trimmed, any case); an
   * invoice with only a name joins the phone group that used that name.
   * Returns [{ key, name, phone, owedCents, overdueCents, count, daysOverdue, invoices }], most overdue first (then
   * the most overdue money, the most owed, the name). name/phone: the newest invoice's (phone: the newest usable one;
   * with none on the invoices, a saved customer's of the same name, from opts.customers).
   * invoices: [{ id, number, date, dueDate, balanceCents, daysOverdue, status }], earliest due first.
   */
  function customerBalances(records, now = new Date(), { customers = [] } = {}) {
    const open = (records || [])
      .filter((r) => r && isInvoice(r) && !r.voided && balance(r) > 0)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const keys = new Map();
    const nameKey = new Map();
    for (const r of open) {
      const phone = receipt.whatsappNumber(r.customer && r.customer.phone);
      if (!phone) continue;
      keys.set(r, 'p:' + phone);
      const name = normalizeName(r.customer.name);
      if (name && !nameKey.has(name)) nameKey.set(name, 'p:' + phone);
    }
    for (const r of open) {
      if (keys.has(r)) continue;
      const name = normalizeName(r.customer && r.customer.name);
      keys.set(r, nameKey.get(name) || 'n:' + name);
    }
    const groups = new Map();
    for (const r of open) {
      const key = keys.get(r);
      let g = groups.get(key);
      if (!g) groups.set(key, g = { key, name: '', phone: '', owedCents: 0, overdueCents: 0, count: 0, daysOverdue: 0, invoices: [] });
      const owed = balance(r);
      const late = daysOverdue(r, now);
      const name = String(r.customer.name || '').trim().replace(/\s+/g, ' ');
      if (name) g.name = name;
      if (receipt.whatsappNumber(r.customer.phone)) g.phone = r.customer.phone;
      g.owedCents += owed;
      g.count++;
      if (late > 0) { g.overdueCents += owed; g.daysOverdue = Math.max(g.daysOverdue, late); }
      g.invoices.push({ id: r.id, number: r.number, date: r.date, dueDate: r.dueDate, balanceCents: owed, daysOverdue: late, status: status(r, now) });
    }
    const savedPhone = new Map();
    for (const c of customers || []) {
      const n = normalizeName(c.name);
      if (n && receipt.whatsappNumber(c.phone) && !savedPhone.has(n)) savedPhone.set(n, c.phone);
    }
    const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    for (const g of groups.values()) {
      g.invoices.sort((a, b) => byText(a.dueDate, b.dueDate) || byText(a.number, b.number));
      if (!g.phone) g.phone = savedPhone.get(normalizeName(g.name)) || '';
    }
    return [...groups.values()].sort((a, b) => (b.daysOverdue - a.daysOverdue) || (b.overdueCents - a.overdueCents)
      || (b.owedCents - a.owedCents) || byText(normalizeName(a.name), normalizeName(b.name)));
  }

  /**
   * The customerBalances group a saved customer belongs to, matched like the groups are (phone first, then name;
   * any format, any case), or null when they owe nothing (Customers tab: "Owes $X").
   */
  function balanceFor(customer, groups) {
    const list = groups || [];
    const phone = receipt.whatsappNumber(customer && customer.phone);
    const name = normalizeName(customer && customer.name);
    return (phone && list.find((g) => g.key === 'p:' + phone))
      || (name && list.find((g) => g.key === 'n:' + name || normalizeName(g.name) === name))
      || null;
  }

  /**
   * The WhatsApp payment reminder for one customer (a customerBalances group): each open invoice with its due date
   * and balance (and how overdue), the total owed, and how to pay (the payment instructions setting) when filled in.
   */
  function reminderText(g, { businessName = '', instructions = '' } = {}) {
    const first = String(g.name || '').trim().split(/\s+/)[0];
    const out = ['Hi' + (first ? ' ' + first : '') + ', a friendly reminder' + (businessName ? ' from ' + businessName : '')
      + ' about ' + (g.invoices.length === 1 ? 'your open invoice:' : 'your open invoices:'), ''];
    for (const i of g.invoices) {
      out.push(i.number + ', due ' + receipt.formatDay(i.dueDate)
        + (i.daysOverdue ? ' (' + i.daysOverdue + (i.daysOverdue === 1 ? ' day' : ' days') + ' overdue)' : '')
        + ': ' + money.formatCents(i.balanceCents));
    }
    out.push('', 'Total owed: BZD ' + money.formatCents(g.owedCents));
    const how = String(instructions || '').trim();
    if (how) out.push('', 'How to pay:', how);
    out.push('', 'Thank you!');
    return out.join('\n');
  }

  const api = {
    reminderText, balanceFor,
    DUE_DAYS, STATUSES, LIST_FILTERS, kindOf, isInvoice, invoiceDay, defaultDueDate,
    amountPaid, balance, status, statusLabel, listTotals, owedSummary, daysOverdue,
    validateDueDate, validatePayment, paymentProblem, paymentDayLimits, paymentFigures, validateInvoice, nextPaymentRef, canEditLines, needsPhone, parseAmount,
    addPayment, removeLastPayment, removePayment, editInvoice, customerBalances,
  };

  if (isNode) module.exports = api;
  else root.calc = api;
})(typeof window !== 'undefined' ? window : globalThis);
