// Browser test for the release message (the release-json block at the top of app.js, shown by js/update.js): the
// update popup is drawn by the version the phone runs, but its first headline is the WAITING version's lines[0], read
// from that version's downloaded app.js; later shows pick from its list; an unreadable release falls back to this
// version's own lines; blocked localStorage always shows the release line; the "\n" renders as a real line break.
// There is no second "what's new" toast after an update. Fails on any console error.
//
// Run with: node --test --test-concurrency=1 "tests/browser/*.e2e.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const harness = require('./harness.js');

let page, evaluate, waitFor;
const KEY = 'resibobz.lastReleaseShown';
const RELEASE_ID = 'statements-v2';
const RELEASE_LINE = '📒 Sen yu customa dehn statement, easy!\nTap ya';
const PREVIOUS_LINE = '🔎 Find any invoice quick, print di list!\nTap ya';   // the last release's line (list filters), now in the rotation
// What a later deploy will carry: a different release block in its app.js.
const NEXT_ID = 'next-release-e2e';
const NEXT_LINE = '🎉 Di next version line fi di test!\nTap ya';
const APP_SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'app.js'), 'utf8');
const BLOCK = /(\/\*\s*release-json\s*\*\/)([\s\S]*?)(\/\*\s*end-release-json\s*\*\/)/;
const withRelease = (src, rel) => src.replace(BLOCK, (m, a, body, b) => a + ' ' + JSON.stringify(rel, null, 2) + ' ' + b);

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
  await page.sleep(300);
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

test('the release block: valid JSON in app.js, seven lines, the statements line first, then the list-filters line', async () => {
  const rel = JSON.parse(BLOCK.exec(APP_SRC)[2]);
  assert.deepEqual([rel.id, rel.lines.length, rel.lines[0], rel.lines[1]], [RELEASE_ID, 7, RELEASE_LINE, PREVIOUS_LINE]);
  assert.deepEqual(await evaluate('[appRelease.id, [...appRelease.lines]]'), [rel.id, rel.lines]);
  assert.deepEqual(await evaluate('[...appUpdate.LINES]'), rel.lines, 'no update waiting: the popup uses this version\'s lines');
  // parseRelease reads exactly that block, and refuses a broken one.
  assert.deepEqual(await evaluate(`appUpdate.parseRelease(${JSON.stringify(APP_SRC)})`), rel);
  assert.equal(await evaluate(`appUpdate.parseRelease(${JSON.stringify(APP_SRC.replace('"id": "', 'id: "'))})`), null);
  assert.equal(await evaluate(`appUpdate.parseRelease('no block here')`), null);
  assert.equal(await evaluate(`appUpdate.parseRelease(${JSON.stringify(withRelease(APP_SRC, { id: 'x', lines: [] }))})`), null);
});

test('no "what\'s new" toast after starting, and starting never marks a release as seen', async () => {
  await evaluate(`db.getSettings().then((s) => db.saveNewDocument('receipt', receipt.buildReceipt({ customer: {}, paymentMethod: 'cash',
    lines: [{ description: 'Test Product A', qtyMilli: 1000, unitCents: 500, zeroRated: true }] }, s))).then(() => true)`);
  await evaluate(`localStorage.removeItem(${JSON.stringify(KEY)}); true`);
  await restart();
  await page.sleep(500);
  assert.equal(await evaluate(`!!document.querySelector('.whats-new')`), false);
  assert.equal(await stored(), null);
  assert.equal(await evaluate(`typeof appUpdate.whatsNew`), 'undefined');
});

const CHIP = `(() => { const c = document.querySelector('.app-header .update-chip'); return !!c && !c.hidden; })()`;
const headline = () => evaluate(`document.querySelector('dialog.update-pop[open] h2').textContent`);
async function openFromChip() {
  await evaluate(`document.querySelector('.update-chip').click(); true`);
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'popup');
}
const later = () => evaluate(`[...document.querySelectorAll('dialog.update-pop[open] button')].find((b) => b.textContent.trim() === 'Later').click(); true`);

test('update popup: the first show carries the NEW version\'s line, on two lines; later shows pick from its list', async () => {
  await evaluate(`localStorage.setItem(${JSON.stringify(KEY)}, 'an-older-release'); true`);
  const nextLines = [NEXT_LINE, ...JSON.parse(BLOCK.exec(APP_SRC)[2]).lines.slice(1)];
  page.server.rewrite = { '/js/app.js': (src) => withRelease(src, { id: NEXT_ID, lines: nextLines }) };
  page.server.swVersion = 'release-e2e-1';
  await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await waitFor(CHIP, 'update chip', 15000);
  await waitFor(`!!document.querySelector('dialog.update-pop[open]')`, 'the popup opens by itself (calm moment)', 8000);
  assert.equal(await headline(), NEXT_LINE, 'first show: the waiting version\'s release line, not this version\'s');
  assert.equal(await stored(), NEXT_ID);
  assert.equal(await evaluate('appRelease.id'), RELEASE_ID, 'the page still runs this version');
  assert.deepEqual(await evaluate('[...appUpdate.LINES]'), nextLines);
  const pop = await evaluate(`(() => {
    const d = document.querySelector('dialog.update-pop[open]'), t = d.querySelector('h2'), r = d.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, ws: getComputedStyle(t).whiteSpace,
      clipped: t.scrollWidth > t.clientWidth || d.scrollHeight > d.clientHeight || d.scrollWidth > d.clientWidth };
  })()`);
  assert.equal(pop.ws, 'pre-line');
  assert.ok(pop.left >= 0 && pop.right <= 320.5 && pop.top >= 0 && pop.bottom <= 800.5 && !pop.clipped, `popup fits at 320px: ${JSON.stringify(pop)}`);
  // The \n is a hard break: the whole line takes exactly as many lines as its two halves set on their own.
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
  }
  await page.setWidth(320);
  assert.ok(await lineCount('dialog.update-pop[open] h2') >= 2);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('dialog.update-pop[open] button')].map((b) => b.textContent.trim())`), ['Update now', 'Later']);

  let last = NEXT_LINE;
  for (let i = 0; i < 8; i++) {
    await later();
    await openFromChip();
    const line = await headline();
    assert.ok(nextLines.includes(line), `"${line}" is from the new version's list`);
    assert.notEqual(line, last, 'never the same line twice in a row');
    last = line;
  }
  await later();
  assert.deepEqual(await problems(), []);
});

test('the real app.js release block is what the popup shows for this release', async () => {
  // Another deploy with this repo's own app.js: its line 0 is the statements line.
  await evaluate(`localStorage.setItem(${JSON.stringify(KEY)}, 'an-older-release'); true`);
  page.server.rewrite = null;
  page.server.swVersion = 'release-e2e-2';
  await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await waitFor(`appUpdate.RELEASE.id === ${JSON.stringify(RELEASE_ID)}`, 'the new waiting version read', 15000);
  await openFromChip();
  assert.equal(await headline(), RELEASE_LINE);
  assert.equal(await stored(), RELEASE_ID);
  await later();
});

test('a waiting version whose message can\'t be read: the popup falls back to this version\'s own lines', async () => {
  await evaluate(`localStorage.setItem(${JSON.stringify(KEY)}, 'an-older-release'); true`);
  page.server.rewrite = { '/js/app.js': (src) => src.replace(BLOCK, '/* no release here */ { "id": "x", "lines": ["x"] }') };
  page.server.swVersion = 'release-e2e-3';
  await evaluate(`window.__seen = appUpdate.RELEASE; navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await waitFor(`appUpdate.RELEASE === appRelease`, 'fell back to this version\'s release', 15000);
  await openFromChip();
  assert.equal(await headline(), RELEASE_LINE, 'this version\'s release line');
  await later();
  page.server.rewrite = null;
  assert.deepEqual(await problems(), []);
});

test('blocked localStorage: the popup always shows the release line, and nothing breaks', async () => {
  await evaluate(`window.__getItem = Storage.prototype.getItem; Storage.prototype.getItem = function () { throw new Error('blocked'); }; true`);
  try {
    for (let i = 0; i < 3; i++) {
      await openFromChip();
      assert.equal(await headline(), RELEASE_LINE);
      await later();
    }
  } finally {
    await evaluate(`Storage.prototype.getItem = window.__getItem; true`);
  }
  assert.deepEqual(await problems(), []);
});
