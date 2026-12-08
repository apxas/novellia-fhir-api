# Novellia Health – FHIR API

A Node API that loads FHIR records from clinic partners and makes them
queryable. Records that are invalid, can't be placed with a patient, or
conflict with existing data are never applied silently: they are held for a
person to review, correct and resubmit through the API.

- [Run it](#run-it)
- [Run the tests](#run-the-tests)
- [Using the API](#using-the-api)
- [Endpoints](#endpoints)
- [Admin page](#admin-page)
- [Walkthrough: fixing a held record](#walkthrough-fixing-a-held-record)
- [How messy data is handled](#how-messy-data-is-handled)
- [Design](#design)
- [Limitations](#limitations)
- [Authentication](#authentication-not-built)

The full list of decisions and the reasons for them is in [docs/PLAN.md](docs/PLAN.md).

## Run it

Requires **Node 22.5 or newer** (it uses Node's built-in SQLite, so there is
nothing to compile and no database to install).

```bash
npm install
npm start
```

The server loads `backend-takehome-fhir-resources.txt`, prints what happened to
it, and listens on <http://localhost:3000>:

```
Loaded backend-takehome-fhir-resources.txt: {"applied":122,"applied_with_warnings":1,"unchanged":0,"held":6,"rejected":0,"skipped":0}
Listening on http://localhost:3000
```

Check it is up:

```bash
curl -s localhost:3000/health
```

### With Docker

```bash
docker build -t novellia-api .
docker run --rm -p 3000:3000 novellia-api
```

The image contains the app and the sample data file. The database lives inside
the container, so it starts fresh each time the container is recreated. To keep
it between runs, mount a volume at `/app/data`:

```bash
docker run --rm -p 3000:3000 -v novellia-data:/app/data novellia-api
```

### Settings

All optional, set as environment variables.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `DATA_FILE` | `backend-takehome-fhir-resources.txt` | File to load at startup: one FHIR resource as JSON per line |
| `DB_PATH` | `data/novellia.db` | SQLite database file. Use `:memory:` for a throwaway database |

### Loading a different file

```bash
DATA_FILE=/path/to/other.jsonl DB_PATH=:memory: npm start
```

With Docker, mount the file and point `DATA_FILE` at it:

```bash
docker run --rm -p 3000:3000 -v /path/to/other.jsonl:/in/data.jsonl -e DATA_FILE=/in/data.jsonl novellia-api
```

### Things to know

- **Restarting is safe.** The file is read on every start, but a line that has
  already been loaded is skipped, so nothing is duplicated and corrections made
  through the admin endpoints are kept.
- **Starting over.** Stop the server and delete `data/novellia.db`.
- **Port already in use.** Use another port: `PORT=3001 npm start`, or with
  Docker change the first number: `docker run --rm -p 3001:3000 novellia-api`.

## Run the tests

```bash
npm test
```

| Tests | What they check |
| --- | --- |
| `test/api/` | Each endpoint's address, input validation, status codes, and what it passes to the services. Run against stand-in services. |
| `test/services/` | The behaviour: every gate rule, queries, the summary, and the review-and-correct workflow. Run against real services on an in-memory database. |
| `test/e2e.test.js` | The real app and real services together over HTTP. |
| `test/sample-file.test.js` | How the take-home file itself loads (122 / 1 / 6 / 0). Skipped if the file is absent. |

All tests except the last use their own small dataset, [test/dataset.js](test/dataset.js),
so they do not depend on the take-home file.

Run one file:

```bash
node --disable-warning=ExperimentalWarning --test test/services/ingest.test.js
```

## Using the API

Everything is JSON. This is a simplified API of our own, not a FHIR server: it
returns flat records with the fields an app needs, and keeps FHIR's vocabulary
(type names, statuses, code systems). The original FHIR resource is available
on request with `?includeRaw=true`.

**Lists** are paged and newest first:

```json
{
  "data": [ ... ],
  "pagination": { "total": 53, "limit": 50, "offset": 0 },
  "filtersApplied": ["Records with status entered-in-error are hidden; pass status=entered-in-error to see them"]
}
```

- `limit` is 1–200 (default 50); `offset` is 0 or more.
- Dates in filters are `YYYY-MM-DD`; `from` and `to` are inclusive.
- `filtersApplied` lists anything the API left out without being asked.

**A record** looks like this (`GET /records/Observation/obs-nw-001`):

```json
{
  "resourceType": "Observation",
  "id": "obs-nw-001",
  "patientId": "noah-wyle",
  "status": "final",
  "code": "85354-9",
  "codeSystem": "http://loinc.org",
  "display": "Blood Pressure",
  "codeDisplay": "Blood pressure panel",
  "date": "2025-01-05T08:00:00Z",
  "version": 1,
  "updatedAt": "2026-12-08T03:12:26.728Z",
  "warnings": [],
  "values": [
    { "code": "8480-6", "display": "Systolic blood pressure", "value": 145, "unit": "mmHg", "valueText": null },
    { "code": "8462-4", "display": "Diastolic blood pressure", "value": 92, "unit": "mmHg", "valueText": null }
  ]
}
```

- `display` is the clinic's own wording; `codeDisplay` is the official wording
  of the code. Both are returned because they sometimes disagree.
- Extra fields by type: Observation has `values`; Condition has
  `clinicalStatus` and `verificationStatus`; MedicationRequest has `intent` and
  `dosage`; DocumentReference has `attachments` (with the note's `text` when it
  is plain text); Patient has `name`, `givenName`, `familyName`, `gender`,
  `birthDate`.

**Errors** always have the same shape:

```json
{ "error": { "code": "bad_request", "message": "limit must be a whole number from 1 to 200" } }
```

| Status | Meaning |
| --- | --- |
| 400 | The request is malformed (bad paging, bad date, missing field) |
| 404 | No such patient, record, inbound entry or route |
| 409 | The action doesn't fit the current state (e.g. correcting an entry that is no longer held) |
| 500 | Unexpected failure; details are logged, not returned |

## Endpoints

### For apps

| Endpoint | What it returns |
| --- | --- |
| `GET /health` | `{"status":"ok"}` |
| `GET /patients` | Patients. Filters: `name` (any part, case ignored), `gender` |
| `GET /patients/:id` | One patient |
| `GET /patients/:id/summary` | A snapshot: active conditions, active medications, the latest result for each test, the newest 5 procedures and 5 documents, the newest 20 records of any other FHIR type, and anything awaiting review. `totals` gives the full count behind each capped section |
| `GET /patients/:id/conditions` | That patient's records of one type. The same pattern works for `medications`, `observations`, `procedures` and `documents`. Filters: `status`, `code`, `from`, `to` |
| `GET /patients/:id/other` | That patient's records of every other FHIR type (e.g. allergies, immunizations). Same filters, plus `type` to pick one |
| `GET /records` | Records across patients. Filters: `type`, `patientId`, `status`, `code`, `from`, `to` |
| `GET /records/:type/:id` | One record. Add `?includeRaw=true` for the original FHIR resource |
| `GET /records/:type/:id/history` | Every version the record has had, with who changed it and why |

Examples:

```bash
curl -s "localhost:3000/patients?name=wyle"
```

```bash
curl -s localhost:3000/patients/noah-wyle/summary
```

```bash
curl -s "localhost:3000/patients/noah-wyle/observations?code=4548-4&from=2025-01-01&to=2025-12-31"
```

```bash
curl -s "localhost:3000/patients/noah-wyle/other?type=Immunization&limit=20&offset=20"
```

```bash
curl -s "localhost:3000/records?type=Condition&status=active&limit=10"
```

```bash
curl -s "localhost:3000/records/Procedure/proc-ti-001?includeRaw=true"
```

**Awaiting review.** Every patient-scoped response (`summary` and the six
collections) includes an `awaitingReview` list: records that were held and that
name this patient. It is there so nobody takes the lists as complete when
something is waiting. For example, Noah Wyle's medications list shows two
prescriptions, and `awaitingReview` shows a third (Atorvastatin) that was held
because its patient link is spelled `Noah-Wyle`.

### For admins: review and correct

Every write needs `submittedBy` and `note` in the body, and both are kept in
the audit trail.

| Endpoint | What it does |
| --- | --- |
| `GET /admin/overview` | Counts of inbound entries by status, held entries by reason, and live records by type |
| `GET /admin/inbound` | Everything that ever arrived, applied or not. Filters: `status`, `reason`, `patientId` |
| `GET /admin/inbound/:id` | One entry: the text exactly as received, every status it has had, and corrections made to it |
| `POST /admin/inbound/:id/correction` | Resubmit a held entry with a fixed resource. Body: `{ resource, submittedBy, note }` |
| `POST /admin/inbound/:id/dismiss` | Close a held entry without applying it. Body: `{ submittedBy, note }` |
| `PUT /admin/records/:type/:id` | Replace a live record with a new version. Body: `{ resource, submittedBy, note }` |
| `POST /admin/records/:type/:id/retract` | Mark a live record as entered in error. Body: `{ submittedBy, note }` |
| `GET /admin/patients/:id/audit` | Everything that happened to one patient's data, oldest first |

Inbound statuses: `applied`, `applied_with_warnings`, `unchanged`, `held`,
`rejected`, `dismissed`, `superseded`.

Good to know:

- **Corrections and updates go through the same checks as loaded data.** The
  response is the new inbound entry; look at its `status`. A correction that
  still has a problem comes back `held` with the reason, and the original stays
  held too.
- **Nothing is deleted.** Retracting creates a new version marked
  `entered-in-error`, which is hidden from lists and summaries unless you ask
  for `status=entered-in-error`. Older versions stay in the history.
- **Fixing one thing can release others.** After every admin action, held
  records are checked again automatically. Retract a wrong result and the held
  duplicate of it is applied; correct a held patient and that patient's waiting
  records follow.

## Admin page

A small web page for the review-and-correct workflow, at
<http://localhost:3000/admin.html> once the server is running. It is one static
file ([public/admin.html](public/admin.html)) with no build step, and it holds
no logic of its own: every screen reads from, and every button calls, one of
the endpoints above.

| Screen | What you can do |
| --- | --- |
| Review queue | See counts by reason and everything that arrived, filtered by status (held by default). Click an entry to open it. |
| Entry | See why it was held, the likely patient, the record as received and its status history. Edit the record and **Resubmit**, or **Dismiss** it. |
| Patients → a patient | Search patients. A patient's page shows what is awaiting review, their summary, and their audit trail. Capped sections say "showing 5 of 12" and link to the full list. |
| Records → a record | Filter records by type, patient, status, code and dates, 50 per page with Previous / Next. "Other types only" lists a patient's records of types without a section of their own. A record's page shows its fields and version history. Edit and **Save as new version**, or **Retract**. |

Every action asks for your name and a note; the name is remembered in the
browser. After an action the page shows the result, for example `applied`, or
`held` with the reason if the corrected record still has a problem (your edits
stay in the box so you can fix them and try again).

Like the admin endpoints, the page has no sign-in.

## Walkthrough: fixing a held record

On a fresh database, with the sample file loaded.

1. See what is held:

```bash
curl -s "localhost:3000/admin/inbound?status=held"
```

2. Look at one entry. Entry 41 is an Atorvastatin prescription whose patient
   link is `Patient/Noah-Wyle`; the patient's id is `noah-wyle`. The response
   includes `"likelyPatientId": "noah-wyle"` and the record exactly as received.

```bash
curl -s localhost:3000/admin/inbound/41
```

3. Before fixing it, note that the patient's summary lists two active
   medications and shows this one under `awaitingReview`:

```bash
curl -s localhost:3000/patients/noah-wyle/summary
```

4. Resubmit it with the link corrected:

```bash
curl -s -X POST localhost:3000/admin/inbound/41/correction \
  -H 'content-type: application/json' \
  -d '{
    "submittedBy": "sam",
    "note": "Patient id was capitalised by the clinic; confirmed it is noah-wyle",
    "resource": {
      "resourceType": "MedicationRequest",
      "id": "med-nw-003",
      "status": "active",
      "intent": "order",
      "medicationCodeableConcept": {
        "coding": [{ "system": "http://www.nlm.nih.gov/research/umls/rxnorm", "code": "617318", "display": "Atorvastatin 20 MG" }],
        "text": "Atorvastatin 20mg"
      },
      "subject": { "reference": "Patient/noah-wyle", "display": "Noah Wyle" },
      "authoredOn": "2019-12-01T10:00:00Z",
      "requester": { "reference": "Practitioner/dr-robinavitch" },
      "dosageInstruction": [{ "text": "Take one tablet daily in the evening" }]
    }
  }'
```

   The response is a new inbound entry with `"status": "applied"` and
   `"correctsInboundId": 41`. Entry 41 is now `superseded`.

5. Run the summary again: Atorvastatin is in the active medications and no
   longer awaiting review. The whole story is in the audit trail:

```bash
curl -s localhost:3000/admin/patients/noah-wyle/audit
```

Other things to try:

```bash
curl -s -X POST localhost:3000/admin/records/Observation/obs-nw-002/retract \
  -H 'content-type: application/json' \
  -d '{"submittedBy":"sam","note":"Lab confirmed 7.9 is the correct result"}'
```

That retracts the live HbA1c result of 7.8; the held duplicate (7.9, same
patient, test and time) is then applied automatically.

```bash
curl -s -X POST localhost:3000/admin/inbound/123/dismiss \
  -H 'content-type: application/json' \
  -d '{"submittedBy":"sam","note":"Not clinical content"}'
```

## How messy data is handled

The rule:

> Invalid under base FHIR, unplaceable, or conflicting with a live value → **held**.
> Valid but incomplete → **applied with a warning**.

"Held" means the record is logged but changes nothing, until a person corrects
or dismisses it.

| Situation | Outcome | Reason code |
| --- | --- | --- |
| Not JSON, or no `resourceType` / `id` | rejected | `invalid_json`, `missing_type_or_id` |
| Patient link matches a patient only if upper/lower case is ignored | held, with the likely patient named | `patient_ref_case_mismatch` |
| Patient link points at nobody, or there is only a display name | held; no patient is guessed | `patient_ref_unresolved`, `patient_ref_missing` |
| The patient itself is held | held until the patient is fixed | `waiting_on_patient` |
| Same patient, code and date as a live record, under a different id | the first stays; the second is held | `possible_duplicate` |
| As above, and marked `amended` or `corrected` | held (not swapped in automatically) | `possible_amendment` |
| Type is not a FHIR R4 type (including misspellings) | held | `unknown_resource_type` |
| Malformed date; Observation with no code | held | `invalid_date`, `missing_required_field` |
| Condition with no code | applied, with a warning | `missing_code` |
| A real FHIR type this API has no specific support for | applied using its common fields, with a warning | `unsupported_type` |
| Same id again | a new version if the content differs; `unchanged` if identical | – |

Patients are never matched by name: two different people can share one, and a
wrong match puts data on the wrong person's record.

In the sample file this holds six records and warns on one:

| Record | Why |
| --- | --- |
| `med-nw-003` | links to `Patient/Noah-Wyle` (case differs) |
| `obs-nw-006` | links to `Patient/nwyle`, which doesn't exist |
| `obs-kl-bad-001` | has a patient name but no link |
| `obs-nw-dup-001` | same patient, test and time as `obs-nw-002`, different value |
| `obs-ti-005` | same patient, test and time as `obs-ti-003`, and marked `amended` |
| `note-robby-001` | `ClinicalNote` is not a FHIR type |
| `cond-nw-bad-001` | a condition with no code (applied with a warning) |

## Design

**Standard.** Base FHIR R4. The list of valid resource types and the date
formats come from the specification
([resource list](https://hl7.org/fhir/R4/resourcelist.html),
[data types](https://hl7.org/fhir/R4/datatypes.html)).

**Three layers of data**, in a SQLite file: what arrived, what is current, and
how it got that way.

| Table | Holds |
| --- | --- |
| `inbound_log` | Every record that ever arrived, exactly as received, with its status and the reason |
| `inbound_events` | Every status change of an inbound entry, so the log still shows something was held after it is fixed |
| `resources` | The current version of every accepted record, all types in one table, with common fields as columns and the full FHIR resource as JSON |
| `resource_versions` | Every version each record has had, and which inbound entry caused it |
| `patients`, `observation_values` | Copies of patient details and measured values in plain columns, for querying |
| `loads` | One row per file load |

The schema, with comments, is in [src/db.js](src/db.js).

**Code layout.**

```
src/server.js                   opens the database, loads the file, starts listening
src/app.js                      builds the Express app around a set of services
src/http.js                     request validation shared by all routes
src/routes/                     one file each for patients, records and admin
src/services/gate.js            decides what happens to a record (never writes)
src/services/ingestService.js   logs, applies, and replays held records
src/services/recordService.js   record queries and history
src/services/patientService.js  patient queries and the summary
src/services/adminService.js    the review-and-correct workflow
src/fhir/                       FHIR type list and field reading
public/admin.html               the admin page: a thin UI over the admin endpoints
```

Adding a filter or an endpoint usually means a few lines in a route file and a
query in one service. Adding detailed support for a new FHIR type means adding
it to `CLINICAL_TYPES` in [src/fhir/normalize.js](src/fhir/normalize.js) and
saying which field holds its code and date.

**Stack.** Node, Express 5, and Node's built-in `node:sqlite`. Express is the
only dependency, so `npm install` never has to compile anything.

## Limitations

- **No authentication.** The admin endpoints are open. See below.
- **Code and label disagreements are not detected.** Some sample records have a
  label that doesn't match their code (e.g. "Cardiac Catheterization" coded as
  a bypass graft). Both are returned; neither is checked against a terminology.
- **Only the first code of a record is indexed**, so a `code` filter matches
  that one.
- **Duplicates are "first arrival wins"**, and arrival order in a file may be
  arbitrary. The second is held, not discarded, so a person decides.
- **Held records that name no resolvable patient** (e.g. `Patient/nwyle`)
  appear only in the admin queue, not on any patient's views.
- **Date filters compare calendar dates as written** (the first ten characters
  of the stored date); time zones are not converted.
- **Reads are not audited**, only writes.
- **Only a few base-FHIR required fields are enforced** (those in the table
  above), not every one.
- **Other FHIR types are shown generically.** The summary lists them under
  `otherRecords` and at `/patients/:id/other` with their common fields (status, date, and a label taken
  from the record's code-like field); there is no type-specific handling.
- **`node:sqlite` is marked experimental in Node 22.** The start and test
  scripts silence that one warning.
- **Single process, synchronous database calls.** Fine at this scale; a large
  load would block requests while it runs.

## Authentication (not built)

The brief says auth is not required, so none is built. In production I would
put the API behind OAuth 2.0 using
[SMART on FHIR](https://hl7.org/fhir/smart-app-launch/) scopes: for example
`patient/Observation.rs` lets an app read and search one patient's
observations. The consumer endpoints would require read scopes limited to the
signed-in patient or the clinician's patients, and the admin endpoints a
separate role, with `submittedBy` taken from the token instead of the request
body.

## Tools used

Built with Claude Code as a pair-programming assistant. The design decisions
are recorded, with the alternatives that were rejected, in
[docs/PLAN.md](docs/PLAN.md).
