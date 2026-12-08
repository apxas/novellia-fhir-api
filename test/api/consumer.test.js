// Contract tests for the consumer endpoints. They run against stand-in
// services, so they check only the HTTP layer: addresses, status codes,
// input validation, what is passed to the services, and what is sent back.
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, fakeServices } = require('../helpers');
const { conflict } = require('../../src/errors');

const page = (data) => ({ data, pagination: { total: data.length, limit: 50, offset: 0 } });

async function withApp(returns, fn) {
  const services = fakeServices(returns);
  const api = await serve(services);
  try { await fn(api, services); } finally { await api.close(); }
}

test('GET /health', () => withApp({}, async (api) => {
  const res = await api.get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok' });
}));

test('GET /patients passes filters and default paging, returns the service result', () =>
  withApp({ 'patients.list': page([{ id: 'p1' }]) }, async (api, s) => {
    const res = await api.get('/patients?name=wy&gender=male');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, page([{ id: 'p1' }]));
    assert.deepEqual(s.lastCall('patients.list').args[0], { name: 'wy', gender: 'male', limit: 50, offset: 0 });
  }));

test('GET /patients passes explicit paging', () =>
  withApp({ 'patients.list': page([]) }, async (api, s) => {
    await api.get('/patients?limit=5&offset=10');
    const args = s.lastCall('patients.list').args[0];
    assert.equal(args.limit, 5);
    assert.equal(args.offset, 10);
  }));

test('invalid paging is a 400 and never reaches the service', () =>
  withApp({ 'patients.list': page([]) }, async (api, s) => {
    for (const q of ['limit=0', 'limit=201', 'limit=abc', 'offset=-1', 'limit=1&limit=2']) {
      const res = await api.get(`/patients?${q}`);
      assert.equal(res.status, 400, q);
      assert.equal(res.body.error.code, 'bad_request', q);
    }
    assert.equal(s.calls.length, 0);
  }));

test('GET /patients/:id returns the patient, or 404', () =>
  withApp({ 'patients.get': (id) => (id === 'p1' ? { id: 'p1', name: 'A B' } : null) }, async (api) => {
    const ok = await api.get('/patients/p1');
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { id: 'p1', name: 'A B' });
    const missing = await api.get('/patients/nobody');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'not_found');
  }));

test('GET /patients/:id/summary returns the summary, or 404', () =>
  withApp({ 'patients.summary': (id) => (id === 'p1' ? { patient: { id: 'p1' }, awaitingReview: [] } : null) }, async (api) => {
    assert.deepEqual((await api.get('/patients/p1/summary')).body, { patient: { id: 'p1' }, awaitingReview: [] });
    assert.equal((await api.get('/patients/nobody/summary')).status, 404);
  }));

test('GET /patients/:id/<collection> maps the collection to a type and adds awaitingReview', () =>
  withApp({
    'patients.get': { id: 'p1' },
    'patients.awaitingReview': [{ inboundId: 7 }],
    'records.search': { ...page([{ id: 'o1' }]), filtersApplied: [] },
  }, async (api, s) => {
    const types = { conditions: 'Condition', medications: 'MedicationRequest', observations: 'Observation', procedures: 'Procedure', documents: 'DocumentReference' };
    for (const [collection, type] of Object.entries(types)) {
      const res = await api.get(`/patients/p1/${collection}?status=final&code=4548-4&from=2025-01-01&to=2025-01-31`);
      assert.equal(res.status, 200, collection);
      assert.deepEqual(s.lastCall('records.search').args[0], {
        type, patientId: 'p1', status: 'final', code: '4548-4', from: '2025-01-01', to: '2025-01-31', limit: 50, offset: 0,
      });
      assert.deepEqual(res.body.data, [{ id: 'o1' }]);
      assert.deepEqual(res.body.awaitingReview, [{ inboundId: 7 }]);
    }
  }));

test('patient collections: unknown patient or collection is 404, bad date is 400', () =>
  withApp({ 'patients.get': (id) => (id === 'p1' ? { id } : null), 'records.search': page([]), 'patients.awaitingReview': [] }, async (api) => {
    assert.equal((await api.get('/patients/nobody/observations')).status, 404);
    assert.equal((await api.get('/patients/p1/nonsense')).status, 404);
    assert.equal((await api.get('/patients/p1/observations?from=01/05/2025')).status, 400);
    assert.equal((await api.get('/patients/p1/observations?to=2025-13-40')).status, 400);
  }));

test('GET /records passes every filter', () =>
  withApp({ 'records.search': { ...page([]), filtersApplied: ['x'] } }, async (api, s) => {
    const res = await api.get('/records?type=Procedure&patientId=p1&status=completed&code=73761001&from=2024-01-01&to=2024-12-31&limit=10&offset=20');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.filtersApplied, ['x']);
    assert.deepEqual(s.lastCall('records.search').args[0], {
      type: 'Procedure', patientId: 'p1', status: 'completed', code: '73761001', from: '2024-01-01', to: '2024-12-31', limit: 10, offset: 20,
    });
  }));

test('GET /records/:type/:id passes includeRaw, returns the record or 404', () =>
  withApp({ 'records.get': (type, id) => (id === 'o1' ? { resourceType: type, id } : null) }, async (api, s) => {
    const res = await api.get('/records/Observation/o1?includeRaw=true');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { resourceType: 'Observation', id: 'o1' });
    assert.deepEqual(s.lastCall('records.get').args, ['Observation', 'o1', { includeRaw: true }]);
    await api.get('/records/Observation/o1');
    assert.deepEqual(s.lastCall('records.get').args[2], { includeRaw: false });
    assert.equal((await api.get('/records/Observation/nope')).status, 404);
    assert.equal((await api.get('/records/Observation/o1?includeRaw=yes')).status, 400);
  }));

test('GET /records/:type/:id/history returns the versions, or 404', () =>
  withApp({ 'records.history': (type, id) => (id === 'o1' ? [{ version: 1 }, { version: 2 }] : null) }, async (api) => {
    const res = await api.get('/records/Observation/o1/history');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { data: [{ version: 1 }, { version: 2 }] });
    assert.equal((await api.get('/records/Observation/nope/history')).status, 404);
  }));

test('errors thrown by a service keep their status and code', () =>
  withApp({ 'patients.list': conflict('nope') }, async (api) => {
    const res = await api.get('/patients');
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { error: { code: 'conflict', message: 'nope' } });
  }));

test('unexpected errors become a 500 without leaking details', () =>
  withApp({ 'patients.list': new Error('secret internals') }, async (api) => {
    const res = await api.get('/patients');
    assert.equal(res.status, 500);
    assert.equal(res.body.error.code, 'internal_error');
    assert.ok(!res.text.includes('secret internals'));
  }));

test('unknown routes return a JSON 404', () => withApp({}, async (api) => {
  const res = await api.get('/nope');
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'not_found');
}));

test('GET /patients/:id/other lists types without a collection of their own, with the usual filters plus type', () =>
  withApp({ 'patients.get': { id: 'p1' }, 'patients.awaitingReview': [{ inboundId: 7 }], 'records.search': { ...page([{ id: 'im1' }]), filtersApplied: [] } }, async (api, s) => {
    const excludeTypes = ['Patient', 'Condition', 'Observation', 'MedicationRequest', 'Procedure', 'DocumentReference'];
    const res = await api.get('/patients/p1/other?status=completed&from=2024-01-01&limit=10&offset=20');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, [{ id: 'im1' }]);
    assert.deepEqual(res.body.awaitingReview, [{ inboundId: 7 }]);
    assert.deepEqual(s.lastCall('records.search').args[0], { excludeTypes, patientId: 'p1', status: 'completed', from: '2024-01-01', limit: 10, offset: 20 });
    await api.get('/patients/p1/other?type=Immunization');
    assert.deepEqual(s.lastCall('records.search').args[0], { excludeTypes, type: 'Immunization', patientId: 'p1', limit: 50, offset: 0 });
    assert.equal((await api.get('/patients/p1/other?limit=0')).status, 400);
  }));
