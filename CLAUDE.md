# Toucan Bill — rules for every task
- A real client uses this app in production. Her data lives only on her phone.
- Always work on a new branch. Never merge or push to main unless I say "merge".
- Push the branch and give me the Netlify deploy preview link for testing.
- IndexedDB / localStorage changes must be additive only: new optional fields, indexes or stores. Never rename, delete, clear or recreate existing databases, stores or keys.
- Bump CACHE_VERSION whenever any cached file changes.
- Run all unit and browser tests before every commit and report pass/fail counts.
- Never add analytics, tracking, ads or third-party scripts. Vendor any library locally.
- Show me the manual checks I need to do on my phone at the end of every task.

# Toucan Bill (formerly ResiboBZ)

A GST receipt/invoice maker for Belize small businesses. Tagline: "Our national bird. Its bill is your receipt."

## Brand and theme

- Renamed from ResiboBZ to Toucan Bill. **Stored names kept the old name on purpose** (never rename them): IndexedDB
  `resibobz` / `resibobz-test` / `resibobz-demo`, localStorage `resibobz.*`, the backup file marker `app: "ResiboBZ"` (import also
  accepts `"Toucan Bill"`), and the manifest `id` `"./"`. `tests/browser/rebrand.e2e.js` builds a database with the
  pre-rebrand production app (commit 2c6b92f, read from git) and checks it survives the update untouched.
- Blue theme (tokens on `:root` in app.css; the yellow "Sunny" theme was removed): header `--header-bg` #0D5DAA
  with white text; primary buttons `--brand` #0D5DAA with `--brand-ink` white; selected chips/segments #0D5DAA with
  white text; the active nav tab is blue (bolder by a text stroke, not font-weight: see Navigation). PDF title/table
  header and the Stats chart series use the same #0D5DAA.
  Icons are a toucan on navy #10233F (manifest `background_color`; `theme_color` #0D5DAA). Accents
  (`--accent-green` #6DBE45, `--accent-orange` #F58220, `--accent-blue` #4FA3D9, `--accent-red` #E63B2E) are for
  charts and badges only, always with `--badge-ink` #111111 text. The pale yellow #fff8e1 boxes are warnings
  (backup reminder, setup hint), not theme. Never use yellow or orange for text on white.
- Live at **https://toucanbill.netlify.app** (renamed from resibobz.netlify.app). Saved data is tied to the web
  address: a device that used the old address keeps its data there, and moves it with Export/Import backup.

## Constraints

- Vanilla HTML/CSS/JS PWA. **No framework, no build step, no npm.** Open `index.html` via a static server and it works.
- **Must work fully offline.** No CDN links anywhere. Third-party libraries live in `/lib` and are cached by the service worker (`sw.js`). The service worker is cache-first, so **bump `CACHE_VERSION` on any change to a cached file** (edits included, not only adds/renames), or installed apps keep running the old code. When adding or renaming a file the app loads, also add it to `ASSETS`.
- One business per install. No logins, no accounts, no server.
- Mobile-first. Most users are on Android phones. Tap targets at least 48px. Nothing may be wider than the
  screen at 320, 360 or 390px (`tests/browser/layout.e2e.js`). On a phone one over-wide element widens the
  whole layout viewport, so every full-width control runs off the edge. Use `minmax(0, 1fr)` grid tracks,
  `min-width: 0` on flex/grid children, and ellipsis for names/numbers in list cards (never for amounts).

## Money

- Currency is BZD, shown as `$` (e.g. `$1,234.50`).
- **Store all money as integer cents.** Never store or add floats. Convert to dollars only for display, and parse user input straight to cents.
- GST is computed per line in cents and rounded half away from zero to the nearest cent at the line level; Subtotal, GST and Total are sums of the line values.

## GST

- One editable rate in Settings, default **12.5%**. Store it as basis points (`gstRateBp: 1250`) to keep it an integer.
- Each product/line can be marked **zero-rated/exempt** (`zeroRated: true`), meaning no GST on that line.
- Prices are entered **GST-exclusive**.
- Receipts show **Subtotal, GST, Total**.

### Charge GST setting (`gstEnabled`, branch feature/gst-toggle, toucanbill-v45)

Most clients are not GST-registered, so GST and TINs are hidden unless Settings > GST > **Charge GST (12.5%)** is on
(the label shows the current rate; helper "Turn on if your business is GST-registered."). The GST rate and the business
GST TIN fields show only while it is on (a hidden rate is kept as saved and never validated).
- **Default, once:** `gstEnabled` is NOT in `DEFAULT_SETTINGS`. `db.ensureDefaults` (every start) saves it the first time
  it is missing: `receipt.gstUsed(receipts, quotes)` = true if any receipt, invoice or quote has `gstCents > 0`, else
  false (so a new install is off and live GST shops stay on). `db.replaceAll` (backup import, demo) uses the file's
  boolean, else the same rule on the imported records. After that only the user changes it. Read it with
  `db.gstOn(settings)`: a missing value counts as on (as before the setting existed).
- **Off, new documents:** `receipt.buildReceipt` (and so buildInvoice/buildQuote) stores `gstRateBp: 0` and
  `gstOff: true`, so every line's GST is 0 and the total is the sum of the items. Line `zeroRated` flags and product
  flags are never changed. Editor: no zero-rated box, no "+ GST" per line, sticky bar shows just Total, no customer
  TIN field, setup hint asks only for the business name. Products: "Price ($)", no "incl." price, no zero-rated box or
  badge. Customers: no TIN field (a saved TIN is kept). Stats: no Monthly GST summary card. Daily Summary (screen,
  PDF, WhatsApp): no GST rows and no TIN when off **and** the day had no GST (`pdf.summaryShowsGst`).
- **Each record decides its own display:** `receipt.showsGst(r)` is false only for `gstOff` records with no GST, so
  every older record (no `gstOff`) shows Subtotal/GST/TINs exactly as before, whatever the toggle says. Detail
  screens, `pdf.documentBlob`, `pdf.paymentBlob` and the WhatsApp texts all use it. GST-off PDFs: no GST column, no
  GST summary table, no Subtotal/GST rows, no business or customer TIN; titles stay RECEIPT / INVOICE / QUOTATION.
- **Edits keep the record's own GST:** invoice-edit passes `gst: { on: showsGst(inv), rateBp: inv.gstRateBp }` to
  `editor.mount`; quote-edit passes `gst: { on: showsGst(q) }` and builds with `gstEnabled` = that, so editing never
  adds or drops GST. Converting a quote, or correcting a voided receipt, makes a new document: it follows the toggle.
- `summary.summarize` leaves `gstOff` records out of `byRate` (no "GST at 0%" row); their sales stay in the totals.
- Tests: `tests/gst.test.js`, `tests/browser/gst-toggle.e2e.js` (updates from the live c6d3ca1 with and without GST
  receipts: only the new settings row is added). Browser tests written before the setting turn GST on in their setup.

## Storage

IndexedDB, accessed only through `js/db.js`. The real data is the `resibobz` database; `resibobz-demo` (see Demo data)
and the dev-only `resibobz-test` have the same schema and are opened instead only while their localStorage flag is set.
Object stores:

| Store       | Key                    | Notes                                    |
|-------------|------------------------|------------------------------------------|
| `settings`  | `key` (string)         | Key/value pairs, e.g. `business`, `logo`, `gstRateBp`, `receiptPrefix`, `pageSize`, `autoSaveContacts`, counters; optional `paymentInstructions` (see Invoices) |
| `products`  | `id` (auto-increment)  | index: `name`                            |
| `customers` | `id` (auto-increment)  | index: `name`                            |
| `receipts`  | `id` (auto-increment)  | indexes: `number` (unique), `date`, `customerId` |
| `quotes`    | `id` (auto-increment)  | indexes: `number` (unique), `date`, `customerId` |

When the schema changes, bump `DB_VERSION` in `db.js` and add an upgrade step for the new version; never edit an earlier upgrade step.

Schema history: **v1** (Phase 0) created all five stores. **v2** (Phase 4) adds a `quoteId` index on `receipts`
(and creates `quotes` only if missing); no data is touched. `tests/browser/upgrade.e2e.js` builds a real v1
database and checks that the upgrade keeps everything.

## Numbering

- Receipts are sequential with a configurable prefix, default `INV-` → `INV-0001`, `INV-0002`, …
- Quotes use `QT-0001` (`quotePrefix`), with their own counter (`counter_quote`), independent of receipts.
- Numbers come from `db.nextNumber('receipt' | 'quote')`, which increments the counter inside a single transaction. Numbers are never reused.

## PDF

- Invoice layout using **jsPDF + jspdf-autotable**, files in `/lib` (not a CDN).
- PDF code lives in `js/pdf.js`. Page sizes are defined in `pdf.PAGE_SIZES`. `pdf.documentBlob(r)` builds
  receipts and quotes (`r.type === 'quote'` → QUOTATION layout); `receiptBlob`/`quoteBlob` are aliases.

## File layout

```
index.html          App shell + bottom nav
manifest.json       PWA manifest (id/start_url/scope "./", standalone, 192/512/maskable icons)
sw.js               Service worker: precaches every app file, cache-first; new versions wait for the update prompt
css/app.css         All styles
js/money.js         Cents / qty / GST-rate parsing, formatting and GST maths (pure, unit-tested)
js/receipt.js       Receipt and invoice record builders, WhatsApp summary/link, file names (pure, unit-tested)
js/calc.js          Invoice and payment rules: paid, balance, status, overdue, payment checks, refs, edits, who owes (pure)
js/quote.js         Quote record builder, computed status, default valid-until (pure, unit-tested)
js/filter.js        History/Quotes search/date/status filters (statusOf option), count + total, backup reminder (pure, unit-tested)
js/statement.js     Customer statement maths: period, matching, opening/lines/closing, overdue, aging, file name, WhatsApp text (pure)
js/summary.js       Daily Summary maths: day bounds, totals, by payment method, by GST rate (pure, unit-tested)
js/stats.js         Stats tab maths: getRange/previousRange/inRange, labels, money helpers (pure; tests/stats.cases.js)
js/stats-ui.js      Stats tab pieces: empty state, remembered range picker, card
js/backup.js        Backup file build/validate/summary/counters (pure, unit-tested) + collect()/restore() via db.js
js/db.js            IndexedDB wrapper (the only file that touches IndexedDB)
js/ui.js            DOM helpers: h(), field(), toast(), confirm(), ask() (confirm + optional text), download(), chipGroup() (equal-width radio button row)
js/typeahead.js     Suggestion matching (pure, unit-tested) + combobox for picking saved products/customers
js/autosave.js      Add a saved document's customer/items to Customers/Products (plan() pure, unit-tested)
js/editor.js        Shared document editor (customer, lines, live totals, validation, auto-save) for New Receipt and quotes
js/pdf.js           Letter/A4 receipt, quote, Daily Summary and monthly GST summary PDF (lazy-loads /lib on first use)
js/detail.js        Shared detail-screen parts: business card, Bill to, lines + totals, Share/Download PDF panel (also used by the Daily Summary)
js/demo.js          Demo data (a separate test shop) for Settings > Developer > Load demo data (build() is pure, unit-tested)
js/logo.js          Business logo processing (logoUtil.process / TYPES), shared by Settings and the welcome
js/safety.js        Persistent storage, backup banner/export, "Something went wrong" bar, nearly-full warning, notSaved() (pure helpers unit-tested)
js/update.js        Service worker registration + the update popup (random Kriol headline) and header "Update" chip
js/app.js           Router, nav, view rendering
js/views/*.js       One file per tab: new, history, quotes, stats, products, customers, settings; plus receipt (detail,
                    #/receipt/<id>), invoices (list, #/invoices), invoice (detail, #/invoice/<id>) and invoice-edit
                    (#/invoice/<id>/edit), quote (detail,
                    #/quote/<id>) and quote-edit (#/quote/new, #/quote/<id>/edit), summary (#/summary[/YYYY-MM-DD]),
                    welcome (#/welcome, first run only)
lib/                Vendored third-party libs (jsPDF, autotable, Chart.js); versions in lib/README.md
icons/              App icons: favicon.svg (source), favicon-32, apple-touch-icon (180), 192/512 PNGs, maskable 512 PNG
tests/              node:test unit tests for the pure modules
tests/browser/      *.e2e.js: headless-Chrome tests of the real app (no npm; drives Chrome over CDP)
tests/stats.test.html  Browser runner for tests/stats.cases.js (Node runs the same cases via stats.test.js)
tests/fixtures.js   Hand-worked Stats fixture: receipts, quotes, customers, products, totals in comments
tests/seed.html     Dev-only seed tool: fake data into the separate resibobz-test database (tests/seed-data.js)
install.html        Install guide at /install (netlify.toml rewrite): iPhone/Android/computer steps, how-to video,
install.css         WhatsApp help (wa.me/5016150551). CSS/JS in its own files (CSP). install.js picks the tab.
install.js          These three plus how-to.mp4 and how-to-poster.jpg are NOT precached: sw.js lets them go to
how-to.mp4          the network (GUIDE list), so the 2.5 MB video never enters the app's offline cache.
how-to-poster.jpg   Test: tests/browser/install.e2e.js
netlify.toml        Netlify hosting: publish the repo root, no build; no-cache on /, index.html, sw.js, install
start.bat           Windows double-click launcher for the dev server
tools/server.js     Dev static server (Node built-ins, port 3000). Not loaded by the app, not cached by sw.js
```

Keep files small and single-purpose. Add new files under `js/` instead of growing `app.js`.
Script load order in `index.html` matters: money, receipt, filter, calc, summary, statement, stats, quote, backup, db, ui, stats-ui, typeahead, autosave, editor, pdf, detail, demo, safety, logo, views, update, then app.

## Updates

`sw.js` is cache-first, so after a deploy the page keeps running the old code while the new worker
installs. The new worker then **waits** (no `skipWaiting` on install) and `js/update.js` shows (from v43):
- **A popup** (`dialog.update-pop`): the toucan icon hopping in over a blue band with sparkles, a Belize Kriol headline
  (see **Release message** below; `appUpdate.LINES`; layout.e2e.js checks every line fits), then in English
  "A new version of Toucan Bill is ready. Updating takes just a second, and your receipts stay safe on this phone.",
  **Update now** / **Later**. It opens by itself once per page load and only at a calm moment (`calm()`): never
  over unsaved typing, another dialog, or a just-saved document (`#/…/saved`, about to be shared); otherwise at
  the next calm navigation (`appUpdate.onNavigate()`, called by the router). Once it has opened (any way), Later
  means later for that visit: when the app comes back to the foreground (`visibilitychange`, from v61,
  `reofferOnReturn`) a still-waiting or held update pops up again by the same calm rules. Settings > "Check for updates" opens it straight away.
- **Release message** (from v46; read from the new version from v59): the release block sits at the top of
  `js/app.js` as JSON between `/* release-json */` and `/* end-release-json */` (`{ "id", "lines" }`, double quotes,
  `window.appRelease`). **Each release: change "id" and lines[0] only, and keep it valid JSON.** The popup is drawn by
  the version the phone runs, but its headline comes from the version WAITING to install: `update.js` `readRelease`
  asks the waiting worker its CACHE_VERSION (GET_VERSION), reads that cache's `js/app.js` and `parseRelease`s the
  block (`appUpdate.RELEASE` / `LINES`). So the first popup of an update shows that update's lines[0], then a random
  line, never the same twice in a row. While it reads (at most 3 s) the popup doesn't open by itself; then only if the
  screen hasn't changed, else at the next calm navigation. Unreadable (old worker, damaged block): this version's own
  lines. **There is no second "what's new" toast** (removed in v59; the user wanted the popup alone to carry it).
  localStorage `resibobz.lastReleaseShown` holds the release id already shown in a popup (try/catch; blocked storage =
  always line 0; a `?update-preview` never marks it); starting the app marks nothing.
  A `\n` in a line is a real break: the headline has `white-space: pre-line`, set with `textContent` (never innerHTML),
  1.125rem under 400px. Current release `statements-v2` (toucanbill-v60, same line again: v58 had shown phones a random line): line 0 "📒 Sen yu customa dehn statement,
  easy!\nTap ya"; the list-filters line is line 1 in the rotation (the back-dating line was dropped, so seven lines).
  Each release also updates the release ID/line in release-message.e2e.js and update.e2e.js (the list). Phones on v58
  or older still run the old popup code for the update to v59: its popup shows their own version's line, and v59
  shows no toast after it.
  `tests/browser/release-message.e2e.js` serves a different release block with `server.rewrite` (harness.js) to
  check the popup shows the waiting version's line.
- **A white "Update" chip** (`.update-chip`, toucan + "Update") in the header, until the update is done. Later, a tap
  outside or Back close the popup and keep the chip; the chip opens it again. 48px tap target, header height unchanged.
- Animations (pop-in, hop, twinkle, chip glow) are off under `prefers-reduced-motion`. No `<dialog>` support (iOS
  before 15.4): no popup, and the chip updates straight away.
Update now posts `SKIP_WAITING`; on `controllerchange` the page reloads. If something unsaved is on screen it asks
first ("Not now" keeps it and the chip): the New Receipt draft (`Views.new.hasDraft()`, which includes a quote
conversion in progress), Settings, product/customer edit forms, the quote editor and the invoice editor. Before
reloading it sets sessionStorage `resibobz.justUpdated` (a time), and the new page toasts "All set! Toucan Bill is up
to date." (within 2 minutes, once). Opening the app with `?update-preview` (or `appUpdate.preview()`) shows the popup
and chip with no update, to look at them; Update now then toasts that it was a preview.
**Installs up to v41 run the old code**, which shows the old blue "Update available, tap to reload" bar: the update
to v43 still looks like that; later updates show the popup. (The old-version update tests still tap `.update-bar`.)
A waiting worker is offered again on every load. **"Later" holds until "Update now"** (from v60, sw.js HOLD): the
browser still activates a waiting worker by itself once every tab is closed, but then the new worker keeps serving
the version the phone was running (the held cache, named by a `__toucanbill/held` entry in its own cache) until
Update now. Only versions that can offer a held update hold: each v60+ cache has a `__toucanbill/hold-aware` marker,
so the update FROM v59 or older still applies on close. SKIP_WAITING ("Update now" on a waiting worker) first stores
`__toucanbill/accepted`, so that activation never holds. While held: fetches come from the held cache only;
`GET_STATE` answers `{ version, held }`; update.js (`controllerState`) shows the chip and popup on every start, Check
for updates offers it, Settings shows the held version; Update now posts `RELEASE_HOLD` (held cache deleted, every
tab gets `HOLD_RELEASED` and reloads). A newer deploy while held waits as usual; Update now on it activates with
`accepted` and drops both older caches. Test: `tests/browser/hold.e2e.js` (cache names must start `toucanbill-`).
**From v63 the hold never depends on `activate` finishing:** on the iPhone home-screen app, closing the app killed the
worker and the activate step was cut short or skipped, so v61 → v62 came back on v62 with nothing held. `decideHold`
(sw.js) runs at whichever comes first, activate or the first fetch/message, and stores the answer: `held` = hold,
`accepted` = never hold (also written on Update now, RELEASE_HOLD, a first install and an update from v59 or older).
hold.e2e.js has an "activate never runs" test. Each version's cache also keeps a short log (`__toucanbill/log`: installed,
activate, decided, Update now), sent with GET_STATE and shown under Settings > App > **Update details** (hidden when empty).
Other tabs that see the new worker take control reload straight away if nothing
is unsaved, otherwise at the next navigation once the draft is empty. The first install shows no prompt.
Installs up to `resibobz-v18` had no prompt, so `sw.js` skips waiting once when it finds one of those caches.
iOS resumes an installed app without reloading it, so `update.js` also calls `registration.update()` on
`visibilitychange` → visible and while open, all automatic checks at most once an hour (`CHECK_EVERY_MS`,
`appUpdate.lastCheckAt`; from v61, before that every return and every 30 minutes). Settings > App shows "App version" (the
controlling worker's `CACHE_VERSION`, asked via a `GET_VERSION` message) and "Check for updates"
(`appUpdate.check()`: opens the popup if a worker is waiting, else toasts "You're up to date").
`tests/browser/update.e2e.js` covers all of this; `layout.e2e.js` checks the popup and chip at every width.

## Navigation

Bottom nav with seven tabs: **New, History, Quotes, Stats, Products, Customers, Settings**. At 320px each tab is ~46px
wide by 64px tall (the user accepted this exception to the 48px rule, for nav width only), so labels/icons shrink under
400px wide (layout.e2e.js fails if any label is cut off, checked with every tab as the active one). The active tab is
blue with a hairline `-webkit-text-stroke`, never `font-weight`: bold made "Customers" too wide ("Custom…" at 360px),
and the stroke keeps an active label exactly as wide as an inactive one (layout.e2e.js checks that too).
`#view` gets `data-view="<tab>"`; Stats widens it to 1000px. Hash routing:
`#/<tab>[/<param>]`, e.g. `#/receipt/12`, `#/products/new`. Non-tab routes set `nav` in `TABS` (app.js)
to highlight a tab: `#/receipt/<id>`, `#/invoices` and `#/invoice/...` highlight History, `#/quote/...` highlights Quotes, `#/summary` highlights History. Old `#/history/<id>` links redirect to `#/receipt/<id>`.
New Receipt saves to `#/receipt/<id>/saved` (shows "Saved. View in History" once, then drops `/saved`).
`#/settings/backup` scrolls to the Backup card. Each view registers
`window.Views[<tab>] = { render(ctx) }` with `ctx = { el, params, setTitle }`.

## Receipts

- The record shape is documented at the top of `js/receipt.js`. A receipt stores a **snapshot** of the
  business details, GST rate, line values and footer, so later edits never change a past receipt.
  The logo and page size are the exception: the PDF uses the current values from Settings.
- Save with `db.saveNewDocument('receipt', record)`, which assigns the number in the same transaction.
- Customer name/phone are free text on the receipt; saved customers/products are only suggestions,
  offered as type-ahead on New Receipt (and filled in from saved receipts, see Auto-save below). Picking a product fills description, price and zero-rated;
  picking a customer fills name, phone, TIN and address.
- Payment methods: `cash`, `card`, `transfer` (receipts). Invoice payments (down payments and later ones) also take
  `cheque`, `digiwallet`, `ekyash`, `other` (`receipt.INVOICE_PAYMENT_METHODS`, label via `receipt.payLabel`: transfer
  reads "Bank transfer" there; `paymentLabel` stays "Transfer" for receipts). Seven chips, `.pay-methods` (2 per row on phones).
- The detail screen shows a USD total at the fixed peg BZD 2 = USD 1 (`money.bzdToUsdCents`). Display only, never stored.
- There is no per-receipt notes field; the detail screen shows the footer note snapshot as "Note".

## Auto-save customers and products

Logic in `js/autosave.js`, shared with quotes (the editor runs it after saving a receipt or a quote, new or edited). After `saveNewDocument` succeeds, New Receipt calls
`autosave.run(saved)`. Settings > Receipts > "Auto-save new customers & products" (`autoSaveContacts`, default on) turns it off.
- Customer: match by phone first (`typeahead.phoneDigits`, so spaces, dashes and +501 are ignored), then by name (trimmed,
  any case). No match: add one (if only a phone was typed, the phone is the name). Match: fill only EMPTY fields, never overwrite.
  A walk-in (no name and no phone) saves nothing.
- Products: match each line by name (trimmed, any case). No match: add with the unit price and zero-rated flag. A different
  price is never changed silently: one dialog lists the changes, and `autosave.applyPrices` runs only on "Update".
  Blank and $0.00 lines are skipped. A name repeated on one receipt uses its first line.
- Writes go through `db.putMany` in one transaction. Errors are caught and shown as a toast, and the receipt is never lost.

## Safety (before the first real client)

- `safety.init()` runs on start: `navigator.storage.persist()`, a global `error`/`unhandledrejection` handler that shows
  "Something went wrong" + "Export backup now", and a banner when storage is nearly full (90% or under 25 MB left).
  Settings > Backup shows "Storage: protected / not protected", "Last backup: N days ago" and the privacy line.
- **Every database write is wrapped.** On failure call `safety.notSaved(err)` ("Not saved — try again"), keep the
  form as typed, and never show a success message before the write finished. Save buttons guard against double taps.
- `db.saveNewDocument`, `db.saveConvertedReceipt` and `db.updateQuote` run `receipt.withTotals`: line values and
  totals are recalculated from qty/price/zero-rated/rate, and invalid lines are refused before any write.
- Input limits: `money.priceError` (0 to $100,000,000, 2 decimals) and `money.qtyError` (over 0, up to 99,999, 3
  decimals), plus a line-overflow check in the editor. Text fields have `maxlength`.
- Backup banner (New Receipt and History) after 7 days without an export. Import downloads a
  `…-before-import.json` safety copy first, then asks "Replace all data on this phone?".
- Logo: PNG/JPG/WebP, at most 400 px wide, 600 px tall and about 200 KB.
- **CSP** in netlify.toml (`default-src 'self'`, no `unsafe-inline`): no inline scripts, no inline `style=` attributes
  (set styles through `el.style`), no `<iframe>`/`<object>`, nothing from another origin. `tests/browser/harness.js`
  serves the same headers to every test, and `safety.e2e.js` checks escaping, CSP and that no request leaves the site.

## Void

- **Receipts are never deleted.** `db.voidReceipt(id, reason)` sets `voided: true`, `voidedAt`, `voidReason`.
  Voiding is one-way; the number is never reused. A reason is required. A voided receipt offers
  "Issue corrected receipt" (`Views.new.startCorrection`): a new receipt pre-filled from it, with the next number.
- Voided receipts stay in History (red VOID badge, total struck through) and are left out of every total
  (`filter.summarize`). Any future report must skip `r.voided` too.
- The PDF of a voided receipt has a see-through diagonal "VOID" watermark on every page and a Status: VOID row.

## History search

Logic in `js/filter.js`. One search box (200ms debounce) matches number (digits, so "0012" and "R-0012" both
find INV-0012), customer name, phone (3+ digits) and amount ("45" = $45.00 to $45.99). Date presets
Today / Week (Monday start) / Month / All / Custom (inclusive From/To), shown with `ui.chipGroup` (default All;
Quotes uses the same component): one row of equal-width 48px buttons styled like the segmented rows, never scrolling.
Keep chip labels to about 6 characters so five fit at 320px; longer ones (Quotes statuses) pass `wrapNarrow` and show
3 + 2 below 440px. Custom reveals From/To. Status All / Active / Voided.
The search box + date chips are one component, `ui.searchAndDates({ state, label, onChange })`, shared by Receipts
and Invoices (Quotes still has its own copy). Dates are the record's `date` (the sale date), so a back-dated sale
filters on its sale day.
- **Print / Share PDF** (both History lists, `detail.listShare`): the tap builds `pdf.listBlob(spec)` of exactly
  what is listed (filters as `filter.describe` rows with `filter.rangeText`, the totals, one row per record; void
  ones listed, marked, not counted) and shows the usual `detail.sharePanel` (Share PDF / Download, or download +
  WhatsApp text from `detail.listText`). Any filter change closes the panel, so a stale PDF is never shared. Hidden
  when nothing is listed. File `receipts-YYYY-MM-DD.pdf` / `invoices-YYYY-MM-DD.pdf`. Test: `tests/browser/list-share.e2e.js`.

## Daily Summary

`#/summary[/YYYY-MM-DD]`, opened from the "Daily summary" button at the top of History (no tab).
Date picker (defaults to today, updates the hash). Shows receipt count, subtotal (excl. GST), GST collected, total,
GST per rate when a day mixes rates, and count + amount per payment method (cash, card, transfer always shown),
then the day's receipts. A day with nothing counted shows "No receipts on this date".
- Maths in `js/summary.js` (pure; `summarize(records, {from, to})` is meant for a later stats tab, `daily()` wraps it).
  Day = local 00:00:00 to 23:59:59.999. Counts receipts only: quotes, voided and cancelled are skipped.
- Sums each receipt's **stored** values (line GST already rounded at that receipt's own rate), so figures always
  match the receipt PDFs and never use the current GST setting. All sums, so payment methods add up to the total.
- PDF: `pdf.summaryBlob(s)` (same header as receipts, current business/logo/page size), shared through
  `detail.sharePanel(null, { fileName, makeBlob, waText })`.
- **With invoices** (`summary.drawer`, in `daily()` as `s.drawer`): Sales = receipts + invoices issued that day (full
  totals, GST here); On credit = the unpaid part of that day's invoices; Payments received = payments that day on
  earlier invoices; Money in = sales − on credit + received = the drawer by method (receipts + down payments + later
  payments; rows like "Cash · 5 receipts + 1 payment"). Void invoices and their payments are left out. `byPayment` is
  receipts only. The credit lines show only when invoices are involved (`summary.involvesInvoices`), so a receipt-only
  day looks as before; a day with only payments received is not "empty". Lists: receipts and invoices, then payments
  received on earlier invoices.

## Backup

- Settings > Backup. Export downloads `toucanbill-backup-YYYY-MM-DD.json`:
  `{ app: "ResiboBZ", schemaVersion: 1, exportedAt, settings (incl. logo data URL), counters: {receipt, quote},
  products, customers, receipts, quotes }`. Records keep their ids. `lastBackupAt` is per device, not exported.
  In the demo the file is `toucanbill-demo-backup-YYYY-MM-DD.json` and the card says it holds test data only.
- Import: `backup.parse` validates everything first, then the user confirms "Replace all data".
  `db.replaceAll` clears and writes all stores in **one transaction**, so a bad file or an error part-way
  leaves the old data untouched. Counters become max(file counter, highest imported number).
- Schema versions ("format" in the app's messages): **1** (Phases 1-3; quotes/quote counter may be missing → imported
  as `[]` and 0), **2** (Phase 4: `quotes` required; quote fields `validUntil`, `notes`, `cancelledAt`, `convertedAt`,
  `receiptId`, `receiptNumber`; receipts may carry `quoteId`, `quoteNumber`) and **3** (invoices: `receipts` may hold
  invoices, each checked with `calc.validateInvoice` plus payment refs `<number>-P<n>`; an invoice in a format 1/2 file
  is refused) and **4** (Charge GST: optional `settings.gstEnabled` boolean; records may carry `gstOff: true`; a file
  without `gstEnabled` gets the one-time rule on import) and **5** (statements: invoice payments may use cheque /
  digiwallet / ekyash / other; a format 1-4 file with one of those is refused). Export writes 5. Format 1/2 records import unchanged and read
  as paid receipts. `settings.paymentInstructions` is optional in every format (a string when present).
- **If you change the record shapes, bump `backup.SCHEMA_VERSION`**, keep reading the old version in
  `parse` (add it to `SUPPORTED_VERSIONS`, migrate on import), and add a test.
- History shows a reminder when there are receipts and no backup in 7 days (`lastBackupAt` setting).

## PDF and sharing

- Page size: **Letter (default) or A4**, chosen in Settings (`pageSize: 'letter' | 'a4'`).
  Layout: logo + business + GST TIN, receipt meta, Bill To, line table,
  GST summary (standard vs zero-rated), totals, footer note, page numbers when multi-page.
- Share: Web Share API with the PDF file when `navigator.canShare({files})` is true (Android Chrome).
  Otherwise download the PDF and show a `wa.me` link with a text summary. 7-digit numbers get the 501 code.
- The PDF is generated when the receipt screen opens, so `navigator.share` runs directly in the tap handler.
- Web Share and the service worker need a secure context: `localhost` or HTTPS. A phone hitting
  `http://192.168.x.x` gets neither.

## Invoices (credit sales and down payments)

Built in steps 1-5 on branch `feature/invoices`, merged to main on 2026-11-28 (`toucanbill-v41`). Rules live in
`js/calc.js` (pure, `tests/calc.test.js`); record shape at the top of `js/receipt.js`.
- **An invoice is a sale stored with the receipts:** `type: 'receipt'` (so every sales/GST total counts its full total
  on the invoice date, paid or not; Belize GST Act s.18) plus `kind: 'invoice'`, `dueDate` (default +14 days, never
  before the invoice date), `notes`, `payments: [{ ref, date, amountCents, method, note, at }]` and `history[]`.
  Same INV- counter as receipts (`saveNewDocument('receipt', receipt.buildInvoice(...))`). No DB version bump.
- **Old records have no `kind`:** they are receipts, paid in full (`calc.kindOf`). Never rewritten.
- **Money in cents:** `balance = total − sum(payments)`, never negative. Each payment is > 0 and ≤ the balance (the down
  payment ≤ the total), by any invoice payment method, dated from the invoice date to today (`calc.validatePayment`, inline text).
- **Status is derived:** void → paid (balance 0) → overdue (balance > 0, today after the due date; due today is not
  overdue) → partial → unpaid.
- **Payments are not sales:** refs `INV-0042-P1`, `-P2`… (never reused: an undone P2 makes the next one P3), no INV-
  number, no GST. The down payment is P1, numbered in the same transaction as the invoice.
- **db.js:** `recordPayment`, `removePayment(id, ref)` (any payment, logged in `history`; the ref is never reused;
  `undoLastPayment` = the last one, kept for older code/tests), `updateInvoice` (due date, notes,
  phone any time; customer and lines only while unpaid), `voidReceipt` (logs `paidCents` on invoices). Each is one
  read-change-write transaction, so a double tap can't pay twice and a refusal writes nothing.
- A customer name is required; a missing phone is only a warning (`calc.needsPhone`). Void invoices drop out of what
  is owed (`calc.customerBalances`, grouped like Top customers: phone first, then name; most overdue first).
- `tests/browser/invoices.e2e.js` starts on the last version before invoices (bc3c00a), updates, and checks every stored row is
  unchanged and reads as paid, then exercises every db operation.
- **Screens (Step 2):** New has a Receipt (paid now) / Invoice (pay later) switch (`editor.withMode` keeps what was
  typed; hidden while converting a quote or correcting a voided receipt). Invoice mode (js/editor.js): required name,
  phone warning, due date, notes, optional "Down payment today" (amount + method; blank or 0 = credit sale).
  `#/invoice/<id>` (views/invoice.js): status badge, total / paid / balance (+ balance in USD), Record payment (amount
  defaults to the balance; `calc.paymentProblem` puts each message under its field), payments with a per-payment
  "Receipt" share panel and a Delete (confirmed, says the new balance), Share PDF, Edit, Void ("$X was received on this invoice. Voiding won't
  refund it."). `#/invoice/<id>/edit` (views/invoice-edit.js): the full editor while unpaid, else due date / notes / phone.
- **PDFs:** the invoice is titled INVOICE (due date, Amount paid, large Balance due, the payments, PAYMENT INSTRUCTIONS
  from the `paymentInstructions` setting when filled in, notes; PAID watermark in green, VOID in red).
  `pdf.paymentBlob(inv, ref)` is the one-page "PAYMENT RECEIVED" (`calc.paymentFigures`: the figures as they stood at
  that payment). WhatsApp: `receipt.summaryText` (invoice: paid, balance due, due date) and `receipt.paymentText`.
- **List (Step 3):** History has a Receipts / Invoices switch (`Views.history.listSwitch`). `#/history` lists receipts
  only (its total no longer includes invoices); `#/invoices` (views/invoices.js; not `#/history/invoices`, which is the
  old-link redirect) lists invoices newest first with the History search and date chips (`ui.searchAndDates`, by invoice date) and
  status chips All / Unpaid / Part paid / Paid / Overdue / Voided (`calc.LIST_FILTERS`, `chips-3x2`: 3 + 3 under
  720px). Each chip id is a `calc.status` value (`statusOf: calc.status`), so an invoice is under one chip only:
  overdue (balance > 0, past due) only under Overdue. Rows: number, status badge, customer, date, "N days overdue",
  "$X owed" / "of $total" (void struck through). Totals line (`calc.listTotals`): "N invoices · Invoiced $X · Paid
  $Y · Balance $Z ($W overdue) · 1 void, not counted" (void listed, its money never counted). `Views.invoices.filterTo`
  resets status and dates to All.
- `tests/browser/invoice-ui.e2e.js` covers Steps 2 and 3.
- **Reports (Step 4):** Stats shows, under the Today / week / month tiles and only once an invoice exists, **Owed to you**
  (`statsUi.owedTile`: `calc.owedSummary` total, overdue part, open invoices and customers) and **Payments due**
  (`calc.customerBalances(all, now, { customers })`, most overdue first; a saved customer's phone is used when the
  invoices have none). Each row: total owed, open invoices, days overdue or the earliest due date; the name opens their
  invoices (`Views.invoices.filterTo`); WhatsApp sends `calc.reminderText` (each invoice with due date and balance, the
  total, "How to pay:" + the `paymentInstructions` setting when filled in); no phone → a disabled "Add phone" button.
  These sit above the Trends grid, so they show however few receipts there are. The Daily summary drawer is under
  Daily Summary. `tests/browser/invoice-reports.e2e.js` covers Step 4.
- **Step 5:** quotes have **Convert to invoice** beside Convert to receipt (`Views.new.startConversion(q, 'invoice')`):
  New opens in invoice mode with the quote's prices, today's date and the default due date. Saving runs
  `db.saveConvertedReceipt`, which validates the invoice, numbers it and its down payment ref, and links the quote, in
  one transaction. A converted quote links to `#/invoice/<id>`; the invoice shows "From quote QT-…". **Customers** rows
  show "Owes $X · N open invoices" (`calc.balanceFor` on `calc.customerBalances`: phone first, then name; red when
  overdue); tapping it opens `#/invoices` filtered to that name (`Views.invoices.filterTo`). **Settings > Invoices >
  Payment instructions** (`paymentInstructions`, up to 600 characters) goes on invoice PDFs and WhatsApp reminders. It
  is an optional setting (`db.OPTIONAL_SETTINGS`): `ensureDefaults` never writes it (an update writes nothing), and
  `replaceAll` carries it through an import when the file has it. `tests/browser/invoice-ui.e2e.js` covers Step 5 too.

## Customer statements (branch feature/statements, toucanbill-v54+)

- **Phase 1 (payments):** payments stay inside the invoice record (`payments[]`, no DB change). New invoice payment
  methods, Delete on each payment (`calc.removePayment` / `db.removePayment`), backup format 5. See Invoices.
- **Phase 2 (statement screen):** `#/statement/<customerId>` (`js/views/statement.js`, nav Customers), from the
  **Statement** button on a saved customer's page. Range chips This month (1st to today, default) / Last month /
  Custom (From/To), "Include receipts" (off). Maths in `js/statement.js` (pure, `tests/statement.test.js`):
  `recordsFor` matches like "Owes $X" (phone first, then name; a name-only invoice joins the phone group that used
  the name; records have no customer link). `build`: opening = invoices before `from` minus payments before
  `from`; lines (invoice = charge, payment = credit incl. down payments, receipts as charge + "Paid at sale")
  with a running balance; closing; overdue and aging (Current / 1–30 / 31–60 / 60+) **as of the period end**, from
  each invoice's balance then (payments dated up to `to`); aging adds up to the closing balance. Void invoices and
  quotes never count. Amounts show as `$` with "All amounts in BZ$"; no GST column. `empty` (no lines, nothing
  owed) shows "All clear!". Test: `tests/browser/statement.e2e.js` (demo data: Test Company Ltd).
- **Phase 3 (PDF + share):** `pdf.statementBlob(s)` / `buildStatement` (current business, logo, Letter/A4; header
  as invoices without a GST TIN; STATEMENT with Generated / From / To; Statement for; Summary; Aging; Activity table
  Date / Details / Charge / Payment / Balance with Opening and Closing rows; "All amounts in BZ$."). File
  `statement.fileName(s)` = `Statement-<Name>-<YYYY-MM of the period end>.pdf`. Shared with `detail.sharePanel`
  (rebuilt on every change); WhatsApp text `statement.text` goes to the customer's phone, or with no phone WhatsApp
  asks who to send to. The PDF's en dash is one WinAnsi byte, so PDF text tests match "30 days)".
- **Phase 4 (Statements list):** `#/statements` (`js/views/statements.js`, nav Customers), from a "Statements · N
  customers owe $X" button at the top of Customers (only when someone owes). Rows = `calc.customerBalances` (most
  overdue first): name, balance, "Oldest N days overdue" or "Not yet due · next due …", open invoices. **Send** opens
  `#/statement/<id>/send` (This month, scrolled to Share PDF; `/send` is dropped from the address). A balance with no
  saved customer (matched by `calc.balanceFor`) shows **Add to customers** instead: saves the name and phone from
  the invoices, then opens the statement.
- **Release:** `statements-v1`, toucanbill-v58; re-released as `statements-v2` (toucanbill-v60) so the main popup shows the line.

## First-run welcome (branch feature/welcome, toucanbill-v51)

Same pattern as Toucan Tab's welcome. `#/welcome` (`js/views/welcome.js`), three steps: **business name** (required to
go on) → **phone + address** (optional) → **logo** (optional, `logoUtil`), with Back keeping what was typed and a
"GST-registered? Turn on Charge GST in Settings" note (GST stays off on a new install). **Skip setup** on every step.
Nothing is written until Finish (business name/phone/address over the existing business object, so email and TIN are
kept; logo if chosen; `setupDone: true`) or Skip (only `setupDone: true`); both go to `#/new` with a toast. Step 1 also
has **"Just looking? Try demo data"** (confirm, then `db.startDemo(demo.build())`, reload on `#/stats`) and **"Moving
from another phone? Restore a backup"** (a link to `#/settings/backup`). The bottom nav is hidden while it shows
(`body.onboarding`, set by the router).
- **When:** `app.js` start, after `ensureDefaults`, on the real database only (never test or demo), whatever the hash:
  `db.isFreshInstall()` (reads only) = no `setupDone`, no business name (blank counts as none) and no products,
  customers, receipts or quotes. Every live shop has a name or a record, so **no live shop ever sees it**, and an update
  writes nothing. Leaving the demo on a fresh install shows it again.
- **`setupDone`** is a settings row written only by Finish/Skip: not in `DEFAULT_SETTINGS` or `OPTIONAL_SETTINGS`, and
  device-only (`backup.js` `DEVICE_KEYS`): never exported. An import (`replaceAll`) clears it like every other row, so
  a phone whose import brings no name and no records shows the welcome again.
- **Tests:** `tests/browser/harness.js` skips it on every fresh test app (saves `setupDone` with the GST setting, then
  reloads) unless `open(hash, { welcome: true })`. History/Quotes "export, clear, import" tests now reach Settings >
  Backup through the welcome's restore link. `tests/browser/welcome.e2e.js`: the steps, Finish/Skip, what is stored,
  320/360/390px and 48px targets, never for a named shop or one with any record, an update from the live 69ac69b with
  data (nothing stored changes, no welcome), the restore link and the demo round trip.
- `.logo-actions label.btn` keeps "Choose image" a centred button (it sat at the top of its box in Settings too).
- The install guide's "First time you open it" steps describe the welcome (3 questions, first receipt, Restore a backup).

## Back-dating (branch feature/backdate, toucanbill-v47)

A forgotten sale can be entered with an earlier sale date. **No new field:** `date` is the sale date and the existing
`createdAt` is when it was entered (they were always equal before, so every older record reads as not back-dated and is
never rewritten). Helpers in `js/receipt.js` (pure, `tests/backdate.test.js`): `saleDayLimits` (today − 60 days to
today, `MAX_BACKDATE_DAYS`), `saleDayError`, `saleDateIso` (today = the real moment; an earlier day = **local 12:00
noon**, so no timezone or midnight shift), `isBackdated(r)` (local day of `createdAt` ≠ local day of `date`),
`inEarlierMonth`, `monthName`. Days are local `YYYY-MM-DD`, never sliced from UTC ISO strings. `buildReceipt` takes an
optional `input.saleDay` and throws on a bad one.
- **Step 1, New (editor.js):** a Date row (`#sale-date`, a see-through native date input over "Today" / the date + a
  "Back-dated" tag + "Reset to today"). `draft.saleDay` `''` = today, so new drafts, quote conversions and corrected
  receipts start on today, and New goes back to Today after a save. Out of range: inline error, Save disabled. GST on +
  earlier month (receipts and invoices, not quotes): "This adds to October's GST total…" above Save. Edits (quote edit,
  invoice edit) have no Date row and keep the record's own date. `tests/browser/backdate.e2e.js` (incl. 11:50 PM Belize).
- **Step 2, invoices:** a new invoice's due date follows the sale date (`calc.defaultDueDate(sale date)`, never before
  it) until changed by hand (`draft.dueTouched`); sale + 14 already past = overdue at once. The down payment is dated
  on the sale date (`buildInvoice`; `at` is still when entered; heading "Down payment on <date>" when back-dated).
  Record payment: today by default, `calc.paymentDayLimits` = the later of the invoice date and today − 60 days, to
  today; `paymentProblem` refuses older dates for NEW payments only (`validateInvoice`, used on import, has no limit).
- **Step 3, where it lands:** everything already reads `date` in local time, so History (sorted by sale date, one
  list, no day headings), the Daily summary, Stats and the GST summary put a back-dated sale on its sale date; numbers
  follow entry order; backups carry `createdAt` (no format change). App screens only: `receipt.saleDateText` (date
  without the made-up noon time) and `receipt.enteredText` ("Entered 29 Nov" on History / Invoices / Quotes rows,
  "Entered 29 Nov 2026, 3:45 pm" on detail screens); Daily summary rows say "Back-dated" and its PDF time column "-".
  Receipt / invoice / quote PDFs and WhatsApp texts show the sale date only.
- **Step 4:** release message `backdate-v1` (see Updates), toucanbill-v50.

## Quotes

- Record shape at the top of `js/quote.js`: a receipt-style snapshot (no `paymentMethod`) plus `validUntil`
  (local `YYYY-MM-DD`, inclusive) and `notes` ("Notes / terms"). Save new with `db.saveNewDocument('quote', …)`,
  edits with `db.updateQuote` (keeps number and date, refreshes the business/GST snapshot).
- Status is **computed, never stored** (`quote.status`): Converted (`receiptId`), Cancelled (`cancelledAt`),
  Expired (today after `validUntil`), else Open. Only Open/Expired can be edited, converted or cancelled
  (`quote.isActive`); db.js refuses the others too. Quotes are never deleted.
- **Quotes never count toward sales, GST or History totals.** Any report must read `receipts` only.
- Convert: **Convert to receipt** / **Convert to invoice** call `Views.new.startConversion(q, 'receipt' | 'invoice')` and
  open New pre-filled in that mode, with a "Converting QT-…" banner and Discard. Expired quotes ask first. Only saving
  runs `db.saveConvertedReceipt`, which numbers the receipt or invoice, stores `quoteId`/`quoteNumber` on it and sets
  `convertedAt`/`receiptId`/`receiptNumber` on the quote, all in **one transaction**. Backing out leaves the quote Open.
- Quote PDF: same layout titled QUOTATION, Quote no. / Date / Valid until, no payment, Notes / terms above the
  footer, diagonal "CANCELLED" watermark when cancelled (shared watermark code with VOID). WhatsApp text says "Quotation".
- Quotes list (`#/quotes`) reuses `filter.apply` (with `statusOf: quote.status`) and two `ui.chipGroup` rows: dates and
  All / Open / Expired / Converted / Cancelled.

## Stats (Phase 6)

`#/stats`, built in steps 0-6, one at a time; the user says "next" between steps. Maths in `js/stats.js` (pure), pieces in
`js/stats-ui.js`, view in `js/views/stats.js`. Sales figures reuse `summary.summarize`, so they are sums of stored receipt
values and match the PDFs; quotes, voided and cancelled never count. Money shows as `$` (`stats.formatBZD` is
`money.formatCents`). Ranges are `{ preset, from, to }`, `to` exclusive, weeks start Monday. The picker choice is kept in
localStorage (`resibobz.stats.range`, wrapped in try/catch). With no receipts the tab is one empty state; below
`stats.MIN_RECEIPTS` (5) counted receipts the GST card shows and Trends shows the empty state.
- **At a glance** (Step 2, very top, from the first receipt, ignores the picker): Today / This week / This month tiles
  from `stats.glance(records, now)`: total, count, average (`averageCents`, 0 when none) and `percentChange` against the
  previous period **up to the same point** (`periodToDate`: yesterday to the same time, 7 days ago, same day last month
  capped at its end). Previous 0 shows "New", both 0 "No sales yet"; green up, red down.
- **Top products / slow movers** (Step 3, in the Trends grid): `stats.topProducts(records, range, { by, products })` groups
  lines by `normalizeName` (trim, lowercase, collapse spaces), ranks by net sales (excl. GST) or quantity, ties by name;
  shows the saved product's name, else the most-used spelling. `stats.slowMovers(records, products, now)`: saved products
  with no sale in the last 30 days (fixed, not the picker), never sold first, then oldest last sale.
- **Top customers** (Step 4, in the Trends grid): `stats.topCustomers(records, range, { customers })` groups receipts by
  phone (`waNumber`, any format) then name (`normalizeName`); a name-only receipt joins the phone group with that name.
  Top 10 by spend incl. GST, ties by name; walk-ins (no name, no phone) are a separate total, never ranked or in
  repeat/one-time. Repeat = 2+ receipts ever (up to the range end). WhatsApp button `stats.waLink` (receipt.whatsappNumber:
  7 digits get 501); falls back to the saved customer's phone by name.
- **Charts** (Step 5, Trends): Chart.js 4.4.7 at `lib/chart.umd.min.js`, precached, loaded on first use by
  `statsUi.ensureChart()`. `stats.salesSeries(records, range, now)`: one zero-filled point per day, weekly (Monday) when the
  range is over 90 days; `stats.weekdayAverages`: weekday total ÷ how often that weekday falls in the range. Both stop at
  today (`plotRange`), so future days are never shown as $0. Values stay in cents; only labels are formatted. Every redraw
  and leaving the tab calls `statsUi.destroyCharts()`. Single series in the brand blue, no legend, "Show numbers" table.
- **Quotes** (Step 6, Trends): `stats.quoteStats(quotes, range)` for quotes dated in the range: sent, converted, rate
  (converted ÷ sent, `null` → "—"), open value (status Open only). The quote "Follow up" card was **replaced by Payments
  due** (invoices Step 4); `stats.followUps`/`followUpText`/`expiredCount` stay (tested) but are no longer shown. Uses the
  existing link (`receiptId`/`receiptNumber`/`convertedAt` from `db.saveConvertedReceipt`, in backups since schema 2), so
  there are no "unknown" legacy quotes and no new field.
- **Speed:** with 2,000 receipts and a 4x slower CPU, Stats renders in about 250–450 ms (median), logged to the console with
  `performance.now()` and kept on `window.statsTiming` (`ms`, `dbMs`, `chartsMs`). Stats code parses each date once
  (`timeOf`, a Symbol on the record; a WeakMap made GC slow) and narrows to the range before `summary.summarize`
  (`summarizeRange`); keep new calculations on that path. `tests/browser/release.e2e.js` checks it, plus a clean console,
  768/1280px, and that nothing under `tests/` is linked or precached.
- Desktop Trends layout is CSS columns (`columns: 2`, cards `break-inside: avoid`), so cards of any height pack.
- **Monthly GST summary** (Step 1, top of the tab, own month `<select>`, default last month): `stats.gstSummary(records, 'YYYY-MM')`
  sums stored receipt values, so each receipt keeps its own rate (`byRate` when mixed). CSV `stats.gstCsv`: UTF-8 BOM,
  CRLF, plain amounts ("12.50"), totals row, formula-safe text. One-page PDF `pdf.gstSummaryBlob(s, { pageSize })`.
Test cases live in `tests/stats.cases.js` and run in Node (`stats.test.js`) and the browser (`stats.test.html`).

**Test database (dev only):** `tests/seed.html` writes fake data into `resibobz-test` with `db.replaceAll`. db.js opens
`resibobz-test` only while localStorage `resibobz.useTestDb` is `1`, which the seed page's "Open the app on test data"
sets. The app then shows a red TEST DATABASE bar with "Back to real data". `sw.js` never caches or serves anything for
`tests/` (requests to or from those pages go to the network), and netlify.toml returns 404 for `/tests/*`.

## Demo data

Settings > Developer > **Load demo data** opens the demo: a separate test shop in its own IndexedDB database
`resibobz-demo`, so it **never touches the real data** (receipts can't be deleted, so fake ones must never land among
real ones). Added after a testing client saw the old real-sounding sample names and thought another user's data had loaded.
- `demo.build({ now, seed })` (js/demo.js, pure, deterministic) returns the `db.replaceAll` shape: business "Test Store",
  12 products "Test Product A-L" (K last sold 31+ days ago and L never: the Stats slow movers), 15 customers "Test
  Customer A-N" + "Test Company Ltd" (J-N buy once: one-time customers), receipts every day from the **1st of last month**
  to now (last month complete for the GST summary and "This month"), busiest Fri/Sat, ~45% walk-ins, a few voided, and a
  quote about every 3 days (converted with linked receipts, cancelled, expired, newest 3 open), and six invoices placed
  by days ago (2 paid, 2 overdue, 1 part paid, 1 unpaid; regulars with phones) so Owed to you and Payments due are
  full. Invoices are generated last, so the receipts and quotes are the same as without them.
- Every name is plainly fake and every phone is `+501 000-00xx`: no Belize number starts with 0, so the WhatsApp buttons
  open an invalid number, never a real person. (A bare `000-0001` reads as a 00 prefix and gets no button at all.)
- `db.startDemo(data)` writes only to `resibobz-demo` (replacing any earlier demo) and sets localStorage
  `resibobz.useDemoDb` = `1`; the page reloads on `#/stats`. db.js then opens `resibobz-demo` instead of `resibobz` (the
  test flag wins if both are set). app.js shows a pale yellow "DEMO" bar with **Back to my data** (`db.useRealDb()`,
  reload on the current tab, never a record id). In the demo the Developer card offers Back to my data and Reload demo data.
- The Stats range choice (`resibobz.stats.range`) is per device, so it is shared between the demo and the real data.
- A backup made in the demo is named `toucanbill-demo-backup-…` (`backup.fileName(now, { demo })`) and the Backup card
  says it holds test data only, so nobody mistakes it for a backup of their own data.
- Tests: `tests/demo.test.js` (names, history, every Stats card, ~80 dates through the year, backup validation) and
  `tests/browser/demo.e2e.js` (starts on the live version with the old sample data, updates, checks every stored row is
  unchanged, opens the demo, checks screens and 320/360/390px, saves in the demo, returns to identical real data).

## Before every commit

1. `node --check` on every project JS file (everything except `lib/`).
2. `node --test tests/`. All tests must pass.
   Touched CSS, any view, the type-ahead, backup, the PDF, `update.js`, `sw.js`, `manifest.json` or `index.html`? Also run
   `node --test --test-concurrency=1 "tests/browser/*.e2e.js"` (needs Chrome; set `CHROME=` if it isn't in the default
   install path). One file at a time: each starts its own Chrome, and ten at once time out on a normal laptop.
3. Changed any file the service worker caches? Bump `CACHE_VERSION` in `sw.js`. Added/renamed one? Also add it to `ASSETS`.

## Phases

- **Phase 0 (done):** folder structure, empty app shell with bottom nav, `db.js`, git.
- **Phase 1 (done):** Settings (business, logo, GST rate, prefix, footer), New Receipt (line items,
  zero-rated toggle, customer, payment method, live totals), save to IndexedDB, Letter/A4 PDF, share/WhatsApp.
  Also: basic Products and Customers lists (used as suggestions) and a History list + receipt detail.
- **Phase 2 (done):** Products (name, price, zero-rated; add/edit/delete), Customers (name, phone, email,
  TIN optional), type-ahead picking of saved products and customers on New Receipt.
- **Phase 3 (done):** History list with search and date/status filters, receipt detail with void
  (never delete) and VOID PDF watermark, JSON backup export/import with a 7-day reminder.
- **Phase 4 (done):** Quotes / estimates: quote editor (shared with New Receipt), computed statuses, Quotes list
  with search/date/status chips, quote detail with Share/Download/Edit/Cancel/Convert, QUOTATION PDF with
  CANCELLED watermark, DB v2, backup schema 2 (reads 1), six-tab nav.
- **Phase 5 (done):** Daily Summary (screen + PDF, pure summary maths), installable PWA (manifest id/start_url "./",
  iPhone meta + 180px touch icon, "Update available, tap to reload" prompt), `pwa.e2e.js` (installability,
  precache coverage, offline).
- **Phase 6 (done):** Stats tab (see Stats above): range picker, at-a-glance tiles, monthly GST summary (CSV + one-page PDF),
  top products, slow movers, top customers + WhatsApp, sales trend and busiest-days charts (Chart.js in lib/), quote
  conversion + follow-ups. Seventh nav tab. Dev-only test page, fixture and seed tool (separate `resibobz-test` database).
  No data fields added.
- **Invoices (done, merged 2026-11-28, `toucanbill-v41`; see Invoices):** credit sales and down payments. Step 1: rules,
  data, backup format 3, tests. Step 2: New switch, invoice screen, payments, PDFs. Step 3: invoice list under History.
  Step 4: Owed to you, Payments due, the Daily summary drawer, demo invoices. Step 5: Convert to invoice, "Owes $X" on
  Customers, the Payment instructions setting. No DB version change; existing records are never rewritten.
- Later phases are defined as we go. Do only the phase asked for.

## Hosting

Netlify deploys from the GitHub repo using `netlify.toml`: publish `.`, no build command. `/`, `index.html` and
`sw.js` are sent `Cache-Control: no-cache`; css/js/manifest are cached 1 hour, lib/icons 1 week. HTTPS on Netlify
gives the secure context Web Share and the service worker need.

## Running locally

Service workers need `http://localhost`, not `file://`. The dev server is `tools/server.js`: Node built-ins
only (no npm, works offline), serves the project root on port 3000 (localhost only), sends
`Cache-Control: no-cache`, and opens the default browser.

**Windows:** double-click `start.bat`. It `cd`s to its own folder and runs this, with Node's full path
(PATH isn't reliable on double-click):

```
"C:\Program Files\nodejs\node.exe" tools\server.js 3000
```

That window is titled "ResiboBZ server" and prints "Server running - keep this window open". Close it
(or press Ctrl+C) to stop the server. If Node isn't at that path, start.bat tries `where node.exe`, then
`%LOCALAPPDATA%\Programs\nodejs`. If ResiboBZ is already running on 3000, it just opens the browser and
closes. On any error (Node missing, port 3000 used by another program) it prints the reason and pauses.
Keep `start.bat` CRLF (`.gitattributes` enforces it); Git Bash's `grep`/`sed` hide the CRs.

**Elsewhere / by hand:** from the project root run `node tools/server.js [port]`, then open
http://localhost:3000. Set `RESIBOBZ_NO_OPEN=1` to skip opening the browser. The app and service
worker refer to the shell as `./`, never `index.html` (some static servers redirect it).

