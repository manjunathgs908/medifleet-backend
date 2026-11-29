'use strict';
const express    = require('express');
const mongoose   = require('mongoose');
const cors       = require('cors');
const helmet     = require('helmet');
const morgan     = require('morgan');
const dotenv     = require('dotenv');

dotenv.config();

const app = express();

// Render terminates TLS in front of this app — without this, express-rate-limit
// (used by routes/places.js) buckets every client behind the proxy as one IP.
app.set('trust proxy', 1);

// Default 100kb limit rejects any real base64 photo/document upload
// (ambulance photos, KYC/driver documents) with a 413 that our own
// catch-all below was reporting as a generic 500 — raised to cover a
// compressed phone photo with headroom.
// verify callback stashes the exact raw bytes on req.rawBody — needed by
// paymentWebhookController's Razorpay signature check, which must HMAC
// the original request body, not a re-serialized copy of the parsed
// object. Harmless no-op for every other route; nothing else reads it.
app.use(express.json({
  limit : '15mb',
  verify: (req, res, buf) => { req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use(cors({
  origin: [
    'https://crm.savelife.health',
    'https://api.savelife.health',
    'https://savelife.health',
    'https://www.savelife.health',
    'https://medifleet-frontend-1.onrender.com',
    'http://localhost:3000',
    'http://localhost:8081',
    'http://localhost:19006'
  ],
  credentials: true
}));
app.use(helmet({ contentSecurityPolicy: false }));
app.use(morgan('dev'));

// Public files (public/) at the root — e.g. the WhatsApp welcome banner,
// https://api.savelife.health/welcome-banner.png. See middleware/publicFiles.js.
app.use(require('./middleware/publicFiles'));

mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('MongoDB Cloud Database Connected Successfully.'))
  .catch(err => console.error('Database connection error:', err));

const authRoutes     = require('./routes/auth');
const billingRoutes  = require('./routes/billing');
const invoicingRoutes = require('./routes/invoicing');
const tripRoutes     = require('./routes/trips');
const hospitalRoutes = require('./routes/hospitals');
const leadsRoutes    = require('./routes/leads');
const salaryRoutes   = require('./routes/salary');
const financeRoutes  = require('./routes/finance');
const tripActivityRoutes = require('./routes/tripActivity');
const tripCallEventRoutes = require('./routes/tripCallEvents');
const geofenceEventRoutes = require('./routes/geofenceEvents');
const advanceRoutes = require('./routes/advance');
const bookingTripRoutes = require('./routes/bookingTrip');
const pricingRoutes = require('./routes/pricing');
const freezerRoutes = require('./routes/freezer');
const ownerRoutes = require('./routes/owners');
const ambulanceRoutes = require('./routes/ambulances');
const driverAuthRoutes = require('./routes/driverAuth');
const assignmentRoutes = require('./routes/assignments');
const placesRoutes = require('./routes/places');
const paymentRoutes = require('./routes/payments');
const sosRoutes = require('./routes/sos');
const whatsappRoutes = require('./routes/whatsappRoutes');
const whatsappLeadRoutes = require('./routes/whatsappLeads');
app.use('/api/auth',      authRoutes);
app.use('/api/billing',   billingRoutes);
app.use('/api/invoicing', invoicingRoutes); // GST invoicing (owner only)
app.use('/api/trips',     tripRoutes);
app.use('/api/hospitals', hospitalRoutes);
app.use('/api/leads',     leadsRoutes);
app.use('/api/salary',    salaryRoutes);
app.use('/api/finance',   financeRoutes);
app.use('/api/trip-activity', tripActivityRoutes);
app.use('/api/trip-call-events', tripCallEventRoutes);
app.use('/api/geofence-events', geofenceEventRoutes);
app.use('/api/advances', advanceRoutes);
app.use('/api/booking-trips', bookingTripRoutes);
app.use('/api/pricing', pricingRoutes);
app.use('/api/freezer', freezerRoutes);
app.use('/api/owners', ownerRoutes);
app.use('/api/ambulances', ambulanceRoutes);
app.use('/api/driver-auth', driverAuthRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/places',    placesRoutes);
app.use('/api/payments',  paymentRoutes);
app.use('/api/call',      require('./routes/callRoutes'));
app.use('/api/sos',       sosRoutes);
app.use('/api/whatsapp',  whatsappRoutes);
app.use('/api/whatsapp-leads', whatsappLeadRoutes);
app.use('/api/whatsapp-chats', require('./routes/waChats'));       // team inbox: assign / claim / intro (operations staff)
app.use('/api/staff-profile', require('./routes/staffProfile'));   // own intro profile: photo, name, languages, consent

app.use('/api/app/auth',  require('./routes/appAuth'));   // customer app phone login
app.use('/api/seo',       require('./routes/seo'));       // owner-only
app.use('/api/guides',    require('./routes/seoPublic'));  // public, approved articles only
app.use('/api/quotes',    require('./routes/quotes'));     // owner + token-keyed public quote page
app.use('/api/calls',     require('./routes/calls'));      // Plivo masked calling (Exotel stays at /api/call)
app.use('/api/callbacks', require('./routes/callbacks'));  // missed-call callback queue (operations staff)
app.use('/api/push',      require('./routes/push'));       // CRM Web Push subscriptions (operations staff)
app.use('/api/alerts',    require('./routes/alerts'));     // acknowledge WhatsApp lead/chat alerts (operations staff)
app.use('/api/ai',        require('./routes/aiChat'));     // SaveLife AI chat (operations staff, rate-limited)
app.use('/api/ai',        require('./routes/aiTest'));     // OpenAI connection check (owner)
app.use('/api/ai-caller', require('./routes/aiCaller'));   // AI telecaller PILOT (owner + Plivo-signed webhooks)
app.use('/api/call-capture', require('./routes/callCapture')); // live call capture drafts (operations staff)

app.get('/', (req, res) => {
    res.json({ message: 'MediFleet Backend API is running smoothly.' });
});

app.use(require('./middleware/errorHandler'));

const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, () => {
    console.log(`==================================================`);
    console.log(`🚀 MEDIFLEET BACKEND RUNNING SUCCESSFULLY ON PORT: ${PORT}`);
    console.log(`==================================================`);
});

// Plivo's audio-stream websockets: the AI telecaller PILOT
// (/api/ai-caller/stream) and live call capture (/api/call-capture/stream);
// every other upgrade request is left alone, as before.
require('./services/aiCaller/streamServer').attach(server);

// WhatsApp two-way chat: a chat a staff member took over goes back to the
// booking bot after WA_AUTO_HANDBACK_MINUTES (default 120) with no staff
// reply — checked every 5 minutes (services/waChat.js).
require('./services/waChat').startAutoHandback();
