// Reads the fields we care about out of a FHIR resource. Nothing here decides
// whether a record is accepted; that is the gate's job (services/gate.js).
// Every accessor tolerates missing or wrongly-typed fields, because the data is messy.

// Types we understand in detail. Each must be linked to a patient.
const CLINICAL_TYPES = ['Condition', 'Observation', 'MedicationRequest', 'Procedure', 'DocumentReference'];
// Types with their own section in a patient's views; every other type is listed under "other".
const PATIENT_SECTION_TYPES = ['Patient', ...CLINICAL_TYPES];
// Types that are stored but never linked to a patient.
const UNLINKED_TYPES = ['Patient', 'Binary'];

// Formats from https://hl7.org/fhir/R4/datatypes.html (date, dateTime).
const DATE = /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)(-(0[1-9]|1[0-2])(-(0[1-9]|[1-2][0-9]|3[0-1]))?)?$/;
const DATE_TIME = /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)(-(0[1-9]|1[0-2])(-(0[1-9]|[1-2][0-9]|3[0-1])(T([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?(Z|(\+|-)((0[0-9]|1[0-3]):[0-5][0-9]|14:00)))?)?)?$/;

const obj = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' && v !== '' ? v : null);

// Which field holds "what this record is about", per type.
function conceptOf(resource) {
  switch (resource.resourceType) {
    case 'MedicationRequest': return obj(resource.medicationCodeableConcept);
    case 'DocumentReference': return obj(resource.type);
    case 'Condition':
    case 'Observation':
    case 'Procedure': return obj(resource.code);
    default: return genericConcept(resource);
  }
}

// For FHIR types we have no specific support for: `code` if there is one, otherwise the first
// field named like a code (Immunization.vaccineCode, MedicationStatement.medicationCodeableConcept),
// otherwise `type`. This only provides a label; it is never used to accept or hold a record.
function genericConcept(resource) {
  const looksLikeConcept = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && ('coding' in v || 'text' in v);
  if (looksLikeConcept(resource.code)) return resource.code;
  const named = Object.keys(resource).find((k) => /(Code|CodeableConcept)$/.test(k) && looksLikeConcept(resource[k]));
  if (named) return resource[named];
  const type = Array.isArray(resource.type) ? resource.type[0] : resource.type;
  return looksLikeConcept(type) ? type : {};
}

// A FHIR CodeableConcept → the clinic's own label plus the first code.
function readConcept(concept) {
  const coding = obj(arr(obj(concept).coding)[0]);
  const codeDisplay = str(coding.display);
  return {
    code: str(coding.code),
    codeSystem: str(coding.system),
    display: str(obj(concept).text) ?? codeDisplay, // the clinic's wording, falling back to the code's
    codeDisplay,                                    // the code's official wording
  };
}

function statusOf(resource) {
  if (resource.resourceType === 'Condition') {
    const verification = readConcept(resource.verificationStatus).code;
    return verification === 'entered-in-error' ? verification : readConcept(resource.clinicalStatus).code;
  }
  return str(resource.status);
}

// The clinically relevant date for the type.
function dateOf(r) {
  switch (r.resourceType) {
    case 'Patient':
    case 'Binary': return null;
    case 'Observation': return str(r.effectiveDateTime) ?? str(obj(r.effectivePeriod).start) ?? str(r.effectiveInstant) ?? str(r.issued);
    case 'Condition': return str(r.onsetDateTime) ?? str(obj(r.onsetPeriod).start) ?? str(r.recordedDate);
    case 'MedicationRequest': return str(r.authoredOn);
    case 'Procedure': return str(r.performedDateTime) ?? str(obj(r.performedPeriod).start);
    case 'DocumentReference': return str(r.date);
    default:
      return str(r.date) ?? str(r.recordedDate) ?? str(r.onsetDateTime) ?? str(r.authoredOn) ?? str(r.effectiveDateTime)
        ?? str(r.performedDateTime) ?? str(r.occurrenceDateTime) ?? str(obj(r.period).start);
  }
}

// Every date-like field we know of, with the format it must follow. Used by the gate.
function dateFields(r) {
  const out = [];
  const add = (name, value, format) => { if (value !== undefined && value !== null) out.push({ name, value, format }); };
  add('birthDate', r.birthDate, DATE);
  for (const name of ['date', 'recordedDate', 'onsetDateTime', 'abatementDateTime', 'authoredOn', 'effectiveDateTime',
    'effectiveInstant', 'issued', 'performedDateTime', 'occurrenceDateTime']) add(name, r[name], DATE_TIME);
  for (const name of ['effectivePeriod', 'onsetPeriod', 'performedPeriod', 'period']) {
    add(`${name}.start`, obj(r[name]).start, DATE_TIME);
    add(`${name}.end`, obj(r[name]).end, DATE_TIME);
  }
  return out;
}

// The raw patient reference, e.g. "Patient/jane-doe". FHIR uses `subject` on
// most types and `patient` on some (AllergyIntolerance, Immunization, ...).
function patientReference(resource) {
  return str(obj(resource.subject).reference) ?? str(obj(resource.patient).reference);
}

function patientName(resource) {
  const names = arr(resource.name).map(obj);
  const name = names.find((n) => n.use === 'official') ?? names[0] ?? {};
  const given = arr(name.given).filter((g) => typeof g === 'string').join(' ') || null;
  const family = str(name.family);
  const full = str(name.text) ?? ([given, family].filter(Boolean).join(' ') || null);
  return { givenName: given, familyName: family, name: full };
}

// One measured value. `holder` is the Observation itself or one of its components.
function readValue(holder, label) {
  const base = { code: label.code, display: label.display, value: null, unit: null, valueText: null };
  const q = holder.valueQuantity;
  if (q !== null && typeof q === 'object') {
    return { ...base, value: typeof q.value === 'number' ? q.value : null, unit: str(q.unit) ?? str(q.code) };
  }
  if (typeof holder.valueInteger === 'number') return { ...base, value: holder.valueInteger };
  if (typeof holder.valueString === 'string') return { ...base, valueText: holder.valueString };
  if (typeof holder.valueBoolean === 'boolean') return { ...base, valueText: String(holder.valueBoolean) };
  if (holder.valueCodeableConcept) {
    const c = readConcept(holder.valueCodeableConcept);
    return { ...base, valueText: c.display ?? c.code };
  }
  if (typeof holder.valueDateTime === 'string') return { ...base, valueText: holder.valueDateTime };
  return null;
}

// An Observation's values: its own, then one per component (e.g. systolic and diastolic).
function observationValues(resource) {
  if (resource.resourceType !== 'Observation') return [];
  const values = [readValue(resource, readConcept(resource.code))];
  for (const component of arr(resource.component).map(obj)) values.push(readValue(component, readConcept(component.code)));
  return values.filter(Boolean);
}

// The common fields stored as columns for every record.
function normalize(resource) {
  if (resource.resourceType === 'Patient') {
    return { status: null, code: null, codeSystem: null, display: patientName(resource).name, codeDisplay: null, date: null };
  }
  return { status: statusOf(resource), ...readConcept(conceptOf(resource)), date: dateOf(resource) };
}

module.exports = {
  CLINICAL_TYPES, UNLINKED_TYPES, PATIENT_SECTION_TYPES, obj, arr, str,
  normalize, readConcept, conceptOf, dateFields, patientReference, patientName, observationValues,
};
