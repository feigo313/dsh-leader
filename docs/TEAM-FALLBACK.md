> **状态（2026-11-30）：§3–§4 仍是当前实现（`teamNotice` 只读探测 + `team-unavailable` 审计）；§1–§2 为 2026-11-27 的历史取证。** 0.4.4 起插件不再双向同步 / 镜像官方团队开关（同步、相关审计事件与轮询均已删除），改为只读 `isEnabled`，并在输入栏用提示告知用户打开官方开关。此前横幅误称本文描述「已删除的默认模型接管 / 派活门禁」，与内容不符，此处更正。

# 团队开关不可用时的提醒 / 降级

Boss 要求：官方「启用智能体团队协作」没打开时，插件必须提醒或降级，不能让主代理装作能建队。

## 一、开关存在哪（实测，源码取自 dsh 0.2.2-rc.5 的 app.asar）

| 事实 | 出处 |
|---|---|
| UI 开关文案 `mode.label: '启用智能体团队协作'` | `dsh-client-ui-agent-team/src/client/locales.ts:17` |
| 点击调 `remote.agentTeams.setEnabled`（Remote），只许根会话调 | `dsh-agent-team/src/index.ts:111-118` |
| 落盘 = 根会话日志追加 `team/mode` 事件 `{enabled}`，再 `sessions.flush` | 同文件 `index.ts:116-117` |
| 进程内读 = `agentTeams.isEnabled(agent)`：普通同步方法（非 Remote），`subagents.rootOf(caller)` → 投影 `enabled === true` | `index.ts:94-97` |
| 默认关：插件配置 `defaultEnabled: false`，标准 bundle 不开 | `index.ts:49-52`、`dsh-agent-team/README.zh.md:30` |
| 官方 `team_task_*` 由 `when: ({agent}) => enabled(agent)` 牵着：关 → 工具与 `team:policy` 段一起消失 | `dsh-tool-agent-team/src/index.ts:112-141` |

结论：开关是**会话级**的（根会话日志 + 投影），但**注入时能同步读到** —— 宿主 `AssembleContext` 是 merge-extensible，
`dsh-agent/src/runtime-types.ts:19-24` 给它补了 `agent?: Agent`，所以 `systemPrompt.section` 的 text 回调拿到的是活 Agent。
官方 `team:policy` 段就是这么写的：`text: ({ agent }) => enabled(agent) ? TEAM_POLICY : ''`。

## 二、本机实测面（2026-11-27）

- `D:\DeepSeek Harness\resources\app.asar` = 0.2.2-rc.5，含 `agentTeams` 服务与 `team_task_*`（raw byte 扫描确认，非推断）。
- profile 另装第三方 `@nanmicoder/dsh-agent-teams@0.1.31`：**无条件**注册 14 个 `agent_teams_*` 工具，
  `lib/tools.js` 里没有 `when:` 门禁、也不读 `ctx.agentTeams` —— 这就是「开关关着仍看得见团队工具」的来源（实测源码）。
- 本会话工具清单同时有 `team_task_*` 与 `agent_teams_*` ⇒ 根会话官方开关是**开**的（可见性由开关驱动，实测）。

## 三、注入规则（`lib/team-availability.js`）

1. 只在根会话注入（原判定不变）；子代理 / 嵌套会话不注入。
2. `teamNotice = auto`（默认）时每次拼装现场探测：
   - `isEnabled(agent) === false` → 合同末尾追加 1 行：
     `Team tools are unavailable in this session (the agent-teams toggle is off). Use parallel subagents instead; do not claim a team was created.`
   - `=== true` → **不追加**，注入文本与改动前逐字一致（有断言）。
3. 读不到服务时退到本步骤工具可见性（`AssembleContext.toolSet.view(scope)`）：有 `team_task_*` / `agent_teams_*` 视为可用；
   没有、或连工具清单都读不到 → 追加静态回退句 `If team tools are missing, fall back to parallel subagents and say so.`
4. 没有 `agent`（诊断态拼装）不探测、不追加；`teamNotice = off` 完全不探测、不追加（逐字一致）。
   关闭方式：`$DSH_HOME/dsh-leader/config.json` 或 `PATCH /dsh-leader/api/config`（`{"teamNotice":"off"}`；非法值拒绝并回显错误）。

## 四、审计事件

`tools/pre-execute` 命中团队工具（`agent_teams_*` 前缀或官方 `team_task_*`）且开关**确认为关**时记一条：

    {"event":"team-unavailable","tool":"agent_teams_create","session":"…","state":"off","source":"service","denied":false}

不 deny（工具本来就可见，软拒只能拦一时）；每「会话 × 工具」只记一次；合同 `enabled=false` 或 `teamNotice=off` 时不记。

## 五、残余限制

- 第三方 `agent_teams_*` 不看官方开关：本插件只能**提醒 + 记账**，不能让它们消失（那是第三方插件的事）。
- 工具可见性回退是**推断**口径（把「没有任何团队工具」当「团队不可用」）：宿主若因别的策略收窄工具集会误报。
- 宿主将来改服务名 / `isEnabled` 签名 → 只会退回静态回退句，不会静默失效（有兜底，见测试）。
- `/leader status` 的「注入文本 N 行」仍只算合同 + 派活默认模型段，不含这 1 行提示。
- **未做活宿主端到端**：本轮按规矩不重启宿主，探测链只有「宿主源码核对 + 单测/集成测试（桩）」，没有真实会话里的开关翻转实测。
