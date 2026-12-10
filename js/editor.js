/*
 * editor.js: the document editor shared by New Receipt / New Invoice (views/new.js), the invoice editor
 * (views/invoice-edit.js) and the quote editor (views/quote-edit.js). Exposes global `editor`.
 *
 * Customer fields with type-ahead, line items with the zero-rated toggle, live totals, validation,
 * and auto-save of the customer/products after a successful save (js/autosave.js).
 * mode 'receipt' adds the payment method; mode 'quote' adds "Valid until" and "Notes / terms";
 * mode 'invoice' (js/calc.js rules) needs a customer name, warns when there is no phone (reminders go by
 * WhatsApp), and adds the due date, notes and an optional "Down payment today" (left out when editing).
 *
 * The caller owns the draft (a plain object from newDraft()/fromDocument()); inputs hold raw
 * strings and are parsed to cents/thousandths for totals and on save. The caller does the saving:
 *   editor.mount(el, { draft, mode, saveLabel, docWord, gst, save: async (input, settings) => savedDoc,
 *   gst (optional, for editing a saved document): { on, rateBp } = that document's own GST, so an edit never adds or
 *   drops GST. Without it, Settings > Charge GST decides (db.gstOn): off = no GST, no zero-rated box, no TIN.
 *                      invoiceDate, editing })   // invoice: its date (due date check), and editing = no down payment
 * input = { customer, lines: [{description, qtyMilli, unitCents, zeroRated}],
 *           paymentMethod | validUntil+notes | dueDate+notes+downPayment ({ amountCents, method } or null) }
 */
(function () {
  'use strict';
  const { h, field, setError, checkbox, toast } = ui;

  let lineSeq = 0;
  const newLine = () => ({ key: ++lineSeq, description: '', qty: '1', price: '', zeroRated: false });

  const CUSTOMER_KEYS = ['customerName', 'customerPhone', 'customerTin', 'customerAddress'];

  /**
   * Empty draft. Quote drafts also get validUntil (today + 14 days) and notes; invoice drafts a due date
   * (today + 14 days), notes and an empty down payment. saleDay '' = today (the Date row; see receipt.saleDayError),
   * so every new draft, a quote conversion and a corrected receipt all start on today.
   */
  function newDraft(mode = 'receipt', now = new Date()) {
    const d = { customerName: '', customerPhone: '', customerTin: '', customerAddress: '', lines: [newLine()], saleDay: '' };
    if (mode === 'quote') Object.assign(d, { validUntil: quote.defaultValidUntil(now), notes: '' });
    else if (mode === 'invoice') Object.assign(d, { dueDate: calc.defaultDueDate(now), notes: '', downAmount: '', downMethod: 'cash' });
    else d.paymentMethod = 'cash';
    return d;
  }

  /** Draft pre-filled from a saved receipt/quote/invoice (editing it, or converting a quote to a receipt). */
  function fromDocument(doc, mode = 'receipt') {
    const d = newDraft(mode);
    const c = doc.customer || {};
    Object.assign(d, { customerName: c.name || '', customerPhone: c.phone || '', customerTin: c.tin || '', customerAddress: c.address || '' });
    if (doc.lines && doc.lines.length) {
      d.lines = doc.lines.map((l) => ({
        ...newLine(), description: l.description, qty: money.formatQty(l.qtyMilli), price: money.centsToInput(l.unitCents), zeroRated: !!l.zeroRated,
      }));
    }
    if (mode === 'quote') Object.assign(d, { validUntil: doc.validUntil || d.validUntil, notes: doc.notes || '' });
    if (mode === 'invoice') Object.assign(d, { dueDate: doc.dueDate || d.dueDate, notes: doc.notes || '' });
    return d;
  }

  /**
   * The same customer and items as a draft for another mode (the New tab's Receipt / Invoice switch). Fields typed
   * in either mode are kept, so switching back and forth loses nothing.
   */
  function withMode(draft, mode, now = new Date()) {
    return Object.assign(newDraft(mode, now), draft, { mode });
  }

  function isBlank(l) {
    return !l.description.trim() && !l.price.trim();
  }

  /** True if the draft has a customer detail, a non-blank line, notes, a down payment or a back-dated sale date. */
  function hasContent(draft) {
    return CUSTOMER_KEYS.some((k) => draft[k].trim()) || draft.lines.some((l) => !isBlank(l))
      || !!String(draft.notes || '').trim() || !!String(draft.downAmount || '').trim() || !!draft.saleDay;
  }

  /** True if qty × price is too big to add up exactly (at the highest rate, 100%). */
  function lineTooLarge(line) {
    try { money.calcLine(line, 10000); return false; } catch { return true; }
  }

  /** Parsed line or null if any field is invalid. */
  function parseLine(l) {
    if (!l.description.trim() || money.qtyError(l.qty) || money.priceError(l.price)) return null;
    const qtyMilli = money.parseQty(l.qty);
    const unitCents = money.parseCents(l.price);
    if (lineTooLarge({ qtyMilli, unitCents, zeroRated: l.zeroRated })) return null;
    return { description: l.description, qtyMilli, unitCents, zeroRated: l.zeroRated };
  }

  async function mount(el, opts) {
    const { draft, mode = 'receipt', saveLabel = 'Save', docWord = 'Receipt', invoiceDate = new Date(), editing = false } = opts;
    const isInvoice = mode === 'invoice';
    const [settings, products, customers] = await Promise.all([
      db.getSettings(), db.getAll('products'), db.getAll('customers'),
    ]);
    const gstOn = opts.gst ? opts.gst.on : db.gstOn(settings);
    const rateBp = !gstOn ? 0 : opts.gst && Number.isSafeInteger(opts.gst.rateBp) ? opts.gst.rateBp : settings.gstRateBp;
    const rateText = money.formatRate(rateBp) + '%';
    products.sort(ui.byName);
    customers.sort(ui.byName);
    const productByName = new Map(products.map((p) => [p.name.toLowerCase(), p]));
    const customerByName = new Map(customers.map((c) => [c.name.toLowerCase(), c]));

    // Type-ahead suggestions from saved products/customers (free text is still allowed).
    const searchProducts = (q) => typeahead.match(products, q, { text: (p) => p.name });
    // Each customer field searches only its own data: names in Name, numbers in Phone.
    const searchCustomerNames = (q) => typeahead.match(customers, q, { text: (c) => c.name });
    const searchCustomerPhones = (q) => typeahead.matchPhone(customers, q, { phone: (c) => c.phone });

    function productOption(p) {
      return [
        h('span', { class: 'typeahead-main' },
          h('span', { class: 'typeahead-title' }, p.name),
          p.unit ? h('span', { class: 'typeahead-sub' }, 'per ' + p.unit) : null),
        h('span', { class: 'typeahead-end' },
          h('span', { class: 'list-amount' }, money.formatCents(p.priceCents)),
          p.zeroRated && gstOn ? h('span', { class: 'badge' }, 'Zero-rated') : null),
      ];
    }

    // Name + phone in both customer fields, so same-name customers can be told apart.
    function customerOption(c) {
      return h('span', { class: 'typeahead-main' },
        h('span', { class: 'typeahead-title' }, c.name),
        h('span', { class: 'typeahead-sub' }, c.phone || 'No phone'));
    }

    // ---- Setup hint ----
    const setupHint = !settings.business.name || (gstOn && !settings.business.gstTin)
      ? h('div', { class: 'card setup-hint' },
          gstOn ? 'Add your business name and GST TIN in ' : 'Add your business name in ',
          h('a', { href: '#/settings' }, 'Settings'),
          ' so they appear on ' + (mode === 'quote' ? 'quotes.' : isInvoice ? 'invoices.' : 'receipts.'))
      : null;

    // ---- Customer ----
    const custName = h('input', { type: 'text', value: draft.customerName, maxlength: 100, autocomplete: 'off' });
    const custPhone = h('input', { type: 'tel', value: draft.customerPhone, inputmode: 'tel', maxlength: 40, autocomplete: 'off' });
    const custTin = h('input', { type: 'text', value: draft.customerTin, maxlength: 40, autocapitalize: 'characters', autocomplete: 'off' });
    const custAddress = h('textarea', { rows: 2, maxlength: 300 });
    custAddress.value = draft.customerAddress;
    const custInputs = { customerName: custName, customerPhone: custPhone, customerTin: custTin, customerAddress: custAddress };
    // Invoice: a phone is strongly suggested (payment reminders go by WhatsApp): a warning, never a block.
    const phoneWarning = isInvoice ? h('p', { class: 'notice phone-warning', role: 'status' },
      'No phone number: you won\'t be able to send WhatsApp payment reminders for this invoice.') : null;
    const updatePhoneWarning = () => { if (phoneWarning) phoneWarning.hidden = !calc.needsPhone({ phone: draft.customerPhone }); };
    for (const [key, input] of Object.entries(custInputs)) {
      input.addEventListener('input', () => { draft[key] = input.value; updatePhoneWarning(); });
    }
    custName.addEventListener('input', () => setError(custName, ''));
    /** Put a value in a customer field (and the draft). onlyIfEmpty leaves typed text alone. */
    function fillCustomer(key, value, onlyIfEmpty) {
      if (!value || (onlyIfEmpty && custInputs[key].value.trim())) return;
      custInputs[key].value = draft[key] = value;
      updatePhoneWarning();
    }
    // Typing a saved name exactly fills empty fields; picking a suggestion replaces them.
    custName.addEventListener('input', () => {
      const c = customerByName.get(custName.value.trim().toLowerCase());
      if (c) fillDetails(c, true);
    });
    function fillDetails(c, onlyIfEmpty) {
      fillCustomer('customerPhone', c.phone, onlyIfEmpty);
      fillCustomer('customerTin', c.tin, onlyIfEmpty);
      fillCustomer('customerAddress', c.address, onlyIfEmpty);
    }
    // Picking a different customer than last time clears TIN/address first, so one
    // customer's details never carry over to another. Re-picking the same one keeps edits.
    let pickedId = null;
    function pickCustomer(c) {
      if (c.id !== pickedId) {
        custTin.value = draft.customerTin = '';
        custAddress.value = draft.customerAddress = '';
      }
      pickedId = c.id;
      custName.value = draft.customerName = c.name;
      fillDetails(c, false);
    }
    if (customers.length) {
      typeahead.attach(custName, {
        label: 'Saved customers', search: searchCustomerNames, renderOption: customerOption, onPick: pickCustomer,
      });
      typeahead.attach(custPhone, {
        label: 'Saved customers', search: searchCustomerPhones, renderOption: customerOption, onPick: pickCustomer,
      });
    }

    // ---- Line items ----
    const linesEl = h('div');
    const totalsEl = h('div', { class: 'sticky-totals' });

    function renderLines() {
      linesEl.replaceChildren(...draft.lines.map((l, i) => lineCard(l, i)));
      updateTotals();
    }

    function lineCard(l, index) {
      const desc = h('input', { type: 'text', value: l.description, maxlength: 120, autocomplete: 'off' });
      const qty = h('input', { type: 'text', class: 'num', inputmode: 'decimal', value: l.qty, maxlength: 9 });
      const price = h('input', { type: 'text', class: 'num', inputmode: 'decimal', value: l.price, placeholder: '0.00', maxlength: 14 });
      const zero = h('input', { type: 'checkbox', checked: l.zeroRated });
      const lineTotal = h('p', { class: 'line-total' });
      l.inputs = { desc, qty, price };

      function updateLineTotal() {
        const p = parseLine(l);
        if (!p) { lineTotal.textContent = ''; return; }
        const c = money.calcLine(p, rateBp);
        lineTotal.textContent = money.formatCents(c.netCents)
          + (!gstOn ? '' : l.zeroRated ? ' · zero-rated' : ' + GST ' + money.formatCents(c.gstCents));
      }

      /** Fill the line's price and GST status from a saved product. */
      function applyProduct(prod) {
        l.price = money.centsToInput(prod.priceCents);
        price.value = l.price;
        l.zeroRated = !!prod.zeroRated;
        zero.checked = l.zeroRated;
        setError(price, '');
      }

      desc.addEventListener('input', () => {
        l.description = desc.value;
        // Typed a saved product's exact name: same as picking it.
        const prod = productByName.get(desc.value.trim().toLowerCase());
        if (prod) applyProduct(prod);
        setError(desc, '');
        onChange();
      });
      if (products.length) {
        typeahead.attach(desc, {
          label: 'Saved products',
          search: searchProducts,
          renderOption: productOption,
          onPick: (prod) => {
            desc.value = l.description = prod.name;
            applyProduct(prod);
            setError(desc, '');
            onChange();
          },
        });
      }
      qty.addEventListener('input', () => { l.qty = qty.value; setError(qty, ''); onChange(); });
      price.addEventListener('input', () => { l.price = price.value; setError(price, ''); onChange(); });
      zero.addEventListener('change', () => { l.zeroRated = zero.checked; onChange(); });

      function onChange() {
        updateLineTotal();
        updateTotals();
      }

      const remove = h('button', {
        type: 'button', class: 'icon-btn', 'aria-label': 'Remove item ' + (index + 1),
        onclick: () => {
          draft.lines = draft.lines.filter((x) => x !== l);
          if (!draft.lines.length) draft.lines.push(newLine());
          renderLines();
        },
      }, '×');

      updateLineTotal();
      return h('div', { class: 'card line-item' },
        h('div', { class: 'line-item-head' }, h('span', null, 'Item ' + (index + 1)), remove),
        field('Description', desc),
        h('div', { class: 'line-grid' },
          field('Qty', qty),
          field('Unit price ($)', price)),
        gstOn ? checkbox('Zero-rated / exempt', zero) : null,   // off: hidden, the line keeps its zeroRated flag
        lineTotal);
    }

    function updateTotals() {
      const parsed = draft.lines.map(parseLine).filter(Boolean);
      let t;
      try {
        t = money.calcTotals(parsed, rateBp);
      } catch {
        totalsEl.replaceChildren(h('span', { class: 'sticky-total' }, 'Total too large'));
        return;
      }
      // Charge GST off: just the Total (subtotal and total are the same).
      if (!gstOn) {
        totalsEl.replaceChildren(h('span', { class: 'sticky-total' }, h('small', null, 'Total '), money.formatCents(t.totalCents)));
        return;
      }
      // Compact so the sticky bar stays short on a 360px-wide phone.
      totalsEl.replaceChildren(
        h('span', { class: 'sticky-sub' }, 'Subtotal ' + money.formatCents(t.subtotalCents)),
        h('span', { class: 'sticky-sub' }, 'GST (' + rateText + ') ' + money.formatCents(t.gstCents)
          + (t.zeroRatedCents ? ' · ' + money.formatCents(t.zeroRatedCents) + ' zero-rated' : '')),
        h('span', { class: 'sticky-total' }, h('small', null, 'Total '), money.formatCents(t.totalCents)));
    }

    const addItem = h('button', {
      type: 'button', class: 'btn btn-secondary btn-block',
      onclick: () => {
        const l = newLine();
        draft.lines.push(l);
        renderLines();
        l.inputs.desc.focus();
      },
    }, '+ Add item');

    // ---- The document's date: a new one's sale date (the Date row, '' = today); an edit keeps its own date ----
    /** Local "YYYY-MM-DD" of the invoice date as it stands (an out-of-range sale date falls back to today). */
    function invoiceDayNow() {
      if (editing) return filter.dayString(new Date(invoiceDate));
      const now = new Date();
      return draft.saleDay && !receipt.saleDayError(draft.saleDay, now) ? draft.saleDay : filter.dayString(now);
    }
    const saleDate = () => filter.parseDay(invoiceDayNow());

    // ---- Receipt: payment method / Quote: valid until + notes / Invoice: due date, notes, down payment ----
    let extraSection;
    let validUntil = null;
    let dueDate = null;
    let downAmount = null;
    let downHeading = null;
    if (isInvoice) {
      // A new invoice's due date follows its sale date (sale date + 14 days) until the user changes it (dueTouched).
      // A sale date long enough ago gives a due date already past: the invoice then saves as overdue, which is right.
      if (!editing && !draft.dueTouched) draft.dueDate = calc.defaultDueDate(saleDate());
      dueDate = h('input', { type: 'date', value: draft.dueDate, required: true, min: invoiceDayNow() });
      const onDue = () => { draft.dueDate = dueDate.value; draft.dueTouched = true; setError(dueDate, ''); };
      dueDate.addEventListener('input', onDue);
      dueDate.addEventListener('change', onDue);
      const notes = h('textarea', { rows: 3, maxlength: 1000, placeholder: 'e.g. Please pay by bank transfer' });
      notes.value = draft.notes;
      notes.addEventListener('input', () => { draft.notes = notes.value; });
      let down = null;
      if (!editing) {
        downAmount = h('input', { type: 'text', class: 'num', inputmode: 'decimal', value: draft.downAmount, placeholder: '0.00', maxlength: 14, autocomplete: 'off' });
        downAmount.addEventListener('input', () => { draft.downAmount = downAmount.value; setError(downAmount, ''); });
        downHeading = h('h3', null, 'Down payment today');
        down = h('div', { class: 'down-payment' },
          downHeading,
          h('p', { class: 'field-hint' }, 'Optional. Leave blank for a credit sale with nothing paid yet.'),
          field('Amount paid now ($)', downAmount),
          h('fieldset', { class: 'segmented pay-methods' },
            h('legend', null, 'Paid by'),
            receipt.INVOICE_PAYMENT_METHODS.map((m) => [
              h('input', {
                type: 'radio', name: 'down-method', id: 'down-' + m.id, value: m.id,
                checked: draft.downMethod === m.id,
                onchange: () => { draft.downMethod = m.id; },
              }),
              h('label', { for: 'down-' + m.id }, m.label),
            ])));
      }
      extraSection = h('section', { class: 'card' },
        h('h2', null, 'Invoice details'),
        field('Due date', dueDate, { hint: 'After this day the invoice shows as Overdue.' }),
        field('Notes', notes, { hint: 'Optional. Printed on the invoice.' }),
        down);
    } else if (mode === 'quote') {
      validUntil = h('input', { type: 'date', value: draft.validUntil, required: true });
      validUntil.addEventListener('input', () => { draft.validUntil = validUntil.value; setError(validUntil, ''); });
      validUntil.addEventListener('change', () => { draft.validUntil = validUntil.value; setError(validUntil, ''); });
      const notes = h('textarea', { rows: 3, maxlength: 1000, placeholder: 'e.g. 50% deposit required' });
      notes.value = draft.notes;
      notes.addEventListener('input', () => { draft.notes = notes.value; });
      extraSection = h('section', { class: 'card' },
        h('h2', null, 'Quote details'),
        field('Valid until', validUntil, { hint: 'After this day the quote shows as Expired. It can still be converted.' }),
        field('Notes / terms', notes, { hint: 'Optional. Printed on the quote above the footer.' }));
    } else {
      extraSection = h('section', { class: 'card' }, h('fieldset', { class: 'segmented' },
        h('legend', null, 'Payment method'),
        receipt.PAYMENT_METHODS.map((m) => [
          h('input', {
            type: 'radio', name: 'payment', id: 'pay-' + m.id, value: m.id,
            checked: draft.paymentMethod === m.id,
            onchange: () => { draft.paymentMethod = m.id; },
          }),
          h('label', { for: 'pay-' + m.id }, m.label),
        ])));
    }

    // ---- Save ----
    const saveBtn = h('button', { type: 'submit', class: isInvoice ? 'btn btn-invoice' : 'btn' }, saveLabel);
    let saving = false;     // double tap: the first save is still running
    let dateError = '';     // a sale date outside the allowed range: Save stays disabled until it is fixed
    const refreshSave = () => { saveBtn.disabled = saving || !!dateError; };

    // ---- Sale date (new documents only; an edit keeps the document's own date) ----
    // Shows "Today"; tapping opens the native date picker (today - 60 days to today). A past day shows the date, a
    // "Back-dated" tag and "Reset to today". draft.saleDay '' = today, so a draft left open past midnight moves on.
    let dateCard = null;
    let dateInput = null;
    let monthNote = null;
    let paintDate = () => {};
    if (!editing) {
      dateInput = h('input', { type: 'date', class: 'date-picker', id: 'sale-date' });
      const valueEl = h('span', { class: 'date-value' });
      const tag = h('span', { class: 'badge badge-backdated' }, 'Back-dated');
      const reset = h('button', { type: 'button', class: 'link-btn date-reset', onclick: () => setDay('') }, 'Reset to today');
      const errEl = h('p', { class: 'field-error', id: 'sale-date-err', role: 'alert', hidden: true });
      const display = h('div', { class: 'date-display' }, valueEl, tag, dateInput);
      dateInput.setAttribute('aria-describedby', errEl.id);
      monthNote = h('p', { class: 'month-warning', role: 'status', hidden: true });
      const setDay = (day) => {
        draft.saleDay = !day || day === receipt.localDay(new Date()) ? '' : day;
        paintDate();
      };
      paintDate = () => {
        const now = new Date();
        const { min, max } = receipt.saleDayLimits(now);
        const day = draft.saleDay;
        dateInput.min = min;
        dateInput.max = max;
        if (dateInput.value !== (day || max)) dateInput.value = day || max;
        dateError = receipt.saleDayError(day, now);
        valueEl.textContent = !day ? 'Today' : receipt.formatDay(day) || 'Pick a date';
        tag.hidden = !day || !!dateError;
        reset.hidden = !day;
        errEl.textContent = dateError;
        errEl.hidden = !dateError;
        dateInput.toggleAttribute('aria-invalid', !!dateError);
        display.classList.toggle('is-invalid', !!dateError);
        // GST on and an earlier month: the sale goes into a GST month that may already be filed. Quotes are not sales.
        const earlier = gstOn && mode !== 'quote' && !!day && !dateError && receipt.inEarlierMonth(day, now);
        monthNote.hidden = !earlier;
        if (earlier) {
          const month = receipt.monthName(day, now);
          monthNote.replaceChildren('This adds to ', h('strong', null, month), "'s GST total. If you've already filed "
            + month + ', you may need to amend it.');
        }
        // Invoice: the due date follows the sale date until changed by hand; it can't be before the sale date.
        if (dueDate) {
          if (!dateError && !draft.dueTouched) {
            draft.dueDate = calc.defaultDueDate(saleDate());
            dueDate.value = draft.dueDate;
            setError(dueDate, '');
          }
          dueDate.min = invoiceDayNow();
        }
        if (downHeading) downHeading.textContent = day && !dateError ? 'Down payment on ' + receipt.formatDay(day) : 'Down payment today';
        refreshSave();
      };
      const onPick = () => setDay(dateInput.value);
      dateInput.addEventListener('input', onPick);
      dateInput.addEventListener('change', onPick);
      // A computer's browser opens the picker only from its icon: open it from anywhere on the row.
      dateInput.addEventListener('click', () => { try { dateInput.showPicker(); } catch { /* not supported: native tap */ } });
      dateCard = h('section', { class: 'card date-card' },
        h('div', { class: 'date-row' },
          h('label', { for: dateInput.id, class: 'date-label' }, 'Date'),
          display,
          reset),
        errEl);
    }

    async function onSubmit(e) {
      e.preventDefault();
      if (saving) return; // double tap: the first save is still running
      paintDate(); // the day may have changed since the form opened
      if (dateError) { dateInput.focus(); return; }
      // Drop fully blank lines, but keep at least one to show errors on.
      const candidates = draft.lines.filter((l) => !isBlank(l));
      if (!candidates.length) {
        const first = draft.lines[0];
        setError(first.inputs.desc, 'Add at least one item');
        first.inputs.desc.focus();
        return;
      }

      let firstBad = null;
      if (isInvoice && !draft.customerName.trim()) {
        setError(custName, "Enter the customer's name: an invoice has to say who owes the money.");
        firstBad = custName;
      }
      const parsed = [];
      for (const l of candidates) {
        const { desc, qty, price } = l.inputs;
        const dOk = !!l.description.trim();
        const qErr = money.qtyError(l.qty);
        let pErr = money.priceError(l.price);
        if (!qErr && !pErr && lineTooLarge({ qtyMilli: money.parseQty(l.qty), unitCents: money.parseCents(l.price) })) {
          pErr = 'This line total is too large';
        }
        const qOk = !qErr;
        const pOk = !pErr;
        setError(desc, dOk ? '' : 'Enter a description');
        setError(qty, qErr);
        setError(price, pErr);
        if (!firstBad) firstBad = !dOk ? desc : !qOk ? qty : !pOk ? price : null;
        const p = parseLine(l);
        if (p) parsed.push(p);
      }
      if (validUntil && !filter.parseDay(draft.validUntil)) {
        setError(validUntil, 'Pick the last day this quote is valid');
        if (!firstBad) firstBad = validUntil;
      }
      let downPayment = null;
      if (isInvoice) {
        const dueErr = calc.validateDueDate(saleDate(), draft.dueDate);
        setError(dueDate, dueErr || '');
        if (dueErr && !firstBad) firstBad = dueDate;
        if (downAmount) {
          // Blank or 0: no down payment (a credit sale). Otherwise no more than the total (once the items are valid).
          const a = calc.parseAmount(draft.downAmount);
          let msg = a.error;
          if (!msg && a.cents && parsed.length === candidates.length) {
            let totalCents = null;
            try { totalCents = money.calcTotals(parsed, rateBp).totalCents; } catch { /* too large: the item says so */ }
            // The down payment is dated on the invoice's sale date (receipt.buildInvoice), like the invoice itself.
            const now = new Date();
            const pay = { amountCents: a.cents, method: draft.downMethod, date: invoiceDayNow() };
            const problem = totalCents === null ? null
              : calc.paymentProblem({ kind: 'invoice', totalCents, payments: [], date: receipt.saleDateIso(draft.saleDay, now) }, pay, now, { downPayment: true });
            if (problem) msg = problem.message;
            else downPayment = { amountCents: a.cents, method: draft.downMethod };
          }
          if (msg) {
            setError(downAmount, msg);
            if (!firstBad) firstBad = downAmount;
          }
        }
      }
      if (firstBad) { firstBad.focus(); return; }

      const input = {
        customer: { name: draft.customerName, phone: draft.customerPhone, tin: draft.customerTin, address: draft.customerAddress },
        lines: parsed,
      };
      if (mode === 'quote') Object.assign(input, { validUntil: draft.validUntil, notes: draft.notes });
      else if (isInvoice) Object.assign(input, { dueDate: draft.dueDate, notes: draft.notes, downPayment });
      else input.paymentMethod = draft.paymentMethod;
      if (!editing) input.saleDay = draft.saleDay;

      saving = true;
      refreshSave();
      let saved;
      try {
        const fresh = await db.getSettings(); // in case settings changed in another tab
        saved = await opts.save(input, fresh);
      } catch (err) {
        console.error(err);
        safety.notSaved(err); // the form keeps everything typed
        saving = false;
        refreshSave();
        return;
      }
      autoSaveFrom(saved); // after the document is safe; never throws
    }

    /**
     * Add the document's customer and items to saved Customers/Products (js/autosave.js).
     * The document is already saved, so a failure here only shows a notice.
     */
    async function autoSaveFrom(saved) {
      try {
        const result = await autosave.run(saved);
        if (!result.priceChanges.length) return;
        const update = await ui.confirm(autosave.priceMessage(result.priceChanges, money.formatCents),
          { okText: 'Update', cancelText: 'Keep old prices' });
        if (update) {
          await autosave.applyPrices(result.priceChanges);
          toast('Saved prices updated');
        }
      } catch (err) {
        console.error('Auto-save of customer/products failed', err);
        toast(docWord + ' saved, but customer/products were not updated');
      }
    }

    const form = h('form', { class: 'form', novalidate: true, onsubmit: onSubmit },
      setupHint,
      dateCard,
      h('section', { class: 'card' },
        h('h2', null, 'Customer'),
        field('Name', custName, {
          required: isInvoice,
          hint: isInvoice ? 'Required: an invoice has to say who owes the money.' : mode === 'quote' ? 'Optional.' : 'Optional. Leave blank for a walk-in sale.',
        }),
        field('Phone', custPhone, { hint: isInvoice ? 'Strongly suggested: payment reminders go by WhatsApp.' : 'Optional. Used for the WhatsApp link.' }),
        phoneWarning,
        gstOn ? field('TIN', custTin, { hint: 'Optional. Printed under Bill To.' }) : null,
        field('Address', custAddress, { hint: 'Optional. Printed under Bill To.' })),
      h('section', { class: 'items-section' },
        h('h2', { class: 'section-title' }, 'Items'),
        gstOn ? h('p', { class: 'field-hint items-hint' }, 'Prices exclude GST.') : null,
        linesEl,
        addItem),
      extraSection,
      monthNote,
      h('div', { class: 'sticky-bar sticky-bar-split' }, totalsEl, saveBtn));

    el.append(form);
    paintDate();
    renderLines();
    updatePhoneWarning();
  }

  window.editor = { newDraft, fromDocument, withMode, hasContent, mount };
})();
