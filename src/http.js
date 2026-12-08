// Reading and validating request input. Every function throws a 400 on bad input.
const { badRequest, notFound } = require('./errors');

const INBOUND_STATUSES = ['applied', 'applied_with_warnings', 'unchanged', 'held', 'rejected', 'dismissed', 'superseded'];

// A query value that must be a single string (not repeated), or absent.
function text(query, name) {
  const v = query[name];
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string') throw badRequest(`${name} must be given once`);
  return v;
}

function int(query, name, { min, max, fallback }) {
  const v = text(query, name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw badRequest(`${name} must be a whole number ${max === undefined ? `of ${min} or more` : `from ${min} to ${max}`}`);
  }
  return n;
}

const paging = (query) => ({
  limit: int(query, 'limit', { min: 1, max: 200, fallback: 50 }),
  offset: int(query, 'offset', { min: 0, fallback: 0 }),
});

// A calendar date as YYYY-MM-DD.
function date(query, name) {
  const v = text(query, name);
  if (v === undefined) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
    throw badRequest(`${name} must be a date like 2025-01-31`);
  }
  return v;
}

function oneOf(query, name, allowed) {
  const v = text(query, name);
  if (v !== undefined && !allowed.includes(v)) throw badRequest(`${name} must be one of: ${allowed.join(', ')}`);
  return v;
}

function bool(query, name) {
  const v = oneOf(query, name, ['true', 'false']);
  return v === 'true';
}

// Drops keys whose value is undefined, so services only see filters that were given.
const given = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

// The filters shared by /records and the patient collections.
const recordFilters = (query) => given({
  status: text(query, 'status'),
  code: text(query, 'code'),
  from: date(query, 'from'),
  to: date(query, 'to'),
  ...paging(query),
});

// A numeric id from the address, such as /admin/inbound/7.
function idParam(value) {
  if (!/^\d+$/.test(value)) throw badRequest('id must be a number');
  return Number(value);
}

// Who made an admin change and why. Both are required on every admin write.
function whoAndWhy(body) {
  const out = {};
  for (const name of ['submittedBy', 'note']) {
    const v = body && body[name];
    if (typeof v !== 'string' || v.trim() === '') throw badRequest(`${name} is required`);
    out[name] = v.trim();
  }
  return out;
}

// The FHIR resource in an admin write body.
function resourceBody(body) {
  const r = body && body.resource;
  if (r === null || typeof r !== 'object' || Array.isArray(r)) throw badRequest('resource is required and must be an object');
  return r;
}

// Services return null for "no such thing"; turn that into a 404.
function found(value, what) {
  if (value === null || value === undefined) throw notFound(`${what} not found`);
  return value;
}

module.exports = { INBOUND_STATUSES, text, paging, date, oneOf, bool, given, recordFilters, idParam, whoAndWhy, resourceBody, found };
