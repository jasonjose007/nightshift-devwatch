import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CommandSubagentRunner, LocalSandbox } from '@future-agi/omega-core';
import { watch } from './watch.mjs';
import { prompt, validate } from './workers.mjs';

function setup(t) {
  const dir = mkdtempSync(join(import.meta.dirname, '.nightshift-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const issue = { id: 123, number: 5, updated_at: '2026-01-01T00:00:00Z', title: 'Crash on startup', body: null };
  const calls = [];
  const run = async (role, items) => {
    calls.push(role);
    return validate(role, items, JSON.stringify([{ number: 5, decision: role === 'scout' ? 'bug' : 'supported', quote: 'Crash' }]));
  };
  const read = () => JSON.parse(readFileSync(join(dir, 'checkpoint.json')));
  return { issue, calls, read, options: { dir, once: true, get: async () => [issue, issue, { pull_request: {} }], run } };
}

test('dedup across polls and runs; new updated_at triggers both roles', async t => {
  const { options, calls, issue } = setup(t);
  assert.ok(await watch(options));
  assert.ok(await watch(options));
  issue.updated_at = '2026-01-01T00:01:00Z';
  assert.ok(await watch(options));
  assert.deepEqual(calls, ['scout', 'reviewer', 'scout', 'reviewer']);
});

test('failed reviewer resumes without fetching or repeating scout', async t => {
  const { options, calls, read } = setup(t);
  assert.equal(await watch({ ...options, run: (role, items) => {
    if (role === 'reviewer') throw new Error('interrupted');
    return options.run(role, items);
  } }), false);
  assert.match(read().events.at(-1).message, /reviewer failed/);
  assert.ok(await watch({ ...options, get: assert.fail }));
  assert.deepEqual(calls, ['scout', 'reviewer']);
});

test('restart honors saved next poll and original deadline', async t => {
  const { options, read, calls } = setup(t);
  let time = Date.now();
  const start = time;
  const config = { ...options, once: false, minutes: 30, now: () => time };
  await assert.rejects(watch({ ...config, wait: () => { throw new Error('stop'); } }), /stop/);
  time += 60000;
  await watch({ ...config, minutes: 360, wait: ms => { time += ms; } });
  assert.equal(time, start + 1800000);
  assert.equal(read().events.filter(e => e.message.startsWith('fetched')).length, 2);
  assert.deepEqual(calls, ['scout', 'reviewer']);
});

test('real Omega runner transports compiled prompt via stdin offline', async t => {
  const { options, issue } = setup(t);
  const sandbox = new LocalSandbox(options.dir);
  t.after(() => sandbox.dispose());
  const task = prompt('scout', [issue]);
  const result = await new CommandSubagentRunner().run({ sandbox, task,
    profile: { id: 'transport', name: 'transport', runtime: 'custom', command: process.execPath, args: ['-e', 'process.stdin.pipe(process.stdout)'] } });
  assert.equal(result.status, 'succeeded', result.stderr);
  assert.equal(result.stdout, task);
  assert.ok(task.includes(issue.title));
  assert.throws(() => validate('scout', [{ ...issue, body: '' }], '[{"number":5,"decision":"bug","quote":"invented"}]'), /invalid evidence/);
});
