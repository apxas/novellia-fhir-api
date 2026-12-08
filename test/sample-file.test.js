// The only tests that read the take-home data file. They record how that
// specific file is expected to load, and skip themselves if it is not there.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { realServices, SAMPLE_FILE } = require('./helpers');

const skip = fs.existsSync(SAMPLE_FILE) ? false : 'sample data file not present';

test('sample file: 122 applied, 1 applied with warnings, 6 held, 0 rejected', { skip }, () => {
  const s = realServices();
  const c = s.ingest.loadFile(SAMPLE_FILE).counts;
  assert.deepEqual([c.applied, c.applied_with_warnings, c.held, c.rejected], [122, 1, 6, 0]);
});

test('sample file: each held record has the expected reason', { skip }, () => {
  const s = realServices();
  s.ingest.loadFile(SAMPLE_FILE);
  const held = s.admin.listInbound({ status: 'held', limit: 200, offset: 0 }).data;
  assert.deepEqual(Object.fromEntries(held.map((e) => [e.resourceId, e.reasonCode])), {
    'med-nw-003': 'patient_ref_case_mismatch',
    'obs-nw-006': 'patient_ref_unresolved',
    'obs-kl-bad-001': 'patient_ref_missing',
    'obs-nw-dup-001': 'possible_duplicate',
    'obs-ti-005': 'possible_amendment',
    'note-robby-001': 'unknown_resource_type',
  });
});

test('sample file: loading it twice adds nothing', { skip }, () => {
  const s = realServices();
  s.ingest.loadFile(SAMPLE_FILE);
  const again = s.ingest.loadFile(SAMPLE_FILE);
  assert.equal(again.counts.skipped, 129);
  assert.equal(s.admin.listInbound({ limit: 1, offset: 0 }).pagination.total, 129);
});
