# dsh-leader × DSH 0.2.3-alpha compatibility report

Status: analysis complete for 0.2.3-alpha.4 (published on npm). Plugin code changes since the report (models-source fallback) shipped in 0.5.7; see the 0.3.0-rc.1 addendum at the end.
Plugin version analysed: dsh-leader 0.5.5 (G:\dsh-leader).
Baseline used for comparison: @deepseek-ai/dsh 0.2.2-rc.5 (the version installed in the desktop runtime, per
`runtime.json` desktopVersion 0.2.2-rc.5).

## 1. Conclusion

**Compatible with no known hard break (BREAK: 0).** Under 0.2.3-alpha.4 the plugin's host contract still
compiles against the same APIs: the four lifecycle events, the two tool-pipeline events, `session/event`,
`systemPrompt.section()`, `agentTeams.isEnabled`, `workspaceRegistry.archiveSession`, `commands.register`,
`webServer.register`, the `llm` query methods, the `DSH_HOME` convention, cordis `inject()/get()`, and the two
client slots are all unchanged. Six items are graded RISK (non-public surface, client runtime, or missing
version gate); they degrade gracefully or need verification in a live 0.2.3 host, but none was proven to throw.

## 2. Sources and credibility

| Source | Result |
| --- | --- |
| npm registry `@deepseek-ai/dsh` dist-tags | `{"next":"0.2.2-rc.5","latest":"0.2.2-rc.5","alpha":"0.2.3-alpha.4"}` - **0.2.3-alpha.4 exists and was downloaded** |
| npm main tarball 0.2.3-alpha.4 | downloaded and unpacked; ships `src/`, `lib/` and the full `docs/` tree including `docs/upgrade-guide/` |
| npm sub-packages at 0.2.3-alpha.4 | downloaded and compared: dsh-tools, dsh-subagent, dsh-session, dsh-agent, dsh-agent-loop, dsh-agent-team, dsh-agent-default-model, dsh-agent-instructions, dsh-api-gateway, dsh-commands, dsh-web-app, dsh-workspace, dsh-client-connection, dsh-client-ui-plugin-manager, dsh-client-ui-subagent, dsh-cordis-client-runner, dsh-home-paths, dsh-llm, dsh-subagent, dsh-tool-subagent, dsh-system-prompt, dsh-host-webserver, dsh-client-ui-slots, cordis |
| Same packages at 0.2.2-rc.5 | downloaded from npm as the baseline (NOT the app.asar; the local asar index predates 0.2.2-rc.5 and disagrees with the published package for at least `dsh-client-connection`) |
| Local DSH source checkout `G:\dsh-harness` | @deepseek-ai/dsh-root **0.2.2-rc.3** - used only for package-name mapping, not as the baseline |
| Official upgrade guides | `docs/upgrade-guide/v0.2.3-alpha.1..3/*` in the alpha tarball (authoritative breaking-change feed) |
| Not found / not available | No DSH CHANGELOG file ships in the package; there is no public source repository to diff against; a full 0.2.3-alpha.4 host could not be assembled in this session (see §6). Nothing in this report invents 0.2.3 API details. |

All temporary evidence lives in `C:\Users\MYCAIGC\tmp\dsh-compat-023\` (alpha/ and base/ unpacked packages,
main-alpha/ and main-base/ docs, smoke/ with the alpha cordis smoke).

## 3. Dependency surface

Grades: **BREAK** = 0.2.3 changed/removed it and the plugin fails; **RISK** = depends on non-public surface,
an implementation detail, or an unverified runtime; **OK** = stable public interface, unchanged.

| # | Interface | dsh-leader evidence | Host evidence (0.2.2-rc.5 -> 0.2.3-alpha.4) | Grade |
| --- | --- | --- | --- | --- |
| 1 | `tools/pre-execute` waterfall | index.js:3065 | dsh-tools/src/events.ts:18 both sides, signature identical `(exec: ToolExecution, next() => Promise<PreToolDecision>)` | OK |
| 2 | `tools/post-execute` waterfall | index.js:3098 | dsh-tools/src/events.ts:41 both sides, identical | OK |
| 3 | `subagent/start` payload | index.js:3073 | dsh-subagent/src/types.ts: SubagentRunInfo base:95 = alpha:103; fields runId/provider/parentSessionId/id/local identical | OK |
| 4 | `subagent/end` payload | index.js:3081 | SubagentRunEndInfo base:115 = alpha:123; adds nothing, removes nothing | OK |
| 5 | `session/disposed` | index.js:3089 | dsh-session/src/index.ts base:65 = alpha:61 `(session: Session) => void` | OK |
| 6 | `session/event` | index.js:3107 | dsh-session/src/index.ts base:79 = alpha:75 `(session, event: SessionEvent)` | OK |
| 7 | `systemPrompt.section({name, order, interpolate, text})` | index.js:2918-2923 | dsh-system-prompt/src/index.ts: PromptSection base:53 = alpha:65 (name/order/text/interpolate all kept, retirement/replacement added optional); section() base:485 = alpha:547 | OK (note: text is trimmed since 0.2.2-rc.5) |
| 8 | `agentTeams.isEnabled(caller)` | lib/team-availability.js:61, index.js:2951 | dsh-agent-team/src/index.ts:94 identical on both sides | OK |
| 9 | `workspaceRegistry.archiveSession(id, {stopActivity})` | index.js:3058 | dsh-workspace/src/index.ts base:381 = alpha:468, same signature and semantics | OK |
| 10 | `commands.register()` + `CommandResult` | index.js:3045 | dsh-commands/src/types.ts:34 identical; registry register() base:285 = alpha:285 | OK |
| 11 | `webServer.register({kind, path, handler})` | index.js:3026, lib/http-api.js:7 | dsh-host-webserver/src/index.ts base:445 = alpha:520, same signature | OK |
| 12 | `llm.listProviders()/listModels()/resolveModelInfo()` | index.js:2455, lib/effort-catalog.js:5-7 | dsh-llm/src/index.ts base:498 = alpha:465, base:775 = alpha:755 | OK |
| 13 | `$DSH_HOME` / `~/.dsh` | index.js:110, lib/audit.js:32, lib/session-state.js:19, lib/runtime-config.js:49 | dsh-home-paths/src/index.ts identical: `DSH_HOME_ENV = 'DSH_HOME'`, `DSH_HOME_DIR_NAME = '.dsh'` | OK |
| 14 | cordis `ctx.inject(deps, cb)`, `ctx.get(name, strict)`, `ctx.effect`, `ctx.on` | index.js:2951-3115 | cordis 4.1.0 -> 4.2.0-alpha.3: registry.ts:176 `inject` and reflect.ts base:247 = alpha:280 `get` unchanged | OK |
| 15 | Client slot `plugins.detail.section` | client.js:976 | dsh-client-ui-plugin-manager/src/client/slot-contract.ts base:185 = alpha:198, same list/root contract | OK |
| 16 | Client slot `conversation.input.left` | client.js:970 | dsh-cordis-client-runner/src/client/slot-catalog.ts base:1479 = alpha:1830, same entry | OK |
| 17 | `ToolExecution.name/arguments/agent` (self-exec gate reads these) | lib/self-exec.js (classification), index.js:3065 | dsh-tools/src/contracts.ts ToolExecutionInput base:175 = alpha:249; `name`, `arguments`, `agent` unchanged; alpha ADDS optional `definition`, `environment` and renames `toolSet` to `toolStep` (plugin does not read either) | OK |
| 18 | `subagentModelSelection` service | index.js:2489, lib/models-source.js:459 `service.current()`, :474 `service.config` | dsh-tool-subagent: the service still exists, but `current()` was removed in alpha (base model-selection-settings.ts:82 private `current()`); alpha adds public `allowedRoutes()` (:52) and `defaultRoute()` (:67) | RISK |
| 19 | `connection.requestRejection` (optional admission check) | index.js:2968-3008 | Removed from the connection service in 0.2.2-rc.2 (official guide `v0.2.2-rc.2/connection-page-peer`); absent in both 0.2.2-rc.5 and 0.2.3-alpha.4 | OK (guarded no-op) |
| 20 | Client module `@deepseek-ai/dsh-client-ui-slots` via `dsh.client.inject` | package.json:38-44 | In 0.2.3-alpha.2 the package became an `immediately: true` dynamic plugin; the root export in Node is now an empty Host entry and the browser values live at `/client`. The official guide states a compatibility commitment: `require('<package>')` still returns the `/client` exports in the browser | RISK (low) |
| 21 | React runtime for the client half | client.js:20 `require("react")` | 0.2.3-alpha.2 moves the Web/Desktop shells to React 19.3. Grep found no removed API in client.js (`ReactDOM.render`, `findDOMNode`, `defaultProps`, `propTypes`, string refs, legacy context) | RISK (low, not runtime-verified) |
| 22 | Plugin manifest version gate | package.json:46-48 only `engines.node: ">=22"`; no `engines.dsh`, no peerDependencies on `@deepseek-ai/dsh` | Since 0.2.1-alpha.3 DSH reads `engines.dsh` first and falls back to DSH peer dependencies; with neither, nothing refuses an incompatible host | RISK |
| 23 | `profileContext` service | index.js:2443 | Not present in any published package downloaded for either version; source unknown, access is optional/guarded | RISK (unverifiable) |
| 24 | Host Node requirement | package.json:47 `>=22` | 0.2.3-alpha.4 `engines.node` = `^24.22.3 || >=26.13.1`; this dev box has Node 24.15.0 and the installed desktop runtime ships 24.21.0 | RISK (deployment, not plugin break) |
| 25 | `ctx.emit()` error isolation and listener removal during dispatch | plugin disposes listeners in its `ctx.effect` cleanups | 0.2.3-alpha.3 guides: `ctx.emit` now aggregates synchronous listener errors and logs rejected promises; a listener removed mid-dispatch no longer runs | RISK (low) |

No dependency on DSH internal file layouts or bundled artefact paths was found beyond `$DSH_HOME` (a documented
convention) and the optional `connection`/`profileContext` lookups.

## 4. Fix list by priority

No BREAK item exists, so this is a hardening list, in priority order.

1. **Add a host version gate (RISK #22).** In `package.json` add `"engines": { "dsh": ">=0.2.2-rc.5 <0.3.0" }` (or a
   peerDependency on `@deepseek-ai/dsh`) once the supported range is decided. Verify: `dsh plugin --profile <p> add`
   refuses an out-of-range host and accepts an in-range one. Do not use `workspace:` inside `engines.dsh`.
2. **Migrate the model list source (RISK #18).** In `lib/models-source.js:459` prefer
   `service.allowedRoutes()` / `service.defaultRoute()` when they exist, keep `service.current()` as a legacy
   fallback, and keep the `service.config` read. Verify: on a host with subagent model selection enabled,
   `GET /dsh-leader/api/models` still lists the allowed models; on a host without it, the response is `degraded`.
3. **Pin the client specifier (RISK #20).** Keep `@deepseek-ai/dsh-client-ui-slots` in `dsh.client.inject` for now
   (the compatibility commitment covers it) but plan to add `@deepseek-ai/dsh-client-ui-slots/client` when the
   root exports are reduced. Verify: open the Web GUI on 0.2.3-alpha, confirm the robot button and the plugin
   detail section render.
4. **React 19 pass (RISK #21).** Run `client.js` in a React 19.3 shell and check the two slots; remove any
   `useRef()` without an argument, `defaultProps`/`propTypes` on function components, or string refs if a
   typecheck is ever added. Verify: no console error, both slots interactive.
5. **Verify `profileContext` (RISK #23).** Determine which package provides it in 0.2.3-alpha; if it disappeared,
   the feature that reads it should report `degraded` rather than silently fall back.
6. **Node baseline (RISK #24).** Document that DSH 0.2.3-alpha needs Node ^24.22.3 (or >=26.13); the plugin's own
   `>=22` stays valid but is not sufficient to run the host.

## 5. Long-term watch plan

Goal: detect a new upstream version within a day and decide within an hour whether the plugin needs a release.

**A. Automated detection (suggested daily cron, ~1 min).**
1. Poll dist-tags: `curl -s https://registry.npmjs.org/-/package/@deepseek-ai/dsh/dist-tags`. Compare
   `latest`/`next`/`alpha` with `docs/compat-baseline.json` (store the last checked version + date).
2. Also poll the plugin market listing for dsh-leader to catch host-side market changes.
3. On change: download the new `@deepseek-ai/dsh` tarball to
   `C:\Users\MYCAIGC\tmp\dsh-compat-<version>\`, unpack, and diff `docs/upgrade-guide/` against the previous
   version. Every new `upgrade-guide/v<ver>/<topic>/guide.md` is a breaking-change note; grep its body for the
   interface names in §3 (`systemPrompt`, `tools/pre-execute`, `subagent/start`, `session/disposed`,
   `agentTeams`, `workspaceRegistry`, `commands`, `webServer`, `connection`, `slots`, `react`).
4. Post a one-line summary (new version + number of new guides + any guide matching the watch list).

**B. Adaptation SOP when a new version appears.**
1. Download and unpack the new `@deepseek-ai/dsh` and the sub-packages in §3 at the new version; keep the
   previous version as the baseline.
2. Re-run the §3 comparison (signature grep on both sides) - the smoke script
   `C:\Users\MYCAIGC\tmp\dsh-compat-023\smoke\smoke-alpha.mjs` is the template: install the new cordis, stub
   `systemPrompt/commands/webServer`, apply the plugin, assert section + six listeners + a deny decision.
3. `cd G:\dsh-leader && npm test` must stay 357/357 green.
4. Install the new host in a throwaway profile with the plugin linked (`"dsh-leader": "link:G:/dsh-leader"` in the
   profile package.json + `dsh.profile.bundles`), open a root session, run `/leader status`, toggle the plugin on,
   dispatch one subagent without a `[ROUTE]` header (must be denied under enforce), and check the two client slots.
5. Walk §3 item by item; anything new that is not OK goes into this file with a grade and an owner.
6. Bump the plugin patch version, update CHANGELOG.md + CHANGELOG.zh.md (English first), and publish only with
   Boss's explicit approval.

**C. Trigger for the "first-time push".** A new DSH version is worth a plugin release when any of:
- a §3 item changes from OK to RISK/BREAK;
- a new upgrade guide mentions one of the watch-list interface names;
- the live smoke in step B4 fails;
- the host's Node or React requirement moves past what the plugin declares.
Cosmetic upstream changes (new docs, new tools unrelated to the plugin) do not trigger a release; record them in
this file instead.

## 6. Measured vs inferred

**Actually run in this session**
- npm dist-tags query and tarball download/unpack for 0.2.2-rc.5 and 0.2.3-alpha.4 (main package + 23
  sub-packages + cordis 4.1.0/4.2.0-alpha.3).
- Source diff of every package listed in §2 (file lists and targeted declaration diffs).
- `cd G:\dsh-leader && npm test` on Node v24.15.0: **357 tests, 357 pass, 0 fail** (exit 0).
- Smoke with the **real alpha cordis 4.2.0-alpha.3** (installed from npm) and alpha-shaped stub services:
  `APPLY_OK`, section registered as `{name:"dsh-leader:protocol", order:8000, interpolate:false, text:function}`,
  listeners `["tools/pre-execute","subagent/start","subagent/end","session/disposed","tools/post-execute","session/event"]`,
  a `subagent` call without a `[ROUTE]` header returned `{kind:"deny", reason:"leader 驳回：派活 prompt 缺少合法的 [ROUTE] 声明头…"}`,
  lifecycle events did not throw, `DISPOSE_OK`.

**Inferred, not run**
- A full DSH 0.2.3-alpha.4 host was not assembled (it needs ~150 packages, a profile, and Node >=24.22.3); the
  smoke therefore proves compatibility with the alpha cordis and the alpha type shapes, not with the running host.
- The client half was not rendered in a React 19.3 browser; React 19 compatibility is a grep-based judgement.
- `subagentModelSelection.current()` removal is read from the alpha source; its runtime effect on
  `/dsh-leader/api/models` was not observed on a live alpha host.
- `profileContext` provenance is unknown because the package that provides it was not identified.
## 7. Prepared fix on `compat/0.2.3-alpha` (not released)

Status: prepared as a backup, not merged, not pushed, not published (Boss, 2026-12-06: 「可以做 做好不用发布 备着就行了」).
Worktree: `G:\dsh-leader-compat-worktree`, branch `compat/0.2.3-alpha`, forked from `1c22ab3`.

- `lib/models-source.js` `hostSetting()`: the host service is now probed for `allowedRoutes()` as well. 0.2.3-alpha
  removed `current()` and exposes `allowedRoutes()` / `defaultRoute()` instead. `allowedRoutes()` returns
  `undefined` when the setting is disabled (falls through to the direct config read so `allowedModels` stays
  visible for reference), throws when enabled but empty/invalid (same fallback as before), and `defaultRoute()`
  is hoisted to the front of the list because the old code treats the first entry as the default. When both APIs
  exist, `current()` still wins, so older hosts are unaffected.
- `package.json`: `engines.dsh` declared as `>=0.2.2-rc.5 <0.3.0` (a proposal; it has not been validated against
  a real 0.2.3 host, and the alpha may still move).
- `index.js`: the `connection.requestRejection` call site is annotated as a guarded no-op since 0.2.2-rc.2.
- `scripts/compat-check.mjs` + `npm run compat-check`: regression bench that probes every host interface the
  plugin depends on against a DSH source tree (default `G:\dsh-harness`; override with `--dsh <path>` or
  `DSH_COMPAT_ROOT`). Against the 0.5.5 checkout it discovers 382 `@deepseek-ai` packages and reports 16/16
  probes OK, including a NOTE that `subagentModelSelection` currently exposes both the modern and the legacy API.
- `test/models-source-compat.test.mjs`: 6 tests for the migration branch (legacy `current()`, modern
  `allowedRoutes()` with `defaultRoute()` ordering, a default route outside the list, throw fallback, `undefined`
  fallback, unavailable).
- `npm test` on the branch: **363 tests, 363 pass** (Node 24.15.0).

Remaining before this branch could ship: assemble a real 0.2.3 host (Node >= 24.22.3), run the client half in a
React 19.3 browser, and re-run `npm run compat-check` against the final rc/beta tree.

## Addendum — 0.3.0-rc.1 (2026-12-13)

`@deepseek-ai/dsh` 0.3.0-rc.1 is on npm (`next` tag; `latest` is still 0.2.2-rc.5). Evidence collected for dsh-leader 0.5.7:

- Breaking feed: the packaged `docs/upgrade-guide/` lists exactly one item in the v0.3.0 section — removal of
  `@deepseek-ai/dsh-client-ui-rewind` (its `ctx.rewind` service, `rewind` Remote and retract control). dsh-leader
  references `rewind` nowhere; `@deepseek-ai/dsh-client-ui-slots` still exists at 0.3.0-rc.1.
- Enforcement is real: the same guide tree (v0.2.1-alpha.3 entry) documents that install and profile boot read
  `engines.dsh` **before** DSH peer ranges and refuse out-of-range plugins as `incompatible-version`.
- semver trap confirmed by node-semver CLI: `>=0.2.2-rc.5 <0.3.0` matches only `0.2.2-rc.5` and rejects
  `0.2.3-alpha.4`, `0.3.0-alpha.1`, `0.3.0-rc.1`, `0.3.0`. 0.5.7 ships
  `>=0.2.2-rc.5 <0.3.0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0`: admits 0.2.2-rc.5 / 0.2.3-alpha.4 / 0.3.0-rc.1 / 0.3.0 / 0.3.1, refuses 0.2.2-rc.4 and 0.4.0.
- Live smoke (desktop host whose app.asar reports `@deepseek-ai/dsh` 0.3.0-rc.1, 2026-12-13): dsh-leader loads as a
  profile bundle; `GET /dsh-leader/api/state` returns 200 with config and session counters; `GET /dsh-leader/api/models`
  returns 200 with `source=host-service` (`current()` still present at rc.1). Still unproven on 0.3.0: dispatch gate
  with the contract enabled, and the client UI cards in a live browser.
- Before widening past `<0.4.0`: re-run `npm run compat-check` against the final 0.3.0 GA tree.
## Addendum — 0.3.0-rc.2 / rc.3 (2026-12-16)

dsh-leader 0.6.2 compatibility close-out for the 0.3.0 rc line. No rc.1 → rc.2 addendum was written before; this section closes both rc.2 and rc.3.

- Host versions on this machine: `D:\DeepSeek Harness\resources\app.asar` reports `@deepseek-ai/dsh` / `@deepseek-ai/dsh-desktop-runtime` **0.3.0-rc.2** (exe FileVersion 0.3.0-rc.2, 2026-12-16); npm `@deepseek-ai/dsh` dist-tags `latest`/`next` = **0.3.0-rc.3** (2026-12-16).
- Upgrade notes: the rc.3 package `docs/upgrade-guide/README.md` lists four items under v0.3.0-rc.2 (Chat preset tool set / working-directory context; Computer Use default-enabled; built-in computer-use skill offered by default; old CUA build-output cleanup). The rc.2 package lists only the CUA build-output cleanup item there. None touch dsh-leader's surfaces (systemPrompt.section, tools/pre-execute, subagent events, session events, commands, webServer, llm, slots). `engines.dsh` already admits both: `>=0.3.0-rc.1 <0.4.0`.
- Host semantics verified unchanged in both rc.2 and rc.3 packages: `wait_agent` watches only `agent.inbox.nextStep`; subagent settlement is delivered via `sendWaking(parent, message, parent.status === 'idle' ? 'queue' : 'steer')` (an idle parent is woken with the settlement notice; a running parent gets it as steering input). The 0.6.2 leader contract therefore forbids `wait_agent` / blocking waits and ends the turn when no dispatchable slice remains.
- Static compatibility: freshly installed npm trees for both `@deepseek-ai/dsh@0.3.0-rc.2` and `@deepseek-ai/dsh@0.3.0-rc.3` (663 packages each; 388 `@deepseek-ai/*` packages each) — `node scripts/compat-check.mjs --dsh <tree>` returns **PASS** on both: 18 OK probes, 1 NOTE (`subagentModelSelection` modern API present, legacy absent). Two probes were added in 0.6.2: `subagent settlement wake (idle=queue / running=steer)` in `@deepseek-ai/dsh-subagent`, and `wait_agent inbox semantics` in `@deepseek-ai/dsh-tool-subagent-control`.
- Live host: the bundled desktop runtime still reported 0.3.0-rc.2 on 2026-12-16; dsh-leader 0.6.1 was installed there and Boss-exercised (star toggle, full-window overlays, crown chime / singing bowl sounds, light-mode theme-aware bubble after the fix). No running 0.3.0-rc.3 desktop host was available here, so rc.3 evidence is static only. Live smoke of the dispatch gate with the contract enabled on 0.3.0 still has not been performed.
