'use strict';
require('dotenv').config();
const { z } = require('zod');

// Treat empty strings (e.g. "TURN_URL=") as "not set".
const clean = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ''));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  CORS_ORIGINS: z.string().default(''),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(20),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20).optional(),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(500).default(50),
  TURN_URL: z.string().optional(),
  TURN_USERNAME: z.string().optional(),
  TURN_CREDENTIAL: z.string().optional(),
});

const parsed = schema.safeParse(clean);
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`\nInvalid environment configuration:\n${lines}\n\nCopy .env.example to .env and fill in your Supabase values.\n`);
  process.exit(1);
}

const env = parsed.data;
if (/YOUR_PROJECT|YOUR_SUPABASE/i.test(env.SUPABASE_URL + env.SUPABASE_ANON_KEY)) {
  console.error('\n.env still contains placeholder values. Put your real SUPABASE_URL and SUPABASE_ANON_KEY\n(Supabase dashboard -> Project Settings -> API), then restart.\n');
  process.exit(1);
}
module.exports = {
  ...env,
  isProd: env.NODE_ENV === 'production',
  corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
  maxUploadBytes: env.MAX_UPLOAD_MB * 1024 * 1024,
  mediaBucket: 'chat-media',
};
