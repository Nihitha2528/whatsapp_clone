'use strict';
const router = require('express').Router();
const requireAuth = require('../middleware/auth');

router.use('/auth', require('./auth.routes'));
router.use('/me', requireAuth, require('./me.routes'));
router.use('/users', requireAuth, require('./users.routes'));
router.use('/chats', requireAuth, require('./chats.routes'));
router.use('/messages', requireAuth, require('./messages.routes'));

module.exports = router;
