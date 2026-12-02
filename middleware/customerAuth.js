'use strict';
const jwt = require('jsonwebtoken');
const { normalisePhone } = require('../utils/phone');

exports.requireCustomer = (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) throw new Error('Missing login');
    const claims = jwt.verify(header.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
    const phone = normalisePhone(claims.phone);
    if (claims.role !== 'customer' || !/^[6-9]\d{9}$/.test(phone)) throw new Error('Not a customer');
    req.customerPhone = phone;
    return next();
  } catch {
    return res.status(401).json({ success: false, message: 'Please sign in again to view or pay for your bookings.' });
  }
};
