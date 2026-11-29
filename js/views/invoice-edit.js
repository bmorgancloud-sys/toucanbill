/*
 * views/invoice-edit.js: #/invoice/<id>/edit, from the invoice screen (views/invoice.js).
 * While nothing has been paid it is the full editor (js/editor.js in invoice mode: customer, items, due date,
 * notes; no down payment). Once anything is paid the items, total and customer are locked (void it and issue a
 * new one to change them), so only the due date, notes and phone can change. db.updateInvoice enforces both.
 */
(function () {
  'use strict';
  const { h, toast, empty, field, setError } = ui;

  /** Paid something: only the due date, notes and the customer's phone (WhatsApp reminders need one). */
  function lockedForm(el, inv) {
    const back = '#/invoice/' + inv.id;
    const due = h('input', { type: 'date', value: inv.dueDate, min: calc.invoiceDay(inv), required: true });
    const notes = h('textarea', { rows: 3, maxlength: 1000 });
    notes.value = inv.notes || '';
    const phone = h('input', { type: 'tel', value: (inv.customer && inv.customer.phone) || '', inputmode: 'tel', maxlength: 40, autocomplete: 'off' });
    const warn = h('p', { class: 'notice phone-warning', role: 'status' },
      'No phone number: you won\'t be able to send WhatsApp payment reminders for this invoice.');
    const updateWarn = () => { warn.hidden = !calc.needsPhone({ phone: phone.value }); };
    phone.addEventListener('input', updateWarn);
    due.addEventListener('input', () => setError(due, ''));
    due.addEventListener('change', () => setError(due, ''));
    const save = h('button', { type: 'submit', class: 'btn btn-block' }, 'Save changes');

    async function onSubmit(e) {
      e.preventDefault();
      if (save.disabled) return;
      const err = calc.validateDueDate(inv.date, due.value);
      if (err) {
        setError(due, err);
        due.focus();
        return;
      }
      save.disabled = true;
      try {
        await db.updateInvoice(inv.id, { dueDate: due.value, notes: notes.value, phone: phone.value });
      } catch (e2) {
        safety.notSaved(e2);   // the form keeps everything typed
        save.disabled = false;
        return;
      }
      toast('Saved ' + inv.number);
      ui.replaceRoute(back);
    }

    el.append(
      h('div', { class: 'notice', role: 'status' }, inv.number + ' has payments, so its items, total and customer are locked. '
        + 'To change them, void it and issue a new invoice.'),
      h('form', { class: 'card', novalidate: true, onsubmit: onSubmit },
        h('h2', null, 'Due date and notes'),
        field('Due date', due, { hint: 'After this day the invoice shows as Overdue.' }),
        field('Notes', notes, { hint: 'Optional. Printed on the invoice.' }),
        field('Customer phone', phone, { hint: 'For WhatsApp payment reminders.' }),
        warn,
        save),
      h('a', { class: 'btn btn-secondary btn-block', href: back }, 'Cancel'));
    updateWarn();
  }

  async function render(ctx) {
    const { el, params, setTitle } = ctx;
    const inv = await db.get('receipts', Number(params[0]));
    if (!inv || !calc.isInvoice(inv)) {
      el.append(empty('This invoice no longer exists.'), h('a', { class: 'btn btn-secondary btn-block', href: '#/history' }, 'Back to history'));
      return;
    }
    const back = '#/invoice/' + inv.id;
    setTitle('Edit ' + inv.number);
    if (inv.voided) {
      el.append(empty('This invoice is void, so it can\'t be changed.'), h('a', { class: 'btn btn-secondary btn-block', href: back }, 'Back to invoice'));
      return;
    }
    if (!calc.canEditLines(inv)) {
      lockedForm(el, inv);
      return;
    }
    el.append(h('div', { class: 'notice', role: 'status' }, 'Nothing has been paid on ' + inv.number + ' yet, so everything can still change. '
      + 'It keeps its number and date.'));
    await editor.mount(el, {
      draft: editor.fromDocument(inv, 'invoice'),
      mode: 'invoice',
      editing: true,
      invoiceDate: inv.date,
      gst: { on: receipt.showsGst(inv), rateBp: inv.gstRateBp },   // its own GST, whatever Settings says now
      saveLabel: 'Save changes',
      docWord: 'Invoice',
      save: async (input) => {
        const saved = await db.updateInvoice(inv.id, { customer: input.customer, lines: input.lines, dueDate: input.dueDate, notes: input.notes });
        toast('Saved ' + saved.number);
        ui.replaceRoute(back);
        return saved;
      },
    });
  }

  (window.Views = window.Views || {}).invoiceEdit = { render };
})();
