/*
 * views/new.js: New Receipt / New Invoice screen (#/new). The form itself is the shared editor (js/editor.js).
 *
 * A switch at the top picks Receipt (paid now) or Invoice (pay later: a credit sale, with an optional down
 * payment; rules in js/calc.js). Switching keeps the customer and items typed so far.
 * The draft lives in memory (module scope), so switching tabs mid-receipt keeps it.
 * Converting a quote (startConversion, from the quote detail screen) pre-fills the draft with the
 * quote's customer and lines (prices kept) as a receipt or an invoice, and remembers the quote in
 * draft.fromQuote. Only saving marks the quote Converted (db.saveConvertedReceipt, one transaction);
 * backing out leaves it Open. The switch is hidden while converting (the quote screen's button chose)
 * and while correcting a voided receipt (always a receipt).
 */
(function () {
  'use strict';
  const { h, toast } = ui;

  const fresh = (mode) => editor.withMode(editor.newDraft(mode), mode);
  let draft = fresh('receipt');

  /** Receipt (paid now) / Invoice (pay later). Keeps what was typed. */
  function kindSwitch(ctx) {
    const options = [['receipt', 'Receipt', 'paid now'], ['invoice', 'Invoice', 'pay later']];
    return h('fieldset', { class: 'segmented segmented-2 doc-switch' },
      h('legend', { class: 'visually-hidden' }, 'Receipt or invoice'),
      options.map(([id, label, sub]) => [
        h('input', {
          type: 'radio', name: 'doc-kind', id: 'kind-' + id, value: id, checked: draft.mode === id,
          onchange: () => { draft = editor.withMode(draft, id); ctx.el.replaceChildren(); render(ctx); },
        }),
        h('label', { for: 'kind-' + id, class: 'kind-' + id }, h('span', null, label), h('small', null, sub)),
      ]));
  }

  async function render(ctx) {
    const { el, setTitle } = ctx;
    if (draft.replaces && draft.mode !== 'receipt') draft = editor.withMode(draft, 'receipt');
    const isInvoice = draft.mode === 'invoice';
    setTitle(isInvoice ? 'New invoice' : 'New receipt');
    // A due date before the sale date (e.g. a draft kept open for days) goes back to following the sale date
    // (js/editor.js). One that is past but on or after a back-dated sale date is kept: that invoice is overdue.
    if (isInvoice && !(draft.dueDate >= (draft.saleDay || filter.dayString(new Date())))) draft.dueTouched = false;

    let banner = null;
    if (draft.fromQuote) {
      const q = await db.get('quotes', draft.fromQuote.id);
      if (!q || !quote.isActive(q)) {
        // Converted or cancelled elsewhere in the meantime: keep the typing, drop the link.
        toast('Quote ' + draft.fromQuote.number + ' can no longer be converted');
        draft.fromQuote = null;
      } else {
        banner = h('div', { class: 'notice', role: 'status' },
          h('span', null, 'Converting quote '),
          h('a', { href: '#/quote/' + q.id }, q.number),
          h('span', null, isInvoice
            ? ' to an invoice. Check the due date, add any down payment and save. The quote stays open until you save.'
            : ' to a receipt. Pick the payment method and save. The quote stays open until you save.'),
          ' ',
          h('button', {
            type: 'button', class: 'link-btn',
            onclick: () => { draft = fresh(draft.mode); el.replaceChildren(); render(ctx); },
          }, 'Discard'));
      }
    }
    if (banner) el.append(banner);
    if (!draft.fromQuote && draft.replaces) {
      el.append(h('div', { class: 'notice', role: 'status' },
        h('span', null, 'Copied from voided receipt ' + draft.replaces.number + '. Fix what was wrong and save. It gets a new number.'),
        ' ',
        h('button', {
          type: 'button', class: 'link-btn',
          onclick: () => { draft = fresh('receipt'); el.replaceChildren(); render(ctx); },
        }, 'Discard')));
    }
    if (!draft.fromQuote && !draft.replaces) el.append(kindSwitch(ctx));
    const [lastBackupAt, receiptCount] = await Promise.all([db.getSetting('lastBackupAt'), db.count('receipts')]);
    const backupBanner = safety.backupBanner(lastBackupAt, receiptCount);
    if (backupBanner) el.append(backupBanner);

    await editor.mount(el, {
      draft,
      mode: draft.mode,
      saveLabel: isInvoice ? 'Save invoice' : 'Save receipt',
      docWord: isInvoice ? 'Invoice' : 'Receipt',
      save: async (input, settings) => {
        if (isInvoice) {
          // Same INV- series as receipts; the down payment (if any) is numbered -P1 in the same transaction.
          const record = receipt.buildInvoice(input, settings);
          const saved = draft.fromQuote
            ? await db.saveConvertedReceipt(record, draft.fromQuote.id)
            : await db.saveNewDocument('receipt', record);
          draft = fresh('invoice');
          toast('Saved ' + saved.number);
          location.hash = '#/invoice/' + saved.id + '/saved';
          return saved;
        }
        const record = receipt.buildReceipt(input, settings);
        const saved = draft.fromQuote
          ? await db.saveConvertedReceipt(record, draft.fromQuote.id)
          : await db.saveNewDocument('receipt', record);
        draft = fresh('receipt');
        toast('Saved ' + saved.number);
        location.hash = '#/receipt/' + saved.id + '/saved';
        return saved;
      },
    });
  }

  /**
   * Start a receipt or invoice (`mode`) from quote q (open or expired), keeping its customer and prices; an invoice
   * gets today's date, the default due date and the quote's notes. Replaces the current draft, except that converting
   * the same quote again only changes the mode, keeping what was typed.
   */
  function startConversion(q, mode = 'receipt') {
    if (draft.fromQuote && draft.fromQuote.id === q.id) {
      draft = editor.withMode(draft, mode);
      return;
    }
    draft = editor.withMode(editor.fromDocument(q, mode), mode);
    draft.fromQuote = { id: q.id, number: q.number };
  }

  /**
   * Start a corrected copy of voided receipt r: same customer, lines and payment method, saved as a
   * NEW receipt with the next number (the voided one stays in History). Replaces the current draft.
   */
  function startCorrection(r) {
    draft = editor.withMode(editor.fromDocument(r, 'receipt'), 'receipt');
    if (r.paymentMethod) draft.paymentMethod = r.paymentMethod;
    draft.replaces = { id: r.id, number: r.number };
  }

  /** Open New on `mode` ('receipt' | 'invoice') unless something is typed there already (then it keeps that). */
  function prefer(mode) {
    if (!hasDraft()) draft = fresh(mode);
  }

  /** The quote being converted in the current draft ({ id, number, mode }), or null. */
  function convertingQuote() {
    return draft.fromQuote ? { ...draft.fromQuote, mode: draft.mode } : null;
  }

  /** True if the in-progress receipt or invoice has anything typed in it (used to hold off update reloads). */
  function hasDraft() {
    return !!draft.fromQuote || !!draft.replaces || editor.hasContent(draft);
  }

  (window.Views = window.Views || {}).new = { render, hasDraft, startConversion, startCorrection, convertingQuote, prefer };
})();
