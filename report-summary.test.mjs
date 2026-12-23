import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { summarize } from './report-summary.mjs';

// Synthetic only: no monitor data or live issues.
function fixture() {
  const jobs = {};
  function add(id, minute, scout, reviewer) {
    const updated_at = `2099-01-01T00:0${minute}:00Z`;
    const job = { issue: { id, number: id + 100, updated_at, title: 'synthetic private text' } };
    if (scout) job.scout = { decision: scout };
    if (reviewer) job.reviewer = { decision: reviewer };
    jobs[`${id}:${updated_at}`] = job;
  }
  add(1, 0, 'bug', 'supported');
  add(1, 1, 'feature', 'unsupported');
  add(2, 2, 'unclear', 'unclear');
  add(3, 3, 'question');
  add(4, 4);
  return { jobs, seen: ['9:2098-01-01T00:00:00Z'], events: [
    { at: '2099-01-01T00:05:00.000Z', message: 'started' },
    { at: '2099-01-01T00:05:01.000Z', message: 'fetched 19 entries; 5 new versions; 1 screened out' },
    { at: '2099-01-01T00:05:02.000Z', message: 'reviewer failed: Error' },
    { at: '2099-01-01T00:20:00.000Z', message: 'fetch failed: Error' },
    { at: '2099-01-01T00:35:00.000Z', message: 'fetched 0 entries; 0 new versions; 0 screened out' },
    { at: '2099-01-01T00:35:01.250Z', message: 'reviewer completed 3' },
  ] };
}

test('counts versions rather than issue numbers, entries or historical jobs', () => {
  const report = summarize(fixture());
  assert.match(report, /1801.25 s · Fetched polls: 2 · Failures: 2/);
  assert.match(report, /Unique completed issue versions: 3 · Pending jobs: 2/);
  assert.match(report, /Scout: bug: 1, feature: 1, question: 1, unclear: 1/);
  assert.match(report, /Reviewer: supported: 1, unsupported: 1, unclear: 1/);
  assert.ok(report.includes('[#101](https://github.com/datazip-inc/olake-go/issues/101)'));
  assert.doesNotMatch(report, /synthetic private text/);
  assert.match(report, /Inspect failed steps/);
  assert.match(report, /pending jobs/);
  assert.match(report, /Manually check/);
});

test('a single start event has no elapsed time or polls', () => {
  const report = summarize({ jobs: {}, events: fixture().events.slice(0, 1) });
  assert.match(report, /: 0 s · Fetched polls: 0 · Failures: 0/);
  assert.match(report, /No follow-up flagged/);
});

test('rejects malformed structures, dates, issue identities and decisions', () => {
  const { jobs, events } = fixture();
  for (const state of [null, {}, { jobs: [], events }, { jobs, events: [] },
    { jobs, events: [null] }, { jobs, events: [{ at: '2099-02-30T00:00:00Z', message: 'started' }] },
    { jobs: { wrong: Object.values(jobs)[0] }, events }]) {
    assert.throws(() => summarize(state), /Invalid checkpoint/);
  }
  for (const mutate of [job => job.issue.number = '1', job => job.scout = null,
    job => delete job.scout, job => job.reviewer.decision = 'unknown']) {
    const state = fixture();
    mutate(Object.values(state.jobs)[0]);
    assert.throws(() => summarize(state), /Invalid checkpoint/);
  }
});

test('CLI reads only the supplied synthetic checkpoint and rejects invalid input', t => {
  const dir = mkdtempSync(join(import.meta.dirname, '.nightshift-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'synthetic.json');
  const run = (...args) => spawnSync(process.execPath, ['report-summary.mjs', ...args],
    { cwd: import.meta.dirname, encoding: 'utf8' });
  const text = JSON.stringify(fixture());
  writeFileSync(file, text);
  const result = run(file);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), summarize(fixture()));
  assert.equal(readFileSync(file, 'utf8'), text);
  writeFileSync(file, '{');
  for (const args of [[], [file], [file, file], ['https://invalid.example']]) {
    const failure = run(...args);
    assert.equal(failure.status, 1);
    assert.equal(failure.stdout, '');
    assert.match(failure.stderr, /Usage|Invalid checkpoint JSON/);
  }
});
