// Browser test for the update popup and header chip (js/update.js + sw.js).
//
// Run with: node --test "tests/browser/*.e2e.js"
//
// Uses the real service worker in headless Chrome. An "update" is simulated by having the
// test server change CACHE_VERSION in sw.js and asking the registration to check for it.
// A reload is detected with a marker on `window`, which a reload wipes.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

let page, evaluate, version = 0;

const mark = () => evaluate('window.__mark = true; true');
const reloaded = () => evaluate('document.readyState === "complete" && !window.__mark');
const CHIP = `(() => { const c = document.querySelector('.app-header .update-chip'); return !!c && !c.hidden; })()`;
const POPUP = `!!document.querySelector('dialog.update-pop[open]')`;
const chipShown = () => evaluate(CHIP);
const popupOpen = () => evaluate(POPUP);
const waitChip = (what) => page.waitFor(CHIP, what, 15000);
const waitPopup = (what) => page.waitFor(POPUP, what, 15000);
const tapChip = () => evaluate(`document.querySelector('.update-chip').click(), true`);
/** Tap a button by its text in the open dialog matching `selector`. */
const tapIn = (selector, text) => evaluate(`(() => {
  const b = [...document.querySelectorAll(${JSON.stringify(selector + ' button')})].find((x) => x.textContent.trim() === ${JSON.stringify(text)});
  if (!b) return false;
  b.click();
  return true;
})()`);
const popupButton = (text) => tapIn('dialog.update-pop[open]', text);
const dialogButton = (text) => tapIn('dialog.dialog[open]', text);   // ui.confirm
const waitConfirm = () => page.waitFor(`!!document.querySelector('dialog.dialog[open]')`, 'confirm dialog');
const toastIs = (text, what) => page.waitFor(`(document.getElementById('toast') || {}).textContent === ${JSON.stringify(text)}`, what, 15000);

/** "Update now" in the popup, opening it from the header chip first if it is closed. */
async function tapUpdateNow() {
  if (!(await popupOpen())) {
    await tapChip();
    await waitPopup('popup opened from the chip');
  }
  assert.ok(await popupButton('Update now'), 'Update now button');
}

/** Deploy a new sw.js and wait until it is installed and the chip shows. */
async function deployUpdate() {
  page.server.swVersion = 'resibobz-e2e-' + (++version);
  await mark();
  await evaluate(`navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => true)`);
  await waitChip('update chip');
}

/** Set a New Receipt field by its label, as typing would. */
const setField = (label, value) => evaluate(`(() => {
  const i = [...document.querySelectorAll('.field label')].find((l) => l.textContent.trim() === ${JSON.stringify(label)}).control;
  i.value = ${JSON.stringify(value)};
  i.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
const fieldValue = (label) => evaluate(`[...document.querySelectorAll('.field label')].find((l) => l.textContent.trim() === ${JSON.stringify(label)}).control.value`);

const hashIs = (h) => page.waitFor(`location.hash === ${JSON.stringify(h)} && document.readyState === 'complete'`, 'route ' + h);
const waitReload = (what) => page.waitFor('document.readyState === "complete" && !window.__mark', what, 15000);

test.before(async () => {
  page = await harness.open('#/new');
  ({ evaluate } = page);
});

test.after(async () => {
  if (page) await page.close();
});

test('first install takes control without a popup, a chip or a reload', async () => {
  await mark();
  await page.waitFor('!!navigator.serviceWorker.controller', 'service worker to take control', 15000);
  await page.sleep(300);
  assert.equal(await reloaded(), false);
  assert.equal(await chipShown(), false);
  assert.equal(await popupOpen(), false);
});

test('an update pops up: the toucan, a Kriol headline, Update now / Later; nothing reloads by itself', async () => {
  await deployUpdate();   // on New with nothing typed: a calm moment
  await waitPopup('update popup');
  await page.waitFor(`(() => { const i = document.querySelector('dialog.update-pop img'); return i.complete && i.naturalWidth > 0; })()`, 'the toucan picture');
  await page.sleep(500);
  assert.equal(await reloaded(), false, 'no reload until tapped');
  assert.equal(await evaluate(`navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)`), true, 'the new worker is waiting');
  const pop = await evaluate(`(() => {
    const d = document.querySelector('dialog.update-pop[open]');
    return { title: d.querySelector('h2').textContent, text: d.querySelector('p').textContent,
      labelled: document.getElementById(d.getAttribute('aria-labelledby')) === d.querySelector('h2'),
      buttons: [...d.querySelectorAll('button')].map((b) => b.textContent.trim()),
      focused: document.activeElement && document.activeElement.textContent.trim() };
  })()`);
  assert.deepEqual(await evaluate('[...appUpdate.LINES]'), [
    '📒 Sen yu customa dehn statement, easy!\nTap ya',
    '🔎 Find any invoice quick, print di list!\nTap ya',
    '🦜 Di toucan bring sumting new! Tap ya',
    '🔥 Fresh like hot Johnny cake! Tap fi reload',
    '✨ Toucan Bill get ih glow-up! Tap ya',
    '🛠️ Wi fix up lee bit. Tap fi reload',
    '😌 No worry, yu receipts safe. Tap fi update',
  ]);
  assert.ok(await evaluate(`appUpdate.LINES.includes(${JSON.stringify(pop.title)})`), `headline "${pop.title}" is one of the lines`);
  assert.match(pop.text, /A new version of Toucan Bill is ready\..*your receipts stay safe on this phone\./);
  assert.ok(pop.labelled, 'the dialog is labelled by its title');
  assert.deepEqual(pop.buttons, ['Update now', 'Later']);
  assert.equal(pop.focused, 'Update now');
  assert.equal(await chipShown(), true, 'the header chip shows too');
  assert.equal(await evaluate(`document.querySelector('.update-chip').getAttribute('aria-label')`), 'Update ready');
});

test('"Later", a tap outside or Back close it and keep the chip; the chip opens it again; it pops up once per load', async () => {
  const title = () => evaluate(`document.querySelector('dialog.update-pop h2').textContent`);
  let line = await title();
  assert.ok(await popupButton('Later'));
  assert.equal(await popupOpen(), false);
  assert.equal(await chipShown(), true, 'the chip stays');
  await evaluate(`location.hash = '#/history'; true`);
  await hashIs('#/history');
  await page.sleep(300);
  assert.equal(await popupOpen(), false, 'navigating does not open it again in this page load');

  await tapChip();
  await waitPopup('popup from the chip');
  assert.notEqual(await title(), line, 'a different line each time it opens');
  line = await title();
  // A tap on the dimmed page: the click's target is the dialog itself (its inner box fills the card).
  await evaluate(`document.querySelector('dialog.update-pop').dispatchEvent(new MouseEvent('click', { bubbles: true })), true`);
  assert.equal(await popupOpen(), false, 'a tap outside closes it');
  // A tap inside the card (its text) does not.
  await tapChip();
  await waitPopup('popup from the chip again');
  assert.notEqual(await title(), line, 'never the same line twice in a row');
  await evaluate(`document.querySelector('dialog.update-pop p').click(), true`);
  assert.equal(await popupOpen(), true, 'a tap on the text keeps it open');
  // Esc or Android Back fire "cancel".
  await evaluate(`document.querySelector('dialog.update-pop').dispatchEvent(new Event('cancel', { cancelable: true })), true`);
  assert.equal(await popupOpen(), false, 'Back closes it');
  assert.equal(await chipShown(), true);
  assert.equal(await reloaded(), false);
});

test('a waiting update is still offered after the page is reopened', async () => {
  // A normal navigation, like reopening the app (a hard reload would bypass the service worker).
  await page.goto(page.base + '?reopen#/history');
  await waitPopup('popup after reopen');
  assert.equal(await chipShown(), true);
});

/** The app comes back to the foreground (iOS resumes an installed app without reloading it). */
const backToForeground = () => evaluate(`document.dispatchEvent(new Event('visibilitychange')), true`);

test('"Later", then back to the foreground: it pops up again, never over typing, else at the next calm screen', async () => {
  await mark();
  assert.ok(await popupButton('Later'));
  assert.equal(await popupOpen(), false, 'Later hides it');
  await backToForeground();
  await waitPopup('popup again after coming back');
  assert.equal(await chipShown(), true);
  assert.ok(await popupButton('Later'));

  // Coming back with a receipt being typed: only the chip; it pops up at the next calm screen instead.
  await evaluate(`location.hash = '#/new'; true`);
  await page.waitFor(`!!document.querySelector('.field label')`, 'New Receipt');
  await setField('Name', 'Walk-in Cal');
  await backToForeground();
  await page.sleep(500);
  assert.equal(await popupOpen(), false, 'not over a receipt being typed');
  assert.equal(await chipShown(), true, 'the chip stays');
  await setField('Name', '');
  await evaluate(`location.hash = '#/history'; true`);
  await waitPopup('popup at the next calm screen');
  assert.ok(await popupButton('Later'));
  await hashIs('#/history');
  assert.equal(await reloaded(), false, 'Later never applies the update: still the same page');
  assert.equal(await evaluate(`navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)`), true, 'still waiting');
});

test('Update now with nothing unsaved activates the update, reloads on the same route and says it worked', async () => {
  await hashIs('#/history');
  await mark();
  await tapUpdateNow();
  await waitReload('reload after Update now');
  await hashIs('#/history');
  await toastIs('All set! Toucan Bill is up to date.', 'update done toast');
  assert.equal(await chipShown(), false);
  assert.equal(await popupOpen(), false);
  assert.deepEqual(await evaluate('caches.keys()'), ['resibobz-e2e-' + version], 'only the newest cache is kept');
  assert.equal(await evaluate(`sessionStorage.getItem('resibobz.justUpdated')`), null, 'used once');

  // An ordinary reopen afterwards says nothing.
  await page.goto(page.base + '?plain#/history');
  await page.sleep(800);
  assert.notEqual(await evaluate(`(document.getElementById('toast') || {}).textContent || ''`), 'All set! Toucan Bill is up to date.');
});

test('with a receipt in progress there is no popup, only the chip; Update now asks first; "Not now" keeps the draft', async () => {
  await evaluate(`location.hash = '#/new'; true`);
  await page.waitFor(`!!document.querySelector('.field label')`, 'New Receipt');
  await setField('Name', 'Walk-in Ana');
  await deployUpdate();
  await page.sleep(500);
  assert.equal(await popupOpen(), false, 'no popup over a receipt being typed');
  assert.equal(await reloaded(), false, 'no reload while the draft has text');

  await tapUpdateNow();
  await waitConfirm();
  assert.ok(await dialogButton('Not now'));
  await page.sleep(500);
  assert.equal(await reloaded(), false, '"Not now" does not reload');
  assert.equal(await chipShown(), true, 'the chip stays');
  assert.equal(await fieldValue('Name'), 'Walk-in Ana', 'the draft is kept');

  await tapUpdateNow();
  await waitConfirm();
  assert.ok(await dialogButton('Reload'));
  await waitReload('reload after confirming');
  assert.deepEqual(await evaluate('caches.keys()'), ['resibobz-e2e-' + version]);
});

test('a popup that waited opens at the next calm navigation, never over a receipt that was just saved', async () => {
  await page.waitFor(`!!document.querySelector('.field label')`, 'New Receipt');
  await setField('Name', 'Walk-in Ben');
  await deployUpdate();
  assert.equal(await popupOpen(), false, 'waits while the draft has text');
  const id = await evaluate(`db.getSettings().then((s) => db.saveNewDocument('receipt', receipt.buildReceipt({
    customer: { name: 'Ben', phone: '' }, paymentMethod: 'cash',
    lines: [{ description: 'Pizza', qtyMilli: 1000, unitCents: 500, zeroRated: false }] }, s, new Date()))).then((r) => r.id)`);
  await setField('Name', '');   // nothing unsaved any more
  await evaluate(`location.hash = '#/receipt/${id}/saved'; true`);
  await page.waitFor(`location.hash === '#/receipt/${id}' && !!document.querySelector('#view .notice-ok')`, 'the saved receipt');
  await page.sleep(300);
  assert.equal(await popupOpen(), false, 'not over a receipt that was just saved (about to be shared)');
  await evaluate(`location.hash = '#/history'; true`);
  await waitPopup('popup at the next calm navigation');
  assert.ok(await popupButton('Later'));
});

test('on a form (Settings) there is no popup, only the chip; Update now asks first', async () => {
  await page.goto(page.base + '?form#/settings');   // the update from the last test is still waiting
  await page.waitFor(`document.title.startsWith('Settings') && !!document.querySelector('.field label')`, 'Settings');
  await waitChip('chip on Settings');
  await page.sleep(500);
  assert.equal(await popupOpen(), false, 'no popup over a form');
  await mark();
  await tapUpdateNow();
  await waitConfirm();
  assert.ok(await dialogButton('Reload'));
  await waitReload('reload on Settings after confirming');
  await hashIs('#/settings');
});

const settingsVersion = () => evaluate(`(document.querySelector('.app-version') || {}).textContent || ''`);
const checkButton = () => evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Check for updates');
  if (!b) return false;
  b.click();
  return true;
})()`);

test('Settings shows the running version; "Check for updates" says up to date when nothing is new', async () => {
  await hashIs('#/settings');
  await page.waitFor(`(document.querySelector('.app-version') || {}).textContent === ${JSON.stringify('resibobz-e2e-' + version)}`,
    'app version in Settings', 15000);
  assert.ok(await checkButton(), 'Check for updates button');
  await toastIs("You're up to date", 'up-to-date toast');
  assert.equal(await chipShown(), false);
  assert.equal(await popupOpen(), false);
});

test('"Check for updates" finds a new deploy and opens the popup at once; the version changes after reloading', async () => {
  page.server.swVersion = 'resibobz-e2e-' + (++version);
  await mark();
  assert.ok(await checkButton());
  await waitPopup('popup after check (even on Settings: the user asked)');
  assert.equal(await settingsVersion(), 'resibobz-e2e-' + (version - 1), 'still the old version until reloaded');
  assert.ok(await popupButton('Update now'));
  await waitConfirm();   // Settings is a form
  assert.ok(await dialogButton('Reload'));
  await waitReload('reload after check');
  await hashIs('#/settings');
  await page.waitFor(`(document.querySelector('.app-version') || {}).textContent === ${JSON.stringify('resibobz-e2e-' + version)}`,
    'new version in Settings', 15000);
});

test('coming back to the foreground checks for a new deploy (iOS resumes without reloading)', async () => {
  await evaluate(`location.hash = '#/history'; true`);
  await hashIs('#/history');
  page.server.swVersion = 'resibobz-e2e-' + (++version);
  await evaluate('appUpdate.lastCheckAt = 0, true');   // the last automatic check was over an hour ago
  await backToForeground();
  await waitPopup('popup after resume');
  assert.equal(await chipShown(), true);
});

test('automatic checks (open, foreground, while open) run at most once an hour', async () => {
  await evaluate(`(() => {
    window.__checks = 0;
    const real = ServiceWorkerRegistration.prototype.update;
    window.__realUpdate = real;
    ServiceWorkerRegistration.prototype.update = function () { window.__checks++; return real.call(this); };
    return true;
  })()`);
  try {
    await evaluate('appUpdate.lastCheckAt = Date.now() - 10 * 60 * 1000, true');   // checked 10 minutes ago
    await backToForeground();
    await backToForeground();
    assert.equal(await evaluate('window.__checks'), 0, 'no check within the hour');
    await evaluate('appUpdate.lastCheckAt = Date.now() - 61 * 60 * 1000, true');
    await backToForeground();
    await backToForeground();
    assert.equal(await evaluate('window.__checks'), 1, 'one check after an hour, then none again');
  } finally {
    await evaluate('ServiceWorkerRegistration.prototype.update = window.__realUpdate, true');
  }
});

test('with "reduce motion" on, the popup and chip do not animate', async () => {
  const anims = () => evaluate(`(() => {
    const d = document.querySelector('dialog.update-pop');
    return [d, d.querySelector('.update-pop-bird'), document.querySelector('.update-chip-pill')]
      .map((el) => getComputedStyle(el).animationName);
  })()`);
  assert.ok((await anims()).some((a) => a !== 'none'), 'animated normally');
  await page.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  try {
    assert.deepEqual(await anims(), ['none', 'none', 'none']);
  } finally {
    await page.cdp.send('Emulation.setEmulatedMedia', { features: [] });
  }
});

test('?update-preview shows the popup and chip with no update; Update now only says it was a preview', async () => {
  await mark();
  await tapUpdateNow();   // first take the real update that is waiting
  await waitReload('reload');
  await page.goto(page.base + '?update-preview#/history');
  await waitPopup('preview popup');
  assert.equal(await chipShown(), true);
  assert.equal(await evaluate(`navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)`), false, 'no real update');
  await mark();
  assert.ok(await popupButton('Update now'));
  await toastIs('That was a preview. There is no update right now.', 'preview toast');
  await page.sleep(300);
  assert.equal(await reloaded(), false, 'a preview never reloads');
  assert.equal(await popupOpen(), false);
  // Opened on purpose then closed: it doesn't open by itself again at the next screen.
  await evaluate(`location.hash = '#/products'; true`);
  await hashIs('#/products');
  await page.sleep(300);
  assert.equal(await popupOpen(), false, 'closed means closed for this page load');
  assert.equal(await chipShown(), true, 'the chip stays');
});

test('a browser without <dialog> (iOS before 15.4) gets no popup, and the chip updates straight away', async () => {
  await page.goto(page.base + '?nodialog#/history');
  await evaluate(`delete HTMLDialogElement.prototype.showModal; appUpdate.preview(); true`);
  await waitChip('chip without dialog support');
  assert.equal(await popupOpen(), false, 'no popup, and no error');
  await tapChip();   // goes straight to "Update now" (here a preview, so it only says so)
  await toastIs('That was a preview. There is no update right now.', 'the chip did Update now');
});
