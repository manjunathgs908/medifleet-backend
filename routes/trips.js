'use strict';
const express = require('express');
const router = express.Router();
const tripCtrl = require('../controllers/tripController');
const paymentCtrl = require('../controllers/paymentController');
const paymentLinkCtrl = require('../controllers/paymentLinkController');
const { requireCustomer } = require('../middleware/customerAuth');
const paymentLinkLimiter = require('express-rate-limit')({ windowMs: 60000, max: 10, standardHeaders: true, legacyHeaders: false });
const tripCallCtrl = require('../controllers/tripCallController');
const tripVoipCtrl = require('../controllers/tripVoipController');
// protectUserOrOwner on the two read routes only — a fleet Owner needs to
// see their own trips, and protect() alone cannot serve them because it
// looks subjects up in the User collection. Every other route here stays
// on protect(). See middleware/auth.js.
const { protect, protectUserOrOwner, authorize, optionalStaff, OPERATIONS } = require('../middleware/auth');

router.get('/customer-history', requireCustomer, paymentLinkCtrl.history);
router.post('/:id/payment/link', requireCustomer, paymentLinkLimiter, paymentLinkCtrl.createLink);

router.post('/send-otp',   tripCtrl.sendBookingOtp);
router.post('/verify-otp', tripCtrl.verifyBookingOtp);
router.post('/estimate', protect, tripCtrl.estimateTrip);
// Still public. optionalStaff never blocks; it only marks a CRM operator's
// booking (bookedBy) so it doesn't ring the CRM's incoming-booking alert.
router.post('/', optionalStaff, tripCtrl.createTrip);
// CRM incoming-booking alert (full-screen ring). Before '/:id'.
router.get('/incoming', protect, authorize(...OPERATIONS), tripCtrl.getIncoming);
// Token-keyed public tracking. Declared before '/:id/track' and
// before any '/:id' pattern so 'track' is never read as an id.
router.get('/track/:token', tripCtrl.trackTripByToken);
// Legacy, still used by the released SaveLife mobile app — keep.
router.get('/:id/track', tripCtrl.trackTrip);
router.put('/:id/customer-cancel', tripCtrl.customerCancelTrip);
router.put('/:id/rate', tripCtrl.rateTrip);
router.get('/:id/customer-messages',  tripCtrl.getCustomerMessages);
router.post('/:id/customer-messages', tripCtrl.postCustomerMessage);
router.get('/:id/messages',  protect, authorize('driver'), tripCtrl.getDriverMessages);
router.post('/:id/messages', protect, authorize('driver'), tripCtrl.postDriverMessage);
router.post('/:id/payment/order',  paymentCtrl.createOrder);
router.post('/:id/payment/verify', paymentCtrl.verifyPayment);
router.put('/:id/push-token', tripCtrl.registerCustomerPushToken);
// Driver <-> customer masked call (Plivo masking number). from:'driver' uses
// the driver login; from:'customer' must prove it is this trip's customer
// (trackingToken or customer-app login). Only while the trip is active.
router.post('/:id/call', tripCallCtrl.authenticate, tripCallCtrl.startCall);
// In-app (VoIP) customer -> driver call (controllers/tripVoipController.js).
// Auth: the trip's customer proves it (trackingToken in the body or the
// X-Tracking-Token header, or the customer-app login) inside each handler,
// same as /call's customer path. Only while the trip is active.
router.post('/:id/voip/session', tripVoipCtrl.session);
router.get('/:id/voip/:logId', tripVoipCtrl.status);
router.post('/:id/voip/:logId/end', tripVoipCtrl.end);
router.get('/live', protect, authorize(...OPERATIONS, 'driver'), tripCtrl.getLiveBoard);
router.get('/', protectUserOrOwner, tripCtrl.getTrips);
router.get('/:id', protectUserOrOwner, tripCtrl.getTripById);
// Ranked list to help the dispatcher choose. CRM admin only (protect),
// like the assign call it feeds.
router.get('/:id/suggested-ambulances', protect, authorize(...OPERATIONS), tripCtrl.getSuggestedAmbulances);
router.put('/:id/assign', protect, authorize(...OPERATIONS), tripCtrl.assignVehicle);
router.put('/:id/acknowledge', protect, authorize(...OPERATIONS), tripCtrl.acknowledgeIncoming);
router.put('/:id/status', protect, tripCtrl.updateStatus);
router.put('/:id/arrive-pickup', protect, tripCtrl.arrivePickup);
router.put('/:id/reached-hospital', protect, tripCtrl.arriveDrop);
router.put('/:id/start-return', protect, tripCtrl.startReturn);
router.put('/:id/verify-otp', protect, tripCtrl.verifyPickupOtp);
router.put('/:id/complete', protect, tripCtrl.completeTrip);
router.put('/:id/confirm', protect, authorize('driver'), tripCtrl.confirmTrip);
router.put('/:id/decline', protect, authorize('driver'), tripCtrl.declineTrip);
router.put('/:id/cancel', protect, authorize(...OPERATIONS), tripCtrl.cancelTrip);

module.exports = router;
