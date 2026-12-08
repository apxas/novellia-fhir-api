const express = require('express');
const { text, paging, given, recordFilters, found } = require('../http');
const { notFound } = require('../errors');
const { PATIENT_SECTION_TYPES } = require('../fhir/normalize');

// /patients/:id/<collection> → the record type it lists.
const COLLECTIONS = {
  conditions: 'Condition',
  medications: 'MedicationRequest',
  observations: 'Observation',
  procedures: 'Procedure',
  documents: 'DocumentReference',
};

function patientRoutes({ patients, records }) {
  const router = express.Router();

  router.get('/', (req, res) => {
    res.json(patients.list(given({ name: text(req.query, 'name'), gender: text(req.query, 'gender'), ...paging(req.query) })));
  });

  router.get('/:id', (req, res) => {
    res.json(found(patients.get(req.params.id), 'Patient'));
  });

  router.get('/:id/summary', (req, res) => {
    res.json(found(patients.summary(req.params.id), 'Patient'));
  });

  // One type of record for one patient, plus anything held for review that names them.
  // "other" lists every type that has no collection of its own, optionally narrowed with ?type=.
  router.get('/:id/:collection', (req, res) => {
    const { collection } = req.params;
    const type = COLLECTIONS[collection];
    if (!type && collection !== 'other') throw notFound(`No route for ${req.method} ${req.originalUrl.split('?')[0]}`);
    const scope = type ? { type } : given({ excludeTypes: PATIENT_SECTION_TYPES, type: text(req.query, 'type') });
    const filters = recordFilters(req.query);
    found(patients.get(req.params.id), 'Patient');
    const result = records.search({ ...scope, patientId: req.params.id, ...filters });
    res.json({ ...result, awaitingReview: patients.awaitingReview(req.params.id) });
  });

  return router;
}

module.exports = { patientRoutes, COLLECTIONS };
