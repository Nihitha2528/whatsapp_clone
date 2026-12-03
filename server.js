'use strict';
const env = require('./src/config/env');
const logger = require('./src/lib/logger');
const createApp = require('./src/app');

const server = createApp().listen(env.PORT, () => {
  logger.info('server_started', { port: env.PORT, env: env.NODE_ENV, url: `http://localhost:${env.PORT}` });
});

// Fail loudly at startup if Supabase is unreachable or schema.sql was not run.
require('./src/services/authService').getStatus().then((s) => {
  if (s.supabase === 'ok' && s.schema === 'ok') logger.info('setup_check_ok');
  else logger.warn('setup_check_failed', { ...s, hint: 'Check SUPABASE_URL / SUPABASE_ANON_KEY and run supabase/schema.sql' });
}).catch((e) => logger.warn('setup_check_error', { message: e.message }));

function shutdown(signal) {
  logger.info('shutdown', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => logger.error('unhandled_rejection', { reason: String(reason) }));
process.on('uncaughtException', (err) => {
  logger.error('uncaught_exception', { message: err.message, stack: err.stack });
  shutdown('uncaughtException');
});
