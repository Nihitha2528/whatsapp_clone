'use strict';
const router = require('express').Router();
const S = require('../schemas');
const validate = require('../middleware/validate');
const { asyncHandler } = require('../lib/errors');
const profiles = require('../services/profileService');
const env = require('../config/env');

router.get('/', asyncHandler(async (req, res) => {
  res.json({ data: await profiles.getMe(req.db, req.user.id) });
}));

router.patch('/', validate({ body: S.updateProfileBody }), asyncHandler(async (req, res) => {
  res.json({ data: await profiles.updateMe(req.db, req.user.id, req.body) });
}));

/** Runtime config for the client (ICE servers, upload limits). TURN credentials are only handed to signed-in users. */
router.get('/config', (req, res) => {
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (env.TURN_URL) iceServers.push({ urls: env.TURN_URL, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL });
  res.json({ data: { iceServers, maxUploadBytes: env.maxUploadBytes } });
});

module.exports = router;
