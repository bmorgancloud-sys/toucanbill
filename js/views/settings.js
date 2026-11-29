/*
 * views/settings.js: business details, logo, GST rate, numbering, PDF page size, footer note, invoice payment instructions,
 * Backup (export/import, js/backup.js), App (version + "Check for updates", js/update.js) and a
 * Developer card that opens the demo, a separate test shop (js/demo.js), and leaves it again.
 * #/settings/backup scrolls to the Backup card.
 */
(function () {
  'use strict';
  const { h, field, setError, toast, checkbox } = ui;

  const LOGO_MAX_W = 400;      // plenty for the PDF's logo box
  const LOGO_MAX_SIDE = 600;   // very tall images are capped too
  const LOGO_MAX_BYTES = 200 * 1024;
  const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

  /** Decoded size of a base64 data URL, in bytes. */
  const logoBytes = (dataUrl) => Math.floor((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4);

  /** Draw img scaled by `scale` and encode it as format ('PNG' | 'JPEG'). */
  function draw(img, scale, format) {
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const c2d = canvas.getContext('2d');
    // A canvas starts fully transparent; only JPEG (no alpha) gets a white backing.
    if (format === 'JPEG') { c2d.fillStyle = '#fff'; c2d.fillRect(0, 0, width, height); }
    c2d.imageSmoothingQuality = 'high';
    c2d.drawImage(img, 0, 0, width, height);
    const dataUrl = format === 'JPEG' ? canvas.toDataURL('image/jpeg', 0.88) : canvas.toDataURL('image/png');
    return { dataUrl, format, width, height };
  }

  function previewNumber(prefix, counter, pad) {
    return prefix + String(counter + 1).padStart(pad, '0');
  }

  /**
   * Read a PNG/JPG/WebP file, shrink it to at most LOGO_MAX_W wide and LOGO_MAX_SIDE tall (never
   * enlarge) and to about 200 KB at most, and return { dataUrl, format, width, height } ready for jsPDF.addImage.
   * JPEG stays JPEG (smaller). PNG and WebP become PNG, which keeps transparency
   * and is a format jsPDF can embed.
   */
  async function processLogo(file) {
    if (!LOGO_TYPES.includes(file.type)) throw new Error('Choose a PNG, JPG or WebP image.');
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('Could not read that image. Try a PNG or JPG.'));
        i.src = url;
      });
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('Could not read that image. Try a PNG or JPG.');
      const format = file.type === 'image/jpeg' ? 'JPEG' : 'PNG';
      // Fit inside LOGO_MAX_W wide and LOGO_MAX_SIDE tall (never enlarge), then shrink further until the
      // stored image is about LOGO_MAX_BYTES or less. A big photo PNG may fall back to JPEG to get there.
      let scale = Math.min(1, LOGO_MAX_W / img.naturalWidth, LOGO_MAX_SIDE / img.naturalHeight);
      let out = draw(img, scale, format);
      while (logoBytes(out.dataUrl) > LOGO_MAX_BYTES && out.width > 32) {
        scale *= 0.8;
        out = draw(img, scale, format);
      }
      if (logoBytes(out.dataUrl) > LOGO_MAX_BYTES) out = draw(img, scale, 'JPEG');
      if (logoBytes(out.dataUrl) > LOGO_MAX_BYTES) throw new Error('That image is too detailed to use as a logo. Try a simpler PNG or JPG.');
      return out;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /**
   * Backup card: export everything to a JSON file, or replace everything from one.
   * The file is fully checked before anything is written, and the import is one
   * transaction, so a bad file never changes existing data.
   */
  function backupSection(ctx, lastBackupAt) {
    const last = h('p', { class: 'field-hint' });
    const showLast = (iso) => {
      last.textContent = 'Last backup: ' + safety.daysAgo(iso) + (iso ? ' (' + receipt.formatDateTime(iso) + ')' : '');
    };
    showLast(lastBackupAt);

    const err = h('p', { class: 'field-error', hidden: true, role: 'alert' });
    const showError = (msg) => { err.textContent = msg; err.hidden = !msg; };

    const exportBtn = h('button', { type: 'button', class: 'btn btn-block' }, 'Export backup');
    exportBtn.addEventListener('click', async () => {
      showError('');
      exportBtn.disabled = true;
      try {
        showLast(await safety.exportBackup());
        toast('Backup saved to your downloads');
      } catch (e) {
        console.error(e);
        showError('Backup not saved — try again. (' + e.message + ')');
      } finally {
        exportBtn.disabled = false;
      }
    });

    const file = h('input', { type: 'file', accept: 'application/json,.json', class: 'file-input', id: 'backup-file' });
    const pick = h('label', { class: 'btn btn-secondary btn-block', for: 'backup-file' }, 'Import backup');
    file.addEventListener('change', async () => {
      const f = file.files[0];
      file.value = '';
      if (!f) return;
      showError('');
      let data;
      try {
        data = backup.parse(await f.text());
      } catch (e) {
        showError('Could not import "' + f.name + '": ' + e.message + ' Your data was not changed.');
        return;
      }
      // Safety copy first: download everything on the phone now, so a wrong file can be undone.
      try {
        const now = new Date();
        const current = await backup.collect(now);
        ui.download(new Blob([JSON.stringify(current, null, 2)], { type: 'application/json' }),
          backup.fileName(now, { demo: db.isDemoDb }).replace(/\.json$/, '-before-import.json'));
      } catch (e) {
        console.error(e);
        showError('Could not save a copy of your current data first, so nothing was imported. Your data was not changed.');
        return;
      }
      const ok = await ui.confirm(
        'Replace all data on this phone? This backup has ' + backup.summary(data) + '. ' +
        'Everything here now (receipts, products, customers, settings and logo) will be replaced. ' +
        'A copy of your current data was saved to your downloads first.',
        { okText: 'Replace all data', danger: true });
      if (!ok) return;
      try {
        await backup.restore(data);
      } catch (e) {
        console.error(e);
        showError('Import failed: ' + e.message + ' Your data was not changed.');
        return;
      }
      toast('Backup imported');
      ctx.el.replaceChildren();
      await render(ctx);
    });

    return h('section', { class: 'card', id: 'backup' },
      h('h2', null, 'Backup'),
      h('p', { class: 'backup-privacy' }, db.isDemoDb
        ? 'This is the demo: a backup here holds test data only, not your own data. Tap "Back to my data" to back that up.'
        : 'Your receipts are stored only on this device. Back up weekly.'),
      h('p', { class: 'field-hint backup-intro' },
        'Keep the backup file somewhere safe, e.g. Google Drive or WhatsApp it to yourself.'),
      h('div', { class: 'form-actions' }, exportBtn, file, pick),
      last,
      storageLine(),
      err,
      h('p', { class: 'field-hint' }, 'Importing replaces all data on this device. Unsaved changes on this screen will be lost.'));
  }

  /** "Storage: protected" (the browser won't clear it to free space) or "not protected", plus space used. */
  function storageLine() {
    const line = h('p', { class: 'field-hint storage-status' }, 'Storage: checking…');
    safety.status().then((s) => {
      let text = 'Storage: ' + (s.persisted ? 'protected' : 'not protected');
      if (s.persisted === null) text = 'Storage: not protected (this browser can\'t lock it)';
      if (s.usage != null && s.quota) text += ' · ' + safety.formatBytes(s.usage) + ' used';
      if (s.nearlyFull) text += ' · nearly full';
      line.textContent = text;
      line.classList.toggle('storage-warn', !s.persisted || s.nearlyFull);
    }, () => { line.textContent = 'Storage: unknown'; });
    return line;
  }

  /** App card: the running version (CACHE_VERSION from sw.js) and a manual update check (js/update.js). */
  function appSection() {
    const ver = h('span', { class: 'app-version' }, '…');
    appUpdate.version().then((v) => { ver.textContent = v || 'Not installed (no offline copy)'; });

    async function onCheck() {
      btn.disabled = true;
      btn.textContent = 'Checking…';
      try {
        const r = await appUpdate.check();
        if (r === 'current') toast("You're up to date");
        else if (r === 'unsupported') toast('Updates are not available in this browser');
      } catch (err) {
        console.error(err);
        toast('Could not check for updates. Are you online?');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Check for updates';
      }
    }
    const btn = h('button', { type: 'button', class: 'btn btn-secondary btn-block', onclick: onCheck }, 'Check for updates');
    return h('section', { class: 'card', id: 'app' },
      h('h2', null, 'App'),
      h('p', { class: 'app-brand' }, h('strong', null, 'Toucan Bill'), h('br'), 'Our national bird. Its bill is your receipt.'),
      h('p', { class: 'field-hint' }, 'App version: ', ver),
      btn);
  }

  /**
   * Developer card. On the real data, "Load demo data" opens the demo: a separate test shop (js/demo.js,
   * db.startDemo) that never touches this data. In the demo: "Back to my data" and "Reload demo data".
   */
  function developerSection() {
    const inDemo = db.isDemoDb;
    async function onLoadDemo() {
      const data = demo.build();
      const invoices = data.receipts.filter(calc.isInvoice).length;
      const what = `${data.products.length} test products, ${data.customers.length} test customers, ` +
        `${data.receipts.length - invoices} receipts, ${invoices} invoices (${receipt.formatDate(demo.historyStart().toISOString())} to today) ` +
        `and ${data.quotes.length} quotes`;
      const ok = await ui.confirm(inDemo
        ? `Start the demo again with fresh test data up to today: ${what}? Changes you made in the demo are replaced. Your own data is not affected.`
        : `Open the demo? It is a separate test shop with ${what}, so every screen, Stats included, has something to show. ` +
          'Your own data stays exactly as it is: tap "Back to my data" at the top to return. Unsaved changes on this screen will be lost.',
        { okText: inDemo ? 'Reload demo data' : 'Load demo data' });
      if (!ok) return;
      load.disabled = true;
      try {
        await db.startDemo(data);
      } catch (err) {
        console.error(err);
        toast('Could not open the demo: ' + (err && err.message ? err.message : err));
        load.disabled = false;
        return;
      }
      window.history.replaceState(null, '', '#/stats');
      location.reload();
    }
    const load = h('button', { type: 'button', class: 'btn btn-secondary btn-block', onclick: onLoadDemo },
      inDemo ? 'Reload demo data' : 'Load demo data');
    if (!inDemo) {
      return h('section', { class: 'card', id: 'developer' },
        h('h2', null, 'Developer'),
        load,
        h('p', { class: 'field-hint' }, 'Opens a separate demo shop full of test data, for trying the app. Your own data is not changed.'));
    }
    const back = h('button', { type: 'button', class: 'btn btn-block', onclick: () => { db.useRealDb(); location.reload(); } },
      'Back to my data');
    return h('section', { class: 'card', id: 'developer' },
      h('h2', null, 'Developer'),
      h('p', { class: 'field-hint demo-note' }, 'You are in the demo: test data only. Your own data is safe and unchanged.'),
      back,
      load,
      h('p', { class: 'field-hint' }, 'Reload demo data starts the demo again with fresh dates up to today.'));
  }

  async function render(ctx) {
    const { el } = ctx;
    const s = await db.getSettings();
    const b = s.business;
    let logo = s.logo; // pending value; saved with the form

    const name = h('input', { type: 'text', value: b.name, autocomplete: 'organization', maxlength: 100 });
    const address = h('textarea', { rows: 3, maxlength: 300 });
    address.value = b.address;
    const phone = h('input', { type: 'tel', value: b.phone, inputmode: 'tel', autocomplete: 'tel', maxlength: 40 });
    const email = h('input', { type: 'email', value: b.email, inputmode: 'email', autocomplete: 'email', maxlength: 100 });
    const tin = h('input', { type: 'text', value: b.gstTin, maxlength: 40, autocapitalize: 'characters' });

    // Logo
    const logoPreview = h('div', { class: 'logo-preview' });
    const logoFile = h('input', {
      type: 'file', accept: LOGO_TYPES.join(','), class: 'file-input', id: 'logo-file',
      'aria-describedby': 'logo-hint',
    });
    const logoPick = h('label', { class: 'btn btn-secondary', for: 'logo-file' }, 'Choose image');
    const logoRemove = h('button', { type: 'button', class: 'btn btn-danger-outline' }, 'Remove logo');
    const logoErr = h('p', { class: 'field-error', hidden: true, role: 'alert' });

    function drawLogo() {
      logoPreview.replaceChildren(logo ? h('img', { src: logo.dataUrl, alt: 'Business logo preview' }) : 'No logo');
      logoPick.textContent = logo ? 'Change image' : 'Choose image';
      logoRemove.hidden = !logo;
    }
    logoFile.addEventListener('change', async () => {
      const file = logoFile.files[0];
      logoFile.value = '';
      if (!file) return;
      logoErr.hidden = true;
      try {
        logo = await processLogo(file);
        drawLogo();
      } catch (err) {
        logoErr.textContent = err.message;
        logoErr.hidden = false;
      }
    });
    logoRemove.addEventListener('click', () => { logo = null; drawLogo(); });
    drawLogo();

    const rate = h('input', { type: 'text', inputmode: 'decimal', value: money.formatRate(s.gstRateBp), maxlength: 6 });
    // Charge GST: off hides the rate and the business TIN here (they stay saved), and makes new documents GST-free.
    const gstToggle = h('input', { type: 'checkbox', id: 'gst-enabled', checked: db.gstOn(s) });
    const gstLabel = h('span', { class: 'check-label' });
    const rateField = field('GST rate (%)', rate, { hint: 'Belize standard rate is 12.5%. Applies to new receipts only.' });
    const tinField = field('GST TIN', tin, { hint: 'Your GST registration number. Printed on every receipt.' });
    function showGst() {
      const r = money.parseRate(rate.value);
      gstLabel.textContent = 'Charge GST (' + money.formatRate(r == null ? s.gstRateBp : r) + '%)';
      rateField.hidden = tinField.hidden = !gstToggle.checked;
    }
    gstToggle.addEventListener('change', showGst);
    rate.addEventListener('input', showGst);
    const receiptPrefix = h('input', { type: 'text', value: s.receiptPrefix, maxlength: 10, autocapitalize: 'characters' });
    const quotePrefix = h('input', { type: 'text', value: s.quotePrefix, maxlength: 10, autocapitalize: 'characters' });
    const receiptPreview = h('span');
    const quotePreview = h('span');

    const footer = h('textarea', { rows: 2, maxlength: 300 });
    footer.value = s.receiptFooter;

    const autoSave = h('input', { type: 'checkbox', checked: s.autoSaveContacts !== false });

    // How customers can pay: on invoice PDFs and in WhatsApp payment reminders (an optional setting: db.OPTIONAL_SETTINGS).
    const instructions = h('textarea', { rows: 4, maxlength: 600, placeholder: 'e.g. Bank name, account name and number; E-Kyash or DigiWallet number' });
    instructions.value = s.paymentInstructions || '';

    let pageSize = pdf.PAGE_SIZES[s.pageSize] ? s.pageSize : db.DEFAULT_SETTINGS.pageSize;
    const pageSizeGroup = h('fieldset', { class: 'segmented segmented-2', 'aria-describedby': 'page-size-hint' },
      h('legend', null, 'PDF page size'),
      Object.entries(pdf.PAGE_SIZES).map(([id, p]) => [
        h('input', {
          type: 'radio', name: 'page-size', id: 'page-' + id, value: id,
          checked: pageSize === id,
          onchange: () => { pageSize = id; },
        }),
        h('label', { for: 'page-' + id }, p.label),
      ]));

    function updatePreviews() {
      receiptPreview.textContent = previewNumber(receiptPrefix.value.trim(), s.counter_receipt, s.numberPadding);
      quotePreview.textContent = previewNumber(quotePrefix.value.trim(), s.counter_quote, s.numberPadding);
    }
    receiptPrefix.addEventListener('input', updatePreviews);
    quotePrefix.addEventListener('input', updatePreviews);
    updatePreviews();
    showGst();

    async function onSubmit(e) {
      e.preventDefault();
      let ok = true;

      // GST off: the hidden rate is kept as saved, so a typo there can't block the save.
      const rateBp = gstToggle.checked ? money.parseRate(rate.value) : s.gstRateBp;
      setError(rate, rateBp == null ? 'Enter a rate from 0 to 100, e.g. 12.5' : '');
      if (rateBp == null) ok = false;

      for (const input of [receiptPrefix, quotePrefix]) {
        const v = input.value.trim();
        const msg = !v ? 'Required' : /\s/.test(v) ? 'No spaces' : '';
        setError(input, msg);
        if (msg) ok = false;
      }
      if (ok && receiptPrefix.value.trim() === quotePrefix.value.trim()) {
        setError(quotePrefix, 'Must differ from the receipt prefix');
        ok = false;
      }

      const em = email.value.trim();
      const emailBad = em && !email.checkValidity();
      setError(email, emailBad ? 'Check the email address' : '');
      if (emailBad) ok = false;

      if (!ok) {
        const firstBad = form.querySelector('[aria-invalid]');
        if (firstBad) firstBad.focus();
        return;
      }

      const saveBtn = form.querySelector('.sticky-bar button');
      if (saveBtn.disabled) return; // already saving (double tap)
      saveBtn.disabled = true;
      try {
        await db.setSettings({
          business: {
            name: name.value.trim(),
            address: address.value.trim(),
            phone: phone.value.trim(),
            email: em,
            gstTin: tin.value.trim(),
          },
          logo,
          gstRateBp: rateBp,
          gstEnabled: gstToggle.checked,
          receiptPrefix: receiptPrefix.value.trim(),
          quotePrefix: quotePrefix.value.trim(),
          receiptFooter: footer.value.trim(),
          pageSize,
          autoSaveContacts: autoSave.checked,
          paymentInstructions: instructions.value.trim(),
        });
      } catch (err) {
        safety.notSaved(err); // the form keeps everything typed
        return;
      } finally {
        saveBtn.disabled = false;
      }
      toast('Settings saved');
    }

    const form = h('form', { class: 'form', novalidate: true, onsubmit: onSubmit },
      h('section', { class: 'card' },
        h('h2', null, 'Business'),
        h('div', { class: 'field', role: 'group', 'aria-labelledby': 'logo-label' },
          h('span', { class: 'field-label', id: 'logo-label' }, 'Business logo'),
          h('div', { class: 'logo-field' },
            logoPreview,
            h('div', { class: 'logo-actions' }, logoFile, logoPick, logoRemove)),
          h('p', { class: 'field-hint', id: 'logo-hint' },
            'Optional. PNG, JPG or WebP. Printed at the top left of the PDF. Tap Save settings to keep changes.'),
          logoErr),
        field('Business name', name, { hint: 'Shown at the top of every receipt.' }),
        field('Address', address),
        field('Phone', phone),
        field('Email', email),
        tinField),
      h('section', { class: 'card', id: 'gst' },
        h('h2', null, 'GST'),
        h('label', { class: 'check', for: 'gst-enabled' }, gstToggle,
          h('span', null, gstLabel, h('span', { class: 'field-hint' }, 'Turn on if your business is GST-registered.'))),
        rateField,
        h('p', { class: 'field-hint' }, 'Changing this only affects new receipts, invoices and quotes. Saved ones keep their own GST.')),
      h('section', { class: 'card' },
        h('h2', null, 'Numbering'),
        field('Receipt prefix', receiptPrefix),
        h('p', { class: 'field-hint' }, 'Next receipt: ', receiptPreview),
        field('Quote prefix', quotePrefix),
        h('p', { class: 'field-hint' }, 'Next quote: ', quotePreview)),
      h('section', { class: 'card' },
        h('h2', null, 'Receipts'),
        h('div', { class: 'field' },
          pageSizeGroup,
          h('p', { class: 'field-hint', id: 'page-size-hint' },
            'Match the paper you print on. Applies to every PDF, including past receipts.')),
        field('Footer note', footer, { hint: 'Printed at the bottom of receipts.' }),
        checkbox('Auto-save new customers & products', autoSave,
          'When you save a receipt, add its customer and items to Customers and Products. Existing details are never overwritten.')),
      h('section', { class: 'card', id: 'invoices' },
        h('h2', null, 'Invoices'),
        field('Payment instructions', instructions, {
          hint: 'How customers can pay you. Printed on invoices and added to WhatsApp payment reminders. Leave blank to leave it off.',
        })),
      backupSection(ctx, s.lastBackupAt),
      appSection(),
      developerSection(),
      h('div', { class: 'sticky-bar' },
        h('button', { type: 'submit', class: 'btn btn-block' }, 'Save settings')));

    el.append(form);
    if (ctx.params && ctx.params[0] === 'backup') {
      requestAnimationFrame(() => document.getElementById('backup').scrollIntoView({ block: 'start' }));
    }
  }

  (window.Views = window.Views || {}).settings = { render };
})();
