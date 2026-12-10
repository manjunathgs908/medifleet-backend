'use strict';
/**
 * tests/proformaInvoice.mongo.test.js
 * ============================================================
 * Proforma invoices through the REAL invoicing router + controller on a
 * REAL, ISOLATED MongoDB (throwaway local replica set — the convert step
 * is a transaction). Skipped unless MONGO_TEST_URL is set; refuses anything
 * but localhost + medifleet_test_*.
 *
 *   MONGO_TEST_URL=mongodb://127.0.0.1:<port>/medifleet_test_proforma?replicaSet=rs0 npx jest tests/proformaInvoice.mongo.test.js
 *
 * All parties fictional (unregistered — no real GSTIN).
 * ============================================================
 */
const URL = process.env.MONGO_TEST_URL || '';
const safe = (() => {
  try {
    const u = new (require('url').URL)(URL);
    return ['127.0.0.1', 'localhost'].includes(u.hostname) && /^\/medifleet_test_[a-z0-9_]+$/.test(u.pathname);
  } catch { return false; }
})();
const maybe = URL && safe ? describe : describe.skip;
if (URL && !safe) throw new Error('MONGO_TEST_URL must be localhost and a medifleet_test_* database — refusing to run.');
process.env.JWT_SECRET = 'test-only-jwt-secret';
jest.setTimeout(120000);

maybe('Proforma invoices (real isolated MongoDB)', () => {
  let mongoose; let server; let base; let jwt;
  let User; let SalesInvoice; let DocumentCounter; let BillingSettings; let Party; let CatalogItem;
  let owner; let tele; let local; let other; let FY;
  const PROFORMA_TERMS_START = '1. This is a proforma invoice issued for approval and advance-payment purposes only.';

  beforeAll(async () => {
    mongoose = require('mongoose');
    await mongoose.connect(URL, { heartbeatFrequencyMS: 3600e3 });
    await mongoose.connection.dropDatabase();
    const express = require('express');
    jwt = require('jsonwebtoken');
    ({ User } = require('../models'));
    ({ SalesInvoice, DocumentCounter, BillingSettings, Party, CatalogItem } = require('../models/Invoicing'));
    await Promise.all([User, SalesInvoice, DocumentCounter, BillingSettings, Party, CatalogItem].map((M) => M.init()));
    FY = require('../services/gst').financialYear(new Date());
    owner = await User.create({ name: 'Owner (test)', role: 'owner', phone: '9000000012', password: 'x-test-only', isActive: true });
    tele = await User.create({ name: 'Telecaller (test)', role: 'telecaller', phone: '9000000011', password: 'x-test-only', isActive: true });
    const app = express();
    app.use(express.json());
    app.use('/api/invoicing', require('../routes/invoicing'));
    app.use((err, _req, res, _next) => res.status(500).json({ message: err.message }));
    await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => { if (server) await new Promise((r) => server.close(r)); await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  beforeEach(async () => {
    await Promise.all([SalesInvoice, DocumentCounter, BillingSettings, Party].map((M) => M.collection.deleteMany({})));
    local = await Party.create({ name: 'Fictional Hospital Bengaluru', kind: 'unregistered', stateCode: '29' });
    other = await Party.create({ name: 'Fictional Clinic Pune', kind: 'unregistered', stateCode: '27' });
  });

  const tok = (u) => jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET);
  async function call(method, path, body, user = owner) {
    const res = await fetch(base + `/api/invoicing${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok(user)}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  }
  const taxLine = (over = {}) => ({ name: 'BLS ambulance — monthly hire', code: '999315', unit: 'Month', qty: '1', rate: '64000', taxType: 'taxable', gstRate: 18, ...over });
  const exemptLine = (over = {}) => ({ name: 'Patient transport (exempt)', code: '999315', unit: 'Trip', qty: '2', rate: '2500', taxType: 'exempt', gstRate: 0, ...over });
  const create = (body) => call('POST', '/invoices', { party: String(local._id), lines: [taxLine()], ...body });
  async function issued(body) {
    const c = await create(body);
    expect(c.status).toBe(201);
    const i = await call('POST', `/invoices/${c.json.invoice._id}/issue`, { rev: c.json.invoice.rev });
    expect(i.status).toBe(200);
    return i.json.invoice;
  }
  const counter = async (key) => (await DocumentCounter.findById(key).lean())?.seq ?? null;

  test('a proforma: same GST maths as a tax invoice; no number as a draft; PI/<FY>/1 when issued, status sent', async () => {
    const pf = await create({ docType: 'proforma', lines: [taxLine({ discount: '1000' })] });
    expect(pf.status).toBe(201);
    expect(pf.json.invoice).toMatchObject({ docType: 'proforma', status: 'draft' });
    expect(pf.json.invoice.number).toBeUndefined();
    const ti = await call('POST', '/invoices/calculate', { party: String(local._id), lines: [taxLine({ discount: '1000' })] });
    expect(pf.json.invoice.totals).toEqual(ti.json.invoice.totals);           // identical GST breakup
    expect(pf.json.invoice.taxSummary).toEqual(ti.json.invoice.taxSummary);
    expect(pf.json.invoice.totals).toMatchObject({ taxablePaise: 6300000, cgstPaise: 567000, sgstPaise: 567000, grandTotalPaise: 7434000 });

    const sent = await call('POST', `/invoices/${pf.json.invoice._id}/issue`, { rev: pf.json.invoice.rev });
    expect(sent.status).toBe(200);
    expect(sent.json.invoice).toMatchObject({ status: 'sent', number: `PI/${FY}/1`, fy: FY, seq: 1, docType: 'proforma' });
    expect(await counter(`proforma:${FY}`)).toBe(1);
    expect(await counter(`tax_invoice:${FY}`)).toBeNull();                    // real series untouched
    expect(await counter(`bill_of_supply:${FY}`)).toBeNull();
    const second = await issued({ docType: 'proforma' });
    expect(second.number).toBe(`PI/${FY}/2`);
  });

  test('inter-state proforma: IGST, as for a tax invoice', async () => {
    const pf = await issued({ docType: 'proforma', party: String(other._id) });
    expect(pf).toMatchObject({ supplyType: 'inter', placeOfSupply: '27' });
    expect(pf.totals).toMatchObject({ igstPaise: 1152000, cgstPaise: 0, sgstPaise: 0 });
  });

  test('kept out of money owed: party balance, payments, cash sale', async () => {
    await issued({ docType: 'proforma', paymentMode: 'cash' });
    const p = await call('GET', '/parties');
    const row = p.json.parties.find((x) => x.name === local.name);
    expect(row).toMatchObject({ billedPaise: 0, invoiceCount: 0, balancePaise: 0 });
    const pf = await SalesInvoice.findOne({ docType: 'proforma' }).lean();
    expect(pf).toMatchObject({ paymentMode: 'credit', receivedPaise: 0 });   // never a cash sale
    expect(pf.payments).toHaveLength(0);
    const pay = await call('POST', `/invoices/${pf._id}/payments`, { amount: '100', receivedOn: new Date().toISOString().slice(0, 10), mode: 'upi' });
    expect(pay.status).toBe(409);
    const list = await call('GET', '/invoices');
    expect(list.json.invoices[0]).toMatchObject({ docType: 'proforma', status: 'sent', balancePaise: null, paymentState: null });
  });

  test('list filter by document type', async () => {
    await issued({ docType: 'proforma' });
    await issued({});                                                         // tax invoice (no docType: as before)
    await issued({ lines: [exemptLine()] });                                  // bill of supply
    const by = async (t) => (await call('GET', `/invoices?docType=${t}`)).json.invoices.map((i) => i.number);
    expect(await by('proforma')).toEqual([`PI/${FY}/1`]);
    expect(await by('tax_invoice')).toEqual([`${FY}/1`]);
    expect(await by('bill_of_supply')).toEqual([`BS/${FY}/1`]);
    expect((await call('GET', '/invoices')).json.invoices).toHaveLength(3);
    expect((await call('GET', '/invoices?status=sent')).json.invoices.map((i) => i.number)).toEqual([`PI/${FY}/1`]);
  });

  test('convert: a NEW tax invoice with the next real number, copied fields, linked both ways; proforma kept', async () => {
    await BillingSettings.updateOne({ _id: 'default' }, { $set: { [`seriesStart.tax_invoice:${FY}`]: 59 } }, { upsert: true });
    const pf = await issued({
      docType: 'proforma', description: 'MONTH OF DECEMBER', terms: 'Own terms for this client.',
      serviceLocation: { siteName: 'Fictional site', address: 'Somewhere', attention: 'Mr Test' },
      lines: [taxLine({ discount: '1000' }), taxLine({ name: 'Extra km', unit: 'Km', qty: '12.5', rate: '20', gstRate: 5 })],
    });
    const r = await call('POST', `/invoices/${pf._id}/convert-to-tax-invoice`, { rev: pf.rev });
    expect(r.status).toBe(201);
    const ti = r.json.invoice;
    expect(ti).toMatchObject({ docType: 'tax_invoice', status: 'issued', number: `${FY}/59`, proformaRef: String(pf._id), proformaNumber: pf.number });
    expect(ti.totals).toEqual(pf.totals);
    expect(ti.taxSummary).toEqual(pf.taxSummary);
    expect(ti.lines.map((l) => [l.name, l.qtyMilli, l.ratePaise, l.discountPaise ?? null, l.gstRate])).toEqual(pf.lines.map((l) => [l.name, l.qtyMilli, l.ratePaise, l.discountPaise ?? null, l.gstRate]));
    expect(ti).toMatchObject({ placeOfSupply: '29', description: 'MONTH OF DECEMBER', terms: 'Own terms for this client.', serviceLocation: { siteName: 'Fictional site' }, partySnapshot: { name: local.name } });
    expect(new Date(ti.date).getTime()).toBe(require('../controllers/invoicingController')._internals.istDay(new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)).getTime());
    const after = await SalesInvoice.findById(pf._id).lean();
    expect(after).toMatchObject({ status: 'converted', convertedToNumber: `${FY}/59`, number: pf.number });
    expect(String(after.convertedToInvoiceId)).toBe(String(ti._id));
    expect(await counter(`tax_invoice:${FY}`)).toBe(59);
    expect(await counter(`proforma:${FY}`)).toBe(1);
    // Money owed now: the tax invoice only.
    const p = (await call('GET', '/parties')).json.parties.find((x) => x.name === local.name);
    expect(p).toMatchObject({ invoiceCount: 1, balancePaise: ti.totals.grandTotalPaise });
    // Never twice; a converted proforma is frozen.
    const again = await call('POST', `/invoices/${pf._id}/convert-to-tax-invoice`, { rev: after.rev });
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ reason: 'already_converted', convertedToNumber: `${FY}/59` });
    expect((await call('PUT', `/invoices/${pf._id}`, { rev: after.rev, lines: [taxLine()] })).status).toBe(409);
    expect((await call('POST', `/invoices/${pf._id}/cancel`, { reason: 'test cancel' })).status).toBe(409);
    expect(await SalesInvoice.countDocuments({})).toBe(2);
  });

  test('convert with a chosen date; a future date or a date before the last tax invoice is refused; stale rev refused', async () => {
    const pf = await issued({ docType: 'proforma' });
    const future = new Date(Date.now() + 5.5 * 3600e3 + 3 * 86400e3).toISOString().slice(0, 10);
    const f = await call('POST', `/invoices/${pf._id}/convert-to-tax-invoice`, { rev: pf.rev, date: future });
    expect(f.status).toBe(400);
    expect(f.json.message).toMatch(/future/);
    expect((await call('POST', `/invoices/${pf._id}/convert-to-tax-invoice`, { rev: pf.rev + 7 })).status).toBe(409);
    await issued({});                                                         // a tax invoice dated today
    const yesterday = new Date(Date.now() + 5.5 * 3600e3 - 86400e3).toISOString().slice(0, 10);
    const early = await call('POST', `/invoices/${pf._id}/convert-to-tax-invoice`, { rev: pf.rev, date: yesterday });
    expect(early.status).toBe(400);
    expect(early.json.message).toMatch(/number order/);
    expect((await SalesInvoice.findById(pf._id).lean()).status).toBe('sent'); // nothing changed
    expect(await counter(`tax_invoice:${FY}`)).toBe(1);                       // no number used up
  });

  test('an all-exempt proforma converts to a bill of supply (BS/ series)', async () => {
    const pf = await issued({ docType: 'proforma', lines: [exemptLine()] });
    const r = await call('POST', `/invoices/${pf._id}/convert-to-tax-invoice`, { rev: pf.rev });
    expect(r.status).toBe(201);
    expect(r.json.invoice).toMatchObject({ docType: 'bill_of_supply', number: `BS/${FY}/1` });
    expect(r.json.message).toMatch(/bill of supply/);
    expect(await counter(`tax_invoice:${FY}`)).toBeNull();
  });

  test('a draft proforma can be converted too (it never gets a PI number)', async () => {
    const pf = (await create({ docType: 'proforma' })).json.invoice;
    const r = await call('POST', `/invoices/${pf._id}/convert-to-tax-invoice`, { rev: pf.rev });
    expect(r.status).toBe(201);
    expect(r.json.invoice.number).toBe(`${FY}/1`);
    const after = await SalesInvoice.findById(pf._id).lean();
    expect(after.status).toBe('converted');
    expect(after.number).toBeUndefined();
    expect(await counter(`proforma:${FY}`)).toBeNull();
  });

  test('only proformas convert; tax invoice unchanged by the feature', async () => {
    const ti = await issued({});
    expect(ti).toMatchObject({ docType: 'tax_invoice', status: 'issued', number: `${FY}/1` });
    expect((await call('POST', `/invoices/${ti._id}/convert-to-tax-invoice`, { rev: ti.rev })).status).toBe(409);
    // An issued tax invoice cannot become a proforma.
    const e = await call('PUT', `/invoices/${ti._id}`, { rev: ti.rev, docType: 'proforma', lines: [taxLine()] });
    expect(e.status).toBe(400);
    expect(e.json.message).toMatch(/cannot become a proforma/);
  });

  test('chosen Tax invoice / Bill of supply must match the lines (saving refused); no choice = as before', async () => {
    const bad1 = await create({ docType: 'tax_invoice', lines: [exemptLine()] });
    expect(bad1.status).toBe(400);
    expect(bad1.json).toMatchObject({ reason: 'doc_type_conflict' });
    expect(bad1.json.message).toMatch(/must be a bill of supply/);
    const bad2 = await create({ docType: 'bill_of_supply', lines: [taxLine()] });
    expect(bad2.status).toBe(400);
    expect(bad2.json.message).toMatch(/must be a tax invoice/);
    const calc = await call('POST', '/invoices/calculate', { party: String(local._id), docType: 'tax_invoice', lines: [exemptLine()] });
    expect(calc.status).toBe(200);
    expect(calc.json.problems.join(' ')).toMatch(/must be a bill of supply/);
    expect(calc.json.linesMake).toBe('bill_of_supply');
    expect((await create({ docType: 'bill_of_supply', lines: [exemptLine()] })).status).toBe(201);
    expect((await create({ lines: [exemptLine()] })).json.invoice.docType).toBe('bill_of_supply');
  });

  test('a draft can switch between invoice and proforma; a sent proforma is edited in place and stays a proforma', async () => {
    const d = (await create({})).json.invoice;
    expect(d.docType).toBe('tax_invoice');
    const sw = await call('PUT', `/invoices/${d._id}`, { rev: d.rev, docType: 'proforma', lines: [taxLine()] });
    expect(sw.json.invoice.docType).toBe('proforma');
    const sent = (await call('POST', `/invoices/${d._id}/issue`, { rev: sw.json.invoice.rev })).json.invoice;
    const ed = await call('PUT', `/invoices/${d._id}`, { rev: sent.rev, docType: 'tax_invoice', lines: [taxLine({ rate: '70000' })] });
    expect(ed.status).toBe(200);
    expect(ed.json.invoice).toMatchObject({ docType: 'proforma', status: 'sent', number: sent.number });
    expect(ed.json.invoice.totals.taxablePaise).toBe(7000000);
    expect(ed.json.invoice.edits).toHaveLength(1);
  });

  test('cancel a sent proforma; its PI number stays used', async () => {
    const pf = await issued({ docType: 'proforma' });
    const c = await call('POST', `/invoices/${pf._id}/cancel`, { reason: 'customer declined' });
    expect(c.status).toBe(200);
    expect((await SalesInvoice.findById(pf._id).lean())).toMatchObject({ status: 'cancelled', number: `PI/${FY}/1` });
    expect((await issued({ docType: 'proforma' })).number).toBe(`PI/${FY}/2`);
    expect((await call('POST', `/invoices/${pf._id}/convert-to-tax-invoice`, { rev: pf.rev + 1 })).status).toBe(409);
  });

  test('print: PROFORMA title, notice and proforma terms; tax invoice print unchanged', async () => {
    const pf = await issued({ docType: 'proforma' });
    const g = await call('GET', `/invoices/${pf._id}`);
    expect(g.json.print).toMatchObject({ title: 'Proforma Invoice' });
    expect(g.json.print.notice).toBe('This is a Proforma Invoice, not a tax invoice. Not valid for input tax credit (ITC). A tax invoice will be issued after the service is rendered.');
    expect(g.json.print.terms.startsWith(PROFORMA_TERMS_START)).toBe(true);
    expect(g.json.print.terms.split('\n')).toHaveLength(6);
    // Settings' own terms never reach a proforma; they still reach tax invoices.
    await call('PUT', '/settings', { terms: 'Owner terms for tax invoices.' });
    expect((await call('GET', `/invoices/${pf._id}`)).json.print.terms.startsWith(PROFORMA_TERMS_START)).toBe(true);
    const ti = await issued({});
    const t = await call('GET', `/invoices/${ti._id}`);
    expect(t.json.print).toMatchObject({ title: 'Tax Invoice', terms: 'Owner terms for tax invoices.' });
    expect(t.json.print.notice).toBeUndefined();
  });

  test('proforma numbers can be moved at any time (not onto a used one); statutory series still locked once started', async () => {
    let s = (await call('GET', '/settings')).json;
    expect(s.proformaSeries).toMatchObject({ nextNumber: `PI/${FY}/1`, started: false, editable: true });
    expect(s.series.map((x) => x.docType)).toEqual(['tax_invoice', 'bill_of_supply']); // unchanged list
    await issued({ docType: 'proforma' });
    await issued({ docType: 'proforma' });
    expect((await call('PUT', '/settings/series', { docType: 'proforma', fy: FY, next: 2 })).status).toBe(409);
    expect((await call('PUT', '/settings/series', { docType: 'proforma', fy: FY, next: 100 })).status).toBe(200);
    expect((await issued({ docType: 'proforma' })).number).toBe(`PI/${FY}/100`);
    expect((await call('PUT', '/settings/series', { docType: 'proforma', fy: FY, next: 101 })).status).toBe(200); // down to just above the last used: fine
    s = (await call('GET', '/settings')).json;
    expect(s.proformaSeries).toMatchObject({ nextNumber: `PI/${FY}/101`, lastUsed: 100 });
    await issued({});
    expect((await call('PUT', '/settings/series', { docType: 'tax_invoice', fy: FY, next: 50 })).status).toBe(409);
  });

  test('the "continue tax-invoice series" tool ignores proformas', async () => {
    await issued({ docType: 'proforma' });
    await issued({});
    const p = await call('GET', '/settings/series/restart?next=5');
    expect(p.json.invoices.map((i) => i.number)).toEqual([`${FY}/1`]);
    expect(p.json.plan.willDelete.map((i) => i.number)).toEqual([`${FY}/1`]);
    const r = await call('POST', '/settings/series/restart', { next: 5, confirm: 'DELETE' });
    expect(r.status).toBe(200);
    expect(await SalesInvoice.countDocuments({ docType: 'proforma' })).toBe(1);
    expect(await counter(`proforma:${FY}`)).toBe(1);
  });

  test('owner only: a telecaller cannot convert', async () => {
    const pf = await issued({ docType: 'proforma' });
    expect((await call('POST', `/invoices/${pf._id}/convert-to-tax-invoice`, { rev: pf.rev }, tele)).status).toBe(403);
  });

  test('statutoryFilter (for any GSTR-1 / GST total) matches tax invoices and bills of supply only', async () => {
    await issued({ docType: 'proforma' });
    await issued({});
    await issued({ lines: [exemptLine()] });
    await create({});
    const n = await SalesInvoice.find(require('../services/gst').statutoryFilter()).distinct('number');
    expect(n.sort()).toEqual([`${FY}/1`, `BS/${FY}/1`].sort());
  });
});
