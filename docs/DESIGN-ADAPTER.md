# Design Adapter — DSH host coupling inventory

Status: **DSH-only.** dsh-leader targets the DeepSeek Harness desktop runtime and nothing else.
There is no harness-abstraction layer, no portable interface, and no claim of supporting another
host. Verified against DSH `0.2.2-rc.5` (app.asar, 2026-11-28). Line numbers are intentionally
omitted: use the exported symbols and table names below, which survive refactors.

This is a regression map for host upgrades, not a porting plan. Every gate is call-level and
fail-open: a missing service or a thrown plugin error is recorded as `degraded`, never escalated.

Service binds: the only hard dependency is `systemPrompt`; `agentTeams`, `webServer`, `commands`,
and `workspaceRegistry` are optional `ctx.inject` binds; `subagentModelSelection` and
`profileContext` are read opportunistically through `ctx.get`. A missing optional service degrades
that one surface and never blocks plugin load.

## Coupled surfaces

| Surface | What dsh-leader uses | Where | Symptom when the host changes |
| --- | --- | --- | --- |
| Root prompt section | `inject = ['systemPrompt']`; `ctx.systemPrompt.section({ name: SECTION_NAME, order, interpolate: false, text })`; AssembleContext `agent / scope / signal / toolSet`; root vs child read from `agent.session.header` (`origin`, `delegationDepth`, `parentSession[Id]`) | `index.js` (`apply`, `isRootSessionContext`) | Section missing or duplicated; the leader contract leaks into child sessions |
| Dispatch tool names | `DISPATCH_TOOLS = subagent, subagent_fork, subagent_omp`; only `subagent` is checked for `provider/model/reasoning_effort` arguments (`MODEL_ARG_TOOLS`); prompt read from `exec.arguments.prompt` | `lib/self-exec.js`, `index.js` | A renamed or added dispatch tool bypasses `[ROUTE]`, the cap gate, and self-exec classification |
| Tool classification tables | shell (`shell, bash, ops_bash, pwsh, sh, zsh`), code (`run_code, python, node, …`), run (`RUN_TOOLS` + `terminal_send`), read (`ops_*`, `read*`, `grep/glob`), write (`write, edit, ops_*`), payload dispatch (`agent_teams_*` subset, `team_task_create`, `ralph`) | `lib/self-exec.js` | Silent reclassification: real writes counted as runs, or ignored |
| pre-execute hook | `ctx.on('tools/pre-execute', (exec, next))`; allow = return `next()`; deny = `{ kind: 'deny', reason }`; never rewrites arguments, never removes tools | `index.js` (`preExecute`) | Gate silently off, or the host stops honoring `deny` |
| post-execute hook | `ctx.on('tools/post-execute', (exec, result, next))`; reads `exec.name / exec.arguments`, `result.isError`, `result.value`; must return `next()` unchanged | `index.js` (`postExecute`) | Team-retire archive misses, or downstream listeners' results get swallowed |
| Subagent lifecycle | `subagent/start` (`runId, provider, parentSessionId, id, local`); `subagent/end` adds `stopReason` and `lastAssistantMessage`; `parentSessionId` is the only per-parent attribution key; dispatch is tree-root scoped | `index.js` (`onSubagentStart`, `onSubagentEnd`) | Active counts drift, so the cap gate and archive timers misbehave |
| Session / team events | `session/event` with `event.type === 'team/member'` → `data.member.{name,id}`; `session/disposed` → `session.id` or `session.header.id` | `index.js` (`onSessionEvent`, `onSessionDisposed`) | Retire target unresolved (recorded `degraded`); idle archives missed |
| Team tools and probe | official `team_task_*`, third-party prefix `agent_teams_*`, retire tool `agent_teams_remove_member`; `agentTeams.isEnabled(agent)`; fallback `toolSet.view(scope)` | `lib/team-availability.js` | False "team unavailable" notice, or team tools used silently with the toggle off |
| Archive service | `workspaceRegistry.archiveSession(childId, { stopActivity })`; failures classified into `degraded` | `index.js` (`archiveChild`) | Archives become no-ops; plugin must keep not throwing |
| HTTP API | `ctx.inject(['webServer'])`; `webServer.register({ kind: 'prefix', path: '/dsh-leader/api', handler(req, res) })`; loopback-only check and method allowlist stay inside the handler | `index.js` (`apply`), `lib/http-api.js` | Settings UI loses `/state`, `/config`, `/models`, `/protocol`, `/session` |
| Commands | `ctx.inject(['commands'])`; `commands.register({ name: 'leader', description, input: { hint }, handler(invocation) })` | `index.js` (`apply`) | `/leader` disappears while the contract is still injected |
| Model probes | `subagentModelSelection` service (`current()`, then `config`); profile `cordis.patch.yml` entry `subagent-model-selection-settings`; `DSH_LEADER_MODELS`; `profileContext.name` | `lib/models-source.js` | `/models` degrades to `unavailable` (must never fabricate candidates) |
| Client surfaces | package `dsh.client.inject = ['@deepseek-ai/dsh-client-ui-slots']`; `window.__ModuleLoader__.load`; `ctx.slots.inject` for `settings.section`, `settings.section.icon`, and `plugins.detail.section`; `ctx.locale` snapshot | `client.js`, `package.json` | Settings page or plugin-detail section disappears; server side unaffected |
| Cap probe | host has **no dedicated** `maxActiveSubagents` / live-usage API: the `subagents` service exposes no getter; the limit is readable only from the generic settings forms (`ctx.get('settings').describe()` → `ns === 'subagent'` → `value.maxActiveSubagents`), while usage has no capacity-scoped readout (the pool's slots are private, and the generic `agents` list is only an approximation), so accounting stays event-based | see `DISPATCH-CAP.md` | Mirror value silently wrong after a host upgrade or a settings change |

## Host-upgrade regression checklist

1. Run `npm test` (`node --test test/*.test.mjs`). A green suite without a live host proves only pure logic.
2. Load the plugin: no `$DSH_HOME/dsh-leader/init-error.log`; exactly one leader section in a root prompt, none in a child prompt.
3. `/leader status` works; `GET /dsh-leader/api/state` returns config and `activeCount`; unknown subpaths return 404 and non-loopback requests are refused.
4. With `routeGate=enforce`, a dispatch without `[ROUTE]` returns `deny` and the tool stays visible; a malformed header reports field-level errors.
5. With `dispatchCapMode=enforce`, a start at the configured cap is denied with reuse/close hints; `send_message` is never gated.
6. Dispatch one subagent: the per-parent count increments once, a duplicated or replayed `subagent/end` does not double-count, and the count returns to zero.
7. `tools/post-execute` on a successful `agent_teams_remove_member`: that member is archived, or `team-retire-unresolved` is recorded; the downstream result is unchanged.
8. Team toggle off: the one-line notice appears and team-tool calls record `team-unavailable` but are never denied; a missing service falls back to the static line.
9. `/models`: `source` is one of `host-service / profile-patch / env / unavailable`; disabled or empty allow-lists never produce invented models.
10. Archive paths: `/leader close`, the automatic timer, team retire, and `session/disposed` each archive at most once; a missing service records `degraded` and continues.
11. Classification probe: run one shell, one `run_code`, one read, and one write call, then confirm the expected class in `audit.jsonl`. Tool renames are the first suspect.
12. Client: the settings section and plugin-detail section mount; switching UI language re-renders without reload; an unknown slot name fails soft.

## Known limits

- The tool-name tables are ecosystem names, not a host-enumerated capability list; a rename changes classification silently (checklist item 11).
- The dispatch cap's accounting stays event-based: no host API returns the pool's live slot usage, and the limit is read only from the generic settings form, with a mirrored default of `8` when that form is unreadable.
- All gates are soft, call-level denials. The host owns the physical limit, and plugin exceptions fail open with a `degraded` audit event.

## Non-goals

- No transport abstraction, no second-harness support, no argument rewriting, no tool removal.
- No use of child sessions or their text output as a factual source for write-scope reconciliation.
