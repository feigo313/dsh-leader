# dsh-leader

[English](README.md) | [中文](README.zh.md)

A plugin for DeepSeek Harness. It injects a leader contract into the root session's system prompt: the main agent plans, splits the work, dispatches subagents, and checks what comes back, while implementation work runs in those subagents. Subagents and nested sessions are not injected, so the contract never recurses.

Outside the injection, the plugin provides two observability channels — event accounting and call-level dispatch auditing — plus a plugin-detail settings surface with four cards (subagent guide, input-bar toggle visibility, gate strictness, subagent archive), a local HTTP API, and a runtime config layer. **The plugin ships off**: `enabled` defaults to `false`, and a session turns it on from the star toggle in the input bar or `/leader on`; while a session is off, the contract is not injected and the gates do not run — the session is in self mode instead (see Behavior → Switch). The delegation principle, in one line: **ON = the session may run many agents concurrently; OFF = only the main leader runs.** It has no runtime dependencies and uses only Node built-ins. It is ESM and requires Node.js 22 or newer.

Changes are recorded in [CHANGELOG.md](CHANGELOG.md).

## What gets injected

The injected text is a contract for how the main agent divides work. Its main points:

- **Role.** The main agent is the leader of this session: understand the goal, plan, slice the work, dispatch, audit, integrate, report. Implementation work goes to subagents by default; the leader edits only what cannot be split.
- **When to delegate.** Any of: two or more files; three or more tool calls of research, verification, or debugging; independent branches that can run in parallel; more than 200 lines of code or heavy reading; more than one deliverable.
- **The `[ROUTE]` header.** Every dispatch prompt opens with a `[ROUTE]` header. Field names are `form` / `reason` / `write-scope` / `output` / `acceptance`; the gate normalizes aliases case-insensitively before parsing them, and values are free text. `model=` and `effort=` are optional.
- **Slicing.** Parallel work is split into non-overlapping slices. One owner per output path; public files (README, package.json, entry files, lock files) are handled once; every slice carries its own acceptance criteria.
- **Verification separation.** Whoever wrote the code does not sign it off. The host has no verifier role, so sign-off is one ordinary peer subagent whose prompt asks for a pass/fail verdict earned by actually running the acceptance commands (read-only toward the deliverables; the triple verdict / command / output is a contract convention, not a gate the plugin can verify); the leader may also check the diff, the numbers, and the rollback path directly.
- **Never idle while dispatchable work remains — and never wait for subagents.** A returned subagent is integrated and the remaining work is re-examined for further parallel slices; idle capacity while a valid slice exists is a contract violation, not patience. When no slice can be dispatched right now, the leader ends its turn and hands control back instead of calling `wait_agent` (or polling with `list_agents`) — the host wakes an idle parent when a subagent settles, and while the leader is still running, settlement notices arrive as steering input, so blocking waits only hold up queued user messages.
- **Anti-bypass.** "Finish the work first, summarize afterwards" is explicitly not allowed.

The contract text is external. `$DSH_HOME/dsh-leader/protocol.md` (user override) wins over the packaged `protocol.default.md`. Both are read hot by mtime+size, so an edit applies on the next turn without a restart. The text ships in English (the default), because an English contract measures about 24% fewer tokens than the Chinese one under a modern tokenizer; `protocol.zh.md` ships alongside for reference, and either file can be dropped in at the override path as a whole.

## Channels (three)

All three channels are gated by the session switch (see Switch): once a session is off, the contract is not injected, audit rows and automatic archiving stay silent, and the gates do not run — the session is in self mode, whose dispatch check still applies (see Behavior → Switch). One thing runs in every state: subagent lifecycle accounting (the run ledger, `activeCount`, dispatch-exemption windows) keeps recording whether the session is on or off, so a real dispatch never loses its exemption across an off period.

| # | Channel | Does | Does not |
| --- | --- | --- | --- |
| 1 | `systemPrompt.section` injection | Puts the contract into the root session's system prompt; skips subagents and nested sessions | Does not touch tool permissions; does not append messages |
| 2 | Event observation | Listens to `subagent/start` and `subagent/end` (0 tokens) and keeps the counters behind `/leader status` | Does not block; does not wait on subagents; does not decide for the user |
| 3 | `tools/pre-execute` call-level audit / soft deny (when on) | Reads the `[ROUTE]` header from `exec.arguments.prompt`; `audit` records, `enforce` returns `deny` for a missing header or a slice conflict | Does not remove the tool; does not rewrite arguments; does not gate concurrency; is not a physical limit |

Channel 3 is a call-level soft deny. The tool stays visible and the arguments pass through unchanged; `deny` rejects this one call only, and the model can try again. The plugin can verify that a declaration exists and does not conflict with another one; it cannot verify that a declaration is true (see Boundaries).

## Behavior

- **Injection.** Contract text is returned for the root session only. Sessions with `origin=subagent`, `delegationDepth>0`, or a `parentSession(Id)` get an empty string. The tail also carries runtime lines: the team-availability hint, and — since 0.5.1 — a never-idle reminder that appears when the session has zero active subagents and its most recent `subagent/end` is within a 10-minute grace window ("All lanes have ended; re-examine the remaining work for dispatchable slices (§1b) before closing the turn."). It rides on prompt assembly, so it lands exactly on the model step a subagent completion wakes up — no timer, no message injection, and it disappears when the state no longer holds.
- **Switch.** Off by factory default: `enabled` is `false` in `lib/config.js` and `cordis.patch.yml`, so a fresh install injects nothing and gates nothing. Turn the session on with the star toggle in the input bar or `/leader on`; `/leader off` turns it back off. With a session id the switch is per-session; a failed session-state write is reported as an explicit error and the toggle does not take effect — it no longer falls back silently to the runtime global switch. The fallback to a runtime global switch (not written to the cordis config, lost on restart, `sessionScoped:false`) applies only when there is no session-level channel at all (no session id, or the session store is unavailable). Every off session - including a factory-fresh one with no recorded toggle - is in **self mode** (`selfMode`, default `enforce`): instead of the contract, the prompt carries one line — "Leader mode is OFF for this session: do the work yourself…" — and under `enforce` delegation calls are denied at the call level, with a reason that points back to the toggle: the three `subagent` tools (`subagent` / `subagent_fork` / `subagent_omp`), team dispatch tools (`agent_teams_*` dispatch family, `spawn_teammate`), `ralph`, `send_message` (direct call or inside code payloads), `team_task_update` and the team task-board write family (`team_task_create` / `claim` / `complete` / `reopen` / `reassign` / `edit` / `delete` / `set_dependencies`), plus literal dispatch calls inside code payloads. Read-only task-board calls (`team_task_get` / `team_task_list`) are not blocked. `advisory` injects the line without blocking; `silent` restores the old fully-silent behavior. The button is the delegation master switch: **ON = many agents may run concurrently; OFF = only the main leader runs.** While a session is off, the switch narrows to two things: the contract is not injected and the delegation calls above are soft-denied. Subagent lifecycle accounting runs in every state — the run ledger, `activeCount`, dispatch-exemption windows and `runs.json` persistence all keep recording, so an exemption earned by a real dispatch survives an off period (previously an OFF-period start skipped the ledger and the exemption was lost on re-enable). What stays silent while off: no `subagent/*` audit rows, no automatic archiving, no startup idle sweep, no session-close archive. The dispatch and self-execution gates do not run except for the self-mode dispatch check above. Explicit commands (`/leader close`, `/leader close --idle`, `/leader reset`) are not gated.
- **Official team switch hint.** Turning a session on from the input-bar star toggle while the official "Enable agent teamwork" switch is off shows a compact, theme-aware, dismissible bubble centred above the star (plus an amber note line inside the ON overlay), asking for that official switch to be turned on for full permissions. The persistent amber dot clears once the official switch is on. The plugin only reads the switch (`isEnabled`) and never writes it.
- **Input-bar star toggle and mode feedback (0.6.1).** The input-bar control is a star toggle: OFF is a single muted star; ON becomes an accent-blue commander star with two wing stars. Hover/aria copy is deliberately short — "Lead-agent mode · click to turn on multi-agent" / "Multi-agent mode: on · click to turn off" — and the old `Leader ON` / `Leader OFF · self mode` wording is gone from visible copy (`data-dsh-leader-self-mode` stays for diagnostics). After the server confirms a switch, the composer plays a self-contained full-window overlay: 2.2 s gold "constellation" for ON ("Multi-agent mode — The lead orchestrates · Subagents run in parallel") and 1.5 s silver "collapse" for OFF ("Lead-agent mode — Only the lead agent runs · no subagents"); it follows the host locale, never blocks input (`pointer-events: none`), is skipped for failed or stale requests, degrades to a static fade under `prefers-reduced-motion`, and is removed on unmount. Each confirmed switch also plays a short synthesized trigger sound (ON: a single-strike crown chime, roughly 0.99 s; OFF: a single-strike singing-bowl descent, roughly 0.90 s) — Web Audio only, no bundled audio files, no extra setting; unsupported audio degrades silently.
- **Dispatch gate.** Only the `prompt` argument of `subagent`, `subagent_fork`, and `subagent_omp` is parsed. `routeGate=audit` records a missing header and allows the call; `enforce` returns `deny` with a reason that points back to the dispatch contract; `off` does not gate dispatch itself — no header requirement, no slice conflicts, no scope registration — but a valid `[ROUTE]` header is still parsed for the model/effort reconciliation below when `routeModelCheck` is not `off`; the two switches act independently (see Model and effort check). A dispatch prompt is capped at 20,000 characters (`MAX_PROMPT_CHARS`): a longer prompt is rejected before the header is parsed, with its own reason (`prompt-too-long`) and an error that states the actual length, so split it into smaller dispatches — editing the `[ROUTE]` header will not get it through.
- **Model and effort check.** Independent of `routeGate`: it applies even when `routeGate` is `off` (a mismatch under `enforce` still denies, recorded as a `dispatch` audit row with `gate:'off'`). `routeModelCheck=off` skips it. `audit` records any difference between the `model=` / `effort=` declared in `[ROUTE]` and the actual dispatch arguments (`provider` / `model` / `reasoning_effort`) in the `dispatch` event, then allows the call; `enforce` returns `deny` on a mismatch. An undeclared field is not an error. `model` accepts `provider/model` or a bare model name; `effort` comparison ignores case.
- **Slice registry.** A per-session scope table. An output path has one owner at a time, decided from declarations. Public files (README, package.json, index.js, lock files) are single-owner by default. Under `enforce`, a later conflicting call is rejected as a whole; calls that were already dispatched are not revoked.
- **Lifecycle.** `subagent/end` records runId, child session id, parent session id, stopReason, and duration; `activeCount` is kept per parent session. Automatic archiving is on by default: a finished subagent is archived after `reuseWindowMinutes` (`archiveOnComplete=true`, timer `unref`ed). Automatic archives call `archiveSession(childId, {stopActivity:false})`, so the plugin never asks the host to stop activity; `/leader close <agent>` uses `stopActivity:true`, with separate messages for active and unknown sessions. Each automatic timer captures its run's generation and prunes only records of that generation, so an in-flight archive for a child id leaves a newer run's records and timer alone (`superseded`). Three more archiving points: `session/disposed` archives the tracked direct subagents of the closed session; with `teamArchiveOnRetire=true`, a retired team member is archived immediately. On DSH 0.3.0 a teammate is a continuable subagent entry, so a `subagent/end` whose parent root session is in team mode archives that child (`team-retire` audit row with `source: 'subagent-end'`); team mode comes from the official `isEnabled` and falls back to the cached `team/mode` session event when that read is unavailable. The legacy `agent_teams_remove_member` observer stays for older hosts and third-party agent-teams plugins: it archives when the member id resolves from arguments, results, or the `team/member` map, and otherwise records `degraded` and skips. Team-retire archiving is best effort: failures record `degraded`, and the normal auto-archive timer stays as a retry (it is a no-op once the child is archived).
- **Fail-open.** Exceptions are recorded, never thrown. A failing `apply` does not keep the host from loading.

## Self-execution check

The same `pre-execute` hook watches for the main agent doing implementation work itself instead of dispatching. Every call belongs to exactly one class: direct dispatch and read calls are handled first; otherwise `mutation` outranks a literal-payload dispatch (v2.2), which outranks `run`.

- **Scope and exemption.** Root session only and contract enabled. Exemption comes only from a real dispatch: the host's `subagent/start` whose `parentSessionId` is this session exempts it while that subagent is live plus 10 minutes after the last `subagent/end`. Allowing a `[ROUTE]` dispatch does not grant exemption — an empty dispatch is not a bypass.
- **Modes.** Two independent keys: `selfExecCheck` (`off` / `audit` / `enforce`, default `enforce`) covers mutation calls; `selfExecReadRun` (`off` / `audit` / `enforce`, default `enforce`) covers run actions.
- **Reads are free.** Read-only tools (`read`, `read_files`, `grep`, `glob`, `ops_read_*`, `ops_stat`, `list_*`) never count, never reset and are never rejected.
- **Mutation accounting.** Write tools, arguments that carry `file_path` / `path` or `write`, shell commands that write (redirection, `tee`, `sed -i`, `dd of=`, git write subcommands, PowerShell write cmdlets), and `run_code` / `code` / `python` payloads that call fs write APIs (`fs.writeFile`, `writeFileSync`, `appendFile`, `rename`, `copyFile`, `unlink`, `mkdir`, `createWriteStream`, Python `open(..., 'w')`, `write_text`, `shutil.copy`, `os.remove`). Distinct paths accumulate per session, so editing the same file again counts once; nested `edits[]` and patch bodies (`+++` headers, `*** Update File:`, `diff --git`) contribute every file, and Windows paths fold case. Detection covers the aliasing shapes too: destructured or aliased `fs` imports (`const { writeFileSync } = require('fs')`, `import { writeFile } from 'fs'`, rebound method aliases) count like the literal call, a regex literal no longer hides a same-line write, `git commit` / `add` / `push` / `tag` count as shell writes, process-substitution redirects (`> >(…)`) count as unknown paths, `sed -i` collects every file argument, and Python read-write `open` modes (`r+` and friends) followed by writes are mutation-classed. A mutating call whose path cannot be resolved counts as one unknown path.
- **Run accounting.** `shell` / `pwsh` / `ops_bash` / `terminal_send` / `run_code` calls that are neither mutating nor dispatching count one run action each in a sliding window of `selfExecRunWindowMinutes` (default 10). There is no command whitelist: `npm test` and `git status` count the same. Denied calls are not counted and the window self-heals when it expires.
- **Dispatching from a code payload (v2.2).** A `run_code` / `code` / `python` / `node` payload that actually calls a dispatch tool — `tools.subagent(...)`, `tools.subagent_fork(...)`, `tools.subagent_omp(...)`, the `tools.agent_teams_*` dispatch family, `tools.spawn_teammate` (legacy official team name), `tools.team_task_create`, `tools.team_task_update`, the `team_task_*` write family (`claim` / `complete` / `reopen` / `reassign` / `edit` / `delete` / `set_dependencies`), `tools.send_message`, `tools.ralph` — is classified as `dispatch`: not counted, never blocked, outside the run window. A payload that also writes stays `mutation`, and a name that only appears in a string or a comment does not qualify. The classification grants no exemption — only a real `subagent/start` does.
- **Thresholds.** The second distinct mutation path, or the third run action inside the window (`selfExecRunThreshold`, default 3).
- **Outcome.** `audit` writes a `self-execution` event to `audit.jsonl` and lets the call through. `enforce` denies that call: it is not counted as executed, the tool stays visible, and a retry is denied again. Dispatching a subagent is never blocked by this check, so it cannot deadlock the session. After a rejection, do not retry the same call, wait for the window, or reset the gate: if tools are still needed, dispatch for real immediately; when the dispatch runs through `run_code`, its code must execute a literal dispatch-tool call, not just mention one.
- **Switch.** The settings page gate strictness card moves `selfExecCheck` and `selfExecReadRun` together with the two route gates, so there is no separate control for this pair. To set one key alone, write `$DSH_HOME/dsh-leader/config.json` with `{"selfExecCheck":"off"}` or `{"selfExecReadRun":"off"}`, or remove the key to return to the default. `/leader reset` clears this session's counters and exemption state.

## Settings page and HTTP API

The settings surface registers under the host's `plugins.detail.section` only (there is no separate `settings.section` page), titled "Leader Contract / Leader 合同", and holds four cards (subagent guide, input-bar star with theme picker, gate strictness, subagent archive). The surface follows the DSH GUI locale.

- **Subagent guide card (first card on the plugin detail section).** One read-only card explains that subagent recursion depth, concurrency and allowed models are configured in DSH's official Subagent page, with an **Open plugin page** button: it opens the official Subagent page directly when the host's internal navigation is available, falls back to the Plugins panel otherwise, and hides itself when no navigation service is available. The plugin does not own a concurrency slider, a dispatch gate, or a default-model takeover; it only adds a parallel cost/quota reminder.
- **Input-bar star card (themes and visibility).** Controls whether the star toggle is rendered and holds the theme picker with four choices: Collapse (坍缩), Hacker (黑客), Overclock (超频) and Sovereign (君临). Each theme pairs a minimal monochrome OFF glyph with a richer coloured ON badge, a full-screen ON/OFF transition and original synthesized trigger sounds (Collapse: ethereal cosmic pads, FM glass bells and a deep gravitational drone; Hacker: cyberpunk glitch blips, a detuned saw/square riff and bit stutter; Overclock: bright neon-pulse square arpeggio and overdrive chord; Sovereign: royal brass fanfare). Selecting a theme previews its ON icon and sound and writes only `starTheme`; ON/OFF still means multi-agent vs lead-agent mode. After each plugin version update, a one-time notice bubble appears above the star; its button opens this dsh-leader detail page directly and scrolls the theme picker into view, and dismissing or following it records the seen version in `themeNoticeVersion`.
- **Gate strictness card.** One knob controls all four gate keys (`routeGate` / `routeModelCheck` / `selfExecCheck` / `selfExecReadRun`), with loose / standard / strict tiers.
- **Subagent archive card.** Toggles archive-on-complete and sets the reuse window in minutes.

Host routes, loopback only, method allowlist, request body up to 64 KB, JSON errors throughout. Write methods (`POST` / `PATCH` / `PUT` / `DELETE`) must send `content-type: application/json`; anything else gets 415, which also forces a browser preflight. A browser write gets 403 when `Sec-Fetch-Site` is present and is neither `same-origin` nor `none`; when that header is absent, an `Origin` header must match `Host`. Requests carrying neither header — curl and local node scripts — are allowed. `GET` is read-only and stays open. Write routes also pass the host's `connection.requestRejection` admission check: a `401` or `403` verdict rejects the request before the checks above; when the host service or method is unavailable, the plugin fails open to those checks, and `GET` is not subject to this check. A bodyless `DELETE` still needs the JSON content type:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/dsh-leader/api/state` | Effective state and counters: `activeCount`, `effortSource`, `globalOverride`, `auditCounts.auditWriteFailures`, plus UI state (`showInputToggle`, `starTheme`, `pluginVersion`, `themeNoticeVersion`) |
| GET | `/dsh-leader/api/models` | Official subagent allow-list (`models`, `source`, `enabled`, `selectionDisabled`, `defaultModel`, `note`, `degraded`). Each model carries `efforts` / `declared` (host-declared reasoning efforts; `[]` + `false` when the host declares none) and `effortSource` tells whether that came from the host (`host-llm`), could not be read (`unavailable`) or was not read yet (`pending`) |
| PATCH | `/dsh-leader/api/config` | Partial config write; returns `{ok, config, errors}` and allows partial success |
| DELETE | `/dsh-leader/api/config` | Delete config keys from the runtime layer: body `{"keys":[…]}`. Whitelisted keys only; returns `{ok, config, errors, removed}`. Use this — not `PATCH null` — to return a key to the cordis/default value |
| POST | `/dsh-leader/api/config/reset` | Same implementation as `DELETE /config` |
| GET | `/dsh-leader/api/protocol` | Contract text in effect and its source (`override` or `default`) |
| PUT | `/dsh-leader/api/protocol` | Write the override file (a `.bak` is written first) |
| DELETE | `/dsh-leader/api/protocol` | Delete the override file, back to the packaged text |
| GET | `/dsh-leader/api/session?sessionId=…` | Per-session switch state plus the read-only `teamMode` (`true` / `false`, or `null` when the host service or root agent is unreadable) and `selfMode` (`true` when the session is off and self mode is active) |
| POST | `/dsh-leader/api/session` | Write the per-session switch; the response repeats the read-only `teamMode` and `selfMode` |

`teamMode` is a read-only probe of the official "Enable agent teamwork" switch: the plugin calls `isEnabled` and never calls `setEnabled`, so it never writes the official switch.

## Host compatibility

`dsh-leader` declares a DeepSeek Harness host range in `engines.dsh`: `>=0.2.2-rc.5 <0.3.0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`. The prerelease branches are load-bearing: under node-semver rules a bare `<0.3.0` also rejects `0.3.0-rc.1`, and the separate 0.4 branch admits the whole `0.4.0-rc.*` line, `0.4.0` and later 0.4.x releases while excluding `0.4.0-alpha.*` and the `0.5.0` line. Hosts evaluate `engines.dsh` with prereleases included before peer ranges and refuse an out-of-range install as `incompatible-version`.

**DeepSeek Harness 0.4 line (0.7.1).** `compat-check` against the full `@deepseek-ai/dsh@0.4.0-rc.1` npm dependency tree (391 `@deepseek-ai` packages) passes all probes: 18 OK + 1 NOTE. That NOTE is a false positive from the Agent-model `current()` method; the subagent-model-selection service exposes `allowedRoutes()` / `defaultRoute()`, and the plugin reads those. The plugin assembled in an isolated profile (`--dump-config`), and a web host booted in an isolated `DSH_HOME` served `/dsh-leader/api/state` and `/models` from the plugin. The plugin is also loaded in the live 0.4.0-rc.1 desktop host: its runtime files are being written and its HTTP route answers 401 under the host's web authentication. The client prefers the public `pluginNavigation.openItem("subagent")` jump for the official subagent settings page, keeping the older internal navigation as a fallback. `0.4.0-rc.1` was the only published 0.4 prerelease when 0.7.1 was cut; later 0.4 prereleases and stable releases are inside the declared range but need `compat-check` when they appear. Beyond rc.1, a complete interactive UI and lifecycle smoke test on a 0.4 desktop host is still pending.

**Earlier lines.** The plugin relies on stable host contracts (`systemPrompt.section`, `tools/pre-execute`, `subagent/start|end`, `session/disposed`, `commands`, `webServer`, `llm`, `$DSH_HOME`, plus the subagent settlement wake delivered as idle=`queue` / running=`steer`). It shows no hard break against 0.2.3-alpha.4 in static verification (`docs/COMPAT-0.2.3-ALPHA.md`). The 0.3.0 breaking feed removed `@deepseek-ai/dsh-client-ui-rewind`, which this plugin never referenced, and the 0.3.0-rc.2 → rc.3 notes did not touch its surfaces. Static `compat-check` on the 0.3.0-rc.3 npm tree (388 `@deepseek-ai` packages) passed all probes with 1 NOTE (`subagentModelSelection` legacy absent). On the live host, 0.6.1 was exercised on 0.3.0-rc.2 (star toggle, overlays, trigger sounds, light-mode teamwork bubble); the contract-enabled dispatch gate has not been smoke-tested on a 0.3.0 host.

The plugin itself still needs Node.js 22 or newer; the host may require a newer Node (0.2.3-alpha.4 asks for `^24.22.3 || >=26.13.1`).

## Install

`dsh-leader` is a DeepSeek Harness plugin package. It declares a bundle patch (`cordis.patch.yml`) and a web client, has no runtime dependencies, and needs no build step. Node.js 22 or newer.

From the plugin marketplace: install the `dsh-leader` listing. DSH adds the dependency and the bundle entry, and the bundled patch starts the plugin with `enabled: false` and `order: 8000`. The plugin is loaded but idle until a session turns it on.

From a local checkout, edit your DSH profile's `package.json` in two places:

1. `dependencies`: add `"dsh-leader": "link:<path-to-this-checkout>"`
2. `dsh.profile.bundles`: add `"dsh-leader"`

Install the profile's dependencies with the package manager the profile uses, then reload DSH.

Either way, `/leader status` in a root session and the "Leader 合同" settings page should both respond. The plugin ships off: turn it on first (star toggle in the input bar, or `/leader on`) before expecting the contract to appear; while off, the session is in self mode and dispatch is denied under the default `enforce`.

## Configuration (cordis.patch.yml)

| Config | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Master switch for the contract (per-session override above). The factory default is off; turning it on is a per-session action |
| `order` | `8000` | Section order |
| `routeGate` | `audit` | `off` / `audit` / `enforce`: checks that the prompt header exists and that slices do not conflict |
| `routeModelCheck` | `audit` | `off` / `audit` / `enforce`: compares the `model=` / `effort=` declared in `[ROUTE]` with the actual dispatch arguments; independent of `routeGate` (applies even while `routeGate` is `off`) |
| `selfExecCheck` | `enforce` | `off` / `audit` / `enforce`: the main agent's own mutating calls before it dispatches (second distinct path is denied under enforce) |
| `selfExecReadRun` | `enforce` | `off` / `audit` / `enforce`: the main agent's run actions in a sliding window (`selfExecRunThreshold`-th call is denied); read-only tools are free |
| `selfExecRunThreshold` | `3` | Positive integer, guardrail range 1–10000 (out of range it falls back to the default; see below for when a warning is raised): how many run actions inside the window trigger the run gate |
| `selfExecRunWindowMinutes` | `10` | Positive number of minutes for the sliding run window, guardrail range 1–10080 (out of range it falls back to the default; see below for when a warning is raised) |
| `archiveOnComplete` | `true` | Archive a finished subagent after the reuse window with `stopActivity:false` (reversible) |
| `reuseWindowMinutes` | `15` | Only applies when `archiveOnComplete=true` |
| `showInputToggle` | `true` | Whether the input-bar star toggle is rendered (UI visibility only — it does not enable/disable the plugin). Clicking that button is the main way to turn the session on: it toggles per-session orchestration via `POST /api/session`, and the plugin ships off |
| `starTheme` | `collapse` | Input-bar star theme: `collapse` (Collapse), `advent` (Hacker), `overclock` (Overclock) or `king` (Sovereign). Appearance, transition and sounds only — never changes ON/OFF semantics. `advent` and `king` are internal ids kept for saved preferences |
| `themeNoticeVersion` | `''` | Last plugin version whose update notice has been seen. When it differs from the running `pluginVersion`, the update notice is shown once; opening or dismissing it writes the current version |
| `selfMode` | `enforce` | What an off session does: `silent` (old fully-silent behavior), `advisory` (inject the self-mode line, no gate), `enforce` (inject + call-level deny on dispatch tools) |
| `teamArchiveOnRetire` | `false` | Archive a retired team member: on 0.3.0 a finished subagent of a team-mode root session (`isEnabled` or the cached `team/mode` event), plus the legacy `agent_teams_remove_member` observer; skips when no id resolves |
| `teamNotice` | `auto` | `auto` / `off`: a read-only probe of the official team switch. When the host switch is off or unreadable, `auto` appends one reminder line to the contract; `off` never probes or appends. The plugin never writes the official switch |
| `auditLogMaxMB` | `5` | `audit.jsonl` rotation limit (current plus two archives; guardrail range 0.1–1024 MB — out of range it falls back to the default; see below for when a warning is raised) |

Illegal values fall back to defaults in `normalizeConfig`; guardrails clamp the extremes to `selfExecRunThreshold` 1–10000, `selfExecRunWindowMinutes` 1–10080 and `auditLogMaxMB` 0.1–1024. The two fallback paths differ: values `normalizeConfig` rejects outright — wrong types, non-finite numbers, non-integers for `selfExecRunThreshold`, or anything ≤ 0 — are reverted silently, with no warning, while values that are type-legal but outside those guardrail ranges (such as `10001`, `1e21`, `0.05` or `20000`) fall back to their defaults and raise a visible, deduplicated warning. Unknown keys are kept and do not raise errors.

**Runtime config layer.** `$DSH_HOME/dsh-leader/config.json` takes precedence over the cordis config, which takes precedence over the factory defaults. It is read hot by mtime+size and written atomically (tmp + rename). Delete the file to fall back to the cordis config.

Note on precedence: `/leader on|off` without a session id writes a **runtime global override**, which also outranks `config.json`. `PATCH /config` with a boolean `enabled` afterwards clears that override and takes effect immediately (`globalOverride` in `GET /state` shows the diagnosis).

## Commands

    /leader [status|show|on|off|close <agent>|close --idle|reset [--scopes]]

- `status`: a readable summary, then one machine-readable JSON line:

        {"enabled":false,"source":"default","lines":0,"selfMode":false,"order":8000,"isRoot":true,"sessionScoped":true,"activeCount":0}

  `source` is `override` when a gating key is overridden (session override or runtime global override) and `default` otherwise; the gating keys are `enabled`, `routeGate`, `routeModelCheck`, `selfMode`, `selfExecCheck`, `selfExecReadRun` and `dispatchCapMode` — changing a non-gating key such as `auditLogMaxMB` does not flip `source`. With the plugin off, no contract text is injected: the session is in self mode, so `selfMode` is `true` and `lines` is `1` (the one-line self directive, which now states why: "Self 模式：未启用（自执行模式生效）" for a session that was never toggled, "Self 模式：显式关闭（自执行模式生效）" for one explicitly switched off) unless `selfMode` is `silent`, which reports `selfMode:false` and `lines:0`.
- `show`: print the contract text currently in effect.
- `on` / `off`: per-session first; a failed session-state write is an explicit error and the toggle does not take effect (no silent fallback to the runtime global switch — see Switch). The global-switch fallback applies only without a session-level channel.
- `close <agent>`: accepts a subagent session id or a `runId` and calls `workspaceRegistry.archiveSession` with `stopActivity:true`. Archiving is UI management; it frees no disk and can be undone with `unarchive`.
- `reset`: clear this session's overrides and slice registry; with no session id, fall back to the configured defaults. `reset --scopes` clears only slice registrations (switches and session state stay untouched).

The command registers optionally through `ctx.inject(['commands'])`; when the service is missing it is not registered and no error is raised. Return values follow the host `CommandResult` (`{kind:'success'|'error', text}`); `{kind:'text'}` is not the dsh-commands contract and raises `TypeError` at the host boundary.

## Text sources

1. `$DSH_HOME/dsh-leader/protocol.md` — user override, the file to edit
2. packaged `protocol.default.md` — factory fallback

Both are cached by mtime+size. Edits apply on the next turn; no restart.

## Audit and state files

- `$DSH_HOME/dsh-leader/audit.jsonl`: append-only JSONL, rotated by `auditLogMaxMB` (current plus two archives). Rotation re-reads the archive directory before renaming and skips — rather than overwrites — another writer's archive chain, so concurrent writers no longer lose records to each other; blocked or failed rotations are counted in `auditWriteFailures`. Events: `dispatch`, `route-gate`, `slice-conflict`, `subagent-start`, `subagent-end`, `session-disposed`, `team-retire`, `team-unavailable`, `archive`, `degraded`, `self-execution`. Append failures are counted independently and exposed as `GET /state` → `auditCounts.auditWriteFailures`.
- `$DSH_HOME/dsh-leader/session-state.json`: per-session switches (atomic writes, with short retries on transient errors — `EACCES` / `EPERM` / `EBUSY`; keys colliding with `Object.prototype` are rejected).
- `$DSH_HOME/dsh-leader/runs.json`: tracked-subagent ledger for the startup idle sweep; every tracked run with a session id is written (no fixed row cap). Writes are atomic and merged with what is already on file, so multiple host instances no longer erase each other's tracked runs; archived or cleaned runs do not come back on the next write.

## Boundaries

- It does not remove tools, rewrite arguments, or pretend to be a physical limit. `deny` is not a sandbox.
- Conflicts are judged from declarations only: it does not read the disk and does not verify that a declaration is true.
- Team-retire archiving is best effort: on 0.3.0 it archives a finished subagent only while its parent root session is known to be in team mode; the legacy path archives only when a session id resolves from arguments, results, or the `team/member` map; otherwise it records `degraded` instead of guessing.
- No model menu row (`conversation.input.model.options`): per-session switching is `/leader on|off` or `POST /dsh-leader/api/session`. Subagent depth, concurrency and allowed models are configured in DSH's official Subagent page; the plugin neither duplicates the allow-list nor takes over default models.

## What it does not do

- **No worktree isolation.** It does not create branches or worktrees for subagents and does not review or merge their output; use the host or another plugin for isolation.
- **No team runtime.** No roster, task DAG, mailboxes, or scheduler of its own; team structure belongs to the host's AgentTeams (or a dedicated team runtime plugin). The host exposes only peer subagents: no verifier kind and no physical groups.
- **No context compaction or disk cleanup.** Archiving affects the UI and wake-up gating only and frees no disk. Compaction belongs to the context plugin, and this plugin keeps no second copy.

## Development

    npm test

The tests run on Node's built-in test runner (`node --test test/*.test.mjs`). There is nothing to build.
