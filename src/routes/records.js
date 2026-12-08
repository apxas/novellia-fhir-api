const express = require('express');
const { text, bool, given, recordFilters, found } = require('../http');

function recordRoutes({ records }) {
  const router = express.Router();

  router.get('/', (req, res) => {
    res.json(records.search(given({
      type: text(req.query, 'type'),
      patientId: text(req.query, 'patientId'),
      ...recordFilters(req.query),
    })));
  });

  router.get('/:type/:id', (req, res) => {
    const includeRaw = bool(req.query, 'includeRaw');
    res.json(found(records.get(req.params.type, req.params.id, { includeRaw }), 'Record'));
  });

  router.get('/:type/:id/history', (req, res) => {
    res.json({ data: found(records.history(req.params.type, req.params.id), 'Record') });
  });

  return router;
}

module.exports = { recordRoutes };
