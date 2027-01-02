# Changelog

[English](CHANGELOG.md) | [中文](CHANGELOG.zh.md)

Public change log for dsh-leader. Version numbers follow <code>package.json</code>.

## 0.7.6 - 2027-01-03

### Fixed

- **The subagent guide card and `GET /dsh-leader/api/models` now distinguish the official default subagent model setting from static `tool-subagent` `agentOptions` in the active agent preset.** When the official Subagent page is set to "Same as parent Agent" (no saved `defaultModel`), `/models` returns `defaultModel: null` and `defaultInherited: true` instead of treating the first allowed-list entry (such as `hy4-flash`) as the official default model; the `profile-patch` fallback and the `DSH_LEADER_MODELS` environment fallback follow the same inherited semantics, while legacy hosts without `defaultRoute()` keep the old fallback to the first allowed route. The guide card's model row now reads "Official default subagent model setting: Same as parent Agent"; in the inherited state it offers only "Don't override" (plus any saved override level), and it no longer claims that spawned subagents necessarily follow the parent Agent.
- **Read-only detection of static `agentOptions` in the active agent preset's `tool-subagent`.** The plugin reads `provider` / `model` / `reasoningEffort` through `configEditor` without modifying configuration, and exposes them through `/models` as `staticAgentOptions` and `effectiveRoutePinned`. When the official default is inherited and static configuration is present, the card shows a bilingual warning: the static `agentOptions` take priority over the official default setting, spawned subagents remain pinned to that static configuration, and to match the parent Agent the static `agentOptions` must be removed from the agent preset. "Don't override" only means the plugin does not override the static configuration. The `/models` refresh signature now includes the static fields, so focus refresh and the 4 s poll update the card; no new buttons, configuration keys or configuration writes are added.

### Tests

- `npm test` — **486/486** passing (was 470): adds 16 cases covering inherited-default reporting, the `profile-patch` and `DSH_LEADER_MODELS` env fallbacks, reading static `agentOptions` and exposing them through `/models`, the static-pinned warning copy, and focus refresh behaviour.

## 0.7.5 - 2027-01-01

### Added

- **Subagent direct messaging in the Leader Contract (§2b / 二之二).** Workers can coordinate, challenge findings, supplement information, and hand off work directly through the official `send_message` tool and discover peers at runtime with `list_agents`, without writing a roster into dispatch prompts or relaying every round through the leader. Scope is limited to members of the same root subagent tree that actually hold both tools and are addressable local in-process, continuable subagents (spawn/fork); `form=omp`, one-shot and external providers fall back to the leader unless the live host confirms they are addressable tree members holding the tools. Dispatch, integration, and the final report stay with the leader. Write ownership is unchanged: one owner per output path, shared files serialized under leader coordination with one writer at a time, scope changes need leader approval first, and messaging never grants joint-write authority. Verification separation is unchanged: a verifier may send evidence-backed findings straight to the author and the author may request a re-run after fixing, capped at 2 re-check rounds per slice after the initial verification; at the cap, on deadlock or on timeout/stall, escalate to the leader. The final `verdict=pass|fail｜command=…｜output=…` triple goes directly to the leader and is never relayed or altered by the author. The leader receives only agreed conclusions, unresolved conflicts, and decisions that need the leader; worker-to-worker discussion stays out of the main context, and §0/§1b's no-blocking-wait rule still applies. §2 and §6 now qualify `send_message` reuse as "addressable under §2b".
- **Subagent Archive settings card.** A permanent bilingual note explains subagent direct messaging and its scope (same root tree, local continuable spawn/fork subagents that actually hold `send_message` and `list_agents`; `form=omp`, one-shot and external subagents still coordinate through the leader; capability provided by DSH, no new plugin channel or switch). The note has a 13px semibold heading above 12px body copy. The archive toggle, status tag, and renamed "Subagent reuse window" (子智能体窗口复用时间) control now share one row; a single divider separates them from the note. The description follows the draft window value live while auto-archive is on and switches to a state-appropriate copy when auto-archive is off; the old separate off-hint is removed.

### Tests

- `npm test` — **470/470** passing (was 465): adds bilingual contract assertions for §2b / 二之二 and the §2/§6 reuse qualifiers, README and `package.json.readme` sync checks, archive-card note and title/body size checks, merged-row/single-divider structure, live window copy, and off-state description checks.

## 0.7.4 - 2026-12-30

### Fixed

- **`subagent_fork` now follows the official saved default subagent model, and every local official subagent follows the current settings on every activation.** 0.7.3 switched fork's thinking level only, so fork kept inheriting the parent model and resumed children kept stale selections. At `subagent/start` the plugin now reads the official `subagentModelSelection.defaultRoute()`: fork switches to that saved default model together with `subagentReasoningEffort` before the first prompt (without a saved default, fork still inherits the parent route per official semantics). With official model selection off, resumed local `spawn` children are also reconciled to the saved official default model and configured level. With official model selection on, explicit per-call routes and `reasoning_effort` on spawn still win; non-local providers are untouched. Model choices remain owned by the official Subagent page — the plugin only enforces that saved choice for every local official subagent so the Leader's tool choice does not change the model.

### Tests

- `npm test` — **465/465** passing (was 464): adds fork official-default-model selection, reused spawn reconciliation, empty-effort route switch, undeclared effort fallback, and explicit precedence when official model selection is enabled.

## 0.7.3 - 2026-12-28

### Fixed

- **Subagent thinking-level control now also applies to `subagent_fork`.** 0.7.2 only changed local `spawn` children, so workflows using `subagent_fork` were unaffected. The plugin now applies `subagentReasoningEffort` to local official `fork` children at `subagent/start` through the Agent's public `model.current()` / `model.select()` API, while keeping the fork's inherited provider/model untouched. Fork's inherited effort is treated as inherited (not as an explicit per-call choice), so the configured level can replace it when the target model declares it; an explicit `reasoning_effort` on `subagent` still wins. Model routing remains owned by DSH's official Subagent page / fork inheritance.

### Tests

- `npm test` — **462/462** passing (was 461): adds fork coverage (inherited effort replaced by the configured level, provider/model unchanged).

## 0.7.2 - 2026-12-28

### Added

- **Subagent thinking-level control in the plugin settings page.** The first card now carries a **Subagent thinking level** picker beside the link to the official model settings. Choices are the `reasoning.efforts` the host declares for the official default subagent model (`defaultRoute()`), plus **Don't override** (the default, which writes nothing and leaves official/model behaviour untouched). Choosing a level stores it in the new runtime config key `subagentReasoningEffort` and exposes it through `GET /state`; `PATCH /config` rejects illegal effort ids. The official Subagent page remains the owner of subagent models and the allow-list.
- **Applied to newly started official subagents through public host APIs.** On `subagent/start`, before the child's first prompt is submitted, the plugin calls the child Agent's `model.current()` / `model.select()` with the same provider/model and the configured effort — only for local `spawn` children and only when the target model declares that effort. An explicit per-call `reasoning_effort` wins; the static `tool-subagent.agentOptions.reasoningEffort` default can be overridden by this setting; `subagent_fork`, non-local providers and undeclared efforts are left untouched. Each attempt records a `subagent-effort` audit event.
- **Model changes refresh the picker.** The list is re-read when the page regains focus/visibility and polled every 4 s while open, so switching the official default subagent model to any other model updates the displayed model and its available levels. A saved level that the new model no longer declares is marked "not declared by this model" and is not applied; the stored value is not rewritten automatically.

### Fixed

- **`GET /models` now honours the official default subagent model independently of `enabled` and the allow-list.** Previously, with model selection disabled or the default route outside `allowedModels`, the response used the first allowed route as `defaultModel` (for example: default GLM-5.3-Flash, selection off, allow-list still hy4-flash → wrong model and wrong effort choices). `defaultRoute()` is now read regardless of the switch, the explicit default is placed first in the candidate list, and it stays visible even when it is not an allowed route. The profile fallback parser also reads `defaultModel`.

### Tests

- `npm test` — **461/461** passing (was 444): new cases cover effort normalisation/matching, override/explicit/static/fork/non-local/undeclared precedence, runtime `subagent/start` application, static default discovery, config/HTTP validation, the picker UI, model-switch refresh, and the default-model source regression.

## 0.7.1 - 2026-12-27

### Compatibility

- **DeepSeek Harness 0.4 line compatibility (0.4.0-rc.1 verified; 0.4.x admitted by range).** `engines.dsh` gains an explicit 0.4 branch, `>=0.4.0-rc.1 <0.5.0-0`, beside the existing 0.3 branch `>=0.3.0-rc.1 <0.4.0-0`. Under standard node-semver the 0.4 branch admits the whole `0.4.0-rc.*` line, `0.4.0` and later 0.4.x releases while excluding `0.4.0-alpha.*` and the `0.5.0` line. The previous `<0.4.0` upper bound covered the RC line only because the host evaluates ranges with `includePrerelease: true`, and it rejected `0.4.0` stable. Verified on `@deepseek-ai/dsh@0.4.0-rc.1` (391 `@deepseek-ai` packages): `compat-check` passes all 18 probes with 1 NOTE, a false positive from the Agent-model `current()` method (the subagent-model-selection service exposes `allowedRoutes()` / `defaultRoute()`, and the plugin reads those). The plugin assembled in an isolated profile (`--dump-config`), and a web host booted in an isolated `DSH_HOME` served `/dsh-leader/api/state` and `/models` from the plugin. The plugin is also loaded in the live 0.4.0-rc.1 desktop host: its runtime files are being written and its HTTP route answers 401 under the host's web authentication.
- **Subagent settings jump uses the public 0.4 navigation API.** The guide card now calls `pluginNavigation.openItem("subagent")` first; hosts without it keep the older internal navigation fallback, then `openList()`. `openBundle("dsh-leader")` remains the first choice for the update notice, and 0.4's `openBundle` switches the detail page to its settings tab. `0.4.0-rc.1` was the only published 0.4 prerelease when 0.7.1 was cut; later 0.4 prereleases and stable releases are inside the declared range but need `compat-check` when they appear. Beyond rc.1, this release does not claim a complete interactive UI and lifecycle smoke test on a 0.4 desktop host.

### Tests

- `npm test` — **444/444** passing (was 441): new cases cover public `openItem` priority, `openItem`-only hosts, and fallback when `openItem` throws.

## 0.7.0 - 2026-12-21

### Added

- **Redesigned settings page with a four-theme star picker.** The input-bar star card now carries a theme chooser: Collapse (坍缩), Hacker (黑客), Overclock (超频) and Sovereign (君临). Every theme follows the same rule — a minimal monochrome OFF glyph and a richer coloured ON badge — and ships its own full-screen ON/OFF transition and synthesized trigger sounds. Selecting a theme previews its ON icon and sound and writes only `starTheme`; it never changes the plugin's ON/OFF state.
- **New fourth theme: Sovereign (君临, internal id `king`).** OFF is a single-colour spade pip with no lettering; ON is a crimson-and-gold King of Spades badge with crown, dark sunglasses, curled moustache, a full white beard covering the mouth and a spade sceptre. Its overlay uses a royal plum-gold stage with a crown-shine sweep, and its sounds are royal brass ON/OFF fanfares.
- **One-time update notice after each plugin version change.** The first time the input bar loads under a new plugin version, a compact bubble appears above the star announcing the new themes. Its button opens the dsh-leader plugin detail page directly through the host navigation service (`openBundle`) and scrolls the theme picker into view; dismissing or following the notice records the seen version in `themeNoticeVersion`, so it stays hidden until the next version change.
- **New configuration keys.** `starTheme` now also accepts `king` (alongside `collapse`, `advent` and `overclock`), and `themeNoticeVersion` stores the last seen plugin version. `GET /state` now exposes `pluginVersion`, `themeNoticeVersion`, `starTheme` and `showInputToggle`.

### Changed

- **All four themes received original multi-note Web Audio sound design.** Collapse is now an ethereal cosmic voice (reverse stardust breath, D Lydian choir pads, FM glass-bell arpeggio and a deep gravitational drone); Hacker is cyberpunk (glitch data blips, detuned saw/square D-minor riff, bit stutter and a dark chord; the old ChessAngelAudio engine was removed); Overclock is a bright neon-pulse synth (current riser, eight-note E-major square arpeggio, FM sparkle and an overdrive chord); Sovereign uses warm royal brass.
- **Collapse ON artwork brightened.** The dark core became a luminous accretion vortex with white-hot plasma, gold radial burst spikes, gold and cyan spiral arms around a compact event horizon. Both the vector overlay and the embedded PNG badge were regenerated.
- **Hacker badge alignment and naming.** The Hacker ON badge was optically re-centred for the 27px input-bar slot and 78px settings preview; the fourth theme's visible name is Sovereign / 君临 (internal id `king`, saved preferences remain compatible).

### Tests

- `npm test` — **441/441** passing. Theme icons, overlays, sound-graph smoke checks, configuration enums, notice behaviour and plugin-navigation jump are covered.

## 0.6.2 - 2026-12-16

### Changed

- **Leader contract no longer waits for subagents.** Both language versions (`protocol.default.md`, `protocol.zh.md`) §0/§1b were rewritten: after dispatching, the leader ends its turn and hands control back with a one-line status; while a dispatchable independent slice exists it keeps dispatching (capacity idling is still a violation), but it must not call `wait_agent` (or any other blocking wait) to wait for subagents, agent messages, or user replies, and must not poll with repeated `list_agents` / `wait_agent` calls. The host already wakes an idle parent when a subagent settles (`queue` + wake) and delivers settlement notices as `steer` input while the parent is running; blocking waits added nothing and held up queued user messages. The runtime never-idle reminder is unchanged and still fires on the wake turn when all lanes have ended.

### Compatibility

- **DeepSeek Harness 0.3.0 rc.2 / rc.3 close-out.** No rc.1 → rc.2 compatibility addendum existed before; this release closes both rc.2 and rc.3. The rc.3 upgrade notes (`v0.3.0-rc.2` section) cover only the Chat preset tool set, Computer Use defaults/skill offering and old CUA build output — no dsh-leader surfaces. Static `compat-check` on the full rc.3 npm dependency tree (388 `@deepseek-ai` packages) passes every probe (1 NOTE: `subagentModelSelection` modern API present, legacy absent), with two new probes for this release: subagent settlement wake (`idle` → `queue`, running → `steer`) and `wait_agent` inbox semantics. On this machine the bundled desktop runtime still reports 0.3.0-rc.2; dsh-leader 0.6.1 was live-exercised there (star toggle, overlays, trigger sounds, light-mode teamwork bubble). See `docs/COMPAT-0.2.3-ALPHA.md`.

### Tests

- 428 passing (was 427): new bilingual protocol assertions require the no-wait wording and forbid the old "Dispatching is not the end of your turn" / "Only wait when…" clauses.

## 0.6.1 - 2026-12-16

### Added

- **Input-bar star toggle with a full-screen mode overlay and synthesized trigger sounds.** The input-bar control is now a star toggle: OFF shows a single muted star; ON becomes an accent-blue commander star with two wing stars (inline SVG attributes, self-contained transitions). Hover/aria copy is short and plain — "Lead-agent mode · click to turn on multi-agent" / "Multi-agent mode: on · click to turn off" (zh: "主智能体模式 · 点击开启多智能体" / "多智能体模式：开 · 点击关闭"). The old `Leader ON` / `Leader OFF · self mode` wording is gone from visible copy; `data-dsh-leader-self-mode` remains for diagnostics. After the server confirms a switch, the composer plays a self-contained full-window overlay: 2.2 s gold "constellation" for ON ("Multi-agent mode — The lead orchestrates · Subagents run in parallel") and 1.5 s silver "collapse" for OFF ("Lead-agent mode — Only the lead agent runs · no subagents"). The overlay follows the host locale, never blocks input (`pointer-events: none`), is skipped for failed/rolled-back or stale requests, degrades to a static fade under `prefers-reduced-motion`, and is cleaned up on unmount. Each confirmed switch also plays a short Web Audio trigger sound (no bundled audio assets, no extra setting): ON is a single-strike crown chime (gamelan-metal × celesta blend on E5, rich overtones, about 0.99 s); OFF is a single-strike singing-bowl descent (A3, about 0.90 s). Missing audio support degrades silently.
- **Teamwork hint redesigned.** The dismissible hint is now a compact bubble anchored and centred above the star toggle, using host theme tokens (light surface and dark text in light mode, dark surface in dark mode; warm `state-warn` tokens for the marker and title), with tightened copy: "Teamwork is off — Turn on the official “Enable agent teamwork” switch for full permissions." While ON with official teamwork off, the ON overlay also shows an amber note line; the persistent amber dot clears once the official switch is turned on. The plugin still only reads that switch (`isEnabled`) and never writes it.

### Tests

- 427 passing (was 422): overlay mounts only after a confirmed ON and is removed on unmount; failed toggles schedule neither overlay nor audio nodes; OFF uses the silver overlay; oscillator/noise counts for both trigger sounds; the hint bubble uses host theme tokens instead of a hard-coded dark palette.

## 0.6.0 - 2026-12-16

### Changed

- **The two route switches are independent.** `routeModelCheck` no longer dies with `routeGate=off`: while the dispatch gate itself is off, a valid `[ROUTE]` header is still parsed and reconciled against the actual dispatch arguments, and a mismatch under `enforce` denies the call (audit row: `dispatch` event with `gate:'off'` and `denied:true`, counted in `deniesByGate['model-check']`). Headerless dispatches stay allowed while `routeGate=off` — there is no declaration to reconcile. Previously `off` short-circuited both gates as one.
- **The OFF master switch is narrower, and lifecycle accounting runs in every state.** Subagent bookkeeping — the run ledger, `activeCount`, dispatch-exemption windows and `runs.json` persistence — is recorded regardless of the session switch, so an exemption earned by a real dispatch survives an off period (previously an OFF-period `subagent/start` skipped the ledger entirely and the exemption was lost on re-enable, so the next file write could be mis-denied). What the switch still gates: contract injection, the delegation soft-deny, `subagent/*` audit rows and automatic archiving.
- **The delegation soft-deny list is complete.** Self mode (`enforce`) now also blocks `send_message` (direct calls and inside `run_code` payloads), `team_task_update` and the team task-board write family (`team_task_create` / `claim` / `complete` / `reopen` / `reassign` / `edit` / `delete` / `set_dependencies`); read-only `team_task_get` / `team_task_list` stay allowed. Previously an off session could keep driving live subagents through those channels while `agent_teams_send_message` was already blocked — the inconsistent pair is gone. The delegation principle, spelled out: ON = many agents may run concurrently; OFF = only the main leader runs.
- **`/leader on|off` reports session-state write failures instead of falling back silently.** A failed write (after short retries for `EACCES` / `EPERM` / `EBUSY`) is an explicit error naming the store's last error, and the toggle does not take effect — the runtime-global override is no longer silently lit for every other session. The global-switch fallback now applies only when there is no session-level channel at all (no session id, or the session store is unavailable).
- **`/leader status` wording and `source` are precise.** The self-mode line distinguishes a session that was never toggled ("Self 模式：未启用（自执行模式生效）") from one explicitly switched off ("Self 模式：显式关闭（自执行模式生效）") — previously both read as explicitly off. `source` reports `override` only when a gating key (`enabled`, `routeGate`, `routeModelCheck`, `selfMode`, `selfExecCheck`, `selfExecReadRun`, `dispatchCapMode`) is overridden; changing `auditLogMaxMB` alone no longer flips it. The JSON line shape is unchanged.

### Fixed

- **Write detection blind spots closed (self-execution gate).** Destructured or aliased `fs` imports (`const { writeFileSync } = require('fs')`, `import { writeFile } from 'fs'`, `fs.promises` aliases, rebound method aliases) count like the literal call; a regex literal no longer swallows a same-line write (`v.replace(/"/g, '')` followed by a real write is detected); `git commit` / `add` / `push` / `tag` count as shell writes (pathspec extraction for `add` / `rm` / `mv`, one unknown path for the rest); Python read-write `open` modes (`r+` and friends), `fs.writeSync` and `fs.openSync` + write pairs are mutation-classed; process-substitution redirects (`> >(tee …)`) count as unknown paths; `sed -i` / `perl -i` collect every file argument.
- **`[ROUTE]` values are free text again.** A value containing a bare `|` no longer fails parsing: the separator is preserved and segments that do not start with a known field name merge back into the previous field's value; a stray `key=value`-looking segment after a field merges into that value instead of being silently accepted as an unknown field. Space-prefixed field-shaped substrings inside a value (` output=`, ` form=`, ` scope=`) are no longer rejected as a bad separator; comma/semicolon/enum-connected fields (`,reason=` / `；理由=` / `、形态=`) are still caught. `write-scope` registration survives a bare `|` (the audit ledger keeps `dispatch.scopes`).
- **Audit rotation no longer loses records to a two-writer race.** Rotation re-reads the archive directory before renaming and skips — rather than overwrites — another writer's archive chain, with a takeover window for a dead writer's chain; blocked and failed rotations are counted in `auditWriteFailures` (visible via `GET /state`). The single-writer `current + 2` archive invariant holds again.
- **Slice placeholders only match whole values.** `write-scope=todo` is still a placeholder, but `todo/sub` is registered as a real scope and its conflict with `todo` is visible; a trailing note (`todo（只读）`) is still stripped before the match.
- **Session-state writes are safe under concurrency and honest about failures.** Transient write errors (`EACCES` / `EPERM` / `EBUSY`) are retried with short backoff (up to 3 attempts); non-transient failures return `false` with the store's last error instead of throwing. `set('__proto__', …)` is rejected at the set layer and returns `false`, so `POST /session` reports `ok:false` instead of pretending success, and hand-written state files with `__proto__` own-keys load into a null-prototype table without polluting prototypes.
- **UNC paths and absolute roots survive scope normalization.** `\\srv\share\x` no longer equals `srv/share/x`; drive roots (`g:/`) are kept distinct from relative directories.
- **`DSH_LEADER_MODELS` fallback strips paired quotes.** `"openai/gpt-5"` no longer leaks quotes into model ids; the YAML primary path is unchanged.
- **`runs.json` merges across instances.** Every write re-reads the file and unions rows it has never seen, so multiple mounted instances no longer erase each other's tracked runs on restart; archived or cleaned runs do not resurrect on the next write; rows without an id/runId are not re-merged.
- **`normalizeConfig` guardrails.** The three threshold keys are clamped to `selfExecRunThreshold` 1–10000, `selfExecRunWindowMinutes` 1–10080 and `auditLogMaxMB` 0.1–1024: type-legal but out-of-range values (such as `10001`, `1e21`, `0.05`, `20000`) fall back to their defaults with a visible, deduplicated warning (surfaced through the config-warning callback, same channel as degrade), while values ≤ 0 and other type-illegal values keep `normalizeConfig`'s existing silent fallback; the `PATCH /config` channel rejects the same ranges.

### Tests

- Full suite: 422 passing / 0 failing (pre-fix baseline 384). New coverage: `[ROUTE]` parsing (bare `|`, field-shaped substrings), self-execution detection (fs aliases, regex literals, git write subcommands, `sed -i`, process substitution, write-mode `open`), audit rotation races, session-state concurrency and prototype keys, slice placeholders, config guardrails, the leader gates (M9/M11/M22/M23), the delegation deny list and runs persistence.

## 0.5.9 (2026-12-14)

### Changed

- **OFF now really means off.** Every off session - including a factory-fresh one with no recorded toggle - is in self mode: the prompt carries the one-line self directive and, under `selfMode: enforce` (the default), dispatch calls are denied at the call level. The input-bar button is the delegation master switch: only ON allows dispatch. `selfMode: silent` keeps the old fully-silent behavior, and `advisory` injects the line without blocking.
### Tests

- Factory-off sessions now assert self-mode injection and dispatch denial; a globally-on session asserts no self mode.

## 0.5.8 (2026-12-14)

### Fixed

- **Legacy `spawn_teammate` rejoins the dispatch lists.** The official team dispatch tool was replaced in v0.2.1-rc.2 (`subagent` / `subagent_fork`), but old hosts and third-party plugins may still expose it. It is recognized again by `DISPATCH_PAYLOAD_TOOLS`, so a `run_code` payload calling `tools.spawn_teammate(...)` is classified as `dispatch`, self mode (`enforce`) denies it, and `isTeamToolName` / tool-set probing treat it as a team tool. The `agent_teams_*` prefix recognition is unchanged.
- **Team-retire archiving works on DSH 0.3.0.** 0.3.0 no longer has `agent_teams_remove_member`: a teammate is a continuable subagent entry. With `teamArchiveOnRetire=true`, a `subagent/end` whose parent root session is in team mode now archives that child immediately (`team-retire` audit row with `source: 'subagent-end'`, `stopActivity:false`) instead of doing nothing. Team mode reads the official `isEnabled` first and falls back to a cached `team/mode` session event (bounded map, cleared when the session is disposed). The legacy `agent_teams_remove_member` observer is kept for old hosts and third-party agent-teams plugins. Archiving stays best effort: a failure records `degraded`, and the normal auto-archive timer remains as a retry (a no-op once archived). The default remains `false`.

### Tests

- `spawn_teammate` coverage across the payload classifier, the self-mode deny list, `isTeamToolName` and tool-set probing.
- 0.3.0 team-retire integration cases: `team/mode` on plus subagent end archives exactly once (no double archive with `archiveOnComplete`); `teamArchiveOnRetire=false` and team mode off/unknown do not archive; the official `isEnabled` path archives without a `team/mode` event; the cached mode is cleared on session dispose; a failed archive records `degraded` and leaves the `subagent/end` accounting intact.

## 0.5.7 (2026-12-13)

### Changed

- **Adapted to DSH 0.3.0-rc.1.** `engines.dsh` widens to `>=0.2.2-rc.5 <0.3.0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0`. The 0.5.6 range rejected the very host it was written for: under node-semver rules a bare `<0.3.0` also excludes `0.3.0-rc.1` (and every `0.2.3-alpha.x`, contradicting the compat report), and hosts enforce `engines.dsh` before peer ranges, refusing out-of-range installs as `incompatible-version`.

### Added

- `compat/0.2.3-alpha` merged in: `lib/models-source.js` now reads `allowedRoutes()`/`defaultRoute()` when a host has dropped `current()`; `scripts/compat-check.mjs` (`npm run compat-check`) probes every depended-on host interface against a DSH source tree; 6 migration tests; `docs/COMPAT-0.2.3-ALPHA.md` lands on `main` with a 0.3.0-rc.1 addendum (0.5.6 docs cited it, but it was never committed).

### Verified

- Live on a 0.3.0-rc.1 desktop host: the plugin loads and `GET /dsh-leader/api/state` / `GET /dsh-leader/api/models` answer through the host service; the 0.3.0 breaking feed has the single rewind item this plugin never referenced; `npm test` 363/363.

## 0.5.6 (2026-12-13)

### Added

- **Host compatibility declaration.** `package.json` now carries an `engines.dsh` range of `>=0.2.2-rc.5 <0.3.0`, so a host that honors `engines.dsh` can refuse an out-of-range install. The range follows `docs/COMPAT-0.2.3-ALPHA.md`: no hard break through 0.2.3-alpha.4 (static verification only), and 0.3.0+ is deliberately excluded because it has not been smoke-tested. A short compatibility note is added to `README.md`, `README.zh.md` and both marketplace descriptions.

## 0.5.5 (2026-12-06)

### Fixed

- **README matches self mode.** The two summary lines no longer say every gate stops while a session is off; the explicit-off exception (the self-mode dispatch check) is named and linked to the Switch bullet. The `/leader status` example now carries `selfMode` and explains `lines:1` for an explicitly-off session. The HTTP table lists `selfMode` on both `/session` routes.
- **Dead helper removed.** `normalizeSelfMode` was unused and fell back to `silent` while the config default is `enforce`; `pickSelfMode` remains the only normalization path.

### Tests

- The amber dot is pinned in both directions: clears when the official switch turns on, returns when it turns off.
- A self-mode deny is pinned as not writing an audit row.

## 0.5.4 (2026-12-05)

### Changed

- **Turning a session off now takes the dispatch reins back.** Previously OFF meant only "the plugin is silent": the contract disappeared, but the conversation's own delegation habit (and the host's subagent tools) kept running, so the main agent could keep dispatching while the robot button showed OFF. An explicit per-session off (the robot button or `/leader off` with a session id) now records that intent and puts the session into **self mode**: the prompt carries a single line — "Leader mode is OFF for this session: do the work yourself. Do not dispatch subagents, team tasks, or ralph; no [ROUTE] header is needed." — and under the default `selfMode: enforce`, dispatch calls (`subagent` / `subagent_fork` / `subagent_omp`, team dispatch tools, `ralph`, and literal dispatch calls inside `run_code` payloads) are denied at the call level with a reason that points back to the toggle. This is a soft rejection, not a sandbox: tools stay visible, arguments are untouched, and `/leader on` restores the contract. Fresh sessions with no recorded off state keep the factory silence (no injection, no gate); `selfMode: 'advisory'` injects the line without blocking, and `selfMode: 'silent'` restores the old behavior.

### Added

- `selfMode` config key (`silent` / `advisory` / `enforce`, default `enforce`) with PATCH validation.
- `selfMode` on `GET` / `POST /dsh-leader/api/session` and `GET /dsh-leader/api/state`; the input-bar tooltip shows "Leader OFF · self mode" and a `data-dsh-leader-self-mode` attribute.
- **Composer hint card.** The official-teamwork hint above the robot button is now a compact caret popover centred on the button: a layered title and body, a dismiss control in the title row, and a persistent amber dot while the official switch is off. The dot re-reads `/session` on focus/visibility and every 5 s, so it clears when the switch is enabled and returns when it is disabled.

### Notes

- No change for sessions that were never explicitly turned off: the session-state file records an explicit off, and `/leader reset` clears it.
- Migration: to keep the old "OFF means the plugin is completely silent" behavior, set `selfMode: 'silent'` in `$DSH_HOME/dsh-leader/config.json` or PATCH `/config`.

## 0.5.3 (2026-12-04)

### Changed

- **Host connection-layer admission for HTTP writes.** Write routes (`POST` / `PATCH` / `PUT` / `DELETE` under `/dsh-leader/api/*`) now ask the host's `connection.requestRejection` first: a `401` or `403` verdict rejects the request before the existing guards or handler run. The service is optional — when the host has no `connection` service, no `requestRejection` method, or the call throws, the plugin fails open to the existing self-protection (loopback, method allowlist, JSON content-type, cross-site check, 64 KB body limit). `GET` stays open and never consults the host. The two READMEs, the market entry and this changelog carry the same wording.
- **Regression coverage.** New tests pin 403/401 rejection on all four write methods, pass-through on `undefined`, fail-open with no service / no method / a throwing hook, and `GET` staying outside the check.

## 0.5.2 (2026-12-02)

### Changed

- **Hard-evidence acceptance (contract §5/§7, both languages).** An acceptance verdict must be earned, not narrated: the acceptance subagent actually runs the acceptance command(s) and reports the triple `verdict=pass|fail｜command=what it ran｜output=key output lines or numbers`; "looks fine" is not a verdict. §5 now carries an explicit carve-out — read-only means never editing the deliverables or source files, while running verification commands (tests, builds, linters) is allowed and expected and their transient artifacts need no write-scope declaration. For non-runnable work (copy, design, prose) the acceptance declaration says so and the reviewer falls back to a read-through verdict with quoted lines. The contract stays honest about what the plugin can do: the triple is a convention the plugin cannot verify.
- **Layered evidence (contract §6, both languages).** Every dispatch prompt now carries the duty to tell the worker: long or detailed output goes to a file in the workspace, the report carries only the conclusion, the key numbers and the file path. Conclusions live in the conversation; evidence lives on disk, and self-checks are spot reads of the cited lines — never whole-file re-ingestion.
- Migration note: the packaged contract text is read hot, but a user override at `$DSH_HOME/dsh-leader/protocol.md` still wins — if you keep an override, merge these §5/§6/§7 changes by hand or delete the override to return to the packaged text.

### Added

- **Dispatch review line in `/leader status`.** "最近 N 次已结束派活平均 X 分钟、异常 M 次（未归档台账）" — recent finished dispatches for this session, average duration, abnormal count. Counting follows the audit-corrected rule: persisted rows from a previous process (no duration) and session-disposed ledger rows are excluded, matching the `abnormalEnds` caliber; the label is honest that auto-archive prunes the ledger after the reuse window.

### Fixed

- Removed a duplicated `idleSnapshot` definition introduced during the 0.5.1 batch (the second definition silently shadowed the first; behavior was unaffected, but the dead copy is gone).

## 0.5.1 (2026-12-02)

### Fixed

- **Slice registrations now widen with their owner.** A same-owner dispatch that declared a broader `write-scope` (first `src/a`, then `.`) used to be swallowed by the overlap check, leaving the registry holding only the old, smaller scope — a later owner could then claim `src/b` with no conflict (verified by reproduction). The merge now folds ancestor scopes: widening to `.` replaces `src/a`, widening to `src` folds `src/a/x` and `src/a/y`, and re-declaring a scope already covered stays idempotent. New regression tests cover both directions.
- **Escaping `..` segments no longer become the repository root.** `normalizeScope` previously folded `../x.js` into `x.js` and a bare `..` into `.` — an out-of-tree declaration silently became a whole-repo claim that blocked every later dispatch. Lexically escaping segments now normalize to the empty (invalid) scope, so the registry rejects the declaration with `invalid-scope` instead.
- `readBody` now destroys the request socket after rejecting an oversized body. Previously the unread remainder could pollute the next request on a keep-alive connection; the 400 response is still sent first.

### Added

- **Never-idle turn signal (replaces the removed watchdog).** The plugin has no message-injection channel, so a timer could never deliver its warning into the conversation; the system prompt `text` callback, however, runs on every model step — including the one a subagent completion wakes up. When a session has zero active subagents and its most recent `subagent/end` is within a 10-minute grace window, one line is appended to the contract tail: "All lanes have ended; re-examine the remaining work for dispatchable slices (§1b) before closing the turn." No timer, no injection service, and the line disappears as soon as the state no longer holds. `/leader status` shows the same verdict as a diagnostic line.
- **`GET /state?sessionId=…` now carries a `selfExec` snapshot** (calls, distinctPaths, dispatched, run-window counters, exemption state) from the already-implemented `runtime.selfExecStats`; without a sessionId the field is `null` instead of default-bucket data.

### Housekeeping

- Removed stray artifacts (`$null`, `verify-decs.err`, `verify-decv.err`) and taught `.gitignore` the patterns that produced them.

## 0.5.0 (2026-11-30)

### Changed

- **The contract now ships off.** `enabled` defaults to `false` in `lib/config.js` and `cordis.patch.yml`. Until a session is turned on, a fresh install injects no contract, runs no dispatch or self-execution gate, and keeps every automatic path silent: no lifecycle accounting, no subagent/session audit events, no automatic archiving, no startup idle sweep and no session-close archive. Turning on is a per-session action (the robot button in the input bar, or `/leader on`); explicit commands (`/leader close`, `/leader close --idle`, `/leader reset`) still work. The README (both languages), the market entry and this changelog state that default.
- **Local HTTP write endpoints are stricter.** `POST` / `PATCH` / `PUT` / `DELETE` under `/dsh-leader/api/*` now require `content-type: application/json` (anything else gets 415, which also forces a browser preflight). A browser write is rejected with 403 when `Sec-Fetch-Site` is present and is neither `same-origin` nor `none`; without that header an `Origin` must match `Host`. Requests with neither header — curl and local scripts — still pass, and `GET` stays open. A bodyless `DELETE` also needs the JSON content type.
- **The team-retire switch is now read at event time.** `teamArchiveOnRetire` no longer decides at apply whether the `tools/post-execute` and `session/event` observers exist: both are always registered and each callback checks the live config, so flipping the switch in `$DSH_HOME/dsh-leader/config.json` takes effect on the next event instead of needing a host restart. While the switch is off the callbacks return before doing any work, so the default stays zero-side-effect.

### Added

- **A dedicated limit for dispatch bodies.** A dispatch `prompt` is capped at 20,000 characters (`MAX_PROMPT_CHARS`); a longer one is rejected before the `[ROUTE]` header is parsed, with reason `prompt-too-long`, an error that states the actual length, and a deny text that no longer claims the header is missing. Split the work into several dispatches — editing the header will not get it through.
- Turning a session on from the input-bar robot button while the official "Enable agent teamwork" switch is off now shows a dismissible hint above the button: turn the official switch on for full permissions.
- `GET` and `POST /dsh-leader/api/session` now also return a read-only `teamMode` (`true` / `false`, or `null` when the host service or root agent is unreadable), so the client can decide whether to show that hint. The plugin calls `isEnabled` only and never calls `setEnabled`.

### Fixed

- **Slice registrations no longer outlive their runs.** A run's owner registration is released at `subagent/end` (including abnormal and interrupted ends), session close clears that session's registrations, and stale entries expire by TTL, so a crashed or never-ended dispatch cannot hold a scope forever. `/leader reset --scopes` clears slice registrations only, leaving switches and session state untouched.

### Removed

- The two-way sync / mirror of the official team switch, the audit events that recorded it, and the polling loop that drove it. The plugin is now strictly read-only toward that switch: `teamNotice` and the `teamMode` field are both reads.
- **watchdog silent timer**: the timer, its `watchdog.enabled` / `watchdog.silentMinutes` config keys, the `watchdogAlerts` / `watchdogAlarmed` / `lastActivityAt` state fields, the `watchdog` audit event, and every documentation reference are gone.

## 0.4.4 (2026-11-29)

### Fixed

- Pinned the npm package's `readme` field to the full English `README.md`. The field was previously absent, so npm's `PackageJson.prepare()` discovery matched `README.zh.md` through the `README.*` glob and the npmjs page rendered the Chinese document. Registry metadata now carries the English text; both `README.md` and `README.zh.md` remain in the tarball. Documentation-only fix; no functional changes.

## 0.4.3 (2026-11-29)

### Fixed

- Stripped the Chinese route field names (`形态` / `理由` / `写入范围` / `产出` / `验收`) from the `[ROUTE]` header in the English `README.md`, so the README snapshot displayed on npmjs matches the English contract in `protocol.default.md` and the GitHub README. Documentation-only fix; no functional changes.

## 0.4.2 (2026-11-28)

### Added

- Settings page has an "Input-bar Toggle Visibility" card with a `showInputToggle` switch (PATCH `/dsh-leader/api/config`, default `true`). It only controls whether the robot button injected into `conversation.input.left` is rendered; it does **not** enable or disable the plugin. Clicking that button still toggles plugin orchestration for the session through `POST /api/session`.
- Enlarged the input-bar robot icon from 14×14 to 18×18 and the button from 26×26 to 28×28; the `0 0 16 16` viewBox is unchanged, so the icon scales up proportionally.

## 0.4.1 (2026-11-28)

### Fixed

- `[ROUTE]` / `[SLICE-n]` field names were language-locked to Chinese (`形态` / `理由` / `写入范围` / `产出` / `验收`) while the English contract (`protocol.default.md`) declares `form` / `reason` / `write-scope` / `output` / `acceptance`; dispatch headers written from the English contract were rejected as "missing fields". The parser now accepts both spellings and normalizes them to the same keys (`owner` / `scope` / `model` / `effort` are language-neutral and unchanged). Mixed-language headers pass, required-field checks stay strict, and duplicate declarations are still rejected. Patch release: 0.4.1.

## 0.4.0 (2026-11-28)

### Added

- Subagent settings guide card (first card on the plugin detail section): one read-only card explains that subagent recursion depth, concurrency and allowed models are configured in DSH's official Subagent page, adds a parallel cost / token and subscription-plan quota reminder, and offers an Open Plugins button that opens the official Subagent page directly when the host's internal navigation is available and falls back to the Plugins panel otherwise. When no navigation service is available, the button hides itself and only the written guidance remains.

### Changed

- Settings surface refactor: removed the read-only status card with its corner Refresh button, removed the `settings.section` registration and navigation icon, and kept only `plugins.detail.section`; added a gate strictness card (one knob for all four gates) and a subagent archive card. This entry supersedes the 0.3.0 descriptions of the status card / Refresh / detail page staying status-only.
- Removed the plugin-side concurrency slider (`concurrencyLimit`), the dispatch cap gate (`dispatchCapGate` / `dispatchCapMode`), the default-model takeover chain (`dispatchModel` / `dispatchEffort` / `dispatchModelRequired`) and the orphaned keys (`parallelFirst` / `sliceGroupSize` / `maxActiveSubagents`). The role-setting design is retired; the slicing contract text is kept.

### Kept

- `routeModelCheck` still reconciles the model/effort declared in `[ROUTE]` headers against each dispatch (`off` / `audit` / `enforce`).

## 0.3.0 (2026-11-28)

### Added

- Gate and dispatch stats on `/state`. `stats` now carries `dispatchCount` (dispatch calls that entered the `[ROUTE]` decision chain, including `route-gate` / `model-check` denials), `deniesByGate` (always the same four keys: `route-gate`, `slice-conflict`, `self-execution`, `model-check`), `subagentEnds` and `avgSubagentMs` (`null` until a subagent actually ends), next to `activeCount`. Everything is process memory: nothing is replayed from `audit.jsonl`, and a restart starts from zero.
- Window headroom in deny reasons. A `selfExecReadRun` rejection now states how many run actions the current window has allowed (`X/Y`) and, when the earliest allowed call is known, roughly how many minutes remain before a slot frees; the decision itself does not change.
- Self-execution classifier snapshot test. `test/self-exec.snapshot.test.mjs` classifies 48 samples against a golden file that locks only `classification`, `pathsCount` and `reasonKind`; path text is deliberately not in the snapshot, and drift fails with a diff table. Per-category minimums keep a deleted sample from silently shrinking the snapshot.
- `docs/DESIGN-ADAPTER.md`: inventory of every DSH host surface dsh-leader couples to (prompt section, dispatch tool names, classification tables, both tool hooks, subagent lifecycle, team events and tools, archive service, HTTP API) with the symptom to check when an upgrade changes one.
- `docs/PRECONDITION-SCOPE-RECONCILIATION.md`: why plan A (reconciling declared write scopes against a host write manifest / diff) is not implemented — DSH `0.2.2-rc.5` exposes no such API — and the conditions that would revive it.
- `docs/STATS.md`: field-by-field semantics of `/state.stats`, the four deny keys, and the process-local boundaries.

### Changed

- Self-execution gate v2.2. Classification handles direct dispatch and read calls first; otherwise `mutation` outranks a v2.2 literal-payload dispatch, which outranks `run`. A `run_code` / `code` / `python` / `node` payload that actually calls a dispatch tool (`tools.subagent(...)`, the `tools.agent_teams_*` dispatch family, `tools.team_task_create`, `tools.ralph`) is classified as `dispatch`: not counted, never blocked, outside the run window. A payload that also writes still counts as `mutation`, and a name that only appears in a string or a comment does not qualify. This removes the deadlock where a full run window blocked the only way to dispatch; the classification itself grants no exemption.
- After a `selfExecRun` or `selfExecMutation` rejection the contract now asks for an immediate real dispatch instead of retrying the same call, waiting for the window to expire, or resetting the gate. When the dispatch goes through `run_code`, the code must execute a literal dispatch-tool call rather than mention one.
- Settings page: the read-only status card gained a corner **Refresh** button (one more read-only `GET /state`, silent on failure, no polling). The second card on the settings page is a guide pointing to the official Subagent page; the plugin detail page stays status-only (superseded in 0.4.0, see Changed above).
- Archiving: automatic timers now call `archiveSession` with `stopActivity:false`, so the plugin never asks the host to stop activity behind the user's back; manual `/leader close` keeps `stopActivity:true`. Concurrent archives for one child id share a single host call.
- The `activeCount` reported by `/leader status` and `GET /state` is now tracked per parent session, so each session sees its own live direct subagents (a process-wide total remains only for the audit trail).
- The `runs.json` ledger writes every tracked run that has a session id; the fixed 50-row truncation is gone, so the startup idle sweep sees the full set of tracked subagents.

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
