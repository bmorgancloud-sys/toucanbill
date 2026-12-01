/*
 * views/welcome.js: first-run welcome (#/welcome), the same pattern as Toucan Tab's. Three steps on a fresh install:
 * business name (required to go on) → phone + address (optional) → logo (optional). "Skip setup" on every step.
 * Nothing is saved until Finish (or Skip, which saves only setupDone), and everything stays editable in Settings.
 * Step 1 also offers the demo (a separate test shop, db.startDemo) and "Restore a backup" (Settings > Backup), for a
 * client moving to a new phone.
 * app.js opens it on start when db.isFreshInstall(): the real database (not test or demo), never set up or skipped,
 * no business name and no products, customers, receipts or quotes. So no live shop ever sees it.
 */
(function () {
  'use strict';
  const { h, field, setError, toast } = ui;

  const STEPS = 3;
  let step = 1;
  let draft = null; // { name, phone, address, logo } kept between the steps

  /** Save (or only mark skipped), then go to New. Writes once, after the last step; a failure keeps the typing. */
  async function finish(button, skip) {
    if (button.disabled) return; // double tap
    button.disabled = true;
    try {
      if (skip) {
        await db.setSetting(db.SETUP_KEY, true);
      } else {
        const s = await db.getSettings(); // keep email and GST TIN as they are
        await db.setSettings({
          business: { ...s.business, name: draft.name.trim(), phone: draft.phone.trim(), address: draft.address.trim() },
          ...(draft.logo ? { logo: draft.logo } : {}),
          [db.SETUP_KEY]: true,
        });
      }
    } catch (err) {
      button.disabled = false;
      safety.notSaved(err);
      return;
    }
    step = 1;
    draft = null;
    toast(skip ? 'You can add your business details any time in Settings' : 'All set! Make your first receipt.');
    ui.replaceRoute('#/new');
  }

  /** "Just looking? Try demo data": the same demo as Settings > Developer. The real data is never touched. */
  async function openDemo(button) {
    const ok = await ui.confirm('Open the demo? It is a separate test shop full of sample receipts, invoices and quotes, ' +
      'for looking around. Nothing is saved to your own data. Tap "Back to my data" at the top to come back here.',
      { okText: 'Open demo' });
    if (!ok) return;
    button.disabled = true;
    try {
      await db.startDemo(demo.build());
    } catch (err) {
      console.error(err);
      toast('Could not open the demo: ' + (err && err.message ? err.message : err));
      button.disabled = false;
      return;
    }
    window.history.replaceState(null, '', '#/stats');
    location.reload();
  }

  async function render(ctx) {
    const { el, setTitle } = ctx;
    setTitle('Welcome');
    if (!draft) {
      const b = (await db.getSettings()).business;
      draft = { name: b.name || '', phone: b.phone || '', address: b.address || '', logo: null };
    }
    const rerender = () => render(ctx);

    const skip = h('button', { type: 'button', class: 'btn-link', id: 'welcome-skip' }, 'Skip setup');
    skip.addEventListener('click', () => finish(skip, true));
    const back = h('button', { type: 'button', class: 'btn btn-secondary', id: 'welcome-back' }, 'Back');
    back.addEventListener('click', () => { step--; rerender(); });
    const next = h('button', { type: 'submit', class: 'btn', id: step === STEPS ? 'welcome-finish' : 'welcome-next' },
      step === STEPS ? 'Finish' : 'Next');

    const progress = h('p', { class: 'welcome-step', id: 'welcome-step' }, 'Step ' + step + ' of ' + STEPS);
    const dots = h('div', { class: 'welcome-dots', 'aria-hidden': 'true' },
      [1, 2, 3].map((n) => h('span', { class: 'dot' + (n === step ? ' on' : n < step ? ' done' : '') })));
    const body = [];
    const extras = [];
    let focusEl = null;
    let check = () => true;

    if (step === 1) {
      const name = h('input', { type: 'text', id: 'welcome-name', maxlength: 100, autocomplete: 'organization',
        autocapitalize: 'words', enterkeyhint: 'next', value: draft.name, placeholder: "e.g. Kim's Nails Express" });
      name.addEventListener('input', () => { draft.name = name.value; setError(name, ''); });
      body.push(
        h('img', { class: 'welcome-logo', src: 'icons/icon-192.png', alt: '', width: 72, height: 72 }),
        h('h2', { class: 'welcome-title' }, 'Welcome to Toucan Bill'),
        h('p', { class: 'welcome-intro' }, 'Make receipts, invoices and quotes, and send them on WhatsApp. ' +
          'Three quick questions. You can change everything later in Settings.'),
        field('Business name', name, { hint: 'Shown at the top of every receipt, invoice and quote.' }));
      focusEl = name;
      check = () => {
        if (!name.value.trim()) { setError(name, 'Type your business name, or tap Skip setup'); return false; }
        return true;
      };
      const tryDemo = h('button', { type: 'button', class: 'btn-link', id: 'welcome-demo' }, 'Just looking? Try demo data');
      tryDemo.addEventListener('click', () => openDemo(tryDemo));
      const restore = h('a', { class: 'btn-link', id: 'welcome-restore', href: '#/settings/backup' },
        'Moving from another phone? Restore a backup');
      extras.push(h('p', { class: 'welcome-skip' }, tryDemo), h('p', { class: 'welcome-skip' }, restore));
    } else if (step === 2) {
      const phone = h('input', { type: 'tel', id: 'welcome-phone', inputmode: 'tel', maxlength: 40, autocomplete: 'tel',
        enterkeyhint: 'next', value: draft.phone, placeholder: 'e.g. 622-1234' });
      phone.addEventListener('input', () => { draft.phone = phone.value; });
      const address = h('textarea', { id: 'welcome-address', rows: 3, maxlength: 300, autocomplete: 'street-address',
        placeholder: 'e.g. 12 Hummingbird Hwy, Belmopan' });
      address.value = draft.address;
      address.addEventListener('input', () => { draft.address = address.value; });
      body.push(h('h2', { class: 'welcome-title' }, 'How customers reach you'),
        h('p', { class: 'welcome-intro' }, 'Both optional. Printed under your business name on receipts, invoices and quotes.'),
        field('Phone', phone),
        field('Address', address));
      focusEl = phone;
    } else {
      const preview = h('div', { class: 'logo-preview', id: 'welcome-logo-preview' });
      const file = h('input', { type: 'file', accept: logoUtil.TYPES.join(','), class: 'file-input', id: 'welcome-logo-file',
        'aria-describedby': 'welcome-logo-hint' });
      const pick = h('label', { class: 'btn btn-secondary', for: 'welcome-logo-file' }, 'Choose image');
      const remove = h('button', { type: 'button', class: 'btn btn-danger-outline', id: 'welcome-logo-remove' }, 'Remove');
      const err = h('p', { class: 'field-error', id: 'welcome-logo-error', hidden: true, role: 'alert' });
      const drawLogo = () => {
        preview.replaceChildren(draft.logo ? h('img', { src: draft.logo.dataUrl, alt: 'Business logo preview' }) : 'No logo');
        pick.textContent = draft.logo ? 'Change image' : 'Choose image';
        remove.hidden = !draft.logo;
      };
      file.addEventListener('change', async () => {
        const f = file.files[0];
        file.value = '';
        if (!f) return;
        err.hidden = true;
        try { draft.logo = await logoUtil.process(f); drawLogo(); } catch (e) { err.textContent = e.message; err.hidden = false; }
      });
      remove.addEventListener('click', () => { draft.logo = null; drawLogo(); });
      drawLogo();
      body.push(h('h2', { class: 'welcome-title' }, 'Your logo'),
        h('div', { class: 'field', role: 'group', 'aria-labelledby': 'welcome-logo-label' },
          h('span', { class: 'field-label', id: 'welcome-logo-label' }, 'Business logo (optional)'),
          h('div', { class: 'logo-field' }, preview, h('div', { class: 'logo-actions' }, file, pick, remove)),
          h('p', { class: 'field-hint', id: 'welcome-logo-hint' }, 'PNG, JPG or WebP. Printed at the top left of your PDFs.'),
          err),
        h('p', { class: 'welcome-note' }, 'GST-registered? Turn on Charge GST in Settings after this.'));
    }

    const form = h('form', { class: 'card form welcome', novalidate: true },
      progress, dots, body,
      h('div', { class: 'welcome-actions' }, step > 1 ? back : null, next));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!check()) return;
      if (step < STEPS) { step++; rerender(); return; }
      await finish(next, false);
    });
    el.replaceChildren(h('div', { class: 'welcome-wrap' }, form, extras, h('p', { class: 'welcome-skip' }, skip)));
    if (focusEl) setTimeout(() => focusEl.focus(), 0);
  }

  (window.Views = window.Views || {}).welcome = { render };
})();
