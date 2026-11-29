/*
 * summary.js: sales summary maths (Daily Summary now, a stats tab later).
 * Pure functions, no DOM, no IndexedDB; depends on receipt.js (payment labels) and money.js.
 * Unit-tested in tests/summary.test.js.
 *
 * Counts only real, active receipts: quotes (type 'quote'), voided receipts and anything
 * cancelled are left out. Amounts are the receipts' own stored values (integer cents, GST
 * already rounded per line at the receipt's own rate when it was saved), so the summary always
 * matches the receipt PDFs exactly and never depends on the current GST setting.
 * Every total is a plain sum of those values, so the payment-method amounts add up to the total.
 *
 * Invoices (js/calc.js) are sales too: counted in full on their own date. Their money arrives in payments, so
 * drawer() works out what actually came in: sales - the unpaid part of the day's invoices + payments that day on
 * earlier invoices, by payment method. Void invoices, and their payments, are left out like void receipts.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const receipt = isNode ? require('./receipt.js') : root.receipt;
  const money = isNode ? require('./money.js') : root.money;
  const calc = isNode ? require('./calc.js') : root.calc;

  /** "2026-11-20" -> { from, to }: local 00:00:00.000 that day and local midnight after it (exclusive). null if invalid. */
  function dayBounds(day) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
    if (!m) return null;
    const from = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (from.getMonth() !== Number(m[2]) - 1 || from.getDate() !== Number(m[3])) return null;
    return { from, to: new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1) };
  }

  /** Local Date -> "2026-11-20". */
  function dayOf(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** Is this a sale that counts: a receipt that isn't voided or cancelled? */
  function counts(r) {
    return !!r && r.type !== 'quote' && !r.voided && !r.cancelledAt;
  }

  function inRange(r, from, to) {
    const t = new Date(r.date).getTime();
    return (!from || t >= from.getTime()) && (!to || t < to.getTime());
  }

  /**
   * Summarize sales between `from` (inclusive) and `to` (exclusive), Dates or null for open ends.
   * Returns {
   *   count, subtotalCents, taxableCents, zeroRatedCents, gstCents, totalCents,
   *   byPayment: [{ id, label, count, totalCents }]   receipts only (an invoice's money is in drawer().byMethod):
   *              cash, card, transfer always (in that order), then any other method,
   *   byRate:    [{ gstRateBp, taxableCents, gstCents }]  standard-rated sales per GST rate, lowest rate first
   *              (records saved with Charge GST off, gstOff, are left out: they charged no GST),
   *   receipts:  the counted receipts, oldest first,
   *   excluded:  { voided, cancelled }  receipts in range that were left out (quotes are not counted here)
   * }
   */
  function summarize(records, { from = null, to = null } = {}) {
    const out = {
      count: 0, subtotalCents: 0, taxableCents: 0, zeroRatedCents: 0, gstCents: 0, totalCents: 0,
      byPayment: receipt.PAYMENT_METHODS.map((p) => ({ id: p.id, label: p.label, count: 0, totalCents: 0 })),
      byRate: [],
      receipts: [],
      excluded: { voided: 0, cancelled: 0 },
    };
    for (const r of records || []) {
      if (!r || r.type === 'quote' || !inRange(r, from, to)) continue;
      if (!counts(r)) {
        if (r.voided) out.excluded.voided++;
        else out.excluded.cancelled++;
        continue;
      }
      out.receipts.push(r);
      out.count++;
      out.subtotalCents += r.subtotalCents;
      out.taxableCents += r.taxableCents;
      out.zeroRatedCents += r.zeroRatedCents;
      out.gstCents += r.gstCents;
      out.totalCents += r.totalCents;

      if (!calc.isInvoice(r)) {
        let pay = out.byPayment.find((p) => p.id === r.paymentMethod);
        if (!pay) {
          pay = { id: r.paymentMethod, label: receipt.paymentLabel(r.paymentMethod) || 'Other', count: 0, totalCents: 0 };
          out.byPayment.push(pay);
        }
        pay.count++;
        pay.totalCents += r.totalCents;
      }

      // Saved with Charge GST off (rate 0, no GST): not a GST rate, so no "GST at 0%" row. Its sales are in the totals.
      if (r.taxableCents && !r.gstOff) {
        let rate = out.byRate.find((x) => x.gstRateBp === r.gstRateBp);
        if (!rate) {
          rate = { gstRateBp: r.gstRateBp, taxableCents: 0, gstCents: 0 };
          out.byRate.push(rate);
        }
        rate.taxableCents += r.taxableCents;
        rate.gstCents += r.gstCents;
      }
    }
    out.byRate.sort((a, b) => a.gstRateBp - b.gstRateBp);
    out.receipts.sort((a, b) => (new Date(a.date) - new Date(b.date)) || ((a.id || 0) - (b.id || 0)));
    return out;
  }

  /**
   * The money that came in between `from` (inclusive) and `to` (exclusive), so the cash drawer balances:
   * {
   *   salesCents      receipts + invoices dated in the range, full totals (summarize's totalCents; GST counted here)
   *   onCreditCents   the unpaid part of those invoices: their totals minus their payments dated in the range
   *   receivedCents   payments dated in the range on invoices from before it
   *   drawerCents     salesCents - onCreditCents + receivedCents = the byMethod total
   *   invoiceCount    invoices dated in the range
   *   byMethod        [{ id, label, receipts, payments, totalCents }]: receipts (full totals) and invoice payments
   *                   (down payments and later ones), cash, card, transfer always (in that order), then any other
   *   received        [{ ...payment, invoice }] the payments on earlier invoices, oldest first
   * }
   * Payment dates are local "YYYY-MM-DD" days. Void invoices and their payments are left out.
   */
  function drawer(records, { from, to }) {
    const fromDay = dayOf(from);
    const toDay = dayOf(to);
    const out = {
      salesCents: 0, onCreditCents: 0, receivedCents: 0, drawerCents: 0, invoiceCount: 0,
      byMethod: receipt.PAYMENT_METHODS.map((p) => ({ id: p.id, label: p.label, receipts: 0, payments: 0, totalCents: 0 })),
      received: [],
    };
    const method = (id) => {
      let m = out.byMethod.find((x) => x.id === id);
      if (!m) out.byMethod.push(m = { id, label: receipt.paymentLabel(id) || 'Other', receipts: 0, payments: 0, totalCents: 0 });
      return m;
    };
    for (const r of records || []) {
      if (!counts(r)) continue;
      const issuedHere = inRange(r, from, to);
      if (!calc.isInvoice(r)) {
        if (!issuedHere) continue;
        out.salesCents += r.totalCents;
        const m = method(r.paymentMethod);
        m.receipts++;
        m.totalCents += r.totalCents;
        continue;
      }
      let paidHere = 0;
      for (const p of r.payments || []) {
        if (!(p.date >= fromDay && p.date < toDay)) continue;
        paidHere += p.amountCents;
        const m = method(p.method);
        m.payments++;
        m.totalCents += p.amountCents;
        if (!issuedHere) {
          out.receivedCents += p.amountCents;
          out.received.push({ ...p, invoice: r });
        }
      }
      if (issuedHere) {
        out.invoiceCount++;
        out.salesCents += r.totalCents;
        out.onCreditCents += r.totalCents - paidHere;
      }
    }
    out.drawerCents = out.salesCents - out.onCreditCents + out.receivedCents;
    out.received.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || String(a.ref).localeCompare(String(b.ref)));
    return out;
  }

  /** Summary for one local calendar day ("YYYY-MM-DD"), 00:00:00 to 23:59:59.999. Adds `day` and `drawer`. */
  function daily(records, day) {
    const range = dayBounds(day);
    if (!range) throw new Error('Invalid date: ' + day);
    return { day, ...summarize(records, range), drawer: drawer(records, range) };
  }

  /** Plain-text version for WhatsApp / share text. */
  // gst false (Charge GST off and no GST that day, pdf.summaryShowsGst): no Subtotal/GST lines.
  function summaryText(s, businessName, { gst = true } = {}) {
    const fmt = money.formatCents;
    const out = [];
    if (businessName) out.push(businessName);
    const d = s.drawer;
    out.push('Daily summary ' + receipt.formatDay(s.day), '');
    out.push('Receipts: ' + (s.count - d.invoiceCount));
    if (d.invoiceCount) out.push('Invoices: ' + d.invoiceCount);
    if (gst) {
      out.push('Subtotal (excl. GST): ' + fmt(s.subtotalCents));
      out.push('GST collected: ' + fmt(s.gstCents));
    }
    out.push('Total: BZD ' + fmt(s.totalCents), '');
    if (involvesInvoices(d)) {
      out.push('On credit (not in the drawer): ' + fmt(d.onCreditCents));
      out.push('Payments received on earlier invoices: ' + fmt(d.receivedCents));
      out.push('Money in: BZD ' + fmt(d.drawerCents), '');
    }
    for (const m of d.byMethod) out.push(m.label + ': ' + (m.receipts + m.payments) + ' · ' + fmt(m.totalCents));
    if (s.excluded.voided) out.push('', s.excluded.voided + ' voided, not counted');
    return out.join('\n');
  }

  /** True when a day's money involves invoices (credit sales or payments), so the drawer differs from plain receipts. */
  function involvesInvoices(d) {
    return !!(d.invoiceCount || d.receivedCents || d.byMethod.some((m) => m.payments));
  }

  /** "daily-summary-2026-11-20.pdf" */
  function pdfFileName(s) {
    return 'daily-summary-' + s.day + '.pdf';
  }

  const api = { dayBounds, dayOf, counts, summarize, drawer, daily, involvesInvoices, summaryText, pdfFileName };

  if (isNode) module.exports = api;
  else root.summary = api;
})(typeof window !== 'undefined' ? window : globalThis);
