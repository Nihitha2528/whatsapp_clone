'use strict';
const router = require('express').Router();
const S = require('../schemas');
const validate = require('../middleware/validate');
const limits = require('../middleware/rateLimit');
const { asyncHandler } = require('../lib/errors');
const auth = require('../services/authService');

// Public (no JWT) helpers used by the sign-up / recovery screens.
router.get('/username-available', limits.publicAuth, validate({ query: S.usernameQuery }), asyncHandler(async (req, res) => {
  res.json({ data: { available: await auth.isUsernameAvailable(req.query.username) } });
}));

router.get('/status', limits.publicAuth, asyncHandler(async (req, res) => {
  res.json({ data: await auth.getStatus() });
}));

router.post('/recover-username', limits.recovery, validate({ body: S.recoverUsernameBody }), asyncHandler(async (req, res) => {
  const username = await auth.recoverUsername(req.body.email);
  res.json({ data: { username } });
}));

module.exports = router;
