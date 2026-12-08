const express = require('express');
const { INBOUND_STATUSES, text, oneOf, paging, given, idParam, whoAndWhy, resourceBody, found } = require('../http');
const { badRequest } = require('../errors');

function adminRoutes({ admin }) {
  const router = express.Router();

  // The inbound log: everything that arrived, with its status and reason.
  router.get('/inbound', (req, res) => {
    res.json(admin.listInbound(given({
      status: oneOf(req.query, 'status', INBOUND_STATUSES),
      reason: text(req.query, 'reason'),
      patientId: text(req.query, 'patientId'),
      ...paging(req.query),
    })));
  });

  router.get('/inbound/:id', (req, res) => {
    res.json(found(admin.getInbound(idParam(req.params.id)), 'Inbound entry'));
  });

  // Resubmit a held entry with a corrected resource.
  router.post('/inbound/:id/correction', (req, res) => {
    const id = idParam(req.params.id);
    const body = { resource: resourceBody(req.body), ...whoAndWhy(req.body) };
    res.status(201).json(admin.correct(id, body));
  });

  router.post('/inbound/:id/dismiss', (req, res) => {
    res.json(admin.dismiss(idParam(req.params.id), whoAndWhy(req.body)));
  });

  // Replace a live record with a new version.
  router.put('/records/:type/:id', (req, res) => {
    const { type, id } = req.params;
    const resource = resourceBody(req.body);
    if (resource.resourceType !== type || resource.id !== id) {
      throw badRequest('resource.resourceType and resource.id must match the address');
    }
    res.json(admin.updateRecord(type, id, { resource, ...whoAndWhy(req.body) }));
  });

  // Mark a live record as entered in error. Nothing is deleted.
  router.post('/records/:type/:id/retract', (req, res) => {
    res.json(admin.retractRecord(req.params.type, req.params.id, whoAndWhy(req.body)));
  });

  router.get('/overview', (req, res) => {
    res.json(admin.overview());
  });

  router.get('/patients/:id/audit', (req, res) => {
    res.json(found(admin.patientAudit(req.params.id), 'Patient'));
  });

  return router;
}

module.exports = { adminRoutes };
