const { notImplemented } = require('../errors');

// The contract between routes and services (see docs/PLAN.md section 6).
// Stage 2: every method throws until the services are built.
const stub = (name, methods) =>
  Object.fromEntries(methods.map((m) => [m, () => { throw notImplemented(`${name}.${m}`); }]));

function createServices(db) { // eslint-disable-line no-unused-vars
  return {
    ingest: stub('ingest', ['loadFile', 'loadLines']),
    patients: stub('patients', ['list', 'get', 'summary', 'awaitingReview']),
    records: stub('records', ['search', 'get', 'history']),
    admin: stub('admin', ['listInbound', 'getInbound', 'correct', 'dismiss', 'updateRecord', 'retractRecord', 'overview', 'patientAudit']),
  };
}

module.exports = { createServices };
