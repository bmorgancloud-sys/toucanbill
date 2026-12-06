/*
 * views/history.js: saved receipts list (#/history) with search, date and status filters,
 * a count/total summary (voided receipts excluded from the total), Print / Share PDF of the filtered list
 * (detail.listShare) and a backup reminder. The search + date chips are ui.searchAndDates, shared with Invoices.
 * A Receipts / Invoices switch at the top leads to the invoice list (views/invoices.js, #/invoices); invoices
 * are not listed here. Matching logic lives in js/filter.js. Receipt detail is views/receipt.js (#/receipt/<id>).
 */
(function () {
  'use strict';
  const { h, empty } = ui;

  // Kept across visits, so coming back from a receipt shows the same results.
  const state = { query: '', preset: 'all', fromDay: '', toDay: '', status: 'all' };

  /** Receipts / Invoices: the two halves of the History tab (#/history and #/invoices). */
  function listSwitch(active) {
    return h('fieldset', { class: 'segmented segmented-2 list-switch' },
      h('legend', { class: 'visually-hidden' }, 'Receipts or invoices'),
      [['receipts', 'Receipts', '#/history'], ['invoices', 'Invoices', '#/invoices']].map(([id, label, hash]) => [
        h('input', {
          type: 'radio', name: 'history-list', id: 'list-' + id, value: id, checked: id === active,
          onchange: () => { location.hash = hash; },
        }),
        h('label', { for: 'list-' + id }, label),
      ]));
  }

  function row(r) {
    return h('li', null,
      h('a', { class: 'list-row' + (r.voided ? ' is-void' : ''), href: '#/receipt/' + r.id },
        h('span', { class: 'list-main' },
          h('span', { class: 'list-title' }, h('span', { class: 'list-title-text' }, r.number), r.voided ? h('span', { class: 'badge badge-void' }, 'VOID') : null),
          h('span', { class: 'list-sub' }, r.customer.name || 'Walk-in'),
          h('span', { class: 'list-sub' }, receipt.saleDateText(r)),
          receipt.isBackdated(r) ? h('span', { class: 'list-sub list-entered' }, receipt.enteredText(r)) : null),
        h('span', { class: 'list-end' },
          h('span', { class: 'list-amount' }, money.formatCents(r.totalCents)),
          h('span', { class: 'list-sub' }, receipt.paymentLabel(r.paymentMethod)))));
  }

  function summaryText(s) {
    const parts = [s.count + (s.count === 1 ? ' receipt' : ' receipts'), 'Total ' + money.formatCents(s.totalCents)];
    let text = parts.join(' · ');
    if (s.voided) text += ' (' + s.voided + ' void, not counted)';
    return text;
  }

  async function render({ el, params }) {
    if (params.length) { ui.replaceRoute('#/receipt/' + encodeURIComponent(params[0])); return; } // old links

    const [records, lastBackupAt, business] = await Promise.all([db.getAll('receipts'), db.getSetting('lastBackupAt'), db.getSetting('business')]);
    const all = records.filter((r) => !calc.isInvoice(r));   // invoices have their own list
    el.append(listSwitch('receipts'));
    if (!all.length) {
      el.append(empty('No receipts yet.'), h('a', { class: 'btn btn-block', href: '#/new', onclick: () => Views.new.prefer('receipt') }, 'New receipt'));
      return;
    }

    const banner = safety.backupBanner(lastBackupAt, records.length);
    if (banner) el.append(banner);

    // ---- Controls ----
    const searchDates = ui.searchAndDates({ state, label: 'Search receipts', onChange: () => update() });
    const statusGroup = h('fieldset', { class: 'segmented' },
      h('legend', { class: 'visually-hidden' }, 'Status'),
      filter.STATUSES.map((s) => [
        h('input', {
          type: 'radio', name: 'status', id: 'status-' + s.id, value: s.id, checked: state.status === s.id,
          onchange: () => { state.status = s.id; update(); },
        }),
        h('label', { for: 'status-' + s.id }, s.label),
      ]));

    const summary = h('p', { class: 'list-summary', role: 'status', 'aria-live': 'polite' });
    const list = h('ul', { class: 'list' });
    let shown = [];
    const share = detail.listShare(() => shareSpec(shown, business));
    const shareRow = h('div', { class: 'list-share-row' }, share.nodes);

    function update() {
      shown = filter.apply(all, { ...state, now: new Date() });
      summary.textContent = shown.length ? summaryText(filter.summarize(shown)) : '';
      share.close();
      shareRow.hidden = !shown.length;
      list.replaceChildren(...(shown.length ? shown.map(row) : [h('li', null, empty('No receipts found'))]));
    }

    el.append(
      h('a', { class: 'btn btn-secondary btn-block summary-link', href: '#/summary' }, 'Daily summary'),
      h('div', { class: 'filters' }, searchDates, statusGroup),
      summary,
      shareRow,
      list);
    update();
  }

  /** What "Print / Share PDF" prints and sends for the listed receipts (voided ones listed, not counted). */
  function shareSpec(shown, business) {
    const now = new Date();
    const s = filter.summarize(shown);
    const filters = filter.describe({ ...state, now }, filter.STATUSES);
    const totals = [['Receipts', String(s.count)], ['Total', money.formatCents(s.totalCents)]];
    if (s.voided) totals.push(['Void (not counted)', String(s.voided)]);
    return {
      title: 'Receipts',
      fileName: 'receipts-' + filter.dayString(now) + '.pdf',
      waText: detail.listText(business, 'Receipts', filters, totals),
      spec: { kind: 'receipts', records: shown, filters, totals, now },
    };
  }

  (window.Views = window.Views || {}).history = { render, listSwitch };
})();
