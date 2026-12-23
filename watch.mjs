import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { screen, worker } from './workers.mjs';

const interval = 900_000;
const iso = ms => new Date(ms).toISOString();
const repo = 'datazip-inc/olake-go';
function atomic(path, text) {
  writeFileSync(path + '.tmp', text, { flush: true, mode: 0o600 });
  renameSync(path + '.tmp', path);
}

async function fetchIssues(timeout) {
  const response = await fetch(`https://api.github.com/repos/${repo}/issues?state=open&sort=updated&direction=desc&per_page=100`, {
    redirect: 'error', signal: AbortSignal.timeout(timeout), headers: { 'User-Agent': 'NightShift-DevWatch' }
  });
  if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
  return response.json();
}

function report(state) {
  const lines = ['# NightShift morning report', '', `Started ${state.started} | Deadline ${iso(state.deadline)}`,
    '', 'Model judgments, not independently confirmed facts. Quotes are from screened issue snapshots.', ''];
  for (const { issue, scout, reviewer } of Object.values(state.jobs)) {
    lines.push(`## [#${issue.number}](https://github.com/${repo}/issues/${issue.number}) · ${issue.updated_at}`, '');
    for (const [name, result] of Object.entries({ scout, reviewer })) {
      lines.push(`${name}: ${result ? `${result.decision} at ${result.at}` : 'pending'}`, '');
      if (result) lines.push(`    ${JSON.stringify(result.quote)}`, '');
    }
  }
  lines.push('## Progress', '', ...state.events.map(e => `- ${e.at} ${e.message}`));
  return lines.join('\n') + '\n';
}

export async function watch({ dir, once = false, minutes = 360, now = Date.now, get = fetchIssues, run = worker, wait = sleep }) {
  const root = join(dir, 'worker');
  mkdirSync(root, { recursive: true });
  const file = join(dir, 'checkpoint.json');
  const start = now();
  let state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  if (!state || state.finished) state = { started: iso(start), deadline: start + minutes * 60000,
    next: start, seen: [...(state?.seen ?? []), ...Object.keys(state?.jobs ?? {}).filter(k => state.jobs[k].reviewer)],
    jobs: Object.fromEntries(Object.entries(state?.jobs ?? {}).filter(([, job]) => !job.reviewer)), events: [], phase: 'fetch' };
  const seen = new Set(state.seen);
  const base = join(dir, state.started.replace(/[:.]/g, '-'));
  function save(message) {
    state.events.push({ at: iso(now()), message });
    atomic(file, JSON.stringify(state));
    atomic(base + '.jsonl', state.events.map(e => JSON.stringify(e)).join('\n') + '\n');
    atomic(base + '-morning.md', report(state));
  }
  save(state.events.length ? 'resumed' : 'started');
  while (now() < state.deadline) {
    if (state.phase === 'wait') {
      await wait(Math.max(0, Math.min(state.deadline, state.next) - now()));
      if (now() >= state.deadline) break;
      state.phase = 'fetch';
    }
    let step = 'fetch';
    try {
      if (state.phase === 'fetch') {
        state.next = now() + interval;
        const rows = await get(Math.max(1, Math.min(30000, state.deadline - now())));
        let blocked = 0, added = 0;
        for (const { id, number, updated_at, title, body, pull_request } of rows) {
          if (pull_request) continue;
          if (!Number.isSafeInteger(id) || !Number.isSafeInteger(number) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(updated_at)) throw new Error('invalid metadata');
          const key = `${id}:${updated_at}`;
          if (seen.has(key) || state.jobs[key]) continue;
          const issue = { id, number, updated_at, title: screen(title), body: body ? screen(body.slice(0, 1500)) : '' };
          if (!issue.title || issue.body == null) { blocked++; continue; }
          state.jobs[key] = { issue };
          added++;
        }
        state.phase = 'work';
        save(`fetched ${rows.length} entries; ${added} new versions; ${blocked} screened out`);
      }
      const batch = Object.values(state.jobs).filter(j => !j.reviewer).slice(0, 10);
      for (const role of ['scout', 'reviewer']) {
        step = role;
        const pending = batch.filter(j => !j[role]);
        if (!pending.length || now() >= state.deadline) continue;
        save(`${role} started: ${pending.map(j => '#' + j.issue.number).join(', ')}`);
        const items = pending.map(({ issue, scout }) => role === 'scout' ? issue :
          { ...issue, scout: { decision: scout.decision, quote: scout.quote } });
        const results = await run(role, items, root, Math.max(1, Math.min(180000, state.deadline - now())));
        pending.forEach((j, i) => { j[role] = { ...results[i], at: iso(now()) }; });
        save(`${role} completed ${pending.length}`);
      }
      state.phase = 'wait';
      save('poll ended');
      if (once) break;
    } catch (error) {
      if (error.code && error.path) throw error;
      const reason = /^(GitHub HTTP \d+|Tirion \w+ exit -?\d+|invalid JSON|incomplete batch|invalid evidence #\d+|invalid metadata)$/.test(error.message) ? error.message : error.name;
      if (!once) state.phase = 'wait';
      save(`${step} failed: ${reason}`);
      if (once) return false;
    }
  }
  state.finished = true;
  save(now() >= state.deadline ? 'deadline reached' : 'single poll finished');
  if (once) return !Object.values(state.jobs).some(job => !job.reviewer && now() >= state.deadline);
  return !state.events.some(e => e.message.includes(' failed:'));
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { once: { type: 'boolean' }, 'duration-minutes': { type: 'string', default: '360' } } });
  const minutes = Number(values['duration-minutes']);
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 525600) throw new Error('Expected 1–525600 minutes');
  const dir = join(import.meta.dirname, '.nightshift', values.once ? 'smoke' : 'watch');
  console.log(`NightShift outputs: ${dir}`);
  if (!await watch({ dir, minutes, once: values.once })) process.exitCode = 1;
}
