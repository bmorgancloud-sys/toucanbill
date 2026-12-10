/*
 * statement.js: customer statements (pure, no DOM; tests/statement.test.js). Depends on money, receipt, filter, calc.
 *
 * A statement covers one saved customer over a period of local days { from, to } (both inclusive, "YYYY-MM-DD"):
 *   opening balance  invoices dated before `from` minus their payments dated before `from`
 *   lines            in date order: each invoice is a charge (its total), each payment a credit (down payments too),
 *                    with a running balance
 *   closing balance  opening + charges - credits
 *   overdue          as of `to`: what was still owed then on invoices whose due date was before `to`
 *   aging            as of `to`: each invoice's balance then, by days past due: current (not yet due), 1-30, 31-60,
 *                    60+. The four add up to the closing balance.
 * Which invoices belong to the customer: matched like "Owes $X" on Customers and Stats > Payments due
 * (calc.customerBalances / calc.balanceFor): by phone first (any format), then by name (trimmed, any case); an
 * invoice with only a name joins the phone group that used that name. Records have no customer link to use.
 * Void invoices (and their payments) and quotes are never included. Receipts are paid in full, so they are left out
 * unless includeReceipts: then each is a charge and a payment on its own date, netting to zero.
 * Money stays in integer cents; there is no GST column.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const money = isNode ? require('./money.js') : root.money;
  const receipt = isNode ? require('./receipt.js') : root.receipt;
  const filter = isNode ? require('./filter.js') : root.filter;
  const calc = isNode ? require('./calc.js') : root.calc;

  const RANGES = [
    { id: 'this-month', label: 'This month' },
    { id: 'last-month', label: 'Last month' },
    { id: 'custom', label: 'Custom' },
  ];

  const DAY_MS = 86400000;
  const normalizeName = (name) => String(name == null ? '' : name).trim().replace(/\s+/g, ' ').toLowerCase();
  const dayOf = (iso) => filter.dayString(new Date(iso));
  /** Whole days from local day a to local day b (b - a). */
  const daysBetween = (a, b) => Math.round((filter.parseDay(b) - filter.parseDay(a)) / DAY_MS);

  /**
   * The period for a range choice: { from, to } local days, or { error } for a bad custom range.
   * This month = the 1st to today; Last month = the whole month; Custom = fromDay to toDay (inclusive).
   */
  function period(preset, now = new Date(), fromDay = '', toDay = '') {
    const y = now.getFullYear();
    const m = now.getMonth();
    if (preset === 'last-month') return { from: filter.dayString(new Date(y, m - 1, 1)), to: filter.dayString(new Date(y, m, 0)) };
    if (preset === 'custom') {
      if (!filter.parseDay(fromDay) || !filter.parseDay(toDay)) return { error: 'Pick a From and a To date.' };
      if (fromDay > toDay) return { error: 'The From date is after the To date.' };
      return { from: fromDay, to: toDay };
    }
    return { from: filter.dayString(new Date(y, m, 1)), to: filter.dayString(now) };
  }

  /** "01 Dec 2026 to 09 Dec 2026" (one day: just that day). */
  function periodText({ from, to }) {
    return from === to ? receipt.formatDay(from) : receipt.formatDay(from) + ' to ' + receipt.formatDay(to);
  }

  /**
   * The records that belong to saved customer `customer` ({ name, phone }): non-void invoices, plus non-void
   * receipts when includeReceipts. Keyed like calc.customerBalances: phone first, then name (an invoice with only a
   * name joins the phone group that used that name); the customer's own group is picked like calc.balanceFor.
   */
  function recordsFor(records, customer, { includeReceipts = false } = {}) {
    const list = (records || []).filter((r) => r && r.type === 'receipt' && !r.voided
      && (calc.isInvoice(r) || (includeReceipts && calc.kindOf(r) === 'receipt')));
    const keys = new Map();
    const nameKey = new Map();
    const sorted = list.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    for (const r of sorted) {
      const phone = receipt.whatsappNumber(r.customer && r.customer.phone);
      if (!phone) continue;
      keys.set(r, 'p:' + phone);
      const name = normalizeName(r.customer.name);
      if (name && !nameKey.has(name)) nameKey.set(name, 'p:' + phone);
    }
    for (const r of sorted) {
      if (keys.has(r)) continue;
      const name = normalizeName(r.customer && r.customer.name);
      keys.set(r, name ? nameKey.get(name) || 'n:' + name : '');   // a walk-in (no name, no phone) is nobody's
    }
    const phone = receipt.whatsappNumber(customer && customer.phone);
    const name = normalizeName(customer && customer.name);
    const has = (key) => sorted.some((r) => keys.get(r) === key);
    let wanted;
    if (phone && has('p:' + phone)) wanted = new Set(['p:' + phone]);
    else if (name) wanted = new Set(['n:' + name, nameKey.get(name)].filter(Boolean));
    else return [];
    return sorted.filter((r) => wanted.has(keys.get(r)));
  }

  /** Paid on invoice `inv` up to and including local day `day`. */
  const paidBy = (inv, day) => (inv.payments || []).reduce((n, p) => n + (p.date <= day ? p.amountCents : 0), 0);

  /**
   * The statement for saved customer `customer` over { from, to } (local days, inclusive). Returns:
   * { from, to, customer: { name, phone }, openingCents, lines, chargesCents, creditsCents, closingCents,
   *   overdueCents, aging: { currentCents, d1to30Cents, d31to60Cents, d60plusCents }, empty, includeReceipts }
   * lines: [{ day, kind: 'invoice' | 'payment' | 'sale' | 'sale-payment', ref, text, id, chargeCents, creditCents,
   *   balanceCents }] in date order; on one day an invoice comes before its payments.
   * empty: no lines and nothing owed (opening and closing both 0).
   */
  function build(records, customer, { from, to, includeReceipts = false } = {}) {
    const mine = recordsFor(records, customer, { includeReceipts });
    const invoices = mine.filter(calc.isInvoice);
    let opening = 0;
    const lines = [];
    const order = { invoice: 0, sale: 0, payment: 1, 'sale-payment': 1 };
    for (const r of mine) {
      const day = calc.invoiceDay(r);
      if (day > to) continue;
      if (!calc.isInvoice(r)) {   // a receipt (only with includeReceipts): a charge and its payment, net zero
        if (day < from) continue;
        lines.push({ day, kind: 'sale', ref: r.number, id: r.id, text: 'Receipt ' + r.number, chargeCents: r.totalCents, creditCents: 0 });
        lines.push({ day, kind: 'sale-payment', ref: r.number, id: r.id, text: 'Paid at sale (' + receipt.paymentLabel(r.paymentMethod) + ')',
          chargeCents: 0, creditCents: r.totalCents });
        continue;
      }
      if (day < from) opening += r.totalCents;
      else {
        lines.push({ day, kind: 'invoice', ref: r.number, id: r.id, text: 'Invoice ' + r.number + ' (due ' + receipt.formatDay(r.dueDate) + ')',
          chargeCents: r.totalCents, creditCents: 0 });
      }
      for (const p of r.payments || []) {
        if (p.date > to) continue;
        if (p.date < from) { opening -= p.amountCents; continue; }
        const what = p.note === 'Down payment' ? 'Down payment' : 'Payment';
        lines.push({ day: p.date, kind: 'payment', ref: p.ref, id: r.id, text: what + ' ' + p.ref + ' (' + receipt.payLabel(p.method) + ')',
          chargeCents: 0, creditCents: p.amountCents });
      }
    }
    lines.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) || (order[a.kind] - order[b.kind])
      || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
    let running = opening;
    let charges = 0;
    let credits = 0;
    for (const l of lines) {
      running += l.chargeCents - l.creditCents;
      charges += l.chargeCents;
      credits += l.creditCents;
      l.balanceCents = running;
    }

    const aging = { currentCents: 0, d1to30Cents: 0, d31to60Cents: 0, d60plusCents: 0 };
    let overdue = 0;
    for (const inv of invoices) {
      if (calc.invoiceDay(inv) > to) continue;
      const owed = Math.max(0, inv.totalCents - paidBy(inv, to));
      if (!owed) continue;
      const late = daysBetween(inv.dueDate, to);   // due today = 0 = not overdue (calc.status)
      if (late > 0) overdue += owed;
      if (late <= 0) aging.currentCents += owed;
      else if (late <= 30) aging.d1to30Cents += owed;
      else if (late <= 60) aging.d31to60Cents += owed;
      else aging.d60plusCents += owed;
    }

    return {
      from, to, includeReceipts,
      customer: { name: String((customer && customer.name) || '').trim(), phone: String((customer && customer.phone) || '').trim() },
      openingCents: opening, lines, chargesCents: charges, creditsCents: credits, closingCents: running,
      overdueCents: overdue, aging,
      empty: !lines.length && opening === 0 && running === 0,
    };
  }

  const AGING = [
    { key: 'currentCents', label: 'Current' },
    { key: 'd1to30Cents', label: '1–30 days' },
    { key: 'd31to60Cents', label: '31–60 days' },
    { key: 'd60plusCents', label: '60+ days' },
  ];

  /** "Statement-Test-Company-Ltd-2026-12.pdf": the customer's name (safe for any filesystem) and the end month. */
  function fileName(s) {
    const name = String(s.customer.name || 'Customer').normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '') || 'Customer';
    return 'Statement-' + name + '-' + s.to.slice(0, 7) + '.pdf';
  }

  /** The WhatsApp text: who, the period, opening, charges, payments, closing, overdue; how to pay when set. */
  function text(s, { businessName = '', instructions = '' } = {}) {
    const fmt = money.formatCents;
    const first = s.customer.name.split(/\s+/)[0];
    const out = [];
    out.push('Hi' + (first ? ' ' + first : '') + ', here is your statement' + (businessName ? ' from ' + businessName : '') + '.');
    out.push('Period: ' + periodText(s), '');
    out.push('Opening balance: ' + fmt(s.openingCents));
    out.push((s.includeReceipts ? 'Charges: ' : 'Invoices: ') + fmt(s.chargesCents));
    out.push('Payments: ' + fmt(s.creditsCents));
    out.push('Closing balance: BZD ' + fmt(s.closingCents));
    if (s.overdueCents) out.push('Overdue: ' + fmt(s.overdueCents));
    const how = String(instructions || '').trim();
    if (how && s.closingCents > 0) out.push('', 'How to pay:', how);
    out.push('', 'Thank you!');
    return out.join('\n');
  }

  const api = { RANGES, AGING, period, periodText, recordsFor, build, fileName, text };
  if (isNode) module.exports = api;
  else root.statement = api;
})(typeof window !== 'undefined' ? window : globalThis);
