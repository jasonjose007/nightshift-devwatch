import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

function cli(t) {
  const dir = mkdtempSync(join(import.meta.dirname, '.nightshift-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'project');
  mkdirSync(root);
  const script = join(root, 'report-summary.mjs');
  copyFileSync(new URL('./report-summary.mjs', import.meta.url), script);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' });
  return { dir, data: join(root, '.nightshift'), run };
}

function rejected(result, message) {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, message);
}

test('CLI reads only the selected module-relative checkpoint', t => {
  const { data, run } = cli(t);
  for (const mode of ['watch', 'smoke']) {
    const state = fixture();
    if (mode === 'smoke') state.jobs = {};
    mkdirSync(join(data, mode), { recursive: true });
    const file = join(data, mode, 'checkpoint.json');
    const text = JSON.stringify(state);
    writeFileSync(file, text);
    const result = run(mode);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), summarize(state));
    assert.equal(readFileSync(file, 'utf8'), text);
  }
  const file = join(data, 'watch', 'checkpoint.json');
  for (const args of [[], [file], ['../watch'], ['WATCH'], ['watch', file], ['https://invalid.example']]) {
    rejected(run(...args), /Usage/);
  }
  writeFileSync(file, '{');
  rejected(run('watch'), /Invalid checkpoint JSON/);
});

test('CLI requires a regular checkpoint file', t => {
  const { data, run } = cli(t);
  mkdirSync(join(data, 'watch', 'checkpoint.json'), { recursive: true });
  rejected(run('watch'), /Unsafe checkpoint path/);
});

test('CLI rejects a checkpoint directory redirected outside the project', t => {
  const { dir, data, run } = cli(t);
  mkdirSync(data);
  writeFileSync(join(dir, 'checkpoint.json'), JSON.stringify(fixture()));
  try {
    symlinkSync(dir, join(data, 'watch'), 'junction');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('Junction creation unavailable');
    throw error;
  }
  rejected(run('watch'), /Unsafe checkpoint path/);
});

test('CLI rejects a symlinked checkpoint file', t => {
  const { dir, data, run } = cli(t);
  mkdirSync(join(data, 'smoke'), { recursive: true });
  const target = join(dir, 'outside.json');
  writeFileSync(target, JSON.stringify(fixture()));
  try {
    symlinkSync(target, join(data, 'smoke', 'checkpoint.json'), 'file');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('File symlink privilege unavailable');
    throw error;
  }
  rejected(run('smoke'), /Unsafe checkpoint path/);
});
