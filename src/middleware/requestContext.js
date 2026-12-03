'use strict';
const { randomUUID } = require('crypto');
const logger = require('../lib/logger');

/** Attach a request id and emit one structured access-log line per request. */
module.exports = function requestContext(req, res, next) {
  req.id = req.get('x-request-id') || randomUUID();
  res.setHeader('x-request-id', req.id);
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    if (req.path === '/health') return;
    logger.info('request', {
      id: req.id,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      status: res.statusCode,
      ms: Number(process.hrtime.bigint() - start) / 1e6,
      user: req.user?.id,
    });
  });
  next();
};
