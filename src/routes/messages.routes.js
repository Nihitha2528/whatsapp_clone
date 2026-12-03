'use strict';
const router = require('express').Router();
const S = require('../schemas');
const validate = require('../middleware/validate');
const { asyncHandler } = require('../lib/errors');
const messages = require('../services/messageService');

router.get('/:id', validate({ params: S.idParam }), asyncHandler(async (req, res) => {
  res.json({ data: await messages.getMessage(req.db, req.user.id, req.params.id) });
}));

router.patch('/:id', validate({ params: S.idParam, body: S.editMessageBody }), asyncHandler(async (req, res) => {
  res.json({ data: await messages.editMessage(req.db, req.user.id, req.params.id, req.body.content) });
}));

router.delete('/:id', validate({ params: S.idParam }), asyncHandler(async (req, res) => {
  await messages.deleteMessage(req.db, req.user.id, req.params.id);
  res.status(204).end();
}));

/** Toggles the caller's reaction: adds it if absent, removes it if present. */
router.put('/:id/reactions', validate({ params: S.idParam, body: S.reactionBody }), asyncHandler(async (req, res) => {
  res.json({ data: await messages.toggleReaction(req.db, req.user.id, req.params.id, req.body.emoji) });
}));

module.exports = router;
