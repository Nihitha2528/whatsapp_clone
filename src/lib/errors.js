'use strict';
const logger = require('./logger');
const env = require('../config/env');

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (msg, details) => new AppError(400, 'bad_request', msg, details);
const unauthorized = (msg = 'Authentication required') => new AppError(401, 'unauthorized', msg);
const forbidden = (msg = 'You do not have access to this resource') => new AppError(403, 'forbidden', msg);
const unavailable = (msg = 'Service temporarily unavailable') => new AppError(503, 'auth_unavailable', msg);
const notFound = (msg = 'Not found') => new AppError(404, 'not_found', msg);

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Translate a Supabase/PostgREST/Storage error into an AppError.
 * Messages are only exposed for errors we raised ourselves in SQL (SQLSTATE P0001);
 * anything unexpected is logged and returned as a generic 500.
 */
function fromSupabase(error) {
  if (!error) return null;
  const code = error.code || '';
  const msg = error.message || 'Unexpected database error';
  if (code === 'P0001') return badRequest(msg);
  if (code === '42501' || /row-level security/i.test(msg)) {
    logger.warn('forbidden_by_database', { code, message: msg, hint: error.hint });
    // In development include the real reason so setup problems are easy to diagnose.
    return forbidden(env.isProd ? undefined : `You do not have access to this resource (${msg})`);
  }
  if (code === 'PGRST116') return notFound();
  if (code === '23505') return new AppError(409, 'conflict', 'This resource already exists');
  if (code === '23503') return badRequest('Referenced resource does not exist');
  if (code === '23514' || code === '22P02' || code === '22001') return badRequest('Invalid value supplied');
  if (['PGRST202', 'PGRST205', '42883', '42P01'].includes(code))
    return new AppError(503, 'schema_missing', 'Database is not set up yet. Run supabase/schema.sql in the Supabase SQL Editor.');
  if (error.status === 401 || /jwt/i.test(msg)) return unauthorized('Session expired, please sign in again');
  if (error.status === 404 || error.statusCode === '404') return notFound();
  logger.error('supabase_error', { code, message: msg, hint: error.hint });
  return new AppError(500, 'internal_error', 'Something went wrong');
}

/** Unwrap a `{ data, error }` result, throwing a mapped AppError on failure. */
function unwrap({ data, error }) {
  if (error) throw fromSupabase(error);
  return data;
}

module.exports = { AppError, unavailable, badRequest, unauthorized, forbidden, notFound, asyncHandler, fromSupabase, unwrap };
