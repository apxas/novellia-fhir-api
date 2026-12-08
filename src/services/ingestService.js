// Takes records in: logs every attempt, runs the gate, and writes accepted
// records as a new version. Also replays held records after any change.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { evaluate } = require('./gate');
const { patientName, observationValues } = require('../fhir/normalize');

const STATUSES = ['applied', 'applied_with_warnings', 'unchanged', 'held', 'rejected'];
const now = () => new Date().toISOString();
const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex');

// JSON with object keys sorted, so two copies of the same record compare equal.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// An inbound_log row as the API returns it.
const toEntry = (row) => row && {
  id: row.id,
  loadId: row.load_id,
  lineNumber: row.line_number,
  resourceType: row.resource_type,
  resourceId: row.resource_id,
  status: row.status,
  reasonCode: row.reason_code,
  reasonDetail: row.reason_detail,
  patientId: row.patient_id,
  likelyPatientId: row.likely_patient_id,
  correctsInboundId: row.corrects_inbound_id,
  submittedBy: row.submitted_by,
  note: row.note,
  receivedAt: row.received_at,
  resolvedAt: row.resolved_at,
};

function createIngestService(db) {
  // Runs fn inside one database transaction. Calls can nest; only the outermost commits.
  let depth = 0;
  function transaction(fn) {
    if (depth > 0) return fn();
    db.exec('BEGIN');
    depth += 1;
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      depth -= 1;
    }
  }

  // What the gate needs to know about current data.
  const lookups = {
    patientExists: (id) => Boolean(db.prepare('SELECT 1 AS x FROM patients WHERE id = ?').get(id)),
    patientIsHeld: (id) => Boolean(db.prepare(
      "SELECT 1 AS x FROM inbound_log WHERE status = 'held' AND resource_type = 'Patient' AND resource_id = ?").get(id)),
    patientIdsIgnoringCase: (id) => db.prepare('SELECT id FROM patients WHERE lower(id) = lower(?)').all(id).map((r) => r.id),
    findTwin: ({ type, id, patientId, code, date }) => {
      const row = db.prepare(`SELECT id FROM resources
        WHERE resource_type = ? AND patient_id = ? AND code = ? AND date = ? AND id != ?
          AND (status IS NULL OR status != 'entered-in-error') LIMIT 1`).get(type, patientId, code, date, id);
      return row ? row.id : null;
    },
  };

  // Decides what should happen to a piece of raw text, without writing anything.
  function decide(rawText) {
    let resource;
    try {
      resource = JSON.parse(rawText);
    } catch (err) {
      return { status: 'rejected', reasonCode: 'invalid_json', detail: err.message };
    }
    const isObject = resource !== null && typeof resource === 'object' && !Array.isArray(resource);
    const type = isObject && typeof resource.resourceType === 'string' && resource.resourceType ? resource.resourceType : null;
    const id = isObject && typeof resource.id === 'string' && resource.id ? resource.id : null;
    if (!type || !id) {
      return { status: 'rejected', reasonCode: 'missing_type_or_id', detail: 'A record needs a resourceType and an id', type, id };
    }

    let verdict;
    try {
      verdict = evaluate(resource, lookups);
    } catch (err) {
      // Safety net: a record shaped in a way we did not foresee is held for review, never allowed to stop a load.
      return { resource, type, id, status: 'held', reasonCode: 'processing_error', detail: `Could not be processed: ${err.message}` };
    }
    const base = { resource, type, id, patientId: verdict.patientId, likelyPatientId: verdict.likelyPatientId, fields: verdict.fields, warnings: verdict.warnings };
    if (verdict.outcome === 'held') return { ...base, status: 'held', reasonCode: verdict.reasonCode, detail: verdict.detail };

    const current = db.prepare('SELECT content FROM resources WHERE resource_type = ? AND id = ?').get(type, id);
    if (current && canonical(JSON.parse(current.content)) === canonical(resource)) {
      return { ...base, status: 'unchanged', reasonCode: null, detail: 'Identical to the current version' };
    }
    if (verdict.warnings.length > 0) {
      return { ...base, status: 'applied_with_warnings', reasonCode: verdict.warnings[0], detail: `Applied with warnings: ${verdict.warnings.join(', ')}` };
    }
    return { ...base, status: 'applied', reasonCode: null, detail: null };
  }

  function addEvent(inboundId, decision, actor, at) {
    db.prepare('INSERT INTO inbound_events (inbound_id, status, reason_code, reason_detail, actor, occurred_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(inboundId, decision.status, decision.reasonCode ?? null, decision.detail ?? null, actor, at);
  }

  // Writes an accepted record: a new version, the current row, and the derived rows.
  function writeResource(decision, inboundId, at, changeType) {
    const { resource, type, id, fields } = decision;
    const current = db.prepare('SELECT version FROM resources WHERE resource_type = ? AND id = ?').get(type, id);
    const version = current ? current.version + 1 : 1;
    const content = JSON.stringify(resource);

    db.prepare(`INSERT INTO resource_versions (resource_type, id, version, patient_id, content, change_type, inbound_id, changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(type, id, version, decision.patientId, content, changeType ?? (current ? 'updated' : 'created'), inboundId, at);

    db.prepare(`INSERT INTO resources
        (resource_type, id, version, patient_id, status, code, code_system, display, code_display, date, content, warnings, inbound_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (resource_type, id) DO UPDATE SET
        version = excluded.version, patient_id = excluded.patient_id, status = excluded.status, code = excluded.code,
        code_system = excluded.code_system, display = excluded.display, code_display = excluded.code_display, date = excluded.date,
        content = excluded.content, warnings = excluded.warnings, inbound_id = excluded.inbound_id, updated_at = excluded.updated_at`)
      .run(type, id, version, decision.patientId, fields.status, fields.code, fields.codeSystem, fields.display, fields.codeDisplay,
        fields.date, content, JSON.stringify(decision.warnings), inboundId, at);

    if (type === 'Patient') {
      const name = patientName(resource);
      db.prepare(`INSERT INTO patients (id, family_name, given_name, full_name, gender, birth_date, active) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET family_name = excluded.family_name, given_name = excluded.given_name, full_name = excluded.full_name,
          gender = excluded.gender, birth_date = excluded.birth_date, active = excluded.active`)
        .run(id, name.familyName, name.givenName, name.name,
          typeof resource.gender === 'string' ? resource.gender : null,
          typeof resource.birthDate === 'string' ? resource.birthDate : null,
          typeof resource.active === 'boolean' ? Number(resource.active) : null);
    }
    if (type === 'Observation') {
      db.prepare('DELETE FROM observation_values WHERE resource_id = ?').run(id);
      observationValues(resource).forEach((v, position) => {
        db.prepare('INSERT INTO observation_values (resource_id, position, code, display, value, unit, value_text) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(id, position, v.code, v.display, v.value, v.unit, v.valueText);
      });
    }
  }

  const isApplied = (status) => status === 'applied' || status === 'applied_with_warnings';

  // Logs one incoming record and applies it if the gate allows. Returns the inbound entry id.
  // meta: { loadId, lineNumber, correctsInboundId, submittedBy, note, changeType }
  function submit(rawText, meta = {}) {
    return transaction(() => {
      const at = now();
      const decision = decide(rawText);
      const settled = decision.status !== 'held';
      const { lastInsertRowid } = db.prepare(`INSERT INTO inbound_log
          (load_id, line_number, raw_text, content_hash, resource_type, resource_id, status, reason_code, reason_detail,
           patient_id, likely_patient_id, corrects_inbound_id, submitted_by, note, received_at, resolved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(meta.loadId ?? null, meta.lineNumber ?? null, rawText, hashOf(rawText), decision.type ?? null, decision.id ?? null,
          decision.status, decision.reasonCode ?? null, decision.detail ?? null, decision.patientId ?? null, decision.likelyPatientId ?? null,
          meta.correctsInboundId ?? null, meta.submittedBy ?? null, meta.note ?? null, at, settled ? at : null);
      const inboundId = Number(lastInsertRowid);
      addEvent(inboundId, decision, meta.submittedBy ?? 'system', at);
      if (isApplied(decision.status)) writeResource(decision, inboundId, at, meta.changeType);
      return inboundId;
    });
  }

  // Re-runs every held record through the gate, repeating until a pass applies nothing.
  // Called after every load and every admin action, so a fix unblocks whatever depended on it.
  function replayHeld() {
    return transaction(() => {
      let appliedAny = true;
      while (appliedAny) {
        appliedAny = false;
        const held = db.prepare("SELECT * FROM inbound_log WHERE status = 'held' ORDER BY id").all();
        for (const row of held) {
          const decision = decide(row.raw_text);
          const at = now();
          if (decision.status === 'held') {
            // Still held; keep the reason up to date (e.g. its patient has since arrived but is held too).
            if (decision.reasonCode !== row.reason_code) {
              db.prepare('UPDATE inbound_log SET reason_code = ?, reason_detail = ?, patient_id = ?, likely_patient_id = ? WHERE id = ?')
                .run(decision.reasonCode, decision.detail, decision.patientId, decision.likelyPatientId, row.id);
              addEvent(row.id, decision, 'system', at);
            }
            continue;
          }
          db.prepare('UPDATE inbound_log SET status = ?, reason_code = ?, reason_detail = ?, patient_id = ?, likely_patient_id = ?, resolved_at = ? WHERE id = ?')
            .run(decision.status, decision.reasonCode ?? null, decision.detail ?? null, decision.patientId ?? null, null, at, row.id);
          addEvent(row.id, decision, 'system', at);
          if (isApplied(decision.status)) {
            writeResource(decision, row.id, at);
            appliedAny = true;
          }
        }
      }
    });
  }

  // Loads records given as text lines (one JSON resource per line). Blank lines are ignored.
  // A line already seen in an earlier load is skipped, so loading the same file twice is harmless.
  function loadLines(lines, source = 'lines') {
    return transaction(() => {
      const loadId = Number(db.prepare('INSERT INTO loads (source, started_at) VALUES (?, ?)').run(source, now()).lastInsertRowid);
      const seenBefore = db.prepare('SELECT 1 AS x FROM inbound_log WHERE content_hash = ? AND (load_id IS NULL OR load_id != ?) LIMIT 1');
      let skipped = 0;
      lines.forEach((line, index) => {
        const text = String(line).trim();
        if (text === '') return;
        if (seenBefore.get(hashOf(text), loadId)) { skipped += 1; return; }
        submit(text, { loadId, lineNumber: index + 1 });
      });
      replayHeld();
      db.prepare('UPDATE loads SET finished_at = ? WHERE id = ?').run(now(), loadId);

      // Counts reflect where this load's records ended up after replay.
      const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
      for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM inbound_log WHERE load_id = ? GROUP BY status').all(loadId)) {
        counts[row.status] = row.n;
      }
      return { loadId, source, counts: { ...counts, skipped } };
    });
  }

  function loadFile(filePath) {
    return loadLines(fs.readFileSync(filePath, 'utf8').split(/\r?\n/), path.basename(filePath));
  }

  return { loadFile, loadLines, submit, replayHeld, transaction };
}

module.exports = { createIngestService, toEntry };
