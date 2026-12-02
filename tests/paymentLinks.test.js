'use strict';
const mockCreate = jest.fn();
const mockFetch = jest.fn();
const mockCancel = jest.fn();
jest.mock('razorpay', () => jest.fn(() => ({ paymentLink: { create: mockCreate, fetch: mockFetch, cancel: mockCancel } })));
jest.mock('../models', () => ({ Trip: { findById: jest.fn(), find: jest.fn() }, Bill: { updateOne: jest.fn(), findById: jest.fn(), findOne: jest.fn() }, HospitalInvoice: { exists: jest.fn(), find: jest.fn() } }));
jest.mock('../models/Payment', () => ({ Issue: { updateMany: jest.fn() }, exists: jest.fn() }));
jest.mock('../services/payments', () => ({
  ...jest.requireActual('../services/payments'), requireIndexes: jest.fn(),
  applyProviderPayment: jest.fn(), noteProviderIssue: jest.fn(),
}));
const { Trip, Bill, HospitalInvoice } = require('../models');
const Payment = require('../models/Payment');
const svc = require('../services/payments');
const { createLink, history } = require('../controllers/paymentLinkController');
const handleLink = require('../services/paymentLinkWebhook');
const { handleWebhook } = require('../controllers/paymentWebhookController');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { requireCustomer } = require('../middleware/customerAuth');
const id = '64b000000000000000000001';
let bill, trip, link;
function response() { const res = { statusCode: 200 }; res.status = c => { res.statusCode = c; return res; }; res.json = body => { res.body = body; return res; }; return res; }
async function run(req = {}) {
  const res = response();
  await createLink({ params: { id }, customerPhone: '9999999999', body: { amount: 1 }, ...req }, res, err => { throw err; });
  return res;
}
beforeEach(() => {
  jest.clearAllMocks();
  process.env.PAYMENT_LINKS_ENABLED = 'true'; process.env.RAZORPAY_KEY_ID = 'test'; process.env.RAZORPAY_KEY_SECRET = 'test'; process.env.JWT_SECRET = 'test-secret'; process.env.RAZORPAY_WEBHOOK_SECRET = 'webhook-test';
  bill = { _id: id, trip: id, grandTotal: 2100, paidAmount: 800, paymentStatus: 'partial', paymentLinkReference: `bill_${id}`, paymentLinkAmountPaise: 130000 };
  trip = { _id: id, patientPhone: '+919999999999', status: 'completed', billId: bill, tripNumber: 'TRP-1' };
  link = { id: 'plink_1', amount: 130000, amount_paid: 0, currency: 'INR', status: 'created', short_url: 'https://rzp.io/rzp/test' };
  Trip.findById.mockReturnValue({ populate: async () => trip });
  Bill.updateOne.mockResolvedValue({ modifiedCount: 1 }); Bill.findById.mockResolvedValue(bill); Bill.findOne.mockResolvedValue(bill);
  HospitalInvoice.exists.mockResolvedValue(null); svc.requireIndexes.mockResolvedValue();
  mockCreate.mockResolvedValue(link); mockFetch.mockResolvedValue(link);
});
it('charges only the server balance; disables notifications and partial payments', async () => {
  expect((await run()).body).toEqual({ success: true, url: link.short_url, amountPaise: 130000 });
  expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ amount: 130000, accept_partial: false, notify: { sms: false, email: false }, reference_id: `bill_${id}` }));
});
it.each(['paid', 'waived'])('refuses %s bill', async status => {
  bill.paymentStatus = status;
  expect((await run()).statusCode).toBe(409); expect(mockCreate).not.toHaveBeenCalled();
});
it('refuses active trips', async () => { trip.status = 'en_route'; expect((await run()).statusCode).toBe(409); });
it('refuses hospital invoices and reconciliation cases', async () => {
  HospitalInvoice.exists.mockResolvedValue({ _id: 'invoice' }); expect((await run()).statusCode).toBe(409);
  HospitalInvoice.exists.mockResolvedValue(null); bill.paidAmount = 3000; expect((await run()).statusCode).toBe(409);
  expect(mockCreate).not.toHaveBeenCalled();
});
it('requires ownership, valid id, enabled flag, and indexes', async () => {
  expect((await run({ customerPhone: '8888888888' })).statusCode).toBe(404);
  expect((await run({ params: { id: 'bad' } })).statusCode).toBe(404);
  process.env.PAYMENT_LINKS_ENABLED = 'false'; expect((await run()).statusCode).toBe(503);
  process.env.PAYMENT_LINKS_ENABLED = 'true'; svc.requireIndexes.mockRejectedValueOnce({ notReady: true }); expect((await run()).statusCode).toBe(503);
  expect(mockCreate).not.toHaveBeenCalled();
});
it('concurrent create loser cannot create a second link', async () => {
  Bill.updateOne.mockResolvedValueOnce({ modifiedCount: 0 }); expect((await run()).statusCode).toBe(409); expect(mockCreate).not.toHaveBeenCalled();
});
it('ambiguous provider failure retains the durable claim', async () => {
  mockCreate.mockRejectedValueOnce(new Error('timeout')); await expect(run()).rejects.toThrow('timeout');
  expect(Bill.updateOne).toHaveBeenCalledTimes(1);
  expect(Bill.updateOne.mock.calls[0][1].$set.paymentLinkCreating).toBe(true);
});
it('reuses an existing link and refuses expired/paid/cancelled links', async () => {
  bill.razorpayPaymentLink = { id: link.id };
  expect((await run()).statusCode).toBe(200); expect(mockCreate).not.toHaveBeenCalled();
  for (const status of ['expired', 'paid', 'cancelled']) { link.status = status; expect((await run()).statusCode).toBe(409); }
});
it('cancels stale balance link rather than returning it', async () => {
  bill.razorpayPaymentLink = { id: link.id }; link.amount = 210000;
  expect((await run()).statusCode).toBe(409); expect(mockCancel).toHaveBeenCalledWith(link.id);
});
it('checks the balance again after provider call', async () => {
  Bill.findById.mockResolvedValueOnce({ ...bill, paidAmount: 2100, paymentStatus: 'paid' });
  expect((await run()).statusCode).toBe(409); expect(mockCancel).toHaveBeenCalledWith(link.id);
});
it('rejects a non-Razorpay URL', async () => {
  link.short_url = 'https://rzp.io.evil.test/payment'; await expect(run()).rejects.toThrow('Unexpected');
});
it.each([null, { role: 'driver', phone: '9999999999' }, { role: 'customer', phone: 'x' }])('auth rejects missing or wrong-role claims %p', claims => {
  const res = response(); const next = jest.fn();
  requireCustomer({ headers: { authorization: claims ? `Bearer ${jwt.sign(claims, 'test-secret')}` : '' } }, res, next);
  expect(res.statusCode).toBe(401); expect(next).not.toHaveBeenCalled();
});
it('accepts valid customer JWT and rejects expired token', () => {
  const req = { headers: { authorization: `Bearer ${jwt.sign({ role: 'customer', phone: '+919999999999' }, 'test-secret')}` } };
  const next = jest.fn(); requireCustomer(req, response(), next); expect(req.customerPhone).toBe('9999999999'); expect(next).toHaveBeenCalled();
  req.headers.authorization = `Bearer ${jwt.sign({ role: 'customer', phone: '9999999999' }, 'test-secret', { expiresIn: -1 })}`;
  const res = response(); requireCustomer(req, res, jest.fn()); expect(res.statusCode).toBe(401);
});
it('history scopes query to authenticated phone and returns only safe bill fields', async () => {
  const chain = { select: () => chain, sort: () => chain, skip: () => chain, limit: () => chain, populate: () => chain, lean: async () => [trip] };
  Trip.find.mockReturnValue(chain); HospitalInvoice.find.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  const res = response(); await history({ query: { phone: '8888888888' }, customerPhone: '9999999999' }, res, e => { throw e; });
  expect(Trip.find).toHaveBeenCalledWith({ patientPhone: { $regex: '9999999999$' } });
  expect(res.body.trips[0].bill).toMatchObject({ outstandingPaise: 130000, canPayOnline: true });
  expect(JSON.stringify(res.body)).not.toContain('patientPhone'); expect(JSON.stringify(res.body)).not.toContain('paymentLinkReference');
});
function event() { return { event: 'payment_link.paid', payload: {
  payment_link: { entity: { ...link, reference_id: bill.paymentLinkReference, status: 'paid', amount_paid: 130000, accept_partial: false, order_id: 'order_1' } },
  payment: { entity: { id: 'pay_1', status: 'captured', captured: true, amount: 130000, currency: 'INR', order_id: 'order_1', created_at: 1700000000 } },
} }; }
it('verified link applies actual captured paise through existing idempotent receipt service', async () => {
  await handleLink(event());
  expect(svc.applyProviderPayment).toHaveBeenCalledWith(bill, expect.objectContaining({ paymentId: 'pay_1', amountPaise: 130000, orderId: 'order_1' }));
  expect(Payment.Issue.updateMany).toHaveBeenCalled();
});
it.each(['amount', 'currency', 'status', 'order_id'])('mismatched %s is held for review, not recorded', async field => {
  const e = event(); e.payload.payment.entity[field] = field === 'amount' ? 1 : 'wrong';
  await handleLink(e); expect(svc.applyProviderPayment).not.toHaveBeenCalled(); expect(svc.noteProviderIssue).toHaveBeenCalled();
});
it('rejects unknown reference and mismatched stored link id', async () => {
  Bill.findOne.mockResolvedValueOnce(null); await handleLink(event());
  bill.razorpayPaymentLink = { id: 'plink_other' }; await handleLink(event());
  expect(svc.applyProviderPayment).not.toHaveBeenCalled();
});
it('webhook rejects forged signatures and retries failed receipt writes', async () => {
  const body = event(); const rawBody = Buffer.from(JSON.stringify(body));
  const req = { body, rawBody, headers: { 'x-razorpay-signature': 'wrong' } }; const bad = response();
  await handleWebhook(req, bad); expect(bad.statusCode).toBe(400); expect(svc.applyProviderPayment).not.toHaveBeenCalled();
  req.headers['x-razorpay-signature'] = crypto.createHmac('sha256', 'webhook-test').update(rawBody).digest('hex');
  svc.applyProviderPayment.mockRejectedValueOnce(new Error('DB unavailable'));
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  const retry = response(); await handleWebhook(req, retry); expect(retry.statusCode).toBe(500); log.mockRestore();
  const ok = response(); await handleWebhook(req, ok); expect(ok.statusCode).toBe(200);
});
