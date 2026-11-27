# dsh-leader

[English](README.md) | [中文](README.zh.md)

A plugin for DeepSeek Harness. It injects a leader contract into the root session's system prompt: the main agent plans, splits the work, dispatches subagents, and checks what comes back, while implementation work runs in those subagents. Subagents and nested sessions are not injected, so the contract never recurses.

Outside the injection, the plugin provides two observability channels — event accounting and call-level dispatch auditing — and a settings surface: a settings page, a local HTTP API, and a runtime config layer. It has no runtime dependencies and uses only Node built-ins. It is ESM and requires Node.js 22 or newer.

Changes are recorded in [CHANGELOG.md](CHANGELOG.md).

## What gets injected

The injected text is a contract for how the main agent divides work. Its main points:

- **Role.** The main agent is the leader of this session: understand the goal, plan, slice the work, dispatch, audit, integrate, report. Implementation work goes to subagents by default; the leader edits only what cannot be split.
- **When to delegate.** Any of: two or more files; three or more tool calls of research, verification, or debugging; independent branches that can run in parallel; more than 200 lines of code or heavy reading; more than one deliverable.
- **The `[ROUTE]` header.** Every dispatch prompt opens with `[ROUTE] 形态=…｜理由=…｜写入范围=…｜验收=…`. The four field names are fixed Chinese words, because the gate parses them literally; the values are free text. `model=` and `effort=` are optional.
- **Slicing.** Parallel work is split into non-overlapping slices. One owner per output path; public files (README, package.json, entry files, lock files) are handled once; every slice carries its own acceptance criteria.
- **Verification separation.** Whoever wrote the code does not sign it off; a verifier or the leader checks the diff, the numbers, and the rollback path.
- **Never idle.** A returned subagent is integrated and the remaining work is re-examined for further parallel slices; waiting with free capacity is a contract violation, not patience.
- **Anti-bypass.** "Finish the work first, summarize afterwards" is explicitly not allowed.

The contract text is external. `$DSH_HOME/dsh-leader/protocol.md` (user override) wins over the packaged `protocol.default.md`. Both are read hot by mtime+size, so an edit applies on the next turn without a restart. The text ships in English (the default), because an English contract measures about 24% fewer tokens than the Chinese one under a modern tokenizer; `protocol.zh.md` ships alongside for reference, and either file can be dropped in at the override path as a whole.

## Channels (three)

| # | Channel | Does | Does not |
| --- | --- | --- | --- |
| 1 | `systemPrompt.section` injection | Puts the contract into the root session's system prompt; skips subagents and nested sessions | Does not touch tool permissions; does not append messages |
| 2 | Event observation | Listens to `subagent/start` and `subagent/end` (0 tokens), runs a watchdog timer, keeps the counters behind `/leader status` | Does not block; does not wait on subagents; does not decide for the user |
| 3 | `tools/pre-execute` call-level audit / soft deny | Reads the `[ROUTE]` header from `exec.arguments.prompt`; `audit` records, `enforce` returns `deny` for a missing header or a slice conflict | Does not remove the tool; does not rewrite arguments; is not a physical limit |

Channel 3 is a call-level soft deny. The tool stays visible and the arguments pass through unchanged; `deny` rejects this one call only, and the model can try again. The plugin can verify that a declaration exists and does not conflict with another one; it cannot verify that a declaration is true (see Boundaries).

## Behavior

- **Injection.** Contract text is returned for the root session only. Sessions with `origin=subagent`, `delegationDepth>0`, or a `parentSession(Id)` get an empty string.
- **Switch.** Follows the configured `enabled` by default. With a session id and writable session state, `/leader on|off` changes only that session; without one it falls back to a runtime global switch (not written to the cordis config, lost on restart) and reports `sessionScoped:false`.
- **Dispatch gate.** Only the `prompt` argument of `subagent`, `subagent_fork`, and `subagent_omp` is parsed. `routeGate=audit` records a missing header and allows the call; `enforce` returns `deny` with a reason that points back to the dispatch contract; `off` does not parse.
- **Model and effort check.** `routeModelCheck=off` skips it. `audit` records any difference between the `model=` / `effort=` declared in `[ROUTE]` and the actual dispatch arguments (`provider` / `model` / `reasoning_effort`) in the `dispatch` event, then allows the call; `enforce` returns `deny` on a mismatch. An undeclared field is not an error. `model` accepts `provider/model` or a bare model name; `effort` comparison ignores case.
- **Slice registry.** A per-session scope table. An output path has one owner at a time, decided from declarations. Public files (README, package.json, index.js, lock files) are single-owner by default. Under `enforce`, a later conflicting call is rejected as a whole; calls that were already dispatched are not revoked.
- **Lifecycle.** `subagent/end` records runId, child session id, parent session id, stopReason, and duration. Automatic archiving is on by default: a finished subagent is archived after `reuseWindowMinutes`, which keeps reuse possible inside the window and still cleans up the roster. `/leader close <agent>` calls `workspaceRegistry.archiveSession(childId, {stopActivity:true})`, with separate messages for active and unknown sessions. With `archiveOnComplete=true`, archiving is scheduled after `reuseWindowMinutes` (the timer is `unref`ed, so it never holds the process open). Two more archiving points: `session/disposed` archives the tracked direct subagents of the closed session; with `teamArchiveOnRetire=true`, a successful `agent_teams_remove_member` archives that member's session when its id resolves from arguments, results, or the `team/member` map, and otherwise records `degraded` and skips.
- **Watchdog.** A self-maintained, `unref`ed timer. When subagents are active and nothing happens for `watchdog.silentMinutes`, it records an event and increments a counter. It never blocks. No confirmed host API exists for injecting a reminder, so this build only records.
- **Fail-open.** Exceptions are recorded, never thrown. A failing `apply` does not keep the host from loading.

## Self-execution check

The same `pre-execute` hook watches for the main agent doing implementation work itself instead of dispatching.

- **Scope.** Root session only, contract enabled, and only until that session dispatches its first subagent. After a dispatch, the check stands down for that session.
- **Modes.** Two independent keys: `selfExecCheck` (`off` / `audit` / `enforce`, default `enforce`) covers mutating calls; `selfExecReadRun` (`off` / `audit` / `enforce`, default `enforce`) covers the consecutive read/run streak.
- **Mutation accounting.** Write tools, arguments that carry `file_path` / `path` or `write`, shell commands that write (redirection, `tee`, `sed -i`, `dd of=`, git write subcommands, PowerShell write cmdlets), and `run_code` / `code` / `python` payloads that call fs write APIs (`fs.writeFile`, `writeFileSync`, `appendFile`, `rename`, `copyFile`, `unlink`, `mkdir`, `createWriteStream`, Python `open(..., 'w')`, `write_text`, `shutil.copy`, `os.remove`). Distinct paths accumulate per session, so editing the same file again counts once. A mutating call whose path cannot be resolved counts as one unknown path.
- **Sequence accounting.** Consecutive local read/run calls — reading files or running commands — form a streak; any other tool call resets it.
- **Thresholds.** The second distinct path, or the third consecutive read/run call.
- **Outcome.** `audit` writes a `self-execution` event to `audit.jsonl` and lets the call through. `enforce` denies that call: it is not counted as executed, the tool stays visible, and a retry is denied again. Dispatching a subagent is never blocked by this check, so it cannot deadlock the session.
- **Switch.** Not rendered on the settings page (it is not a per-use choice). Write `$DSH_HOME/dsh-leader/config.json` with `{"selfExecCheck":"off"}` or `{"selfExecReadRun":"enforce"}`, or remove the key to return to the default.

## Settings page and HTTP API

The settings page registers under the host's `settings.section`, titled "Leader Contract / Leader 合同". It is deliberately short — three blocks: a one-line status summary, the master switch, and the subagent default model plus reasoning level (default: not set). The contract text is not shown in the UI; it lives only in the file layer. Everything else (route gate, model check, self-execution modes, parallel-first, reuse window, slice group, watchdog, capacity) is not rendered: those are not per-use choices, so they live only in `$DSH_HOME/dsh-leader/config.json` and the HTTP API. The page text follows the DSH GUI locale: Chinese when the interface is Chinese, English otherwise.

Host routes, loopback only, method allowlist, request body up to 64 KB, JSON errors throughout:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/dsh-leader/api/state` | Effective state and counters, including `globalOverride` |
| PATCH | `/dsh-leader/api/config` | Partial config write; returns `{ok, config, errors}` and allows partial success |
| GET | `/dsh-leader/api/models` | Model list for the takeover dropdown (`{models, source, defaultModel, degraded}`; graceful `unavailable`) |
| GET | `/dsh-leader/api/protocol` | Contract text in effect and its source (`override` or `default`) |
| PUT | `/dsh-leader/api/protocol` | Write the override file (a `.bak` is written first) |
| DELETE | `/dsh-leader/api/protocol` | Delete the override file, back to the packaged text |
| GET | `/dsh-leader/api/session?sessionId=…` | Per-session switch state |
| POST | `/dsh-leader/api/session` | Write the per-session switch |

## Install

`dsh-leader` is a DeepSeek Harness plugin package. It declares a bundle patch (`cordis.patch.yml`) and a web client, has no runtime dependencies, and needs no build step. Node.js 22 or newer.

From the plugin marketplace: install the `dsh-leader` listing. DSH adds the dependency and the bundle entry, and the bundled patch starts the plugin with `enabled: true` and `order: 8000`.

From a local checkout, edit your DSH profile's `package.json` in two places:

1. `dependencies`: add `"dsh-leader": "link:<path-to-this-checkout>"`
2. `dsh.profile.bundles`: add `"dsh-leader"`

Install the profile's dependencies with the package manager the profile uses, then reload DSH.

Either way, `/leader status` in a root session and the "Leader 合同" settings page should both respond.

## Configuration (cordis.patch.yml)

| Config | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Master switch for the contract (per-session override above) |
| `order` | `8000` | Section order |
| `routeGate` | `audit` | `off` / `audit` / `enforce`: checks that the prompt header exists and that slices do not conflict |
| `routeModelCheck` | `audit` | `off` / `audit` / `enforce`: compares the `model=` / `effort=` declared in `[ROUTE]` with the actual dispatch arguments |
| `selfExecCheck` | `enforce` | `off` / `audit` / `enforce`: the main agent's own mutating calls before it dispatches (second distinct path is denied under enforce) |
| `selfExecReadRun` | `enforce` | `off` / `audit` / `enforce`: the main agent's consecutive local read/run calls (threshold 3); audit by default because the leader must be able to verify |
| `dispatchModel` | `null` | Subagent default model; when set, the contract requires every `[ROUTE]` to declare it |
| `dispatchEffort` | `null` | Subagent default reasoning level (`low`/`medium`/`high`/`xhigh`/`none`) |
| `dispatchModelRequired` | `off` | `off` / `audit` / `enforce`: what happens when a dispatch omits the declared default model/effort |
| `parallelFirst` | `false` | Normalized and exposed; the contract text is not interpolated from it, so nothing is wired to it yet |
| `sliceGroupSize` | `5` | Slices per group (capacity math) |
| `maxActiveSubagents` | `8` | Mirror of the host's hard limit, used for capacity display |
| `routeHeaderRequired` | `true` | The contract requires a `[ROUTE]` header on every dispatch; the gate always parses it, and this key does not change the decision |
| `archiveOnComplete` | `true` | Archive a finished subagent after the reuse window (reversible) |
| `reuseWindowMinutes` | `15` | Only applies when `archiveOnComplete=true` |
| `teamArchiveOnRetire` | `false` | Archive a retired team member (listens to `agent_teams_remove_member`; skips when no id resolves) |
| `watchdog.enabled` | `true` | Event listening (0 tokens) |
| `watchdog.silentMinutes` | `10` | Silence threshold |
| `auditLogMaxMB` | `5` | `audit.jsonl` rotation limit (current plus two archives) |

Illegal values fall back to defaults in `normalizeConfig`; unknown keys are kept and do not raise errors.

**Runtime config layer.** `$DSH_HOME/dsh-leader/config.json` takes precedence over the cordis config, which takes precedence over the factory defaults. It is read hot by mtime+size and written atomically (tmp + rename). The settings page writes this layer; delete the file to fall back to the cordis config.

Note on precedence: `/leader on|off` without a session id writes a **runtime global override**, which also outranks `config.json`. Changing `enabled` from the settings page afterwards clears that override and takes effect immediately (`globalOverride` in `GET /state` shows the diagnosis).

## Commands

    /leader [status|show|on|off|close <agent>|reset]

- `status`: a readable summary, then one machine-readable JSON line:

        {"enabled":true,"source":"default","lines":78,"order":8000,"isRoot":true,"sessionScoped":true,"activeCount":0}

  `source` is `override` (session override or runtime global override) or `default` (the configured value).
- `show`: print the contract text currently in effect.
- `on` / `off`: per-session first; falls back to the runtime global switch.
- `close <agent>`: accepts a subagent session id or a `runId` and calls `workspaceRegistry.archiveSession`. Archiving is UI management; it frees no disk and can be undone with `unarchive`.
- `reset`: clear this session's overrides and slice registry; with no session id, fall back to the configured defaults.

The command registers optionally through `ctx.inject(['commands'])`; when the service is missing it is not registered and no error is raised. Return values follow the host `CommandResult` (`{kind:'success'|'error', text}`); `{kind:'text'}` is not the dsh-commands contract and raises `TypeError` at the host boundary.

## Text sources

1. `$DSH_HOME/dsh-leader/protocol.md` — user override, the file to edit
2. packaged `protocol.default.md` — factory fallback

Both are cached by mtime+size. Edits apply on the next turn; no restart.

## Audit and state files

- `$DSH_HOME/dsh-leader/audit.jsonl`: append-only JSONL, rotated by `auditLogMaxMB` (current plus two archives). Events: `dispatch`, `route-gate`, `slice-conflict`, `subagent-start`, `subagent-end`, `session-disposed`, `team-retire`, `archive`, `watchdog`, `degraded`, `self-execution`.
- `$DSH_HOME/dsh-leader/session-state.json`: per-session switches (atomic writes).

## Boundaries

- It does not remove tools, rewrite arguments, or pretend to be a physical limit. `deny` is not a sandbox.
- Conflicts are judged from declarations only: it does not read the disk and does not verify that a declaration is true.
- Team-retire archiving is best effort: it archives only when a session id resolves from arguments, results, or the `team/member` map; otherwise it records `degraded` instead of guessing.
- No model menu row (`conversation.input.model.options`): per-session switching is `/leader on|off` or the settings page; subagent models are shown read-only, with no second source of truth.

## What it does not do

- **No worktree isolation.** It does not create branches or worktrees for subagents and does not review or merge their output; use the host or another plugin for isolation.
- **No team runtime.** No roster, task DAG, mailboxes, or scheduler of its own; team structure belongs to the host's AgentTeams (or a dedicated team runtime plugin).
- **No context compaction or disk cleanup.** Archiving affects the UI and wake-up gating only and frees no disk. Compaction belongs to the context plugin, and this plugin keeps no second copy.

## Development

    npm test

The tests run on Node's built-in test runner (`node --test test/*.test.mjs`). There is nothing to build.
