/*
 * views/statement.js: a saved customer's statement (#/statement/<customerId>), opened from the customer's page.
 * Range chips This month (default) / Last month / Custom (From / To), "Include receipts" (off by default), then the
 * business, the customer and period, the balances (opening, invoices, payments, closing, overdue as of the period
 * end), the aging line and the lines with a running balance. No activity and nothing owed: a friendly empty state.
 * Maths in js/statement.js (pure; matched like "Owes $X": phone first, then name). Amounts show as $, with
 * "All amounts in BZ$". No GST column. Share / Download PDF: pdf.statementBlob through detail.sharePanel.
 */
(function () {
  'use strict';
  const { h, empty, field } = ui;
  const fmt = (c) => money.formatCents(c);

  function row(label, value, cls) {
    return h('tr', cls ? { class: cls } : null, h('th', null, label), h('td', null, value));
  }

  function balancesCard(s) {
    return h('section', { class: 'card statement-balances' },
      h('table', { class: 'totals' }, h('tbody', null,
        row('Opening balance (' + receipt.formatDay(s.from) + ')', fmt(s.openingCents)),
        row(s.includeReceipts ? 'Charges' : 'Invoices', '+' + fmt(s.chargesCents)),
        row('Payments', '−' + fmt(s.creditsCents)),
        row('Closing balance (' + receipt.formatDay(s.to) + ')', h('span', { class: 'total-value' }, fmt(s.closingCents)), 'grand'),
        row('Overdue on ' + receipt.formatDay(s.to), fmt(s.overdueCents), s.overdueCents ? 'is-overdue' : null))),
      s.closingCents > 0 ? h('div', { class: 'aging', role: 'group', 'aria-label': 'Aging' },
        statement.AGING.map((a) => h('div', { class: 'aging-cell' + (a.key !== 'currentCents' && s.aging[a.key] ? ' is-overdue' : '') },
          h('span', { class: 'aging-label' }, a.label),
          h('span', { class: 'aging-amount' }, fmt(s.aging[a.key]))))) : null,
      h('p', { class: 'field-hint statement-currency' }, 'All amounts in BZ$.'));
  }

  function linesCard(s) {
    const rows = s.lines.map((l) => {
      const href = (l.kind === 'sale' || l.kind === 'sale-payment' ? '#/receipt/' : '#/invoice/') + l.id;
      const charge = l.chargeCents > 0;
      return h('li', null, h('a', { class: 'list-row statement-line', href },
        h('span', { class: 'list-main' },
          h('span', { class: 'list-title' }, h('span', { class: 'list-title-text' }, l.text)),
          h('span', { class: 'list-sub' }, receipt.formatDay(l.day))),
        h('span', { class: 'list-end' },
          h('span', { class: 'list-amount' + (charge ? '' : ' is-credit') }, (charge ? '+' : '−') + fmt(charge ? l.chargeCents : l.creditCents)),
          h('span', { class: 'list-sub' }, 'Bal ' + fmt(l.balanceCents)))));
    });
    return h('section', { class: 'card' },
      h('h2', null, 'Activity'),
      rows.length ? h('ul', { class: 'list' }, rows) : h('p', { class: 'list-summary' }, 'No invoices or payments in this period.'));
  }

  async function render({ el, params, setTitle }) {
    const customer = await db.get('customers', Number(params[0]));
    if (!customer) {
      el.append(empty('This customer no longer exists.'), h('a', { class: 'btn btn-secondary btn-block', href: '#/customers' }, 'Back to customers'));
      return;
    }
    setTitle('Statement');
    const state = { preset: 'this-month', fromDay: '', toDay: '', includeReceipts: false };
    const now = new Date();
    const fromDay = h('input', { type: 'date' });
    const toDay = h('input', { type: 'date', max: filter.dayString(now) });
    const custom = h('div', { class: 'date-range', hidden: true }, field('From', fromDay), field('To', toDay));
    const chips = ui.chipGroup({
      name: 'statement-range', legend: 'Period', options: statement.RANGES, value: state.preset,
      onChange: (id) => {
        state.preset = id;
        custom.hidden = id !== 'custom';
        if (id === 'custom' && !fromDay.value) {   // start from this month, so the dates are never blank
          const p = statement.period('this-month', new Date());
          fromDay.value = state.fromDay = p.from;
          toDay.value = state.toDay = p.to;
        }
        show();
      },
    });
    fromDay.addEventListener('change', () => { state.fromDay = fromDay.value; show(); });
    toDay.addEventListener('change', () => { state.toDay = toDay.value; show(); });
    const receiptsBox = h('input', { type: 'checkbox' });
    receiptsBox.addEventListener('change', () => { state.includeReceipts = receiptsBox.checked; show(); });
    const body = h('div', { class: 'statement-body' });

    el.append(
      h('div', { class: 'filters' }, chips, custom,
        ui.checkbox('Include receipts', receiptsBox, 'Receipts are paid in full: each shows as a charge and a payment.')),
      body);

    const [records, settings] = await Promise.all([db.getAll('receipts'), db.getSettings()]);
    const business = settings.business || {};
    let current = null;

    function show() {
      const p = statement.period(state.preset, new Date(), state.fromDay, state.toDay);
      if (p.error) {
        body.replaceChildren(h('p', { class: 'field-error', role: 'alert' }, p.error));
        return;
      }
      const s = statement.build(records, customer, { ...p, includeReceipts: state.includeReceipts });
      current = s;
      const head = h('section', { class: 'card statement-head' },
        h('h2', null, 'Statement'),
        h('div', null, h('strong', null, s.customer.name)),
        s.customer.phone ? h('div', { class: 'list-sub' }, s.customer.phone) : null,
        h('div', { class: 'list-sub' }, 'Period: ' + statement.periodText(s)),
        h('div', { class: 'list-sub' }, 'Generated ' + receipt.formatDateTime(new Date().toISOString())));
      if (s.empty) {
        body.replaceChildren(head, empty('All clear! ' + (s.customer.name || 'This customer') + ' has no invoices or payments in this period, and owes nothing.'));
        return;
      }
      body.replaceChildren(detail.businessCard(business, false), head, balancesCard(s), linesCard(s), ...shareNodes(s));
    }

    // Share / Download PDF (Phase 3). Rebuilt with every change, so a stale PDF is never shared.
    function shareNodes(s) {
      if (!window.pdf || !pdf.statementBlob) return [];
      const panel = detail.sharePanel(null, {
        shareTitle: 'Statement ' + s.customer.name,
        shareText: 'Statement for ' + s.customer.name + ' (' + statement.periodText(s) + '): closing balance ' + fmt(s.closingCents),
        fileName: statement.fileName(s),
        makeBlob: () => pdf.statementBlob(s),
        waText: statement.text(s, { businessName: business.name, instructions: settings.paymentInstructions }),
        phone: s.customer.phone,
      });
      queueMicrotask(() => { if (current === s) panel.start(); });
      return [h('div', { class: 'form-actions statement-share' }, panel.nodes)];
    }

    show();
    // From Statements > Send: drop "/send" (a reload shouldn't repeat it) and bring Share PDF into view.
    if (params[1] === 'send') {
      history.replaceState(null, '', '#/statement/' + customer.id);
      const share = el.querySelector('.statement-share');
      if (share) share.scrollIntoView({ block: 'center' });
    }
  }

  (window.Views = window.Views || {}).statement = { render };
})();
