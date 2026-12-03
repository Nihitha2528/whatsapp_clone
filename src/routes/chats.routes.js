'use strict';
const router = require('express').Router();
const S = require('../schemas');
const validate = require('../middleware/validate');
const limits = require('../middleware/rateLimit');
const { asyncHandler } = require('../lib/errors');
const chats = require('../services/chatService');
const messages = require('../services/messageService');
const media = require('../services/mediaService');

router.get('/', asyncHandler(async (req, res) => {
  res.json({ data: await chats.listChats(req.db) });
}));

router.post('/direct', validate({ body: S.directChatBody }), asyncHandler(async (req, res) => {
  res.json({ data: await chats.openDirectChat(req.db, req.body.userId) });
}));

router.post('/group', validate({ body: S.groupChatBody }), asyncHandler(async (req, res) => {
  res.status(201).json({ data: await chats.createGroup(req.db, req.body) });
}));

router.get('/:id', validate({ params: S.idParam }), asyncHandler(async (req, res) => {
  res.json({ data: await chats.getChat(req.db, req.params.id) });
}));

router.patch('/:id', validate({ params: S.idParam, body: S.renameChatBody }), asyncHandler(async (req, res) => {
  res.json({ data: await chats.renameGroup(req.db, req.params.id, req.body.name) });
}));

router.post('/:id/members', validate({ params: S.idParam, body: S.addMembersBody }), asyncHandler(async (req, res) => {
  res.status(201).json({ data: await chats.addMembers(req.db, req.params.id, req.body.userIds) });
}));

router.delete('/:id/members/:userId', validate({ params: S.chatMemberParams }), asyncHandler(async (req, res) => {
  await chats.removeMember(req.db, req.params.id, req.params.userId);
  res.status(204).end();
}));

router.post('/:id/leave', validate({ params: S.idParam }), asyncHandler(async (req, res) => {
  await chats.removeMember(req.db, req.params.id, req.user.id);
  res.status(204).end();
}));

router.get('/:id/messages', validate({ params: S.idParam, query: S.listMessagesQuery }), asyncHandler(async (req, res) => {
  res.json({ data: await messages.listMessages(req.db, req.user.id, req.params.id, req.query) });
}));

router.post('/:id/messages', limits.sendMessage, validate({ params: S.idParam, body: S.sendMessageBody }), asyncHandler(async (req, res) => {
  res.status(201).json({ data: await messages.sendMessage(req.db, req.user.id, req.params.id, req.body) });
}));

router.post('/:id/read', validate({ params: S.idParam }), asyncHandler(async (req, res) => {
  res.json({ data: { marked: await messages.markChatRead(req.db, req.params.id) } });
}));

router.post('/:id/uploads', limits.upload, validate({ params: S.idParam, body: S.uploadBody }), asyncHandler(async (req, res) => {
  res.status(201).json({ data: await media.createUpload(req.db, req.user.id, req.params.id, req.body) });
}));

module.exports = router;
