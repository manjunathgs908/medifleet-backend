'use strict';
const mongoose = require('mongoose');
const Razorpay = require('razorpay');
const { Trip, Bill, HospitalInvoice } = require('../models');
const { normalisePhone, phoneSuffixQuery } = require('../utils/phone');
const { balanceOf, requireIndexes } = require('../services/payments');

const client = () => new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
const available = () => process.env.PAYMENT_LINKS_ENABLED === 'true' && !!process.env.RAZORPAY_KEY_ID && !!process.env.RAZORPAY_KEY_SECRET;
const payable = (trip, bal) => trip.status === 'completed' && bal && bal.collectiblePaise > 0 && !bal.reconcile.length;
const safeUrl = (url) => typeof url === 'string' && /^https:\/\/rzp\.io\/[A-Za-z0-9/_-]+$/.test(url);

// Authenticated history: phone comes exclusively from the signed customer JWT.
exports.history = async (req, res, next) => {
  try {
    const page = Math.max(1, Math.min(10000, parseInt(req.query.page, 10) || 1));
    const trips = await Trip.find({ patientPhone: phoneSuffixQuery(req.customerPhone) })
      .select('tripNumber patientPhone selectedType pickup dropAddress status createdAt completedAt billId')
      .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * 20).limit(21).populate('billId').lean();
    const items = trips.slice(0, 20);
    const invoices = await HospitalInvoice.find({ bills: { $in: items.map(t => t.billId?._id).filter(Boolean) } }).select('bills').lean();
    const invoiced = new Set(invoices.flatMap(i => i.bills.map(String)));
    return res.json({ success: true, hasMore: trips.length > 20, trips: items.map(t => {
      const b = t.billId;
      const bal = b ? balanceOf(b, null, { onInvoice: invoiced.has(String(b._id)) }) : null;
      return { id: t._id, tripNumber: t.tripNumber, service: t.selectedType, pickup: t.pickup?.address,
        destination: t.dropAddress, status: t.status, createdAt: t.createdAt, completedAt: t.completedAt,
        bill: b ? { number: b.billNumber, totalPaise: bal.totalPaise, outstandingPaise: bal.outstandingPaise,
          state: bal.state, canPayOnline: available() && payable(t, bal) } : null };
    }) });
  } catch (err) { next(err); }
};

exports.createLink = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, message: 'Trip not found.' });
    const trip = await Trip.findById(req.params.id).populate('billId');
    if (!trip || normalisePhone(trip.patientPhone) !== req.customerPhone) {
      return res.status(404).json({ success: false, message: 'Trip not found.' });
    }
    if (!available()) return res.status(503).json({ success: false, message: 'Online payment is not available yet. Please contact SaveLife.' });
    const bill = trip.billId;
    const bal = bill && balanceOf(bill, null, { onInvoice: !!(await HospitalInvoice.exists({ bills: bill._id })) });
    if (!payable(trip, bal)) return res.status(409).json({ success: false, message: 'This bill cannot be paid online. Refresh your bookings or contact SaveLife.' });
    await requireIndexes();
    const gateway = client();
    let link;
    if (bill.razorpayPaymentLink?.id) {
      link = await gateway.paymentLink.fetch(bill.razorpayPaymentLink.id);
    } else {
      // Durable claim: concurrent requests cannot create two payable links.
      // An ambiguous network failure deliberately stays claimed for operator
      // reconciliation; never automatically retry a possibly successful create.
      const reference = `bill_${bill._id}`;
      const claim = await Bill.updateOne({ _id: bill._id, paymentLinkCreating: { $ne: true },
        'razorpayPaymentLink.id': { $exists: false }, grandTotal: bill.grandTotal,
        paidAmount: bill.paidAmount, paymentStatus: bill.paymentStatus },
      { $set: { paymentLinkCreating: true, paymentLinkReference: reference, paymentLinkAmountPaise: bal.outstandingPaise } });
      if (claim.modifiedCount !== 1) return res.status(409).json({ success: false, message: 'Your payment link is being checked. Please refresh shortly; contact SaveLife if this continues.' });
      link = await gateway.paymentLink.create({ amount: bal.outstandingPaise, currency: 'INR', accept_partial: false,
        reference_id: reference, description: `SaveLife trip ${trip.tripNumber}`,
        expire_by: Math.floor(Date.now() / 1000) + 24 * 60 * 60,
        notify: { sms: false, email: false }, reminder_enable: false,
        notes: { billId: String(bill._id), tripId: String(trip._id) } });
      if (!link?.id || link.amount !== bal.outstandingPaise || link.currency !== 'INR' || !safeUrl(link.short_url)) {
        throw new Error('Unexpected payment link response; reconcile by saved reference before retrying');
      }
      await Bill.updateOne({ _id: bill._id }, { $set: { paymentLinkCreating: false,
        razorpayPaymentLink: { id: link.id, amountPaise: link.amount, url: link.short_url, createdAt: new Date() } } });
    }
    // Re-read after the network operation: cash could have arrived meanwhile.
    const fresh = await Bill.findById(bill._id);
    const current = balanceOf(fresh, null, { onInvoice: !!(await HospitalInvoice.exists({ bills: bill._id })) });
    if (!payable(trip, current) || link.amount !== current.outstandingPaise || link.status !== 'created' ||
        link.currency !== 'INR' || link.amount_paid > 0 || (link.expire_by && link.expire_by <= Math.floor(Date.now() / 1000))) {
      if (link.status === 'created' && (!payable(trip, current) || link.amount !== current.outstandingPaise)) {
        await gateway.paymentLink.cancel(link.id);
      }
      return res.status(409).json({ success: false, message: 'This payment link is no longer payable. Refresh your bookings or contact SaveLife.' });
    }
    if (!safeUrl(link.short_url)) throw new Error('Invalid payment URL');
    return res.json({ success: true, url: link.short_url, amountPaise: link.amount });
  } catch (err) {
    if (err?.notReady) return res.status(503).json({ success: false, message: 'Online payment is temporarily unavailable. Please try again later.' });
    next(err);
  }
};
