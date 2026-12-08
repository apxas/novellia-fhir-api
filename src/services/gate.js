// The gate decides what happens to an incoming record (docs/PLAN.md section 2):
//   invalid under base FHIR, unplaceable, or conflicting with a live value → held
//   valid but incomplete                                                    → applied with a warning
// It only reads; it never writes. `lookups` answers questions about current data.
const { R4_TYPES } = require('../fhir/r4Types');
const { CLINICAL_TYPES, UNLINKED_TYPES, normalize, dateFields, patientReference } = require('../fhir/normalize');

// "Patient/jane-doe" (or a URL ending that way) → "jane-doe".
function patientIdFrom(reference) {
  const parts = reference.split('/');
  return parts.length >= 2 && parts[parts.length - 2] === 'Patient' ? parts[parts.length - 1] : null;
}

// Works out which patient the record belongs to.
// Returns { patientId } when placed, or { hold: [reasonCode, detail], likelyPatientId }.
function resolvePatient(resource, lookups) {
  const type = resource.resourceType;
  if (UNLINKED_TYPES.includes(type)) return { patientId: type === 'Patient' ? resource.id : null };

  const reference = patientReference(resource);
  const required = CLINICAL_TYPES.includes(type) || !R4_TYPES.has(type);
  if (!reference) {
    return required ? { hold: ['patient_ref_missing', 'The record has no patient reference'] } : { patientId: null };
  }
  const id = patientIdFrom(reference);
  if (!id) {
    // Other FHIR types may legitimately point at something that is not a patient (a Group, a Location).
    return required ? { hold: ['patient_ref_unresolved', `"${reference}" is not a patient reference`] } : { patientId: null };
  }
  if (lookups.patientExists(id)) return { patientId: id };
  if (lookups.patientIsHeld(id)) {
    return { hold: ['waiting_on_patient', `Patient/${id} is itself held for review`] };
  }
  const sameIgnoringCase = lookups.patientIdsIgnoringCase(id);
  if (sameIgnoringCase.length === 1) {
    return {
      hold: ['patient_ref_case_mismatch', `No Patient/${id}; Patient/${sameIgnoringCase[0]} differs only by upper/lower case`],
      likelyPatientId: sameIgnoringCase[0],
    };
  }
  return { hold: ['patient_ref_unresolved', `No patient with id "${id}"`] };
}

// → { outcome: 'held' | 'applied', reasonCode, detail, patientId, likelyPatientId, warnings, fields }
function evaluate(resource, lookups) {
  const type = resource.resourceType;
  const fields = normalize(resource);
  const link = resolvePatient(resource, lookups);
  const result = { patientId: link.patientId ?? null, likelyPatientId: link.likelyPatientId ?? null, warnings: [], fields };
  const hold = (reasonCode, detail) => ({ ...result, outcome: 'held', reasonCode, detail });

  // G8b: not a FHIR R4 type at all (this also catches misspelled type names).
  if (!R4_TYPES.has(type)) return hold('unknown_resource_type', `"${type}" is not a FHIR R4 resource type`);

  // G9: required by base FHIR.
  if (type === 'Observation' && !fields.code && !fields.display) {
    return hold('missing_required_field', 'An Observation must have a code saying what was measured');
  }
  for (const { name, value, format } of dateFields(resource)) {
    if (typeof value !== 'string' || !format.test(value)) {
      return hold('invalid_date', `${name} is not a valid FHIR date: ${JSON.stringify(value)}`);
    }
  }

  // G1, G2, G10: the record must be placed with a patient.
  if (link.hold) return hold(...link.hold);

  // G3, G4: a different record already says something about the same patient, code and time.
  if (result.patientId && fields.code && fields.date && fields.status !== 'entered-in-error') {
    const twin = lookups.findTwin({ type, id: resource.id, patientId: result.patientId, code: fields.code, date: fields.date });
    if (twin) {
      const amended = fields.status === 'amended' || fields.status === 'corrected';
      return hold(amended ? 'possible_amendment' : 'possible_duplicate',
        `Same patient, code and date as ${type}/${twin}${amended ? `, and marked ${fields.status}` : ''}`);
    }
  }

  // Valid but incomplete: applied, with a warning.
  if (type === 'Condition' && !fields.code && !fields.display) result.warnings.push('missing_code'); // G7
  if (!CLINICAL_TYPES.includes(type) && !UNLINKED_TYPES.includes(type)) result.warnings.push('unsupported_type'); // G8a

  return { ...result, outcome: 'applied', reasonCode: null, detail: null };
}

module.exports = { evaluate };
