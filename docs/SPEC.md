# SPEC · dsh-leader

## 发布口径

- npm 包：<code>dsh-leader</code>；正式版，不挂 beta 标签。
- 版本事实以 <code>package.json</code> 为准；本文不重复记版本号，避免过期。
- 本文中「v0.2 / v0.2.0 / 0.2.0」指同一条版本线。

## 1. Boss 原始口径（2026-11-26）

> 每个工作区新建 session 的主 agent = leader；leader 负责统筹全局、制定计划、审计、编排，只扮演项目大管家；所有我发布的任务命令，leader 要开本 session 的子 agent 去做（agent teams 或 agent 编队）；简单问题可以自己直接处理，复杂问题一定是拉子 agent 而不是自己。目的是上下文窗口与子 agent 复用。

口径里明确承认「角色/职责比较笼统」，因此下面 2 节是我补的定义，必须经 Boss 确认才算数。

## 2. 已实现功能（v0.1.0）

| 功能 | 实现 |
| --- | --- |
| 根会话注入 | systemPrompt.section，order 8000 |
| 子代理跳过 | 按 header.origin / delegationDepth / parentSession(Id) 判定 |
| 文本外置 | $DSH_HOME/dsh-leader/protocol.md，改完即生效 |
| 出厂兜底 | 包内 protocol.default.md |
| 开关/顺序 | config.enabled / config.order |
| fail-open | 读文件或求值异常一律返回空串 |

## 3. 我补的、Boss 没定义的（待确认）

1. **复杂度门槛**：≥2 文件 / ≥3 次工具调用 / 可并行分支 / >200 行 / 交付物>1；否则自己做。
2. **派活形态映射**：单点→subagent；并行→一条消息多 subagent；长任务/复用→agent teams；继承上下文→subagent_fork。
3. **派活必填五项**：目标、输入、产出格式与路径、验收标准、写入范围（不重叠）。
4. **复用纪律**：优先 send_message 追加给已有子代理，稳定命名，不重复新建。
5. **上下文纪律**：子代理只回结论+证据，不回过程。
6. **验收分离**：实现者不给自己签字，另起 reviewer 或主代理复核。
7. **例外条款**：紧急止血 / 独占上下文 / 子代理不可用 / 派活成本更高 → 可直接做，但需一句说明。
8. **反绕过**：不许「先做完再总结」。
9. **不向子代理注入**：防止子代理继续套娃。

## 4. 未做（v0.1 时列的候选，标注 0.2.0 落地情况）

- UI 设置页（开关 / 门槛 / 文案）——已随 0.2.0 发布
- /leader 命令（本会话开关、查看当前文本）——已随 0.2.0 发布
- 每工作区覆盖（workspace 级 protocol）——未做
- 门槛可配置化（目前写在文本里，模型自己判断）——未做

## 5. 验收

- 单元测试：根会话注入、子代理/嵌套跳过、开关、order。
- 集成：宿主加载后，根会话 system prompt 应出现「Leader 合同」；子代理不应出现。

## v0.2（beta1）

> **已随 0.2.0 正式版发布**（小节标题保留 beta1 的历史叫法）。依据 [`docs/PLAN-v0.2.md`](PLAN-v0.2.md)（rev3）。本节记 host-only 面：注入 + 事件观测 + <code>tools/pre-execute</code> 调用级审计/软拒；设置页、文本编辑与本地 HTTP API 见 §9。模型菜单行（<code>conversation.input.model.options</code>）不在 0.2.0 范围内。

### 1. 配置面（PLAN §4.1）

| 配置 | 默认 | 生效点 |
| --- | --- | --- |
| <code>enabled</code> | <code>true</code> | 注入总开关；可被会话级状态或运行期全局值覆盖 |
| <code>order</code> | <code>8000</code> | section 顺序 |
| <code>routeGate</code> | <code>audit</code> | <code>off</code> 不解析 / <code>audit</code> 记账放行 / <code>enforce</code> 缺头或切片冲突 deny |
| <code>parallelFirst</code> | <code>false</code> | 已归一与暴露；v0.2 无行为接线（合同文本未按此插值） |
| <code>sliceGroupSize</code> | <code>5</code> | 容量展示用的分组宽度（纯算式，不建物理组） |
| <code>maxActiveSubagents</code> | <code>8</code> | 宿主活跃子代理上限读不到时的回退镜像：容量展示 + 派活门禁（见 §4 与 [`docs/DISPATCH-CAP.md`](DISPATCH-CAP.md)） |
| <code>concurrencyLimit</code> | <code>null</code> | 插件侧同时开启 agent 数的软限额（1–4096）；<code>null</code>＝不设置、插件不拦（走原版 dsh），设为 N 则达 N 拦；生效值 = <code>pluginLimit ?? hostLimit</code>，宿主上限只作参考读数，不封顶、不压低 |
| <code>dispatchCapMode</code> | <code>enforce</code> | 达上限时 <code>audit</code> 只记账 / <code>enforce</code> 拒这一次新建 |
| <code>routeHeaderRequired</code> | <code>true</code> | 已归一与暴露；v0.2 门禁始终解析，未按此键改变判定 |
| <code>archiveOnComplete</code> | <code>true</code> | <code>subagent/end</code> 后是否计时自动归档（自动归档调用传 <code>stopActivity:false</code>） |
| <code>reuseWindowMinutes</code> | <code>15</code> | 自动归档延迟（仅 <code>archiveOnComplete=true</code>） |
| <code>teamArchiveOnRetire</code> | <code>false</code> | 团队退役后归档：监听 <code>agent_teams_remove_member</code> 成功，id 解析不到则记 degraded 跳过 |
| <code>watchdog.enabled</code> | <code>true</code> | 是否启动静默告警计时器（非 agent） |
| <code>watchdog.silentMinutes</code> | <code>10</code> | 静默阈值 |
| <code>auditLogMaxMB</code> | <code>5</code> | audit.jsonl 轮转上限（当前 + 2 份归档） |

- <code>normalizeConfig</code> 收敛非法值、保留未知键；<code>apply</code> 只读一次配置快照。
- 新增键 <code>dispatchCapMode</code>、<code>dispatchModel</code> / <code>dispatchEffort</code> / <code>dispatchModelRequired</code>、<code>teamNotice</code>，默认值与取值见 README 配置表；<code>dispatchCapMode</code> 已列在上表。
- 会话级开关落 <code>$DSH_HOME/dsh-leader/session-state.json</code>（原子写：同目录 tmp + rename）。
- 拿不到 session id 或会话状态不可写时，<code>/leader on|off</code> 写**运行期全局值**（不落 cordis 配置，重启恢复），状态里 <code>sessionScoped:false</code>。

### 2. 命令（PLAN §4.7）

<code>/leader [status|show|on|off|close &lt;agent&gt;|reset]</code>

- 注册：<code>ctx.inject(['commands'], ...)</code>；服务缺失时不注册、不报错。
- 返回：宿主 <code>CommandResult</code> 的 <code>{kind:'success'|'error', text}</code>。**与任务书差异**：任务书写 <code>{kind:'text', text}</code>，但 <code>dsh-commands/src/index.ts</code> 的 <code>normalizeResult</code> 只接受 <code>success</code>/<code>error</code>，未知 kind 会在注册边界抛 <code>TypeError</code>；故按宿主契约返回，文本内容不变。
- <code>status</code> 末行机器可读 JSON（字段固定 7 个）：
  <code>{"enabled":bool,"source":"override|default","lines":n,"order":n,"isRoot":bool,"sessionScoped":bool,"activeCount":n}</code>
- <code>on</code>/<code>off</code>：能取 session id 且状态可写 → 写会话级；否则全局运行期。
- <code>close &lt;agent&gt;</code>：<code>agent</code> 接受子代理 session id 或 runId；调 <code>workspaceRegistry.archiveSession(childId, { stopActivity: true })</code>，活跃被拒（<code>WorkspaceActiveSessionError</code>）、未知会话（<code>WorkspaceUnknownSessionError</code>）与其他失败分开写文案。
- <code>reset</code>：清本会话覆盖与切片登记；无 session id 时回配置默认。

### 3. 路由头与门禁（PLAN §4.3）

- 只处理 <code>subagent</code> / <code>subagent_fork</code> / <code>subagent_omp</code>；读 <code>exec.arguments.prompt</code>，用 <code>parseDispatchHeader</code> 解析 <code>[ROUTE]</code> 与 <code>[SLICE-n]</code>。
- <code>audit</code>：缺头/坏格式只记 <code>route-gate</code> 并调用 <code>next()</code>；合法头记 <code>dispatch</code> 并登记切片。
- <code>enforce</code>：缺头/坏格式返回 <code>{kind:'deny', reason}</code>，reason 指回 §4.3，且不调用 <code>next()</code>。
- 非字符串/超长 prompt 与缺头同路径处理。
- 边界：不能改写参数（F9）、不能摘工具；只能验证「声明存在且互不冲突」，不能验证「声明属实」。<code>audit</code> 的 allow 决策没有 model-facing 文本字段，提示无法附加，只落 audit（PLAN §4.3 的「若可」）。
- 任何异常记 <code>degraded</code> 后放行（fail-open）。

### 4. 切片与容量（PLAN §4.4 / §4.5）

- 会话级 <code>createScopeRegistry</code>：scope 归一（小写、正斜杠、去 <code>./</code>、解析 <code>..</code>）；前缀相交判冲突；公共文件白名单（README / package.json / index.js / 锁文件）单 owner。
- <code>enforce</code>：先只读预检（本次全部声明，全有或全无），冲突整次 deny，不做半登记；已派出的不撤销（F15）。
- <code>audit</code>：与 enforce 共用声明表，能登记就登记，冲突只记 <code>conflictCount</code>。
- 无 <code>[SLICE-n]</code> 时按 <code>[ROUTE]</code> 的「写入范围」登记 <code>route#turn</code>；写入范围支持顿号/逗号/分号分隔多路径。
- 容量：<code>planWaves</code> 是只读展示，按 <code>maxActiveSubagents</code>（8）、<code>sliceGroupSize</code>（5）算「每波能放几片」；不建组、不派活、不占槽位、不拦派活。它算出的 worker/verifier/reserve/wave 只是数字，宿主没有 verifier 角色、没有物理组、没有波次编排。<code>/leader status</code> 展示「活跃/上限、切片数」。切片数取本会话已登记 scope 数，其次最近一次派活的切片数，都没有显示 <code>-</code>；watchdog 是 0 token 静默告警计时器，不占槽位、不做判决。同一个 <code>maxActiveSubagents</code> 也是派活门禁的上限：本会话活跃直接子代理达上限时按 <code>dispatchCapMode</code>（默认 <code>enforce</code>）先于宿主拒这一次新建（<code>audit</code> 只记 <code>dispatch-cap</code>），<code>send_message</code> 不在门禁内。

### 5. 生命周期（PLAN §4.6）

- <code>subagent/start</code> / <code>subagent/end</code>：记 runId、子会话 id、父会话 id、provider、stopReason、耗时；<code>activeCount</code> 按父会话分别记账，减到 0 为止。
- 默认自动归档（<code>archiveOnComplete=true</code>）：<code>subagent/end</code> 后按 <code>reuseWindowMinutes</code>（默认 15）设 <code>unref</code> 计时器到期归档，自动归档调 <code>archiveSession(childId, { stopActivity: false })</code>。手动 <code>/leader close</code> 传 <code>stopActivity: true</code>。另两个时机：会话关闭（<code>session/disposed</code>）归档该会话已跟踪的直接子代理；<code>teamArchiveOnRetire=true</code> 时团队退役后归档（见下一条）。归档前按 child 拍代快照，只清同代台账；期间起了新 run 时保留新记录并如实报 <code>superseded</code>。
- 团队退役：<code>teamArchiveOnRetire=true</code> 时才注册 <code>tools/post-execute</code> 监听（false 时零注册、调用链零副作用）；在 <code>agent_teams_remove_member</code> 成功后，用参数/结果或 <code>session/event</code> 的 <code>team/member</code> 映射解析子会话 id 后归档；解析不到记 <code>degraded</code>（<code>team-retire-unresolved</code>）并跳过，不猜。监听器只包自己的旁路逻辑，<code>next()</code> 原样返回，下游监听器异常照常传播，不吞成 accept。
- 归档服务通过 <code>ctx.inject(['workspaceRegistry'])</code> 可选获取；缺失/失败记 <code>degraded</code> 并跳过，不抛。
- <code>stopReason !== 'completed'</code> 计入 <code>abnormalEnds</code> 并落 audit。
- watchdog：插件内的静默告警计时器（<code>setInterval</code>），<code>silentMinutes</code> 内无活动且 <code>activeCount&gt;0</code> → 记 <code>event:"watchdog"</code>、<code>watchdogAlerts++</code>；不是 agent，不做判决。v0.2 没有可确认的「安全注入提醒」API，只记账不注入。

### 6. 审计（PLAN §4.8）

- <code>$DSH_HOME/dsh-leader/audit.jsonl</code>：append-only JSONL，自动补 ts，按 <code>auditLogMaxMB</code> 轮转（当前 + 2 份归档）。
- 事件：<code>dispatch</code>、<code>route-gate</code>、<code>slice-conflict</code>、<code>dispatch-cap</code>、<code>subagent-start</code>、<code>subagent-end</code>、<code>session-disposed</code>、<code>team-retire</code>、<code>archive</code>、<code>watchdog</code>、<code>degraded</code>、<code>self-execution</code>。审计追加失败独立计数，经 <code>GET /state</code> 的 <code>auditCounts.auditWriteFailures</code> 暴露。
- 所有失败路径统一 <code>event:"degraded"</code>（<code>where</code> / <code>message</code> / 上下文）；审计自身失败只计数，绝不抛。

### 7. 验收口径（PLAN §6）

| # | 口径 | 覆盖 |
| --- | --- | --- |
| 1 | 根会话注入；子代理 / 嵌套不注入 | <code>test/leader.test.mjs</code> |
| 2 | <code>enabled=false</code> 不注入；order 可配 | <code>test/leader.test.mjs</code> + <code>test/integration.test.mjs</code> |
| 3 | <code>sessionScoped=false</code> 时 <code>/leader off</code> 全局生效，status 标 false | integration |
| 4 | status JSON 7 字段可断言 | integration |
| 5 | audit 缺头放行并记账；enforce 缺头 deny 且不调 next | integration |
| 6 | 切片冲突后到 deny；公共文件单 owner；audit 冲突只记账 | integration |
| 7 | <code>/leader close</code> 调 <code>archiveSession</code>（假实现） | integration |
| 8 | 服务缺失不抛 | integration |
| 9 | <code>npm test</code> 全绿（65 旧测 + 新增） | CI / 本地 |
| 10 | <code>/leader off</code> 后 enforce 放行；close 传 <code>stopActivity</code> 并区分活跃/未知；会话关闭与团队退役归档 | integration |

### 8. 真机验证记录（2026-11-26，宿主重启后）

| 项 | 证据 | 结果 |
| --- | --- | --- |
| 根会话注入 | 会话 <code>session-626bb321</code> 的 <code>system/message</code> 记录含「Leader 合同」×2 | 通过 |
| 子代理不注入 | 子会话 <code>293bf366</code> / <code>88f2b6a1</code> 的 system 记录含合同 0 条 | 通过 |
| 缺头 audit | <code>route-gate ok=false</code>（首行不是 [ROUTE] 头）后仍 <code>subagent-start</code> 放行 | 通过 |
| 带头解析 | <code>dispatch ok=true form=subagent sliceCount=1 scopes=["tmp/live-slice-test"]</code> | 通过 |
| 切片冲突 | 同 scope 第二单 <code>conflictCount=1</code>，<code>heldBy=live-slice-test</code> | 通过 |
| 生命周期 | <code>subagent-start</code> / <code>subagent-end</code> 均落盘，含 <code>durationMs</code> 与 <code>stopReason</code> | 通过 |
| 会话关闭归档 | 本机 <code>session-close</code> 触发 <code>archive</code>（mnemon 子会话） | 通过 |
| 图标目视 | <code>package.json icon=assets/icon.svg</code> 已接；UI 显示待目视 | 待验 |
| <code>/leader</code> 命令 | 工具侧无法调用 slash 命令，需在 UI 输入框手验 | 待手验 |

audit.jsonl 验证时 35 条记录、<code>degraded</code> 0 条。

### 9. 设置页与本地 HTTP API

- 配置层：`$DSH_HOME/dsh-leader/config.json` > cordis 配置 > 出厂默认；mtime+size 热读，tmp+rename 原子写；`/leader on|off` 的运行期全局覆盖优先于该层，`PATCH /config` 写布尔 `enabled` 会清除覆盖（`GET /state` 的 `globalOverride` 可诊断）。
- 路由（仅 loopback，方法白名单，≤64KB，统一 JSON 错误）：`GET /dsh-leader/api/state`、`GET /models`、`PATCH|DELETE /config`、`POST|DELETE /config/reset`、`GET|PUT|DELETE /protocol`、`GET|POST /session`。`/state` 含 `activeCount`、`maxActiveSubagents`、`effectiveMaxActiveSubagents`、`capSource`、`hostMaxActiveSubagents`、`hostCapSource`、`concurrencyLimit`、`dispatchCapMode`、`dispatchModel` / `dispatchEffort` / `dispatchModelRequired`、`effortSource`，以及 `auditCounts`（`entries`、`byEvent`、`auditWriteFailures`）。`GET /models` 每个模型带 `efforts` / `declared`（宿主 `llm` 声明的思考档位）。`DELETE /config`（body `{keys}`）与 `POST /config/reset` 同一实现，用于把键删回 cordis/出厂默认。
- 设置页（当前实现）：`client.js` 手写、零构建，注册 `settings.section`（「Leader 合同」）。**只读状态卡**有合同注入 / 自我执行 / 派活门禁 / 运行四组，右上角**刷新**按钮只重发一次 `GET /state`（不轮询；手动刷新失败保留旧数据）。第二张「子代理模型」卡只在设置页出现，把 `dispatchModel` / `dispatchEffort` 写入运行期配置层；模型选项来自官方「允许 Agent 为子智能体选择模型」允许列表（`GET /models`），列表为空 / 开关关闭 / 读不到时隐藏模型行并提示去官方设置添加。插件详情页复用同一状态卡（只读，不含模型卡）。
- `/leader status` 的 `activeCount` 是内存计数，按父会话分别记账，与派活上限门禁同一口径；不代表 Agent 面板里的历史会话总数（已结束但未归档的会话不计）。
- 版本：以 `package.json` 为准。



