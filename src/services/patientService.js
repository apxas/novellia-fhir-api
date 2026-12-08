// Reads patients, and builds the per-patient summary.
const { normalize, PATIENT_SECTION_TYPES } = require('../fhir/normalize');

const toPatient = (row) => ({
  id: row.id,
  name: row.full_name,
  givenName: row.given_name,
  familyName: row.family_name,
  gender: row.gender,
  birthDate: row.birth_date,
  active: row.active === null ? null : Boolean(row.active),
});

// Makes a search term match literally in a SQL LIKE (so "%" is not a wildcard).
const likeLiteral = (term) => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function createPatientService(db, records) {
  // filters: { name, gender, limit, offset }. `name` matches any part of the name, ignoring case.
  function list({ name, gender, limit = 50, offset = 0 } = {}) {
    const where = [];
    const params = [];
    if (name) { where.push("full_name LIKE ? ESCAPE '\\'"); params.push(likeLiteral(name)); }
    if (gender) { where.push('gender = ?'); params.push(gender); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM patients ${clause}`).get(...params).n;
    const rows = db.prepare(`SELECT * FROM patients ${clause} ORDER BY family_name, given_name, id LIMIT ? OFFSET ?`).all(...params, limit, offset);
    return { data: rows.map(toPatient), pagination: { total, limit, offset } };
  }

  function get(id) {
    const row = db.prepare('SELECT * FROM patients WHERE id = ?').get(id);
    return row ? toPatient(row) : null;
  }

  // Held records that name this patient, exactly or with only upper/lower case differing.
  // Shown wherever the patient's data is shown, so nobody assumes the picture is complete.
  function awaitingReview(patientId) {
    const rows = db.prepare(`SELECT * FROM inbound_log WHERE status = 'held' AND (patient_id = ? OR likely_patient_id = ?) ORDER BY id`)
      .all(patientId, patientId);
    return rows.map((row) => {
      const fields = normalize(JSON.parse(row.raw_text));
      return {
        inboundId: row.id,
        resourceType: row.resource_type,
        resourceId: row.resource_id,
        reason: row.reason_code,
        detail: row.reason_detail,
        display: fields.display,
        date: fields.date,
        receivedAt: row.received_at,
      };
    });
  }

  function summary(patientId) {
    const patient = get(patientId);
    if (!patient) return null;
    const live = (type, extra = '') => db.prepare(
      `SELECT * FROM resources WHERE patient_id = ? AND resource_type = ? AND ${records.NOT_IN_ERROR} ${extra}
       ORDER BY date IS NULL, date DESC, id`).all(patientId, type).map((r) => records.present(r));

    // Newest result for each test.
    const latestByCode = new Map();
    for (const o of live('Observation')) {
      const key = o.code ?? o.display;
      if (!latestByCode.has(key)) latestByCode.set(key, o);
    }

    // The summary is a snapshot: these three sections show only the newest few. `totals` says how many
    // there are in all; the full, filterable lists are the patient's procedures, documents and other collections.
    const procedures = live('Procedure');
    const documents = live('DocumentReference');
    // Records of any other FHIR type that name this patient (allergies, immunizations, ...).
    const other = records.search({ patientId, excludeTypes: PATIENT_SECTION_TYPES, limit: 20, offset: 0 });

    return {
      patient,
      activeConditions: live('Condition', "AND status IN ('active', 'recurrence', 'relapse')"),
      activeMedications: live('MedicationRequest', "AND status = 'active'"),
      latestObservations: [...latestByCode.values()],
      recentProcedures: procedures.slice(0, 5),
      recentDocuments: documents.slice(0, 5),
      otherRecords: other.data,
      totals: { recentProcedures: procedures.length, recentDocuments: documents.length, otherRecords: other.pagination.total },
      awaitingReview: awaitingReview(patientId),
    };
  }

  return { list, get, summary, awaitingReview };
}

module.exports = { createPatientService };
