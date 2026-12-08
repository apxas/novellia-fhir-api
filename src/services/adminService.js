// The review-and-correct workflow: look at what was held, fix or dismiss it,
// and change or retract live records. Every write is logged with who and why.
const { notFound, conflict } = require('../errors');
const { toEntry } = require('./ingestService');

const VERIFICATION_SYSTEM = 'http://terminology.hl7.org/CodeSystem/condition-ver-status';

function createAdminService(db, ingest) {
  const row = (id) => db.prepare('SELECT * FROM inbound_log WHERE id = ?').get(id);
  const entry = (id) => toEntry(row(id));

  function heldRow(id) {
    const found = row(id);
    if (!found) throw notFound(`Inbound entry ${id} not found`);
    if (found.status !== 'held') throw conflict(`Inbound entry ${id} is ${found.status}, not held`);
    return found;
  }

  function liveRow(type, id) {
    const found = db.prepare('SELECT * FROM resources WHERE resource_type = ? AND id = ?').get(type, id);
    if (!found) throw notFound(`${type}/${id} not found`);
    return found;
  }

  function closeEntry(id, status, { submittedBy, note }) {
    const at = new Date().toISOString();
    db.prepare('UPDATE inbound_log SET status = ?, resolved_at = ? WHERE id = ?').run(status, at, id);
    db.prepare('INSERT INTO inbound_events (inbound_id, status, reason_code, reason_detail, actor, occurred_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, status, null, note, submittedBy, at);
  }

  // filters: { status, reason, patientId, limit, offset }. patientId matches exact and case-only links.
  function listInbound({ status, reason, patientId, limit = 50, offset = 0 } = {}) {
    const where = [];
    const params = [];
    if (status) { where.push('status = ?'); params.push(status); }
    if (reason) { where.push('reason_code = ?'); params.push(reason); }
    if (patientId) { where.push('(patient_id = ? OR likely_patient_id = ?)'); params.push(patientId, patientId); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM inbound_log ${clause}`).get(...params).n;
    const rows = db.prepare(`SELECT * FROM inbound_log ${clause} ORDER BY id LIMIT ? OFFSET ?`).all(...params, limit, offset);
    return { data: rows.map(toEntry), pagination: { total, limit, offset } };
  }

  // One entry with the text exactly as received, every status it has had, and any corrections made to it.
  function getInbound(id) {
    const found = row(id);
    if (!found) return null;
    return {
      ...toEntry(found),
      rawText: found.raw_text,
      events: db.prepare('SELECT * FROM inbound_events WHERE inbound_id = ? ORDER BY id').all(id).map((e) => ({
        status: e.status, reasonCode: e.reason_code, reasonDetail: e.reason_detail, actor: e.actor, occurredAt: e.occurred_at,
      })),
      corrections: db.prepare('SELECT * FROM inbound_log WHERE corrects_inbound_id = ? ORDER BY id').all(id).map(toEntry),
    };
  }

  // Resubmits a held entry with a corrected resource. The correction is a new entry and goes
  // through the gate like anything else; the original is closed only if the correction is accepted.
  function correct(id, { resource, submittedBy, note }) {
    return ingest.transaction(() => {
      heldRow(id);
      const newId = ingest.submit(JSON.stringify(resource), { correctsInboundId: id, submittedBy, note });
      const accepted = ['applied', 'applied_with_warnings', 'unchanged'].includes(row(newId).status);
      if (accepted) closeEntry(id, 'superseded', { submittedBy, note: `Corrected by inbound entry ${newId}` });
      ingest.replayHeld();
      return entry(newId);
    });
  }

  // Closes a held entry without applying it. It is never replayed.
  function dismiss(id, { submittedBy, note }) {
    return ingest.transaction(() => {
      heldRow(id);
      closeEntry(id, 'dismissed', { submittedBy, note });
      ingest.replayHeld();
      return entry(id);
    });
  }

  // Replaces a live record with a new version, through the gate.
  function updateRecord(type, id, { resource, submittedBy, note }) {
    return ingest.transaction(() => {
      liveRow(type, id);
      const newId = ingest.submit(JSON.stringify(resource), { submittedBy, note });
      ingest.replayHeld();
      return entry(newId);
    });
  }

  // Marks a live record as entered in error. Nothing is deleted: it is a new version,
  // hidden from default views, and the old versions stay in the history.
  function retractRecord(type, id, { submittedBy, note }) {
    return ingest.transaction(() => {
      const live = liveRow(type, id);
      if (type === 'Patient' || type === 'Binary') throw conflict(`A ${type} has no entered-in-error status; update it instead`);
      if (live.status === 'entered-in-error') throw conflict(`${type}/${id} is already retracted`);
      const resource = JSON.parse(live.content);
      if (type === 'Condition') {
        // FHIR rule con-5: clinicalStatus must not be present when verificationStatus is entered-in-error.
        resource.verificationStatus = { coding: [{ system: VERIFICATION_SYSTEM, code: 'entered-in-error' }] };
        delete resource.clinicalStatus;
      } else {
        resource.status = 'entered-in-error';
      }
      const newId = ingest.submit(JSON.stringify(resource), { submittedBy, note, changeType: 'retracted' });
      ingest.replayHeld();
      return entry(newId);
    });
  }

  function overview() {
    const tally = (sql) => Object.fromEntries(db.prepare(sql).all().map((r) => [r.k, r.n]));
    return {
      byStatus: tally('SELECT status AS k, COUNT(*) AS n FROM inbound_log GROUP BY status'),
      heldByReason: tally("SELECT reason_code AS k, COUNT(*) AS n FROM inbound_log WHERE status = 'held' GROUP BY reason_code"),
      liveRecordsByType: tally('SELECT resource_type AS k, COUNT(*) AS n FROM resources GROUP BY resource_type'),
    };
  }

  // Everything that happened to one patient's data, oldest first: each status change of each
  // inbound entry that names them, and each version of each record that belonged to them.
  function patientAudit(patientId) {
    if (!db.prepare('SELECT 1 AS x FROM patients WHERE id = ?').get(patientId)) return null;
    const inbound = db.prepare(`SELECT e.*, i.resource_type, i.resource_id FROM inbound_events e JOIN inbound_log i ON i.id = e.inbound_id
      WHERE i.patient_id = ? OR i.likely_patient_id = ? ORDER BY e.id`).all(patientId, patientId).map((e) => ({
      kind: 'inbound', at: e.occurred_at, inboundId: e.inbound_id, resourceType: e.resource_type, resourceId: e.resource_id,
      status: e.status, reasonCode: e.reason_code, reasonDetail: e.reason_detail, actor: e.actor,
    }));
    const versions = db.prepare(`SELECT v.*, i.submitted_by, i.note FROM resource_versions v JOIN inbound_log i ON i.id = v.inbound_id
      WHERE v.patient_id = ? ORDER BY v.changed_at, v.version`).all(patientId).map((v) => ({
      kind: 'version', at: v.changed_at, inboundId: v.inbound_id, resourceType: v.resource_type, resourceId: v.id,
      version: v.version, changeType: v.change_type, submittedBy: v.submitted_by, note: v.note,
    }));
    const events = [...inbound, ...versions].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    return { patientId, events };
  }

  return { listInbound, getInbound, correct, dismiss, updateRecord, retractRecord, overview, patientAudit };
}

module.exports = { createAdminService };
