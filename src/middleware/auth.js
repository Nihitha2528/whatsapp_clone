'use strict';
const crypto = require('crypto');
const { anon, forUser } = require('../lib/supabase');
const { unauthorized, unavailable, asyncHandler } = require('../lib/errors');
const logger = require('../lib/logger');

// Tiny TTL cache so a burst of API calls doesn't hit Supabase Auth every time.
const TTL_MS = 30_000;
const MAX_ENTRIES = 5_000;
const cache = new Map();
const keyOf = (token) => crypto.createHash('sha256').update(token).digest('hex');

function remember(key, user) {
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(key, { user, expires: Date.now() + TTL_MS });
}

/**
 * Verifies the Supabase access token sent by the browser and exposes:
 *   req.user  -> { id, email }
 *   req.db    -> Supabase client acting as that user (RLS enforced)
 */
module.exports = asyncHandler(async function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) throw unauthorized();
  const token = match[1].trim();

  const key = keyOf(token);
  let entry = cache.get(key);
  if (!entry || entry.expires < Date.now()) {
    const { data, error } = await anon.auth.getUser(token);
    if (error || !data?.user) {
      cache.delete(key);
      // Only a definite rejection by Supabase Auth means "bad token". Network/5xx problems must NOT log the user out.
      const rejected = !error || (error.name === 'AuthApiError' && error.status >= 400 && error.status < 500) || error.name === 'AuthSessionMissingError';
      if (!rejected) {
        logger.error('auth_verify_unavailable', { name: error.name, message: error.message, status: error.status, cause: error.cause?.code });
        throw unavailable('The server cannot reach Supabase Auth right now. Check SUPABASE_URL and your internet connection.');
      }
      throw unauthorized('Invalid or expired session');
    }
    remember(key, { id: data.user.id, email: data.user.email });
    entry = cache.get(key);
  }

  req.user = entry.user;
  req.token = token;
  req.db = forUser(token);
  next();
});
