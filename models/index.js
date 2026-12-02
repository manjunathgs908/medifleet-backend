/**
 * models/index.js
 * ============================================================
 * Central export of ALL Mongoose schemas and models.
 *
 * Models defined here:
 *   1. User          â€” Staff (Owner / Driver / Telecaller)
 *                       for now, planned to come back later
 *   2. Vehicle       â€” Fleet asset with compliance documents
 *   3. Attendance    â€” Driver punch-in/out + shift record
 *   4. Hospital      â€” Tie-up hospital master + contract terms
 *   5. Lead          â€” Inbound leads from FB/Google Ads + calls
 *   6. Trip          â€” Booking lifecycle + fare computation
 *   7. Bill          â€” Auto-generated bill on trip completion
 *   8. HospitalInvoice â€” Monthly consolidated hospital invoice
 *   9. Expense       â€” All outflows (diesel, maintenance, EMIâ€¦)
 *  10. Income        â€” All inflows (trip fares, hospital credits)
 *  11. Loan          â€” Vehicle loan + EMI schedule
 *  12. SalaryRecord  â€” Computed monthly salary per driver
 *  13. ServiceLog    â€” Vehicle maintenance history
 *  14. Notification  â€” System compliance / alert notifications
 * ============================================================
 */

'use strict';

const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');
const crypto   = require('crypto');
const { maskPhone } = require('../utils/customerPhone');
const { fullPhone } = require('../utils/phoneViewer');

const { Schema } = mongoose;

// ============================================================
// 1. USER MODEL  (Owner | Driver)
// ============================================================
const userSchema = new Schema(
  {
    name: {
      type     : String,
      required : [true, 'Name is required'],
      trim     : true,
    },
    phone: {
      type     : String,
      required : [true, 'Phone number is required'],
      unique   : true,
      match    : [/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number'],
    },
    email: {
      type     : String,
      lowercase: true,
      trim     : true,
      sparse   : true, // allow multiple null values
      match    : [/\S+@\S+\.\S+/, 'Enter a valid email address'],
    },
    password: {
      type     : String,
      minlength: 6,
      select   : false, // Never returned in queries by default
    },

    // â”€â”€ RBAC Role â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    role: {
      type    : String,
      // telecaller: CRM login limited to calls — answers incoming customer
      // calls (rung with the owners on call duty) and calls customers back.
      // Every other CRM route stays owner-only.
      enum    : ['owner', 'driver', 'telecaller'],
      default : 'driver',
    },

    // â”€â”€ Driver-specific fields (only populated when role=driver)
    licenseNumber : { type: String, trim: true },
    licenseExpiry : { type: Date },
    vehicleId     : { type: Schema.Types.ObjectId, ref: 'Vehicle' }, // Assigned ambulance
    shiftType     : { type: String, enum: ['day', 'night', 'flexible'], default: 'day' },
driverType    : { type: String, enum: ['shift_driver', 'trip_driver'], default: 'shift_driver' },

    // -- Fixed corporate posting (SaveLife's own employed drivers only --
    // see User.owner) -- static property of the driver, not a schedule:
    // one shift length, one location, assigned permanently. No default on
    // shiftHours deliberately -- unset means "not yet configured for this
    // driver," which the auto-attendance write (endDuty) and the geofence
    // check both treat as "skip, don't guess," not as a 0-hour shift.
    // postingLat/postingLng are likewise left unset until an owner fills
    // them in; the geofence check skips entirely without both.
    shiftHours  : { type: Number, enum: [8, 12, 24] },
    postingName : { type: String, trim: true },
    postingLat  : { type: Number },
    postingLng  : { type: Number },

    // â”€â”€ Salary configuration (used by salary engine) â”€â”€â”€â”€â”€â”€â”€â”€â”€
    baseSalary  : { type: Number, default: 15000 },  // Fixed monthly component
    perTripBonus: { type: Number, default: 100 },    // Bonus per completed trip

    // â”€â”€ OTP & auth state â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    otp           : { type: String, select: false },
    otpExpiry     : { type: Date,   select: false },
    refreshToken  : { type: String, select: false },
    isActive      : { type: Boolean, default: true },
    lastLogin     : { type: Date },

    // CRM staff only: switched on from the CRM header to take incoming
    // customer calls. Incoming Plivo calls ring every user with this on, at
    // once, and the first to answer gets the call (controllers/
    // callController.js incoming).
    callDuty      : { type: Boolean, default: false },

    // CRM staff only, set by the owner on the Staff page: this person takes
    // calls in English. A live call transferred from the CRM rings the
    // on-duty English speakers first (callController.js transferCall).
    speaksEnglish : { type: Boolean, default: false },

    // The phone Plivo rings for this user -- click-to-call and incoming
    // calls while on call duty. Separate from `phone`, which is the login
    // number and may not be the handset they carry. Unset falls back to
    // `phone`. Customers never see it: every masked call shows them
    // PLIVO_NUMBER.
    callPhone     : {
      type    : String,
      trim    : true,
      validate: {
        validator: (v) => !v || /^[6-9]\d{9}$/.test(v),
        message  : 'Call ring number must be a 10-digit Indian mobile number.',
      },
    },

    // How incoming calls reach this user while on call duty:
    //   'phone' -- Plivo rings their call ring number (above).
    //   'app'   -- Plivo rings the CRM itself over WebRTC (Plivo Browser
    //              SDK). Only while the CRM is open and checking in
    //              (appOnlineAt); otherwise it falls back to their phone.
    callMode      : { type: String, enum: ['phone', 'app'], default: 'phone' },

    // Their own Plivo endpoint, created on first use of in-app calling.
    // The browser never gets its password -- it logs in with a short-lived
    // access token Plivo issues for this username (GET
    // /api/calls/webrtc/token). The password is kept only so the endpoint
    // stays usable by SIP login if ever needed; never sent to a client.
    plivoEndpointId      : { type: String, select: false },
    plivoEndpointUsername: { type: String, select: false },
    plivoEndpointPassword: { type: String, select: false },
    // TEMPORARY diagnostic: the last check of this endpoint against Plivo's
    // own record (lengths and flags only, no secrets).
    plivoEndpointCheck   : { type: Schema.Types.Mixed, select: false },

    // Last check-in from an open, registered CRM tab. Server time.
    appOnlineAt   : { type: Date },

    // â”€â”€ Driver current availability (synced from mobile app) â”€â”€
    availability  : {
      status   : { type: String, enum: ['available', 'on_trip', 'offline'], default: 'offline' },
      updatedAt: { type: Date,   default: Date.now },
      lat      : { type: Number },
      lng      : { type: Number },
      accuracy : { type: Number }, // meters -- horizontal accuracy of the last lat/lng fix, from expo-location

      // -- Geofence excursion tracking (see authController.updateLocation) --
      // outsidePostingSince is set the moment a ping first lands >150m
      // from postingLat/postingLng, cleared the moment a ping lands back
      // within it (or the driver goes on_trip -- see updateLocation).
      // leftPostingEventWritten distinguishes "still within the
      // 10-minute grace window" from "already recorded a LEFT_POSTING
      // for this excursion" -- without it, every ping past the
      // 10-minute mark would write a duplicate event.
      outsidePostingSince    : { type: Date },
      leftPostingEventWritten: { type: Boolean, default: false },
    },

    profileImage : { type: String }, // Cloudinary URL

    // ────────────────────────────────────────────────────────────
    // Employee ID + PIN login (Phase 2 of the driver-auth redesign)
    // All optional/additive — existing users are unaffected until an
    // owner explicitly runs them through createDriverAccount(). The
    // existing phone+password (loginPassword) and OTP flows are
    // untouched and keep working exactly as before.
    // ────────────────────────────────────────────────────────────
    employeeId: { type: String, unique: true, sparse: true, trim: true },
    pin       : { type: String, select: false }, // bcrypt-hashed, same pattern as password

    pinChangeRequired: { type: Boolean, default: true }, // forces a PIN change on first login

    approvalStatus: {
      type   : String,
      enum   : ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
    rejectionReason: { type: String }, // set by rejectDriver; cleared on approve or re-submission

    deviceId: { type: String, trim: true }, // bound device identifier — set on first successful PIN login

    // Not in the original field list, but required to persist
    // createDriverAccount()'s assignedAmbulanceId — refs the new
    // Phase 1 Ambulance model (models/Ambulance.js), not the legacy
    // Vehicle model. Optional/additive. Superseded for day-to-day duty by
    // the flexible ambulance picker (Phase 4) — a driver is no longer
    // fixed to this one ambulance, it's just an optional default.
    assignedAmbulanceId: { type: Schema.Types.ObjectId, ref: 'Ambulance' },

    // Which Owner (Phase 1 fleet-Owner model) this driver belongs to —
    // set by createDriverAccount (the authenticated Owner creating them).
    // Unset = today's pre-Phase-4 single-tenant reality (drivers created
    // before this field existed) — getAvailableAmbulances falls back to
    // platform-wide when this is unset, rather than showing nothing.
    owner: { type: Schema.Types.ObjectId, ref: 'Owner' },

    // Marks this driver User as the auto-created shadow identity an Owner
    // uses to drive their own fleet (ownerController.actAsDriver) — a
    // small operator who is both owner and driver, without a separate
    // employee account. Pure descriptive/audit flag: no existing
    // driver-flow gate (approval, start-duty, logout-safety, location)
    // checks it — it's approved at creation time instead, so every
    // existing endpoint treats it as a completely normal driver.
    isOwnerSelf: { type: Boolean, default: false },

    driverDocuments: {
      dl     : { url: String, publicId: String, number: String, expiryDate: Date, uploadedAt: Date },
      aadhaar: { url: String, publicId: String, number: String, expiryDate: Date, uploadedAt: Date },
      photo  : { url: String, publicId: String, uploadedAt: Date },
    },

    // ── Customer-facing rating (driver-scoped) ──────────────────
    // Denormalized running totals rather than a separate Rating
    // collection — there is exactly one rating per trip, submitted via
    // Trip.rating (see tripSchema below), and this is the only place an
    // average needs to be read from. $inc'd atomically on submission
    // (tripController.rateTrip) so trackTrip's public/polled response
    // never needs an aggregation query. ratingAvg = ratingSum/ratingCount,
    // computed at read time, not stored.
    ratingSum  : { type: Number, default: 0 },
    ratingCount: { type: Number, default: 0 },
    // Completed-trip counter, independent of ratingCount — a driver can
    // complete a trip nobody rated. Incremented in completeTrip.
    completedTripsCount: { type: Number, default: 0 },

    // Expo push token — piggybacked onto the existing PUT /driver-auth/
    // location call (already fires every ~10s while on duty) rather
    // than a separate registration endpoint. See utils/pushService.js.
    pushToken: { type: String },

    // Raw FCM device token — Phase 1 of the full-screen incoming-trip card.
    // Deliberately separate from pushToken (different delivery pipeline:
    // direct FCM, for a planned full-screen-intent send path, not Expo's
    // push relay). Additive only — nothing reads this yet; sendPush/
    // utils/pushService.js is untouched and still uses pushToken alone.
    fcmToken: { type: String },
  },
  { timestamps: true }
);

// â”€â”€ Hash password before save â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
userSchema.pre('save', async function (next) {
  if (!this.isModified('password') || !this.password) return next();
  const salt    = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

// â”€â”€ Hash PIN before save (Phase 2 â€” same pattern as password, own hook) â”€â”€
userSchema.pre('save', async function (next) {
  if (!this.isModified('pin') || !this.pin) return next();
  const salt = await bcrypt.genSalt(12);
  this.pin   = await bcrypt.hash(this.pin, salt);
  next();
});

// â”€â”€ Instance method: compare password â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
userSchema.methods.comparePassword = async function (candidate) {
  return bcrypt.compare(candidate, this.password);
};

// â”€â”€ Instance method: compare PIN (Phase 2) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
userSchema.methods.comparePin = async function (candidate) {
  return bcrypt.compare(candidate, this.pin);
};

// â”€â”€ Instance method: check if OTP is valid â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Kept for anything still calling it. Expiry only — it does NOT count attempts
// and never did, which is why login now goes through checkOtp() below.
userSchema.methods.isOtpValid = function (otp) {
  return this.otp === otp && this.otpExpiry > Date.now();
};

// Adds otpAttempts plus checkOtp()/clearOtp(). One definition of "is this code
// acceptable", shared with Owner — see utils/otp.js.
require('../utils/otp').applyOtpMethods(userSchema);

const User = mongoose.model('User', userSchema);


// ============================================================
// 2. VEHICLE MODEL
// ============================================================
const vehicleSchema = new Schema(
  {
    registrationNumber: {
      type     : String,
      required : true,
      unique   : true,
      uppercase: true,
      trim     : true,
    },
    model        : { type: String, required: true, trim: true }, // e.g. "Force Traveller ALS"
    type         : { type: String, enum: ['ALS', 'BLS', 'Patient_Transport'], default: 'BLS' },
    assignedDriver: { type: Schema.Types.ObjectId, ref: 'User' },
    status        : {
      type    : String,
      enum    : ['available', 'on_trip', 'offline', 'maintenance'],
      default : 'offline',
    },

    // â”€â”€ GPS â€” updated via driver app WebSocket / REST â”€â”€â”€â”€â”€â”€â”€â”€â”€
    gps: {
      lat      : { type: Number },
      lng      : { type: Number },
      updatedAt: { type: Date },
    },

    odometer: { type: Number, default: 0 }, // km
    fuelType : { type: String, enum: ['diesel', 'petrol', 'cng', 'electric'], default: 'diesel' },

    // â”€â”€ Compliance Documents â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Each sub-document has expiry date + alert tracking fields
    documents: {
      insurance: {
        number    : String,
        issueDate : Date,
        expiryDate: { type: Date, index: true }, // Indexed for expiry queries
        fileUrl   : String, // Cloudinary PDF/image URL
        alertSent : { type: Boolean, default: false }, // 15-day alert flag
        alertSentAt: Date,
      },
      fitnessCertificate: {
        number    : String,
        issueDate : Date,
        expiryDate: { type: Date, index: true },
        fileUrl   : String,
        alertSent : { type: Boolean, default: false },
        alertSentAt: Date,
      },
      rtoPermit: {
        number    : String,
        issueDate : Date,
        expiryDate: { type: Date, index: true },
        fileUrl   : String,
        alertSent : { type: Boolean, default: false },
        alertSentAt: Date,
      },
      pucCertificate: {
        number    : String,
        issueDate : Date,
        expiryDate: { type: Date, index: true },
        fileUrl   : String,
        alertSent : { type: Boolean, default: false },
        alertSentAt: Date,
      },
    },

    // â”€â”€ Loan reference â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    loanId: { type: Schema.Types.ObjectId, ref: 'Loan' },

    notes    : { type: String },
    isActive : { type: Boolean, default: true },
  },
  { timestamps: true }
);

// Virtual: list of documents expiring within N days
vehicleSchema.methods.getExpiringDocuments = function (withinDays = 15) {
  const threshold = new Date();
  threshold.setDate(threshold.getDate() + withinDays);
  const docs = [];
  const types = ['insurance', 'fitnessCertificate', 'rtoPermit', 'pucCertificate'];
  types.forEach(type => {
    const doc = this.documents[type];
    if (doc && doc.expiryDate && doc.expiryDate <= threshold) {
      docs.push({ type, expiryDate: doc.expiryDate, daysLeft: Math.ceil((doc.expiryDate - Date.now()) / 86400000) });
    }
  });
  return docs;
};

const Vehicle = mongoose.model('Vehicle', vehicleSchema);


// ============================================================
// 3. ATTENDANCE MODEL
// ============================================================
const attendanceSchema = new Schema(
  {
    driver: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    date  : { type: Date, required: true }, // Store as YYYY-MM-DD 00:00:00 UTC

    shift : { type: String, enum: ['day', 'night'], required: true },

    clockIn : { type: Date },
    clockOut: { type: Date },

    // Computed duration in minutes (set on clock-out)
    durationMinutes: { type: Number },

    status: {
      type   : String,
      enum   : ['present', 'absent', 'half_day', 'leave', 'holiday'],
      default: 'absent',
    },

    // Pre-shift mandatory checklist â€” vehicle must pass before driver goes Available
    shiftChecklist: {
      oxygenLevelPct  : { type: Number },      // Must be >= 80 to unlock Available status
      kitComplete     : { type: Boolean },
      vehicleOk       : { type: Boolean },
      notes           : { type: String },
      submittedAt     : { type: Date },
      passed          : { type: Boolean, default: false },
    },

    location: {                                // Geolocation at clock-in
      lat: Number,
      lng: Number,
    },
  },
  { timestamps: true }
);

// Compound index: one record per driver per date
attendanceSchema.index({ driver: 1, date: 1 }, { unique: true });

// Auto-compute duration on clock-out
attendanceSchema.pre('save', function (next) {
  if (this.clockIn && this.clockOut) {
    this.durationMinutes = Math.round((this.clockOut - this.clockIn) / 60000);
  }
  next();
});

const Attendance = mongoose.model('Attendance', attendanceSchema);


// ============================================================
// 4. HOSPITAL MODEL
// ============================================================
const hospitalSchema = new Schema(
  {
    name     : { type: String, required: true, trim: true },
    address  : { type: String },
    city     : { type: String },
    phone    : { type: String },
    email    : { type: String },

    // Tie-up contract terms
    tieUp: {
      isActive       : { type: Boolean, default: false },
      discountPercent: { type: Number, default: 0, min: 0, max: 100 }, // Discount on gross fare
      creditDays     : { type: Number, default: 30 },                  // Payment cycle in days
      contractStartDate: Date,
      contactPersonName: String,
      contactPersonPhone: String,
    },

    notes    : String,
    isActive : { type: Boolean, default: true },
  },
  { timestamps: true }
);

const Hospital = mongoose.model('Hospital', hospitalSchema);


// ============================================================
// 5. LEAD MODEL  (FB Ads | Google Ads | Inbound Calls)
// ============================================================
const leadSchema = new Schema(
  {
    // â”€â”€ Lead source â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    source: {
      type    : String,
      // 'whatsapp' appended, not inserted -- existing Lead documents'
      // source values must keep validating unchanged (Mongoose only
      // checks enum on save, but a re-save of an old doc must still pass).
      enum    : ['facebook_ad', 'google_ad', 'inbound_call', 'walk_in', 'referral', 'manual', 'whatsapp'],
      default : 'manual',
    },

    // â”€â”€ Raw platform IDs for deduplication â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    fbLeadId     : { type: String, sparse: true }, // Facebook form lead ID
    googleLeadId : { type: String, sparse: true }, // Google Lead Extension ID

    // â”€â”€ Patient / Customer Details â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    patientName : { type: String, trim: true },
    phone       : { type: String, required: true, index: true },
    email       : { type: String, trim: true, lowercase: true },
    message     : { type: String },            // What they wrote in the ad form
    adName      : { type: String },            // Which ad/campaign triggered this
    formName    : { type: String },

    // â”€â”€ CRM state â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    status: {
      type   : String,
      enum   : ['new', 'contacted', 'converted', 'lost', 'spam'],
      default: 'new',
    },
    assignedTo  : { type: Schema.Types.ObjectId, ref: 'User' }, // CRM staff
    notes       : { type: String },
    convertedTrip: { type: Schema.Types.ObjectId, ref: 'Trip' }, // If lead became a trip

    // ── Follow-up (controllers/leadController.js) ─────────────
    // All optional: leads from before this existed are left as they are
    // and read as unassigned / no follow-up / rev 0.
    assignedToName: { type: String },
    nextFollowUpAt: { type: Date },        // CRM reminder only — never a call or message
    lostReason    : { type: String, trim: true },
    followUpNotes : [{
      text  : { type: String, trim: true },
      at    : Date,
      by    : { type: Schema.Types.ObjectId, ref: 'User' },
      byName: String,
      _id   : false,
    }],
    // Assignment, follow-up time and status changes: who, when, from/to.
    history: [{
      type  : { type: String },
      at    : Date,
      by    : { type: Schema.Types.ObjectId, ref: 'User' },
      byName: String,
      detail: Schema.Types.Mixed,
      _id   : false,
    }],
    // Bumped by every assignment / follow-up / status change: an update
    // made from an out-of-date view is refused (409), never applied over
    // someone else's.
    rev: { type: Number },
    // Who added the lead by hand (POST /api/leads). Unset on leads that
    // arrived from ads, calls or WhatsApp.
    createdBy    : { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },

    // â”€â”€ Call popup data (populated from telephony webhook) â”€â”€â”€
    callHistory: [
      {
        callSid   : String,
        direction : { type: String, enum: ['inbound', 'outbound'] },
        duration  : Number, // seconds
        status    : String,
        calledAt  : Date,
      },
    ],

    receivedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

// Same rule as Trip below: the lead's number never goes out in a response.
// The CRM calls a lead through POST /api/calls/click-to-call with its id.
leadSchema.set('toJSON', {
  transform(doc, ret) {
    if ('phone' in ret) {
      ret.phoneMasked = maskPhone(ret.phone);
      const full = fullPhone(ret.phone); // CRM owner only
      delete ret.phone;
      if (full) ret.phone = full;
    }
    if (!('rev' in ret) || ret.rev == null) ret.rev = 0;
    return ret;
  },
});

// The dashboard's due-today / overdue / unassigned views.
leadSchema.index({ status: 1, nextFollowUpAt: 1 });
leadSchema.index({ status: 1, assignedTo: 1 });

const Lead = mongoose.model('Lead', leadSchema);


// ============================================================
// 6. TRIP MODEL
// ============================================================
const tripEventSchema = new Schema(
  {
    type    : { type: String, required: true }, // e.g. 'PICKUP_ARRIVED', 'PICKUP_WAIT_ENDED'
    at      : { type: Date, required: true },    // server time only, never client-supplied
    by      : { type: Schema.Types.ObjectId, ref: 'User' },
    location: { lat: Number, lng: Number },
    meta    : { type: Schema.Types.Mixed },
  },
  { _id: true }
);

// Masked driver<->customer calls placed via Exotel Connect (see
// services/exotelService.js + routes/callRoutes.js). One entry per call
// leg initiated from either app; POST /api/call/status (the Exotel
// webhook) fills in status/recordingUrl/durationSec/endedAt once the
// call finishes.
const callLogSchema = new Schema(
  {
    callSid    : { type: String, required: true },
    initiator  : { type: String, enum: ['driver', 'customer'], required: true },
    status     : { type: String }, // Exotel call status, e.g. 'in-progress', 'completed', 'failed', 'busy', 'no-answer'
    recordingUrl: { type: String },
    durationSec: { type: Number },
    startedAt  : { type: Date, required: true },
    endedAt    : { type: Date },
  },
  { _id: true }
);

const waitSegmentSchema = new Schema(
  {
    segmentType: { type: String, enum: ['pickup', 'traffic', 'drop_oneway', 'drop_return'], required: true },
    startedAt  : { type: Date, required: true },
    endedAt    : { type: Date },
    // Captured from Pricing at segment-open — stays fixed for this
    // segment even if Pricing changes mid-wait. For 'drop_return' this is
    // the TIER 1 rate; tier2RatePerMin below is the rate beyond
    // tier1CapMinutes. Unset tier fields = flat-rate segment (pickup,
    // drop_oneway).
    ratePerMin : { type: Number, required: true },
    freeSeconds: { type: Number, required: true, default: 0 },
    tier1CapMinutes: { type: Number }, // drop_return only — returnDropWaitTier1Minutes
    tier2RatePerMin: { type: Number }, // drop_return only — returnDropWaitTier2PerMin
    // Set only when the segment closes.
    amount     : { type: Number },
  },
  { _id: true }
);

const tripSchema = new Schema(
  {
    tripNumber: { type: String, unique: true }, // Auto-generated: TRP-YYYYMMDD-001

    // Identifier for the public browser tracking link. Random on purpose,
    // never the _id: that page is open to anyone holding the URL, and an
    // ObjectId is a timestamp plus a per-process counter, so one known id
    // makes its neighbours guessable -- and a guessed trip used to hand out
    // the pickup OTP. sparse because trips created before this field
    // existed have none, and a unique index cannot hold many nulls.
    // select:false keeps it out of ordinary reads; the CRM asks for it.
    trackingToken: { type: String, unique: true, sparse: true, index: true, select: false },

    // Set the first time the customer is sent their tracking link, and
    // used as the lock that makes that send once-per-trip: a reassignment
    // or a retried dispatch finds it already set and sends nothing.
    // Explicitly null (not merely absent) so the conditional claim in
    // services/trackingNotifications.js can match on it.
    trackingLinkSentAt  : { type: Date, default: null },
    trackingLinkChannels: { type: [String], default: [] }, // 'sms' | 'whatsapp'

    // â”€â”€ Patient Details â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    patientName   : { type: String, required: true, trim: true },
    patientPhone  : { type: String, required: true },
    emergencyType : {
      type    : String,
      enum    : ['cardiac', 'trauma', 'maternity', 'respiratory', 'neurological', 'general', 'critical'],
      default : 'general',
    },

    // Which channel created this trip -- no such field existed before this.
    // Drives whether outbound WhatsApp lifecycle notifications fire (see
    // services/whatsappNotifications.js): only 'whatsapp'-origin trips get
    // them, since app/CRM customers may not be on WhatsApp at all.
    // 'ai_telecaller': booked by the outbound AI telecaller pilot
    // (services/aiCaller) — no bookedBy, so it rings the CRM like any
    // customer booking and a person dispatches it.
    // 'ai_call_entry': typed by an operator from a LIVE CALL CAPTURE draft
    // (services/callCapture) — the form the transcriber pre-filled, reviewed
    // and booked by that person (bookedBy set, so it does not ring).
    bookingSource: { type: String, enum: ['app', 'crm', 'whatsapp', 'web', 'ai_telecaller', 'ai_call_entry', 'chatgpt_ads'], default: 'app' },

    // Set once at booking time from the customer's WhatsAppSession.language
    // and read back for every notification after -- the session itself is
    // deleted right after booking (see whatsappFlow.js), so this is the
    // only place that language survives for the rest of the trip's life.
    whatsappLanguage: { type: String, enum: ['en', 'hi', 'kn', 'te'] },

    // â”€â”€ Locations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    pickup: {
      address: { type: String, required: true },
      lat    : Number,
      lng    : Number,
    },
    dropHospital  : { type: Schema.Types.ObjectId, ref: 'Hospital' },
    dropAddress   : { type: String },
    // Additive — savelife-web/savelife-app already send these (added
    // alongside the money-loss fix, where createTrip uses them to verify
    // road distance server-side) but they were never persisted. Optional:
    // trips booked before this field existed, or from a client that
    // hasn't updated, simply have neither set — callers must treat a
    // missing dropLat/dropLng as "no drop coordinate for this trip" and
    // fall back to dropAddress/dropHospital, never assume they're present.
    dropLat       : { type: Number },
    dropLng       : { type: Number },

    // â”€â”€ Trip / Schedule details â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    selectedType  : { type: String }, // Vehicle/service type id, matched against Pricing.serviceType
    tripType      : { type: String, enum: ['one_way', 'round_trip'], default: 'one_way' },
    returnAddress : { type: String },
    scheduleType  : { type: String, enum: ['now', 'later'], default: 'now' },
    scheduleDate  : { type: Date },
    acEnabled     : { type: Boolean, default: false },
    helperEnabled : { type: Boolean, default: false },

    // â”€â”€ Assignment â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    vehicle       : { type: Schema.Types.ObjectId, ref: 'Vehicle' },
    // Phase 6 light bridge — best-effort link to the Phase 1 Ambulance
    // model, auto-populated at dispatch by matching registrationNumber
    // against the assigned Vehicle (see assignTripToVehicle in
    // tripController.js). Optional/nullable by design: dispatch must
    // succeed identically whether or not a match is found. This is
    // deliberately NOT a full Trip/Vehicle -> Ambulance migration — the
    // existing Vehicle-based dispatch is untouched; this field only
    // exists so an owner's live dashboard can find "this booking is on
    // one of my ambulances" without the two systems merging.
    ambulance     : { type: Schema.Types.ObjectId, ref: 'Ambulance' },
    driver        : { type: Schema.Types.ObjectId, ref: 'User' },
    bookedBy      : { type: Schema.Types.ObjectId, ref: 'User' }, // CRM staff
    leadId        : { type: Schema.Types.ObjectId, ref: 'Lead' }, // If originated from ad lead

    // â”€â”€ Fare Computation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    baseFare      : { type: Number, required: true }, // Slab-derived fare from MongoDB Pricing — no fallback default
    distanceKm    : { type: Number, default: 0 },
    additionalCharges: { type: Number, default: 0 }, // AC add-on, consumables, extra time, etc.
    totalFare     : { type: Number },               // Computed on completion
    gstAmount     : { type: Number },
    grandTotal    : { type: Number },               // totalFare + GST

    // ── Estimate snapshot — set ONCE at booking (createTrip), NEVER
    // overwritten afterward. distanceKm/baseFare/grandTotal above get
    // recomputed at completion from actual data; these two preserve what
    // the customer was originally quoted, so the final bill can show
    // "Estimated ₹X → Final ₹Y" like Ola/Uber.
    estimatedDistanceKm: { type: Number },
    estimatedFare      : { type: Number },
    // One-way driving time from the same Google Directions response the
    // billing distance comes from -- captured at booking so dispatch can
    // show an ETA without re-querying Google per board refresh.
    estimatedDurationSec: { type: Number },

    // ── Actual trip telemetry — set at completion (not this pass; see
    // fareCalculator/completeTrip work, tracked separately).
    actualDistanceKm: { type: Number },
    arrivedAtPickupAt: { type: Date }, // driver's "Reached Pickup" tap — pairs with the existing pickupVerifiedAt below to bracket pickup wait time
    reachedHospitalAt: { type: Date }, // driver's "Reached Hospital" tap — pairs with returnStartedAt (round trip) or completedAt (one-way) to bracket drop wait time
    returnStartedAt  : { type: Date }, // driver's "Starting Return" tap (round trip only) — closes drop wait BEFORE the return drive, not at completedAt

    // ── Wait-time breakdown — computed server-side at completion from
    // Pricing's wait-charge fields (see pricingSchema above). Not written
    // by this pass; fields exist now so completeTrip can populate them
    // once that logic is built.
    pickupWaitMinutes : { type: Number, default: 0 },
    dropWaitMinutes   : { type: Number, default: 0 },
    // Deliberately never populated — traffic wait charging was decided
    // against (too hard to justify to a customer mid-trip, high dispute
    // risk), not left unbuilt. Field stays for schema stability;
    // Pricing.trafficWaitPerMin is likewise unused by design.
    trafficWaitMinutes: { type: Number, default: 0 },
    waitCharge        : { type: Number, default: 0 },
    // Set true when a round trip completed with reachedHospitalAt but no
    // returnStartedAt — drop wait couldn't be safely bracketed, so it was
    // charged Rs 0 rather than guessed against completedAt (which would
    // include the return drive). Ops reviews these manually; see the
    // DROP_WAIT_FALLBACK_COMPLETEDAT event on the trip for details.
    dropWaitNeedsReview: { type: Boolean, default: false },

    // ── Append-only event log — immutable audit trail for trip moments
    // that need more than a bare timestamp (who, where, why). Never
    // update/delete an entry; corrections are new entries.
    events: { type: [tripEventSchema], default: [] },

    // ── Discrete wait-time segments — one open record per active wait
    // clock, closed with endedAt/amount when the wait ends. Recording-only
    // for now: completeTrip's billed waitCharge still comes from the
    // existing arrivedAtPickupAt/pickupVerifiedAt bracket below,
    // independent of this array, until the two are verified to agree on
    // real trips.
    waitSegments: { type: [waitSegmentSchema], default: [] },

    // ── Masked call log — see callLogSchema above. One entry per call
    // leg placed via POST /api/call/connect, filled in by the Exotel
    // status webhook once the call ends.
    callLogs: { type: [callLogSchema], default: [] },

    // â”€â”€ Lifecycle â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    status: {
      type   : String,
      enum   : ['booked', 'dispatched', 'en_route', 'completed', 'cancelled'],
      default: 'booked',
      index  : true,
    },

    // Timestamps for each status transition
    dispatchedAt  : Date,
    enRouteAt     : Date,
    completedAt   : Date,
    cancelledAt   : Date,
    cancellationReason: String,
    cancelledBy   : { type: Schema.Types.ObjectId, ref: 'User' }, // the operator who cancelled (CRM)
    // Held for the few seconds an assign / cancel / complete is being
    // applied, so two of them can never act on the trip at once (no double
    // bill, no cancelled trip brought back). Claimed and released by
    // conditional updates in tripController; a claim older than 2 minutes
    // (interrupted request) no longer blocks.
    transitionClaimedAt: { type: Date },

    // Driver's explicit accept of a 'dispatched' assignment. 'dispatched'
    // alone only means "assigned to a vehicle/driver" — this flag is what
    // distinguishes "awaiting driver accept" (show Accept/Reject popup)
    // from "driver accepted, awaiting pickup" (show as active trip).
    // Does not alter the booked/dispatched/en_route/completed/cancelled
    // status enum or its transitions.
    driverConfirmed: { type: Boolean, default: false },

    // CRM "incoming booking" ring — set ONCE, by the first operator to tap
    // Accept or Dismiss on the full-screen alert (PUT /:id/acknowledge,
    // conditional on crmAckAt still being null), so the booking stops
    // ringing in every tab for every operator. Absent on CRM-made trips
    // (bookedBy set), which never ring. Purely an alerting flag: does not
    // touch status, dispatch or billing.
    crmAckAt    : { type: Date },
    crmAckBy    : { type: Schema.Types.ObjectId, ref: 'User' },
    crmAckAction: { type: String, enum: ['accepted', 'dismissed'] },
    // When the background Web Push for this incoming booking went out —
    // the once-per-trip lock (services/bookingPush.js claims it with a
    // conditional update before sending).
    incomingPushAt: { type: Date },

    // ── Pickup OTP verification (select:false — hidden from normal
    // queries; driver app must never see this value, only the customer
    // does. Only explicitly selected when verifying.) ──
    pickupOtp        : { type: String, select: false },
    pickupVerified   : { type: Boolean, default: false },
    pickupVerifiedAt : { type: Date },
    // â”€â”€ Billing state â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    billId        : { type: Schema.Types.ObjectId, ref: 'Bill' },
    isHospitalBilled: { type: Boolean, default: false }, // Included in hospital invoice
    // Bumped inside every payment transaction for this trip (and written by
    // completion's), so two payments — or a payment and the trip's billing —
    // can never commit from the same stale balance (services/payments.js).
    paymentRev    : { type: Number },

    // ── Payment preference — captured at booking, purely informational
    // (never gates booking/dispatch/completion). 'cash'/'upi' mean the
    // driver collects in person exactly as before; 'card' signals intent
    // to pay online via the gateway once the bill exists post-completion
    // (see controllers/paymentController.js). Defaults to 'cash' so old
    // app versions omitting this field behave identically to today.
    paymentPreference: { type: String, enum: ['cash', 'upi', 'card'], default: 'cash' },

    // ── Customer rating — exactly one per trip, submitted once via
    // PUT /:id/rate (tripController.rateTrip), only after completion.
    // Feeds User.ratingSum/ratingCount (see userSchema above) so the
    // driver's average is a cheap denormalized read, not an aggregation.
    rating  : { type: Number, min: 1, max: 5 },
    feedback: { type: String, trim: true, maxlength: 500 },
    ratedAt : { type: Date },

    // Expo push token for THIS trip only — there's no persistent
    // customer identity/session to attach it to (see trackTrip's own
    // public/tripId-keyed trust model), so it's scoped to the trip's
    // lifetime via a small public register endpoint. Naturally
    // irrelevant once the trip is completed/cancelled.
    customerPushToken: { type: String },
  },
  { timestamps: true }
);

// The customer's number is for this backend (and a CRM owner) only:
// WhatsApp/SMS sends and masked calls read it off the document; responses
// carry it masked, plus in full only for a CRM owner (utils/phoneViewer). Every
// res.json of a Trip document goes through this, which is what makes the
// rule hold for endpoints nobody remembers to check. Clients get the masked
// form to display and call via POST /api/calls/click-to-call with the trip
// id. (.lean() and toObject() results bypass toJSON -- the few places that
// use those strip it themselves; see tripController's redactTrip.)
tripSchema.set('toJSON', {
  transform(doc, ret) {
    if ('patientPhone' in ret) {
      ret.patientPhoneMasked = maskPhone(ret.patientPhone);
      const full = fullPhone(ret.patientPhone); // CRM owner only
      delete ret.patientPhone;
      if (full) ret.patientPhone = full;
    }
    return ret;
  },
});

// Auto-generate trip number before save
tripSchema.pre('save', function (next) {
  if (!this.isNew) return next();
  const rand = Math.random().toString(36).substr(2, 4).toUpperCase();
  this.tripNumber = `TRP-${Date.now()}-${rand}`;
  this.pickupOtp = String(Math.floor(1000 + Math.random() * 9000));
  // 16 random bytes -> 22 url-safe characters. Hung off save rather than a
  // controller so every creation path gets one: website, mobile app,
  // WhatsApp flow and the CRM dispatch desk alike.
  this.trackingToken = crypto.randomBytes(16).toString('base64url');
  next();
});

// Shared by getLiveWaitState (live, still-open segment) and
// closeWaitSegment/closeAllOpenWaitSegments (final, closed segment) so the
// live number a customer sees is computed identically to completeTrip's
// billed number. Matches completeTrip's exact rounding: round the raw
// elapsed time to whole minutes first, THEN subtract free minutes, THEN
// multiply by rate — not a smooth per-second calc. No cap here; completeTrip
// doesn't cap yet either, so the two must not diverge (a cap is a separate
// follow-up that touches both at once).
// The ONE implementation of wait-charge math — used by getLiveWaitState/
// closeWaitSegment/closeAllOpenWaitSegments below AND by completeTrip's
// pickup/drop wait calc (tripController.js), via the export at the bottom
// of this file. Do not reimplement this elsewhere: the whole reason it's
// exported instead of left private is that a second copy is exactly how
// the live-vs-billed rounding divergence happened before.
//
// `segment` just needs the shape { ratePerMin, freeSeconds, tier1CapMinutes?,
// tier2RatePerMin? } — callers that aren't touching a real Mongoose
// subdocument (e.g. completeTrip) can pass a plain object.
function computeSegmentAmount(segment, elapsedMs) {
  const freeMinutes = Math.round((segment.freeSeconds || 0) / 60);
  const rawMinutes = Math.max(0, Math.round(elapsedMs / 60000));
  const billableMinutes = Math.max(0, rawMinutes - freeMinutes);

  // Two-tier segment (drop_return): first tier1CapMinutes of billable time
  // at ratePerMin (tier 1), remainder at tier2RatePerMin.
  if (segment.tier1CapMinutes != null) {
    const tier1Minutes = Math.min(billableMinutes, segment.tier1CapMinutes);
    const tier2Minutes = Math.max(0, billableMinutes - segment.tier1CapMinutes);
    const amount = tier1Minutes * (segment.ratePerMin || 0) + tier2Minutes * (segment.tier2RatePerMin || 0);
    return { billableMinutes, amount };
  }

  return { billableMinutes, amount: billableMinutes * (segment.ratePerMin || 0) };
}

// Live wait-clock state for whichever segment (if any) is still open —
// used by getTripById/trackTrip so driver and customer apps show the same
// timer. elapsedSeconds/freeSecondsRemaining are smooth per-second values
// for a live countdown display; accruedAmount is deliberately NOT smooth —
// it uses computeSegmentAmount's whole-minute rounding so it previews
// exactly what completeTrip will bill.
tripSchema.methods.getLiveWaitState = function () {
  const empty = { activeSegmentType: null, elapsedSeconds: 0, freeSecondsRemaining: 0, accruedAmount: 0, ratePerMin: 0 };

  // A finished trip has no live clock — without this, a completed/
  // cancelled trip with an unclosed segment (shouldn't happen once
  // completeTrip/cancel paths close it below, but a defensive floor
  // regardless) would show a wait charge climbing against Date.now()
  // forever.
  if (this.status === 'completed' || this.status === 'cancelled') return empty;

  const openSegment = (this.waitSegments || []).find(s => !s.endedAt);
  if (!openSegment) return empty;

  const elapsedMs = Math.max(0, Date.now() - openSegment.startedAt.getTime());
  const elapsedSeconds = Math.floor(elapsedMs / 1000);
  const freeSecondsRemaining = Math.max(0, (openSegment.freeSeconds || 0) - elapsedSeconds);
  const { amount: accruedAmount } = computeSegmentAmount(openSegment, elapsedMs);

  return {
    activeSegmentType: openSegment.segmentType.toUpperCase(),
    elapsedSeconds,
    freeSecondsRemaining,
    accruedAmount,
    ratePerMin: openSegment.ratePerMin || 0,
  };
};

// Close the open segment of `segmentType` at `endedAt` — a server-derived
// terminal timestamp (pickupVerifiedAt here), never Date.now() directly.
// No-ops cleanly (returns null) if there's no open segment of that type:
// driver skipped "Reached Pickup", or the trip predates this feature.
tripSchema.methods.closeWaitSegment = function (segmentType, endedAt) {
  const segment = (this.waitSegments || []).find(s => s.segmentType === segmentType && !s.endedAt);
  if (!segment) return null;
  const elapsedMs = Math.max(0, endedAt.getTime() - segment.startedAt.getTime());
  segment.endedAt = endedAt;
  segment.amount  = computeSegmentAmount(segment, elapsedMs).amount;
  return segment;
};

// Trip is ending entirely (completed/cancelled) — stop every still-open
// wait clock, whatever type it is, rather than leaving it open forever.
tripSchema.methods.closeAllOpenWaitSegments = function (endedAt) {
  (this.waitSegments || []).filter(s => !s.endedAt).forEach(s => {
    const elapsedMs = Math.max(0, endedAt.getTime() - s.startedAt.getTime());
    s.endedAt = endedAt;
    s.amount  = computeSegmentAmount(s, elapsedMs).amount;
  });
};

const Trip = mongoose.model('Trip', tripSchema);


// ============================================================
// 7. BILL MODEL  (Auto-generated on trip completion)
// ============================================================
const billSchema = new Schema(
  {
    billNumber  : { type: String, unique: true }, // BILL-YYYYMMDD-001
    trip        : { type: Schema.Types.ObjectId, ref: 'Trip', required: true },
    patient     : { type: String },
    hospital    : { type: Schema.Types.ObjectId, ref: 'Hospital' },

    // â”€â”€ Fare Breakdown â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    baseFare          : { type: Number }, // Slab-derived fare from MongoDB Pricing
    distanceKm        : { type: Number },
    additionalCharges : { type: Number, default: 0 },
    subTotal          : { type: Number },
    gstRate           : { type: Number, required: true }, // No fallback default — must be explicitly supplied
    gstAmount         : { type: Number },
    waitCharge        : { type: Number, default: 0 }, // Pickup/drop wait — outside subTotal/GST, added straight into grandTotal
    grandTotal        : { type: Number },

    // â”€â”€ Payment State â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    paymentStatus: {
      type   : String,
      enum   : ['pending', 'paid', 'partial', 'waived'],
      default: 'pending',
    },
    // 'online' = paid via the Razorpay gateway (see controllers/
    // paymentController.js) — distinct from 'upi'/'card', which remain
    // manual/CRM-recorded collection exactly as before. Razorpay itself
    // may have used any underlying method (card/UPI/netbanking/wallet);
    // 'online' just means "the gateway verified it," not which one.
    // 'bank_transfer' appended (a recorded receipt's method); existing
    // values unchanged.
    paymentMode : { type: String, enum: ['cash', 'upi', 'card', 'online', 'insurance', 'hospital_credit', 'bank_transfer'] },
    // Rupees, as before. Since itemised receipts (models/Payment.js) it is
    // always the sum of this bill's receipts, kept in step in one
    // transaction; older bills keep the figure they had.
    paidAmount  : { type: Number, default: 0 },
    paidAt      : { type: Date },

    // ── Razorpay gateway references — set by paymentController.
    // createOrder/verifyPayment. Only populated for the 'online' path;
    // stay undefined for cash/manual-UPI bills. ──
    paymentLinkCreating: Boolean,
    paymentLinkReference: String,
    paymentLinkAmountPaise: Number,
    razorpayPaymentLink: {
      id: String,
      amountPaise: Number,
      url: String,
      createdAt: Date,
    },
    razorpayOrderId  : { type: String },
    razorpayPaymentId: { type: String },
    razorpayOrderAmountPaise: { type: Number }, // what the latest order asks for (the balance when it was created)
    // Every order made for this bill: an older one can still be paid after a
    // newer one replaced it, and that money must still be found and recorded.
    razorpayOrders: [{
      orderId    : String,
      amountPaise: Number,
      currency   : String,
      createdAt  : Date,
      _id        : false,
    }],

    // â”€â”€ Hospital Invoice Reference â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    invoiceId   : { type: Schema.Types.ObjectId, ref: 'HospitalInvoice' },

    notes       : String,

    // The customer's copy of this bill on WhatsApp (services/customerBill.js).
    // Set when the trip completes. state:
    //   pending_review — waiting for the owner to tap Send (always, while
    //                    BILL_AUTO_SEND is off; with warnings, always)
    //   sending        — claimed by one send (only one can be in flight)
    //   sent           — delivered to WhatsApp (sentAt, messageId); final
    //   failed         — WhatsApp refused (error); can be retried
    //   no_phone       — no valid customer mobile on the trip
    //   dismissed      — the owner chose not to send it
    // warnings: why it needs a person's look (drop_wait_review, no_distance,
    // far_from_estimate, no_total, billed_elsewhere).
    customerBill: {
      type: new Schema({
        state     : { type: String, enum: ['pending_review', 'sending', 'sent', 'failed', 'no_phone', 'dismissed'], required: true },
        warnings  : { type: [String], default: undefined },
        queuedAt  : Date,
        sendingAt : Date,
        sentAt    : Date,
        auto      : Boolean,                                // sent by BILL_AUTO_SEND, not a person
        by        : { type: Schema.Types.ObjectId, ref: 'User' }, // who sent or dismissed it
        byName    : String,
        messageId : String,                                 // WhatsApp's id for the sent message
        error     : String,
        attempts  : Number,
        dismissedAt: Date,
      }, { _id: false }),
      default: undefined,
    },
  },
  { timestamps: true }
);

billSchema.pre('save', async function (next) {
  if (!this.isNew) return next();
  const today  = new Date();
  const prefix = `BILL-${today.getFullYear()}${String(today.getMonth() + 1).padStart(2,'0')}${String(today.getDate()).padStart(2,'0')}`;
  const count  = await mongoose.model('Bill').countDocuments({ createdAt: { $gte: new Date(today.setHours(0,0,0,0)) } });
  this.billNumber = `${prefix}-${String(count + 1).padStart(3, '0')}`;
  next();
});

const Bill = mongoose.model('Bill', billSchema);


// ============================================================
// 8. HOSPITAL INVOICE MODEL  (Monthly consolidated)
// ============================================================
const hospitalInvoiceSchema = new Schema(
  {
    invoiceNumber  : { type: String, unique: true }, // INV-2025-12-001
    hospital       : { type: Schema.Types.ObjectId, ref: 'Hospital', required: true },

    billingPeriod: {
      month : { type: Number, required: true, min: 1, max: 12 },
      year  : { type: Number, required: true },
    },

    trips          : [{ type: Schema.Types.ObjectId, ref: 'Trip' }], // All trips in period
    bills          : [{ type: Schema.Types.ObjectId, ref: 'Bill' }],

    // â”€â”€ Totals â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    totalTrips     : { type: Number },
    grossAmount    : { type: Number },  // Sum of all grandTotals
    discountPercent: { type: Number },  // From hospital.tieUp.discountPercent
    discountAmount : { type: Number },
    netPayable     : { type: Number },  // grossAmount - discountAmount

    status: {
      type   : String,
      enum   : ['draft', 'sent', 'paid', 'overdue'],
      default: 'draft',
    },

    generatedBy : { type: Schema.Types.ObjectId, ref: 'User' },
    sentAt      : Date,
    paidAt      : Date,
    dueDate     : Date,

    notes       : String,
  },
  { timestamps: true }
);

const HospitalInvoice = mongoose.model('HospitalInvoice', hospitalInvoiceSchema);


// ============================================================
// 9. EXPENSE MODEL
// ============================================================
const expenseSchema = new Schema(
  {
    category: {
      type    : String,
      enum    : ['diesel', 'maintenance', 'oxygen_refill', 'salary', 'emi_payment', 'insurance_renewal', 'misc'],
      required: true,
    },
    amount      : { type: Number, required: true },
    description : { type: String },
    vehicle     : { type: Schema.Types.ObjectId, ref: 'Vehicle' },
    date        : { type: Date, required: true, default: Date.now },

    // â”€â”€ Diesel-specific â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    diesel: {
      litres        : Number,
      pricePerLitre : Number,
      odometerReading: Number, // km at time of fill-up
      pumpName      : String,
      receiptUrl    : String,  // Cloudinary URL
    },

    // â”€â”€ EMI-specific â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    emi: {
      loanId    : { type: Schema.Types.ObjectId, ref: 'Loan' },
      emiMonth  : Number,
      emiYear   : Number,
      emiNumber : Number, // Which installment (1 of 60)
    },

    recordedBy  : { type: Schema.Types.ObjectId, ref: 'User' },
    receiptUrl  : String,
  },
  { timestamps: true }
);

const Expense = mongoose.model('Expense', expenseSchema);


// ============================================================
// 10. INCOME MODEL
// ============================================================
const incomeSchema = new Schema(
  {
    category: {
      type    : String,
      enum    : ['trip_fare', 'hospital_credit', 'donation', 'grant', 'misc'],
      required: true,
    },
    amount      : { type: Number, required: true },
    description : { type: String },
    date        : { type: Date, required: true, default: Date.now },

    // â”€â”€ Reference links â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    trip       : { type: Schema.Types.ObjectId, ref: 'Trip' },
    invoice    : { type: Schema.Types.ObjectId, ref: 'HospitalInvoice' },
    vehicle    : { type: Schema.Types.ObjectId, ref: 'Vehicle' },

    recordedBy : { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

const Income = mongoose.model('Income', incomeSchema);


// ============================================================
// 11. LOAN MODEL
// ============================================================
const loanSchema = new Schema(
  {
    // No vehicle ref. It was `ref:'Vehicle', required:true`, which tied
    // every loan to a collection that is now empty and has no routes. The
    // collection is empty too (loans = 0), so nothing is orphaned by
    // dropping it. If vehicle finance is wanted again it should be
    // modelled against Ambulance from scratch rather than inheriting this.
    lenderName  : { type: String, required: true },
    accountNumber: String,

    principal   : { type: Number, required: true },     // Original loan amount
    interestRate: { type: Number, required: true },     // % per annum
    tenureMonths: { type: Number, required: true },
    emiAmount   : { type: Number, required: true },     // Calculated EMI
    emiDueDay   : { type: Number, default: 1, min: 1, max: 28 }, // Day of month EMI is due
    startDate   : { type: Date, required: true },

    // â”€â”€ Repayment tracking â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    paidInstallments : { type: Number, default: 0 },
    totalPaidAmount  : { type: Number, default: 0 },
    status : { type: String, enum: ['active', 'closed', 'defaulted'], default: 'active' },

    notes : String,
  },
  { timestamps: true }
);

// Virtual: outstanding principal (approximate)
loanSchema.virtual('outstandingAmount').get(function () {
  const remaining = this.tenureMonths - this.paidInstallments;
  return Math.max(0, this.emiAmount * remaining);
});

// Virtual: next EMI date
loanSchema.virtual('nextEmiDate').get(function () {
  const now  = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), this.emiDueDay);
  if (date < now) date.setMonth(date.getMonth() + 1);
  return date;
});

loanSchema.set('toJSON', { virtuals: true });

const Loan = mongoose.model('Loan', loanSchema);


// ============================================================
// 12. SALARY RECORD MODEL
// ============================================================
const salaryRecordSchema = new Schema(
  {
    driver       : { type: Schema.Types.ObjectId, ref: 'User', required: true },
    month        : { type: Number, required: true, min: 1, max: 12 },
    year         : { type: Number, required: true },

    // â”€â”€ Computation Inputs â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    workingDays     : { type: Number },  // Total working days in month
    presentDays     : { type: Number },  // From Attendance records
    completedTrips  : { type: Number },  // From Trip records
    baseSalary      : { type: Number },  // Snapshot of driver.baseSalary at calc time
    perTripBonus    : { type: Number },  // Snapshot of driver.perTripBonus

    // â”€â”€ Calculation Results â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    earnedBase      : { type: Number },  // baseSalary * (presentDays / workingDays)
    tripBonusAmount : { type: Number },  // completedTrips * perTripBonus
    grossSalary     : { type: Number },  // earnedBase + tripBonusAmount
    deductions      : { type: Number, default: 0 }, // Advances, penalties
    netSalary       : { type: Number },  // grossSalary - deductions

    // â”€â”€ Payment â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    status    : { type: String, enum: ['draft', 'approved', 'paid'], default: 'draft' },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    paidAt    : Date,
    paymentMode: { type: String, enum: ['bank_transfer', 'cash', 'upi'] },

    notes     : String,
  },
  { timestamps: true }
);

// Compound unique index: one salary record per driver per month
salaryRecordSchema.index({ driver: 1, month: 1, year: 1 }, { unique: true });

const SalaryRecord = mongoose.model('SalaryRecord', salaryRecordSchema);


// ============================================================
// 14. NOTIFICATION MODEL  (In-app compliance alerts)
// ============================================================
const notificationSchema = new Schema(
  {
    type: {
      type    : String,
      enum    : ['compliance_expiry', 'emi_due', 'shift_checklist', 'trip_assigned', 'salary_generated', 'lead_received'],
      required: true,
    },
    title   : { type: String, required: true },
    message : { type: String, required: true },
    severity: { type: String, enum: ['info', 'warning', 'critical'], default: 'info' },

    // â”€â”€ References â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    vehicle  : { type: Schema.Types.ObjectId, ref: 'Vehicle' },   // historical only
    ambulance: { type: Schema.Types.ObjectId, ref: 'Ambulance' },
    user     : { type: Schema.Types.ObjectId, ref: 'User' },
    trip     : { type: Schema.Types.ObjectId, ref: 'Trip' },

    targetRole  : { type: String, enum: ['owner', 'telecaller', 'driver', 'all'] },
    targetUserId: { type: Schema.Types.ObjectId, ref: 'User' }, // If targeted at one user

    read    : { type: Boolean, default: false },
    readAt  : Date,
    smsSent : { type: Boolean, default: false }, // Was SMS notification fired?
  },
  { timestamps: true }
);

const Notification = mongoose.model('Notification', notificationSchema);

// ============================================================
// 14b. CHAT MESSAGE MODEL — in-trip customer/driver chat, polling-based
// (see controllers/tripController.js's getCustomerMessages/
// getDriverMessages — no WebSocket/Socket.io/Firebase anywhere in this
// codebase, and this stays consistent with that). One collection shared
// by both the public customer-facing endpoints and the protect-gated
// driver endpoints — `sender` is what distinguishes them, always set
// server-side from which route was hit, never trusted from the client.
// ============================================================
const chatMessageSchema = new Schema(
  {
    trip  : { type: Schema.Types.ObjectId, ref: 'Trip', required: true, index: true },
    sender: { type: String, enum: ['customer', 'driver'], required: true },
    text  : { type: String, required: true, trim: true, maxlength: 500 },
  },
  { timestamps: true }
);
const ChatMessage = mongoose.model('ChatMessage', chatMessageSchema);

// ============================================================
// 15. ADVANCE MODEL
// ============================================================
const advanceSchema = new Schema(
  {
    driver        : { type: Schema.Types.ObjectId, ref: 'User', required: true },
    amount        : { type: Number, required: true },
    reason        : { type: String, required: true },
    status        : { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    approvedBy    : { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt    : { type: Date },
    rejectedReason: { type: String },
    deductedMonth : { type: Number },
    deductedYear  : { type: Number },
    isDeducted    : { type: Boolean, default: false },
  },
  { timestamps: true }
);
const Advance = mongoose.model('Advance', advanceSchema);
const pricingSchema = new Schema(
  {
    vehicleType: String,
    serviceType: String,
    nightMultiplier: Number,
    nightStartHour: Number,
    nightEndHour: Number,
    oxygenPerKm: Number,
    acPerKm: Number,

    // Flat per-trip helper/attendant fee. Unlike acPerKm above this is NOT
    // distance-based - the same amount is added once however long the trip.
    // Which services may offer it, and up to what distance, is a booking-UI
    // rule rather than a pricing one; see compute() in utils/fareCalculator.js.
    helperCharge: { type: Number, default: 300 },
    after300KmRate: Number,
    slabs: Array,
    active: Boolean,

    // ── Round-trip pricing, edited by hand in MongoDB ──────────────
    // Same [{km, price}] shape as `slabs`, and read by the same
    // interpolateSlabFare() — but keyed on the ONE-WAY distance, because
    // that is the journey an operator actually quotes: "10 km each way,
    // round trip" is one row, not a doubled number to work backwards from.
    //
    // Absent or shorter than 2 points means round trips keep billing the
    // way they always have (one-way slabs at twice the distance), so
    // adding the field to one service never disturbs the others. No price
    // or multiplier for this lives in code — only here.
    roundTripSlabs: Array,
    roundTripAfter300KmRate: Number,

    // ── Wait-time charges (Ola/Uber-style), editable in DB/CRM — never
    // hardcoded in fare logic. Three independent brackets, each with its
    // own free-minutes threshold and rate; return-drop wait is two-tier
    // (tier1 rate for its first N paid minutes, tier2 rate beyond that).
    pickupFreeWaitMinutes: { type: Number, default: 10 },
    pickupWaitPerMin     : { type: Number, default: 5 },

    dropFreeWaitMinutes: { type: Number, default: 10 },
    dropWaitPerMin     : { type: Number, default: 10 },

    returnDropFreeWaitMinutes : { type: Number, default: 10 },
    returnDropWaitTier1PerMin : { type: Number, default: 5 },   // rate for the first returnDropWaitTier1Minutes paid minutes
    returnDropWaitTier1Minutes: { type: Number, default: 120 }, // tier-1 duration, in minutes
    returnDropWaitTier2PerMin : { type: Number, default: 10 },  // rate beyond tier 1

    trafficWaitPerMin: { type: Number, default: 3 }, // no free minutes — charged from minute 1
  },
  { timestamps: true }
);

const Pricing = mongoose.model('Pricing', pricingSchema, 'pricing');
// â”€â”€ Single export object â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
module.exports = {
  User,
  Vehicle,
  Attendance,
  Hospital,
  Lead,
  Trip,
  Bill,
  HospitalInvoice,
  Expense,
  Income,
  Loan,
  SalaryRecord,
  Notification,
  Advance,
  Pricing,
  ChatMessage,
  computeSegmentAmount,
};
