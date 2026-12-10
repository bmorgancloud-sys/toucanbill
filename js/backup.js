/*
 * backup.js: backup file format, validation, summary and counter maths.
 * The pure functions are unit-tested (tests/backup.test.js); collect()/restore() use db.js.
 *
 * Backup file (JSON), schemaVersion 4 (the app's messages call it "format"):
 * {
 *   app: "ResiboBZ", schemaVersion: 4, exportedAt: ISO string,
 *   settings: { business, logo, gstRateBp, receiptPrefix, ... },   // no counters, no lastBackupAt
 *   counters: { receipt: 12, quote: 0 },                            // last number issued (invoices share `receipt`)
 *   products: [...], customers: [...], receipts: [...], quotes: [...]   // records with their ids
 * }
 * Versions:
 *   1 (Phases 1-3): quotes and counters.quote may be missing; imported as [] and 0.
 *   2 (Phase 4): quotes is required. Quote records (js/quote.js) carry validUntil, notes and
 *     cancelledAt / convertedAt+receiptId; receipts made from a quote carry quoteId + quoteNumber.
 *   3 (invoices): `receipts` may hold invoices (kind 'invoice', dueDate, notes, payments, history; js/receipt.js),
 *     each checked with calc.validateInvoice. Records without `kind` (all of format 1 and 2) are paid receipts.
 *   4 (Charge GST setting): settings may hold gstEnabled (boolean); receipts, invoices and quotes saved with GST off
 *     carry gstOff: true (rate 0, no GST or TIN shown). A file without gstEnabled (any format) gets it on import:
 *     on if any record charged GST (receipt.gstUsed), otherwise off (db.replaceAll).
 *   5 (statements): invoice payments may use the new methods cheque, digiwallet, ekyash and other
 *     (receipt.INVOICE_PAYMENT_METHODS); an earlier format allows only cash, card and transfer. Nothing else changed.
 * Import replaces ALL data in one IndexedDB transaction (db.replaceAll), so a bad file or a
 * failure part-way leaves the existing data untouched.
 */
(function (root) {
  'use strict';

  // The file marker stays "ResiboBZ" after the rebrand to Toucan Bill: it is part of the data format,
  // so every backup ever exported (and older installs) keeps reading the same files. "Toucan Bill" is
  // also accepted, in case a later version writes it.
  const APP = 'ResiboBZ';
  const APP_NAMES = [APP, 'Toucan Bill'];
  const SCHEMA_VERSION = 5;
  const SUPPORTED_VERSIONS = [1, 2, 3, 4, 5];
  const FORMAT4_METHODS = ['cash', 'card', 'transfer'];
  const calc = typeof module !== 'undefined' && module.exports ? require('./calc.js') : root.calc;
  const COUNTER_TYPES = ['receipt', 'quote'];
  const LIST_KEYS = ['products', 'customers', 'receipts', 'quotes'];
  /** Settings that belong to this device or to the counters section, never to `settings`. setupDone: the first-run welcome. */
  const DEVICE_KEYS = ['lastBackupAt', 'counter_receipt', 'counter_quote', 'setupDone'];

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isInt = (v) => Number.isSafeInteger(v);
  const isStr = (v) => typeof v === 'string';

  /** Local date "YYYY-MM-DD". */
  function dayString(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** "toucanbill-backup-2026-11-20.json"; a backup made in the demo is "toucanbill-demo-backup-…", never mistaken for real data. */
  function fileName(now = new Date(), { demo = false } = {}) {
    return 'toucanbill-' + (demo ? 'demo-' : '') + 'backup-' + dayString(now) + '.json';
  }

  /**
   * Build the backup object from a dump: { settings (merged object), products, customers, receipts, quotes }.
   */
  function build(dump, now = new Date()) {
    const settings = {};
    for (const [k, v] of Object.entries(dump.settings || {})) {
      if (!DEVICE_KEYS.includes(k)) settings[k] = v;
    }
    const counters = {};
    for (const t of COUNTER_TYPES) counters[t] = (dump.settings && dump.settings['counter_' + t]) || 0;
    const out = { app: APP, schemaVersion: SCHEMA_VERSION, exportedAt: now.toISOString(), settings, counters };
    for (const k of LIST_KEYS) out[k] = dump[k] || [];
    return out;
  }

  /** Trailing number of "INV-0012" -> 12, or 0. */
  function numberValue(number) {
    const m = /(\d+)\s*$/.exec(String(number || ''));
    return m ? Number(m[1]) : 0;
  }

  /**
   * Counters to store after import: the higher of the file's counter and the highest
   * number among the imported documents, so a new receipt never repeats a number.
   */
  function countersFor(data) {
    const out = {};
    for (const t of COUNTER_TYPES) {
      const docs = data[t + 's'] || [];
      const highest = docs.reduce((m, d) => Math.max(m, numberValue(d.number)), 0);
      out[t] = Math.max((data.counters && data.counters[t]) || 0, highest);
    }
    return out;
  }

  // ---- Validation ----

  function fail(message) {
    throw new Error(message);
  }

  function checkSettings(s) {
    if (!isObj(s)) fail('Settings are missing.');
    if ('business' in s && !isObj(s.business)) fail('Business details are damaged.');
    if ('gstRateBp' in s && !(isInt(s.gstRateBp) && s.gstRateBp >= 0 && s.gstRateBp <= 10000)) fail('GST rate is damaged.');
    for (const k of ['receiptPrefix', 'quotePrefix']) {
      if (k in s && !(isStr(s[k]) && s[k].trim())) fail('Number prefix is damaged.');
    }
    if ('numberPadding' in s && !(isInt(s.numberPadding) && s.numberPadding >= 1 && s.numberPadding <= 10)) fail('Number padding is damaged.');
    if ('autoSaveContacts' in s && typeof s.autoSaveContacts !== 'boolean') fail('Auto-save setting is damaged.');
    if ('gstEnabled' in s && typeof s.gstEnabled !== 'boolean') fail('The Charge GST setting is damaged.');
    if ('pageSize' in s && !['letter', 'a4'].includes(s.pageSize)) fail('PDF page size is damaged.');
    if ('paymentInstructions' in s && !isStr(s.paymentInstructions)) fail('Payment instructions are damaged.');
    if ('logo' in s && s.logo !== null
      && !(isObj(s.logo) && isStr(s.logo.dataUrl) && /^data:image\/(png|jpeg);base64,/.test(s.logo.dataUrl))) {
      fail('The logo is damaged.');
    }
  }

  function checkIds(list, what) {
    const seen = new Set();
    for (const r of list) {
      if (!isObj(r)) fail('A ' + what + ' record is damaged.');
      if (!(isInt(r.id) && r.id > 0)) fail('A ' + what + ' record has no valid id.');
      if (seen.has(r.id)) fail('Two ' + what + ' records share id ' + r.id + '.');
      seen.add(r.id);
    }
  }

  function checkDocs(list, what) {
    checkIds(list, what);
    const numbers = new Set();
    for (const r of list) {
      if (!isStr(r.number) || !r.number) fail('A ' + what + ' has no number.');
      if (numbers.has(r.number)) fail('Two ' + what + 's share number ' + r.number + '.');
      numbers.add(r.number);
      if (!isStr(r.date) || isNaN(new Date(r.date))) fail(what + ' ' + r.number + ' has a damaged date.');
      if (!Array.isArray(r.lines) || !isObj(r.customer)) fail(what + ' ' + r.number + ' is damaged.');
      if ('gstOff' in r && r.gstOff !== true) fail(what + ' ' + r.number + ' is damaged.');
      for (const k of ['subtotalCents', 'gstCents', 'totalCents']) {
        if (!isInt(r[k])) fail(what + ' ' + r.number + ' has a damaged amount.');
      }
    }
  }

  /** Format 3: invoices among the receipts must pass calc.validateInvoice; earlier formats have none. */
  function checkInvoices(receipts, version) {
    for (const r of receipts) {
      if (r.kind === undefined) continue;   // a receipt, paid in full (every record in format 1 and 2 files)
      if (version < 3) fail('receipt ' + r.number + ' is an invoice, which needs a format 3 backup.');
      if (r.kind !== 'receipt' && r.kind !== 'invoice') fail('receipt ' + r.number + ' is damaged.');
      if (r.kind !== 'invoice') continue;
      const err = calc.validateInvoice(r);
      if (err) fail('Invoice ' + r.number + ': ' + err);
      for (const p of r.payments) {
        if (version < 5 && !FORMAT4_METHODS.includes(p.method)) fail('Invoice ' + r.number + ' has a payment by ' + p.method + ', which needs a format 5 backup.');
        if (!isStr(p.ref) || !p.ref.startsWith(r.number + '-P')) fail('Invoice ' + r.number + ' has a damaged payment reference.');
      }
    }
  }

  /**
   * Parse and validate backup file text. Returns the backup object or throws an Error
   * with a message fit to show the user.
   */
  function parse(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      fail('This file is not valid JSON. It may be damaged or not a backup.');
    }
    if (!isObj(data) || !APP_NAMES.includes(data.app)) fail('This is not a Toucan Bill backup file.');
    if (!SUPPORTED_VERSIONS.includes(data.schemaVersion)) {
      fail('This backup is from a different version of Toucan Bill (format ' + data.schemaVersion + ') and cannot be imported. Update the app and try again.');
    }
    if (!isStr(data.exportedAt) || isNaN(new Date(data.exportedAt))) fail('The backup date is damaged.');
    checkSettings(data.settings);
    if (!isObj(data.counters)) fail('Receipt counters are missing.');
    for (const t of COUNTER_TYPES) {
      const c = data.counters[t];
      if (c !== undefined && !(isInt(c) && c >= 0)) fail('Receipt counters are damaged.');
    }
    for (const k of ['products', 'customers', 'receipts']) {
      if (!Array.isArray(data[k])) fail('The ' + k + ' list is missing.');
    }
    if (data.schemaVersion >= 2 && !Array.isArray(data.quotes)) fail('The quotes list is missing.');
    if (data.quotes !== undefined && !Array.isArray(data.quotes)) fail('The quotes list is damaged.');
    checkIds(data.products, 'product');
    for (const p of data.products) {
      if (!isStr(p.name) || !isInt(p.priceCents)) fail('Product ' + p.id + ' is damaged.');
    }
    checkIds(data.customers, 'customer');
    for (const c of data.customers) if (!isStr(c.name)) fail('Customer ' + c.id + ' is damaged.');
    checkDocs(data.receipts, 'receipt');
    checkInvoices(data.receipts, data.schemaVersion);
    checkDocs(data.quotes || [], 'quote');
    for (const q of data.quotes || []) {
      if (q.validUntil !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(q.validUntil)) fail('quote ' + q.number + ' has a damaged valid-until date.');
    }
    // Version 1 (Phase 3) files: no quotes yet, quote counter starts at 0.
    return { ...data, quotes: data.quotes || [], counters: { quote: 0, ...data.counters } };
  }

  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  /** "12 receipts, 2 invoices, 3 quotes, 8 products, 5 customers, exported 2026-11-20" (invoices, quotes only when there are some) */
  function summary(data) {
    const quotes = (data.quotes || []).length;
    const invoices = data.receipts.filter((r) => r.kind === 'invoice').length;
    return plural(data.receipts.length - invoices, 'receipt') + ', ' + (invoices ? plural(invoices, 'invoice') + ', ' : '')
      + (quotes ? plural(quotes, 'quote') + ', ' : '')
      + plural(data.products.length, 'product') + ', '
      + plural(data.customers.length, 'customer') + ', exported ' + dayString(new Date(data.exportedAt));
  }

  // ---- Database glue (browser only) ----

  /** Read everything from IndexedDB and return the backup object. */
  async function collect(now = new Date()) {
    return build(await root.db.dumpAll(), now);
  }

  /** Replace all data with a parsed backup. Atomic: on failure nothing changes. */
  function restore(data) {
    return root.db.replaceAll({
      settings: data.settings,
      counters: countersFor(data),
      products: data.products,
      customers: data.customers,
      receipts: data.receipts,
      quotes: data.quotes || [],
      lastBackupAt: data.exportedAt,
    });
  }

  const api = { APP, SCHEMA_VERSION, SUPPORTED_VERSIONS, fileName, build, numberValue, countersFor, parse, summary, collect, restore };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.backup = api;
})(typeof window !== 'undefined' ? window : globalThis);
