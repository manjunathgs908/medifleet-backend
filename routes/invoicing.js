'use strict';
// GST invoicing (Phase 1) — owner only, like the rest of billing.
const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/invoicingController');
const { protect, authorize } = require('../middleware/auth');

const owner = [protect, authorize('owner')];

router.get ('/settings',        ...owner, ctrl.getSettings);
router.put ('/settings',        ...owner, ctrl.updateSettings);
// Where a series starts this year (e.g. after Vyapar's last number) —
// only before it has used a number.
router.put ('/settings/series', ...owner, ctrl.setSeriesStart);
// Continue the tax-invoice series from a number: deletes the CRM's unpaid
// numbers below it (duplicates of Vyapar's). Refused if any tax invoice has
// a payment; needs the typed word DELETE. Preview first (GET changes nothing).
router.get ('/settings/series/restart',  ...owner, ctrl.previewRestartTaxSeries);
router.post('/settings/series/restart',  ...owner, ctrl.restartTaxSeries);

router.get ('/parties',         ...owner, ctrl.listParties);
router.post('/parties',         ...owner, ctrl.createParty);
router.put ('/parties/:id',     ...owner, ctrl.updateParty);

router.get ('/items',           ...owner, ctrl.listItems);
router.post('/items',           ...owner, ctrl.createItem);
router.put ('/items/:id',       ...owner, ctrl.updateItem);

// Preview: the GST worked out for what is on screen; saves nothing.
router.post('/invoices/calculate', ...owner, ctrl.calculate);
// Monthly auto-bill: a draft for the chosen month from every issued invoice
// marked "Repeat monthly" (skips any already billed for that month).
router.post('/generate-monthly', ...owner, ctrl.generateMonthlyDrafts);
router.get ('/invoices',        ...owner, ctrl.listInvoices);
router.post('/invoices',        ...owner, ctrl.createInvoice);
router.get ('/invoices/:id',    ...owner, ctrl.getInvoice);
router.put ('/invoices/:id',    ...owner, ctrl.updateInvoice);      // drafts; issued keep their number
router.delete('/invoices/:id',  ...owner, ctrl.deleteDraft);        // drafts only
router.post('/invoices/:id/issue',    ...owner, ctrl.issueInvoice);
router.post('/invoices/:id/cancel',   ...owner, ctrl.cancelInvoice);
router.post('/invoices/:id/payments', ...owner, ctrl.recordPayment);
// Proforma → a NEW tax invoice (or bill of supply, if every line is exempt)
// with the next real number; the proforma is kept, marked converted, linked.
router.post('/invoices/:id/convert-to-tax-invoice', ...owner, ctrl.convertProforma);
// Permanently delete a CANCELLED tax invoice with no money received
// (preview first; the run needs DELETE). Frees its number if it was the last.
router.get ('/invoices/:id/delete-cancelled', ...owner, ctrl.previewDeleteCancelled);
router.post('/invoices/:id/delete-cancelled', ...owner, ctrl.deleteCancelledInvoice);

module.exports = router;
