# dsh-leader

给 DeepSeek Harness 的根会话主代理注入一份「Leader 合同」：主代理只做大管家（统筹/派活/验收），复杂任务必须开子代理；子代理与嵌套会话不注入，避免套娃。

**v0.2.0（正式版，非 beta）**。在注入之外增加两条可观测通道（事件记账、调用级派活审计）与一套设置面（设置页 + 本地 HTTP API + 运行期配置层）。零依赖，只用 Node 内置模块，ESM，node >= 22。

> 版本口径：npm 包 <code>dsh-leader</code> 目标版本 **0.2.0**；本仓 <code>package.json</code> 当前记为 <code>0.2.0-beta.2</code>，发布时置为 <code>0.2.0</code>。变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 通道（三条）

| # | 通道 | 做什么 | 不做什么 |
| --- | --- | --- | --- |
| 1 | <code>systemPrompt.section</code> 注入 | 根会话 system prompt 出现合同；子代理 / 嵌套会话跳过 | 不碰工具权限、不 append 消息 |
| 2 | 事件观测 | 监听 <code>subagent/start</code>、<code>subagent/end</code> 记账（0 token）、watchdog 计时、<code>/leader status</code> 计数 | 不阻塞、不等待子代理、不自动替人决策 |
| 3 | <code>tools/pre-execute</code> 调用级审计 / 软拒 | 读 <code>exec.arguments.prompt</code> 的 <code>[ROUTE]</code> 头；<code>audit</code> 记账、<code>enforce</code> 对缺头或切片冲突 <code>deny</code> | **不摘工具、不改参数、不冒充物理限制** |

第 3 条只是**调用级软拒**：工具始终可见，参数原样传给下游；<code>deny</code> 拒绝的是本次调用，模型仍可再次发起。插件只能验证「声明存在且互不冲突」，不能验证「声明属实」（PLAN §4.3 / §7 B2）。

## 行为

- **注入**：只对根会话返回合同文本；<code>origin=subagent</code>、<code>delegationDepth&gt;0</code>、有 <code>parentSession(Id)</code> 的会话一律返回空串。
- **开关**：默认跟随配置 <code>enabled</code>。取得 session id 且会话状态可写时，<code>/leader on|off</code> 只改本会话；拿不到 id 时退回**运行期全局开关**（不写 cordis 配置，重启恢复），状态里 <code>sessionScoped:false</code>。
- **派活门禁**：仅 <code>subagent</code> / <code>subagent_fork</code> / <code>subagent_omp</code> 三个工具的 <code>prompt</code> 参与解析。<code>routeGate=audit</code> 缺头只记账并放行；<code>routeGate=enforce</code> 缺头返回 <code>deny</code>（reason 指回合同 §4.3）；<code>routeGate=off</code> 不解析。
- **切片登记**：会话级 scope 表；同一产物路径只允许一个 owner（按声明判定）。公共文件（README / package.json / index.js / 锁文件）默认单 owner。<code>enforce</code> 下后到的冲突调用被整次拒绝，已派出的不撤销（F15）。
- **生命周期**：<code>subagent/end</code> 记 runId / 子会话 id / 父会话 id / stopReason / 耗时；默认**不自动归档**。<code>/leader close &lt;agent&gt;</code> 显式调 <code>workspaceRegistry.archiveSession(childId, {stopActivity:true})</code>（活跃 / 未知会话错误分开提示）；<code>archiveOnComplete=true</code> 时按 <code>reuseWindowMinutes</code> 计时归档（计时器 <code>unref</code>，进程可退出）。另两个归档时机：<code>session/disposed</code>（会话关闭）归档该会话已跟踪的直接子代理；<code>teamArchiveOnRetire=true</code> 时在 <code>agent_teams_remove_member</code> 成功后用参数/结果或 <code>team/member</code> 映射解析 session id 归档，解析不到记 <code>degraded</code> 跳过。
- **watchdog**：按 <code>watchdog.silentMinutes</code> 自维护 <code>unref</code> 计时器；有活跃子代理且长时间无活动时记 audit 并计数，绝不阻塞。本版没有可确认的「安全注入提醒」API，因此只记账，不注入提醒。
- **fail-open**：任何异常只记录不抛；<code>apply</code> 自身失败也不会让宿主加载失败。

## 配置（cordis.patch.yml）

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| <code>enabled</code> | <code>true</code> | 合同总开关（会话级覆盖见上） |
| <code>order</code> | <code>8000</code> | section 顺序 |
| <code>routeGate</code> | <code>audit</code> | <code>off</code> / <code>audit</code> / <code>enforce</code>：只校验 prompt 头存在与切片冲突 |
| <code>parallelFirst</code> | <code>false</code> | 已归一与暴露；本版无行为接线（合同文本未按此插值） |
| <code>sliceGroupSize</code> | <code>5</code> | 每组切片数（容量计算） |
| <code>maxActiveSubagents</code> | <code>8</code> | 宿主硬上限镜像，用于容量展示 |
| <code>routeHeaderRequired</code> | <code>true</code> | 合同要求每次派活带 <code>[ROUTE]</code> |
| <code>archiveOnComplete</code> | <code>false</code> | 默认不自动归档 |
| <code>reuseWindowMinutes</code> | <code>15</code> | 仅 <code>archiveOnComplete=true</code> 时生效 |
| <code>teamArchiveOnRetire</code> | <code>false</code> | 团队退役后归档（监听 <code>agent_teams_remove_member</code>；id 解析不到则跳过） |
| <code>watchdog.enabled</code> | <code>true</code> | 事件监听（0 token） |
| <code>watchdog.silentMinutes</code> | <code>10</code> | 静默阈值 |
| <code>auditLogMaxMB</code> | <code>5</code> | <code>audit.jsonl</code> 轮转上限（保留 3 份） |

非法值由 <code>normalizeConfig</code> 回落默认；未知键保留不报错。

**运行期配置层**：<code>$DSH_HOME/dsh-leader/config.json</code> 优先于 cordis 配置，再优先于出厂默认；按 mtime+size 热读，原子写（tmp+rename）。设置页改的就是这一层，删掉该文件即回到 cordis 配置。

优先级细节：<code>/leader on|off</code> 在拿不到 session id 时会写**运行期全局覆盖**，它会压住 config.json；此后通过设置页改 <code>enabled</code> 会清除该覆盖并立即生效（<code>GET /state</code> 的 <code>globalOverride</code> 可诊断）。

## 命令

    /leader [status|show|on|off|close <agent>|reset]

- <code>status</code>：人读摘要 + 末行机器可读 JSON：

        {"enabled":true,"source":"default","lines":29,"order":8000,"isRoot":true,"sessionScoped":true,"activeCount":0}

  <code>source</code> 为 <code>override</code>（会话级覆盖或运行期全局覆盖）或 <code>default</code>（配置值）。
- <code>show</code>：打印当前生效的合同文本。
- <code>on</code> / <code>off</code>：会话级优先，退化时写运行期全局开关。
- <code>close &lt;agent&gt;</code>：接受子代理 session id 或 <code>runId</code>，调 <code>workspaceRegistry.archiveSession</code>。归档是界面管理，不回收磁盘，可 <code>unarchive</code> 恢复。
- <code>reset</code>：清本会话覆盖与切片登记；无 session id 时回到配置默认。

命令通过 <code>ctx.inject(['commands'])</code> 可选注册；服务缺失时不注册、不报错。返回值遵循宿主 <code>CommandResult</code>（<code>{kind:'success'|'error', text}</code>）；任务书里的 <code>{kind:'text'}</code> 不是 dsh-commands 的契约，未知 kind 会在宿主边界抛 <code>TypeError</code>。

## 设置页与 HTTP API

设置页注册在宿主 <code>settings.section</code>（标题「Leader 合同」），包含：状态卡（enabled / source / lines / order / sessionScoped / activeCount / 容量 / 审计计数）、总开关、routeGate 下拉、并行优先开关（明示费 token）、复用窗口 / 组大小 / watchdog 阈值、合同文本预览与编辑、恢复出厂、子代理模型只读说明。

宿主路由（仅 loopback；方法白名单；请求体 ≤64KB；失败统一 JSON 错误）：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | <code>/dsh-leader/api/state</code> | 当前生效状态与计数（含 <code>globalOverride</code>） |
| PATCH | <code>/dsh-leader/api/config</code> | 部分配置写入；返回 <code>{ok, config, errors}</code>，允许部分生效 |
| GET | <code>/dsh-leader/api/protocol</code> | 当前合同文本与来源（override/default） |
| PUT | <code>/dsh-leader/api/protocol</code> | 写覆盖文件（写前 <code>.bak</code>） |
| DELETE | <code>/dsh-leader/api/protocol</code> | 删覆盖文件，恢复出厂 |
| GET | <code>/dsh-leader/api/session?sessionId=…</code> | 会话级开关状态 |
| POST | <code>/dsh-leader/api/session</code> | 写会话级开关 |

## 文本来源

1. <code>$DSH_HOME/dsh-leader/protocol.md</code>（用户覆盖，推荐改这份）
2. 包内 <code>protocol.default.md</code>（出厂兜底）

两份都按 mtime+size 缓存，改完下一轮生效，不用重启。

## 审计与状态文件

- <code>$DSH_HOME/dsh-leader/audit.jsonl</code>：append-only JSONL，按 <code>auditLogMaxMB</code> 轮转（当前 + 2 份归档）。事件：<code>dispatch</code>、<code>route-gate</code>、<code>slice-conflict</code>、<code>subagent-start</code>、<code>subagent-end</code>、<code>session-disposed</code>、<code>team-retire</code>、<code>archive</code>、<code>watchdog</code>、<code>degraded</code>。
- <code>$DSH_HOME/dsh-leader/session-state.json</code>：会话级开关（原子写）。

## 不做什么

- **不做 worktree 隔离**：不替子代理建分支或工作树，也不做合并评审；要隔离请用宿主或其他插件。
- **不做团队运行时**：不自建成员名册、任务 DAG、邮箱与调度器；团队编制交给宿主的 AgentTeams（或专门的团队运行时插件）。
- **不做上下文压缩 / 磁盘清理**：归档只影响界面与唤醒门禁，不回收磁盘；压缩交给上下文插件，本插件不写第二套。

## 边界

- 不摘工具、不改参数、不冒充物理限制；<code>deny</code> 不是沙箱。
- 只按声明判冲突，不读磁盘、不验声明属实。
- 团队退役归档是尽力而为：参数 / 结果 / <code>team/member</code> 映射能解析出 session id 才归档，解析不到只记 <code>degraded</code>，不猜。
- 模型菜单行（<code>conversation.input.model.options</code>）未做：会话级开关走 <code>/leader on|off</code> 或设置页；子代理模型只读展示，不建第二真源。

## 开发

    npm test
