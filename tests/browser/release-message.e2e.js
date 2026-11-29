// Browser test for the release message (RELEASE_ID + UPDATE_LINES at the top of app.js, shown by js/update.js):
// the first update popup of a release shows the release line, later ones pick from the list; blocked localStorage
// always shows the release line; the "\n" renders as a real line break; the what's-new toast shows once after an
// update, never on a brand-new install. Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

let page, evaluate, waitFor;
const KEY = 'resibobz.lastReleaseShown';
const RELEASE_ID = 'backdate-v1';
const RELEASE_LINE = '📅 Forgot a sale? Now yu can back-date it!\nTap ya';
const INVOICES_LINE = '🦜 Di toucan bring sumting new!\n🧾 Invoices are here! Tap ya';   // the last release's line, now in the rotation

const CAPTURE = `(() => {
  window.__problems = [];
  const keep = (kind) => (...a) => window.__problems.push(kind + ': ' + a.map((x) => (x && x.message) || String(x)).join(' '));
  const err = console.error.bind(console), warn = console.warn.bind(console);
  console.error = (...a) => { keep('error')(...a); err(...a); };
  console.warn = (...a) => { keep('warn')(...a); warn(...a); };
  addEventListener('error', (e) => keep('uncaught')(e.message));
  addEventListener('unhandledrejection', (e) => keep('rejection')(e.reason));
})()`;
const problems = () => evaluate('window.__problems || []');
const stored = () => evaluate(`localStorage.getItem(${JSON.stringify(KEY)})`);
const toastShown = () => evaluate(`!!document.querySelector('.whats-new')`);
/** How many rendered lines the text of `selector` takes (distinct line boxes of its text). */
const lineCount = (selector) => evaluate(`(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  const range = document.createRange();
  range.selectNodeContents(el);
  return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
})()`);
// A normal reload (Page.reload with ignoreCache would bypass the service worker, so no update could show).
const restart = async () => {
  await evaluate('window.__old = true; location.reload(); true');
  await waitFor('!window.__old && typeof db === "object" && !!document.querySelector("#view > div")', 'app to restart', 10000);
  await page.sleep(300);   // whatsNew runs after the first render
};

test.before(async () => {
  page = await harness.open('#/history');
  ({ evaluate, waitFor } = page);
  await page.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CAPTURE });
  await page.setWidth(320);
  await page.reloadAt('#/history');   // with CAPTURE
  await waitFor('!!navigator.serviceWorker.controller', 'service worker in control', 15000);
  await restart();
});

test.after(async () => {
  if (page) await page.close();
});

test('the release constants: RELEASE_ID and seven lines, the first one the back-dating line, then the invoices line', async () => {
  assert.deepEqual(await evaluate('[appRelease.id, appRelease.lines.length, appRelease.lines[0]]'), [RELEASE_ID, 7, RELEASE_LINE]);
  assert.equal(await evaluate('appRelease.lines[1]'), INVOICES_LINE, 'the invoices line moves into the rotation');
  assert.deepEqual(await evaluate('[...appUpdate.LINES]'), await evaluate('[...appRelease.lines]'));
});

test('a brand-new install gets no what\'s-new toast; it only marks the release as seen', async () => {
  assert.equal(await evaluate(`db.count('receipts')`), 0);
  assert.equal(await toastShown(), false);
  assert.equal(await stored(), RELEASE_ID);
  // Its first receipt and a reload still bring no toast.
  await evaluate(`db.getSettings().then((s) => db.saveNewDocument('receipt', receipt.buildReceipt({ customer: {}, paymentMethod: 'cash',
    lines: [{ description: 'Test Product A', qtyMilli: 1000, unitCents: 500, zeroRated: true }] }, s))).then(() => true)`);
  await restart();
  assert.equal(await toastShown(), false);
});

test('after an update (saved receipts, release not seen): the back-dating line once, at the top, on two lines', async () => {
  await evaluate(`localStorage.removeItem(${JSON.stringify(KEY)}); true`);
  await restart();
  await waitFor(`!!document.querySelector('.whats-new')`, 'what\'s new toast');
  const t = await evaluate(`(() => {
    const el = document.querySelector('.whats-new'), r = el.getBoundingClientRect(), header = document.querySelector('.app-header').getBoundingClientRect();
    return { text: el.textContent, ws: getComputedStyle(el).whiteSpace, left: r.left, right: r.right, top: r.top,
      clipped: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight, role: el.getAttribute('role'), nearTop: r.top < header.bottom };
  })()`);
  assert.equal(t.text, RELEASE_LINE, 'set as plain text');
  assert.equal(t.ws, 'pre-line');
  // The \n is a real break: the whole line takes as many lines as its two halves set on their own (the first half of
  // the back-dating line is long enough to wrap once at 320px, so that is 3 lines here, never 2 run together).
  const halves = await evaluate(`(() => {
    const t = document.querySelector('.whats-new'), was = t.textContent;
    const count = (text) => { t.textContent = text; const r = document.createRange(); r.selectNodeContents(t);
      return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; };
    const [a, b] = was.split('\\n');
    const out = { a: count(a), b: count(b) };
    t.textContent = was;
    return out;
  })()`);
  assert.equal(await lineCount('.whats-new'), halves.a + halves.b, 'the \\n is a real line break: ' + JSON.stringify(halves));
  assert.ok(halves.a + halves.b >= 2);
  assert.ok(t.left >= 0 && t.right <= 320.5 && !t.clipped, `fits at 320px: ${JSON.stringify(t)}`);
  assert.ok(t.nearTop, 'at the top of the screen');
  assert.equal(t.role, 'status');
  assert.equal(await stored(), RELEASE_ID);
  await evaluate(`document.querySelector('.whats-new').click(); true`);
  assert.equal(await toastShown(), false, 'a tap closes it');
  await restart();
  assert.equal(await toastShown(), false, 'only once');

  // It also closes by itself after about 6 seconds.
  await evaluate(`localStorage.removeItem(${JSON.stringify(KEY)}); true`);
  await restart();
  await waitFor(`!!document.querySelector('.whats-new')`, 'what\'s new toast again');
  await waitFor(`!document.querySelector('.whats-new')`, 'the toast to close by itself', 8000);
  assert.deepEqual(await problems(), []);
});

const CHIP = `(() => { const c = document.querySelector('.app-header .update-chip'); return !!c && !c.hidden; })()`;
const headline = () => evaluate(`document.querySelector('dialog.update-pop[open] h2').textContent`);
async function openFromChip() {
  await evaluate(`document.querySelector('.update-chip').click(); true`);
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'popup');
}
const later = () => evaluate(`[...document.querySelectorAll('dialog.update-pop[open] button')].find((b) => b.textContent.trim() === 'Later').click(); true`);

test('update popup: the first show of the release uses the back-dating line on two lines; later shows pick from the list', async () => {
  await evaluate(`localStorage.setItem(${JSON.stringify(KEY)}, 'an-older-release'); true`);
  // The what's-new toast reads the same key; it is not under test here, so remove it if it shows.
  page.server.swVersion = 'release-e2e-1';
  await evaluate(`window.__noToast = setInterval(() => { const t = document.querySelector('.whats-new'); if (t) t.remove(); }, 20); true`);
  await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await waitFor(CHIP, 'update chip', 15000);
  if (!(await evaluate(`!!document.querySelector('dialog.update-pop[open]')`))) await openFromChip();
  assert.equal(await headline(), RELEASE_LINE, 'first show: the release line');
  assert.equal(await stored(), RELEASE_ID);
  const pop = await evaluate(`(() => {
    const d = document.querySelector('dialog.update-pop[open]'), t = d.querySelector('h2'), r = d.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, ws: getComputedStyle(t).whiteSpace,
      clipped: t.scrollWidth > t.clientWidth || d.scrollHeight > d.clientHeight || d.scrollWidth > d.clientWidth };
  })()`);
  assert.equal(pop.ws, 'pre-line');
  assert.ok(pop.left >= 0 && pop.right <= 320.5 && pop.top >= 0 && pop.bottom <= 800.5 && !pop.clipped, `popup fits at 320px: ${JSON.stringify(pop)}`);
  // The \n is a hard break: the whole line takes exactly as many lines as its two halves set on their own (without
  // the break, "Tap ya" would run on after the first). From 360px "Tap ya" is one line and the first half at most two;
  // at 320px each half may wrap once.
  for (const width of [320, 360, 390]) {
    await page.setWidth(width);
    const m = await evaluate(`(() => {
      const t = document.querySelector('dialog.update-pop[open] h2'), was = t.textContent;
      const count = (text) => { t.textContent = text; const r = document.createRange(); r.selectNodeContents(t);
        return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; };
      const [a, b] = was.split('\\n');
      const out = { whole: count(was), a: count(a), b: count(b) };
      t.textContent = was;
      out.clipped = t.scrollWidth > t.clientWidth;
      return out;
    })()`);
    assert.equal(m.whole, m.a + m.b, `the line break renders at ${width}px: ${JSON.stringify(m)}`);
    assert.ok(!m.clipped, `nothing cut off at ${width}px`);
    if (width >= 360) assert.ok(m.b === 1 && m.a <= 2, `"Tap ya" on one line, the first half at most two, at ${width}px: ${JSON.stringify(m)}`);  }
  await page.setWidth(320);
  assert.ok(await lineCount('dialog.update-pop[open] h2') >= 2);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('dialog.update-pop[open] button')].map((b) => b.textContent.trim())`), ['Update now', 'Later']);

  const lines = await evaluate('[...appRelease.lines]');
  let last = RELEASE_LINE;
  for (let i = 0; i < 8; i++) {
    await later();
    await openFromChip();
    const line = await headline();
    assert.ok(lines.includes(line), `"${line}" is from the list`);
    assert.notEqual(line, last, 'never the same line twice in a row');
    last = line;
  }
  await later();
});

test('blocked localStorage: the popup always shows the back-dating line, and nothing breaks', async () => {
  await evaluate(`window.__getItem = Storage.prototype.getItem; Storage.prototype.getItem = function () { throw new Error('blocked'); }; true`);
  try {
    for (let i = 0; i < 3; i++) {
      await openFromChip();
      assert.equal(await headline(), RELEASE_LINE);
      await later();
    }
  } finally {
    await evaluate(`Storage.prototype.getItem = window.__getItem; clearInterval(window.__noToast); true`);
  }
  assert.deepEqual(await problems(), []);
});
