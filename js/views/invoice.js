/*
 * views/invoice.js: one invoice (#/invoice/<id>): a credit sale, possibly with a down payment (rules: js/calc.js).
 * New Invoice lands on #/invoice/<id>/saved; #/invoice/<id>/edit is the invoice editor (views/invoice-edit.js).
 *
 * Status badge, total / paid / balance (the balance in USD too), Record payment (amount defaults to the balance,
 * inline errors), the payments (each with its own "Payment received" PDF and a Delete, confirmed; a deleted
 * payment is kept in the invoice's history and its reference is never reused), Share / Download PDF, Edit, and Void (confirmed, saying what was received).
 * Every change goes through db.js in one transaction; the screen then redraws from the saved record.
 */
(function () {
  'use strict';
  const { h, toast, empty, field, setError } = ui;
  const fmt = (c) => money.formatCents(c);
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  const BADGE = { unpaid: 'badge-open', partial: 'badge-expired', overdue: 'badge-void', paid: 'badge-converted', void: 'badge-void' };

  function statusBadge(status) {
    return h('span', { class: 'badge ' + BADGE[status] }, status === 'void' ? 'VOID' : calc.statusLabel(status));
  }

  /** "Due 12 Dec 2026 · in 14 days", "Due today (28 Nov 2026)", "Due 20 Nov 2026 · 8 days overdue". */
  function dueText(inv, status, now = new Date()) {
    const day = receipt.formatDay(inv.dueDate);
    if (status === 'overdue') return 'Due ' + day + ' · ' + plural(calc.daysOverdue(inv, now), 'day') + ' overdue';
    if (status === 'paid' || status === 'void') return 'Due ' + day;
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = Math.round((filter.parseDay(inv.dueDate) - today) / 86400000);
    return days === 0 ? 'Due today (' + day + ')' : 'Due ' + day + ' · in ' + plural(days, 'day');
  }

  function invoiceCard(inv, status) {
    return h('section', { class: 'card' + (inv.voided ? ' is-void' : '') },
      h('div', { class: 'summary-head' },
        h('strong', null, inv.number, statusBadge(status)),
        h('span', null, receipt.saleDateText(inv))),
      receipt.isBackdated(inv) ? h('p', { class: 'detail-meta detail-entered' }, receipt.enteredText(inv, { long: true })) : null,
      h('p', { class: 'detail-meta detail-due' + (status === 'overdue' ? ' is-overdue' : '') }, dueText(inv, status)),
      inv.quoteId ? h('p', { class: 'detail-meta detail-link' },
        'From quote ', h('a', { href: '#/quote/' + inv.quoteId }, inv.quoteNumber || 'quote')) : null,
      detail.billTo(inv.customer, receipt.showsGst(inv)),
      detail.linesAndTotals(inv),
      inv.notes ? h('div', { class: 'detail-notes' },
        h('div', { class: 'detail-label' }, 'Notes'),
        h('div', { class: 'pre-line' }, inv.notes)) : null,
      inv.footer ? h('p', { class: 'detail-meta' }, h('span', { class: 'detail-label' }, 'Note: '), inv.footer) : null);
  }

  function voidNotice(inv) {
    const paid = calc.amountPaid(inv);
    return h('div', { class: 'notice notice-danger', role: 'status' },
      h('strong', null, 'Voided ' + receipt.formatDateTime(inv.voidedAt)),
      inv.voidReason ? h('div', null, 'Reason: ' + inv.voidReason) : null,
      paid ? h('div', null, fmt(paid) + ' had been received on it; voiding did not refund it.') : null,
      h('div', null, 'Not counted in totals or in what customers owe. The number ' + inv.number + ' will not be reused.'));
  }

  /** The "Payment received" share panel for payment `ref`, built when first opened (it makes a PDF). */
  function paymentShare(inv, ref) {
    const f = calc.paymentFigures(inv, ref);
    return detail.sharePanel(null, {
      shareTitle: 'Payment received ' + ref,
      shareText: 'Payment received ' + ref + ': ' + fmt(f.payment.amountCents) + ' on invoice ' + inv.number,
      fileName: receipt.pdfFileName({ number: ref }),
      makeBlob: () => pdf.paymentBlob(inv, ref),
      waText: receipt.paymentText(inv, f),
      phone: inv.customer && inv.customer.phone,
    });
  }

  /** Ask, then take payment p off the invoice (db.removePayment); redraw after. */
  async function deletePayment(inv, p, btn, redraw) {
    const after = calc.balance(inv) + p.amountCents;
    const ok = await ui.confirm('Delete payment ' + p.ref + ' (' + fmt(p.amountCents) + ' by ' + receipt.payLabel(p.method)
      + ', ' + receipt.formatDay(p.date) + ')? Use this to fix a mistake. The balance due goes back to ' + fmt(after)
      + ". It is kept in the invoice's history, and its reference is not used again.",
      { okText: 'Delete payment', cancelText: 'Keep it', danger: true });
    if (!ok) return;
    btn.disabled = true;
    try {
      await db.removePayment(inv.id, p.ref);
    } catch (err) {
      safety.notSaved(err);
      btn.disabled = false;
      return;
    }
    toast('Payment ' + p.ref + ' deleted');
    redraw();
  }

  /** The payments, each with a Receipt button and (unless void) a Delete button. */
  function paymentsCard(inv, redraw) {
    const openers = new Map();   // ref -> opens that payment's share panel
    const rows = (inv.payments || []).map((p) => {
      const slot = h('div', { class: 'payment-share', hidden: true });
      const btn = h('button', { type: 'button', class: 'btn btn-small btn-secondary', 'aria-expanded': 'false' }, 'Receipt');
      async function open() {
        slot.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        if (slot.childElementCount) return;
        const panel = paymentShare(inv, p.ref);
        slot.append(...panel.nodes);
        await panel.start();
      }
      btn.addEventListener('click', () => {
        if (!slot.hidden) { slot.hidden = true; btn.setAttribute('aria-expanded', 'false'); return; }
        open();
      });
      openers.set(p.ref, open);
      let del = null;
      if (!inv.voided) {
        del = h('button', { type: 'button', class: 'btn btn-small btn-danger-outline payment-delete', 'aria-label': 'Delete payment ' + p.ref }, 'Delete');
        del.addEventListener('click', () => deletePayment(inv, p, del, redraw));
      }
      return h('li', { class: 'payment-row' },
        h('span', { class: 'payment-main' },
          h('span', { class: 'payment-ref' }, p.ref),
          h('span', { class: 'list-sub' }, [receipt.formatDay(p.date), receipt.payLabel(p.method), p.note].filter(Boolean).join(' · '))),
        h('span', { class: 'payment-end' }, h('span', { class: 'list-amount' }, fmt(p.amountCents)), btn, del),
        slot);
    });

    const card = h('section', { class: 'card', id: 'payments' },
      h('h2', null, 'Payments'),
      rows.length ? h('ul', { class: 'payment-list' }, rows) : h('p', { class: 'list-summary' }, 'No payments yet.'));
    return { card, open: (ref) => { const o = openers.get(ref); if (o) o(); } };
  }

  /** Record payment: amount (defaults to the balance), method, date, note. Shown while something is owed. */
  function recordCard(inv, redraw) {
    const owed = calc.balance(inv);
    // Today by default; back-dating up to 60 days, never before the invoice date (calc.paymentDayLimits).
    const limits = calc.paymentDayLimits(inv, new Date());
    const today = limits.max;
    const amount = h('input', { type: 'text', class: 'num', inputmode: 'decimal', value: money.centsToInput(owed), maxlength: 14, autocomplete: 'off' });
    let method = 'cash';
    const methods = h('fieldset', { class: 'segmented pay-methods' },
      h('legend', null, 'Paid by'),
      receipt.INVOICE_PAYMENT_METHODS.map((m) => [
        h('input', { type: 'radio', name: 'record-method', id: 'record-' + m.id, value: m.id, checked: m.id === method,
          onchange: () => { method = m.id; } }),
        h('label', { for: 'record-' + m.id }, m.label),
      ]));
    const date = h('input', { type: 'date', value: today, min: limits.min, max: today });
    const note = h('input', { type: 'text', maxlength: 200, autocomplete: 'off', placeholder: 'Optional' });
    const formErr = h('p', { class: 'field-error', hidden: true, role: 'alert' });
    const save = h('button', { type: 'submit', class: 'btn btn-block btn-invoice' }, 'Save payment');
    amount.addEventListener('input', () => setError(amount, ''));
    date.addEventListener('input', () => setError(date, ''));
    date.addEventListener('change', () => setError(date, ''));

    async function onSubmit(e) {
      e.preventDefault();
      if (save.disabled) return;   // double tap: the first save is still running
      formErr.hidden = true;
      const a = calc.parseAmount(amount.value);
      if (a.error || a.cents == null) {
        setError(amount, a.error || 'Enter the amount paid.');
        amount.focus();
        return;
      }
      const payment = { amountCents: a.cents, method, date: date.value, note: note.value };
      const problem = calc.paymentProblem(inv, payment, new Date());
      if (problem) {
        const target = problem.field === 'amount' ? amount : problem.field === 'date' ? date : null;
        if (target) {
          setError(target, problem.message);
          target.focus();
        } else {
          formErr.textContent = problem.message;
          formErr.hidden = false;
        }
        return;
      }
      save.disabled = true;
      let saved;
      try {
        saved = await db.recordPayment(inv.id, payment);
      } catch (err) {
        // Refused by the rules (e.g. paid meanwhile in another tab): say why. Anything else: "Not saved".
        const m = /^Not saved: (.*)$/.exec((err && err.message) || '');
        if (m) {
          formErr.textContent = m[1];
          formErr.hidden = false;
        }
        safety.notSaved(err);
        save.disabled = false;
        return;
      }
      const ref = saved.payments[saved.payments.length - 1].ref;
      toast('Payment ' + ref + ' saved');
      redraw({ paid: ref });
    }

    return h('form', { class: 'card', id: 'record-payment', novalidate: true, onsubmit: onSubmit },
      h('h2', null, 'Record payment'),
      field('Amount ($)', amount, { hint: 'Balance due: ' + fmt(owed) + '. A part payment is fine.' }),
      methods,
      field('Date paid', date),
      field('Note', note),
      formErr,
      save);
  }

  async function renderDetail(ctx, flash = {}) {
    const { el, params, setTitle } = ctx;
    const inv = await db.get('receipts', Number(params[0]));
    if (!inv) {
      el.append(empty('This invoice no longer exists.'), h('a', { class: 'btn btn-secondary btn-block', href: '#/history' }, 'Back to history'));
      return;
    }
    if (!calc.isInvoice(inv)) { ui.replaceRoute('#/receipt/' + inv.id); return; }
    setTitle(inv.number);
    const status = calc.status(inv);
    const owed = calc.balance(inv);
    const redraw = (next = {}) => {
      el.replaceChildren();
      return renderDetail({ ...ctx, params: [String(inv.id)] }, next);
    };

    // Just saved from New Invoice: say so once, then drop "/saved" so a reload doesn't repeat it.
    if (params[1] === 'saved') {
      history.replaceState(null, '', '#/invoice/' + inv.id);
      el.append(h('div', { class: 'notice notice-ok', role: 'status' },
        h('span', null, 'Saved ' + inv.number + '.'), ' ', h('a', { href: '#/history' }, 'View in History')));
    }

    const payments = paymentsCard(inv, redraw);
    if (flash.paid) {
      el.append(h('div', { class: 'notice notice-ok', role: 'status' },
        h('span', null, 'Payment ' + flash.paid + ' saved. ' + (owed ? 'Balance due ' + fmt(owed) + '.' : 'Paid in full.')), ' ',
        h('button', { type: 'button', class: 'link-btn', onclick: () => {
          payments.open(flash.paid);
          document.getElementById('payments').scrollIntoView({ block: 'start' });
        } }, 'Share its receipt')));
    }

    const share = detail.sharePanel(inv, {
      shareTitle: 'Invoice ' + inv.number,
      shareText: 'Invoice ' + inv.number + (inv.voided ? ' (VOID)' : '') + ': ' + fmt(inv.totalCents)
        + (owed ? ', balance due ' + fmt(owed) : ', paid in full'),
    });
    const editLink = inv.voided ? null : h('a', { class: 'btn btn-secondary btn-block', href: '#/invoice/' + inv.id + '/edit' },
      calc.canEditLines(inv) ? 'Edit invoice' : 'Change due date or notes');
    const newLink = h('a', { class: 'btn btn-secondary btn-block', href: '#/new', onclick: () => window.Views.new.prefer('invoice') }, 'New invoice');
    const voidBtn = inv.voided ? null : h('button', { type: 'button', class: 'btn btn-danger-outline btn-block' }, 'Void invoice');

    el.append(...[
      inv.voided ? voidNotice(inv) : null,
      detail.businessCard(inv.business, receipt.showsGst(inv)),
      invoiceCard(inv, status),
      !inv.voided && owed > 0 ? recordCard(inv, redraw) : null,
      payments.card,
      h('div', { class: 'form-actions' }, share.nodes, editLink, newLink, voidBtn),
    ].filter(Boolean)); // Element.append(null) would print "null"

    if (voidBtn) {
      voidBtn.addEventListener('click', async () => {
        const paid = calc.amountPaid(inv);
        const reason = await ui.ask((paid ? fmt(paid) + ' was received on this invoice. Voiding won\'t refund it. ' : '')
          + 'Void invoice ' + inv.number + '? It stays in History marked VOID, is left out of every total and of what '
          + 'customers owe, and its number is never reused. This can\'t be undone.',
          'Reason', { okText: 'Void invoice', danger: true, required: 'Enter a reason, e.g. wrong customer' });
        if (reason === null) return;
        voidBtn.disabled = true;
        try {
          await db.voidReceipt(inv.id, reason);
        } catch (err) {
          safety.notSaved(err);
          voidBtn.disabled = false;
          return;
        }
        toast(inv.number + ' voided');
        redraw();   // with the VOID PDF
      });
    }

    await share.start();
  }

  function render(ctx) {
    if (ctx.params[1] === 'edit') return window.Views.invoiceEdit.render(ctx);
    return renderDetail(ctx);
  }

  (window.Views = window.Views || {}).invoice = { render, statusBadge };
})();
