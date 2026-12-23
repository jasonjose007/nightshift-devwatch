import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

function check(valid, field) {
  if (!valid) throw new Error(`Invalid checkpoint: ${field}`);
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function timestamp(value) {
  check(typeof value === 'string', 'UTC timestamp');
  const ms = Date.parse(value);
  check(Number.isFinite(ms) &&
    new Date(ms).toISOString() === value.replace(/(T\d\d:\d\d:\d\d)Z$/, '$1.000Z'), 'UTC timestamp');
  return ms;
}

function count(result, counts, role) {
  check(record(result) && typeof result.decision === 'string' && Object.hasOwn(counts, result.decision), role);
  counts[result.decision]++;
  return result.decision;
}

function totals(counts) {
  return Object.entries(counts).map(([label, n]) => `${label}: ${n}`).join(', ');
}

export function summarize(state) {
  check(record(state) && record(state.jobs) && Array.isArray(state.events) && state.events.length, 'jobs and events');
  let first = Infinity, last = -Infinity, polls = 0, failures = 0;
  for (const event of state.events) {
    check(record(event) && typeof event.message === 'string' && event.message.trim(), 'event');
    const time = timestamp(event.at);
    first = Math.min(first, time);
    last = Math.max(last, time);
    if (/^fetched \d+ entries; \d+ new versions; \d+ screened out$/.test(event.message)) polls++;
    if (/^(fetch|scout|reviewer) failed:/.test(event.message)) failures++;
  }

  const scouts = { bug: 0, feature: 0, question: 0, unclear: 0 };
  const reviews = { supported: 0, unsupported: 0, unclear: 0 };
  const rows = [];
  let pending = 0;
  for (const [key, job] of Object.entries(state.jobs)) {
    check(record(job) && record(job.issue), 'job');
    const { id, number, updated_at } = job.issue;
    timestamp(updated_at);
    check(Number.isSafeInteger(number) && number > 0 && Number.isSafeInteger(id) && id > 0 &&
      updated_at.length === 20 && key === `${id}:${updated_at}`, 'issue version');
    const scout = 'scout' in job ? count(job.scout, scouts, 'scout') : 'pending';
    check(!('reviewer' in job) || scout !== 'pending', 'reviewer without scout');
    const review = 'reviewer' in job ? count(job.reviewer, reviews, 'reviewer') : 'pending';
    if (review === 'pending') pending++;
    rows.push(`- [#${number}](https://github.com/datazip-inc/olake-go/issues/${number}) · ${updated_at} · scout: ${scout} · reviewer: ${review}`);
  }

  const actions = [];
  if (failures) actions.push('Inspect failed steps in the progress log before retrying.');
  if (pending) actions.push('Check watch progress for pending jobs.');
  if (reviews.unsupported || reviews.unclear || scouts.unclear) actions.push('Manually check unsupported or unclear results against the linked issues.');
  if (!actions.length) actions.push('No follow-up flagged in this checkpoint.');
  return ['# NightShift DevWatch', '',
    `- Elapsed (event span): ${(last - first) / 1000} s · Fetched polls: ${polls} · Failures: ${failures}`,
    `- Unique completed issue versions: ${rows.length - pending} · Pending jobs: ${pending}`,
    `- Scout: ${totals(scouts)}`, `- Reviewer: ${totals(reviews)}`, '', ...rows,
    '', '## Next actions', '', ...actions.map(action => `- ${action}`)].join('\n');
}

function readCheckpoint() {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || (mode !== 'watch' && mode !== 'smoke')) {
    throw new Error('Usage: node report-summary.mjs <watch|smoke>');
  }
  const root = realpathSync.native(import.meta.dirname);
  const file = mode === 'watch'
    ? join(root, '.nightshift/watch/checkpoint.json')
    : join(root, '.nightshift/smoke/checkpoint.json');
  const dir = dirname(file);
  if (!lstatSync(dirname(dir)).isDirectory() || !lstatSync(dir).isDirectory() ||
      !lstatSync(file).isFile() || realpathSync.native(file) !== file) {
    throw new Error('Unsafe checkpoint path');
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}

if (import.meta.main) {
  try {
    console.log(summarize(readCheckpoint()));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid checkpoint JSON' : error.message);
    process.exitCode = 1;
  }
}
