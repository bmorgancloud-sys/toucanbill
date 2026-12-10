/*
 * views/statements.js: who owes money (#/statements), opened from the Customers tab. One row per customer with a
 * balance (calc.customerBalances: open, non-void invoices grouped by phone first, then name; most overdue first):
 * the balance, how many days the oldest overdue invoice is late (or the next due date), the open invoices, and Send,
 * which opens that customer's statement (#/statement/<id>/send: This month, scrolled to Share PDF).
 * A balance typed on invoices with no saved customer offers "Add to customers" first (a statement is for a saved
 * customer); it saves the name and phone from the invoices, then opens the statement.
 */
(function () {
  'use strict';
  const { h, empty, toast } = ui;
  const fmt = (c) => money.formatCents(c);
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

  /** The saved customer a balance group belongs to (matched like "Owes $X"), or null. */
  function savedFor(g, customers, groups) {
    return customers.find((c) => calc.balanceFor(c, groups) === g) || null;
  }

  function lateText(g) {
    if (g.daysOverdue) return 'Oldest ' + plural(g.daysOverdue, 'day') + ' overdue';
    const next = g.invoices[0];
    return next ? 'Not yet due · next due ' + receipt.formatDay(next.dueDate) : '';
  }

  async function addAndOpen(g, btn) {
    if (btn.disabled) return;   // double tap
    btn.disabled = true;
    const now = new Date().toISOString();
    let id;
    try {
      id = await db.put('customers', { name: g.name, phone: g.phone || '', email: '', address: '', tin: '', createdAt: now, updatedAt: now });
    } catch (err) {
      safety.notSaved(err);
      btn.disabled = false;
      return;
    }
    toast(g.name + ' added to customers');
    location.hash = '#/statement/' + id + '/send';
  }

  async function render({ el }) {
    const [records, customers] = await Promise.all([db.getAll('receipts'), db.getAll('customers')]);
    const groups = calc.customerBalances(records, new Date(), { customers });
    if (!groups.length) {
      el.append(empty('Nobody owes you money right now. Invoices with a balance show here.'),
        h('a', { class: 'btn btn-secondary btn-block', href: '#/customers' }, 'Back to customers'));
      return;
    }
    const total = groups.reduce((n, g) => n + g.owedCents, 0);
    const overdue = groups.reduce((n, g) => n + g.overdueCents, 0);
    el.append(
      h('p', { class: 'list-summary' }, plural(groups.length, 'customer') + ' owe ' + fmt(total)
        + (overdue ? ' (' + fmt(overdue) + ' overdue)' : '') + '. Most overdue first.'),
      h('ul', { class: 'list statements-list' }, groups.map((g) => {
        const saved = savedFor(g, customers, groups);
        let action;
        if (saved) {
          action = h('a', { class: 'btn btn-small statements-send', href: '#/statement/' + saved.id + '/send',
            'aria-label': 'Send statement to ' + g.name }, 'Send');
        } else {
          action = h('button', { type: 'button', class: 'btn btn-small btn-secondary statements-add' }, 'Add to customers');
          action.addEventListener('click', () => addAndOpen(g, action));
        }
        return h('li', { class: 'list-row statements-row' + (g.daysOverdue ? ' is-overdue' : '') },
          h('span', { class: 'list-main' },
            h('span', { class: 'list-title' }, h('span', { class: 'list-title-text' }, g.name || 'Customer')),
            h('span', { class: 'list-sub statements-late' }, lateText(g)),
            h('span', { class: 'list-sub' }, plural(g.count, 'open invoice') + (g.phone ? '' : ' · no phone'))),
          h('span', { class: 'statements-end' },
            h('span', { class: 'list-amount' }, fmt(g.owedCents)),
            action));
      })));
  }

  (window.Views = window.Views || {}).statements = { render };
})();
