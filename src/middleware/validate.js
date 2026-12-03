'use strict';
const { badRequest } = require('../lib/errors');

/** validate({ body, query, params }) -> parses with zod and replaces the request values with the parsed result. */
module.exports = (schemas) => (req, res, next) => {
  for (const part of ['params', 'query', 'body']) {
    if (!schemas[part]) continue;
    const result = schemas[part].safeParse(req[part] ?? {});
    if (!result.success) {
      const details = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
      return next(badRequest(details[0] ? `${details[0].field ? details[0].field + ': ' : ''}${details[0].message}` : 'Invalid request', details));
    }
    req[part] = result.data;
  }
  next();
};
