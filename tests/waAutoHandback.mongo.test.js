'use strict';
/**
 * tests/waAutoHandback.mongo.test.js
 * ============================================================
 * Automatic hand back (services/waChat.js): a chat in human mode with no
 * staff reply for WA_AUTO_HANDBACK_MINUTES (default 120) goes back to the
 * booking bot; and the owner's list of chats in human mode. REAL webhook +
 * routers + bot on a REAL, ISOLATED MongoDB (throwaway local replica set).
 * Skipped unless MONGO_TEST_URL is set; refuses anything but localhost +
 * medifleet_test_*.
 *
 *   MONGO_TEST_URL=mongodb://127.0.0.1:<port>/medifleet_test_handback?replicaSet=rs0 npx jest tests/waAutoHandback.mongo.test.js
 *
 * WhatsApp is MOCKED one level below whatsappService — axios' adapter — so
 * the real send functions and the real outbound logging run, and nothing
 * can reach the network. All numbers and people fictional.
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
process.env.CUSTOMER_REF_SECRET = process.env.CUSTOMER_REF_SECRET || 'test-only-customer-ref-secret';
process.env.JWT_SECRET = 'test-only-jwt-secret';
process.env.WA_APP_SECRET = 'test-only-wa-app-secret';
process.env.WA_TOKEN = 'test-only-token';
process.env.WA_PHONE_NUMBER_ID = 'TESTPHONEID';
for (const k of ['PLIVO_AUTH_ID', 'PLIVO_AUTH_TOKEN', 'GOOGLE_MAPS_API_KEY']) delete process.env[k];

// The WhatsApp Cloud API, mocked at axios' adapter: records every request,
// answers like Meta, can be told to fail. Nothing leaves the process.
const mockAx = { calls: [], failSend: false, n: 0 };
jest.mock('axios', () => {
  const a = jest.requireActual('axios');
  a.defaults.adapter = async (config) => {
    const url = String(config.url || '');
    if (!url.startsWith('https://graph.facebook.com/')) throw new Error(`no network in tests (${url})`);
    mockAx.n += 1;
    const isMedia = url.endsWith('/media');
    const body = isMedia ? null : JSON.parse(config.data);
    mockAx.calls.push({ url, body, isMedia });
    if (mockAx.failSend && !isMedia) {
      const e = new Error('Request failed'); e.response = { data: { error: { code: 131047, message: 'Re-engagement message (test)' } } }; throw e;
    }
    return { data: isMedia ? { id: `media-${mockAx.n}` } : { messages: [{ id: `wamid.TEST${mockAx.n}` }] }, status: 200, statusText: 'OK', headers: {}, config, request: {} };
  };
  return a;
});
jest.mock('../utils/pushService', () => ({ sendPush: jest.fn() }));
jest.mock('../utils/fcmService', () => ({ sendFullScreenTrip: jest.fn() }));

jest.setTimeout(120000);

maybe('WhatsApp automatic hand back + owner list (real isolated MongoDB, WhatsApp mocked at axios)', () => {
  let mongoose; let server; let base; let jwt; let crypto;
  let User; let WhatsAppContact; let WhatsAppConversation; let WhatsAppMessage; let WhatsAppFunnelEvent; let WhatsAppSession; let WaGalleryPhoto; let WaChatMedia; let StaffProfile;
  let customerRef;
  let owner; let asha; let ravi;
  const A = '9000000801'; const B = '9000000802'; const C = '9000000803'; // fictional customers
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9), Buffer.from([0xff, 0xd9])]);
  const dataUrl = (buf, type = 'image/jpeg') => `data:${type};base64,${buf.toString('base64')}`;
  let seq = 0;

  beforeAll(async () => {
    mongoose = require('mongoose');
    await mongoose.connect(URL, { heartbeatFrequencyMS: 3600e3 });
    await mongoose.connection.dropDatabase();
    const express = require('express');
    jwt = require('jsonwebtoken');
    crypto = require('crypto');
    ({ User } = require('../models'));
    WhatsAppContact = require('../models/WhatsAppContact');
    WhatsAppConversation = require('../models/WhatsAppConversation');
    WhatsAppMessage = require('../models/WhatsAppMessage');
    WhatsAppFunnelEvent = require('../models/WhatsAppFunnelEvent');
    WhatsAppSession = require('../models/WhatsAppSession');
    WaGalleryPhoto = require('../models/WaGalleryPhoto');
    WaChatMedia = require('../models/WaChatMedia');
    StaffProfile = require('../models/StaffProfile');
    ({ customerRef } = require('../utils/customerPhone'));
    await Promise.all([User, WhatsAppContact, WhatsAppConversation, WhatsAppMessage, WhatsAppFunnelEvent, WhatsAppSession, WaGalleryPhoto, WaChatMedia, StaffProfile].map((M) => M.init()));
    owner = await User.create({ name: 'Manjunath (test)', role: 'owner', phone: '9000000012', password: 'x-test-only', isActive: true });
    asha = await User.create({ name: 'Asha (test)', role: 'telecaller', phone: '9000000011', password: 'x-test-only', isActive: true });
    ravi = await User.create({ name: 'Ravi (test)', role: 'telecaller', phone: '9000000013', password: 'x-test-only', isActive: true });
    const app = express();
    app.use(express.json({ limit: '15mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
    app.use('/api/whatsapp', require('../routes/whatsappRoutes'));
    app.use('/api/whatsapp-chats', require('../routes/waChats'));
    app.use('/api/staff-profile', require('../routes/staffProfile'));
    app.use((err, _req, res, _next) => res.status(500).json({ message: err.message }));
    await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => { if (server) await new Promise((r) => server.close(r)); await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  beforeEach(async () => {
    mockAx.calls = []; mockAx.failSend = false;
    delete process.env.WA_AUTO_HANDBACK_MINUTES;
    await Promise.all([WhatsAppContact, WhatsAppConversation, WhatsAppMessage, WhatsAppFunnelEvent, WhatsAppSession, WaGalleryPhoto, WaChatMedia, StaffProfile].map((M) => M.collection.deleteMany({})));
    const now = Date.now();
    await WhatsAppFunnelEvent.collection.insertMany([A, B, C].map((p, i) => ({ phone: `91${p}`, step: 'AWAITING_PICKUP', language: 'kn', enteredAt: new Date(now - (i + 1) * 60e3) })));
    await WhatsAppContact.collection.insertMany([
      { phone: A, lastInboundAt: new Date(now - 30 * 60e3) },
      { phone: B, lastInboundAt: new Date(now - 60 * 60e3) },
      { phone: C, lastInboundAt: new Date(now - 25 * 3600e3) }, // window closed
    ]);
  });

  const tok = (u) => jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET);
  async function call(user, method, path, body) {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${tok(user)}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* binary */ }
    return { status: res.status, json, text, type: res.headers.get('content-type') };
  }
  const ref = (p) => encodeURIComponent(customerRef(`91${p}`));
  const chatPath = (p, rest = '') => `/api/whatsapp-chats/${ref(p)}${rest}`;
  const assign = async (user, p, userId) => {
    const st = (await call(user, 'GET', chatPath(p))).json.chat;
    return call(user, 'PATCH', chatPath(p, '/assign'), { userId, rev: st.rev });
  };
  // A signed inbound webhook delivery, as Meta sends it.
  async function inbound(p, msg) {
    seq += 1;
    const message = { from: `91${p}`, id: `wamid.IN${Date.now()}${seq}`, timestamp: String(Math.floor(Date.now() / 1000)), ...msg };
    const raw = JSON.stringify({ entry: [{ changes: [{ value: { messages: [message] } }] }] });
    const sig = `sha256=${crypto.createHmac('sha256', process.env.WA_APP_SECRET).update(raw).digest('hex')}`;
    const r = await fetch(`${base}/api/whatsapp/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig }, body: raw });
    expect(r.status).toBe(200);
    return message;
  }
  async function statusReport(wamid, status) {
    const raw = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: wamid, status }] } }] }] });
    const sig = `sha256=${crypto.createHmac('sha256', process.env.WA_APP_SECRET).update(raw).digest('hex')}`;
    await fetch(`${base}/api/whatsapp/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig }, body: raw });
  }
  async function until(fn, ms = 8000) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error('timed out waiting');
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  const settle = () => new Promise((r) => setTimeout(r, 600)); // the webhook is fire-and-forget
  const RAW = /(?<!\d)(91)?9000000\d{3}(?!\d)/;
  const botSendsTo = (p) => mockAx.calls.filter((c) => !c.isMedia && c.body?.to === `91${p}`);

  const waChat = () => require('../services/waChat');
  const MIN = 60e3;
  // Pretend the takeover / last staff reply happened `mins` minutes ago.
  const age = (p, fields) => WhatsAppConversation.updateOne({ phone: p }, { $set: Object.fromEntries(Object.entries(fields).map(([k, mins]) => [k, new Date(Date.now() - mins * MIN)])) });
  const ageStaffMessages = (p, mins) => WhatsAppMessage.updateMany({ phone: p, sender: 'staff' }, { $set: { at: new Date(Date.now() - mins * MIN) } });
  const takeover = async (p, user = asha) => { await assign(owner, p, String(user._id)); expect((await call(user, 'POST', chatPath(p, '/takeover'))).status).toBe(200); };
  const conv = (p) => WhatsAppConversation.findOne({ phone: p }).lean();

  test('no staff reply for 2 h: the customer\'s next message is answered by the bot, exactly as before', async () => {
    await takeover(A);
    await age(A, { modeAt: 121 });
    await inbound(A, { type: 'text', text: { body: 'hi' } });
    await until(() => botSendsTo(A).length >= 1);
    const [sent] = botSendsTo(A);
    expect(sent.body.interactive.action.buttons.map((b) => b.reply.id)).toEqual(['lang_kn', 'lang_en', 'lang_more']); // the bot's own reply
    const c = await conv(A);
    expect(c.mode).toBe('bot');
    expect(c.history.at(-1)).toMatchObject({ type: 'handback', via: 'idle', byName: 'SaveLife (automatic)' });
    expect(c.history.map((h) => h.type)).toEqual(['assigned', 'takeover', 'handback']);
    expect(c.assignedToName).toBe('Asha (test)'); // still assigned — only the bot resumed
  });

  test('under 2 h, or a staff reply inside 2 h: stays human, bot silent', async () => {
    await takeover(A);
    await age(A, { modeAt: 119 });
    await inbound(A, { type: 'text', text: { body: 'hello?' } });
    await settle();
    expect(botSendsTo(A)).toHaveLength(0);
    expect((await conv(A)).mode).toBe('human');

    // Taken over 3 h ago, but replied 30 min ago.
    const s = await call(asha, 'POST', chatPath(A, '/messages'), { text: 'On the way.' });
    expect(s.status).toBe(200);
    expect(s.json.chat.mode.value).toBe('human');
    await age(A, { modeAt: 180, lastStaffReplyAt: 30 });
    await ageStaffMessages(A, 30);
    expect(await waChat().sweepIdle()).toBe(0);
    mockAx.calls = [];
    await inbound(A, { type: 'text', text: { body: 'ok' } });
    await settle();
    expect(botSendsTo(A)).toHaveLength(0);
    expect((await conv(A)).mode).toBe('human');
  });

  test('the message log wins: a reply the conversation never recorded keeps the chat human (and is recorded)', async () => {
    await takeover(A);
    // A reply made before lastStaffReplyAt existed: in the log only.
    await WhatsAppMessage.create({ phone: A, direction: 'outbound', sender: 'staff', senderName: 'Asha (test)', type: 'text', body: 'Earlier reply', status: 'delivered', at: new Date(Date.now() - 20 * MIN) });
    await WhatsAppConversation.updateOne({ phone: A }, { $unset: { lastStaffReplyAt: 1 }, $set: { modeAt: new Date(Date.now() - 5 * 60 * MIN) } });
    expect(await waChat().sweepIdle()).toBe(0);
    const c = await conv(A);
    expect(c.mode).toBe('human');
    expect(Date.now() - new Date(c.lastStaffReplyAt).getTime()).toBeGreaterThan(19 * MIN);
    expect(Date.now() - new Date(c.lastStaffReplyAt).getTime()).toBeLessThan(21 * MIN);
    // A failed send is not a reply.
    await WhatsAppMessage.updateMany({ phone: A }, { $set: { status: 'failed', at: new Date(Date.now() - 10 * MIN) } });
    await WhatsAppConversation.updateOne({ phone: A }, { $unset: { lastStaffReplyAt: 1 } });
    expect(await waChat().sweepIdle()).toBe(1);
    expect((await conv(A)).mode).toBe('bot');
  });

  test('the sweep hands back every overdue chat (and only those), once; nothing is sent', async () => {
    await takeover(A);
    await takeover(B, ravi);
    await takeover(C);
    await age(A, { modeAt: 125 });
    await age(B, { modeAt: 300, lastStaffReplyAt: 130 });
    await age(C, { modeAt: 10 });
    expect(await waChat().sweepIdle()).toBe(2);
    expect(await waChat().sweepIdle()).toBe(0); // idempotent
    expect((await conv(A)).mode).toBe('bot');
    expect((await conv(B)).mode).toBe('bot');
    expect((await conv(C)).mode).toBe('human');
    expect((await conv(A)).history.filter((h) => h.type === 'handback')).toHaveLength(1);
    expect(mockAx.calls).toHaveLength(0);
  });

  test('atomic: a takeover after the chat was read wins over the hand back', async () => {
    await takeover(A);
    await age(A, { modeAt: 200 });
    const stale = await conv(A);
    await call(asha, 'POST', chatPath(A, '/handback'));
    await call(asha, 'POST', chatPath(A, '/takeover')); // fresh takeover: new modeAt
    expect(await waChat().handBackIfIdle(stale)).toBe(false);
    expect((await conv(A)).mode).toBe('human');
  });

  test('a staff reply after an automatic hand back takes the chat over again', async () => {
    await takeover(A);
    await age(A, { modeAt: 150 });
    expect(await waChat().sweepIdle()).toBe(1);
    const s = await call(asha, 'POST', chatPath(A, '/messages'), { text: 'Still with you.' });
    expect(s.status).toBe(200);
    expect(s.json.chat.mode).toMatchObject({ value: 'human', byName: 'Asha (test)' });
    const c = await conv(A);
    expect(c.history.slice(-2).map((h) => [h.type, h.via])).toEqual([['handback', 'idle'], ['takeover', 'reply']]);
    expect(Date.now() - new Date(c.lastStaffReplyAt).getTime()).toBeLessThan(MIN);
    expect(new Date(s.json.chat.mode.autoHandbackAt).getTime() - new Date(c.lastStaffReplyAt).getTime()).toBe(120 * MIN);
  });

  test('the open thread shows it: GET messages hands back an overdue chat and carries the event', async () => {
    await takeover(A);
    await age(A, { modeAt: 130 });
    const t = await call(asha, 'GET', chatPath(A, '/messages'));
    expect(t.status).toBe(200);
    expect(t.json.chat.mode.value).toBe('bot');
    expect(t.json.chat.mode.autoHandbackAt).toBeNull();
    expect(t.json.events.at(-1)).toMatchObject({ type: 'handback', via: 'idle' });
    expect(t.json.chat.actions.takeover.enabled).toBe(true);
  });

  test('chat state and the conversation list carry autoHandbackAt (takeover + 120 min)', async () => {
    await takeover(A);
    await age(A, { modeAt: 30 });
    const st = (await call(asha, 'GET', chatPath(A))).json.chat;
    const c = await conv(A);
    expect(st.mode.autoHandbackMinutes).toBe(120);
    expect(new Date(st.mode.autoHandbackAt).getTime()).toBe(new Date(c.modeAt).getTime() + 120 * MIN);
    const list = await call(owner, 'GET', '/api/whatsapp/conversations?bucket=all');
    expect(list.status).toBe(200);
    const row = list.json.conversations.find((r) => r.customerRef === customerRef(`91${A}`));
    expect(new Date(row.mode.autoHandbackAt).getTime()).toBe(new Date(c.modeAt).getTime() + 120 * MIN);
    const rowB = list.json.conversations.find((r) => r.customerRef === customerRef(`91${B}`));
    expect(rowB.mode).toMatchObject({ value: 'bot', autoHandbackAt: null });
  });

  test('owner list: every human-mode chat, soonest hand back first; telecallers 403; numbers for the owner only', async () => {
    await takeover(A);
    await takeover(B, ravi);
    await age(A, { modeAt: 100 });
    await age(B, { modeAt: 20 });
    expect((await call(ravi, 'POST', chatPath(B, '/messages'), { text: 'Ambulance booked, 98450 12345 is the driver.' })).status).toBe(200);
    await takeover(C);
    await age(C, { modeAt: 500 }); // overdue: handed back before listing
    expect((await call(asha, 'GET', '/api/whatsapp-chats/human-mode')).status).toBe(403);
    expect((await call(null, 'GET', '/api/whatsapp-chats/human-mode')).status).toBe(401);
    const r = await call(owner, 'GET', '/api/whatsapp-chats/human-mode');
    expect(r.status).toBe(200);
    expect(r.json.autoHandbackMinutes).toBe(120);
    expect(r.json.chats.map((x) => x.customerRef)).toEqual([customerRef(`91${A}`), customerRef(`91${B}`)]);
    const [a, b] = r.json.chats;
    expect(a).toMatchObject({ phone: A, assignee: { name: 'Asha (test)' }, mode: { value: 'human', byName: 'Asha (test)' }, lastStaffReplyAt: null, window: { open: true } });
    expect(new Date(a.mode.autoHandbackAt).getTime() - Date.now()).toBeGreaterThan(19 * MIN);
    expect(new Date(a.mode.autoHandbackAt).getTime() - Date.now()).toBeLessThan(21 * MIN);
    expect(b).toMatchObject({ phone: B, assignee: { name: 'Ravi (test)' }, lastMessage: { sender: 'staff' } });
    expect(Date.now() - new Date(b.lastStaffReplyAt).getTime()).toBeLessThan(MIN);
    expect(b.lastMessage.preview).toContain('98450 12345'); // the owner sees digits
    expect((await conv(C)).mode).toBe('bot');
  });

  test('WA_AUTO_HANDBACK_MINUTES=0 turns it off; =30 shortens it', async () => {
    await takeover(A);
    await age(A, { modeAt: 600 });
    process.env.WA_AUTO_HANDBACK_MINUTES = '0';
    expect(await waChat().sweepIdle()).toBe(0);
    await inbound(A, { type: 'text', text: { body: 'hi' } });
    await settle();
    expect(botSendsTo(A)).toHaveLength(0);
    expect((await call(asha, 'GET', chatPath(A))).json.chat.mode).toMatchObject({ value: 'human', autoHandbackAt: null, autoHandbackMinutes: null });
    process.env.WA_AUTO_HANDBACK_MINUTES = '30';
    await age(A, { modeAt: 31 });
    expect(await waChat().sweepIdle()).toBe(1);
  });

  test('the conversation list hands back overdue chats before building its cards', async () => {
    await takeover(A);
    await age(A, { modeAt: 140 });
    const list = await call(asha, 'GET', '/api/whatsapp/conversations?bucket=all&assignee=me');
    const row = list.json.conversations.find((r) => r.customerRef === customerRef(`91${A}`));
    expect(row.mode).toMatchObject({ value: 'bot', autoHandbackAt: null });
    expect((await conv(A)).history.at(-1)).toMatchObject({ type: 'handback', via: 'idle' });
  });

  test('bot-mode chats are never touched', async () => {
    await assign(owner, A, String(asha._id));
    await WhatsAppConversation.updateOne({ phone: A }, { $set: { modeAt: new Date(Date.now() - 900 * MIN) } });
    const before = await conv(A);
    expect(await waChat().sweepIdle()).toBe(0);
    expect(await conv(A)).toEqual(before);
  });
});
