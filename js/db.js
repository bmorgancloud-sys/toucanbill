/*
 * db.js: small IndexedDB wrapper. The only file that touches IndexedDB.
 * Exposes a global `db` object. All methods return Promises.
 *
 * Money is always stored as integer cents. The GST rate is stored as basis points.
 */
(function () {
  'use strict';

  // Dev only: tests/seed.html sets this localStorage flag to point the app at a separate
  // 'resibobz-test' database full of fake data. app.js then shows a red "Test database" bar with a
  // way back. Nothing in the app sets it.
  const TEST_FLAG = 'resibobz.useTestDb';
  // Settings > Developer > "Load demo data" fills a separate 'resibobz-demo' database with test data
  // (startDemo, js/demo.js) and sets this flag; app.js then shows a "Demo" bar with "Back to my data".
  // While either flag is set the real 'resibobz' database is not opened at all.
  const DEMO_FLAG = 'resibobz.useDemoDb';
  const DEMO_DB_NAME = 'resibobz-demo';
  const flagOn = (key) => { try { return localStorage.getItem(key) === '1'; } catch { return false; } };
  const isTestDb = flagOn(TEST_FLAG);
  const isDemoDb = !isTestDb && flagOn(DEMO_FLAG);
  const DB_NAME = isTestDb ? 'resibobz-test' : isDemoDb ? DEMO_DB_NAME : 'resibobz';
  const DB_VERSION = 2;

  /** Leave the test or demo database: the next page load opens the real one. */
  function useRealDb() {
    try { localStorage.removeItem(TEST_FLAG); } catch {}
    try { localStorage.removeItem(DEMO_FLAG); } catch {}
  }

  const STORES = ['settings', 'products', 'customers', 'receipts', 'quotes'];

  const DEFAULT_SETTINGS = {
    business: { name: '', address: '', phone: '', email: '', gstTin: '' },
    logo: null,               // { dataUrl, format: 'PNG'|'JPEG', width, height } or null
    receiptFooter: 'Thank you for your business!',
    pageSize: 'letter',       // PDF page size: 'letter' | 'a4'
    gstRateBp: 1250,          // 12.5%
    receiptPrefix: 'INV-',
    quotePrefix: 'QT-',
    numberPadding: 4,
    counter_receipt: 0,       // last number issued
    counter_quote: 0,
    lastBackupAt: null,       // ISO time of the last export/import on this device
    autoSaveContacts: true,   // add receipt customers/items to saved Customers/Products (autosave.js)
  };

  // Settings that exist only once the user fills them in: never written by ensureDefaults (so an update writes
  // nothing to the database), read as undefined until saved, and kept by backup import (replaceAll) when a file has them.
  //   paymentInstructions: how customers can pay (bank, E-Kyash...): invoice PDFs and WhatsApp payment reminders.
  const OPTIONAL_SETTINGS = ['paymentInstructions'];

  // Settings > Charge GST (boolean). Not in DEFAULT_SETTINGS on purpose: an install (or backup) with no choice saved
  // gets it ONCE from its own records (receipt.gstUsed: on if anything charged GST, so live GST shops keep GST; a
  // new install has nothing, so off), in ensureDefaults and replaceAll. After that only the user changes it.
  // Read it with gstOn(settings): a missing value (before ensureDefaults has run) counts as on, as before.
  const GST_KEY = 'gstEnabled';
  const gstOn = (settings) => !settings || settings[GST_KEY] !== false;

  // First-run welcome (js/views/welcome.js): `setupDone` is written (true) only by its Finish or Skip, so an update
  // writes nothing. Not in DEFAULT_SETTINGS or OPTIONAL_SETTINGS, and device-only (backup.js DEVICE_KEYS): never exported.
  const SETUP_KEY = 'setupDone';

  let dbPromise = null;

  function upgrade(idb, oldVersion, tx) {
    // Add a new `if (oldVersion < N)` block for each schema change; never edit earlier ones.
    if (oldVersion < 1) {
      idb.createObjectStore('settings', { keyPath: 'key' });

      const products = idb.createObjectStore('products', { keyPath: 'id', autoIncrement: true });
      products.createIndex('name', 'name');

      const customers = idb.createObjectStore('customers', { keyPath: 'id', autoIncrement: true });
      customers.createIndex('name', 'name');

      for (const name of ['receipts', 'quotes']) {
        const s = idb.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
        s.createIndex('number', 'number', { unique: true });
        s.createIndex('date', 'date');
        s.createIndex('customerId', 'customerId');
      }
    }
    // v2 (Phase 4, quotes): the quotes store already exists from v1; create it only if missing.
    // Receipts get a quoteId index (receipts converted from a quote). Existing data is untouched.
    if (oldVersion < 2) {
      if (!idb.objectStoreNames.contains('quotes')) {
        const q = idb.createObjectStore('quotes', { keyPath: 'id', autoIncrement: true });
        q.createIndex('number', 'number', { unique: true });
        q.createIndex('date', 'date');
        q.createIndex('customerId', 'customerId');
      }
      const receipts = tx.objectStore('receipts');
      if (!receipts.indexNames.contains('quoteId')) receipts.createIndex('quoteId', 'quoteId');
    }
  }

  /** Open (creating or upgrading as needed) the database called `name`. */
  function openNamed(name, onVersionChange) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, DB_VERSION);
      req.onupgradeneeded = (e) => upgrade(req.result, e.oldVersion, req.transaction);
      req.onsuccess = () => {
        const idb = req.result;
        // Another tab upgraded the schema: close so it can proceed.
        idb.onversionchange = () => { idb.close(); onVersionChange(); };
        resolve(idb);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('Database upgrade blocked: close other Toucan Bill tabs.'));
    });
  }

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = openNamed(DB_NAME, () => { dbPromise = null; })
      .catch((err) => { dbPromise = null; throw err; });
    return dbPromise;
  }

  function promisify(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  function assertStore(store) {
    if (!STORES.includes(store)) throw new Error('Unknown store: ' + store);
  }

  /** Run fn(objectStore) in a transaction; resolves with fn's request result after commit. */
  async function withStore(store, mode, fn) {
    assertStore(store);
    const idb = await open();
    const tx = idb.transaction(store, mode);
    const result = fn(tx.objectStore(store));
    const value = result instanceof IDBRequest ? promisify(result) : Promise.resolve(result);
    const [v] = await Promise.all([value, txDone(tx)]);
    return v;
  }

  // ---- Generic CRUD ----

  const get = (store, key) => withStore(store, 'readonly', (s) => s.get(key));
  const getAll = (store) => withStore(store, 'readonly', (s) => s.getAll());
  const count = (store) => withStore(store, 'readonly', (s) => s.count());
  /** Insert or update. Returns the record's key (new id for inserts). */
  const put = (store, record) => withStore(store, 'readwrite', (s) => s.put(record));
  const remove = (store, key) => withStore(store, 'readwrite', (s) => s.delete(key));
  const clear = (store) => withStore(store, 'readwrite', (s) => s.clear());

  /** All records whose `indexName` matches `query` (a value or IDBKeyRange). */
  const getAllByIndex = (store, indexName, query) =>
    withStore(store, 'readonly', (s) => s.index(indexName).getAll(query));

  /** Put records into several stores in ONE transaction: { customers: [...], products: [...] }. */
  async function putMany(byStore) {
    const names = Object.keys(byStore).filter((n) => byStore[n] && byStore[n].length);
    if (!names.length) return;
    names.forEach(assertStore);
    const idb = await open();
    const tx = idb.transaction(names, 'readwrite');
    for (const n of names) for (const r of byStore[n]) tx.objectStore(n).put(r);
    await txDone(tx);
  }

  // ---- Settings ----

  async function getSetting(key) {
    const row = await get('settings', key);
    if (row) return row.value;
    return Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)
      ? structuredClone(DEFAULT_SETTINGS[key])
      : undefined;
  }

  const setSetting = (key, value) => put('settings', { key, value });

  /** Save several settings in one transaction: { key: value, ... }. */
  async function setSettings(values) {
    const idb = await open();
    const tx = idb.transaction('settings', 'readwrite');
    const s = tx.objectStore('settings');
    for (const [key, value] of Object.entries(values)) s.put({ key, value });
    await txDone(tx);
  }

  /** All settings merged over defaults, as a plain object. */
  async function getSettings() {
    const rows = await getAll('settings');
    const out = structuredClone(DEFAULT_SETTINGS);
    for (const r of rows) out[r.key] = r.value;
    return out;
  }

  /**
   * Write any missing default settings. Safe to call on every start. The first start without a Charge GST choice
   * saves one from the records (see GST_KEY), in the same transaction; records are only read, never written.
   */
  async function ensureDefaults() {
    const idb = await open();
    const tx = idb.transaction(['settings', 'receipts', 'quotes'], 'readwrite');
    const s = tx.objectStore('settings');
    const existing = new Set(await promisify(s.getAllKeys()));
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      if (!existing.has(key)) s.put({ key, value });
    }
    if (!existing.has(GST_KEY)) {
      const [receipts, quotes] = await Promise.all([
        promisify(tx.objectStore('receipts').getAll()), promisify(tx.objectStore('quotes').getAll())]);
      s.put({ key: GST_KEY, value: receipt.gstUsed(receipts, quotes) });
    }
    await txDone(tx);
  }

  // ---- Document numbering ----

  /**
   * Atomically take the next number for 'receipt' or 'quote'.
   * Returns e.g. "INV-0001". Numbers are never reused, even if the document is later deleted.
   */
  const DOC_TYPES = {
    receipt: { store: 'receipts', prefixKey: 'receiptPrefix' },
    quote:   { store: 'quotes',   prefixKey: 'quotePrefix' },
  };

  /** Inside an open settings store: increment the counter and return the formatted number. */
  async function takeNumber(settingsStore, type) {
    const { prefixKey } = DOC_TYPES[type];
    const counterKey = 'counter_' + type;
    const [counterRow, prefixRow, padRow] = await Promise.all([
      promisify(settingsStore.get(counterKey)),
      promisify(settingsStore.get(prefixKey)),
      promisify(settingsStore.get('numberPadding')),
    ]);
    const n = (counterRow ? counterRow.value : 0) + 1;
    const prefix = prefixRow ? prefixRow.value : DEFAULT_SETTINGS[prefixKey];
    const pad = padRow ? padRow.value : DEFAULT_SETTINGS.numberPadding;
    settingsStore.put({ key: counterKey, value: n });
    return prefix + String(n).padStart(pad, '0');
  }

  function assertDocType(type) {
    if (!DOC_TYPES[type]) throw new Error('Unknown document type: ' + type);
  }

  /**
   * Atomically take the next number for 'receipt' or 'quote'.
   * Returns e.g. "INV-0001". Numbers are never reused, even if the document is later deleted.
   */
  async function nextNumber(type) {
    assertDocType(type);
    const idb = await open();
    const tx = idb.transaction('settings', 'readwrite');
    const number = await takeNumber(tx.objectStore('settings'), type);
    await txDone(tx);
    return number;
  }

  /**
   * Number and save a new receipt/quote in ONE transaction, so a failed save never burns a number.
   * An invoice (receipt.buildInvoice) is saved as a 'receipt': it takes the next number of the same INV- series,
   * is refused unless calc.validateInvoice passes, and its down payment gets its reference ("INV-0042-P1")
   * in the same transaction. Returns the saved record (with id and number).
   */
  async function saveNewDocument(type, record) {
    assertDocType(type);
    const checked = receipt.withTotals(record); // totals always recalculated from the lines; throws before any write
    const invoice = calc.isInvoice(checked);
    if (invoice) {
      if (type !== 'receipt') throw new Error('Not saved: an invoice is saved with the receipts.');
      const err = calc.validateInvoice(checked);
      if (err) throw new Error('Not saved: ' + err);
    }
    const { store } = DOC_TYPES[type];
    const idb = await open();
    const tx = idb.transaction(['settings', store], 'readwrite');
    const number = await takeNumber(tx.objectStore('settings'), type);
    const doc = { ...checked, number };
    if (invoice) doc.payments = doc.payments.map((p, i) => ({ ...p, ref: number + '-P' + (i + 1) }));
    delete doc.id;
    const id = await promisify(tx.objectStore(store).add(doc));
    await txDone(tx);
    return { ...doc, id };
  }

  // ---- Void ----

  /**
   * Mark a receipt or invoice void. Never deletes it, and its number is never reused.
   * Voiding twice keeps the first voidedAt/voidReason. An invoice also logs it in its history, with what had been
   * paid (voiding refunds nothing). Returns the updated record.
   */
  async function voidReceipt(id, reason = '', now = new Date()) {
    const idb = await open();
    const tx = idb.transaction('receipts', 'readwrite');
    const store = tx.objectStore('receipts');
    const r = await promisify(store.get(id));
    if (!r) { tx.abort(); throw new Error('Receipt not found'); }
    if (!r.voided) {
      r.voided = true;
      r.voidedAt = now.toISOString();
      r.voidReason = String(reason || '').trim();
      if (calc.isInvoice(r)) {
        r.history = [...(r.history || []), { at: r.voidedAt, action: 'voided', reason: r.voidReason, paidCents: calc.amountPaid(r) }];
      }
      store.put(r);
    }
    await txDone(tx);
    return r;
  }

  // ---- Invoices (rules in js/calc.js) ----

  /**
   * Read, change and write one invoice in ONE transaction. change(invoice) returns the new record, or throws
   * ("Not saved: ...") to refuse, which aborts with nothing written. Two quick taps queue up, so the second sees
   * the first one's payment. Returns the saved record.
   */
  async function changeInvoice(id, change) {
    const idb = await open();
    const tx = idb.transaction('receipts', 'readwrite');
    const done = txDone(tx);
    const store = tx.objectStore('receipts');
    let inv, next;
    try {
      inv = await promisify(store.get(id));
      if (!inv || !calc.isInvoice(inv)) throw new Error('Invoice not found');
      next = change(inv);
    } catch (err) {
      try { tx.abort(); } catch {}
      await done.catch(() => {});
      throw err;
    }
    if (next !== inv) store.put(next);
    await done;
    return next;
  }

  /** Add a payment { amountCents, method, date: 'YYYY-MM-DD', note } to invoice `id` (calc.addPayment rules). */
  const recordPayment = (id, payment, now = new Date()) => changeInvoice(id, (inv) => calc.addPayment(inv, payment, now));

  /** Take off invoice `id`'s most recent payment; it stays in the invoice's history (calc.removeLastPayment). */
  const undoLastPayment = (id, now = new Date()) => changeInvoice(id, (inv) => calc.removeLastPayment(inv, now));

  /** Take payment `ref` off invoice `id` (any one); it stays in the invoice's history (calc.removePayment). */
  const removePayment = (id, ref, now = new Date()) => changeInvoice(id, (inv) => calc.removePayment(inv, ref, now));

  /** Change invoice `id`: due date, notes and phone any time; customer and lines only while unpaid (calc.editInvoice). */
  const updateInvoice = (id, changes, now = new Date()) => changeInvoice(id, (inv) => calc.editInvoice(inv, changes, now));

  // ---- Quotes ----

  /** Throw (after aborting tx) unless quote q exists and is neither converted nor cancelled. */
  function assertQuoteActive(tx, q, action) {
    let msg = null;
    if (!q) msg = 'Quote not found';
    else if (q.receiptId || q.convertedAt) msg = 'Quote ' + q.number + ' was already converted, so it can\'t be ' + action + '.';
    else if (q.cancelledAt) msg = 'Quote ' + q.number + ' was cancelled, so it can\'t be ' + action + '.';
    if (msg) {
      try { tx.abort(); } catch {}
      throw new Error(msg);
    }
  }

  /**
   * Save an edited quote. Keeps its id and number. Refused once the quote is converted or cancelled.
   * Returns the saved record.
   */
  async function updateQuote(record) {
    record = receipt.withTotals(record); // recalculated from the lines, never trusted
    const idb = await open();
    const tx = idb.transaction('quotes', 'readwrite');
    const done = txDone(tx);
    const store = tx.objectStore('quotes');
    const existing = await promisify(store.get(record.id));
    try { assertQuoteActive(tx, existing, 'edited'); } catch (err) { await done.catch(() => {}); throw err; }
    const q = { ...record, id: existing.id, number: existing.number };
    store.put(q);
    await done;
    return q;
  }

  /** Mark a quote cancelled (sets cancelledAt). Never deletes it. Returns the updated record. */
  async function cancelQuote(id, now = new Date()) {
    const idb = await open();
    const tx = idb.transaction('quotes', 'readwrite');
    const done = txDone(tx);
    const store = tx.objectStore('quotes');
    const q = await promisify(store.get(id));
    try { assertQuoteActive(tx, q, 'cancelled'); } catch (err) { await done.catch(() => {}); throw err; }
    q.cancelledAt = now.toISOString();
    store.put(q);
    await done;
    return q;
  }

  /**
   * Save a receipt or invoice made from a quote, in ONE transaction: number and add it (with quoteId/quoteNumber),
   * and mark the quote converted (convertedAt, receiptId, receiptNumber). An invoice must pass calc.validateInvoice
   * and its down payment gets its reference ("INV-0042-P1") here too. Refused if the quote is gone, already converted
   * or cancelled. Returns the saved record.
   */
  async function saveConvertedReceipt(record, quoteId, now = new Date()) {
    record = receipt.withTotals(record); // recalculated from the lines, never trusted
    const invoice = calc.isInvoice(record);
    if (invoice) {
      const err = calc.validateInvoice(record);
      if (err) throw new Error('Not saved: ' + err);
    }
    const idb = await open();
    const tx = idb.transaction(['settings', 'receipts', 'quotes'], 'readwrite');
    const done = txDone(tx);
    const quotes = tx.objectStore('quotes');
    const q = await promisify(quotes.get(quoteId));
    try { assertQuoteActive(tx, q, 'converted'); } catch (err) { await done.catch(() => {}); throw err; }
    const number = await takeNumber(tx.objectStore('settings'), 'receipt');
    const doc = { ...record, number, quoteId: q.id, quoteNumber: q.number };
    if (invoice) doc.payments = doc.payments.map((p, i) => ({ ...p, ref: number + '-P' + (i + 1) }));
    delete doc.id;
    const id = await promisify(tx.objectStore('receipts').add(doc));
    quotes.put({ ...q, convertedAt: now.toISOString(), receiptId: id, receiptNumber: number });
    await done;
    return { ...doc, id };
  }

  // ---- Backup ----

  /**
   * First run: true when this database was never set up (no `setupDone`), has no business name and holds no
   * products, customers, receipts, invoices or quotes. Reads only. Every live shop has a name or a record, so it is false.
   */
  async function isFreshInstall() {
    const idb = await open();
    const tx = idb.transaction(STORES, 'readonly');
    const s = tx.objectStore('settings');
    const [setup, business, ...counts] = await Promise.all([
      promisify(s.get(SETUP_KEY)),
      promisify(s.get('business')),
      ...['products', 'customers', 'receipts', 'quotes'].map((name) => promisify(tx.objectStore(name).count())),
    ]);
    await txDone(tx);
    const name = business && business.value && typeof business.value.name === 'string' ? business.value.name.trim() : '';
    return !(setup && setup.value === true) && !name && counts.every((n) => n === 0);
  }

  /** Everything in the database: { settings (merged over defaults), products, customers, receipts, quotes }. */
  async function dumpAll() {
    const idb = await open();
    const tx = idb.transaction(STORES, 'readonly');
    const [settingRows, products, customers, receipts, quotes] = await Promise.all(
      STORES.map((name) => promisify(tx.objectStore(name).getAll())));
    await txDone(tx);
    const settings = structuredClone(DEFAULT_SETTINGS);
    for (const r of settingRows) settings[r.key] = r.value;
    return { settings, products, customers, receipts, quotes };
  }

  /**
   * Replace ALL data in one transaction (backup import). If anything fails (e.g. a duplicate
   * receipt number), the transaction aborts and the existing data is left exactly as it was.
   * data = { settings, counters: { receipt, quote }, products, customers, receipts, quotes, lastBackupAt }
   * Unknown setting keys are ignored; missing ones get their defaults.
   */
  async function replaceAll(data) {
    await writeAll(await open(), data);
  }

  /** replaceAll on the open connection `idb`. */
  async function writeAll(idb, data) {
    const tx = idb.transaction(STORES, 'readwrite');
    const done = txDone(tx);
    try {
      for (const name of STORES) tx.objectStore(name).clear();
      const settings = tx.objectStore('settings');
      for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        const v = Object.prototype.hasOwnProperty.call(data.settings || {}, key) ? data.settings[key] : value;
        settings.put({ key, value: v });
      }
      for (const key of OPTIONAL_SETTINGS) {
        if (Object.prototype.hasOwnProperty.call(data.settings || {}, key)) settings.put({ key, value: data.settings[key] });
      }
      // Charge GST: the file's choice, else the one-time rule on the records being imported.
      const fileGst = data.settings && data.settings[GST_KEY];
      settings.put({ key: GST_KEY, value: typeof fileGst === 'boolean' ? fileGst : receipt.gstUsed(data.receipts, data.quotes) });
      for (const type of Object.keys(DOC_TYPES)) {
        settings.put({ key: 'counter_' + type, value: (data.counters && data.counters[type]) || 0 });
      }
      settings.put({ key: 'lastBackupAt', value: data.lastBackupAt || null });
      for (const name of ['products', 'customers', 'receipts', 'quotes']) {
        const store = tx.objectStore(name);
        for (const record of data[name] || []) store.add(record);
      }
    } catch (err) {
      try { tx.abort(); } catch {}
      await done.catch(() => {});
      throw err;
    }
    await done;
  }

  // ---- Demo (Settings > Developer > Load demo data) ----

  /**
   * Fill the separate demo database with `data` (the shape replaceAll takes, from demo.build()), replacing
   * any earlier demo data in it, then switch the app to it from the next page load. Only ever writes to
   * 'resibobz-demo', never to the real database. Throws without switching if the write fails or
   * localStorage is blocked.
   */
  async function startDemo(data) {
    const idb = await openNamed(DEMO_DB_NAME, () => {});
    try {
      await writeAll(idb, data);
    } finally {
      idb.close();
    }
    localStorage.setItem(DEMO_FLAG, '1');
    try { localStorage.removeItem(TEST_FLAG); } catch {}   // the test database would win over the demo
  }

  window.db = {
    DB_NAME,
    DB_VERSION,
    DEMO_DB_NAME,
    isTestDb,
    isDemoDb,
    useRealDb,
    startDemo,
    STORES,
    DEFAULT_SETTINGS,
    OPTIONAL_SETTINGS,
    gstOn,
    SETUP_KEY,
    isFreshInstall,
    open,
    get, getAll, getAllByIndex, count, put, putMany, remove, clear,
    getSetting, setSetting, setSettings, getSettings, ensureDefaults,
    nextNumber, saveNewDocument,
    voidReceipt,
    recordPayment, undoLastPayment, removePayment, updateInvoice,
    updateQuote, cancelQuote, saveConvertedReceipt,
    dumpAll, replaceAll,
  };
})();
