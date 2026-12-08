// End to end: the real app and real services with the test dataset, over HTTP.
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, loadedServices } = require('./helpers');

test('correcting a held record through the API changes the patient summary', async () => {
  const api = await serve(loadedServices());
  try {
    const before = await api.get('/patients/jane-doe/summary');
    assert.equal(before.status, 200);
    assert.ok(!before.body.activeMedications.some((m) => m.display === 'Atorvastatin 20mg'));
    const pending = before.body.awaitingReview.find((i) => i.resourceId === 'med-jd-2');
    assert.ok(pending, 'the held prescription is shown as awaiting review');

    const entry = await api.get(`/admin/inbound/${pending.inboundId}`);
    const fixed = JSON.parse(entry.body.rawText);
    fixed.subject.reference = 'Patient/jane-doe';
    const posted = await api.post(`/admin/inbound/${pending.inboundId}/correction`, { resource: fixed, submittedBy: 'sam', note: 'case typo in the link' });
    assert.equal(posted.status, 201);
    assert.equal(posted.body.status, 'applied');

    const after = await api.get('/patients/jane-doe/summary');
    assert.ok(after.body.activeMedications.some((m) => m.display === 'Atorvastatin 20mg'));
    assert.ok(!after.body.awaitingReview.some((i) => i.resourceId === 'med-jd-2'));
  } finally { await api.close(); }
});

test('lists, filters and errors work over HTTP with real data', async () => {
  const api = await serve(loadedServices());
  try {
    const obs = await api.get('/patients/jane-doe/observations?code=4548-4');
    assert.equal(obs.status, 200);
    assert.ok(obs.body.data.every((r) => r.code === '4548-4'));
    assert.ok(obs.body.awaitingReview.some((i) => i.resourceId === 'obs-jd-a1c-dup'));
    assert.equal((await api.get('/admin/inbound?status=held')).body.pagination.total, 5);
    assert.equal((await api.get('/records/Observation/obs-jd-bp/history')).body.data.length, 1);
    assert.equal((await api.get('/patients/nobody')).status, 404);
    assert.equal((await api.get('/records?limit=0')).status, 400);
  } finally { await api.close(); }
});

test('other record types are listed, filtered and paged over HTTP', async () => {
  const services = loadedServices();
  const jane = { reference: 'Patient/jane-doe' };
  services.ingest.loadLines([
    { resourceType: 'Immunization', id: 'im1', status: 'completed', patient: jane, vaccineCode: { text: 'Influenza' }, occurrenceDateTime: '2024-10-01' },
    { resourceType: 'AllergyIntolerance', id: 'al1', patient: jane, code: { text: 'Penicillin' }, recordedDate: '2024-02-01' },
  ].map((r) => JSON.stringify(r)), 'test');
  const api = await serve(services);
  try {
    const all = await api.get('/patients/jane-doe/other');
    assert.deepEqual(all.body.data.map((r) => `${r.resourceType}/${r.id}`), ['Immunization/im1', 'AllergyIntolerance/al1']);
    assert.equal(all.body.awaitingReview.length, 3);
    assert.deepEqual((await api.get('/patients/jane-doe/other?type=AllergyIntolerance')).body.data.map((r) => r.id), ['al1']);
    const paged = await api.get('/patients/jane-doe/other?limit=1&offset=1');
    assert.deepEqual([paged.body.data.map((r) => r.id), paged.body.pagination], [['al1'], { total: 2, limit: 1, offset: 1 }]);
    const summary = await api.get('/patients/jane-doe/summary');
    assert.equal(summary.body.totals.otherRecords, 2);
  } finally { await api.close(); }
});
