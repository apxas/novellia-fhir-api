// Contract tests for the admin endpoints, against stand-in services.
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, fakeServices } = require('../helpers');
const { conflict, notFound } = require('../../src/errors');

async function withApp(returns, fn) {
  const services = fakeServices(returns);
  const api = await serve(services);
  try { await fn(api, services); } finally { await api.close(); }
}

const who = { submittedBy: 'sam', note: 'checked with the clinic' };
const resource = { resourceType: 'Observation', id: 'o1' };

test('GET /admin/inbound passes filters and paging', () =>
  withApp({ 'admin.listInbound': { data: [{ id: 1 }], pagination: { total: 1, limit: 50, offset: 0 } } }, async (api, s) => {
    const res = await api.get('/admin/inbound?status=held&reason=possible_duplicate&patientId=p1');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, [{ id: 1 }]);
    assert.deepEqual(s.lastCall('admin.listInbound').args[0], {
      status: 'held', reason: 'possible_duplicate', patientId: 'p1', limit: 50, offset: 0,
    });
  }));

test('GET /admin/inbound rejects an unknown status', () =>
  withApp({ 'admin.listInbound': { data: [] } }, async (api) => {
    assert.equal((await api.get('/admin/inbound?status=bogus')).status, 400);
  }));

test('GET /admin/inbound/:id returns the entry, 404 if missing, 400 if the id is not a number', () =>
  withApp({ 'admin.getInbound': (id) => (id === 7 ? { id: 7, status: 'held' } : null) }, async (api, s) => {
    const res = await api.get('/admin/inbound/7');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { id: 7, status: 'held' });
    assert.deepEqual(s.lastCall('admin.getInbound').args, [7]);
    assert.equal((await api.get('/admin/inbound/8')).status, 404);
    assert.equal((await api.get('/admin/inbound/abc')).status, 400);
  }));

test('POST /admin/inbound/:id/correction passes the body and returns 201', () =>
  withApp({ 'admin.correct': { id: 130, status: 'applied', correctsInboundId: 7 } }, async (api, s) => {
    const res = await api.post('/admin/inbound/7/correction', { resource, ...who });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { id: 130, status: 'applied', correctsInboundId: 7 });
    assert.deepEqual(s.lastCall('admin.correct').args, [7, { resource, ...who }]);
  }));

test('correction requires resource, submittedBy and note', () =>
  withApp({ 'admin.correct': {} }, async (api, s) => {
    for (const body of [{ ...who }, { resource, note: 'x' }, { resource, submittedBy: 'sam' }, { resource: 'text', ...who }, { resource, submittedBy: '  ', note: 'x' }]) {
      const res = await api.post('/admin/inbound/7/correction', body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal(s.calls.length, 0);
  }));

test('POST /admin/inbound/:id/dismiss passes who and why', () =>
  withApp({ 'admin.dismiss': { id: 7, status: 'dismissed' } }, async (api, s) => {
    const res = await api.post('/admin/inbound/7/dismiss', who);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { id: 7, status: 'dismissed' });
    assert.deepEqual(s.lastCall('admin.dismiss').args, [7, who]);
    assert.equal((await api.post('/admin/inbound/7/dismiss', { note: 'x' })).status, 400);
  }));

test('PUT /admin/records/:type/:id passes the new version', () =>
  withApp({ 'admin.updateRecord': { id: 131, status: 'applied' } }, async (api, s) => {
    const res = await api.put('/admin/records/Observation/o1', { resource, ...who });
    assert.equal(res.status, 200);
    assert.deepEqual(s.lastCall('admin.updateRecord').args, ['Observation', 'o1', { resource, ...who }]);
    assert.equal((await api.put('/admin/records/Observation/o1', { ...who })).status, 400);
  }));

test('PUT /admin/records refuses a body whose type or id differs from the address', () =>
  withApp({ 'admin.updateRecord': {} }, async (api, s) => {
    const res = await api.put('/admin/records/Observation/other', { resource, ...who });
    assert.equal(res.status, 400);
    assert.equal(s.calls.length, 0);
  }));

test('POST /admin/records/:type/:id/retract passes who and why', () =>
  withApp({ 'admin.retractRecord': { id: 132, status: 'applied' } }, async (api, s) => {
    const res = await api.post('/admin/records/Observation/o1/retract', who);
    assert.equal(res.status, 200);
    assert.deepEqual(s.lastCall('admin.retractRecord').args, ['Observation', 'o1', who]);
    assert.equal((await api.post('/admin/records/Observation/o1/retract', {})).status, 400);
  }));

test('GET /admin/overview returns the service result', () =>
  withApp({ 'admin.overview': { byStatus: { held: 6 } } }, async (api) => {
    const res = await api.get('/admin/overview');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { byStatus: { held: 6 } });
  }));

test('GET /admin/patients/:id/audit returns the trail, or 404', () =>
  withApp({ 'admin.patientAudit': (id) => (id === 'p1' ? { patientId: 'p1', events: [] } : null) }, async (api) => {
    assert.deepEqual((await api.get('/admin/patients/p1/audit')).body, { patientId: 'p1', events: [] });
    assert.equal((await api.get('/admin/patients/nobody/audit')).status, 404);
  }));

test('service errors keep their status: 409 for a conflict, 404 for a missing target', () =>
  withApp({ 'admin.correct': conflict('entry is not held'), 'admin.dismiss': notFound('no such entry') }, async (api) => {
    assert.equal((await api.post('/admin/inbound/7/correction', { resource, ...who })).status, 409);
    assert.equal((await api.post('/admin/inbound/7/dismiss', who)).status, 404);
  }));

test('a missing body is a 400', () => withApp({ 'admin.dismiss': {} }, async (api, s) => {
  const res = await api.post('/admin/inbound/7/dismiss', undefined);
  assert.equal(res.status, 400);
  assert.equal(s.calls.length, 0);
}));

test('GET /admin.html serves the admin page', () => withApp({}, async (api) => {
  const res = await api.get('/admin.html');
  assert.equal(res.status, 200);
  assert.ok(res.text.includes('<title>Novellia admin</title>'));
}));
