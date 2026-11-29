/*
 * views/invoices.js: the invoice list (#/invoices), the Invoices side of the History tab, newest first.
 * The History search (number, name, phone, amount) and status chips All / Unpaid / Overdue / Paid / Void:
 * Unpaid includes part paid; overdue invoices are only under Overdue (calc.listStatus). Status is computed,
 * so Overdue updates itself. The summary adds up what the listed invoices still owe (void ones owe nothing).
 * Detail is views/invoice.js (#/invoice/<id>).
 */
(function () {
  'use strict';
  const { h, empty } = ui;

  const DEBOUNCE_MS = 200;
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

  /** "4 invoices · $650.00 owed ($200.00 overdue)" for what is listed. */
  function summaryText(s) {
    return plural(s.count, 'invoice') + ' · ' + fmt(s.owedCents) + ' owed' + (s.overdueCents ? ' (' + fmt(s.overdueCents) + ' overdue)' : '');
  }

  async function render({ el }) {
    const newBtn = h('a', { class: 'btn btn-block list-new', href: '#/new', onclick: () => window.Views.new.prefer('invoice') }, '+ New invoice');
    const all = (await db.getAll('receipts')).filter(calc.isInvoice);
    el.append(window.Views.history.listSwitch('invoices'));
    if (!all.length) {
      el.append(empty('No invoices yet. An invoice is a sale paid later, with or without a down payment.'), newBtn);
      return;
    }

    // ---- Controls ----
    const search = h('input', {
      type: 'search', value: state.query, placeholder: 'Number, name, phone or amount',
      'aria-label': 'Search invoices', autocomplete: 'off', enterkeyhint: 'search',
    });
    const statusRow = ui.chipGroup({
      name: 'istatus', legend: 'Status', options: calc.LIST_FILTERS, value: state.status,
      onChange: (id) => { state.status = id; update(); },
    });

    const summary = h('p', { class: 'list-summary', role: 'status', 'aria-live': 'polite' });
    const list = h('ul', { class: 'list' });

    function update() {
      const now = new Date();
      const shown = filter.apply(all, { ...state, now, statusOf: calc.listStatus });
      summary.textContent = shown.length ? summaryText(calc.owedSummary(shown, now)) : '';
      list.replaceChildren(...(shown.length ? shown.map((r) => row(r, now)) : [h('li', null, empty('No invoices found'))]));
    }

    let timer;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.query = search.value; update(); }, DEBOUNCE_MS);
    });
    search.addEventListener('search', () => { clearTimeout(timer); state.query = search.value; update(); }); // clear (x) / Enter

    el.append(
      newBtn,
      h('div', { class: 'filters' }, search, statusRow),
      summary,
      list);
    update();
  }

  /** Open next on one customer's invoices (Stats > Payments due): search for them, any status. */
  function filterTo(query) {
    state.query = String(query || '');
    state.status = 'all';
  }

  (window.Views = window.Views || {}).invoices = { render, filterTo };
})();
