# VERIFY-GROUP-REALITY — 组 / verifier / watchdog 真相核验

> **已归档 / ARCHIVED (2026-11-30)：** 本文是 2026-11-28 的只读核验记录，随 0.4.x 文档清理移入历史证据，不再作为实现依据。结论（没有物理组 / 没有 verifier 角色 / watchdog 不是 agent）仍然成立，现行口径见 `README.md`。

范围：只读核验，不改产品代码。证据取自宿主 app.asar 源码、本仓协议/实现与当前会话代理树。日期 2026-11-28。

## errors（合同与实现不符）
1. **没有物理「组」**：宿主 subagent 工具无 group 参数，插件也未调用任何建组工具；`lib/capacity.js` 的 group 只是槽位算式。见 E1/E2/E5/E6。
2. **没有 verifier 角色**：subagent / subagent_fork / subagent_omp 的 schema 只有 cwd/description/name/prompt（+可选 provider/model/effort/preset），无 role、kind、verifier 输入。所谓 verifier 是合同里的提示词标签 + capacity.js 里的一个整数。见 E1/E3。
3. **watchdog 不是 agent**：是 index.js 的 setInterval 计时器 + 状态字段，0 token，只记审计事件。见 E4。
4. **「写了没实现」落差**：合同写 team/group/verifier，实现只有可用性探测与审计，没有建组/建 verifier 的代码路径。见 E2/E5/E6/E7。

## warnings
- 会话里名为 `beta1-verifier` / `verify-xxx` 的代理是平级 work 型 subagent，结果回 lead；名字不等于角色。E9。
- 宿主同时有官方 `team_task_*`（受团队开关门控）与第三方 `agent_teams_*`（无条件注册）；两者都与 subagent 是不同机制，插件不调用任一组建工具。E6。
- 本次 `agent_teams_status({})` 返回「not a member of any active team」：当前会话无物理团队。E8。
- `capacityPlan` 自述「只读展示，不占槽位、不拦派活」，不构成派活护栏。E5。

## evidence
- E1 宿主 subagent 工具 schema（app.asar 解包 `@deepseek-ai/dsh-tool-subagent/lib/index.js:366-407`）：参数仅 cwd/description/name/prompt，可选 agent_preset/provider/model/reasoning_effort；无 role/kind。输出 kind 恒为 `"activation"`（:413-417）。
- E2 同上 :288-310：工具名由 `toolName` 配置（默认 "subagent"）；派活工具族只有 subagent / subagent_fork / subagent_omp，无 verifier 类型；agentOptions 只含 provider/model/effort/maxTokens。
- E3 `lib/capacity.js:2,9,16-22,64-66`：纯函数，`verifiers = Math.ceil(workers/groupSize)` 只是算数，无 spawn。
- E4 `index.js:1629-1663` startWatchdog：`setInterval` + `cfg().watchdog.silentMinutes` + `state.watchdogAlerts/watchdogAlarmed/lastActivityAt`，仅 `record({event:'watchdog',kind:'silent'})`；`index.js:3204-3206` 由 ctx.effect 挂载；`lib/config.js:40,85` 默认 `{enabled:true,silentMinutes:10}`。
- E5 `index.js:974` 注释「容量/波次：只读展示，不占槽位、不拦派活」；`capacityPlan` 仅 `planWaves()` 展示（:1006-1015）。
- E6 `lib/team-availability.js:16-35,59-71`：只探测 team 开关/工具可见性；`index.js:73-80,88` 工具名仅用于分类与审计；全仓 `*.js` 无 `agent_teams_create`/`team_task_create` 调用（仅名字常量）。
- E7 `protocol.default.md:48-58`「Group acceptance and watchdog」「Verification separation」；`protocol.default.md:62` 团队成员用 remove_member 退役（逻辑描述）；`docs/PLAN-v0.2.md:21,50-51,72-73,117-122,148` 组/verifier/watchdog 设计，silentMinutes 标注「插件自维护计时器」。
- E8 `agent_teams_status({})` → ToolCallError：当前会话不属于任何 active team。
- E9 `list_agents({})`：约 80 个代理全部平级挂在 root lead 下，无 group 层级；含 beta1-verifier / verify-xxx 等名字。

## blocked_transitions
- 合同→实现：contract 的「每 ≤5 片 1 verifier」无法在宿主落地为独立角色；只能由 lead 在 prompt 里扮演。
- 「组」→物理结构：宿主无建组 API；插件只能算波次，不能创建组。
- watchdog→独立 agent：无 spawn 路径，设计上明确「只记不判」。

## next_actions（2026-11-28 已执行）
1. ✅ 对 Boss 口径改词：合同 / README / CHANGELOG / PLAN / SPEC / UI-SPEC / DISPATCH-CAP 已作废「组 / verifier / 5+1 / 波次 / reserve」角色设定，删掉物理暗示；验收统一改为「一个普通平级 worker 子代理，仅 prompt 约束只读验收并返回 pass/fail」。
2. ✅ 合同写清：需要验收时 lead 起一个临时平级 subagent 做只读验收，而非 kind=verifier。
3. ✅ watchdog 文档明确「插件计时器 + 审计事件」，不是 agent、不挂组语义。
4. 团队相关保留现状（只提醒/审计），不宣称建队；要建队需显式走 official team_task_* 或第三方 agent_teams_*，那属于另一套机制。

## 结论（直接回答 Boss）
- 有没有组：**没有物理组**。只有容量算式里的 groupSize 和波次。
- 有没有 verifier 角色：**没有**。宿主工具无 role/kind；verifier 是合同文字 + 一个计数整数，实际是平级临时 subagent。
- watchdog 是什么：**插件内 setInterval 计时器 + 状态字段**，读 silentMinutes，静默超时记一条审计告警，0 token，不裁判、不是 agent。
- 哪些是纸面设计：物理组、verifier 角色、team 复用编制；插件真实实现只有容量展示、可用性探测、审计记账。
