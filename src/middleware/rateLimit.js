'use strict';
const rateLimit = require('express-rate-limit');

const handler = (req, res) =>
  res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests, please slow down.' } });

const make = (windowMs, limit, extra = {}) =>
  rateLimit({ windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false, handler, ...extra });

module.exports = {
  /** Baseline for the whole API, per IP. */
  api: make(60_000, 300),
  /** Unauthenticated, enumeration-prone endpoints. */
  publicAuth: make(15 * 60_000, 150),
  recovery: make(60 * 60_000, 5),
  /** Per-user limits for authenticated write paths (runs after requireAuth). */
  sendMessage: make(60_000, 90, { keyGenerator: (req) => req.user.id }),
  upload: make(60_000, 20, { keyGenerator: (req) => req.user.id }),
};
