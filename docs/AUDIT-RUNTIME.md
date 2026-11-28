# Runtime audit

Date: 2026-11-27. Scope: runtime gate, self-execution classification, subagent lifecycle/archive, persistence, runtime configuration, HTTP API, and related tests.

Verdict: FAIL. One high-severity in-flight archive race remains; E1-E5 and E7 passed post-repair spot-checks.

## Errors / 错误

- **E1 — High, resolved in current tree: dispatch detection accepted property references.** Before repair, DISPATCH_DOT_RE had no call-parenthesis check (lib/self-exec.js:858-862, 887-890); “const unused = tools.subagent; console.log(1)” classified as dispatch and passed preExecute at a full run window (index.js:1359-1363). Post-repair probe classifies it as run and preExecute denies it at runInWindow=2. 中文：该绕过已修，裸函数引用现在按 run 处理并在满窗时拒绝。
- **E2 — High, resolved in current tree: dynamic eval hid file writes.** Before repair, scanCode masked string contents and codeWriteAnalysis only scanned that view (lib/self-exec.js:550-633, 839-846). The probe executed an eval fs.writeFileSync under C:/Users/MYCAIGC/tmp. Post-repair it classifies as mutation with an unknown path, so it reaches the mutation gate. 中文：eval 写盘漏判已修，现在按未知路径变更处理。
- **E3 — Medium, resolved in current tree: harmless writeFile declarations were false positives.** Before repair, BARE_WRITE_RE matched a function declaration as a destructured fs call (lib/self-exec.js:152-153, 774-819). “function writeFile(path) { return path }” classified as mutation; post-repair it classifies as run. 中文：同名普通函数误判已修。
- **E4 — Medium, resolved in current tree: UNC and root-relative Windows paths collapsed.** Before repair, normalizeMutationPath gave both “\\server\share\file.txt” and “/server/share/file.txt” the key “/server/share/file.txt” (lib/self-exec.js:325-335, 354-381). Post-repair probe returns “//server/share/file.txt” versus “/server/share/file.txt”. 中文：UNC 根路径归一冲突已修。
- **E5 — Medium, resolved in current tree: duplicate end events corrupted activeCount.** Before repair, onSubagentEnd decremented activeCount before matching a live run (index.js:1041-1063); duplicate end for child A changed the count from 1 to 0 while B remained live. Post-repair it remains 1 (trackedRuns=2). 中文：重复 end 误减计数已修。
- **E6 — High, still reproducible after repair: an in-flight auto-archive can archive a restarted child.** Timer callbacks now check run generation before starting (index.js:860-883), but archiveChild/runArchiveAttempt still key the in-flight operation by childId and later drop runs by that ID (index.js:804-858). A probe blocked the old archiveSession call, started a new run with the same ID, then released it. The call still carried stopActivity:true and left activeCount=1/trackedRuns=0. The fake service confirms the stale call and ledger deletion; the host-side stop effect remains untested. 中文：旧归档请求已进入宿主后，同 ID 新一轮启动仍会被旧请求清账。
- **E7 — Medium, resolved for runtime visibility: append failures were not exposed.** Before repair, record swallowed append errors (index.js:466-474). The audit library now increments an independent counter (lib/audit.js:24-29, 96-114), and /state exposes it (lib/http-api.js:212, 233). A probe observed counter 0→1 and HTTP 200 with auditCounts.auditWriteFailures=1. The failed sink still has zero readable rows; runtime degradedCount remains 0. 中文：失败计数现可从 /state 查询，失败记录本身不会写入故障中的审计文件。

## Warnings / 警告

- The archive race used a fake workspaceRegistry; the actual host response to stopActivity:true was not exercised. Interruption of the restarted run is a high-risk implication, not a reproduced host-side effect.
- Parallel repairs changed the dirty working tree during the audit. E1-E5 and E7 passed the focused post-repair probes; E6 remains open.
- No live host webServer inject/register path was exercised. Package tests passed; actual host transport remains unverified.

## Evidence / 证据

- Requested v2.2 case: with two run actions already recorded, literal tools.subagent(...) and tools.agent_teams_create(...) calls both returned allow; runInWindow stayed 2, dispatched rose to 2, and exempt stayed false.
- Ten boundary probes ran from C:/Users/MYCAIGC/tmp/dsh-leader-runtime-probes-1795784143541-159806956.mjs; data stayed under C:/Users/MYCAIGC/tmp/dsh-leader-runtime-probe-data-1795784143541-159806956/. Audit-health probe: C:/Users/MYCAIGC/tmp/dsh-leader-audit-health-1795785323196-47121929.mjs. Recovery probe: C:/Users/MYCAIGC/tmp/dsh-leader-recovery-e2e-1795785975834-537075950.mjs. No product code was changed by the auditor.
- Startup scan probe passed: one stale persisted child was archived once (archived=1, failed=0, unresolved=0). Runtime config PATCH changed selfExecReadRun to off immediately.
- Final npm test passed 240/240 (0 failures; 1076.1616 ms). node --check passed for index.js, client.js, lib/*.js, and test/*.mjs.
- Start: HEAD 0a1bbe97f9500e77045619bdaa2565e7a4c09bf3, branch main; initial modified files: client.js, lib/self-exec.js, test/client-render.test.mjs, test/self-exec.test.mjs.
- End: HEAD remained 0a1bbe97f9500e77045619bdaa2565e7a4c09bf3. Final git status: modified client.js, docs/SELF-EXEC-DESIGN.md, index.js, lib/audit.js, lib/http-api.js, lib/self-exec.js, protocol.default.md, protocol.zh.md, test/archive-idle.test.mjs, test/audit.test.mjs, test/client-render.test.mjs, test/http-api.test.mjs, test/integration.test.mjs, test/leader.test.mjs, test/self-exec.test.mjs; untracked archive-admission.ts, catalog.ts, docs/AUDIT-DOCS-RELEASE.md, docs/AUDIT-HOST-DSML.md, docs/AUDIT-RUNTIME.md, entity.ts, list-children.ts, and types.ts. These concurrent changes were preserved; the auditor authored only docs/AUDIT-RUNTIME.md. No commit, push, publish, or restart occurred.

## Additional read-only verification / 补充核验

- Denial recovery simulation passed: two run actions allowed; the third was denied with runInWindow=2. A run_code payload containing tools.subagent(...) passed the outer pre-execute gate; the simulated nested subagent gate with a valid [ROUTE] passed, and the simulated host start event set activeChildren=1/exempt=true. A subsequent run was allowed without increasing the window. After end, activeChildren returned to 0 and the 10-minute grace kept exemption true. The tool next/start sequence was simulated; no live subagent was launched.
- Protocol guidance was missing an imperative recovery rule at the first check. The latest tree now says in both protocol.default.md:75 and protocol.zh.md:75: after selfExecRun/selfExecMutation rejection, do not retry, wait, or reset; immediately delegate if tools are still needed. This makes the recovery path logically prompt-guided. Actual host execution and model adherence are not established by the simulation.
- /state activeCount is the in-memory count maintained from lifecycle events, not an Agent panel catalog total. It increments on each accepted start and decrements on a matched end (index.js:1107-1109, 1129-1169); the start handler does not filter parentSessionId. /state projects runtime status.activeCount (index.js:561; lib/http-api.js:260). A panel count of 73 can include archived/completed records that this counter does not represent.
- Startup coverage is ledger-based, not a workspace inventory: persistRuns writes only ID-bearing rows and keeps the last 50 (index.js:891-909); loadPersistedRuns reconstructs them as persisted/ended at lastActiveAt (index.js:916-937). The one-time registry-ready sweep examines persisted rows older than reuseWindowMinutes and with IDs (index.js:951-985, 1875-1888). It misses no-ID entries, entries outside the 50-row tail, recent rows, and sessions whose lifecycle this runtime did not observe; it does not query current host liveness. A persisted run still active after restart is treated as ended for sweep purposes.
- Archive does not delete a session from disk: the close command describes it as UI management with unarchive support (index.js:1844). Therefore an archive-inclusive Agent panel can continue to show the session; the count need not fall when archive succeeds.

## Blocked transitions / 受影响的转移

- E1-E5 and E7 no longer reproduce in the repaired tree. Literal dispatch remains possible at a full run window without incrementing it or setting exemption.
- E6 remains: a stale in-flight archive for an old generation can call the host with stopActivity:true after a same-ID new run starts, then erase that new run’s tracking.

## Next actions / 后续动作

1. Serialize reuse of a child ID with archiveInFlight, or otherwise prevent an old archive from stopping/marking a newer generation; checking the timer generation alone is insufficient once archiveSession has started.
2. Add a regression test with archiveSession blocked on a promise, start a new run using the same child ID, then release the old archive; assert the new run is not stopped, marked archived, or removed from tracking.
3. After the E6 fix, rerun this in-flight probe and npm test plus node --check. No other action is blocked by this audit.

## Post-repair status (2026-11-28)

- E1-E5, E7: fixed and independently rechecked; see docs/VERIFY-0.3.0.md.
- E6 (stale archive in-flight race): repaired after this audit was written. Automatic/startup archive now calls stopActivity:false and is guarded by run generation; delayed archiveSession with a same-child new run no longer removes the new run (VERIFY-0.3.0 probe).
- runs.json no longer truncates at 50 rows; activeCount is grouped by parent session.
- The statements above about E6 being reproducible and the 50-row cap are historical, not current behavior.
