// Functionality tests for loading data: the gate rules in docs/PLAN.md section 2.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { realServices, loadedServices, lines, patient, observation } = require('../helpers');
const { EXPECTED } = require('../dataset');

// Loads the given resources and returns helpers for inspecting the result.
function load(...resources) {
  const s = realServices();
  const result = s.ingest.loadLines(lines(...resources), 'test');
  const entries = s.admin.listInbound({ limit: 200, offset: 0 }).data;
  const entry = (resourceId) => entries.find((e) => e.resourceId === resourceId);
  return { ...s, result, entries, entry };
}

test('the test dataset loads with the expected counts and held reasons', () => {
  const s = loadedServices();
  const c = s.loadResult.counts;
  assert.deepEqual([c.applied, c.applied_with_warnings, c.held, c.rejected],
    [EXPECTED.counts.applied, EXPECTED.counts.applied_with_warnings, EXPECTED.counts.held, EXPECTED.counts.rejected]);
  const held = s.admin.listInbound({ status: 'held', limit: 200, offset: 0 }).data;
  assert.deepEqual(Object.fromEntries(held.map((e) => [e.resourceId, e.reasonCode])), EXPECTED.held);
});

test('loadFile: reads a file with one record per line; loading it again adds nothing', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'novellia-test-')), 'records.jsonl');
  fs.writeFileSync(file, lines(patient(), observation()).join('\n') + '\n');
  const s = realServices();
  const first = s.ingest.loadFile(file);
  assert.equal(first.counts.applied, 2);
  const again = s.ingest.loadFile(file);
  assert.equal(again.counts.skipped, 2);
  assert.equal(s.admin.listInbound({ limit: 1, offset: 0 }).pagination.total, 2);
});

test('G0: unparseable lines and records without type or id are rejected; blank lines are ignored', () => {
  const { result, entries } = load('{not json', { id: 'x' }, { resourceType: 'Observation' }, '', patient());
  assert.equal(result.counts.rejected, 3);
  assert.equal(result.counts.applied, 1);
  assert.deepEqual(entries.filter((e) => e.status === 'rejected').map((e) => e.reasonCode).sort(),
    ['invalid_json', 'missing_type_or_id', 'missing_type_or_id']);
});

test('a clean record is applied at version 1 and linked to its patient', () => {
  const s = load(patient(), observation());
  const rec = s.records.get('Observation', 'obs-1', { includeRaw: false });
  assert.equal(rec.version, 1);
  assert.equal(rec.patientId, 'jane-doe');
  assert.equal(rec.code, '4548-4');
  assert.equal(rec.display, 'HbA1c');
  assert.equal(rec.codeDisplay, 'Hemoglobin A1c');
  assert.deepEqual(rec.values.map((v) => [v.value, v.unit]), [[7.8, '%']]);
  assert.deepEqual(rec.warnings, []);
});

test('G1: a patient link that differs only by case is held and names the likely patient', () => {
  const s = load(patient(), observation({ subject: { reference: 'Patient/Jane-Doe' } }));
  const e = s.entry('obs-1');
  assert.equal(e.status, 'held');
  assert.equal(e.reasonCode, 'patient_ref_case_mismatch');
  assert.equal(e.likelyPatientId, 'jane-doe');
  assert.equal(s.records.get('Observation', 'obs-1', {}), null);
});

test('G2: unresolved or name-only links are held with no suggested patient', () => {
  const s = load(patient(),
    observation({ id: 'a', subject: { reference: 'Patient/jdoe', display: 'Jane Doe' } }),
    observation({ id: 'b', subject: { display: 'Jane Doe' } }));
  assert.deepEqual([s.entry('a').status, s.entry('a').reasonCode, s.entry('a').likelyPatientId], ['held', 'patient_ref_unresolved', null]);
  assert.deepEqual([s.entry('b').status, s.entry('b').reasonCode, s.entry('b').likelyPatientId], ['held', 'patient_ref_missing', null]);
});

test('G3/G4: same patient, code and time under a new id is held; the first stays live', () => {
  const s = load(patient(), observation(),
    observation({ id: 'dup', valueQuantity: { value: 7.9, unit: '%' } }),
    observation({ id: 'amd', status: 'amended', valueQuantity: { value: 8.0, unit: '%' } }));
  assert.equal(s.entry('dup').reasonCode, 'possible_duplicate');
  assert.equal(s.entry('amd').reasonCode, 'possible_amendment');
  assert.equal(s.entry('dup').patientId, 'jane-doe');
  assert.equal(s.records.get('Observation', 'obs-1', {}).values[0].value, 7.8);
  assert.equal(s.records.get('Observation', 'dup', {}), null);
});

test('G7: a condition with no code is applied with a warning', () => {
  const s = load(patient(), { resourceType: 'Condition', id: 'c1', subject: { reference: 'Patient/jane-doe' } });
  assert.equal(s.entry('c1').status, 'applied_with_warnings');
  assert.deepEqual(s.records.get('Condition', 'c1', {}).warnings, ['missing_code']);
});

test('G8: a real FHIR type without support is applied; a type not in FHIR is held', () => {
  const s = load(patient(),
    { resourceType: 'AllergyIntolerance', id: 'al1', patient: { reference: 'Patient/jane-doe' }, code: { text: 'Penicillin' } },
    { resourceType: 'Observaton', id: 'typo', subject: { reference: 'Patient/jane-doe' } });
  assert.equal(s.entry('al1').status, 'applied_with_warnings');
  const rec = s.records.get('AllergyIntolerance', 'al1', {});
  assert.equal(rec.patientId, 'jane-doe');
  assert.deepEqual(rec.warnings, ['unsupported_type']);
  assert.deepEqual([s.entry('typo').status, s.entry('typo').reasonCode], ['held', 'unknown_resource_type']);
});

test('G9: a malformed date or an observation with no code is held', () => {
  const s = load(patient(), observation({ id: 'd', effectiveDateTime: 'last tuesday' }), observation({ id: 'n', code: undefined }));
  assert.deepEqual([s.entry('d').status, s.entry('d').reasonCode], ['held', 'invalid_date']);
  assert.deepEqual([s.entry('n').status, s.entry('n').reasonCode], ['held', 'missing_required_field']);
});

test('replay: a record that arrives before its patient is applied once the patient is', () => {
  const s = load(observation(), patient());
  assert.equal(s.entry('obs-1').status, 'applied');
  assert.equal(s.result.counts.held, 0);
});

test('G10: records of a held patient wait on it, and follow automatically when it is corrected', () => {
  const s = load(patient({ birthDate: 'unknown' }), observation());
  assert.deepEqual([s.entry('jane-doe').status, s.entry('jane-doe').reasonCode], ['held', 'invalid_date']);
  assert.deepEqual([s.entry('obs-1').status, s.entry('obs-1').reasonCode], ['held', 'waiting_on_patient']);
  s.admin.correct(s.entry('jane-doe').id, { resource: patient(), submittedBy: 'sam', note: 'fixed birth date' });
  assert.equal(s.patients.get('jane-doe').birthDate, '1980-01-01');
  assert.equal(s.records.get('Observation', 'obs-1', {}).patientId, 'jane-doe');
});

test('G11: the same id again is unchanged if identical, a new version if different', () => {
  const s = realServices();
  s.ingest.loadLines(lines(patient(), observation()), 'first');
  const r2 = s.ingest.loadLines(lines(observation({ valueQuantity: { value: 9, unit: '%' } })), 'second');
  assert.equal(r2.counts.applied, 1);
  assert.equal(s.records.get('Observation', 'obs-1', {}).version, 2);
  assert.deepEqual(s.records.history('Observation', 'obs-1').map((v) => [v.version, v.changeType]), [[1, 'created'], [2, 'updated']]);
});

test('G6: entered-in-error records are stored but filtered from default lists', () => {
  const s = load(patient(), observation(), observation({ id: 'err', status: 'entered-in-error', effectiveDateTime: '2025-02-01T00:00:00Z' }));
  assert.equal(s.entry('err').status, 'applied');
  const base = { type: 'Observation', patientId: 'jane-doe', limit: 50, offset: 0 };
  const byDefault = s.records.search(base);
  assert.deepEqual(byDefault.data.map((r) => r.id), ['obs-1']);
  assert.ok(byDefault.filtersApplied.some((f) => f.includes('entered-in-error')));
  assert.deepEqual(s.records.search({ ...base, status: 'entered-in-error' }).data.map((r) => r.id), ['err']);
});

test('a DocumentReference inlines text from its Binary, whichever comes first', () => {
  const s = load(patient(),
    { resourceType: 'DocumentReference', id: 'd1', status: 'current', type: { text: 'Clinical Note' }, subject: { reference: 'Patient/jane-doe' },
      date: '2025-01-05T08:00:00Z', content: [{ attachment: { contentType: 'text/plain', url: 'Binary/b1' } }] },
    { resourceType: 'Binary', id: 'b1', contentType: 'text/plain', data: Buffer.from('note text').toString('base64') });
  assert.equal(s.records.get('DocumentReference', 'd1', {}).attachments[0].text, 'note text');
});

test('G11: the same record twice in one load is applied once, then unchanged, even with keys in another order', () => {
  const s = realServices();
  const reordered = JSON.stringify(Object.fromEntries(Object.entries(observation()).reverse()));
  const r = s.ingest.loadLines([...lines(patient(), observation()), reordered], 'test');
  assert.deepEqual([r.counts.applied, r.counts.unchanged], [2, 1]);
  assert.equal(s.records.get('Observation', 'obs-1', {}).version, 1);
});

test('G8a: another FHIR type may have no patient, or point at something that is not a patient', () => {
  const s = realServices();
  s.ingest.loadLines(lines(
    { resourceType: 'Organization', id: 'org-1', name: 'Clinic' },
    { resourceType: 'Flag', id: 'flag-1', status: 'active', code: { text: 'Fall risk' }, subject: { reference: 'Location/ward-3' } },
    { resourceType: 'Flag', id: 'flag-2', status: 'active', code: { text: 'Fall risk' }, subject: { reference: 'Patient/nobody' } },
  ), 'test');
  const status = Object.fromEntries(s.admin.listInbound({ limit: 200, offset: 0 }).data.map((e) => [e.resourceId, [e.status, e.reasonCode]]));
  assert.deepEqual(status['org-1'], ['applied_with_warnings', 'unsupported_type']);
  assert.deepEqual(status['flag-1'], ['applied_with_warnings', 'unsupported_type']);
  assert.deepEqual(status['flag-2'], ['held', 'patient_ref_unresolved']);
});

test('G10: a record that arrived before its held patient is re-labelled as waiting on that patient', () => {
  const s = realServices();
  s.ingest.loadLines(lines(observation(), patient({ birthDate: 'unknown' })), 'test');
  const obs = s.admin.listInbound({ limit: 200, offset: 0 }).data.find((e) => e.resourceId === 'obs-1');
  assert.equal(obs.reasonCode, 'waiting_on_patient');
  assert.deepEqual(s.admin.getInbound(obs.id).events.map((e) => e.reasonCode), ['patient_ref_unresolved', 'waiting_on_patient']);
});

test('oddly-shaped fields never stop a load', () => {
  const s = realServices();
  const r = s.ingest.loadLines(lines(patient(), 'null', '[]', '5',
    observation({ id: 'a', code: 'text' }), observation({ id: 'b', subject: 'Patient/jane-doe' }),
    observation({ id: 'c', component: [null, 7, { code: null }] }), observation({ id: 'd', valueQuantity: 'high' }),
    patient({ id: 'p2', name: 'Jane' }), { resourceType: 'Condition', id: 'e', subject: { reference: 5 } }), 'test');
  assert.equal(r.counts.rejected, 3);
  assert.equal(Object.values(r.counts).reduce((a, b) => a + b, 0), 10);
  assert.ok(s.records.search({ limit: 200, offset: 0 }).data.length > 0);
});
