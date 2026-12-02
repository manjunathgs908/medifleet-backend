'use strict';
const { Bill } = require('../models');
const Payment = require('../models/Payment');
const { applyProviderPayment, noteProviderIssue } = require('./payments');

// Called only after the raw-body webhook HMAC has been verified.
module.exports = async function handlePaymentLink(event) {
  const link = event.payload?.payment_link?.entity || {};
  const payment = event.payload?.payment?.entity || {};
  if (typeof payment.id !== 'string' || !payment.id) throw new Error('Payment-link webhook lacks a payment id');
  const issue = (reason, bill) => noteProviderIssue({ paymentId: payment.id, orderId: payment.order_id,
    reason, amount: payment.amount, currency: payment.currency, bill: bill?._id, detail: { linkId: link.id } });
  if (typeof link.id !== 'string' || typeof link.reference_id !== 'string') {
    await issue('invalid_payment_link'); return;
  }
  const bill = await Bill.findOne({ paymentLinkReference: link.reference_id });
  if (!bill || (bill.razorpayPaymentLink?.id && bill.razorpayPaymentLink.id !== link.id)) {
    await issue('unknown_payment_link'); return;
  }
  // The saved reference also recovers callbacks after a create succeeded at
  // Razorpay but its response or our subsequent database write was lost.
  if (link.status !== 'paid' || payment.status !== 'captured' || payment.captured !== true ||
      !payment.order_id || payment.order_id !== link.order_id || link.accept_partial !== false) {
    await issue('invalid_payment_link', bill); return;
  }
  if (link.currency !== 'INR' || payment.currency !== 'INR') {
    await issue('currency', bill); return;
  }
  if (!Number.isSafeInteger(payment.amount) || payment.amount <= 0 ||
      payment.amount !== link.amount_paid || link.amount !== payment.amount ||
      link.amount !== bill.paymentLinkAmountPaise) {
    await issue('payment_link_amount_mismatch', bill); return;
  }
  await applyProviderPayment(bill, { paymentId: payment.id, orderId: payment.order_id,
    amountPaise: payment.amount, orderAmountPaise: bill.paymentLinkAmountPaise,
    capturedAt: Number.isInteger(payment.created_at) ? new Date(payment.created_at * 1000) : undefined });
  // payment.captured may arrive first, before the link event supplies the
  // verified bill association. Close only that specific unmatched notice.
  await Payment.Issue.updateMany({ provider: 'razorpay', paymentId: payment.id, reason: 'unknown_order', resolvedAt: null },
    { $set: { resolvedAt: new Date(), resolution: { outcome: 'matched_to_bill', note: 'Matched by verified payment_link.paid webhook', byName: 'Razorpay webhook' } } });
};
