const path = require('path');
const express = require('express');
const { patientRoutes } = require('./routes/patients');
const { recordRoutes } = require('./routes/records');
const { adminRoutes } = require('./routes/admin');

// Services are passed in so tests can build the app around stand-ins.
function createApp(services) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (req, res) => res.json({ status: 'ok' }));
  app.use('/patients', patientRoutes(services));
  app.use('/records', recordRoutes(services));
  app.use('/admin', adminRoutes(services));
  // The admin page (public/admin.html): a thin UI over the endpoints above.
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.use((req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: `No route for ${req.method} ${req.path}` } });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    const expected = Boolean(err.status); // thrown on purpose, so its message is safe to show
    if (!expected && status >= 500) console.error(err);
    res.status(status).json({
      error: {
        code: err.code || (status === 400 ? 'bad_request' : 'internal_error'),
        message: expected || status < 500 ? err.message : 'Something went wrong',
      },
    });
  });

  return app;
}

module.exports = { createApp };
