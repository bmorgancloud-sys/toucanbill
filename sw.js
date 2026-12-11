/*
 * Service worker: cache-first offline shell.
 * When you add or rename a file the app loads, add it to ASSETS and bump CACHE_VERSION.
 */
const CACHE_VERSION = 'toucanbill-v62';

// Use './' for the shell, never 'index.html': some static servers redirect
// /index.html, and a cached redirect breaks offline navigation.
const ASSETS = [
  './',
  'manifest.json',
  'css/app.css',
  'js/money.js',
  'js/receipt.js',
  'js/filter.js',
  'js/calc.js',
  'js/summary.js',
  'js/statement.js',
  'js/stats.js',
  'js/quote.js',
  'js/backup.js',
  'js/db.js',
  'js/ui.js',
  'js/stats-ui.js',
  'js/typeahead.js',
  'js/autosave.js',
  'js/editor.js',
  'js/pdf.js',
  'js/detail.js',
  'js/demo.js',
  'js/safety.js',
  'js/logo.js',
  'js/views/new.js',
  'js/views/history.js',
  'js/views/invoices.js',
  'js/views/receipt.js',
  'js/views/summary.js',
  'js/views/quotes.js',
  'js/views/quote.js',
  'js/views/quote-edit.js',
  'js/views/invoice.js',
  'js/views/invoice-edit.js',
  'js/views/stats.js',
  'js/views/products.js',
  'js/views/customers.js',
  'js/views/statement.js',
  'js/views/statements.js',
  'js/views/settings.js',
  'js/views/welcome.js',
  'js/update.js',
  'js/app.js',
  'icons/favicon.svg',
  'icons/favicon-32.png',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'lib/jspdf.umd.min.js',
  'lib/jspdf.plugin.autotable.min.js',
  'lib/chart.umd.min.js',
];

// Installs up to resibobz-v18 run an update.js that has no "tap to reload" prompt and never sends
// SKIP_WAITING, so a waiting worker would sit there until every tab closed. Take over from those
// once; their update.js then reloads the page when it is safe.
const LEGACY_CACHE = /^resibobz-v([1-9]|1[0-8])$/;

// ---- "Later" holds until "Update now" (from toucanbill-v60) ----
// A browser activates a waiting worker by itself once every tab of the app is closed (a phone swiping the app away).
// So "Later" can only hold if this worker, once active, keeps serving the version the phone was running (the HELD
// cache) until the user taps "Update now". How:
//  - Every version from v60 puts a HOLD_AWARE marker in its own cache: its update.js can show the popup for a held
//    update and release it. Older versions can't, so an update from one of them never holds (it would never be offered).
//  - "Update now" posts SKIP_WAITING, which first puts an ACCEPTED marker in this cache. Activating without it
//    (every tab was closed) holds the running version: HELD (in this cache) names its cache, which is kept.
//  - While held, fetches are answered from the held cache only, GET_STATE says { version, held }, and the page shows
//    the popup and chip (js/update.js). "Update now" then posts RELEASE_HOLD: the held cache is deleted, HELD removed,
//    every tab is told (HOLD_RELEASED) and reloads into this version.
const MARK = (name) => new URL('__toucanbill/' + name, self.registration.scope).href;
const HOLD_AWARE = MARK('hold-aware');
const ACCEPTED = MARK('accepted');
const HELD = MARK('held');
const isAppCache = (k) => /^toucanbill-/.test(k);
let heldName;   // undefined = not read yet; null = not holding; else the held cache's name

function readHeld() {
  if (heldName !== undefined) return Promise.resolve(heldName);
  return caches.open(CACHE_VERSION).then((c) => c.match(HELD)).then((r) => (r ? r.text() : null))
    .then((name) => caches.has(name || '').then((ok) => (heldName = ok ? name : null)))
    .catch(() => (heldName = null));
}

/** The cache of the version the phone runs now (another app cache), if it can hold: { name } or null. */
async function runningHoldable(keys) {
  const others = keys.filter((k) => k !== CACHE_VERSION && isAppCache(k));
  // A worker that was itself holding: the running version is the one it held.
  for (const k of others) {
    const r = await (await caches.open(k)).match(HELD);
    if (r) {
      const name = await r.text();
      if (others.includes(name) && await (await caches.open(name)).match(HOLD_AWARE)) return name;
      return null;
    }
  }
  const num = (k) => Number((/v(\d+)/.exec(k) || [])[1] || 0);
  const newest = others.sort((a, b) => num(b) - num(a))[0];
  if (newest && await (await caches.open(newest)).match(HOLD_AWARE)) return newest;
  return null;
}

// A new version installs, then waits: js/update.js shows its update popup ("Update now")
// and posts SKIP_WAITING when the user taps it. The first install has nothing to wait for.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      // cache: 'reload' bypasses the HTTP cache so a new version never caches stale files.
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' })))
        .then(() => cache.put(HOLD_AWARE, new Response('1')))
        .then(() => cache.delete(ACCEPTED)))
      .then(() => caches.keys())
      .then((keys) => { if (keys.some((k) => LEGACY_CACHE.test(k))) return self.skipWaiting(); })
  );
});

self.addEventListener('message', (event) => {
  const type = event.data && event.data.type;
  const reply = (v) => { if (event.ports[0]) event.ports[0].postMessage(v); };
  if (type === 'SKIP_WAITING') {
    // "Update now": mark it accepted first, so activating doesn't hold the old version.
    event.waitUntil(caches.open(CACHE_VERSION).then((c) => c.put(ACCEPTED, new Response('1')))
      .catch(() => {}).then(() => self.skipWaiting()));
  }
  // This worker's own version (the update popup reads that version's message).
  if (type === 'GET_VERSION') reply(CACHE_VERSION);
  // What the page really runs: { version: this worker, held: the held version's cache or null }.
  if (type === 'GET_STATE') event.waitUntil(readHeld().then((held) => reply({ version: CACHE_VERSION, held })));
  // "Update now" while held: drop the held version; every tab reloads into this one.
  if (type === 'RELEASE_HOLD') {
    event.waitUntil(readHeld().then((held) => {
      heldName = null;
      return Promise.all([
        held ? caches.delete(held) : null,
        caches.open(CACHE_VERSION).then((c) => c.delete(HELD)),
      ]);
    }).catch(() => {}).then(() => self.clients.matchAll({ type: 'window' }))
      .then((tabs) => { tabs.forEach((t) => t.postMessage({ type: 'HOLD_RELEASED' })); reply('released'); }));
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const mine = await caches.open(CACHE_VERSION);
    const accepted = !!(await mine.match(ACCEPTED));
    const hold = accepted ? null : await runningHoldable(keys);
    if (hold) await mine.put(HELD, new Response(hold));
    else await mine.delete(HELD);
    heldName = hold;
    await Promise.all(keys.filter((k) => k !== CACHE_VERSION && k !== hold).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Dev pages under tests/ (stats.test.html, seed.html) always load the files on disk, never this
// cache, so they test the code being edited. Nothing under tests/ is ever precached.
const TESTS_PREFIX = new URL('tests/', self.registration.scope).href;

// The install guide (/install) is a plain web page for people who haven't installed the app yet.
// It and its files are never precached or served from this cache: always the network.
const GUIDE = ['install', 'install.html', 'install.css', 'install.js', 'how-to.mp4', 'how-to-poster.jpg']
  .map((p) => new URL(p, self.registration.scope).href);
const isGuide = (url) => GUIDE.includes(url.split(/[?#]/)[0]);

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.url.startsWith(TESTS_PREFIX) || req.referrer.startsWith(TESTS_PREFIX)) return;
  if (isGuide(req.url)) return;

  // Answer from the held version's cache while "Later" holds, else from this version's own cache.
  event.respondWith(
    readHeld().then((held) => caches.open(held || CACHE_VERSION)).then((cache) =>
      cache.match(req, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(req).catch(() =>
          req.mode === 'navigate' ? cache.match('./') : Response.error()
        );
      }))
  );
});
