# Host DSML audit

**As of:** 2026-11-27 (Asia/Shanghai). **Scope:** read-only; no product code, restart, commit, or push.

## errors
- The requested read-only GET to `http://127.0.0.1:64453/dsh-leader/api/state` returned no response (`curl` exit 7). `web_fetch` also blocked loopback as SSRF. The installed audit log reports repeated `webServer` unavailability and skipped HTTP API registration (`C:/Users/MYCAIGC/.dsh/dsh-leader/audit.jsonl:1405-1439`). Live state values are unknown.

## warnings
- The raw session proves DSML was assistant text before UI rendering. Current dsh-leader code has no DSML references or chat serializer/renderer hook, so direct plugin causality is unsupported. Indirect influence remains unknown: one self-execution denial reached the model 5m29s before a later leak; timing alone does not prove causality.
- After the model switch, the retained session has 0 exact DSML token markers in 33 assistant messages attributed to `gpt-6-luna`. This is a bounded non-reproduction, not a guarantee for future turns.
- A red gate denial is the host UI rendering a denied tool result as `isError`; it signals a denied tool call, not proof that the DSH host itself failed.

## evidence
### Archive and access
- `D:/DeepSeek Harness/resources/app.asar` is a regular 209,083,008-byte archive, not a directory. Generic `read` rejected the binary archive as “not a regular file”; `asar list` successfully listed embedded DSH packages. The reader error was not a missing project root. No `working_directory` change was made.

### Raw session and model switch
- Parent session `session-626bb321-eef5-4c22-b7ed-9b9c5a880f2f`, event seq 6130 / turn 93 (2026-11-27T05:01:30.712Z): role `assistant`, source provider `dsh-opencode-go` / SDK `opencode-go` / API `openai-completions`, model `deepseek-v4.1-flash`, content blocks `[reasoning,text]`, zero `tool-call` blocks. `event.data.stream` record 3 is `text-chunks` containing DSML; record 5 ends a `text` block with the same markers. Example: `<｜DSML｜ parameter name="description" string="true">Reply…</｜DSML｜ parameter> … </｜DSML｜ calls>`.
- Exact token scan of the session found 11 assistant text messages from `deepseek-v4.1-flash` (turns 66, 68, 71, 93-96, 104, 107, 118, 125). Turn 95 / seq 6203 uses ASCII-pipe `<|DSML|` spelling. DSH `finalReplies()` selects `assistant/message` text blocks and excludes tool-call blocks (`dsh-structured/scripts/lib/session-log.mjs:138-156`).
- `gpt-6-luna` begins at turn 129 in the same session. The latest scan found 0 exact `<|DSML|` / `<｜DSML｜` markers across 33 assistant messages. Some later messages mention DSML as a word; none contain the literal token spelling.

### Generation, parsing, and rendering
- Installed `dsh-opencode-go` v0.5.1 maps Pi-AI `text_delta` to DSH `text-delta` (`C:/Users/MYCAIGC/.dsh/profiles/desktop/node_modules/dsh-opencode-go/lib/index.js:1773-1786`). Separate `toolcall_start/delta/end` events become `tool-call` blocks (`.../lib/index.js:1797-1827`); exact DSML grep in the installed provider bundle returned 0 matches.
- DSH `AssistantStreamAssembler` keeps text and tool-call chunks distinct (`app.asar::dsh/node_modules/@deepseek-ai/dsh-llm/src/assembler.ts:60-72,108-120`). The agent persists `live.blocks()` in `assistant/message` and executes only blocks with `type === "tool-call"` (`app.asar::dsh/node_modules/@deepseek-ai/dsh-agent-loop/src/agent.ts:496-502,572-598`).
- The assistant renderer passes text blocks to `MarkdownText` unchanged as `block.text` (`app.asar::dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/chat/AssistantMarkdown.tsx:83-94`); the inspected wrapper has no DSML-specific branch; it feeds the string to generic `MarkdownText`. The raw session stream proves the markers predate UI rendering.

### dsh-leader scope and causal evidence
- [dsh-leader `package.json`](../package.json#L32-L42) injects `dsh-client-ui-slots`; [the patch](../cordis.patch.yml#L1-L6) only enables/orders the plugin. [The client](../client.js#L438-L455) registers settings and plugin-detail sections, not chat renderers.
- [dsh-leader `index.js`](../index.js#L53) declares system-prompt injection; [the apply hooks](../index.js#L2496-L2545) include pre-execute and lifecycle observers. The optional session hook accepts only `team/member` and stores an in-memory name-to-id map (`index.js:1208-1226`); optional post-execute archives only successful team-member removal and calls `next()` unchanged (`index.js:1251-1279`).
- Whole-repo case-insensitive DSML search returned 0 matches. `preExecute` inspects tool arguments and returns `{kind:"deny", reason}` for policy gates (`index.js:1491,1513,1624-1775`); it does not serialize model text or select a chat renderer.
- Nearby denial: [audit row 959](C:/Users/MYCAIGC/.dsh/dsh-leader/audit.jsonl) records a `read-run` / `ops_bash` enforce denial at 2026-11-27T04:56:01.946Z. Session seq 5906 is a `tool/ptc-dispatch` result with `isError:true`; seq 5907 carries the `Error: leader 驳回…` tool result. DSML assistant text seq 6130 follows 5m29s later; the denial contains no DSML. This supports possible context influence only; it does not establish causation.

### Intentional red gate-denial rendering
- Host `PreToolDecision` is `allow | deny(reason) | cancel | ask`, with no display severity (`app.asar::dsh/node_modules/@deepseek-ai/dsh-tools/src/contracts.ts:363-379`). The pipeline turns `deny` into `content: [{type:"text", text:"Error: …"}]` plus `isError:true` (`.../src/pipeline.ts:200-225`).
- The host tool model maps `isError` to `state="error"` (`app.asar::dsh/node_modules/@deepseek-ai/dsh-client-ui-tool/src/client/tool/models/tool-call-model.ts:394-407`); `ToolRow` applies `errorSummary` and the error color token (`.../src/client/tool/ToolRow.tsx:311-315`; `.../ToolRow.module.css:165-167`). dsh-leader cannot request warning styling through `deny`; changing this requires a host result/presentation contract and renderer mapping. Do not use cancellation as a styling substitute.

### Expected state schema (not live values)
- Source `buildState()` defines `enabled`, `source`, `globalOverride`, `lines`, `order`, `sessionScoped`, `activeCount`, route/self-execution gates, dispatch settings, watchdog, and audit counts ([`lib/http-api.js`](../lib/http-api.js#L237-L290)). The API response itself was not observed.

## blocked_transitions
- Live `/dsh-leader/api/state` fields cannot be recorded until the host exposes `webServer` and listens on the requested port.
- The session persists DSH stream chunks, not original upstream HTTP/SSE bytes. It cannot distinguish model emission from Pi-AI/provider decoding that classified the same bytes as text. Direct dsh-leader rewriting/rendering is unsupported by source; indirect influence remains unknown.

## next_actions
- For root-cause confirmation, capture a privacy-safe upstream response and paired `dsh-opencode-go` Pi-AI `text_delta` / tool-call events for the same model, then compare them with persisted `text-chunks`.
- If denials should appear as warnings, add a host-level typed denial severity/presentation and renderer mapping while retaining the model-facing reason; do not change plugin code to disguise an error.
- Once `webServer` is available, repeat only the read-only GET and record the returned state. No restart or fix was performed.
