'use strict';
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const env = require('./config/env');
const requestContext = require('./middleware/requestContext');
const limits = require('./middleware/rateLimit');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

module.exports = function createApp() {
  const app = express();
  const supabaseHost = new URL(env.SUPABASE_URL).host;

  app.disable('x-powered-by');
  if (env.TRUST_PROXY) app.set('trust proxy', env.TRUST_PROXY);

  app.use(requestContext);
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", 'https://cdn.jsdelivr.net'],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:', `https://${supabaseHost}`],
          mediaSrc: ["'self'", 'blob:', `https://${supabaseHost}`],
          connectSrc: ["'self'", `https://${supabaseHost}`, `wss://${supabaseHost}`],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          ...(env.isProd ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(compression());
  app.use(cors({ origin: env.corsOrigins.length ? env.corsOrigins : false, maxAge: 600 }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (req, res) => res.json({ ok: true, service: 'WhatsChat', uptime: process.uptime() }));

  // Public client config. Only the anon key is exposed; Row Level Security protects the data.
  app.get('/config.js', (req, res) => {
    res.type('application/javascript').set('Cache-Control', 'no-store');
    res.send(`window.APP_CONFIG=${JSON.stringify({ supabaseUrl: env.SUPABASE_URL, supabaseKey: env.SUPABASE_ANON_KEY })};`);
  });

  app.use('/api', limits.api, require('./routes'));
  app.use('/api', notFoundHandler);

  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: env.isProd ? '1h' : 0, index: false }));
  app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  app.use(errorHandler);
  return app;
};
