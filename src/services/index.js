const { createIngestService } = require('./ingestService');
const { createRecordService } = require('./recordService');
const { createPatientService } = require('./patientService');
const { createAdminService } = require('./adminService');

// Builds the services the routes use (see docs/PLAN.md section 6).
function createServices(db) {
  const ingest = createIngestService(db);
  const records = createRecordService(db);
  const patients = createPatientService(db, records);
  const admin = createAdminService(db, ingest);
  return { ingest, records, patients, admin };
}

module.exports = { createServices };
