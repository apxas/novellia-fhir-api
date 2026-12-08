// A small dataset written for the tests, so they do not depend on any data file.
// It has three patients and one example of each situation the tests exercise.
const SNOMED = 'http://snomed.info/sct';
const LOINC = 'http://loinc.org';
const RXNORM = 'http://www.nlm.nih.gov/research/umls/rxnorm';

const jane = { reference: 'Patient/jane-doe', display: 'Jane Doe' };
const omar = { reference: 'Patient/omar-reyes', display: 'Omar Reyes' };
const code = (system, c, display, text) => ({ coding: [{ system, code: c, display }], text });
const active = { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active' }] };
const resolved = { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'resolved' }] };
const hba1c = code(LOINC, '4548-4', 'Hemoglobin A1c', 'HbA1c');
const o2 = code(LOINC, '59408-5', 'Oxygen saturation', 'O2 Saturation');

const DATASET = [
  // Patients. Li Chen has no records at all.
  { resourceType: 'Patient', id: 'jane-doe', name: [{ use: 'official', family: 'Doe', given: ['Jane'] }], gender: 'female', birthDate: '1980-01-01', active: true },
  { resourceType: 'Patient', id: 'omar-reyes', name: [{ use: 'official', family: 'Reyes', given: ['Omar'] }], gender: 'male', birthDate: '1975-09-30', active: true },
  { resourceType: 'Patient', id: 'li-chen', name: [{ use: 'official', family: 'Chen', given: ['Li'] }], gender: 'female', birthDate: '1992-04-17', active: true },

  // Conditions. cond-jd-3 has no code: applied with a warning (G7).
  { resourceType: 'Condition', id: 'cond-jd-1', clinicalStatus: active, code: code(SNOMED, '38341003', 'Hypertensive disorder', 'Hypertension'), subject: jane, onsetDateTime: '2015-03-10' },
  { resourceType: 'Condition', id: 'cond-jd-2', clinicalStatus: active, code: code(SNOMED, '44054006', 'Diabetes mellitus type 2', 'Type 2 Diabetes'), subject: jane, onsetDateTime: '2018-07-22' },
  { resourceType: 'Condition', id: 'cond-jd-3', clinicalStatus: active, subject: jane, onsetDateTime: '2023-04-10' },
  { resourceType: 'Condition', id: 'cond-or-1', clinicalStatus: resolved, code: code(SNOMED, '31978002', 'Fracture of tibia', 'Fractured Tibia'), subject: omar, onsetDateTime: '2022-11-02' },

  // Medications. med-jd-2 links to "Jane-Doe": held, case-only mismatch (G1).
  { resourceType: 'MedicationRequest', id: 'med-jd-1', status: 'active', intent: 'order', medicationCodeableConcept: code(RXNORM, '314076', 'Lisinopril 10 MG', 'Lisinopril 10mg'), subject: jane, authoredOn: '2020-01-15T08:00:00Z' },
  { resourceType: 'MedicationRequest', id: 'med-jd-2', status: 'active', intent: 'order', medicationCodeableConcept: code(RXNORM, '617318', 'Atorvastatin 20 MG', 'Atorvastatin 20mg'), subject: { reference: 'Patient/Jane-Doe', display: 'Jane Doe' }, authoredOn: '2021-05-01T08:00:00Z' },

  // Observations.
  { resourceType: 'Observation', id: 'obs-jd-bp', status: 'final', code: code(LOINC, '85354-9', 'Blood pressure panel', 'Blood Pressure'), subject: jane, effectiveDateTime: '2025-01-05T08:00:00Z',
    component: [
      { code: code(LOINC, '8480-6', 'Systolic blood pressure'), valueQuantity: { value: 145, unit: 'mmHg' } },
      { code: code(LOINC, '8462-4', 'Diastolic blood pressure'), valueQuantity: { value: 92, unit: 'mmHg' } },
    ] },
  { resourceType: 'Observation', id: 'obs-jd-a1c-jan', status: 'final', code: hba1c, subject: jane, effectiveDateTime: '2025-01-05T08:15:00Z', valueQuantity: { value: 7.8, unit: '%' } },
  { resourceType: 'Observation', id: 'obs-jd-a1c-feb', status: 'final', code: hba1c, subject: jane, effectiveDateTime: '2025-02-10T08:15:00Z', valueQuantity: { value: 7.4, unit: '%' } },
  // Same patient, test and time as obs-jd-a1c-jan under a new id: held, possible duplicate (G3).
  { resourceType: 'Observation', id: 'obs-jd-a1c-dup', status: 'final', code: hba1c, subject: jane, effectiveDateTime: '2025-01-05T08:15:00Z', valueQuantity: { value: 7.9, unit: '%' } },
  { resourceType: 'Observation', id: 'obs-or-smoke', status: 'final', code: code(LOINC, '72166-2', 'Tobacco smoking status', 'Smoking Status'), subject: omar, effectiveDateTime: '2025-01-10T10:15:00Z', valueString: 'Former smoker, quit 2019' },
  { resourceType: 'Observation', id: 'obs-or-o2', status: 'final', code: o2, subject: omar, effectiveDateTime: '2025-01-08T09:10:00Z', valueQuantity: { value: 97, unit: '%' } },
  // Same as obs-or-o2 but marked amended, under a new id: held, possible amendment (G4).
  { resourceType: 'Observation', id: 'obs-or-o2-amend', status: 'amended', code: o2, subject: omar, effectiveDateTime: '2025-01-08T09:10:00Z', valueQuantity: { value: 96, unit: '%' } },
  // Links to a patient id that does not exist: held, unresolved (G2).
  { resourceType: 'Observation', id: 'obs-x-1', status: 'final', code: code(LOINC, '8867-4', 'Heart rate', 'Heart Rate'), subject: { reference: 'Patient/jdoe', display: 'Jane Doe' }, effectiveDateTime: '2025-02-10T08:20:00Z', valueQuantity: { value: 74, unit: 'beats/minute' } },

  // Procedures. proc-or-1's code and label disagree: both are kept (G5).
  { resourceType: 'Procedure', id: 'proc-jd-1', status: 'completed', code: code(SNOMED, '73761001', 'Colonoscopy', 'Colonoscopy'), subject: jane, performedDateTime: '2024-06-15T08:00:00Z' },
  { resourceType: 'Procedure', id: 'proc-or-1', status: 'completed', code: code(SNOMED, '232717009', 'Coronary artery bypass graft', 'Cardiac Catheterization'), subject: omar, performedDateTime: '2021-03-15T07:00:00Z' },

  // Not a FHIR R4 type: held, unknown resource type (G8b).
  { resourceType: 'ClinicalNote', id: 'note-1', status: 'final', subject: jane, date: '2025-01-05', content: 'Follow up in 4 weeks.' },
];

// What loading DATASET should produce.
const EXPECTED = {
  total: 20,
  counts: { applied: 14, applied_with_warnings: 1, held: 5, rejected: 0 },
  held: {
    'med-jd-2': 'patient_ref_case_mismatch',
    'obs-jd-a1c-dup': 'possible_duplicate',
    'obs-or-o2-amend': 'possible_amendment',
    'obs-x-1': 'patient_ref_unresolved',
    'note-1': 'unknown_resource_type',
  },
  liveObservations: 5, // 8 in the dataset, 3 held
};

const lineOf = (id) => DATASET.findIndex((r) => r.id === id) + 1;

module.exports = { DATASET, EXPECTED, lineOf };
