# Novellia FHIR API – design and build plan

Working document. Records what was decided and why, and tracks the build.
Earlier solo attempt (not the basis for this build): `../Novellia-claude-1`.

## 1. Context

- Take-home: build an API that makes FHIR data from clinic partners useful and
  queryable. Input is `backend-takehome-fhir-resources.txt` (JSONL, 129 lines).
- Brief: no ingestion flow or auth required; handle messy data; add one extra
  capability; will be tested with unseen data; must run with minimal setup;
  reviewers will ask for a live addition and a schema walkthrough.
- Assumed consumer: a Novellia product team building a patient- or
  clinician-facing app.

## 2. Decisions

| # | Topic | Decision |
| --- | --- | --- |
| S1 | Standard | Base FHIR R4. US Core 9.0.0 only as a tiebreaker where base FHIR is silent. (US Core as a requirement was rejected: 100 of 129 sample records fail its mandatory fields.) |
| S2 | Data model | Three layers: current records; history of every change; inbound log of every attempt with status and reason. |
| S3 | Storage shape | One shared table for all resource types + one versions table + one inbound log, plus derived tables (`patients`, `observation_values`). |
| S4 | Principle | Bad data never changes live values. It is held for a person to review, correct and resubmit. |
| S5 | Input | The text file, loaded at startup. No separate ingestion service. |
| S6 | Extras | Review-and-correct workflow (the "additional capability") + patient summary. |
| S7 | API shape | Our own simplified JSON, not a FHIR REST API. FHIR vocabulary kept (type names, statuses, code systems). Original FHIR content available on request. |
| S8 | Stack | Node >= 22.5, Express, SQLite via built-in `node:sqlite`, DB on disk. `node:test` for tests. (`better-sqlite3` rejected: plain `npm ci` fails on slim/Alpine Node images.) |
| S9 | Replay | Automatic. After any change, held entries are re-run through the gate until nothing more changes. |

### Gate rule

> Invalid under base FHIR, unplaceable, or conflicting with a live value → **held**.
> Valid but incomplete → **applied with a warning**.

| # | Case | Outcome | Reason / warning code | Sample records |
| --- | --- | --- | --- | --- |
| G0 | Not JSON, or no `resourceType` / `id` | rejected | `invalid_json`, `missing_type_or_id` | – |
| G1 | Patient ref matches exactly one patient only when case is ignored | held; `likely_patient_id` set; shown on that patient's views | `patient_ref_case_mismatch` | `med-nw-003` |
| G2 | Patient ref doesn't resolve, or display name only | held; no patient suggested (no name matching, ever) | `patient_ref_unresolved`, `patient_ref_missing` | `obs-nw-006`, `obs-kl-bad-001` |
| G3 | Same type + patient + code + date as a live record, different id | first stays live; second held | `possible_duplicate` | `obs-nw-dup-001` |
| G4 | As G3, and incoming status is `amended`/`corrected` | held (no auto-supersede) | `possible_amendment` | `obs-ti-005` |
| G5 | Code and label disagree | applied; not detected; both returned. `display` = clinic's text, `codeDisplay` = coding display | – | `proc-ti-001` + 4 |
| G6 | Status | all statuses applied. `entered-in-error` filtered from lists/summary unless that status is requested; response says so | – | – |
| G7 | Condition with no code | applied with warning; shown as unspecified | `missing_code` | `cond-nw-bad-001` |
| G8a | Real R4 type without specific support | applied using common fields | warning `unsupported_type` | – |
| G8b | Type not in FHIR R4 (incl. misspellings) | held | `unknown_resource_type` | `note-robby-001` |
| G9 | Malformed date; Observation with no code (base FHIR 1..1) | held | `invalid_date`, `missing_required_field` | – |
| G10 | Record whose patient is itself held | held, not "bad" | `waiting_on_patient` | – |
| G11 | Same id again | different content → new version (must pass gate); identical → `unchanged` | – | – |

Expected for the sample file: **122 applied, 1 applied with warnings, 6 held, 0 rejected.**

Details settled while building the services (stage 4):

- Safety net: if the gate itself throws on a record, the record is held as `processing_error` rather than stopping the load.
- Duplicate check (G3/G4) applies to any type with a patient, a code and a date. Live records marked `entered-in-error` do not
  count as a twin, and an incoming `entered-in-error` record is not checked.
- Replay re-labels a held record if its reason has changed (e.g. `patient_ref_unresolved` → `waiting_on_patient`), with an event.
- A Patient's own record carries its own id as `patient_id`, so its versions appear in its audit trail.
- An admin update goes through the gate like anything else: it can come back `held` or `unchanged`. A retraction also goes through the gate.
- Patient and Binary cannot be retracted (FHIR gives them no `entered-in-error` status): 409.
- `from` / `to` compare the first 10 characters of the stored date; records without a date are excluded when either is given.
- For an applied-with-warnings inbound entry, `reason_code` holds the first warning code.

Added after stage 5:

- Admin page (`public/admin.html`): a static page over the admin endpoints, served by the app at `/admin.html`.
- `src/server.js` reports a failed start (e.g. port in use) and exits non-zero; Express 5 passes listen errors to the callback.
- The patient summary also has `recentDocuments` (latest five) and `otherRecords` (up to 20 records of any type not shown
  in another section, newest first), both excluding entered-in-error, and `totals` with the full count behind each
  capped section. The admin patient page shows both.
- `GET /patients/:id/other`: a sixth patient collection for every type without one of its own, with the usual filters
  and paging plus `type`. `records.search` takes `excludeTypes` for it. Other types take their label from `code`, else a
  field named `*Code` / `*CodeableConcept`, else `type`.
- Admin Records screen: date filters, 50 per page with Previous / Next, and an "other types only" mode.
- Scope stops here. Considered and deliberately not built (kept on branch `backup/document-checks` and in a git stash):
  stricter DocumentReference checks at the gate, a "convert note to DocumentReference" button, and a general
  check / suggested-fixes / type-change tool.

Supported types (patient link required): Condition, Observation, MedicationRequest,
Procedure, DocumentReference. Also Patient and Binary (no patient link).
DocumentReference inlines `text/*` content from its Binary.
Other R4 types: applied generically; if a `subject`/`patient` reference is present it must resolve.
The R4 type-name list is to be fetched from hl7.org/fhir/R4/resourcelist.html into `src/fhir/r4Types.js`.

### Admin actions

| Action | Target | Effect |
| --- | --- | --- |
| Correct and resubmit | held entry | New inbound entry (`corrects_inbound_id`), through the gate. If applied, original → `superseded`. |
| Dismiss | held entry | → `dismissed`, with reason. Never replayed. |
| Update | live record | New version via a new inbound entry. |
| Retract | live record | New version marked `entered-in-error` (Condition: `verificationStatus`, and `clinicalStatus` removed). Never delete. |

Every admin write requires `submittedBy` and `note`. No auth is built; approach documented in README.

## 3. Schema

```
loads             id, source, started_at, finished_at
inbound_log       id, load_id, line_number, raw_text, content_hash,
                  resource_type, resource_id,
                  status,            -- applied | applied_with_warnings | unchanged | held | rejected | dismissed | superseded
                  reason_code, reason_detail,
                  patient_id,        -- exactly resolved patient, if any
                  likely_patient_id, -- G1 only
                  corrects_inbound_id, submitted_by, note,
                  received_at, resolved_at
inbound_events    id, inbound_id, status, reason_code, reason_detail, actor, occurred_at
                  -- append-only; one row per status change (inbound_log.status is only the current state)
resources         resource_type, id (PK together), version,
                  patient_id, status, code, code_system, display, code_display, date,
                  content (JSON), warnings (JSON array), inbound_id, updated_at
resource_versions resource_type, id, version (PK together), patient_id (owner at that version), content,
                  change_type (created | updated | retracted), inbound_id, changed_at
patients          id, family_name, given_name, full_name, gender, birth_date, active     -- derived
observation_values resource_id, position, code, display, value, unit, value_text         -- derived
```

- JSON is stored as TEXT (SQLite has no JSON type); `content` and `warnings` columns carry a `json_valid` CHECK. `raw_text` has none, since it may not be JSON.
- Patients are stored in `resources` like everything else; `patients` is a derived copy.
- Patient audit = `inbound_log` (+ `inbound_events`) where `patient_id`/`likely_patient_id` = P, merged by time with
  `resource_versions` where `patient_id` = P. Every status change writes an `inbound_events` row.
- "Awaiting review" for patient P = held inbound entries where `patient_id = P` or `likely_patient_id = P`.
- A file line whose `content_hash` already exists in `inbound_log` from an earlier load is skipped, so restarts are harmless.

## 4. Pipeline

1. Write the line to `inbound_log` as received.
2. Parse → gate. Rejected/held: record status + reason; stop.
3. Identical to current version → `unchanged`; stop.
4. In one DB transaction: insert `resource_versions`, upsert `resources`, refresh derived rows.
5. After a load, and after every admin action: replay held entries until a pass changes nothing.

## 5. Endpoints

Consumer:

| Endpoint | Notes |
| --- | --- |
| `GET /health` | |
| `GET /patients` | `name`, `gender`, `limit`, `offset` |
| `GET /patients/:id` | |
| `GET /patients/:id/summary` | active conditions, active medications, latest value per test, recent procedures, awaitingReview |
| `GET /patients/:id/{conditions,medications,observations,procedures,documents}` | `status`, `code`, `from`, `to`, `limit`, `offset` |
| `GET /patients/:id/other` | every other type; same filters plus `type` |
| `GET /records` | `type`, `patientId`, `status`, `code`, `from`, `to`, `limit`, `offset` |
| `GET /records/:type/:id` | `?includeRaw=true` adds original FHIR |
| `GET /records/:type/:id/history` | all versions |

Admin:

| Endpoint | Notes |
| --- | --- |
| `GET /admin/inbound` | `status`, `reason`, `patientId`, paging |
| `GET /admin/inbound/:id` | raw text, status, reason, likely patient, linked corrections |
| `POST /admin/inbound/:id/correction` | body `{ resource, submittedBy, note }` |
| `POST /admin/inbound/:id/dismiss` | body `{ submittedBy, note }` |
| `PUT /admin/records/:type/:id` | body `{ resource, submittedBy, note }` |
| `POST /admin/records/:type/:id/retract` | body `{ submittedBy, note }` |
| `GET /admin/overview` | counts by status and reason |
| `GET /admin/patients/:id/audit` | one patient's time-ordered trail: inbound entries (with their status changes) and record versions |

Shapes:

- List: `{ data: [...], pagination: { total, limit, offset }, filtersApplied: [...], awaitingReview: [...] }`
  (`awaitingReview` only on patient-scoped responses).
- Error: `{ error: { code, message } }` with 400 / 404 / 409 / 500.
- Record: `{ resourceType, id, patientId, status, code, codeSystem, display, codeDisplay, date, version, warnings, ...typeSpecific }`.
  Observation adds `values: [{ code, display, value, unit, valueText }]`.
- Awaiting-review item: `{ inboundId, resourceType, resourceId, reason, detail, display, date, receivedAt }`.
- Paging: `limit` 1–200 (default 50), `offset` >= 0. Dates `YYYY-MM-DD`.

## 6. Code layout and service interfaces

```
src/server.js            start: open db, load file, listen
src/app.js               createApp(services) – services are injected so API tests can use stand-ins
src/config.js            PORT, DATA_FILE, DB_PATH
src/db.js                openDb(path) + schema
src/http.js              HttpError, query validation
src/routes/              patients.js, records.js, admin.js
src/fhir/                r4Types.js, normalize.js (resource → common fields + values)
src/services/
  ingestService.js       loadFile(path), submit(raw, meta), replayHeld()
  gate.js                evaluate(resource, lookups) → { outcome, reasonCode, detail, patientId, likelyPatientId, warnings }
  patientService.js      list(filters), get(id), summary(id)
  recordService.js       search(filters), get(type, id, opts), history(type, id)
  adminService.js        listInbound(filters), getInbound(id), correct(id, body), dismiss(id, body),
                         updateRecord(type, id, body), retractRecord(type, id, body), overview(),
                         patientAudit(patientId)
test/api/                contract tests against stand-in services
test/services/           functionality tests against a temp database
test/e2e.test.js         real app + real services + sample file
```

## 7. Build stages (check with the user before every commit)

- [x] 1. Infrastructure: git init, package.json, Express app with `/health`, config, db + schema, Dockerfile, README stub. → checkpoint → commit
- [x] 2. Tests: API contract tests, service tests, e2e test; service skeletons that throw "not implemented". Expect failures. → checkpoint → commit
  - Tests use their own dataset (`test/dataset.js`: 20 records → 14 applied, 1 with warnings, 5 held), not the take-home file. Only `test/sample-file.test.js` reads the take-home file (122 / 1 / 6 / 0) and skips itself if the file is absent.
- [x] 3. APIs: routes, validation, error handling, wired to skeleton services. Expect API tests green, service/e2e tests red. → checkpoint → commit
- [x] 4. Services: gate, ingest, replay, queries, admin actions. Expect all green. List any test changes. → checkpoint → commit
- [x] 5. README (run, curl examples, design, limitations, auth approach, tools used).

## 8. Known limitations to document

- Code/label conflicts are not detected (G5).
- Reads are not audited; only writes are logged.
- "First arrival wins" for duplicates is file order, which may be arbitrary.
- Held records are invisible to users unless they name a patient exactly or by case-only match.
- No auth; admin endpoints are unprotected.
- Only Observation's required code is enforced; other base-FHIR required fields are not.
- `node:sqlite` is marked experimental in Node 22.
