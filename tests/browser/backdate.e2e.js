// Browser test: back-dating a sale on New (receipt, invoice, quote). Step 1 of feature/backdate.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"   (needs Chrome; no npm)
// The Date row shows "Today"; a past day (up to 60 days back) shows a Back-dated tag and "Reset to today"; a future
// day or 61 days back is an inline error that disables Save; the previous-month GST note shows only with GST on.
// The last test sets the clock to 11:50 PM in Belize (UTC-6, so UTC is already tomorrow) and back-dates to yesterday.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

let page, evaluate, waitFor;

/** Local "YYYY-MM-DD" `n` days before the page's today. */
const dayAgo = (n) => evaluate(`(() => { const t = new Date(); return receipt.localDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() - ${n})); })()`);
const pickDay = (day) => evaluate(`(() => { const i = document.getElementById('sale-date'); i.value = ${JSON.stringify(day)};
  i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const row = () => evaluate(`(() => {
  const vis = (el) => !!el && !el.hidden && !el.closest('[hidden]');
  const i = document.getElementById('sale-date');
  const err = document.getElementById('sale-date-err');
  const note = document.querySelector('.month-warning');
  return {
    value: document.querySelector('.date-value').textContent,
    tag: vis(document.querySelector('.badge-backdated')),
    reset: vis(document.querySelector('.date-reset')),
    error: vis(err) ? err.textContent : '',
    min: i.min, max: i.max, input: i.value,
    saveDisabled: document.querySelector('form.form button[type=submit]').disabled,
    note: vis(note) ? note.textContent : '',
    scrollWidth: document.documentElement.scrollWidth,
  };
})()`);
const setField = (label, value) => evaluate(`(() => {
  const i = [...document.querySelectorAll('.field label')].find((l) => l.textContent.replace('*', '').trim() === ${JSON.stringify(label)}).control;
  i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
async function openNew(hash = '#/new') {
  await evaluate(`location.hash = '#/settings'; true`);
  await waitFor(`location.hash === '#/settings'`, 'settings');
  await evaluate(`location.hash = ${JSON.stringify(hash)}; true`);
  await waitFor(`!!document.getElementById('sale-date') && !!document.querySelector('.line-item')`, 'editor with a Date row');
}
async function fillAndSave(desc, price, saveText) {
  await setField('Description', desc);
  await setField('Unit price ($)', price);
  await evaluate(`[...document.querySelectorAll('form.form button[type=submit]')].find((b) => b.textContent.trim() === ${JSON.stringify(saveText)}).click(); true`);
}
const localDayOf = (expr) => evaluate(`(${expr}).then((r) => ({ day: receipt.localDay(new Date(r.date)), created: r.createdAt, back: receipt.isBackdated(r), r }))`);

test.before(async () => {
  page = await harness.open('#/new');
  ({ evaluate, waitFor } = page);
  await evaluate(`db.setSettings({ business: { name: 'Test Store', address: '', phone: '', email: '', gstTin: '000123456' } }).then(() => true)`);
});
test.after(async () => { if (page) await page.close(); });

test('the Date row shows Today by default, limited to the last 60 days', async () => {
  await openNew();
  const s = await row();
  assert.equal(s.value, 'Today');
  assert.equal(s.tag, false);
  assert.equal(s.reset, false);
  assert.equal(s.error, '');
  assert.equal(s.max, await dayAgo(0));
  assert.equal(s.min, await dayAgo(60));
  assert.equal(s.input, s.max);
  assert.equal(s.saveDisabled, false);
});

test('3 days ago: Back-dated tag and Reset; saves with that sale date and createdAt = now; New goes back to Today', async () => {
  await openNew();
  const day = await dayAgo(3);
  await pickDay(day);
  let s = await row();
  assert.equal(s.value, await evaluate(`receipt.formatDay(${JSON.stringify(day)})`));
  assert.ok(s.tag && s.reset && !s.error && !s.saveDisabled);
  const before = await evaluate('Date.now()');
  await fillAndSave('Test Product A', '10', 'Save receipt');
  await waitFor(`/^#\\/receipt\\/\\d+/.test(location.hash) && !!document.querySelector('.totals')`, 'receipt screen', 10000);
  const saved = await localDayOf(`db.getAll('receipts').then((a) => a[a.length - 1])`);
  assert.equal(saved.day, day);
  assert.ok(Date.parse(saved.created) >= before && Date.parse(saved.created) <= Date.now() + 1000, 'createdAt = when entered');
  assert.equal(saved.back, true);
  assert.equal(saved.r.enteredAt, undefined, 'no new field');
  await openNew();
  s = await row();
  assert.equal(s.value, 'Today', 'the next sale starts on today');
  assert.equal(s.tag, false);
});

test('61 days ago or tomorrow: inline error and Save disabled until fixed; Reset to today clears it', async () => {
  await openNew();
  await pickDay(await dayAgo(61));
  let s = await row();
  assert.match(s.error, /up to 60 days/);
  assert.ok(s.saveDisabled && !s.tag && s.reset);
  await pickDay(await dayAgo(-1));
  s = await row();
  assert.match(s.error, /future/);
  assert.ok(s.saveDisabled);
  await evaluate(`document.querySelector('.date-reset').click(); true`);
  s = await row();
  assert.deepEqual([s.value, s.error, s.saveDisabled, s.reset], ['Today', '', false, false]);
  // No dialog was used: the message sits under the row.
  assert.equal(await evaluate(`!!document.querySelector('dialog[open]')`), false);
});

test('previous-month note: only with GST on and an earlier month; never on quotes', async () => {
  const lastOfPrev = await evaluate(`(() => { const t = new Date(); return receipt.localDay(new Date(t.getFullYear(), t.getMonth(), 0)); })()`);
  const month = await evaluate(`receipt.monthName(${JSON.stringify(lastOfPrev)})`);
  await openNew();
  await pickDay(lastOfPrev);
  let s = await row();
  assert.equal(s.note, `This adds to ${month}'s GST total. If you've already filed ${month}, you may need to amend it.`);
  // Same month (when today is not the 1st): no note.
  if ((await dayAgo(0)).slice(0, 7) === (await dayAgo(1)).slice(0, 7)) {
    await pickDay(await dayAgo(1));
    assert.equal((await row()).note, '');
  }
  // A quote is not a sale: no note.
  await openNew('#/quote/new');
  await pickDay(lastOfPrev);
  assert.equal((await row()).note, '');
  // GST off: no note.
  await evaluate(`db.setSetting('gstEnabled', false).then(() => true)`);
  await openNew();
  await evaluate(`document.querySelector('.date-reset') && !document.querySelector('.date-reset').hidden && document.querySelector('.date-reset').click(); true`);
  await pickDay(lastOfPrev);
  s = await row();
  assert.ok(s.tag);
  assert.equal(s.note, '');
  await evaluate(`document.querySelector('.date-reset').click(); db.setSetting('gstEnabled', true).then(() => true)`);
});

test('a back-dated invoice and a back-dated quote keep their sale date; editing a quote has no Date row', async () => {
  await openNew();
  await evaluate(`document.getElementById('kind-invoice').click(); true`);
  await waitFor(`!!document.querySelector('.btn-invoice') && !!document.getElementById('sale-date')`, 'invoice mode');
  const day = await dayAgo(5);
  await pickDay(day);
  await setField('Name', 'Test Customer A');
  await fillAndSave('Test Product B', '20', 'Save invoice');
  await waitFor(`/^#\\/invoice\\/\\d+/.test(location.hash)`, 'invoice screen', 10000);
  const inv = await localDayOf(`db.getAll('receipts').then((a) => a[a.length - 1])`);
  assert.equal(inv.r.kind, 'invoice');
  assert.equal(inv.day, day);
  assert.equal(inv.back, true);

  await openNew('#/quote/new');
  await pickDay(await dayAgo(2));
  await fillAndSave('Test Product C', '5', 'Save quote');
  await waitFor(`/^#\\/quote\\/\\d+/.test(location.hash)`, 'quote screen', 10000);
  const q = await localDayOf(`db.getAll('quotes').then((a) => a[a.length - 1])`);
  assert.equal(q.day, await dayAgo(2));
  await evaluate(`location.hash = '#/quote/${q.r.id}/edit'; true`);
  await waitFor(`!!document.querySelector('.line-item')`, 'quote editor');
  assert.equal(await evaluate(`!!document.getElementById('sale-date')`), false, 'an edit keeps the quote date');
  await evaluate(`document.querySelector('form.form button[type=submit]').click(); true`);
  await waitFor(`/^#\\/quote\\/\\d+$/.test(location.hash)`, 'quote saved', 10000);
  const after = await evaluate(`db.get('quotes', ${q.r.id})`);
  assert.equal(after.date, q.r.date);
  assert.equal(after.createdAt, q.r.createdAt);
});

test('converting a quote and correcting a voided receipt start on today', async () => {
  await openNew();
  await pickDay(await dayAgo(4));
  const q = await evaluate(`db.getAll('quotes').then((a) => a[a.length - 1])`);
  await evaluate(`Views.new.startConversion(${JSON.stringify(q)}, 'receipt'); true`);
  await openNew();
  assert.equal((await row()).value, 'Today', 'conversion');
  await evaluate(`location.hash = '#/quotes'; true`); // leave the conversion
  const r = await evaluate(`db.getAll('receipts').then((a) => a[0])`);
  await evaluate(`Views.new.startCorrection(${JSON.stringify(r)}); true`);
  await openNew();
  assert.equal((await row()).value, 'Today', 'correction');
  await evaluate(`[...document.querySelectorAll('.notice .link-btn')].find((b) => b.textContent === 'Discard').click(); true`);
});

test('the back-dated row fits at 320px', async () => {
  await page.setWidth(320);
  await openNew();
  await pickDay(await dayAgo(60));
  const s = await row();
  assert.ok(s.tag && s.reset);
  assert.ok(s.scrollWidth <= 320, 'no horizontal scroll: ' + s.scrollWidth);
  const h = await evaluate(`document.querySelector('.date-display').getBoundingClientRect().height`);
  assert.ok(h >= 48, 'tap target ' + h);
  await evaluate(`document.querySelector('.date-reset').click(); true`);
  await page.setWidth(harness.WIDTH);
});

test('near midnight: 11:50 PM in Belize, back-dated to yesterday, saves as yesterday (no UTC shift)', async () => {
  const late = await harness.open('#/new');
  try {
    await late.cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Belize' });
    await late.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const Real = Date; const n = new Real();
      const off = new Real(n.getFullYear(), n.getMonth(), n.getDate(), 23, 50).getTime() - Real.now();
      class FakeDate extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + off); } static now() { return Real.now() + off; } }
      window.Date = FakeDate;
    })();` });
    await late.reloadAt('#/new');
    await late.waitFor(`typeof db === 'object' && !!document.getElementById('sale-date')`, 'New at 11:50 PM');
    const clock = await late.evaluate(`(() => { const d = new Date(); return { h: d.getHours(), m: d.getMinutes(), utcDay: d.toISOString().slice(0, 10), day: receipt.localDay(d) }; })()`);
    assert.equal(clock.h, 23);
    assert.notEqual(clock.utcDay, clock.day, 'UTC is already tomorrow');
    const yesterday = await late.evaluate(`(() => { const t = new Date(); return receipt.localDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1)); })()`);
    assert.equal(await late.evaluate(`document.getElementById('sale-date').max`), clock.day);
    await late.evaluate(`(() => { const i = document.getElementById('sale-date'); i.value = ${JSON.stringify(yesterday)};
      i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await late.evaluate(`(() => { const set = (l, v) => { const i = [...document.querySelectorAll('.field label')].find((x) => x.textContent.trim() === l).control;
      i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }; set('Description', 'Test Product A'); set('Unit price ($)', '3');
      document.querySelector('form.form button[type=submit]').click(); return true; })()`);
    await late.waitFor(`/^#\\/receipt\\/\\d+/.test(location.hash)`, 'saved', 10000);
    const r = await late.evaluate(`db.getAll('receipts').then((a) => ({ day: receipt.localDay(new Date(a[0].date)), created: receipt.localDay(new Date(a[0].createdAt)), back: receipt.isBackdated(a[0]) }))`);
    assert.deepEqual(r, { day: yesterday, created: clock.day, back: true });
  } finally {
    await late.close();
  }
});

// ---- Step 2: invoices and payments ----
test('a back-dated invoice: due date follows the sale date, saves overdue, and the down payment carries the sale date', async () => {
  await openNew();
  await evaluate(`document.getElementById('kind-invoice').click(); true`);
  await waitFor(`!!document.querySelector('.btn-invoice') && !!document.getElementById('sale-date')`, 'invoice mode');
  const due = () => evaluate(`(() => { const i = [...document.querySelectorAll('.field label')].find((l) => l.textContent.trim() === 'Due date').control;
    return { value: i.value, min: i.min, heading: document.querySelector('.down-payment h3').textContent }; })()`);
  assert.equal((await due()).value, await evaluate(`calc.defaultDueDate(new Date())`), 'today + 14 by default');
  assert.equal((await due()).heading, 'Down payment today');
  const day = await dayAgo(20);
  await pickDay(day);
  const d = await due();
  assert.equal(d.value, await evaluate(`calc.defaultDueDate(filter.parseDay(${JSON.stringify(day)}))`), 'sale date + 14');
  assert.equal(d.min, day);
  assert.equal(d.heading, 'Down payment on ' + await evaluate(`receipt.formatDay(${JSON.stringify(day)})`));
  await setField('Name', 'Test Customer B');
  await setField('Amount paid now ($)', '5');
  await fillAndSave('Test Product D', '30', 'Save invoice');
  await waitFor(`/^#\\/invoice\\/\\d+/.test(location.hash) && !!document.getElementById('record-payment')`, 'invoice screen', 10000);
  const inv = await evaluate(`db.getAll('receipts').then((a) => a[a.length - 1])`);
  assert.equal(await evaluate(`receipt.localDay(new Date(${JSON.stringify(inv.date)}))`), day);
  assert.equal(inv.dueDate, d.value);
  assert.equal(inv.payments[0].date, day, 'down payment on the sale date');
  assert.equal(await evaluate(`calc.status(${JSON.stringify(inv)})`), 'overdue', 'sale + 14 already past: overdue straight away');

  // Record payment: today by default; the earliest day is the invoice date; a day before it is an inline error.
  const form = await evaluate(`(() => { const i = [...document.querySelectorAll('#record-payment .field label')].find((l) => l.textContent.trim() === 'Date paid').control;
    return { value: i.value, min: i.min, max: i.max }; })()`);
  assert.deepEqual(form, { value: await dayAgo(0), min: day, max: await dayAgo(0) });
  await evaluate(`(() => { const i = [...document.querySelectorAll('#record-payment .field label')].find((l) => l.textContent.trim() === 'Date paid').control;
    i.value = ${JSON.stringify(await dayAgo(21))}; i.dispatchEvent(new Event('change', { bubbles: true }));
    const a = [...document.querySelectorAll('#record-payment .field label')].find((l) => l.textContent.trim() === 'Amount ($)').control;
    a.value = '1'; a.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#record-payment button[type=submit]').click(); return true; })()`);
  await waitFor(`[...document.querySelectorAll('#record-payment .field-error')].some((e) => !e.hidden && /before the invoice/.test(e.textContent))`, 'inline date error');
  assert.equal((await evaluate(`db.get('receipts', ${inv.id})`)).payments.length, 1, 'nothing saved');
  // A back-dated payment inside the range saves with that date.
  await evaluate(`(() => { const i = [...document.querySelectorAll('#record-payment .field label')].find((l) => l.textContent.trim() === 'Date paid').control;
    i.value = ${JSON.stringify(await dayAgo(2))}; i.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#record-payment button[type=submit]').click(); return true; })()`);
  await waitFor(`db.get('receipts', ${inv.id}).then((r) => r.payments.length === 2)`, 'payment saved', 10000);
  assert.equal((await evaluate(`db.get('receipts', ${inv.id})`)).payments[1].date, await dayAgo(2));
});

test('a due date changed by hand stays put when the sale date changes', async () => {
  await openNew();
  await evaluate(`document.getElementById('kind-invoice').click(); true`);
  await waitFor(`!!document.querySelector('.btn-invoice')`, 'invoice mode');
  const handDue = await dayAgo(-30);
  await evaluate(`(() => { const i = [...document.querySelectorAll('.field label')].find((l) => l.textContent.trim() === 'Due date').control;
    i.value = ${JSON.stringify(handDue)}; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await pickDay(await dayAgo(10));
  assert.equal(await evaluate(`[...document.querySelectorAll('.field label')].find((l) => l.textContent.trim() === 'Due date').control.value`), handDue);
  await evaluate(`document.querySelector('.date-reset').click(); document.getElementById('kind-receipt').click(); true`);
});

// ---- Step 3: where back-dated records land ----
test('History, detail, Daily summary, numbering and PDF: a back-dated receipt lands on its sale date', async () => {
  // An "old" receipt saved the way every receipt was before back-dating (createdAt === date), 8 days ago.
  const oldId = await evaluate(`(async () => {
    const t = new Date(); const when = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 8, 10, 15);
    const rec = receipt.buildReceipt({ customer: { name: 'Test Customer Old', phone: '' }, paymentMethod: 'card',
      lines: [{ description: 'Test Product Old', qtyMilli: 1000, unitCents: 700, zeroRated: false }] }, await db.getSettings(), when);
    return (await db.saveNewDocument('receipt', rec)).id;
  })()`);
  const oldBefore = await evaluate(`db.get('receipts', ${oldId})`);
  const countBefore = await evaluate(`db.getAll('receipts').then((a) => a.length)`);
  const lastNumber = await evaluate(`db.getAll('receipts').then((a) => a.map((r) => r.number).sort().pop())`);

  const day = await dayAgo(6);
  await openNew();
  await pickDay(day);
  await setField('Name', 'Test Customer Six');
  await fillAndSave('Test Product Six', '12', 'Save receipt');
  await waitFor(`/^#\\/receipt\\/\\d+/.test(location.hash) && !!document.querySelector('.totals')`, 'receipt screen', 10000);
  const rec =await evaluate(`db.getAll('receipts').then((a) => a.find((r) => r.customer.name === 'Test Customer Six'))`);
  // Numbering: the next number, nothing renumbered.
  assert.equal(await evaluate(`db.getAll('receipts').then((a) => a.length)`), countBefore + 1);
  assert.equal(rec.number, lastNumber.replace(/\d+$/, (n) => String(Number(n) + 1).padStart(n.length, '0')));
  const today = await evaluate(`new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })`);

  // Detail screen: sale date (no made-up time) and the Entered line.
  const detail = await evaluate(`({ head: document.querySelector('.summary-head span').textContent,
    entered: (document.querySelector('.detail-entered') || {}).textContent || '' })`);
  assert.equal(detail.head, await evaluate(`receipt.formatDate(${JSON.stringify(rec.date)})`));
  // The long form is receipt.formatDateTime: a two-digit day ("06 Dec 2026"), unlike the short row form ("6 Dec").
  const enteredDay = await evaluate(`new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })`);
  assert.match(detail.entered, new RegExp('^Entered ' + enteredDay + ' \\d{4}, \\d{1,2}:\\d{2} [ap]m$'));

  // History: in sale-date order, so it sits among that day's sales; the row has "Entered <today>"; the old one has none.
  await evaluate(`location.hash = '#/history'; true`);
  await waitFor(`location.hash === '#/history' && document.querySelectorAll('.list-row').length > 2`, 'History');
  const rows = await evaluate(`[...document.querySelectorAll('.list-row')].map((a) => ({ href: a.getAttribute('href'),
    entered: (a.querySelector('.list-entered') || {}).textContent || '' }))`);
  const expected = await evaluate(`db.getAll('receipts').then((a) => a.filter((r) => r.kind !== 'invoice')
    .sort((x, y) => (new Date(y.date) - new Date(x.date)) || (y.id - x.id)).map((r) => '#/receipt/' + r.id))`);
  assert.deepEqual(rows.map((x) => x.href), expected, 'sorted by sale date');
  assert.equal(rows.find((x) => x.href === '#/receipt/' + rec.id).entered, 'Entered ' + today);
  assert.equal(rows.find((x) => x.href === '#/receipt/' + oldId).entered, '', 'old receipt: no note');
  const i6 = expected.indexOf('#/receipt/' + rec.id);
  const i8 = expected.indexOf('#/receipt/' + oldId);
  assert.ok(i6 < i8, '6 days ago comes before (newer than) 8 days ago');

  // Old receipt's detail: no Entered line, and nothing stored changed.
  await evaluate(`location.hash = '#/receipt/${oldId}'; true`);
  await waitFor(`!!document.querySelector('.totals')`, 'old receipt');
  assert.equal(await evaluate(`!!document.querySelector('.detail-entered')`), false);
  assert.deepEqual(await evaluate(`db.get('receipts', ${oldId})`), oldBefore);

  // Daily summary: on the sale date's summary (row says Back-dated), not today's.
  await evaluate(`location.hash = '#/summary/${day}'; true`);
  await waitFor(`location.hash === '#/summary/${day}' && !!document.querySelector('#view h2')`, 'summary of the sale date');
  await page.sleep(200);
  const onDay = await evaluate(`[...document.querySelectorAll('.list-row')].find((a) => a.getAttribute('href') === '#/receipt/${rec.id}')`
    + `?.querySelector('.list-end .list-sub').textContent || ''`);
  assert.equal(onDay, 'Back-dated · Cash');
  const today0 = await dayAgo(0);
  await evaluate(`location.hash = '#/summary/${today0}'; true`);
  // Today may have no sales in this test ("No receipts on this date", no headings): either way it is rendered.
  await waitFor(`location.hash === '#/summary/${today0}' && document.querySelector('#view input[type=date]')?.value === '${today0}'
    && (!!document.querySelector('#view h2') || /No receipts on this date/.test(document.querySelector('#view').innerText))`, "today's summary");
  await page.sleep(200);
  assert.equal(await evaluate(`!!document.querySelector('a[href="#/receipt/${rec.id}"]')`), false, "not on today's summary");
  // The day's figures, as the summary maths sees them.
  assert.ok(await evaluate(`db.getAll('receipts').then((a) => summary.daily(a, '${day}').receipts.some((r) => r.id === ${rec.id}))`));
  assert.ok(!(await evaluate(`db.getAll('receipts').then((a) => summary.daily(a, '${today0}').receipts.some((r) => r.id === ${rec.id}))`)));
  // GST month: the sale's month.
  assert.ok(await evaluate(`db.getAll('receipts').then((a) => stats.gstSummary(a, '${day.slice(0, 7)}').rows.some((x) => x.number === '${rec.number}' && x.date === '${day}'))`));

  // PDF: the sale date only, no entered date and no back-dated mark.
  const text = await evaluate(`pdf.documentBlob(${JSON.stringify(rec)}).then((b) => b.text())`);
  const saleText = await evaluate(`receipt.formatDate(${JSON.stringify(rec.date)})`);
  const todayLong = await evaluate(`receipt.formatDate(new Date().toISOString())`);
  assert.ok(text.includes('(' + saleText + ')'), 'sale date on the PDF');
  assert.ok(!text.includes(todayLong), 'no entered date on the PDF');
  assert.doesNotMatch(text, /Entered|Back-dated/);
  // The Daily Summary PDF: "-" in the time column, not a made-up 12:00 pm.
  const sumText = await evaluate(`db.getAll('receipts').then((a) => pdf.summaryBlob(summary.daily(a, '${day}'))).then((b) => b.text())`);
  assert.doesNotMatch(sumText, /12:00 pm/);
});
