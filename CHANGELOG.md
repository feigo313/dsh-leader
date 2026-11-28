# Changelog

[English](CHANGELOG.md) | [中文](CHANGELOG.zh.md)

Public change log for dsh-leader. Version numbers follow <code>package.json</code>.

## 0.3.x (2026-11-28)

### Changed

- Role-setting language retired. Verification against the host source (`docs/VERIFY-GROUP-REALITY.md`) confirms the host exposes only peer subagents: there is no verifier kind, no physical group, and the watchdog is a plugin `setInterval` silence timer, not an agent. The contracts, README and design docs now describe acceptance as one ordinary worker subagent constrained by a read-only prompt that returns pass/fail plus evidence; the plugin does not enforce that role. Slicing, `[ROUTE]` headers, dispatch form routing, self-execution gates, dispatch model/effort reconciliation and availability-first remain unchanged. `planWaves()` is documented as a read-only capacity display — it creates no groups, verifiers or waves.
- Concurrency-limit helper copy (settings card, `ctx.locale` single language, verbatim): "No limit: the plugin won't block or reuse existing subagents — every dispatch spawns a fresh agent, so busy stretches pile up and lag. Set a cap so idle agents get reused." `concurrencyLimit=null` remains the default and stays selected. The same wording is used in README and the UI spec.

### Fixed

- Historical 0.2.0 wording that described capacity as "computed in waves" and listed "group size" as a settings-card control now reads as a read-only capacity display with no physical groups.

## 0.3.0 (2026-11-28)

### Added

- Dispatch cap gate. Live direct subagents are counted per parent session — the same counter as `/leader status`. At `maxActiveSubagents` (default `8`, mirroring the host's own cap) a new `subagent` / `subagent_fork` / `subagent_omp` start is refused before the host errors out, with a reuse / close hint. `dispatchCapMode` (default `enforce`) decides: `enforce` denies that one start, `audit` records a `dispatch-cap` event and allows it. `send_message` reuse is never gated, and the gate does not depend on `routeGate`.
- Subagent default model and reasoning effort. `dispatchModel` and `dispatchEffort` (both default `null` = follow the main model) set a default for every dispatch; when either is set, one line is appended to the contract naming the default and requiring each `[ROUTE]` to declare it. `dispatchModelRequired` (`off` / `audit` / `enforce`, default `off`) only decides whether a missing or contradicted declaration is ignored, recorded or denied — arguments are never rewritten and no tool is removed.
- Subagent model card on the settings page. Model options come from the official "Allow the agent to choose models for subagents" setting through `GET /dsh-leader/api/models`; when that allow-list is empty, switched off, or unavailable, the model row is hidden and a line points at the official setting instead of rendering a dead control. The effort select offers `low` / `medium` / `high` / `xhigh` / `none` plus "Follow main model". Each choice writes exactly one key (`dispatchModel` or `dispatchEffort`) through `PATCH /config`, and a configured value that is no longer in the allow-list is still shown so the select cannot silently fall back.
- Gate and dispatch stats on `/state`. `stats` now carries `dispatchCount` (dispatch calls that entered the `[ROUTE]` decision chain, including `route-gate` / `model-check` denials), `deniesByGate` (always the same five keys: `route-gate`, `slice-conflict`, `self-execution`, `dispatch-cap`, `model-check`), `subagentEnds` and `avgSubagentMs` (`null` until a subagent actually ends), next to `activeCount`. Everything is process memory: nothing is replayed from `audit.jsonl`, and a restart starts from zero.
- Window headroom in deny reasons. A `selfExecReadRun` rejection now states how many run actions the current window has allowed (`X/Y`) and, when the earliest allowed call is known, roughly how many minutes remain before a slot frees; the decision itself does not change. A `dispatch-cap` rejection reports the session's `active/limit` and where the limit came from.
- Self-execution classifier snapshot test. `test/self-exec.snapshot.test.mjs` classifies 48 samples against a golden file that locks only `classification`, `pathsCount` and `reasonKind`; path text is deliberately not in the snapshot, and drift fails with a diff table. Per-category minimums keep a deleted sample from silently shrinking the snapshot.
- `docs/DESIGN-ADAPTER.md`: inventory of every DSH host surface dsh-leader couples to (prompt section, dispatch tool names, classification tables, both tool hooks, subagent lifecycle, team events and tools, archive service, HTTP API) with the symptom to check when an upgrade changes one.
- `docs/PRECONDITION-SCOPE-RECONCILIATION.md`: why plan A (reconciling declared write scopes against a host write manifest / diff) is not implemented — DSH `0.2.2-rc.5` exposes no such API — and the conditions that would revive it.
- `docs/STATS.md`: field-by-field semantics of `/state.stats`, the five deny keys, and the process-local boundaries.

### Changed

- Self-execution gate v2.2. Classification handles direct dispatch and read calls first; otherwise `mutation` outranks a v2.2 literal-payload dispatch, which outranks `run`. A `run_code` / `code` / `python` / `node` payload that actually calls a dispatch tool (`tools.subagent(...)`, the `tools.agent_teams_*` dispatch family, `tools.team_task_create`, `tools.ralph`) is classified as `dispatch`: not counted, never blocked, outside the run window. A payload that also writes still counts as `mutation`, and a name that only appears in a string or a comment does not qualify. This removes the deadlock where a full run window blocked the only way to dispatch; the classification itself grants no exemption.
- After a `selfExecRun` or `selfExecMutation` rejection the contract now asks for an immediate real dispatch instead of retrying the same call, waiting for the window to expire, or resetting the gate. When the dispatch goes through `run_code`, the code must execute a literal dispatch-tool call rather than mention one.
- Settings page: the read-only status card gained a corner **Refresh** button (one more read-only `GET /state`, silent on failure, no polling). The second card on the settings page holds the two writable subagent defaults; the plugin detail page stays status-only.
- Archiving: automatic timers now call `archiveSession` with `stopActivity:false`, so the plugin never asks the host to stop activity behind the user's back; manual `/leader close` keeps `stopActivity:true`. Concurrent archives for one child id share a single host call.
- The `activeCount` reported by `/leader status`, the dispatch cap gate and `GET /state` is now tracked per parent session, so each session sees its own live direct subagents (a process-wide total remains only for the audit trail).
- The `runs.json` ledger writes every tracked run that has a session id; the fixed 50-row truncation is gone, so the startup idle sweep sees the full set of tracked subagents.
- Dispatch cap limit source. The gate prefers the host's `subagent.maxActiveSubagents` setting (read through `ctx.get('settings').describe()`) and only falls back to the plugin's `maxActiveSubagents` (default `8`) when the service is missing, unreadable, or not a positive integer. `GET /dsh-leader/api/state` exposes the effective value as `effectiveMaxActiveSubagents` and its origin as `capSource` (`host-settings` / `config`), and the denial reason names the origin too. The host value is probed at startup and on first gate use, then cached for the process, so changing the host setting needs a plugin reload.

### Fixed

- An in-flight automatic archive can no longer stop or erase the tracking of a newer run that reuses the same child id. The archive captures a per-child generation snapshot, prunes only rows of that generation, and reports `superseded` while leaving the new run's records and timer in place.
- Audit append failures are counted instead of being swallowed; `GET /dsh-leader/api/state` exposes the counter as `auditCounts.auditWriteFailures`.
- Runtime initialization fails open instead of disappearing. A malformed `runs.json` could throw into the temporal dead zone while the runtime was still setting up, and touching a `ctx` service before it was ready (`ctx.agent`) threw inside initialization; either way the plugin degraded to a no-op with no record of why. Initialization is now guarded end to end, the plugin loads on the fallback runtime, and the error plus stack is written to `$DSH_HOME/dsh-leader/init-error.log`; failing to write that log still does not block loading.

## 0.2.12 (2026-11-27)

### Changed

- Self-execution gate v2.1. Classifications are exclusive (`mutation > run > read`): one call counts on one line only. Read-only tools (`read`, `grep`, `glob`, `ops_read_*`, `list_*`) are free — they never count, never reset, never reject.
- Run actions (`shell` / `pwsh` / `ops_bash` / `terminal_send` / non-mutating `run_code`) count in a 10-minute sliding window, and the `selfExecRunThreshold`-th call (default 3) is rejected. There is no command whitelist: `npm test` and `git status` count the same.
- Exemption now comes only from a real dispatch: the host's `subagent/start` with this session's `parentSessionId` exempts while that subagent is live and for 10 minutes after the last `subagent/end`. Allowing a `[ROUTE]` dispatch no longer grants exemption, so an empty dispatch is not a bypass.
- Multi-file patches and `edits[]` collect every path (`apply_patch` touching three files counts three); patch headers (`+++`, `*** Update File:`, `diff --git`) are parsed and Windows paths fold case.
- Denied calls are not counted and the window self-heals when it expires; both deny reasons now point at `/leader reset`.

### Added

- `selfExecRunThreshold` (default 3) and `selfExecRunWindowMinutes` (default 10) in the config, the runtime-config allow-list and `GET /dsh-leader/api/state`.

## 0.2.11 (2026-11-27)

### Changed

- The whole status area now sits in one card: a 1px theme border, 10px radius, 16px padding and the theme card background hold the heading, the description and the summary badge at the top, with 16px left between the card and the surrounding page blocks.
- A 1px hairline (12px above and below) separates the heading block from the four status groups, and each group separates its rows with a 1px hairline — the last row never draws one, and rows stay 28-30px tall.
- The card keeps a fixed vertical rhythm and never stretches: the summary badge rides the title line (8px gap, vertically centred), the description follows 4px below, then the rule and the groups; every block is pinned to `flex: 0 0 auto` so a host `align-items: stretch` cannot open a gap between them.
- Status groups form a four-column grid (four equal tracks, 16px gaps) that narrows to two columns below 760px and one below 420px. The version number folds into the Runtime group, so exactly four groups line up instead of five leaving one alone on a second row. Group columns have no vertical rules.
- Every stat row keeps its label and value on one line: label on the left, value right-aligned, long values ellipsized instead of wrapping to a second line, with the full text kept in the `title` attribute.

## 0.2.10 (2026-11-27)

### Changed

- The plugin detail section no longer opens with an empty band: the hairline, top margin and top padding above the "Leader Contract" card are gone, so the card sits directly under the plugin's version row. The standalone divider between the page header and the status card is gone as well.
- Status groups lay out horizontally: the status list is now a `grid` with `repeat(auto-fit, minmax(220px, 1fr))` columns that spans the full container and folds back to a single column in a narrow slot, instead of a left-hand column with empty space on the right.

## 0.2.9 (2026-11-27)

### Changed

- The settings status page no longer renders the **Archiving** group: `archiveOnComplete` and `reuseWindowMinutes` are not shown anywhere. `GET /dsh-leader/api/state` still reports both fields and automatic archiving is unchanged.

## 0.2.8 (2026-11-27)

### Changed

- The settings page is now a **read-only status card**: it reports contract injection, self-execution gates, dispatch gates, archiving and runtime counters, with no buttons, selects or inputs. The master switch, the subagent default model/effort controls and the contract preview were removed — subagent model choice belongs to the official "allow agents to pick a subagent model" setting, and the plugin no longer duplicates that entry point.

### Fixed

- `GET /dsh-leader/api/state` now exposes `archiveOnComplete`.

## 0.2.7 (2026-11-27)

### Fixed

- Subagent default controls are usable: the reasoning-level select always offers `low` / `medium` / `high` / `xhigh` / `none` plus the empty "no override" option, and the model control falls back to a text input (`provider/model`, empty = no override) whenever `GET /models` is unavailable, instead of rendering a dropdown with a single option.

## 0.2.6 (2026-11-27)

### Added

- Contract clause **Never idle**: a returned subagent is integrated immediately and the remaining work is re-examined for further parallel slices; waiting while capacity is free is called out as a contract violation, not patience.

### Fixed

- Settings page card is full-bleed: the embedded card no longer sits at 760px with a large empty area to the right; rows span the container, the control column has a 240px minimum, and block spacing is a uniform 17px.

## 0.2.5 (2026-11-27)

### Fixed

- Windows native write commands are now counted as mutations: PowerShell aliases `del` / `erase` / `copy` / `move` / `ren` / `md` / `rd`, their `-Path` / `-Destination` / `-NewName` forms, and `cmd /c` built-ins (including `type >` / `echo >`) no longer slip past the gate; read-only commands (`Get-Content`, `dir`, `type`) stay exempt.
- String-concatenated member names are folded before matching: `fs['write' + 'File']` and `fs['wr'+'ite'+'FileSync']` are recognised; concatenation with variables still counts as one unknown path instead of guessing.
- Archiving is idempotent: a child is archived at most once; automatic archiving, `/leader close --idle`, the startup sweep and a manual `close` share one archive set, the pending timer is cleared, and the run row is removed after success.

## 0.2.4 (2026-11-27)

### Added

- Team availability probe: when the official agent-teams toggle is confirmed off for the session, the injected contract appends one English line telling the leader to use parallel subagents instead, and a `team-unavailable` audit event is recorded once per session/tool. When the toggle is on, the injected text stays byte-identical.
- Idle archiving: finished subagents are archived after `reuseWindowMinutes` (default 15); a startup sweep archives leftovers recorded by a previous process, and `/leader close --idle` (or bare `close`) archives every tracked subagent whose last activity is past the window, so no names need to be remembered.

### Changed

- `selfExecReadRun` now defaults to `enforce`: the third consecutive local read/run call by the leader is denied unless it has dispatched a subagent. `selfExecCheck` (mutations) stays `enforce`.
- `archiveOnComplete` now defaults to `true`.
- Subagent default model/effort is "declare + verify": the plugin still cannot rewrite dispatch arguments, so it requires the declared values in `[ROUTE]` and rejects a dispatch whose actual `provider` / `model` / `reasoning_effort` disagree.
- `run_code` write detection now covers bracket access, `fs.promises.*`, and shell wrappers (`bash -c`, `pwsh -Command`, `node -e`, `python -c`, `sudo`, `git -C`), and no longer fires on commented-out code, string literals, or `write: '' / 0`.

### Fixed

- Settings page: removed the contract block entirely (contract lives in the file layer only); fixed the status summary showing "off" while the switch was on; fixed a 260px flex-basis bug that left a large blank area in the embedded plugin page.

## 0.2.3 (2026-11-27)

### Added

- **Subagent default model / reasoning effort takeover**: <code>dispatchModel</code> / <code>dispatchEffort</code> / <code>dispatchModelRequired</code>; once takeover is on, one line is appended to the end of the contract requiring every <code>[ROUTE]</code> to declare <code>model=</code> / <code>effort=</code> — a missing or wrong value is recorded in audit, and soft-rejected under enforce (independently of <code>routeGate</code>). New <code>GET /dsh-leader/api/models</code> (when unreadable it degrades to <code>unavailable</code> and logs degraded only once).
- **<code>run_code</code> write detection**: an fs write API hit inside a <code>run_code</code> / <code>code</code> / <code>python</code> payload now counts as a mutation-class call, closing the "write files from code" bypass.

### Changed

- **Default change**: <code>selfExecCheck</code> default goes from <code>audit</code> to <code>enforce</code> (counts mutation-class calls only; the 2nd distinct path is rejected outright); new <code>selfExecReadRun</code> defaults to <code>audit</code> and takes over consecutive read/run detection.
- **Settings page slimmed down**: only four blocks remain — status summary, master switch, subagent default model / reasoning effort, and contract text; route gate, model check, self-execution level, parallel-first, reuse window, slice group, watchdog and capacity are all dropped from the UI and kept in config and the API only.
- **Contract defaults to English**: <code>protocol.default.md</code> is now English (same meaning, fewer tokens); the Chinese version is kept separately as <code>protocol.zh.md</code>.
- An empty contract preview no longer renders a 200px empty text box: no data / empty text / text present are now handled as three separate states.

## 0.2.2 (2026-11-27)

### Fixed

- README (English / Chinese): how to turn off self-execution detection now reads "settings page dropdown + config.json"; the <code>lines</code> in the <code>/leader status</code> example goes from the stale 29 to the actual 73; one sentence was added so the settings page copy adapts between Chinese and English with the host language.

## 0.2.1 (2026-11-27)

### Added

- **Main-agent self-execution detection (<code>selfExecCheck</code>)**: the same <code>tools/pre-execute</code> hook now also detects root-session self-execution, <code>off</code> / <code>audit</code> (default) / <code>enforce</code>. It applies only to the root session, with the contract on, and before this session has dispatched any subagent: mutation-class calls accumulate distinct paths up to 2, and 3 consecutive "read a local file / run a command" calls trip the line; <code>audit</code> only records a <code>self-execution</code> event (with <code>session</code> and the tool sequence), while <code>enforce</code> only rejects the call that trips the line (never rewrites arguments, never removes tools, and dispatching work is never blocked). Config goes through <code>DEFAULT_CONFIG</code> / <code>normalizeConfig</code> / the runtime config allowlist, and <code>GET /dsh-leader/api/state</code> exposes <code>selfExecCheck</code>.
- **Audit events grow from 10 to 11 kinds**: new <code>self-execution</code> (<code>kind</code> is <code>mutation</code> / <code>read-run</code>); the other 10 are unchanged: <code>dispatch</code> / <code>route-gate</code> / <code>slice-conflict</code> / <code>subagent-start</code> / <code>subagent-end</code> / <code>session-disposed</code> / <code>team-retire</code> / <code>archive</code> / <code>watchdog</code> / <code>degraded</code>.

- **Settings page improvements**: <code>settings.section</code> moves up to position 2 and gets an icon; the same card is also registered on the plugin detail page (<code>plugins.detail.section</code>); a new <code>selfExecCheck</code> dropdown (greyed out with a restart-to-take-effect hint when the host has not loaded the field); the UI copy adapts between Chinese and English with the DSH language setting (<code>ctx.locale</code>).
- **Bilingual README**: <code>README.md</code> is the English main version, <code>README.zh.md</code> the Chinese one, with switch links at the top of both; neither carries a version number.

### Changed

- <code>protocol.default.md</code> gains a "main-agent self-execution detection" section; the former section 11 is renumbered to section 12.

## 0.2.0


> Public GA release, no beta label; <code>package.json</code> is already set to <code>0.2.0</code>.
> Added is organized by the capability surface at release time (including the root-session injection that has existed since 0.1.0); fixes made inside the beta line are filed under Fixed.

### Added

- **Root-session contract injection**: an editable Leader contract is injected into the root session's system prompt; sessions with <code>origin=subagent</code>, <code>delegationDepth&gt;0</code>, or a <code>parentSession(Id)</code> are never injected. The contract text is externalized: <code>$DSH_HOME/dsh-leader/protocol.md</code> first, with the bundled <code>protocol.default.md</code> as fallback, hot-read by mtime+size.
- **[ROUTE] / [SLICE-n] dispatch headers**: <code>tools/pre-execute</code> parses the prompt of <code>subagent</code> / <code>subagent_fork</code> / <code>subagent_omp</code>; <code>routeGate</code> supports <code>off</code> / <code>audit</code> / <code>enforce</code>, and <code>enforce</code> returns a call-level <code>deny</code> for a missing header or a malformed one.
- **Model / reasoning effort reconciliation**: after <code>model=</code> / <code>effort=</code> are parsed out of <code>[ROUTE]</code>, they are compared item by item with the actual dispatch arguments (<code>provider</code> / <code>model</code> / <code>reasoning_effort</code>); <code>routeModelCheck</code> supports <code>off</code> / <code>audit</code> / <code>enforce</code>, default <code>audit</code>. <code>off</code> reconciles nothing; <code>audit</code> only records <code>declared</code> / <code>actual</code> / <code>mismatches</code> in the <code>dispatch</code> event; <code>enforce</code> returns a call-level <code>deny</code> on a mismatch, rejecting only that call, without rewriting arguments or removing tools. Undeclared fields are not counted as errors; <code>model</code> accepts <code>provider/model</code> and a bare <code>model</code>, and the <code>effort</code> comparison ignores case and leading/trailing whitespace.
- **Slice conflict detection**: a session-level scope table where only one owner is allowed per artifact path, and shared files (README / package.json / index.js / lock files) default to a single owner; under <code>enforce</code> a conflict rejects the whole call, under <code>audit</code> only <code>conflictCount</code> is recorded; capacity is shown as a read-only figure from <code>sliceGroupSize</code> / <code>maxActiveSubagents</code> (no physical groups or waves are created).
- **Lifecycle and archiving**: <code>subagent/start</code> / <code>subagent/end</code> accounting (runId, subagent session id, parent session id, stopReason, duration); <code>/leader close &lt;agent&gt;</code> calls <code>workspaceRegistry.archiveSession</code>; with <code>archiveOnComplete=true</code> archiving is timed by <code>reuseWindowMinutes</code>; <code>session/disposed</code> archives tracked direct subagents; with <code>teamArchiveOnRetire=true</code> archiving happens after a successful <code>agent_teams_remove_member</code>, and an unresolvable session id is recorded as <code>degraded</code> and skipped.
- **Audit**: <code>$DSH_HOME/dsh-leader/audit.jsonl</code>, append-only JSONL, 10 event kinds (<code>dispatch</code> / <code>route-gate</code> / <code>slice-conflict</code> / <code>subagent-start</code> / <code>subagent-end</code> / <code>session-disposed</code> / <code>team-retire</code> / <code>archive</code> / <code>watchdog</code> / <code>degraded</code>), rotated by <code>auditLogMaxMB</code> (current + 2 archives); audit failures themselves are only counted, never thrown.
- **The <code>/leader</code> command**: <code>status</code> / <code>show</code> / <code>on</code> / <code>off</code> / <code>close &lt;agent&gt;</code> / <code>reset</code>; the last line of <code>status</code> prints a fixed 7-field machine-readable JSON.
- **Settings page and HTTP API**: the host <code>settings.section</code> ("Leader contract") provides a status card, master switch, routeGate, parallel-first, reuse window / capacity display / silence-alert thresholds, contract text preview and editing, factory reset, a model / reasoning effort check dropdown (<code>off</code> / <code>audit</code> / <code>enforce</code>), and a read-only note on the subagent model; loopback routes <code>GET /dsh-leader/api/state</code>, <code>PATCH /config</code>, <code>GET|PUT|DELETE /protocol</code>, <code>GET|POST /session</code> (method allowlist, request body ≤64KB, unified JSON errors).
- **Runtime config layer**: <code>$DSH_HOME/dsh-leader/config.json</code> takes precedence over the cordis config, which in turn takes precedence over factory defaults; hot-read by mtime+size, atomic writes via tmp+rename; deleting the file falls back to the cordis config.
- **Icons**: new <code>assets/icon.svg</code> / <code>icon-mono.svg</code> / <code>icon-32.png</code> / <code>icon-64.png</code> / <code>icon-180.png</code> (a 180px marketplace card image rendered from the <code>icon.svg</code> vector), and <code>package.json</code>'s <code>icon</code> points to <code>assets/icon.svg</code>.

### Changed

- Dispatch-header spec: <code>[ROUTE]</code> gains the optional fields <code>model=</code> / <code>effort=</code> (contract section 3 updated to match); the four required fields are unchanged, and omitting these two does not affect the existing parsing.
- Switch spec: follows the config <code>enabled</code> by default; <code>/leader on|off</code> changes only the current session when a session id is available and the session state is writable, otherwise it writes a runtime global override and truthfully reports <code>sessionScoped:false</code> in the status.
- Gate spec: only "the declarations exist and do not conflict with each other" is validated, never "the declaration is true"; <code>deny</code> rejects only the current call — it does not remove tools, rewrite arguments, or pretend to be a sandbox.
- Archive spec: no automatic archiving by default; <code>/leader close</code>, <code>archiveOnComplete</code> timing, <code>session/disposed</code> and team-retire archiving are all best-effort, and <code>degraded</code> is auditable.
- Version spec: the external version converges to the <code>0.2.0</code> GA release, README / SPEC no longer describe things in beta segments; <code>package.json</code> is set to <code>0.2.0</code>.

### Fixed

- The <code>/leader</code> return value now uses the host <code>CommandResult</code> (<code>{kind:'success'|'error', text}</code>), fixing the <code>TypeError</code> thrown at the host registration boundary when <code>{kind:'text'}</code> was written as the task document said.
- The <code>tools/post-execute</code> listener for team-retire archiving now wraps only the bypass logic and returns <code>next()</code> as-is, so exceptions from downstream listeners are no longer swallowed into accept; an unresolvable session id is recorded as <code>degraded</code>, not guessed.
- <code>enforce</code> slice registration is now a read-only pre-check first, all-or-nothing; a conflict returns a whole-call <code>deny</code> instead of half-registering.
- Archive errors are reported separately now: active sessions (<code>WorkspaceActiveSessionError</code>), unknown sessions (<code>WorkspaceUnknownSessionError</code>) and other failures each get their own copy instead of one vague error.

## 0.1.0

- First release: root-session <code>systemPrompt.section</code> contract injection, skipped for subagents and nested sessions; the contract text is externalized with a factory fallback, <code>enabled</code> / <code>order</code> configurable, fail-open.
