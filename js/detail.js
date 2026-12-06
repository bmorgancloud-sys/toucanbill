/*
 * detail.js: building blocks shared by the receipt, invoice and quote detail screens
 * (views/receipt.js, views/invoice.js, views/quote.js). Exposes global `detail`.
 */
(function () {
  'use strict';
  const { h, toast } = ui;

  const fmt = (c) => money.formatCents(c);

  // gst: does the document show GST (receipt.showsGst)? A document saved with Charge GST off shows no TINs.
  function businessCard(b, gst = true) {
    b = b || {};
    return h('section', { class: 'card' },
      h('h2', null, b.name || 'Business'),
      b.address ? h('div', { class: 'pre-line' }, b.address) : null,
      b.phone || b.email ? h('div', { class: 'list-sub' }, [b.phone, b.email].filter(Boolean).join(' · ')) : null,
      gst && b.gstTin ? h('div', null, h('strong', null, 'GST TIN: '), b.gstTin) : null);
  }

  /** "Bill to" block for a receipt/quote customer. */
  function billTo(c, gst = true) {
    c = c || {};
    return [
      h('div', { class: 'detail-label' }, 'Bill to'),
      h('div', null, c.name || 'Walk-in customer'),
      c.phone ? h('div', { class: 'list-sub' }, c.phone) : null,
      gst && c.tin ? h('div', { class: 'list-sub' }, 'TIN: ' + c.tin) : null,
      c.address ? h('div', { class: 'list-sub pre-line' }, c.address) : null,
    ];
  }

  /**
   * Line items, then Subtotal / zero-rated / GST / Total (BZD) / Total (USD at the 2:1 peg).
   * An invoice adds Paid, Balance due and the balance in USD (wherever the USD total shows, so does the balance).
   */
  function linesAndTotals(r) {
    const usd = money.bzdToUsdCents(r.totalCents);
    const isInvoice = calc.isInvoice(r);
    const due = isInvoice ? calc.balance(r) : 0;
    const gst = receipt.showsGst(r);   // saved with Charge GST off: no zero-rated notes, no Subtotal/GST rows
    return [
      h('ul', { class: 'summary-lines' }, r.lines.map((l) =>
        h('li', null,
          h('span', null,
            l.description,
            h('br'),
            h('span', { class: 'muted' },
              money.formatQty(l.qtyMilli) + ' × ' + fmt(l.unitCents) + (l.zeroRated && gst ? ' · zero-rated' : ''))),
          h('span', { class: 'num' }, fmt(l.netCents))))),
      h('table', { class: 'totals' }, h('tbody', null,
        gst ? h('tr', null, h('th', null, 'Subtotal'), h('td', null, fmt(r.subtotalCents))) : null,
        gst && r.zeroRatedCents ? h('tr', null, h('th', null, 'Zero-rated / exempt'), h('td', null, fmt(r.zeroRatedCents))) : null,
        gst ? h('tr', null, h('th', null, 'GST (' + money.formatRate(r.gstRateBp) + '%)'), h('td', null, fmt(r.gstCents))) : null,
        h('tr', { class: 'grand' }, h('th', null, 'Total (BZD)'), h('td', { class: 'total-value' }, fmt(r.totalCents))),
        h('tr', null, h('th', null, 'Total (USD at 2:1)'), h('td', { class: 'total-value' }, 'US' + fmt(usd))),
        isInvoice ? h('tr', null, h('th', null, 'Paid'), h('td', null, fmt(calc.amountPaid(r)))) : null,
        isInvoice ? h('tr', { class: 'grand balance-due' }, h('th', null, 'Balance due'), h('td', { class: 'total-value' }, fmt(due))) : null,
        isInvoice ? h('tr', null, h('th', null, 'Balance due (USD at 2:1)'),
          h('td', { class: 'total-value' }, 'US' + fmt(money.bzdToUsdCents(due)))) : null)),
    ];
  }

  /**
   * Share PDF / Download PDF / WhatsApp fallback for a receipt or quote.
   * Returns { nodes, start }: append nodes, then await start(), which builds the PDF up front so
   * Share runs straight from the tap (Web Share needs the user's tap to still be "fresh").
   * shareText: the short text sent along with the file.
   * Other documents (the Daily Summary, a payment receipt) pass r = null with fileName, makeBlob() and waText,
   * plus `phone` to address the WhatsApp text to someone.
   */
  function sharePanel(r, { shareTitle, shareText, fileName, makeBlob, waText, phone }) {
    fileName = fileName || receipt.pdfFileName(r);
    makeBlob = makeBlob || (() => pdf.documentBlob(r));
    const waUrl = r ? receipt.whatsappUrl(r.customer && r.customer.phone, receipt.summaryText(r)) : receipt.whatsappUrl(phone || '', waText || shareText);

    const shareBtn = h('button', { type: 'button', class: 'btn btn-block', disabled: true }, 'Preparing PDF…');
    const downloadBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-block', disabled: true }, 'Download PDF');
    const waBtn = h('a', { class: 'btn btn-whatsapp btn-block', href: waUrl, target: '_blank', rel: 'noopener', hidden: true },
      'Send summary on WhatsApp');
    const hint = h('p', { class: 'share-hint', hidden: true, role: 'status' });

    async function start() {
      let file;
      try {
        const blob = await makeBlob();
        file = new File([blob], fileName, { type: 'application/pdf' });
      } catch (err) {
        console.error(err);
        shareBtn.textContent = 'PDF failed';
        hint.textContent = 'Could not create the PDF: ' + err.message;
        hint.hidden = false;
        waBtn.hidden = false;
        return;
      }

      const canShareFile = !!(navigator.canShare && navigator.canShare({ files: [file] }));
      shareBtn.textContent = canShareFile ? 'Share PDF' : 'Download PDF & send on WhatsApp';
      shareBtn.disabled = false;
      downloadBtn.disabled = false;
      downloadBtn.hidden = !canShareFile; // in fallback mode the main button already downloads

      function fallback() {
        ui.download(file, fileName);
        hint.textContent = 'PDF saved to your downloads. Attach it in WhatsApp, or send the text summary below.';
        hint.hidden = false;
        waBtn.hidden = false;
      }

      shareBtn.addEventListener('click', async () => {
        if (!canShareFile) return fallback();
        try {
          await navigator.share({ files: [file], title: shareTitle, text: shareText });
        } catch (err) {
          if (err.name === 'AbortError') return; // user closed the share sheet
          console.error(err);
          toast('Sharing failed, downloading instead');
          fallback();
        }
      });

      downloadBtn.addEventListener('click', () => ui.download(file, fileName));
    }

    return { nodes: [shareBtn, hint, waBtn, downloadBtn], start };
  }

  /**
   * "Print / Share PDF" for a filtered list (History > Receipts and Invoices). A tap builds the PDF of what is listed
   * right then and shows the usual share panel (Share PDF / Download PDF, or download + WhatsApp text) in its place.
   * Call close() whenever the list changes, so an out-of-date PDF is never shared.
   * current() -> { title, fileName, waText, spec } (spec for pdf.listBlob) for what is on screen now.
   */
  function listShare(current) {
    const btn = h('button', { type: 'button', class: 'btn btn-secondary btn-block list-share-btn' }, 'Print / Share PDF');
    const box = h('div', { class: 'list-share', hidden: true });
    btn.addEventListener('click', () => {
      const c = current();
      const panel = sharePanel(null, {
        shareTitle: c.title, shareText: c.waText, waText: c.waText, fileName: c.fileName,
        makeBlob: () => pdf.listBlob(c.spec),
      });
      box.replaceChildren(...panel.nodes);
      box.hidden = false;
      btn.hidden = true;
      panel.start();
    });
    function close() {
      box.hidden = true;
      box.replaceChildren();
      btn.hidden = false;
    }
    return { nodes: [btn, box], close };
  }

  /** "Receipts" or "Invoices" + the filters + totals rows, as one WhatsApp / share text. */
  function listText(business, title, filters, totals) {
    return [
      (business && business.name ? business.name + ' · ' : '') + title,
      ...filters.map(([k, v]) => k + ': ' + v),
      '',
      ...totals.map(([k, v]) => k + ': ' + v),
    ].join('\n');
  }

  window.detail = { businessCard, billTo, linesAndTotals, sharePanel, listShare, listText };
})();
