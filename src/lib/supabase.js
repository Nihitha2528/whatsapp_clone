'use strict';
const { createClient } = require('@supabase/supabase-js');
const env = require('../config/env');

const baseOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

/** Anonymous client: used only to verify JWTs and for public RPCs. */
const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, baseOptions);

/** Service client (optional). Bypasses RLS: never use it for anything driven directly by user input on user data. */
const admin = env.SUPABASE_SERVICE_ROLE_KEY ? createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, baseOptions) : null;

/** Per-request client that acts *as the user*, so Postgres RLS and Storage policies are enforced for every query. */
function forUser(token) {
  return createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    ...baseOptions,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

module.exports = { anon, admin, forUser };
