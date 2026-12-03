'use strict';
const { anon, admin } = require('../lib/supabase');
const { unwrap, AppError } = require('../lib/errors');

async function isUsernameAvailable(username) {
  return Boolean(unwrap(await anon.rpc('username_available', { u: username })));
}

/**
 * Account recovery helper. Requires SUPABASE_SERVICE_ROLE_KEY because the SQL function is
 * not callable by anon/authenticated roles. The route is strictly rate limited, and the
 * response never reveals whether an email is registered.
 */
async function recoverUsername(email) {
  if (!admin) throw new AppError(501, 'not_configured', 'Username recovery is not enabled on this server');
  const username = unwrap(await admin.rpc('recover_username', { lookup_email: email }));
  return username || null;
}

/** Setup diagnostics for the sign-in screen: is Supabase reachable, is the key valid, is schema.sql installed? */
async function getStatus() {
  const { error } = await anon.rpc('username_available', { u: 'setup_check' });
  if (!error) return { supabase: 'ok', schema: 'ok' };
  const msg = error.message || '';
  if (['PGRST202', '42883'].includes(error.code) || /could not find the function/i.test(msg)) return { supabase: 'ok', schema: 'missing' };
  if (/invalid api key|jwt|apikey/i.test(msg)) return { supabase: 'bad_key', schema: 'unknown' };
  return { supabase: 'unreachable', schema: 'unknown', detail: msg.slice(0, 120) };
}

module.exports = { isUsernameAvailable, recoverUsername, getStatus };
