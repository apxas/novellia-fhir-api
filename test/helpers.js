const path = require('path');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { createServices } = require('../src/services');
const { DATASET } = require('./dataset');

const SAMPLE_FILE = path.join(__dirname, '..', 'backend-takehome-fhir-resources.txt');

// Starts the app on a free port and returns a tiny HTTP client for it.
async function serve(services) {
  const server = createApp(services).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text };
  };
  return {
    get: (url) => call('GET', url),
    post: (url, body) => call('POST', url, body),
    put: (url, body) => call('PUT', url, body),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Stand-in services for API contract tests: every method records its
// arguments and returns whatever the test configured in `returns`.
function fakeServices(returns = {}) {
  const calls = [];
  const group = (name, methods) =>
    Object.fromEntries(methods.map((m) => [m, (...args) => {
      calls.push({ method: `${name}.${m}`, args });
      const r = returns[`${name}.${m}`];
      if (r instanceof Error) throw r;
      return typeof r === 'function' ? r(...args) : r;
    }]));
  return {
    calls,
    lastCall: (method) => calls.filter((c) => c.method === method).pop(),
    ingest: group('ingest', ['loadFile', 'loadLines']),
    patients: group('patients', ['list', 'get', 'summary', 'awaitingReview']),
    records: group('records', ['search', 'get', 'history']),
    admin: group('admin', ['listInbound', 'getInbound', 'correct', 'dismiss', 'updateRecord', 'retractRecord', 'overview', 'patientAudit']),
  };
}

// Real services on a throwaway in-memory database.
function realServices() {
  const db = openDb(':memory:');
  return { db, ...createServices(db) };
}

// Real services with the test dataset (test/dataset.js) loaded.
function loadedServices() {
  const s = realServices();
  s.loadResult = s.ingest.loadLines(DATASET.map((r) => JSON.stringify(r)), 'test-dataset');
  return s;
}

const lines = (...resources) => resources.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)));

const patient = (over = {}) => ({
  resourceType: 'Patient', id: 'jane-doe', name: [{ family: 'Doe', given: ['Jane'] }], gender: 'female', birthDate: '1980-01-01', ...over,
});
const observation = (over = {}) => ({
  resourceType: 'Observation', id: 'obs-1', status: 'final',
  code: { coding: [{ system: 'http://loinc.org', code: '4548-4', display: 'Hemoglobin A1c' }], text: 'HbA1c' },
  subject: { reference: 'Patient/jane-doe' }, effectiveDateTime: '2025-01-05T08:15:00Z',
  valueQuantity: { value: 7.8, unit: '%' }, ...over,
});

module.exports = { SAMPLE_FILE, serve, fakeServices, realServices, loadedServices, lines, patient, observation };
