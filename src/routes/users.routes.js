'use strict';
const router = require('express').Router();
const S = require('../schemas');
const validate = require('../middleware/validate');
const { asyncHandler } = require('../lib/errors');
const profiles = require('../services/profileService');

router.get('/', validate({ query: S.searchUsersQuery }), asyncHandler(async (req, res) => {
  res.json({ data: await profiles.searchUsers(req.db, req.query) });
}));

module.exports = router;
