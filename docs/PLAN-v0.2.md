# dsh-leader v0.2 方案（rev3 · 已按两轮独立审计修订）

> 评审记录：rev1 由零上下文审计员审为 **NEEDS_REVISION**（3 blocker / 3 high / 6 medium / 3 low）。
> 本 rev2 逐条修订，修订点见 §9。rev2 需再审计一次，PASS 后才进入 beta 开发。

## 0. 定位

零依赖插件：给**根会话**注入「Leader 合同」，主代理只做项目大管家——统筹、切片、派活、验收、收口；实现类工作交给子代理。子代理与嵌套会话不注入。

v0.2 起通道扩为三条（README 必须同步改）：① `systemPrompt.section` 注入；② 事件观测（`subagent/start|end`、`session/event`）；③ `tools/pre-execute` **调用级审计/软拒**（不做参数改写、不摘工具；软拒不等于物理限制）。

## 1. Boss 口径

- 每个工作区新建 session 的主 agent = leader；leader 只做统筹、计划、审计、编排。
- Boss 的任务命令由 leader 开子 agent 去做；简单问题自己做，复杂问题必派。
- 目的：省上下文窗口 + 子 agent 可复用。
- leader 是**随时响应** Boss 的接口：可用性优先，不被长任务占死。
- 子 agent 都是平级 subagent；宿主不提供 verifier 角色或物理组，本插件不建组、不设 verifier kind。
- 并行优先：可切片就并行，**默认关**（用户主动用 token 换效率）。
- 并行＝任务切片（互不相交各写各的），不是同题多写。
- 验收：需要验收时起一个普通 worker 子代理，仅用 prompt 约束它只读并返回 pass/fail＋证据；宿主不强制角色。
- non-goals：多模型赛马、同题多写、版本择优合并。

## 2. 已核实事实（rev2 勘误）

| # | 事实 | 证据 |
| --- | --- | --- |
| F1 | 根会话注入成立、子代理不注入（审计员实测，非自证） | 解压会话日志：根会话 system/message 含合同；同工作区 14 个子代理会话全部不含 |
| F2 | 团队开关是官方能力 | `dsh-client-ui-agent-team/src/client/locales.ts:17`；`mount.ts:39`；第三方包该文案 0 命中 |
| F3 | 子代理模型真源＝两个配置块（默认模型块 + allowlist 块，allowlist 当前 1 条） | `cordis.patch.yml:459-465`、`:67-72`；关 allowlist 时继承父 Agent |
| F4 | 模型可选项来自 provider registry | `dsh-tool-subagent/src/list-models.ts:24-29` |
| F5 | 单子代理会话可归档且可逆 | `dsh-workspace/src/index.ts:381`（无 origin 校验）、`:420` unarchive；服务名 `workspaceRegistry`（`:211`） |
| F6 | 归档不删数据、不清卡片；唤醒被 gate 拒 | `dsh-subagent/src/catalog.ts:155`；`archived-session-gate.ts:29-32` |
| F7 | 子代理结束即 dispose | `dsh-agent/src/index.ts:146-159`；`dsh-subagent/src/manager.ts:1077,1108` |
| F8 | 派活事件无 prompt，但 pre-execute 能拿到完整 arguments | `dsh-subagent/src/types.ts:95-124`；`dsh-tools/src/contracts.ts:175-203` |
| F9 | pre-execute 不能改写参数 | `dsh-tools/src/contracts.ts:372` 明文 |
| F10 | 委派深度**默认 1，用户可改**（不是锁死） | `dsh-subagent/src/index.ts:190,196`；设置页 `limitField('maxDepth', 0)` |
| F11 | 目录链接插件不能裸 import 宿主包 | `G:\dsh-subagent-omp\lib\index.js:21-26` |
| F12 | 会话日志 4305 份 / 999MB，无 TTL | 审计轮只读统计（磁盘问题，**插件不处理**） |
| **F13** | 同主 Agent 活跃子代理上限默认 8，超限 start 直接失败 | `dsh-subagent/src/index.ts:197` `maxActiveSubagents.default(8)`；设置页文案「New start requests are rejected when the limit is reached」 |
| **F14** | `tools.restrict()` 全局调用必抛，只能作用于 `agent.ctx` | `dsh-tools/src/index.ts:162-165`；唯一调用点 `dsh-subagent/src/child-agent.ts:218` |
| **F15** | 批量派发的 pre-execute 逐条串行，先到可能已派发 | `dsh-tools/src/batch.ts:190-203` |

## 3. 目标行为（beta 验收口径）

1. **注入**：根会话含合同；子代理、嵌套会话不含；改 `protocol.md` 下一轮生效。
2. **派活可审计**：每次派活调用（`subagent` / `subagent_fork` / `subagent_omp`）的 `prompt` 参数必须带 `[ROUTE]` 头（形态/理由/写入范围/验收）。插件从 `exec.arguments.prompt` 解析——这是**实际派发内容**，不是助手正文，无法用「另说一句话」蒙混。已知边界：只能验「声明存在且互不冲突」，不能验「声明属实」。
3. **切片不打架**：会话级声明表；同一产物路径只允许一个 owner（按声明判定，不是事实判定）。后到的冲突调用被拒（允许部分派出，并在返回里说明「已派出 N 条、拒绝 M 条」）。
4. **不主动套娃**：默认深度 1；若用户把 maxDepth 调到 >1，合同仍禁止子代理再派。
5. **验收**：起一个普通平级 worker 子代理，仅用 prompt 约束它只读并返回 pass/fail＋证据、不改产物；不接受 worker 自报签字。
6. **watchdog**：插件内的静默告警计时器（setInterval），0 token，只记审计事件、不做判决；升级提醒按次计费（文档如实写）。
7. **回收＝界面管理**：默认**不自动归档**；只在显式 `/leader close`、团队退役、或会话关闭时归档；归档可逆，归档后唤醒被拒。磁盘清理不在插件职责内。
8. **可见**：设置页显示生效状态、来源、三态计数、容量（活跃/上限）。
9. **非目标**：多模型赛马、同题多写、版本择优。

## 4. 设计

### 4.1 配置项

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | true | 合同总开关（会话级覆盖见 4.7） |
| `order` | 8000 | section 顺序 |
| `routeGate` | `audit` | `off` / `audit` / `enforce`：仅校验 prompt 头存在与切片冲突 |
| `parallelFirst` | false | 并行优先；开启提示「更快但更费 token」 |
| `sliceGroupSize` | 5 | 容量展示用的分组宽度（纯算式，不建物理组） |
| `maxActiveSubagents` | 8 | 宿主活跃子代理上限的回退镜像，用于容量展示（F13） |
| `routeHeaderRequired` | true | 合同要求每次派活带 [ROUTE] |
| `archiveOnComplete` | **false** | 默认不自动归档（rev2 改） |
| `reuseWindowMinutes` | 15 | 仅在 `archiveOnComplete=true` 时生效 |
| `teamArchiveOnRetire` | false | 团队退役后是否归档会话 |
| `watchdog.enabled` | true | 事件监听（0 token） |
| `watchdog.silentMinutes` | 10 | 静默阈值（插件自维护的告警计时器，非 agent） |
| `auditLogMaxMB` | 5 | audit.jsonl 轮转上限（保留 3 份） |
| ~~`hardMode`~~ | — | **删除**：F14 证明做不到（见 §9 B1） |

### 4.2 路由判定表

| 判据 | 结论 |
| --- | --- |
| 单文件小改 / 一次查询 / 单条命令 | 自己做 |
| 单点交付、无并行、不需复用 | subagent |
| 需继承本会话已完成上下文 | subagent_fork |
| 本机长跑 / 零 token 批量 | subagent_omp |
| 多角色＋验收门 / 任务 DAG | teams |
| 同角色已存在且要继续 | send_message 复用，不新建 |
| ≥2 条可切片独立线 | 切片并行（受 parallelFirst 控制） |

合同里只保留宿主真实存在的派活形态；宿主没有 verifier kind，也不提供建组工具，任何「组/验收角色」只能由 prompt 表达。

### 4.3 派活头与门禁（rev2 重写）

每次 `subagent / subagent_fork / subagent_omp` 的 `prompt` 开头必须是：

```
[ROUTE] 形态=subagent｜理由=…｜写入范围=src/a/｜验收=…
[SLICE-1] owner=worker-a｜scope=src/a/｜产出=…｜验收=…
```

- 插件在 `tools/pre-execute` 读 `exec.arguments.prompt` 解析（F8）。
- `audit`：缺失/格式错 → 记账并告警，不阻断。
- `enforce`：缺失/格式错 → `deny`，reason 指回合同。
- 明确限制：不可改写参数（F9）；只能验「有声明」，不能验「声明是真话」；PTC 内多派发共用一条助手消息不影响本机制（读的是 arguments）。
- 三个派活工具的 schema 均要求 `prompt`；非字符串/缺失时：`audit` 记账告警，`enforce` 拒绝。

### 4.4 切片冲突

- 会话级 `scopeRegistry`：每条被允许的派活登记 (owner, scope 前缀, turn)。
- 新调用 scope 与已登记 scope 相交 → `enforce` 拒绝该条、`audit` 告警；已派出的不撤销（F15），返回里如实说明。
- 公共文件白名单（README/package.json/入口/锁文件）默认单 owner。
- 团队路径直接复用宿主 `team_task_create` 的 `write_scopes` / `writeScopeWarnings`，不重复造轮子。

### 4.5 容量展示（只读算式）

- 硬上限 F13：同主 Agent 活跃子代理 ≤ `maxActiveSubagents`（默认 8）；根父级不占名额，本地与外部后代共享同一池。
- `planWaves()` 是**只读展示**：按 `maxActiveSubagents`、`sliceGroupSize`（默认 5）算「每波能放几片」，不建组、不派活、不占槽位、不拦派活。
- 它算出的 verifier/wave/reserve 只是数字：宿主没有 verifier 角色、没有物理组，也没有波次编排；真实派活由 leader 按 `[ROUTE]` 逐片进行，并受派活上限门禁（见 DISPATCH-CAP）约束。
- watchdog 是 0 token 告警计时器，不占槽位、不做判决。
- 要扩容只能改宿主 `maxActiveSubagents` 设置或插件 `concurrencyLimit`（后者只能调低）。

### 4.6 生命周期（rev2 改）

- 监听 `subagent/end`：记 child session id、耗时、stopReason。
- 默认**不归档**；归档只在三种显式时机：`/leader close <agent>`、团队退役（`teamArchiveOnRetire`：监听 `agent_teams_remove_member` 成功，用参数/结果或 `team/member` 映射解析子会话 id，解析不到记 `degraded` 跳过）、会话关闭（`session/disposed` 时归档该会话已跟踪的直接子代理，不归档会话自身）。
- 归档 = 界面管理（少卡片、防误唤醒），**不回收磁盘**（F12 与 F6）。
- 归档可逆（`unarchiveSession`）；归档后唤醒被 gate 拒，合同写「埋了就别叫」。
- 磁盘清理：不在插件职责内，文档明说。

### 4.7 设置面（rev2 改）

- **模型菜单行**（beta2）：`conversation.input.model.options` 加「启用 Leader 合同」，语义对齐官方——**按会话**：默认继承全局 `enabled`，本会话可覆盖；状态写 `$DSH_HOME/dsh-leader/session-state.json`（原子写、按会话 id）。不做全局/会话混用的假开关。
- 会话身份来源：命令侧可靠——`CommandInvocation.agent.id`（SessionId）与 `invocation.agent.session`（dsh-commands/src/index.ts:41-48 及 typings）；注入侧 `AssembleContext` 只有 `{scope?, signal?}`（dsh-system-prompt/src/index.ts:42-50），现插件靠 `context.scope.session.header` 区分根/子（运行中已验），**但 session id 的取法需开发第一步用 10 行探针确认**；确认不了则 `/leader off` 退回全局开关并同步改验收 6。
- **设置卡**（beta2）：能力边界、当前状态（开关/来源/行数/order）、并行优先＋费 token 说明、容量（活跃数/上限）、复用窗口、watchdog 静默阈值、合同文本预览/编辑/恢复出厂（写前备份）、`protocol.md` 的 hash 展示。
- **`/leader status|show|on|off|close|reset`**：beta1 交付；也是设置页失效时的兜底。
- 子代理模型：**只读展示＋跳转官方卡**，不建第二真源（F3/F4）。

### 4.8 观测

- `$DSH_HOME/dsh-leader/audit.jsonl`：append-only，按 `auditLogMaxMB` 轮转（保留 3 份）。
- 字段：ts、session、turn、形态、切片数、scope、耗时、stopReason、是否归档、异常。
- 只读工具 `leader_route_report`（beta2 可选）。

## 5. 实现分期与工作量（rev2 修正，L3）

- **beta1（host-only，零依赖）**：配置 schema、`/leader` 命令（含**会话级** on/off，写 session-state.json）、prompt 头解析、scopeRegistry、容量只读展示、`subagent/end` 监听与显式归档、watchdog 静默告警计时器、audit.jsonl 轮转。**估 600–800 行**（rev1 的 300–400 偏乐观，审计 L3）。
- **beta2（client）**：模型菜单行（读写 beta1 已落地的会话级状态）、设置卡、文本编辑。手写 `client.js`（零构建，参照 `dsh-window-size`）；改产物需重启。

> 分期边界：验收 6（`/leader off`）属 beta1；模型菜单行属 beta2，但状态由 beta1 提供。
- 约束：不改其他插件；`npm test` 必绿；不 push/tag/publish。

## 6. 验收用例（rev2 可执行化，M3）

1. 根会话注入、子代理不注入（回归：beta1/beta2 各跑一次）。
2. 改 `protocol.md` 下一轮生效。
3. `audit`：缺 [ROUTE] 仍派活且记账；`enforce`：缺 → deny。
4. 两条切片 scope 相交：后到被拒，返回说明「已派 1 / 拒 1」。
5. 归档：显式 `/leader close` 后唤醒被拒；unarchive 后恢复。计时用**可注入 clock**（测试窗口设为 1 秒，非 15 分钟）。
6. `/leader off` 后下一轮不注入；`on` 恢复。
7. 设置状态 API 返回可断言对象（`{enabled, source, lines, order, isRoot}`），不靠目测。
8. 现有 4 条单测继续绿。

## 7. 已否决与待办

**否决**
- `hardMode`（B1）：F14 证明全局 restrict 必抛。**不用 pre-execute deny 冒充**「物理限制」；deny 只作为 4.3 的调用级软拒，工具仍可见，文档如实写。
- `[ROUTE]` 用助手正文做门禁（B2）：取不到正文，且一条声明可背书 N 次调用；改为读 prompt 参数（4.3）。
- 切片冲突「原子拒绝」（B3）：F15 证明做不到；改为「后到者拒 + 如实报告部分派出」。
- `maxConcurrent` 自适应（M5）：宿主无 429 结构化事件、无本地/云标记；改为静态容量模型（4.5）。

**待办（P1）**
- 合同按可用工具裁剪：挂 `system-prompt/assemble` waterfall，在组装时看 ctx 服务，未注册 teams 就不出现 teams 行。
- 团队成员是否计入 `maxActiveSubagents`：待实测（审计未证实）。
- **P0 探针（开发第一步）**：在 assemble 回调里打印 scope 结构，确认能否拿到 session id；据此决定 `/leader off` 是会话级还是全局。
- `protocol.md` 防篡改（M4）：hash 展示 + 读失败显式告警 + 设置页编辑走 IPC；权限层隔离待评估。

## 8. 回滚

- 关：`enabled:false` 或摘 bundle → `pnpm install` → 重启。
- 卸载：删依赖与 bundle 条目；旧副本 `.bak-dsh-leader-20261126`。
- 不得影响其他插件；核对 bundles 数、`bundle_missing=0`。

## 9. rev2 修订对照（对审计 findings）

| 审计条目 | 处理 |
| --- | --- |
| B1 hardMode 做不到 | 删除该功能，列入否决 |
| B2 [ROUTE] 不可核对且可伪造 | 改为读 `exec.arguments.prompt` 的强制头；承认只能验存在与冲突，不能验属实 |
| B3 冲突检查非原子 | 改为会话级声明表 + 后到者拒 + 如实报告部分派出；团队走宿主 write_scopes |
| H1 漏 maxActiveSubagents=8 | 新增 4.5 容量只读展示 + 派活上限门禁 |
| H2 回收解决不了磁盘 | 回收重定义为界面管理；磁盘明确不归插件 |
| H3 默认自动归档破坏复用 | `archiveOnComplete` 默认改 false |
| M1 通道承诺矛盾 | 文档与 README 同步改为三条通道 |
| M2 模型菜单行语义错位 | 改成会话级状态（session-state.json），与官方一致 |
| M3 验收不可执行 | 可注入 clock、状态 API 断言、补回归项 |
| M4 protocol.md 注入面 | hash 展示 + 读失败告警 + IPC 编辑（P1 部分） |
| M5 maxConcurrent 无实现 | 删除自适应，改容量模型 |
| M6 watchdog 0 token 表述 | 改为「静默告警计时器，监听 0 token，升级提醒计费」 |
| L1 audit.jsonl 无轮转 | 加 `auditLogMaxMB` 轮转 |
| L2 引证行号错 | 全文勘误（F3/F5/F7/F10） |
| L3 工作量低估 | beta1 估 600–800 行 |
| **rev3** H1 容量算式错 | 4.5 重算；2026-11-28 复核后连同 verifier/reserve/波次角色设定一并作废，4.5 改为只读容量展示 |
| **rev3** H2 deny 与「只读」矛盾 | §0 改为「调用级审计/软拒」；§7 只否决「deny 冒充物理限制」 |
| **rev3** H3 分期越界 | 会话级开关前移 beta1；§5 加分期边界 |
| **rev3** H4 无 sessionId 来源 | 补命令侧证据；注入侧列 P0 探针，取不到退全局 |
