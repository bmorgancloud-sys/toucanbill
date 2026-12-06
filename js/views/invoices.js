/*
 * views/invoices.js: the invoice list (#/invoices), the Invoices side of the History tab, newest first.
 * The same search box and date-range chips as Receipts (ui.searchAndDates: number, name, phone, amount; dates by the
 * invoice date, so a back-dated invoice falls on its sale date), and status chips All / Unpaid / Part paid / Paid /
 * Overdue / Voided: each is one calc.status value, so an overdue invoice (balance > 0, past due) is only under Overdue.
 * Status is computed, so Overdue updates itself. The totals line (calc.listTotals) adds up what is listed: count,
 * invoiced, paid, balance (void ones listed but not counted). "Print / Share PDF" prints the list as filtered.
 * Detail is views/invoice.js (#/invoice/<id>).
 */
(function () {
  'use strict';
  const { h, empty } = ui;

  const fmt = (c) => money.formatCents(c);
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  // Kept across visits, so coming back from an invoice shows the same results.
  const state = { query: '', preset: 'all', fromDay: '', toDay: '', status: 'all' };

  function row(r, now) {
    const status = calc.status(r, now);
    const late = calc.daysOverdue(r, now);
    return h('li', null,
      h('a', { class: 'list-row' + (r.voided ? ' is-void' : ''), href: '#/invoice/' + r.id },
        h('span', { class: 'list-main' },
          h('span', { class: 'list-title' }, h('span', { class: 'list-title-text' }, r.number), window.Views.invoice.statusBadge(status)),
          h('span', { class: 'list-sub' }, r.customer.name || 'No customer name'),
          h('span', { class: 'list-sub' }, receipt.formatDate(r.date)),
          receipt.isBackdated(r) ? h('span', { class: 'list-sub list-entered' }, receipt.enteredText(r)) : null,
          late ? h('span', { class: 'list-sub list-overdue' }, plural(late, 'day') + ' overdue') : null),
        h('span', { class: 'list-end' },
          h('span', { class: 'list-amount' }, fmt(calc.balance(r)) + ' owed'),
          h('span', { class: 'list-sub' }, 'of ' + fmt(r.totalCents)))));
  }

  /** "4 invoices · Invoiced $1,000.00 · Paid $460.00 · Balance $540.00 ($100.00 overdue)" for what is listed. */
  function summaryText(t) {
    let text = plural(t.count, 'invoice') + ' · Invoiced ' + fmt(t.invoicedCents) + ' · Paid ' + fmt(t.paidCents)
      + ' · Balance ' + fmt(t.owedCents) + (t.overdueCents ? ' (' + fmt(t.overdueCents) + ' overdue)' : '');
    if (t.voided) text += ' · ' + t.voided + ' void, not counted';
    return text;
  }

  /** What "Print / Share PDF" prints and sends for the listed invoices. */
  function shareSpec(shown, business) {
    const now = new Date();
    const t = calc.listTotals(shown, now);
    const filters = filter.describe({ ...state, now }, calc.LIST_FILTERS);
    const totals = [
      ['Invoices', String(t.count)],
      ['Total invoiced', fmt(t.invoicedCents)],
      ['Total paid', fmt(t.paidCents)],
      ['Balance outstanding', fmt(t.owedCents)],
    ];
    if (t.overdueCents) totals.push(['Overdue', fmt(t.overdueCents)]);
    if (t.voided) totals.push(['Void (not counted)', String(t.voided)]);
    return {
      title: 'Invoices',
      fileName: 'invoices-' + filter.dayString(now) + '.pdf',
      waText: detail.listText(business, 'Invoices', filters, totals),
      spec: { kind: 'invoices', records: shown, filters, totals, now },
    };
  }

  async function render({ el }) {
    const newBtn = h('a', { class: 'btn btn-block list-new', href: '#/new', onclick: () => window.Views.new.prefer('invoice') }, '+ New invoice');
    const [records, business] = await Promise.all([db.getAll('receipts'), db.getSetting('business')]);
    const all = records.filter(calc.isInvoice);
    el.append(window.Views.history.listSwitch('invoices'));
    if (!all.length) {
      el.append(empty('No invoices yet. An invoice is a sale paid later, with or without a down payment.'), newBtn);
      return;
    }

    // ---- Controls ----
    const searchDates = ui.searchAndDates({ state, label: 'Search invoices', onChange: () => update() });
    const statusRow = ui.chipGroup({
      name: 'istatus', legend: 'Status', options: calc.LIST_FILTERS, value: state.status,
      onChange: (id) => { state.status = id; update(); },
    });
    statusRow.classList.add('chips-3x2');   // six chips, "Part paid" among them: 3 + 3 on phones

    const summary = h('p', { class: 'list-summary', role: 'status', 'aria-live': 'polite' });
    const list = h('ul', { class: 'list' });
    let shown = [];
    const share = detail.listShare(() => shareSpec(shown, business));
    const shareRow = h('div', { class: 'list-share-row' }, share.nodes);

    function update() {
      const now = new Date();
      shown = filter.apply(all, { ...state, now, statusOf: calc.status });
      summary.textContent = shown.length ? summaryText(calc.listTotals(shown, now)) : '';
      share.close();
      shareRow.hidden = !shown.length;
      list.replaceChildren(...(shown.length ? shown.map((r) => row(r, now)) : [h('li', null, empty('No invoices found'))]));
    }

    el.append(
      newBtn,
      h('div', { class: 'filters' }, searchDates, statusRow),
      summary,
      shareRow,
      list);
    update();
  }

  /** Open next on one customer's invoices (Stats > Payments due, Customers): search for them, any status or date. */
  function filterTo(query) {
    state.query = String(query || '');
    state.status = 'all';
    state.preset = 'all';
  }

  (window.Views = window.Views || {}).invoices = { render, filterTo };
})();
