// Reads live records and their history.
const { obj, arr, str, patientName, readConcept } = require('../fhir/normalize');

const HIDDEN_NOTE = 'Records with status entered-in-error are hidden; pass status=entered-in-error to see them';
const NOT_IN_ERROR = "(status IS NULL OR status != 'entered-in-error')";

function createRecordService(db) {
  // Text of a document attachment: inline data, or the Binary it points at.
  function attachmentText(attachment) {
    const decode = (base64) => Buffer.from(base64, 'base64').toString('utf8');
    const isText = (contentType) => typeof contentType === 'string' && contentType.startsWith('text/');
    if (isText(attachment.contentType) && typeof attachment.data === 'string') return decode(attachment.data);
    const url = str(attachment.url);
    if (!url || !url.includes('Binary/')) return null;
    const row = db.prepare("SELECT content FROM resources WHERE resource_type = 'Binary' AND id = ?").get(url.split('/').pop());
    const binary = row ? JSON.parse(row.content) : {};
    return isText(binary.contentType) && typeof binary.data === 'string' ? decode(binary.data) : null;
  }

  // Fields that only make sense for one type.
  function typeSpecific(row, resource) {
    switch (row.resource_type) {
      case 'Patient':
        return { ...patientName(resource), gender: str(resource.gender), birthDate: str(resource.birthDate) };
      case 'Observation':
        return {
          values: db.prepare('SELECT code, display, value, unit, value_text FROM observation_values WHERE resource_id = ? ORDER BY position')
            .all(row.id).map((v) => ({ code: v.code, display: v.display, value: v.value, unit: v.unit, valueText: v.value_text })),
        };
      case 'Condition':
        return {
          clinicalStatus: readConcept(resource.clinicalStatus).code,
          verificationStatus: readConcept(resource.verificationStatus).code,
        };
      case 'MedicationRequest':
        return { intent: str(resource.intent), dosage: arr(resource.dosageInstruction).map((d) => str(obj(d).text)).filter(Boolean) };
      case 'DocumentReference':
        return {
          attachments: arr(resource.content).map((c) => obj(obj(c).attachment)).map((a) => ({
            contentType: str(a.contentType), title: str(a.title), url: str(a.url), text: attachmentText(a),
          })),
        };
      default:
        return {};
    }
  }

  // A resources row → the simplified record the API returns.
  function present(row, { includeRaw = false } = {}) {
    const resource = JSON.parse(row.content);
    return {
      resourceType: row.resource_type,
      id: row.id,
      patientId: row.patient_id,
      status: row.status,
      code: row.code,
      codeSystem: row.code_system,
      display: row.display,
      codeDisplay: row.code_display,
      date: row.date,
      version: row.version,
      updatedAt: row.updated_at,
      warnings: JSON.parse(row.warnings),
      ...typeSpecific(row, resource),
      ...(includeRaw ? { raw: resource } : {}),
    };
  }

  // filters: { type, excludeTypes, patientId, status, code, from, to, limit, offset }. Newest first.
  function search({ type, excludeTypes, patientId, status, code, from, to, limit = 50, offset = 0 } = {}) {
    const where = [];
    const params = [];
    const filtersApplied = [];
    const add = (sql, value) => { where.push(sql); params.push(value); };
    if (type) add('resource_type = ?', type);
    if (excludeTypes && excludeTypes.length > 0) {
      where.push(`resource_type NOT IN (${excludeTypes.map(() => '?').join(', ')})`);
      params.push(...excludeTypes);
    }
    if (patientId) add('patient_id = ?', patientId);
    if (code) add('code = ?', code);
    if (from) add('substr(date, 1, 10) >= ?', from);
    if (to) add('substr(date, 1, 10) <= ?', to);
    if (status) add('status = ?', status);
    else { where.push(NOT_IN_ERROR); filtersApplied.push(HIDDEN_NOTE); }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM resources ${clause}`).get(...params).n;
    const rows = db.prepare(`SELECT * FROM resources ${clause} ORDER BY date IS NULL, date DESC, resource_type, id LIMIT ? OFFSET ?`)
      .all(...params, limit, offset);
    return { data: rows.map((r) => present(r)), pagination: { total, limit, offset }, filtersApplied };
  }

  function get(type, id, { includeRaw = false } = {}) {
    const row = db.prepare('SELECT * FROM resources WHERE resource_type = ? AND id = ?').get(type, id);
    return row ? present(row, { includeRaw }) : null;
  }

  // Every version the record has had, oldest first; null if it never existed.
  function history(type, id) {
    const rows = db.prepare(`SELECT v.*, i.submitted_by, i.note FROM resource_versions v JOIN inbound_log i ON i.id = v.inbound_id
      WHERE v.resource_type = ? AND v.id = ? ORDER BY v.version`).all(type, id);
    if (rows.length === 0) return null;
    return rows.map((v) => ({
      version: v.version,
      changeType: v.change_type,
      changedAt: v.changed_at,
      patientId: v.patient_id,
      inboundId: v.inbound_id,
      submittedBy: v.submitted_by,
      note: v.note,
      content: JSON.parse(v.content),
    }));
  }

  return { search, get, history, present, NOT_IN_ERROR };
}

module.exports = { createRecordService };
