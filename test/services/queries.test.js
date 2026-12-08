// Functionality tests for reading data, against the test dataset (test/dataset.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadedServices } = require('../helpers');
const { EXPECTED } = require('../dataset');

const paging = { limit: 50, offset: 0 };

test('patients.list: paging, name and gender filters', () => {
  const s = loadedServices();
  const all = s.patients.list({ limit: 2, offset: 1 });
  assert.equal(all.data.length, 2);
  assert.deepEqual(all.pagination, { total: 3, limit: 2, offset: 1 });
  assert.deepEqual(s.patients.list({ name: 'reye', ...paging }).data.map((p) => p.id), ['omar-reyes']);
  const men = s.patients.list({ gender: 'male', ...paging }).data;
  assert.deepEqual(men.map((p) => p.id), ['omar-reyes']);
  assert.equal(s.patients.list({ name: '%', ...paging }).pagination.total, 0); // wildcard is literal
});

test('patients.get: a flat patient, or null', () => {
  const s = loadedServices();
  assert.deepEqual(s.patients.get('jane-doe'), {
    id: 'jane-doe', name: 'Jane Doe', givenName: 'Jane', familyName: 'Doe', gender: 'female', birthDate: '1980-01-01', active: true,
  });
  assert.equal(s.patients.get('nobody'), null);
});

test('patients.awaitingReview: held entries that name the patient, exactly or by case', () => {
  const s = loadedServices();
  const items = s.patients.awaitingReview('jane-doe');
  assert.deepEqual(items.map((i) => i.resourceId).sort(), ['med-jd-2', 'note-1', 'obs-jd-a1c-dup']);
  const med = items.find((i) => i.resourceId === 'med-jd-2');
  assert.equal(med.reason, 'patient_ref_case_mismatch');
  assert.equal(med.display, 'Atorvastatin 20mg');
  assert.ok(Number.isInteger(med.inboundId));
  // obs-x-1 (Patient/jdoe) names nobody we can resolve, so it is not shown
  assert.ok(!items.some((i) => i.resourceId === 'obs-x-1'));
  assert.deepEqual(s.patients.awaitingReview('li-chen'), []);
});

test('patients.summary: current picture plus what is awaiting review', () => {
  const s = loadedServices();
  const sum = s.patients.summary('jane-doe');
  assert.equal(sum.patient.id, 'jane-doe');
  assert.deepEqual(sum.activeConditions.map((c) => c.display).sort(), ['Hypertension', 'Type 2 Diabetes', null].sort());
  // the mis-cased Atorvastatin prescription is held, so it is not in the list
  assert.deepEqual(sum.activeMedications.map((m) => m.display).sort(), ['Lisinopril 10mg']);
  const codes = sum.latestObservations.map((o) => o.code);
  assert.deepEqual([...codes].sort(), ['4548-4', '85354-9']); // one per test
  // two HbA1c results are live (January 7.8, February 7.4); the summary shows the newest
  assert.equal(sum.latestObservations.find((o) => o.code === '4548-4').values[0].value, 7.4);
  assert.deepEqual(sum.recentProcedures.map((p) => p.display), ['Colonoscopy']);
  assert.equal(sum.awaitingReview.length, 3);
  assert.equal(s.patients.summary('nobody'), null);
});

test('records.search: filters by type, patient, status, code and date range', () => {
  const s = loadedServices();
  const hba1c = s.records.search({ type: 'Observation', patientId: 'jane-doe', code: '4548-4', ...paging });
  assert.ok(hba1c.data.every((r) => r.resourceType === 'Observation' && r.patientId === 'jane-doe' && r.code === '4548-4'));
  // the duplicate 7.9 is held, so only the two live results are listed, newest first
  assert.deepEqual(hba1c.data.map((r) => r.values[0].value), [7.4, 7.8]);
  const resolved = s.records.search({ type: 'Condition', patientId: 'omar-reyes', status: 'resolved', ...paging });
  assert.deepEqual(resolved.data.map((r) => r.display), ['Fractured Tibia']);
  const day = s.records.search({ patientId: 'jane-doe', from: '2025-01-05', to: '2025-01-05', ...paging });
  assert.deepEqual(day.data.map((r) => r.id).sort(), ['obs-jd-a1c-jan', 'obs-jd-bp']);
  assert.equal(s.records.search({ from: '2030-01-01', ...paging }).pagination.total, 0);
});

test('records.search: newest first, with paging totals', () => {
  const s = loadedServices();
  const res = s.records.search({ type: 'Observation', limit: 3, offset: 0 });
  assert.equal(res.data.length, 3);
  assert.equal(res.pagination.total, EXPECTED.liveObservations); // held observations are not listed
  const dates = res.data.map((r) => r.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
});

test('records.get: simplified record; original FHIR only on request', () => {
  const s = loadedServices();
  const bp = s.records.get('Observation', 'obs-jd-bp', { includeRaw: false });
  assert.equal(bp.display, 'Blood Pressure');
  assert.equal(bp.codeDisplay, 'Blood pressure panel');
  assert.deepEqual(bp.values.map((v) => [v.display, v.value, v.unit]), [
    ['Systolic blood pressure', 145, 'mmHg'], ['Diastolic blood pressure', 92, 'mmHg'],
  ]);
  assert.equal(bp.raw, undefined);
  assert.equal(s.records.get('Observation', 'obs-jd-bp', { includeRaw: true }).raw.resourceType, 'Observation');
  assert.equal(s.records.get('Observation', 'obs-or-smoke', {}).values[0].valueText, 'Former smoker, quit 2019');
  assert.equal(s.records.get('Observation', 'nope', {}), null);
});

test('records.get: code and label are both returned when they disagree (G5)', () => {
  const s = loadedServices();
  const p = s.records.get('Procedure', 'proc-or-1', {});
  assert.equal(p.display, 'Cardiac Catheterization');
  assert.equal(p.codeDisplay, 'Coronary artery bypass graft');
});

test('records.history: one version for an untouched record, null for an unknown one', () => {
  const s = loadedServices();
  const h = s.records.history('Observation', 'obs-jd-bp');
  assert.equal(h.length, 1);
  assert.deepEqual([h[0].version, h[0].changeType, h[0].patientId], [1, 'created', 'jane-doe']);
  assert.ok(Number.isInteger(h[0].inboundId));
  assert.equal(s.records.history('Observation', 'nope'), null);
});

test('patients.summary: recent documents and records of any other FHIR type', () => {
  const { realServices, lines, patient } = require('../helpers');
  const s = realServices();
  const jane = { reference: 'Patient/jane-doe' };
  const doc = (id, date, status = 'current') => ({ resourceType: 'DocumentReference', id, status, type: { text: 'Clinical Note' }, subject: jane, date,
    content: [{ attachment: { contentType: 'text/plain', data: Buffer.from(`text of ${id}`).toString('base64') } }] });
  s.ingest.loadLines(lines(patient(), doc('d1', '2025-01-05T08:00:00Z'), doc('d2', '2025-03-01T08:00:00Z'), doc('d3', '2025-04-01T08:00:00Z', 'entered-in-error'),
    { resourceType: 'AllergyIntolerance', id: 'al1', patient: jane, code: { text: 'Penicillin' }, recordedDate: '2024-02-01' },
    { resourceType: 'Immunization', id: 'im1', status: 'completed', patient: jane, vaccineCode: { text: 'Influenza' }, occurrenceDateTime: '2024-10-01' },
    { resourceType: 'Immunization', id: 'im2', status: 'entered-in-error', patient: jane, occurrenceDateTime: '2024-11-01' }), 'test');
  const sum = s.patients.summary('jane-doe');
  assert.deepEqual(sum.recentDocuments.map((d) => [d.id, d.display, d.attachments[0].text]),
    [['d2', 'Clinical Note', 'text of d2'], ['d1', 'Clinical Note', 'text of d1']]);
  assert.deepEqual(sum.otherRecords.map((r) => [r.resourceType, r.id, r.display, r.date]),
    [['Immunization', 'im1', 'Influenza', '2024-10-01'], ['AllergyIntolerance', 'al1', 'Penicillin', '2024-02-01']]);
  assert.deepEqual(sum.totals, { recentProcedures: 0, recentDocuments: 2, otherRecords: 2 });
  const empty = loadedServices().patients.summary('li-chen');
  assert.deepEqual([empty.recentDocuments, empty.otherRecords], [[], []]);
});

test('the summary caps its recent sections and says how many there are in all; the other collection pages through the rest', () => {
  const { realServices, lines, patient } = require('../helpers');
  const s = realServices();
  const jane = { reference: 'Patient/jane-doe' };
  const day = (n) => `2024-01-${String(n).padStart(2, '0')}`;
  const shots = Array.from({ length: 23 }, (_, i) => ({ resourceType: 'Immunization', id: `im${i + 1}`, status: 'completed', patient: jane,
    vaccineCode: { text: 'Influenza' }, occurrenceDateTime: day(i + 1) }));
  const procedures = Array.from({ length: 7 }, (_, i) => ({ resourceType: 'Procedure', id: `pr${i + 1}`, status: 'completed', subject: jane,
    code: { coding: [{ code: `c${i}` }], text: 'Check-up' }, performedDateTime: day(i + 1) }));
  s.ingest.loadLines(lines(patient(), ...shots, ...procedures,
    { resourceType: 'AllergyIntolerance', id: 'al1', patient: jane, code: { text: 'Penicillin' }, recordedDate: '2023-06-01' }), 'test');

  const sum = s.patients.summary('jane-doe');
  assert.deepEqual([sum.recentProcedures.length, sum.otherRecords.length], [5, 20]);
  assert.deepEqual(sum.totals, { recentProcedures: 7, recentDocuments: 0, otherRecords: 24 });

  const exclude = ['Patient', 'Condition', 'Observation', 'MedicationRequest', 'Procedure', 'DocumentReference'];
  const page2 = s.records.search({ patientId: 'jane-doe', excludeTypes: exclude, limit: 20, offset: 20 });
  assert.deepEqual(page2.pagination, { total: 24, limit: 20, offset: 20 });
  assert.deepEqual(page2.data.map((r) => r.id), ['im3', 'im2', 'im1', 'al1']);
  const allergies = s.records.search({ patientId: 'jane-doe', excludeTypes: exclude, type: 'AllergyIntolerance', limit: 20, offset: 0 });
  assert.deepEqual(allergies.data.map((r) => r.id), ['al1']);
  const january = s.records.search({ patientId: 'jane-doe', excludeTypes: exclude, from: '2024-01-10', to: '2024-01-12', limit: 20, offset: 0 });
  assert.deepEqual(january.data.map((r) => r.id), ['im12', 'im11', 'im10']);
});
