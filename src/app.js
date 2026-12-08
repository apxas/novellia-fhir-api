const express = require('express');

// Services are passed in so tests can build the app around stand-ins.
function createApp(services = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  app.use((req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: `No route for ${req.method} ${req.path}` } });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({
      error: {
        code: err.code || (status === 400 ? 'bad_request' : 'internal_error'),
        message: status >= 500 ? 'Something went wrong' : err.message,
      },
    });
  });

  return app;
}

module.exports = { createApp };
