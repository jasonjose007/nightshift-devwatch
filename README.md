# NightShift DevWatch

Read-only monitoring for `datazip-inc/olake-go`. Use Node 24.16+ and the installed Omega 1.9.0 dependencies. No GitHub token required. Live runs need an already authenticated, trusted Tirion CLI with a subscription route (no API key), on PATH or set `TIRION_BIN` to its absolute executable path. Use a clean profile without hooks, injected private instructions or external integrations. Check `tirion --help` and `tirion config dump` locally before going live; don't paste credentials here.

Install locked dependencies and run offline tests:

```sh
npm ci
npm test
```

To view an existing checkpoint, choose one mode:

```sh
node report-summary.mjs watch
node report-summary.mjs smoke
```

Only `watch` and `smoke` are accepted, not paths or extra arguments. Each reads its own `.nightshift/watch/checkpoint.json` or `.nightshift/smoke/checkpoint.json` relative to `report-summary.mjs`, regardless of the working directory. Linked checkpoint files and symlinked directories beneath the module are rejected.

The standalone command reads one local file and prints Markdown to stdout without contacting GitHub or Tirion. Elapsed time spans the earliest and latest recorded events, including downtime. Fetched polls count successful fetch events; failures count failed steps even after retries. Each job (issue ID plus update timestamp) counts once, including carried work. A reviewer decision marks completion, not agreement. Prior runs’ `seen` entries are excluded.

Live monitoring (not required to read a report):

```sh
npm run smoke
npm start -- --duration-minutes 360
```

Smoke (`npm start -- --once`) does one real poll in a separate state directory. The default watch is six hours. Run one process per mode. Stop with Ctrl+C; repeat the same command to resume. An interrupted run keeps its original UTC deadline including downtime. Restarting an expired unfinished run closes it; another invocation starts a fresh window. Finished versions stay deduplicated within that mode.

Every 15 minutes the parent makes one anonymous GET for the 100 most recently updated open entries, excluding PRs after retrieval. This is a bounded watch, not a historical crawl. Each poll processes up to ten queued issue versions, oldest queued first. Key: numeric GitHub ID plus `updated_at`. Only number, ID, timestamp, title and first 1,500 body characters enter screening. Omega Memory's write gate blocks detected secrets and screens personal data; automated detection cannot guarantee all public text is safe. No comments, environment dumps, raw CLI diagnostics or auth data are included in prompts or reports.

Omega SDK compiles the prompts. Core's CommandSubagentRunner and LocalSandbox launch Tirion in a dedicated workspace directory via stdin. Each role invocation is ephemeral, Ask mode, Workspace access, fail-on-ask, all tools denied, no subagents, at most two model requests. LocalSandbox is not OS isolation: trust the installed CLI and its existing authentication/settings. Scout classifies; reviewer sees only the same issue fields and validated scout choices and verbatim excerpts. The parent rejects missing rows, unknown decisions and nonmatching quotes. A quote match does not prove the model's interpretation. No GitHub writes or publishing.

`.nightshift/{watch,smoke}/checkpoint.json` is authoritative. Flushed sibling files are renamed into place after each step. Dated `.jsonl` progress logs and `-morning.md` reports are regenerated from that checkpoint. Failed watch steps retry on the next poll; failed smoke steps resume on rerun. A crash before checkpoint commit may repeat an in-flight invocation. Pending work carries forward. A watch with recorded failures exits nonzero; inspect the log. Tests use controlled issue inputs and clocks, plus an actual offline Omega command transport test, not live model calls.

## AI tooling disclosure

Tirion (using the ChatGPT subscription model) wrote the project, tests and the SonarQube security repair. Omega runs the two Tirion workers. ChatGPT Dot assisted with project coordination, tool setup, independent verification, GitHub/SonarQube operations and the evidence/demo presentation. The run log records actual work; the demo presents recorded events with timestamps, not simulated results.
