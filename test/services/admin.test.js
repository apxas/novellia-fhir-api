// Functionality tests for the review-and-correct workflow, against the test dataset (test/dataset.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadedServices } = require('../helpers');
const { EXPECTED, lineOf } = require('../dataset');

const who = { submittedBy: 'sam', note: 'confirmed with the clinic' };
const all = { limit: 200, offset: 0 };
const heldEntry = (s, resourceId) => s.admin.listInbound({ status: 'held', ...all }).data.find((e) => e.resourceId === resourceId);

test('listInbound: the review queue, filterable by status, reason and patient', () => {
  const s = loadedServices();
  assert.equal(s.admin.listInbound({ ...all }).pagination.total, EXPECTED.total);
  assert.equal(s.admin.listInbound({ status: 'held', ...all }).data.length, EXPECTED.counts.held);
  assert.deepEqual(s.admin.listInbound({ reason: 'possible_duplicate', ...all }).data.map((e) => e.resourceId), ['obs-jd-a1c-dup']);
  assert.deepEqual(s.admin.listInbound({ status: 'held', patientId: 'omar-reyes', ...all }).data.map((e) => e.resourceId), ['obs-or-o2-amend']);
});

test('getInbound: the record as received, its status history, or null', () => {
  const s = loadedServices();
  const e = s.admin.getInbound(heldEntry(s, 'med-jd-2').id);
  assert.equal(e.lineNumber, lineOf('med-jd-2'));
  assert.equal(JSON.parse(e.rawText).subject.reference, 'Patient/Jane-Doe');
  assert.equal(e.likelyPatientId, 'jane-doe');
  assert.deepEqual(e.events.map((ev) => [ev.status, ev.reasonCode, ev.actor]), [['held', 'patient_ref_case_mismatch', 'system']]);
  assert.deepEqual(e.corrections, []);
  assert.equal(s.admin.getInbound(99999), null);
});

test('correct: a fixed link is applied, the original is superseded, and the summary changes', () => {
  const s = loadedServices();
  const original = heldEntry(s, 'med-jd-2');
  const fixed = JSON.parse(s.admin.getInbound(original.id).rawText);
  fixed.subject.reference = 'Patient/jane-doe';

  const created = s.admin.correct(original.id, { resource: fixed, ...who });
  assert.equal(created.status, 'applied');
  assert.equal(created.correctsInboundId, original.id);
  assert.equal(created.submittedBy, 'sam');

  const after = s.admin.getInbound(original.id);
  assert.equal(after.status, 'superseded');
  assert.deepEqual(after.events.map((ev) => ev.status), ['held', 'superseded']);
  assert.deepEqual(after.corrections.map((c) => c.id), [created.id]);

  const sum = s.patients.summary('jane-doe');
  assert.ok(sum.activeMedications.some((m) => m.display === 'Atorvastatin 20mg'));
  assert.ok(!sum.awaitingReview.some((i) => i.resourceId === 'med-jd-2'));
});

test('correct: a correction that still fails the gate is held, and the original stays held', () => {
  const s = loadedServices();
  const original = heldEntry(s, 'obs-x-1');
  const stillBad = JSON.parse(s.admin.getInbound(original.id).rawText);
  const created = s.admin.correct(original.id, { resource: stillBad, ...who });
  assert.equal(created.status, 'held');
  assert.equal(s.admin.getInbound(original.id).status, 'held');
});

test('correct: only held entries can be corrected', () => {
  const s = loadedServices();
  const applied = s.admin.listInbound({ status: 'applied', limit: 1, offset: 0 }).data[0];
  assert.throws(() => s.admin.correct(applied.id, { resource: {}, ...who }), { status: 409 });
  assert.throws(() => s.admin.correct(99999, { resource: {}, ...who }), { status: 404 });
});

test('dismiss: the entry leaves the queue and is never replayed', () => {
  const s = loadedServices();
  const e = heldEntry(s, 'obs-jd-a1c-dup');
  const out = s.admin.dismiss(e.id, who);
  assert.equal(out.status, 'dismissed');
  assert.equal(s.admin.listInbound({ status: 'held', ...all }).data.length, EXPECTED.counts.held - 1);
  assert.ok(!s.patients.awaitingReview('jane-doe').some((i) => i.resourceId === 'obs-jd-a1c-dup'));
  s.admin.retractRecord('Observation', 'obs-jd-a1c-jan', who); // would free the duplicate if it were still held
  assert.equal(s.admin.getInbound(e.id).status, 'dismissed');
  assert.throws(() => s.admin.dismiss(e.id, who), { status: 409 });
});

test('updateRecord: a new version; the old one stays in the history', () => {
  const s = loadedServices();
  const fixed = s.records.get('Condition', 'cond-jd-3', { includeRaw: true }).raw;
  fixed.code = { coding: [{ system: 'http://snomed.info/sct', code: '35489007', display: 'Depressive disorder' }], text: 'Depression' };
  const entry = s.admin.updateRecord('Condition', 'cond-jd-3', { resource: fixed, ...who });
  assert.equal(entry.status, 'applied');
  const rec = s.records.get('Condition', 'cond-jd-3', {});
  assert.deepEqual([rec.version, rec.display, rec.warnings], [2, 'Depression', []]);
  assert.deepEqual(s.records.history('Condition', 'cond-jd-3').map((v) => v.changeType), ['created', 'updated']);
  assert.throws(() => s.admin.updateRecord('Condition', 'nope', { resource: { resourceType: 'Condition', id: 'nope' }, ...who }), { status: 404 });
});

test('retractRecord: marked entered-in-error, kept in history, gone from default views', () => {
  const s = loadedServices();
  s.admin.retractRecord('Condition', 'cond-jd-3', who);
  const rec = s.records.get('Condition', 'cond-jd-3', { includeRaw: true });
  assert.equal(rec.status, 'entered-in-error');
  assert.equal(rec.raw.verificationStatus.coding[0].code, 'entered-in-error');
  assert.equal(rec.raw.clinicalStatus, undefined);
  assert.deepEqual(s.records.history('Condition', 'cond-jd-3').map((v) => v.changeType), ['created', 'retracted']);
  assert.ok(!s.patients.summary('jane-doe').activeConditions.some((c) => c.id === 'cond-jd-3'));
});

test('automatic replay: retracting the live result frees the held duplicate', () => {
  const s = loadedServices();
  const dup = heldEntry(s, 'obs-jd-a1c-dup');
  s.admin.retractRecord('Observation', 'obs-jd-a1c-jan', who);
  const after = s.admin.getInbound(dup.id);
  assert.equal(after.status, 'applied');
  assert.deepEqual(after.events.map((ev) => ev.status), ['held', 'applied']);
  assert.equal(s.records.get('Observation', 'obs-jd-a1c-dup', {}).values[0].value, 7.9);
});

test('overview: counts by status and by reason', () => {
  const s = loadedServices();
  const o = s.admin.overview();
  assert.deepEqual(o.byStatus, { applied: 14, applied_with_warnings: 1, held: 5 });
  assert.deepEqual(o.heldByReason, {
    patient_ref_case_mismatch: 1, patient_ref_unresolved: 1, possible_duplicate: 1, possible_amendment: 1, unknown_resource_type: 1,
  });
});

test('patientAudit: a time-ordered trail of what arrived and what changed', () => {
  const s = loadedServices();
  s.admin.retractRecord('Condition', 'cond-jd-3', who);
  const audit = s.admin.patientAudit('jane-doe');
  assert.equal(audit.patientId, 'jane-doe');
  const kinds = new Set(audit.events.map((e) => e.kind));
  assert.deepEqual([...kinds].sort(), ['inbound', 'version']);
  assert.ok(audit.events.some((e) => e.kind === 'inbound' && e.resourceId === 'med-jd-2' && e.status === 'held'));
  const retract = audit.events.find((e) => e.kind === 'version' && e.changeType === 'retracted');
  assert.deepEqual([retract.resourceId, retract.submittedBy], ['cond-jd-3', 'sam']);
  const times = audit.events.map((e) => e.at);
  assert.deepEqual(times, [...times].sort());
  assert.equal(s.admin.patientAudit('nobody'), null);
});

test('an admin update with identical content is unchanged and adds no version', () => {
  const s = loadedServices();
  const same = s.records.get('Procedure', 'proc-jd-1', { includeRaw: true }).raw;
  assert.equal(s.admin.updateRecord('Procedure', 'proc-jd-1', { resource: same, ...who }).status, 'unchanged');
  assert.equal(s.records.history('Procedure', 'proc-jd-1').length, 1);
});

test('an admin update that fails the gate is held and leaves the live record alone', () => {
  const s = loadedServices();
  const bad = s.records.get('Procedure', 'proc-jd-1', { includeRaw: true }).raw;
  bad.performedDateTime = 'June 2024';
  const entry = s.admin.updateRecord('Procedure', 'proc-jd-1', { resource: bad, ...who });
  assert.deepEqual([entry.status, entry.reasonCode], ['held', 'invalid_date']);
  assert.equal(s.records.get('Procedure', 'proc-jd-1', {}).version, 1);
});

test('retract: refused for a patient, for a record already retracted, and for an unknown record', () => {
  const s = loadedServices();
  assert.throws(() => s.admin.retractRecord('Patient', 'jane-doe', who), { status: 409 });
  s.admin.retractRecord('Procedure', 'proc-jd-1', who);
  assert.throws(() => s.admin.retractRecord('Procedure', 'proc-jd-1', who), { status: 409 });
  assert.throws(() => s.admin.retractRecord('Procedure', 'nope', who), { status: 404 });
});
