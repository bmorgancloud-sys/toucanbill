// Browser test: no screen may scroll sideways at phone widths (320, 360, 390px).
//
// Run with: node --test "tests/browser/*.e2e.js"
//
// Why not just `scrollWidth > innerWidth`: on a phone (mobile emulation here, real Android too)
// an over-wide element WIDENS the layout viewport, so innerWidth grows along with scrollWidth
// and that check passes while the page still scrolls sideways. So this test also requires
// innerWidth to equal the screen width, and names the elements sticking out on failure.
//
// Seeds deliberately awkward data: long unbroken names, emails, descriptions, a long receipt
// prefix and huge amounts. Covers the Quotes list, quote editor and quote detail too, and checks
// that all seven bottom-nav labels show in full. Covers the Stats tab (with the Custom range open).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

const WIDTHS = [320, 360, 375, 390, 430];
const LONG = 'Supercalifragilisticexpialidocious';

let page, evaluate, ids;

/** Screen width check plus the elements that stick out past it. */
function measure(width) {
  return evaluate(`(() => {
    const W = ${width};
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('dialog') || el.offsetParent === null) continue;
      // Clipped inside a scrolling/clipping box that itself fits: not page overflow.
      let clipped = false;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== 'visible') { clipped = a.getBoundingClientRect().right <= W + 0.5; break; }
      }
      if (clipped) continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.right > W + 0.5) out.push(el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + ' (right ' + Math.round(r.right) + ')');
    }
    return { inner: window.innerWidth, scroll: document.documentElement.scrollWidth, out: out.slice(0, 6) };
  })()`);
}

/** Every chip row (ui.chipGroup) on screen: inside the screen, not scrollable, every label whole and 48px+ tall. */
async function assertChipRows(width, what, expectedRows) {
  const rows = await evaluate(`[...document.querySelectorAll('.chips')].map((row) => {
    const r = row.getBoundingClientRect();
    return { left: r.left, right: r.right, overflowX: getComputedStyle(row).overflowX, scrolls: row.scrollWidth > row.clientWidth,
      labels: [...row.querySelectorAll('label')].map((l) => { const b = l.getBoundingClientRect();
        return { text: l.textContent, cut: l.scrollWidth > l.clientWidth, left: b.left, right: b.right, height: b.height }; }) };
  })`);
  assert.equal(rows.length, expectedRows, what + ': chip rows');
  for (const r of rows) {
    assert.ok(r.left >= 0 && r.right <= width + 0.5, `${what} at ${width}px: chip row spans ${r.left}-${r.right}px`);
    assert.ok(!['auto', 'scroll'].includes(r.overflowX) && !r.scrolls, `${what} at ${width}px: chip row scrolls sideways`);
    for (const l of r.labels) {
      assert.ok(!l.cut, `${what} at ${width}px: chip "${l.text}" is cut off`);
      assert.ok(l.left >= 0 && l.right <= width + 0.5 && l.height >= 48, `${what} at ${width}px: chip "${l.text}" fits and is 48px+ tall`);
    }
  }
  return rows;
}

async function assertFits(width, what) {
  const m = await measure(width);
  assert.ok(m.inner === width && m.scroll <= m.inner,
    `${what} at ${width}px: page is ${m.scroll}px wide (viewport ${m.inner}px). Too wide: ${m.out.join(', ') || '?'}`);
}

/** Go to a route and wait for its content (and for async renders to settle). */
async function visit(hash) {
  await evaluate(`location.hash = ${JSON.stringify(hash)}; true`);
  await page.waitFor(`location.hash === ${JSON.stringify(hash)} && document.querySelector('#view > div') && document.querySelector('#view > div').childElementCount > 0`, hash);
  await page.sleep(150);
}

test.before(async () => {
  page = await harness.open('#/products');
  ({ evaluate } = page);
  ids = await evaluate(`(async () => {
    // The demo's business, products and customers as a baseline (its full history is checked in demo.e2e.js).
    const d = demo.build();
    await db.setSettings({ business: d.settings.business, receiptPrefix: 'INVOICE-BELMOPAN-BRANCH-' });
    await db.putMany({ products: d.products.map(({ id, ...p }) => p), customers: d.customers.map(({ id, ...c }) => c) });
    const pid = await db.put('products', { name: 'Extra long product ${LONG}${LONG}', unit: 'bag${LONG}', priceCents: 123456789012, zeroRated: true });
    const cid = await db.put('customers', { name: 'Hardware${LONG}${LONG}Limited', phone: '+501 622-9887-1234-5678', email: 'accounts.receivable.department@belmopanhardware${LONG}.example.com', tin: '000123456789000123456789', address: '${LONG}${LONG} Street' });
    const s = await db.getSettings();
    s.business = { ...s.business, email: 'very.long.business.email.address@${LONG}.example.com', address: '${LONG}${LONG}' };
    const r = await db.saveNewDocument('receipt', receipt.buildReceipt({
      customer: { name: 'Hardware${LONG}${LONG}Limited', phone: '622-9887', tin: '000123456789000123456789', address: '${LONG}' },
      paymentMethod: 'transfer',
      lines: [{ description: '${LONG}${LONG}', qtyMilli: 123456, unitCents: 9876543210, zeroRated: false }],
    }, s, new Date()));
    await db.voidReceipt(r.id, '${LONG}${LONG}');
    await db.setSettings({ quotePrefix: 'QUOTATION-BELMOPAN-BRANCH-' });
    const q = await db.saveNewDocument('quote', quote.buildQuote({
      customer: { name: 'Hardware${LONG}${LONG}Limited', phone: '622-9887', tin: '000123456789000123456789', address: '${LONG}' },
      lines: [{ description: '${LONG}${LONG}', qtyMilli: 123456, unitCents: 9876543210, zeroRated: false }],
      validUntil: '2020-01-01', notes: '${LONG}${LONG} deposit',
    }, s, new Date()));
    await db.saveNewDocument('quote', quote.buildQuote({ customer: { name: 'Kim' }, validUntil: quote.defaultValidUntil(), notes: '',
      lines: [{ description: 'Pizza', qtyMilli: 1000, unitCents: 500, zeroRated: false }] }, s, new Date()));
    await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: 'Kim', phone: '' }, paymentMethod: 'cash',
      lines: [{ description: 'Pizza', qtyMilli: 1000, unitCents: 500, zeroRated: false }] }, s, new Date()));
    for (let i = 0; i < 5; i++) {  // enough receipts for the Stats tab to show its sections
      await db.saveNewDocument('receipt', receipt.buildReceipt({ customer: { name: '${LONG}${LONG}', phone: '' }, paymentMethod: 'card',
        lines: [{ description: '${LONG}', qtyMilli: 99000, unitCents: 9876543210, zeroRated: false }] }, s, new Date()));
    }
    // Invoices: one part paid with long names, notes and payment references; one with nothing paid (full editor).
    const inv = await db.saveNewDocument('receipt', receipt.buildInvoice({
      customer: { name: 'Hardware${LONG}${LONG}Limited', phone: '622-9887', tin: '000123456789000123456789', address: '${LONG}' },
      lines: [{ description: '${LONG}${LONG}', qtyMilli: 123456, unitCents: 9876543210, zeroRated: false }],
      dueDate: '2099-12-31', notes: '${LONG}${LONG} notes', downPayment: { amountCents: 123456789, method: 'transfer' },
    }, s, new Date()));
    await db.recordPayment(inv.id, { amountCents: 987654321, method: 'card', date: filter.dayString(new Date()), note: '${LONG}${LONG}' });
    const open = await db.saveNewDocument('receipt', receipt.buildInvoice({ customer: { name: 'Kim', phone: '' }, dueDate: calc.defaultDueDate(new Date()),
      notes: '', lines: [{ description: 'Pizza', qtyMilli: 1000, unitCents: 500, zeroRated: false }], downPayment: null }, s, new Date()));
    return { receipt: r.id, product: pid, customer: cid, quote: q.id, invoice: inv.id, openInvoice: open.id };
  })()`);
});

test.after(async () => {
  if (page) await page.close();
});

for (const width of WIDTHS) {
  test(`every screen fits ${width}px with no sideways scroll`, async () => {
    await page.setWidth(width);
    // The update popup (js/update.js, as a preview) fits on screen; "Later" leaves the header chip, which stays for
    // every screen below. The chip is a 48px tap target but doesn't make the header taller.
    await evaluate(`appUpdate.preview(), true`);
    await page.waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'update popup');
    await page.sleep(500);   // the pop-in animation
    const pop = await evaluate(`(() => {
      const d = document.querySelector('dialog.update-pop[open]'), r = d.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, scrolls: d.scrollWidth > d.clientWidth,
        title: d.querySelector('h2').scrollWidth <= d.querySelector('h2').clientWidth,
        buttons: [...d.querySelectorAll('button')].map((b) => { const x = b.getBoundingClientRect();
          return { text: b.textContent, right: x.right, h: x.height, cut: b.scrollWidth > b.clientWidth }; }) };
    })()`);
    assert.ok(pop.left >= 0 && pop.right <= width + 0.5 && pop.top >= 0 && pop.bottom <= 800.5, `update popup on screen at ${width}px: ${JSON.stringify(pop)}`);
    assert.ok(!pop.scrolls && pop.title, `update popup: nothing sticks out sideways at ${width}px`);
    for (const b of pop.buttons) assert.ok(b.h >= 48 && !b.cut && b.right <= pop.right, `popup button "${b.text}" whole and 48px+ tall at ${width}px`);
    // The headline is picked at random: every line must fit, so set each in turn and measure again.
    const misfits = await evaluate(`(() => {
      const d = document.querySelector('dialog.update-pop[open]'), t = d.querySelector('h2'), was = t.textContent, bad = [];
      for (const line of appUpdate.LINES) {
        t.textContent = line;
        const r = d.getBoundingClientRect();
        if (r.top < 0 || r.bottom > 800.5 || d.scrollWidth > d.clientWidth || d.scrollHeight > d.clientHeight
          || t.scrollWidth > t.clientWidth) bad.push(line);
      }
      t.textContent = was;
      return bad;
    })()`);
    assert.deepEqual(misfits, [], `every update headline fits the popup at ${width}px`);
    await evaluate(`[...document.querySelectorAll('dialog.update-pop button')].find((b) => b.textContent === 'Later').click(), true`);
    const chip = await evaluate(`(() => {
      const c = document.querySelector('.app-header .update-chip'), head = document.querySelector('.app-header');
      const r = c.getBoundingClientRect(), withChip = head.getBoundingClientRect().height;
      c.hidden = true; const without = head.getBoundingClientRect().height; c.hidden = false;
      return { right: r.right, h: r.height, withChip, without, open: !!document.querySelector('dialog[open]') };
    })()`);
    assert.ok(!chip.open, 'Later closed the popup');
    assert.ok(chip.right <= width + 0.5 && chip.h >= 48, `header chip fits and is 48px+ tall at ${width}px`);
    assert.equal(chip.withChip, chip.without, `the chip doesn't make the header taller at ${width}px`);
    const routes = [
      ['#/history', 'History'],
      ['#/receipt/' + ids.receipt, 'Receipt detail (voided)'],
      ['#/new', 'New Receipt'],
      ['#/products', 'Products'],
      ['#/products/' + ids.product, 'Product edit'],
      ['#/products/new', 'Product add'],
      ['#/customers', 'Customers'],
      ['#/customers/' + ids.customer, 'Customer edit'],
      ['#/statement/' + ids.customer, 'Statement (long names, huge amounts)'],
      ['#/statements', 'Statements list (long names)'],
      ['#/settings', 'Settings'],
      ['#/quotes', 'Quotes list'],
      ['#/quote/' + ids.quote, 'Quote detail (expired)'],
      ['#/quote/' + ids.quote + '/edit', 'Quote editor (edit)'],
      ['#/quote/new', 'Quote editor (new)'],
      ['#/summary/' + require('../../js/summary.js').dayOf(new Date()), 'Daily summary (demo data)'],
      ['#/summary/2020-01-01', 'Daily summary (empty)'],
      ['#/invoices', 'Invoices list'],
      ['#/invoice/' + ids.invoice, 'Invoice (part paid, long names)'],
      ['#/invoice/' + ids.invoice + '/edit', 'Invoice edit (paid: due date, notes, phone)'],
      ['#/invoice/' + ids.openInvoice, 'Invoice (unpaid)'],
      ['#/invoice/' + ids.openInvoice + '/edit', 'Invoice editor (unpaid)'],
      ['#/stats', 'Stats (custom range)'],
    ];
    // Stats with the Custom range open, so the From/To row is measured too.
    await evaluate(`localStorage.setItem('resibobz.stats.range', JSON.stringify({ preset: 'custom', custom: { from: '2020-01-01', to: '2030-12-31' } })); true`);
    for (const [hash, what] of routes) {
      await visit(hash);
      await assertFits(width, what);
      // The highlighted tab's label shows in full too (every tab is the active one on some route here).
      const active = await evaluate(`(() => { const s = document.querySelector('.bottom-nav a.active span');
        return { label: s.textContent, cut: s.scrollWidth > s.clientWidth + 0.5 }; })()`);
      assert.ok(!active.cut, `${what} at ${width}px: the active nav label "${active.label}" is cut off`);
    }

    // Bottom nav: seven tabs, each label shown in full (not cut off with an ellipsis), 48px+ tall.
    const nav = await evaluate(`[...document.querySelectorAll('.bottom-nav a')].map((a) => {
      const s = a.querySelector('span'); const r = a.getBoundingClientRect();
      return { label: s.textContent, cut: s.scrollWidth > s.clientWidth + 0.5, right: r.right, height: r.height };
    })`);
    assert.deepEqual(nav.map((n) => n.label), ['New', 'History', 'Quotes', 'Stats', 'Products', 'Customers', 'Settings']);
    for (const n of nav) {
      assert.ok(!n.cut, `nav label "${n.label}" is cut off at ${width}px`);
      assert.ok(n.right <= width + 0.5 && n.height >= 48, `nav "${n.label}" fits and is 48px+ tall`);
    }
    // Being the active tab never makes a label wider (bold did: "Custom…" at 360px), whatever the phone's font.
    const grow = await evaluate(`[...document.querySelectorAll('.bottom-nav a')].map((a) => {
      const s = a.querySelector('span'), was = a.classList.contains('active');
      a.classList.remove('active'); const off = s.scrollWidth;
      a.classList.add('active'); const on = s.scrollWidth;
      a.classList.toggle('active', was);
      return { label: s.textContent, off, on };
    }).filter((x) => x.on !== x.off)`);
    assert.deepEqual(grow, [], `active nav labels are as wide as inactive ones at ${width}px`);

    // Quotes: the status chip row and the date chip row stay inside the screen.
    await visit('#/quotes');
    const qrows = await assertChipRows(width, 'Quotes', 2);
    // Date chips: one row of 5. Statuses: 5 across from 440px, else 3 + 2 (both rows filling the width).
    assert.equal(new Set(await evaluate(`[...document.querySelectorAll('.chips')[0].querySelectorAll('label')].map((l) => Math.round(l.getBoundingClientRect().top))`)).size, 1, 'date chips in one row');
    const statusTops = await evaluate(`[...document.querySelectorAll('.chips')[1].querySelectorAll('label')].map((l) => Math.round(l.getBoundingClientRect().top))`);
    assert.equal(new Set(statusTops).size, width >= 440 ? 1 : 2, 'status chips: rows');
    assert.ok(qrows[1].labels.at(-1).right >= qrows[1].right - 1, 'second status row fills the width');
    await evaluate(`document.getElementById('date-custom').click(); true`);
    await assertFits(width, 'Quotes with custom range');
    await evaluate(`document.getElementById('date-all').click(); true`);

    // History: five date chips in one row, no sideways scrolling.
    await visit('#/history');
    await evaluate(`document.getElementById('date-custom').click(); true`);
    await assertFits(width, 'History custom range');
    const [hrow] = await assertChipRows(width, 'History', 1);
    assert.deepEqual(hrow.labels.map((l) => l.text), ['Today', 'Week', 'Month', 'All', 'Custom']);
    const widths = hrow.labels.map((l) => Math.round(l.right - l.left));
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, `date chips are equal width: ${widths}`);
    assert.ok(await evaluate(`!document.querySelector('.date-range').hidden`), 'Custom shows the From/To inputs');

    // Every status button visible, and both halves of the Receipts / Invoices switch.
    const buttons = await evaluate(`[...document.querySelectorAll('.segmented:not(.chips):not(.list-switch) label')].map((l) => l.getBoundingClientRect().right)`);
    assert.equal(buttons.length, 3);
    for (const right of buttons) assert.ok(right <= width, `status button ends at ${right}px, past ${width}px`);
    const halves = await evaluate(`[...document.querySelectorAll('.list-switch label')].map((l) => ({ text: l.textContent, right: l.getBoundingClientRect().right, h: l.getBoundingClientRect().height, cut: l.scrollWidth > l.clientWidth }))`);
    assert.deepEqual(halves.map((x) => x.text), ['Receipts', 'Invoices']);
    for (const x of halves) assert.ok(x.right <= width && x.h >= 48 && !x.cut, `switch "${x.text}" fits, 48px+ tall, not cut at ${width}px`);
    // History's Print / Share PDF panel open.
    await evaluate(`document.querySelector('.list-share-btn').click(); true`);
    await page.waitFor(`!!document.querySelector('.list-share button:not([disabled])')`, 'History share panel');
    await assertFits(width, 'History with the Print / Share panel open');
    await evaluate(`document.getElementById('date-all').click(); true`);

    // Invoices list: the same date chips in one row, then six status chips (3 + 3 on phones), every label whole.
    await visit('#/invoices');
    const [idates, irow] = await assertChipRows(width, 'Invoices', 2);
    assert.deepEqual(idates.labels.map((l) => l.text), ['Today', 'Week', 'Month', 'All', 'Custom']);
    assert.deepEqual(irow.labels.map((l) => l.text), ['All', 'Unpaid', 'Part paid', 'Paid', 'Overdue', 'Voided']);
    const itops = await evaluate(`[...document.querySelectorAll('.chips')[1].querySelectorAll('label')].map((l) => Math.round(l.getBoundingClientRect().top))`);
    assert.equal(new Set(itops).size, width >= 720 ? 1 : 2, 'invoice status chips: rows');
    await evaluate(`document.getElementById('date-custom').click(); true`);
    await assertFits(width, 'Invoices with custom range');
    await evaluate(`document.querySelector('.list-share-btn').click(); true`);
    await page.waitFor(`!!document.querySelector('.list-share button:not([disabled])')`, 'Invoices share panel');
    await assertFits(width, 'Invoices with the Print / Share panel open');
    await evaluate(`document.getElementById('date-all').click(); true`);

    // Customers: the long-named customer with an open invoice shows "Owes $X", inside the screen and 48px+ tall.
    await visit('#/customers');
    const owes = await evaluate(`[...document.querySelectorAll('.owes-link')].map((a) => { const r = a.getBoundingClientRect(); return { right: r.right, h: r.height }; })`);
    assert.ok(owes.length >= 1, 'a customer with an open invoice shows Owes');
    for (const o of owes) assert.ok(o.right <= width + 0.5 && o.h >= 48, `Owes link fits and is 48px+ tall at ${width}px`);

    // An invoice's payment receipt panel open (long references), then New in invoice mode, then back to Receipt.
    await visit('#/invoice/' + ids.invoice);
    await evaluate(`document.querySelector('.payment-row .btn').click(); true`);
    await page.waitFor(`!!document.querySelector('.payment-share:not([hidden]) button')`, 'payment receipt panel');
    await assertFits(width, 'Invoice with a payment receipt panel open');
    await visit('#/new');
    await evaluate(`document.querySelector('label[for="kind-invoice"]').click(); true`);
    await page.waitFor(`!!document.querySelector('.down-payment')`, 'invoice mode');
    await assertFits(width, 'New Invoice');
    await evaluate(`document.querySelector('label[for="kind-receipt"]').click(); true`);
    await page.waitFor(`!!document.getElementById('pay-cash')`, 'receipt mode');

    // New Receipt with a long description typed in.
    await visit('#/new');
    await evaluate(`(() => {
      const i = [...document.querySelectorAll('.field label')].find((l) => l.textContent.trim() === 'Description').control;
      i.value = ${JSON.stringify(LONG + LONG)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true;
    })()`);
    await assertFits(width, 'New Receipt with long description');
    await evaluate(`(() => { const i = [...document.querySelectorAll('.field label')].find((l) => l.textContent.trim() === 'Description').control;
      i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); // leave no draft behind

    // Dialog buttons stay inside the dialog.
    await visit('#/products/' + ids.product);
    await evaluate(`ui.confirm('Replace all data on this device?', { okText: 'Replace all data', danger: true }); true`);
    await page.waitFor(`!!document.querySelector('dialog[open]')`, 'dialog');
    const d = await evaluate(`(() => { const d = document.querySelector('dialog[open]'); const r = d.getBoundingClientRect();
      return { right: r.right, overflow: d.scrollWidth - d.clientWidth, btns: [...d.querySelectorAll('button')].map((b) => b.getBoundingClientRect().right) }; })()`);
    await evaluate(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Cancel').click(); true`);
    assert.ok(d.right <= width && d.overflow <= 0, `dialog fits (${d.right}px, overflow ${d.overflow}px)`);
    for (const right of d.btns) assert.ok(right <= d.right + 0.5, `dialog button ends at ${right}px, past the dialog edge ${d.right}px`);
  });
}
