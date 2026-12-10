/*
 * receipt.js: receipt domain helpers. Pure functions, no DOM; depends on money.js.
 *
 * Saved receipt record:
 * {
 *   id, number, type: 'receipt', date, createdAt,          // ISO strings: date = the sale date, createdAt = when entered
 *   customer: { name, phone, tin, address },               // tin/address: '' or missing on older receipts
 *   paymentMethod: 'cash' | 'card' | 'transfer',
 *   lines: [{ description, qtyMilli, unitCents, zeroRated, netCents, gstCents }],
 *   gstRateBp, subtotalCents, taxableCents, zeroRatedCents, gstCents, totalCents,
 *   business: { name, address, phone, email, gstTin },      // snapshot at time of sale
 *   footer,
 *   gstOff?: true,                                          // saved with Settings > Charge GST off: rate 0, no GST/TIN shown
 *   voided?, voidedAt?, voidReason?,                        // set by db.voidReceipt; receipts are never deleted
 *   quoteId?, quoteNumber?                                  // set by db.saveConvertedReceipt when made from a quote
 * }
 * Back-dating (from backdate-v1): New can set the sale date up to MAX_BACKDATE_DAYS back, never in the future. A
 * back-dated record's `date` is that local day at 12:00 noon (as far from midnight as possible, so it never shifts a
 * day) and `createdAt` stays the moment it was entered. isBackdated(r) compares their LOCAL days, so every older
 * record (createdAt === date, or no createdAt) reads as not back-dated without being rewritten. No new field.
 * Quotes share this shape (minus paymentMethod, plus validUntil/notes/status fields): see js/quote.js.
 * A voided receipt keeps its number (never reused), shows VOID on screen and in the PDF,
 * and is left out of all totals (filter.summarize).
 *
 * Invoices (credit sales and down payments; rules in js/calc.js) are stored with the receipts, in the same
 * INV- number series. They keep type: 'receipt' (a sale: every sales and GST total counts the full total on
 * the invoice date, paid or not) and add:
 *   kind: 'invoice',                                    // missing on everything saved before invoices = 'receipt'
 *   dueDate: 'YYYY-MM-DD', notes: '',                   // local day, never before the invoice date
 *   payments: [{ ref: 'INV-0042-P1', date: 'YYYY-MM-DD', amountCents, method, note, at }],   // no paymentMethod
 *   history: [{ at, action: 'payment-removed' | 'edited' | 'voided', ... }]   // changes after the invoice was saved
 * A payment is not a new sale and takes no INV- number: its reference is the invoice number plus -P1, -P2...
 * Everything needed to reprint is stored on the receipt, so later changes to
 * settings, products or the GST rate never alter a past receipt.
 */
(function (root) {
  'use strict';

  const money = typeof module !== 'undefined' && module.exports ? require('./money.js') : root.money;

  const PAYMENT_METHODS = [
    { id: 'cash', label: 'Cash' },
    { id: 'card', label: 'Card' },
    { id: 'transfer', label: 'Transfer' },
  ];

  /**
   * How an invoice payment (a down payment or a later one) can be made. A superset of PAYMENT_METHODS (receipts keep
   * those three): the same ids, so every older payment stays valid, plus cheque, DigiWallet, E-Kyash and other.
   */
  const INVOICE_PAYMENT_METHODS = [
    { id: 'cash', label: 'Cash' },
    { id: 'card', label: 'Card' },
    { id: 'transfer', label: 'Bank transfer' },
    { id: 'cheque', label: 'Cheque' },
    { id: 'digiwallet', label: 'DigiWallet' },
    { id: 'ekyash', label: 'E-Kyash' },
    { id: 'other', label: 'Other' },
  ];

  /** A receipt's payment method label (an invoice-only method, e.g. in the Daily summary drawer, gets its own). */
  function paymentLabel(id) {
    const m = PAYMENT_METHODS.find((p) => p.id === id) || INVOICE_PAYMENT_METHODS.find((p) => p.id === id);
    return m ? m.label : id;
  }

  /** An invoice payment's method label: "Bank transfer" for transfer, else as paymentLabel. */
  function payLabel(id) {
    const m = INVOICE_PAYMENT_METHODS.find((p) => p.id === id);
    return m ? m.label : paymentLabel(id);
  }

  /** "2026-11-19T..." -> "19 Nov 2026" (day-first, unambiguous). */
  function formatDate(iso) {
    return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  /** Local day "2026-12-04" -> "04 Dec 2026". Parsed as a local date, never UTC (no off-by-one in Belize). */
  function formatDay(day) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
    if (!m) return '';
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
      .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  /** "2026-11-19T15:45..." -> "19 Nov 2026, 3:45 pm" (local time). */
  function formatDateTime(iso) {
    const d = new Date(iso);
    return formatDate(iso) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  }

  /** Local "YYYY-MM-DD" of a Date (receipt.js loads before filter.js). */
  const localDay = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

  /** "2026-11-20" -> local midnight Date, or null (also for impossible days like 2026-02-31). */
  function parseLocalDay(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
  }

  const MAX_BACKDATE_DAYS = 60;

  /** The sale dates New allows: { min, max } as local "YYYY-MM-DD" (today - 60 days to today). */
  function saleDayLimits(now = new Date()) {
    const min = new Date(now.getFullYear(), now.getMonth(), now.getDate() - MAX_BACKDATE_DAYS);
    return { min: localDay(min), max: localDay(now) };
  }

  /** '' if `day` ('' = today) is an allowed sale date, else the message to show under the Date row. */
  function saleDayError(day, now = new Date()) {
    if (!day) return '';
    if (!parseLocalDay(day)) return 'Pick the date of the sale.';
    const { min, max } = saleDayLimits(now);
    if (day > max) return "The sale date can't be in the future.";
    if (day < min) return 'You can back-date up to ' + MAX_BACKDATE_DAYS + ' days (back to ' + formatDay(min) + ').';
    return '';
  }

  /** The stored `date` for sale day `day`: today ('' or today's day) is the real moment; an earlier day is local noon. */
  function saleDateIso(day, now = new Date()) {
    if (!day || day === localDay(now)) return now.toISOString();
    const d = parseLocalDay(day);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).toISOString();
  }

  /** True if r was entered on a later local day than its sale date. Older records (createdAt === date) never are. */
  function isBackdated(r) {
    if (!r || !r.createdAt || !r.date) return false;
    const c = new Date(r.createdAt);
    const d = new Date(r.date);
    if (isNaN(c) || isNaN(d)) return false;
    return localDay(c) !== localDay(d);
  }

  /** The sale date for app screens: date and time, or the date only when back-dated (its noon time is not real). */
  function saleDateText(r) {
    return isBackdated(r) ? formatDate(r.date) : formatDateTime(r.date);
  }

  /**
   * "Entered 29 Nov" (long: "Entered 29 Nov 2026, 3:45 pm") for a back-dated record, else ''. App screens only:
   * PDFs and WhatsApp texts show the sale date alone.
   */
  function enteredText(r, { long = false } = {}) {
    if (!isBackdated(r)) return '';
    return 'Entered ' + (long ? formatDateTime(r.createdAt)
      : new Date(r.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
  }

  /** Sale day `day` is in an earlier calendar month than today (local). */
  function inEarlierMonth(day, now = new Date()) {
    return !!parseLocalDay(day) && day.slice(0, 7) < localDay(now).slice(0, 7);
  }

  /** "2026-10-14" -> "October" ("December 2025" when it is not this year). */
  function monthName(day, now = new Date()) {
    const d = parseLocalDay(day);
    if (!d) return '';
    const name = d.toLocaleDateString('en-GB', { month: 'long' });
    return d.getFullYear() === now.getFullYear() ? name : name + ' ' + d.getFullYear();
  }

  /**
   * Build a receipt record (without id/number) from validated input.
   * input = { customer: {name, phone, tin?, address?}, paymentMethod, lines: [{description, qtyMilli, unitCents, zeroRated}],
   *           saleDay?: 'YYYY-MM-DD' (local; missing or '' = today) }
   * Throws if saleDay is not allowed (saleDayError), so a bad date is never saved.
   */
  function buildReceipt(input, settings, now = new Date()) {
    const dayErr = saleDayError(input.saleDay || '', now);
    if (dayErr) throw new Error('Not saved: ' + dayErr);
    const lines = input.lines.map((l) => ({
      description: l.description.trim(),
      qtyMilli: l.qtyMilli,
      unitCents: l.unitCents,
      zeroRated: !!l.zeroRated,
    }));
    // Charge GST off (settings.gstEnabled false): rate 0, so every line's GST is 0. The zero-rated flags are kept.
    const gstOff = settings.gstEnabled === false;
    const rateBp = gstOff ? 0 : settings.gstRateBp;
    const t = money.calcTotals(lines, rateBp);
    return {
      type: 'receipt',
      date: saleDateIso(input.saleDay || '', now),
      createdAt: now.toISOString(),
      customer: {
        name: (input.customer.name || '').trim(),
        phone: (input.customer.phone || '').trim(),
        tin: (input.customer.tin || '').trim(),
        address: (input.customer.address || '').trim(),
      },
      paymentMethod: input.paymentMethod,
      lines: lines.map((l, i) => ({ ...l, netCents: t.lines[i].netCents, gstCents: t.lines[i].gstCents })),
      gstRateBp: rateBp,
      subtotalCents: t.subtotalCents,
      taxableCents: t.taxableCents,
      zeroRatedCents: t.zeroRatedCents,
      gstCents: t.gstCents,
      totalCents: t.totalCents,
      business: { ...settings.business },
      footer: settings.receiptFooter || '',
      ...(gstOff ? { gstOff: true } : {}),
    };
  }

  /**
   * Does this saved record show GST (GST lines, rate column, business and customer TIN)? Decided by the record,
   * never by the current setting: everything saved before the GST setting existed (no gstOff) shows it as always,
   * and so does any record that actually charged GST.
   */
  function showsGst(r) {
    return !(r && r.gstOff === true && !r.gstCents);
  }

  /**
   * The one-time default for Settings > Charge GST on an install (or backup) that has no choice saved yet:
   * on if any receipt, invoice or quote charged GST, otherwise off.
   */
  function gstUsed(...lists) {
    return lists.some((list) => (list || []).some((r) => r && Number(r.gstCents) > 0));
  }

  /**
   * Build an invoice (a credit sale) without id/number: the receipt snapshot (type 'receipt') with kind 'invoice',
   * no payment method, a due date, notes, and the down payment (if any) as its first payment, dated on the invoice's
   * sale date (the deposit was taken at the sale; today unless back-dated). `at` is still when it was entered.
   * input = { customer, lines, dueDate, notes, downPayment: { amountCents, method } | null }
   * db.js gives the down payment its reference ("INV-0042-P1") once the invoice has its number, and refuses
   * the invoice unless calc.validateInvoice passes.
   */
  function buildInvoice(input, settings, now = new Date()) {
    const r = buildReceipt({ ...input, paymentMethod: undefined }, settings, now);
    delete r.paymentMethod;
    const dp = input.downPayment;
    const payments = dp
      ? [{ ref: '', date: localDay(new Date(r.date)), amountCents: dp.amountCents, method: dp.method, note: 'Down payment', at: r.createdAt }]
      : [];
    return { ...r, kind: 'invoice', dueDate: input.dueDate, notes: String(input.notes || '').trim(), payments, history: [] };
  }

  /**
   * The record with every line value and total recalculated from its lines (qtyMilli, unitCents,
   * zeroRated) and gstRateBp, so a save never trusts a total it was handed. Throws if a line or the
   * rate is not a valid whole number in range. Used by db.js on every receipt/quote save.
   */
  function withTotals(record) {
    const bad = (msg) => { throw new Error('Not saved: ' + msg); };
    const rate = record.gstRateBp;
    if (!Number.isSafeInteger(rate) || rate < 0 || rate > 10000) bad('the GST rate must be 0 to 100%.');
    if (!Array.isArray(record.lines) || !record.lines.length) bad('add at least one item.');
    record.lines.forEach((l, i) => {
      const n = 'line ' + (i + 1);
      if (!String(l.description || '').trim()) bad(n + ' needs a description.');
      if (!Number.isSafeInteger(l.qtyMilli) || l.qtyMilli <= 0 || l.qtyMilli > money.MAX_QTY_MILLI) bad(n + ' has an invalid quantity.');
      if (!Number.isSafeInteger(l.unitCents) || l.unitCents < 0 || l.unitCents > money.MAX_PRICE_CENTS) bad(n + ' has an invalid price.');
    });
    const t = money.calcTotals(record.lines.map((l) => ({ qtyMilli: l.qtyMilli, unitCents: l.unitCents, zeroRated: !!l.zeroRated })), rate);
    return {
      ...record,
      lines: record.lines.map((l, i) => ({ ...l, zeroRated: !!l.zeroRated, netCents: t.lines[i].netCents, gstCents: t.lines[i].gstCents })),
      subtotalCents: t.subtotalCents,
      taxableCents: t.taxableCents,
      zeroRatedCents: t.zeroRatedCents,
      gstCents: t.gstCents,
      totalCents: t.totalCents,
    };
  }

  /** Plain-text summary for WhatsApp / share text. Works for receipts, quotes (type 'quote') and invoices (kind 'invoice'). */
  function summaryText(r) {
    const isQuote = r.type === 'quote';
    const isInvoice = r.kind === 'invoice';
    const out = [];
    if (r.business && r.business.name) out.push(r.business.name);
    out.push((isQuote ? 'Quotation ' : isInvoice ? 'Invoice ' : 'Receipt ') + r.number + ' (' + formatDate(r.date) + ')'
      + (r.voided ? ' - VOID' : '') + (isQuote && r.cancelledAt ? ' - CANCELLED' : ''));
    out.push('');
    for (const l of r.lines) {
      out.push(money.formatQty(l.qtyMilli) + ' x ' + l.description + ': ' + money.formatCents(l.netCents)
        + (l.zeroRated && showsGst(r) ? ' (zero-rated)' : ''));
    }
    out.push('');
    const gst = showsGst(r);
    if (gst) {
      out.push('Subtotal: ' + money.formatCents(r.subtotalCents));
      out.push('GST (' + money.formatRate(r.gstRateBp) + '%): ' + money.formatCents(r.gstCents));
    }
    out.push('Total: BZD ' + money.formatCents(r.totalCents));
    if (isQuote) {
      if (r.validUntil) out.push('Valid until: ' + formatDay(r.validUntil));
      if (r.notes) out.push('', r.notes);
    } else if (isInvoice) {
      // Same sums as calc.amountPaid/balance (receipt.js loads before calc.js).
      const paid = (r.payments || []).reduce((sum, p) => sum + p.amountCents, 0);
      const due = Math.max(0, r.totalCents - paid);
      out.push('Paid: ' + money.formatCents(paid));
      out.push(due ? 'Balance due: BZD ' + money.formatCents(due) : 'Balance due: $0.00 (paid in full)');
      if (due && r.dueDate) out.push('Due date: ' + formatDay(r.dueDate));
      if (r.notes) out.push('', r.notes);
    } else {
      out.push('Paid by: ' + paymentLabel(r.paymentMethod));
    }
    if (gst && r.business && r.business.gstTin) out.push('GST TIN: ' + r.business.gstTin);
    return out.join('\n');
  }

  /**
   * Plain-text "Payment received" for WhatsApp: one payment on invoice `inv`, with figures from calc.paymentFigures
   * (as they stood at that payment). Not a sale: no items, no GST.
   */
  function paymentText(inv, f) {
    const p = f.payment;
    const out = [];
    if (inv.business && inv.business.name) out.push(inv.business.name);
    out.push('Payment received ' + p.ref + ' (' + formatDay(p.date) + ')');
    out.push('For invoice ' + inv.number + (inv.voided ? ' (VOID)' : ''));
    out.push('');
    out.push('Amount paid: BZD ' + money.formatCents(p.amountCents) + ' (' + payLabel(p.method) + ')');
    out.push('Total paid to date: ' + money.formatCents(f.paidToDateCents) + ' of ' + money.formatCents(inv.totalCents));
    out.push('Balance remaining: ' + money.formatCents(f.balanceAfterCents) + (f.balanceAfterCents ? '' : ' (paid in full)'));
    if (showsGst(inv) && inv.business && inv.business.gstTin) out.push('GST TIN: ' + inv.business.gstTin);
    return out.join('\n');
  }

  /**
   * Phone number for wa.me (digits only, with country code).
   * Belize numbers are 7 digits; those get the 501 country code. Returns '' if unusable.
   */
  function whatsappNumber(phone) {
    let d = String(phone || '').replace(/\D/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    if (d.length === 7) d = '501' + d;
    return d.length >= 8 ? d : '';
  }

  /** wa.me link. With no usable phone, WhatsApp asks who to send to. */
  function whatsappUrl(phone, text) {
    return 'https://wa.me/' + whatsappNumber(phone) + '?text=' + encodeURIComponent(text);
  }

  /** "INV-0001" -> "INV-0001.pdf" (safe for any filesystem). */
  function pdfFileName(r) {
    return String(r.number).replace(/[^\w.-]+/g, '_') + '.pdf';
  }

  const api = { PAYMENT_METHODS, INVOICE_PAYMENT_METHODS, paymentLabel, payLabel, formatDate, formatDay, formatDateTime,
    MAX_BACKDATE_DAYS, localDay, parseLocalDay, saleDayLimits, saleDayError, saleDateIso, isBackdated, saleDateText, enteredText, inEarlierMonth, monthName,
    buildReceipt, buildInvoice, withTotals, showsGst, gstUsed, summaryText, paymentText, whatsappNumber, whatsappUrl, pdfFileName };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.receipt = api;
})(typeof window !== 'undefined' ? window : globalThis);
