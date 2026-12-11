/*
 * update.js: service worker registration and the update popup.
 * Exposes global `appUpdate`. Called from app.js. Service workers need HTTPS or localhost.
 *
 * sw.js is cache-first. After a deploy, the new worker installs in the background and then
 * WAITS (it doesn't take over by itself). This page then shows:
 *  - a popup: the toucan hopping in, a Belize Kriol headline, Update now / Later. The headlines and RELEASE_ID live at the
 *    top of app.js (window.appRelease): the first popup of a release shows its release line (lines[0]), then a random
 *    line, never the same twice in a row (lastReleaseShown in localStorage; blocked storage = always the release line).
 *    It opens by itself once per page
 *    load, and only at a calm moment: never over unsaved typing (the New draft, Settings, a product/customer edit
 *    form, the quote or invoice editor), another dialog, or a just-saved receipt (#/…/saved, about to be shared).
 *    Otherwise it opens at the next navigation that is calm. Settings > "Check for updates" opens it straight away.
 *  - a white "Update" chip in the header, which stays until the update is done. "Later" (or a tap outside, or Back)
 *    closes the popup and keeps the chip; tapping the chip opens the popup again.
 * "Update now" tells the waiting worker to activate (SKIP_WAITING) and reloads once it controls the page. If something
 * unsaved is on screen it asks first. After the reload a toast says the update is done. A waiting worker also
 * activates on its own once every tab of the app is closed, but then it HOLDS (sw.js): it keeps serving this version
 * until "Update now", which then posts RELEASE_HOLD instead (`held`). Every start asks the worker (GET_STATE) and
 * shows the chip and popup again while held.
 *
 * Other open tabs: when one tab accepts the update, the rest see `controllerchange` and reload
 * only when it's safe: straight away if nothing unsaved is on screen, otherwise at the next
 * navigation once the New Receipt draft is empty (onNavigate, called by the router).
 * The very first install (no previous controller) shows nothing and doesn't reload.
 *
 * Checks: on load, when the app comes back to the foreground (iOS resumes installed apps without reloading) or
 * while it stays open, at most once an hour (CHECK_EVERY_MS), and from Settings > "Check for updates" (any time).
 *
 * Back to the foreground: an update still waiting (or held) after "Later" pops up again by itself, at a calm moment,
 * like a fresh open of the app. "Later" means later for this visit, not for good.
 *
 * The update's own message: the popup is drawn by the version the phone is running, but its headline comes from the
 * version waiting to install. readRelease() asks the waiting worker for its CACHE_VERSION, reads that version's
 * js/app.js from its (already downloaded) cache and takes the release block between the release-json markers. So the
 * first popup of an update shows that update's lines[0]. If it can't be read (an older worker, a damaged file, slow
 * storage), the popup uses this version's own lines. There is no second "what's new" toast after the update.
 *
 * Preview: opening the app with ?update-preview (or calling appUpdate.preview()) shows the popup and the chip with
 * no update, to look at them on a phone; "Update now" then only says it was a preview.
 */
(function () {
  'use strict';

  const { h } = ui;
  const CHECK_EVERY_MS = 60 * 60 * 1000;   // automatic checks at most once an hour
  let lastCheckAt = 0;                      // Date.now() of the last automatic check
  // sessionStorage: when "Update now" was tapped, so the reloaded (new) page can say the update is done.
  const UPDATED_KEY = 'resibobz.justUpdated';
  const UPDATED_WITHIN_MS = 2 * 60 * 1000;
  const BIRD = 'icons/favicon.svg';   // the toucan app icon (precached)
  // The popup's headlines (Belize Kriol; the English line under them says the same plainly) and the release they
  // belong to: edited each release at the top of app.js (window.appRelease = { id, lines }).
  // localStorage: the RELEASE_ID whose line this phone has seen (in the popup or the what's-new toast).
  const RELEASE_KEY = 'resibobz.lastReleaseShown';
  const READ_RELEASE_MS = 3000;   // how long the popup waits for the waiting version's message before using its own
  let incoming = null;             // { id, lines } of the version waiting to install, once read
  let reading = false;             // reading it now: the popup doesn't open by itself until done
  const release = () => incoming || window.appRelease;

  let updateReady = false;   // a new worker controls this page, which still runs the old code
  let accepted = false;      // the user tapped "Update now" in this tab
  let reloading = false;
  let waiting = null;        // the worker to activate (null in a preview)
  let held = false;          // `waiting` is the ACTIVE worker holding this version after "Later" (sw.js); Update now releases it
  let isPreview = false;
  let offered = false;       // the popup has opened by itself in this page load
  let pop = null;            // the popup <dialog>
  let titleEl = null;        // its headline (an UPDATE_LINES line)
  let lastLine = -1;
  let updateBtn = null;
  let chip = null;           // the header button

  /** Routes that are forms: a reload there could lose typing. */
  function onForm() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    return parts[0] === 'settings' || ((parts[0] === 'products' || parts[0] === 'customers') && parts.length > 1)
      || (parts[0] === 'quote' && (parts[1] === 'new' || parts[2] === 'edit'))
      || (parts[0] === 'invoice' && parts[2] === 'edit');
  }

  function hasDraft() {
    const v = window.Views && window.Views.new;
    return !!(v && v.hasDraft && v.hasDraft());
  }

  /** A moment the popup may open by itself: nothing unsaved, and not a receipt that was just saved. */
  function calm() {
    return !onForm() && !hasDraft() && !/\/saved$/.test(location.hash);
  }

  function reload() {
    if (reloading) return;
    reloading = true;
    location.reload();
  }

  /** The RELEASE_ID this phone has seen, '' if none, or null when localStorage can't be read. */
  function seenRelease() {
    try { return localStorage.getItem(RELEASE_KEY) || ''; } catch (e) { return null; }
  }
  function markSeen() {
    try { localStorage.setItem(RELEASE_KEY, release().id); } catch (e) { /* blocked: nothing to remember */ }
  }

  /**
   * The headline: the release line (lines[0]) the first time this release shows it, or always when localStorage is
   * blocked; otherwise a random line, never the one shown last.
   */
  function pickLine() {
    const { id, lines } = release();
    if (seenRelease() !== id) {
      if (!isPreview) markSeen();   // a preview (?update-preview) never uses up the release line
      lastLine = 0;
      return lines[0];
    }
    let i = Math.floor(Math.random() * lines.length);
    if (i === lastLine) i = (i + 1) % lines.length;
    lastLine = i;
    return lines[i];
  }

  /** The release block of an app.js source ({ id, lines }), or null if it isn't there or isn't valid. */
  function parseRelease(src) {
    const m = /\/\*\s*release-json\s*\*\/([\s\S]*?)\/\*\s*end-release-json\s*\*\//.exec(String(src || ''));
    if (!m) return null;
    try {
      const r = JSON.parse(m[1]);
      const ok = r && typeof r.id === 'string' && r.id && Array.isArray(r.lines) && r.lines.length
        && r.lines.every((l) => typeof l === 'string' && l.trim() && l.length <= 200);
      return ok ? { id: r.id, lines: r.lines.slice() } : null;
    } catch (e) { return null; }
  }

  /** Send `msg` to service worker `sw` and resolve with its answer, or null after `ms` without one. Never rejects. */
  function ask(sw, msg, ms = 2000) {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => resolve(e.data);
      setTimeout(() => resolve(null), ms);
      try { sw.postMessage(msg, [ch.port2]); } catch (e) { resolve(null); }
    });
  }

  /** CACHE_VERSION of service worker `sw` (any state), or '' after 2 seconds without an answer. */
  const askVersion = (sw) => ask(sw, { type: 'GET_VERSION' }).then((v) => String(v || ''));

  /** The controlling worker's state: { version, held } (held: the cache of the version still served, or null). */
  async function controllerState() {
    const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!sw) return null;
    const s = await ask(sw, { type: 'GET_STATE' }, 1500);
    if (s && typeof s === 'object') {
      return { version: String(s.version || ''), held: s.held || null, log: Array.isArray(s.log) ? s.log : [] };
    }
    return { version: await askVersion(sw), held: null, log: [] };   // a worker from before v60
  }

  /**
   * The release ({ id, lines }) of the version that `worker` (waiting to install) will run: its js/app.js, read from
   * its own cache. null when it can't be read; never throws.
   */
  async function readRelease(worker) {
    try {
      const name = await askVersion(worker);
      if (!name || !window.caches) return null;
      const cache = await caches.open(name);
      const res = await cache.match(new URL('js/app.js', location.href).href, { ignoreSearch: true });
      return res ? parseRelease(await res.text()) : null;
    } catch (e) { return null; }
  }

  function buildPopup() {
    updateBtn = h('button', { type: 'button', class: 'btn btn-block', onclick: accept }, 'Update now');
    titleEl = h('h2', { id: 'update-pop-title' });
    pop = h('dialog', { class: 'update-pop', 'aria-labelledby': 'update-pop-title', 'aria-describedby': 'update-pop-text' },
      // One inner box fills the dialog, so a tap whose target is the dialog itself is a tap outside it.
      h('div', { class: 'update-pop-inner' },
        h('div', { class: 'update-pop-band', 'aria-hidden': 'true' }),
        h('img', { class: 'update-pop-bird', src: BIRD, alt: '', width: 88, height: 88 }),
        h('div', { class: 'update-pop-body' },
          titleEl,
          h('p', { id: 'update-pop-text' },
            'A new version of Toucan Bill is ready. Updating takes just a second, and your receipts stay safe on this phone.'),
          h('div', { class: 'update-pop-actions' },
            updateBtn,
            h('button', { type: 'button', class: 'btn btn-secondary btn-block', onclick: closePopup }, 'Later')))));
    pop.addEventListener('cancel', (e) => { e.preventDefault(); closePopup(); });   // Esc, Android Back
    pop.addEventListener('click', (e) => { if (e.target === pop) closePopup(); });  // a tap on the dimmed page
    document.body.append(pop);
  }

  /**
   * Open the popup. Returns false when another dialog is open (it never stacks on top of one), or when the browser
   * has no <dialog> (iOS before 15.4), where the chip updates straight away instead.
   */
  function openPopup() {
    if (!pop) buildPopup();
    if (pop.open) return true;
    if (document.querySelector('dialog[open]') || typeof pop.showModal !== 'function') return false;
    updateBtn.disabled = false;
    updateBtn.textContent = 'Update now';
    titleEl.textContent = pickLine();
    pop.showModal();
    offered = true;   // however it opened, "Later" means later: it won't open by itself again in this page load
    return true;
  }

  function closePopup() {
    if (pop && pop.open) pop.close();
  }

  function showChip() {
    if (!chip) {
      // A tap opens the popup (another dialog can't be open then: it would cover the header).
      chip = h('button', { type: 'button', class: 'update-chip', 'aria-haspopup': 'dialog', 'aria-label': 'Update ready',
        onclick: () => { if (!openPopup()) accept(); } },
        h('span', { class: 'update-chip-pill' }, h('img', { src: BIRD, alt: '', width: 26, height: 26 }), 'Update'));
      (document.querySelector('.app-header') || document.body).append(chip);
    }
    chip.hidden = false;
  }

  /** The popup opens by itself once per page load, at a calm moment. */
  function offerPopup() {
    if (offered || reading || !chip || chip.hidden || !calm()) return;
    openPopup();
  }

  /**
   * The app came back to the foreground: an update the user put off with "Later" (still waiting, or held) pops up
   * again, at a calm moment, as on a fresh open. Not a preview, and not once another tab has taken the update.
   */
  function reofferOnReturn() {
    if (!waiting || isPreview || updateReady || reloading || (pop && pop.open)) return;
    offered = false;
    offerPopup();
  }

  /**
   * Show an update: the chip, and the popup when it's a calm moment (or straight away with `open`).
   * `worker` is the installed worker waiting to take over (null in a preview).
   */
  function showPrompt(worker, { open = false, hold = false } = {}) {
    const fresh = worker && worker !== waiting;
    waiting = worker;
    held = !!worker && hold;
    isPreview = !worker;
    showChip();
    if (!fresh) {
      if (open) openPopup();
      else offerPopup();
      return;
    }
    // First read the waiting version's own message (at most READ_RELEASE_MS), so the popup shows it. Meanwhile the
    // popup doesn't open by itself; afterwards only if the screen is still the same one (else at the next calm
    // navigation, as always), so it never pops up late over something the user has moved on to.
    incoming = null;
    reading = true;
    const hashThen = location.hash;
    const read = readRelease(worker).then((r) => { if (waiting === worker) incoming = r; });
    Promise.race([read, new Promise((resolve) => setTimeout(resolve, READ_RELEASE_MS))]).then(() => {
      if (waiting !== worker) return;
      reading = false;
      if (open) openPopup();
      else if (location.hash === hashThen) offerPopup();
    });
  }

  /** "Update now". */
  async function accept() {
    if (isPreview) {
      closePopup();
      ui.toast('That was a preview. There is no update right now.');
      return;
    }
    const worker = waiting;
    if (!worker) { closePopup(); return; }
    if (onForm() || hasDraft()) {
      closePopup();
      const ok = await ui.confirm('Reload now to update? What you have typed on this screen will be lost.',
        { okText: 'Reload', cancelText: 'Not now' });
      if (!ok) return;   // the chip stays
    }
    accepted = true;
    updateBtn.disabled = true;
    updateBtn.textContent = 'Updating…';
    try { sessionStorage.setItem(UPDATED_KEY, String(Date.now())); } catch (e) { /* blocked: no toast afterwards */ }
    if (held) {
      // The new version is already active but holding this one (after "Later" and closing the app): release it.
      await ask(worker, { type: 'RELEASE_HOLD' }, 5000);
      return reload();
    }
    if (updateReady || worker.state === 'activated' || worker.state === 'redundant') return reload();
    worker.postMessage({ type: 'SKIP_WAITING' }); // controllerchange then reloads
  }

  /** After "Update now" reloaded the page into the new version: say it worked. */
  function welcomeBack() {
    let at = 0;
    try {
      at = Number(sessionStorage.getItem(UPDATED_KEY)) || 0;
      sessionStorage.removeItem(UPDATED_KEY);
    } catch (e) { return; }
    if (at && Date.now() - at < UPDATED_WITHIN_MS) ui.toast('All set! Toucan Bill is up to date.');
  }

  /**
   * Called by the router at the start of each navigation, after the hash has changed.
   * Returns true if it is reloading (the caller should stop rendering): another tab took the update and nothing
   * unsaved is left here. Otherwise a waiting update's popup opens if it hasn't yet and this is a calm moment.
   */
  function onNavigate() {
    if (updateReady && !hasDraft()) {
      reload();
      return true;
    }
    offerPopup();
    return false;
  }

  function register() {
    welcomeBack();
    if (/[?&]update-preview(?:[=&]|$)/.test(location.search)) preview();
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    // Tracked live, not just at load: on a first visit the install takes control without a
    // reload, and later updates in that same tab still need one.
    let controlled = !!navigator.serviceWorker.controller;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!controlled) { controlled = true; return; } // first install: this page is current
      updateReady = true;
      if (accepted || (!onForm() && !hasDraft())) reload();
    });
    // Another tab tapped "Update now" on a held update: this tab's files are gone, so reload as on controllerchange.
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (!e.data || e.data.type !== 'HOLD_RELEASED') return;
      updateReady = true;
      if (accepted || (!onForm() && !hasDraft())) reload();
    });

    navigator.serviceWorker.register('sw.js')
      .then((reg) => {
        // "Later", then the app was closed: the new version is active but still serving this one (sw.js). Offer it.
        controllerState().then((s) => {
          if (s && s.held && !reg.waiting && navigator.serviceWorker.controller) {
            showPrompt(navigator.serviceWorker.controller, { hold: true });
          }
        });
        const watch = (worker) => {
          if (!worker) return;
          const check = () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) showPrompt(worker);
          };
          check();
          worker.addEventListener('statechange', check);
        };
        watch(reg.waiting);                   // installed on an earlier visit, still waiting
        watch(reg.installing);
        reg.addEventListener('updatefound', () => watch(reg.installing));
        // An installed app can stay open for days, and iOS resumes it without reloading the page:
        // check on open, when it comes back to the foreground and while it stays open, at most once an hour.
        const autoCheck = () => {
          if (document.visibilityState !== 'visible' || Date.now() - lastCheckAt < CHECK_EVERY_MS) return;
          lastCheckAt = Date.now();
          reg.update().catch(() => {});
        };
        autoCheck();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible') return;
          reofferOnReturn();
          autoCheck();
        });
        setInterval(autoCheck, 5 * 60 * 1000);   // autoCheck itself keeps it to once an hour
      })
      .catch((err) => console.error('SW registration failed', err));
  }

  /** Resolve once `worker` has finished installing (or failed), or after `ms`. */
  function settled(worker, ms) {
    return new Promise((resolve) => {
      const done = () => {
        if (worker.state !== 'installing') { worker.removeEventListener('statechange', done); resolve(); }
      };
      worker.addEventListener('statechange', done);
      setTimeout(resolve, ms);
      done();
    });
  }

  /**
   * Settings > "Check for updates". Resolves to 'update' (the popup is now open),
   * 'current' (nothing new) or 'unsupported' (no service worker here). Rejects when offline.
   */
  async function check() {
    if (!('serviceWorker' in navigator)) return 'unsupported';
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return 'unsupported';
    if (!updateReady) {
      await reg.update();
      if (reg.installing) await settled(reg.installing, 30000);
    }
    const worker = reg.waiting || (updateReady && reg.active);
    if (worker && navigator.serviceWorker.controller) {
      showPrompt(worker, { open: true });
      return 'update';
    }
    const s = await controllerState();
    if (s && s.held && navigator.serviceWorker.controller) {   // held after "Later": still an update to take
      showPrompt(navigator.serviceWorker.controller, { open: true, hold: true });
      return 'update';
    }
    return 'current';
  }

  /** The version this page really runs (the held one while "Later" holds), or '' if there is none. */
  function version() {
    return controllerState().then((s) => (s ? s.held || s.version : ''));
  }

  /** The service worker's update log (from v63: install, activate, hold decisions, Update now), newest last. */
  function log() {
    return controllerState().then((s) => (s ? s.log : []));
  }

  /** Show the popup and chip with no update (?update-preview), unless a real update is already showing. */
  function preview() {
    if (!waiting) showPrompt(null, { open: true });
    else openPopup();
  }

  window.appUpdate = { register, onNavigate, check, version, log, preview, parseRelease, RELEASE_KEY,
    get LINES() { return release().lines; }, get RELEASE() { return release(); },
    // When the last automatic check ran (tests set it back to 0 to allow the next one within the hour).
    get lastCheckAt() { return lastCheckAt; }, set lastCheckAt(v) { lastCheckAt = Number(v) || 0; } };
})();
