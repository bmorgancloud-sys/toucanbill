/*
 * views/summary.js: Daily Summary (#/summary or #/summary/<YYYY-MM-DD>), opened from History.
 * Sales (receipts + invoices issued that day: count, subtotal, GST collected, total), the money that came in
 * (on credit, payments received on earlier invoices, money in) by payment method, the day's receipts and
 * invoices and the payments received, plus Share PDF / Download PDF. The maths is js/summary.js (pure:
 * summarize + drawer); the PDF is pdf.summaryBlob. Quotes, voided receipts and void invoices are never counted.
 * A day with receipts only looks as it always did: the credit lines appear only when invoices are involved.
 */
(function () {
  'use strict';
  const { h, empty } = ui;
  const fmt = (c) => money.formatCents(c);
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();

  function row(label, value, cls) {
    return h('tr', cls ? { class: cls } : null, h('th', null, label), h('td', null, value));
  }

  // gst false (Charge GST off and no GST that day): just the counts and the Total.
  function totalsCard(s, gst = true) {
    const invoices = s.drawer.invoiceCount;
    return h('section', { class: 'card' },
      h('h2', null, 'Sales'),
      h('table', { class: 'totals' }, h('tbody', null,
        row('Receipts', String(s.count - invoices)),
        invoices ? row('Invoices', String(invoices)) : null,
        gst ? row('Subtotal (excl. GST)', fmt(s.subtotalCents)) : null,
        gst && s.zeroRatedCents ? row('of which zero-rated / exempt', fmt(s.zeroRatedCents)) : null,
        gst && s.byRate.length > 1 ? s.byRate.map((x) => row('GST at ' + money.formatRate(x.gstRateBp) + '%', fmt(x.gstCents))) : null,
        gst ? row('GST collected', fmt(s.gstCents)) : null,
        row('Total (BZD)', h('span', { class: 'total-value' }, fmt(s.totalCents)), 'grand'))));
  }

  /** "1 receipt", "2 payments", "1 receipt + 2 payments"; "0 receipts" for an unused method. Wraps only at the "+". */
  function countText(m) {
    const parts = [];
    if (m.receipts || !m.payments) parts.push(plural(m.receipts, 'receipt'));
    if (m.payments) parts.push(plural(m.payments, 'payment'));
    return parts.map((p) => p.replace(' ', ' ')).join(' + ');
  }

  /** Money in: what reached the drawer, by payment method. With invoices, how sales turn into money in. */
  function paymentCard(s) {
    const d = s.drawer;
    const entries = d.byMethod.reduce((n, m) => n + m.receipts + m.payments, 0);
    return h('section', { class: 'card' },
      h('h2', null, 'Money in, by payment method'),
      summary.involvesInvoices(d) ? h('table', { class: 'totals money-table' }, h('tbody', null,
        row('Sales', fmt(d.salesCents)),
        row('On credit (not in the drawer)', (d.onCreditCents ? '−' : '') + fmt(d.onCreditCents)),
        row('Payments received on earlier invoices', (d.receivedCents ? '+' : '') + fmt(d.receivedCents)),
        row('Money in', h('span', { class: 'total-value' }, fmt(d.drawerCents)), 'grand'))) : null,
      h('table', { class: 'totals pay-table' },
        h('tbody', null, d.byMethod.map((m) =>
          h('tr', null,
            h('th', null, m.label),
            h('td', { class: 'pay-count' }, countText(m)),
            h('td', null, fmt(m.totalCents))))),
        h('tfoot', null, h('tr', { class: 'grand' },
          h('th', null, 'Total'),
          h('td', { class: 'pay-count' }, String(entries)),
          h('td', null, fmt(d.drawerCents))))));
  }

  /** The day's receipts and invoices; an invoice says what was paid on it that day, or "on credit". */
  function receiptsCard(s) {
    const invoices = s.drawer.invoiceCount;
    return h('section', { class: 'card' },
      h('h2', null, invoices ? 'Receipts and invoices' : 'Receipts'),
      h('ul', { class: 'list' }, s.receipts.map((r) => {
        const inv = calc.isInvoice(r);
        let how = receipt.paymentLabel(r.paymentMethod);
        if (inv) {
          const paid = (r.payments || []).filter((p) => p.date === s.day).reduce((n, p) => n + p.amountCents, 0);
          how = 'Invoice · ' + (paid ? fmt(paid) + ' paid' : 'on credit');
        }
        return h('li', null, h('a', { class: 'list-row', href: (inv ? '#/invoice/' : '#/receipt/') + r.id },
          h('span', { class: 'list-main' },
            h('span', { class: 'list-title' }, h('span', { class: 'list-title-text' }, r.number)),
            h('span', { class: 'list-sub' }, (r.customer && r.customer.name) || 'Walk-in')),
          h('span', { class: 'list-end' },
            h('span', { class: 'list-amount' }, fmt(r.totalCents)),
            // A back-dated sale has no real time of day (stored at noon): say so instead.
            h('span', { class: 'list-sub' }, (receipt.isBackdated(r) ? 'Back-dated' : time(r.date)) + ' · ' + how))));
      })));
  }

  /** Payments received that day on invoices from earlier days (not sales: the sale was counted on the invoice's date). */
  function receivedCard(s) {
    const list = s.drawer.received;
    if (!list.length) return null;
    return h('section', { class: 'card' },
      h('h2', null, 'Payments received on earlier invoices'),
      h('ul', { class: 'list' }, list.map((p) =>
        h('li', null, h('a', { class: 'list-row', href: '#/invoice/' + p.invoice.id },
          h('span', { class: 'list-main' },
            h('span', { class: 'list-title' }, h('span', { class: 'list-title-text' }, p.ref)),
            h('span', { class: 'list-sub' }, (p.invoice.customer && p.invoice.customer.name) || 'Customer')),
          h('span', { class: 'list-end' },
            h('span', { class: 'list-amount' }, fmt(p.amountCents)),
            h('span', { class: 'list-sub' }, receipt.paymentLabel(p.method))))))));
  }

  function voidNote(s) {
    const n = s.excluded.voided;
    return n ? h('p', { class: 'list-summary' }, n + (n === 1 ? ' voided receipt' : ' voided receipts') + ' not counted.') : null;
  }

  async function render({ el, params }) {
    const today = summary.dayOf(new Date());
    let day = summary.dayBounds(params[0]) ? params[0] : today;

    const dateInput = h('input', { type: 'date', value: day, max: today, required: true });
    const body = h('div', { class: 'summary-body' });
    el.append(h('div', { class: 'filters' }, ui.field('Date', dateInput)), body);

    const [all, business, gstEnabled] = await Promise.all([db.getAll('receipts'), db.getSetting('business'), db.getSetting('gstEnabled')]);
    let seq = 0;

    async function show() {
      const mine = ++seq;
      const s = summary.daily(all, day);
      const d = s.drawer;
      if (!s.count && !d.received.length) {   // no sales, and no money in on earlier invoices
        body.replaceChildren(...[empty('No receipts on this date'), voidNote(s)].filter(Boolean));
        return;
      }
      const name = business && business.name;
      const gst = pdf.summaryShowsGst(s, { gstEnabled });
      const receipts = s.count - d.invoiceCount;
      const share = detail.sharePanel(null, {
        shareTitle: 'Daily summary ' + receipt.formatDay(day),
        shareText: (name ? name + ' · ' : '') + 'Daily summary ' + receipt.formatDay(day) + ': ' + plural(receipts, 'receipt') + ', '
          + (d.invoiceCount ? plural(d.invoiceCount, 'invoice') + ', ' : '') + 'total ' + fmt(s.totalCents)
          + (summary.involvesInvoices(d) ? ', money in ' + fmt(d.drawerCents) : ''),
        waText: summary.summaryText(s, name, { gst }),
        fileName: summary.pdfFileName(s),
        makeBlob: () => pdf.summaryBlob(s),
      });
      body.replaceChildren(...[
        totalsCard(s, gst),
        paymentCard(s),
        h('div', { class: 'form-actions' }, share.nodes),
        s.count ? receiptsCard(s) : null,
        receivedCard(s),
        voidNote(s),
      ].filter(Boolean));
      if (mine === seq) await share.start();
    }

    dateInput.addEventListener('change', () => {
      if (!summary.dayBounds(dateInput.value)) return; // cleared or half-typed
      day = dateInput.value;
      history.replaceState(null, '', '#/summary/' + day);
      show();
    });

    await show();
  }

  (window.Views = window.Views || {}).summary = { render };
})();
